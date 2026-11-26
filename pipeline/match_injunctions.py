"""Match the DOJ Tax Division injunction list to ECDS records by name.

Input : data/external/doj/doj_tax_injunctions_2025-09-25.csv  (export of
        justice.gov/archives/tax/program-shut-down-schemes-and-scams)
        data/output/ecds_firms_2026-06-22.csv
Output: data/output/doj_ecds_matches.csv   (one row per DOJ party x ECDS record)
        data/output/doj_parties.csv        (parsed DOJ parties, for review)

Matches are NAME matches, not findings. People share names; an injunction's
terms vary (many promoters are not barred from preparing returns); the DOJ list
has no dates for most rows. Every match needs review against the court order.
"""
import re, sys
from collections import defaultdict
from pathlib import Path
import pandas as pd
from rapidfuzz import fuzz, process

ROOT = Path(__file__).resolve().parents[1]
DOJ = ROOT / "data/external/doj/doj_tax_injunctions_2025-09-25.csv"
ECDS = ROOT / "data/output/ecds_firms_2026-06-22.csv"
OUT = ROOT / "data/output/doj_ecds_matches.csv"
OUT_PARTIES = ROOT / "data/output/doj_parties.csv"
REVIEW = ROOT / "data/external/doj/doj_order_review.csv"   # hand review of court orders (optional)

BUS_RE = re.compile(r"\b(inc|llc|l\.l\.c|corp|corporation|co|company|ltd|lp|llp|pllc|pc|p\.c|pa|tax|taxes|services?|"
                    r"accounting|bookkeeping|financial|finance|group|associates|enterprises?|trust|trusts|foundation|"
                    r"international|management|consulting|solutions|agency|center|centre|ministr(y|ies)|church|"
                    r"express|multi ?services?|insurance|partners|holdings|network|institute|society|club|"
                    r"advisors?|planning|marketing|capital|investments?|systems|products|org|com|net|www|america|american|rights|"
                    r"litigators?|defense|audit|freedom|liberty|patriots?|education|association|council|league|fellowship|"
                    r"team|media|publishing|press|research|academy|school|university|bank|mortgage|realty|properties|"
                    r"ventures?|industries|global|worldwide|usa|resources|consultants|payroll|staffing|estate|plan|"
                    r"program|project|alliance|coalition|committee|federation|national|united|republic|nation)\b|\.com|www\.",
                    re.I)
SUFFIX = {"INC", "LLC", "CORP", "CORPORATION", "CO", "COMPANY", "LTD", "LP", "LLP", "PLLC", "PC", "PA", "THE", "DBA",
          "INCORPORATED", "L L C", "P C"}
GENERIC = {"TAX", "TAXES", "SERVICE", "SERVICES", "ACCOUNTING", "BOOKKEEPING", "AND", "FINANCIAL", "INCOME",
           "PREPARATION", "PREP", "PREPARERS", "EXPRESS", "PROFESSIONAL", "PROFESSIONALS", "GROUP", "SOLUTIONS",
           "CONSULTING", "MULTISERVICES", "MULTI", "BUSINESS", "OF", "FOR", "ASSOCIATES", "ENTERPRISES",
           "ENTERPRISE", "MANAGEMENT", "INSURANCE", "CENTER", "AGENCY", "QUICK", "FAST", "RAPID", "REFUND",
           "REFUNDS", "AMERICAN", "NATIONAL", "UNITED", "FIRST", "PLUS", "PRO", "PROS", "BEST", "1", "A", "USA",
           "US", "AMERICA", "PREMIER", "ELITE", "TRUST", "CONSULTANTS", "NOTARY", "CREDIT", "REPAIR"}
NAME_SUFFIX = {"JR", "SR", "II", "III", "IV", "V", "CPA", "EA", "ESQ", "MBA", "PHD", "DR", "MR", "MRS", "MS"}
ALIAS_RE = re.compile(r"\s*,?\s*\b(d/b/a|dba|doing business as|a/k/a|a/ka|aka|also known as|f/k/a|fka|formerly known as)\b\.?\s*", re.I)


def norm_bus(s):
    s = str(s).upper().replace("&", " AND ")
    s = re.sub(r"\bWWW\.|\.COM\b|\.NET\b|\.ORG\b", " ", s)
    s = re.sub(r"[^A-Z0-9 ]", " ", s)
    toks = [t for t in s.split() if t not in SUFFIX]
    return " ".join(toks)


def distinctive(nb):
    return any(t not in GENERIC and len(t) > 1 for t in nb.split())


def clean_tok(s):
    return re.sub(r"[^A-Z\-' ]", "", str(s).upper().replace(".", " ")).strip()


def parse_person(s, order):
    """order 'last_first' ('Last, First M') or 'first_last' ('First M Last'). Returns (first, mi, last) or None."""
    s = re.sub(r"\(.*?\)", " ", s)
    if order == "last_first" and "," in s:
        last, rest = s.split(",", 1)
        rest_t = [t for t in clean_tok(rest).split() if t.replace("'", "") not in NAME_SUFFIX]
        last_t = [t for t in clean_tok(last).split() if t not in NAME_SUFFIX]
        if not rest_t or not last_t:
            return None
        first, mi = rest_t[0], (rest_t[1][0] if len(rest_t) > 1 else "")
        return first, mi, " ".join(last_t)
    t = [x for x in clean_tok(s).split() if x.replace("'", "") not in NAME_SUFFIX]
    if len(t) < 2:
        return None
    if len(t[0]) == 1 and len(t) >= 3:      # "P Keith Couser" -> first = KEITH
        t = t[1:]
    first, last = t[0], t[-1]
    mi = t[1][0] if len(t) > 2 else ""
    return first, mi, last


def split_parties(raw):
    """Split a DOJ 'name' cell into [(text, role)] where role is 'main' or 'alias'."""
    out = []
    for seg in str(raw).split(" | "):
        parts = ALIAS_RE.split(seg)
        # parts: [main, marker, alias, marker, alias...]
        chunks = [(parts[0], "main")] + [(parts[i + 1], "alias:" + parts[i].lower()) for i in range(1, len(parts) - 1, 2)]
        for text, role in chunks:
            for p in re.split(r"\s*;\s*", text):
                p = re.sub(r"^(and|&)\s+", "", p.strip(" ,.;"), flags=re.I)
                p = re.sub(r"[^\w\s,.'&/()\-]", " ", p).strip(" ,.;")
                if not p or re.fullmatch(r"\(?(related|alias|formerly|complaint).*", p, re.I):
                    continue
                # "Last, First and Last, First" -> two people
                if re.fullmatch(r"[^,]+,\s*[^,]+?\s+and\s+[^,]+,\s*[^,]+", p) and not BUS_RE.search(p):
                    out += [(x.strip(" ,"), role) for x in re.split(r"\s+and\s+", p)]
                # "X Corp., Y Corp. and Z Corp." -> split after a corporate suffix
                elif BUS_RE.search(p) and re.search(r"\b(Inc|LLC|Corp|Co|Ltd)\.?,?\s+(and\s+)?[A-Z]", p):
                    out += [(x.strip(" ,"), role) for x in re.split(r"(?:(?<=Inc)|(?<=LLC)|(?<=Corp)|(?<=Ltd))\.?,?\s+(?:and\s+)?(?=[A-Z])", p) if x.strip(" ,")]
                else:
                    out.append((p, role))
    return out


def doj_parties():
    d = pd.read_csv(DOJ, dtype=str, encoding="utf-8-sig").fillna("")
    rows = []
    for r in d.itertuples(index=False):
        for text, role in split_parties(r.name):
            is_bus = (bool(BUS_RE.search(text)) or role.startswith("alias:d") or role.startswith("alias:doing")
                      or ("," not in text and len(text.split()) > 3))
            if is_bus and not (role.startswith("alias:a") and not BUS_RE.search(text)):
                nb = norm_bus(text)
                rows.append(dict(doj_row_id=r.row_id, case_group_id=r.case_group_id, party=text, role=role, kind="business",
                                 bus_norm=nb, first="", mi="", last="", distinctive=distinctive(nb)))
            else:
                order = "last_first" if "," in text else "first_last"
                p = parse_person(text, order)
                if p:
                    rows.append(dict(doj_row_id=r.row_id, case_group_id=r.case_group_id, party=text, role=role, kind="person",
                                     bus_norm="", first=p[0], mi=p[1], last=p[2], distinctive=True))
                else:
                    rows.append(dict(doj_row_id=r.row_id, case_group_id=r.case_group_id, party=text, role=role, kind="unparsed",
                                     bus_norm="", first="", mi="", last="", distinctive=False))
    p = pd.DataFrame(rows)
    meta = d[["row_id", "name", "order_url", "press_release_headline", "press_release_year_from_url",
              "state_guess_from_headline", "category_guess"]].rename(columns={"row_id": "doj_row_id", "name": "doj_name"})
    return p.merge(meta, on="doj_row_id", how="left")


ECDS_COLS = ["cust_id", "legal_name", "dba_name", "busn_addr1", "busn_city", "busn_state", "busn_zip5", "phone",
             "primary_contact_name", "contact_names", "partner_names", "app_submit_date", "firm_size",
             "ytd_act_ret", "prv1_act_ret", "prv2_act_ret", "prv1_reject_rate", "is_ero"]


def ecds_people(e):
    """Long table of (cust_id, field, raw, first, mi, last)."""
    out = []
    for r in e[["cust_id", "primary_contact_name", "contact_names", "partner_names", "legal_name", "dba_name"]].itertuples(index=False):
        seen = set()
        def add(field, raw):
            raw = raw.strip()
            if not raw:
                return
            p = parse_person(raw, "first_last")
            if p and (p[0], p[2]) not in seen:
                seen.add((p[0], p[2]))
                out.append((r.cust_id, field, raw, *p))
        if isinstance(r.primary_contact_name, str):
            add("primary_contact", r.primary_contact_name)
        if isinstance(r.contact_names, str):
            for x in r.contact_names.split(";"):
                add("contact", re.sub(r"\(.*?\)", "", x))
        if isinstance(r.partner_names, str):
            for x in r.partner_names.split(";"):
                add("partner", re.sub(r"\(.*?\)", "", x))
        for f, v in (("legal_name", r.legal_name), ("dba_name", r.dba_name)):
            if isinstance(v, str) and not BUS_RE.search(v) and 2 <= len(v.split()) <= 4:
                add(f, v)
    return pd.DataFrame(out, columns=["cust_id", "ecds_field", "ecds_name", "first", "mi", "last"])


def main():
    parties = doj_parties()
    parties.to_csv(OUT_PARTIES, index=False)
    print("DOJ parties:", parties.kind.value_counts().to_dict())

    e = pd.read_csv(ECDS, usecols=ECDS_COLS, dtype=str, low_memory=False)
    for c in ["ytd_act_ret", "prv1_act_ret", "prv2_act_ret"]:
        e[c] = pd.to_numeric(e[c], errors="coerce").fillna(0).astype(int)
    key = e.busn_addr1.fillna("").str.upper().str.replace(r"[^A-Z0-9 ]", "", regex=True).str.split().str.join(" ") + "|" + e.busn_zip5.fillna("")
    e["records_at_address"] = key.map(key.value_counts())
    e["records_with_phone"] = e.phone.map(e.phone.value_counts()).where(e.phone.notna())

    # ---------- people ----------
    ppl = ecds_people(e)
    freq = ppl.groupby(["first", "last"]).cust_id.nunique().rename("ecds_name_freq").reset_index()
    pp = parties[parties.kind == "person"].copy()
    # compound last names: also try each token of a multi-token last name
    variants = []
    for r in pp.itertuples(index=False):
        lasts = {r.last} | (set(r.last.split()) if " " in r.last else set())
        lasts |= {x for x in re.split(r"[- ]", r.last) if len(x) > 1}
        for l in lasts:
            variants.append({**r._asdict(), "last_try": l})
    pv = pd.DataFrame(variants)
    m = pv.merge(ppl, left_on=["first", "last_try"], right_on=["first", "last"], suffixes=("", "_ecds"))
    m = m[(m.mi == "") | (m.mi_ecds == "") | (m.mi == m.mi_ecds)]
    m = m.merge(freq, left_on=["first", "last_try"], right_on=["first", "last"], how="left", suffixes=("", "_f"))
    m["match_method"] = "person: first+last" + m.apply(lambda r: " +middle initial" if r.mi and r.mi == r.mi_ecds else "", axis=1)
    m["match_score"] = 100
    pm = m

    # ---------- businesses ----------
    bp = parties[(parties.kind == "business") & parties.distinctive & (parties.bus_norm.str.len() >= 4)].copy()
    names = pd.concat([e[["cust_id", "legal_name"]].rename(columns={"legal_name": "ecds_name"}).assign(ecds_field="legal_name"),
                       e[["cust_id", "dba_name"]].rename(columns={"dba_name": "ecds_name"}).assign(ecds_field="dba_name")]).dropna()
    names["bus_norm"] = names.ecds_name.map(norm_bus)
    names = names[names.bus_norm.str.len() >= 4].merge(e[["cust_id", "busn_state"]], on="cust_id")
    uniq = names.bus_norm.drop_duplicates().tolist()
    by_norm = names.groupby("bus_norm")
    core = lambda nb: " ".join(sorted(t for t in nb.split() if t not in GENERIC and len(t) > 1))
    hits = []
    for r in bp.itertuples(index=False):
        rc = core(r.bus_norm)
        states = set(r.state_guess_from_headline.split(";")) if r.state_guess_from_headline else set()
        for cand, score, _ in process.extract(r.bus_norm, uniq, scorer=fuzz.token_sort_ratio, score_cutoff=90, limit=200):
            cc = core(cand)
            if not (cc == rc or (len(rc) >= 5 and fuzz.ratio(cc, rc) >= 92)):
                continue
            for x in by_norm.get_group(cand).itertuples(index=False):
                if score < 100 and x.busn_state not in states:
                    continue          # fuzzy matches only within the headline's state
                hits.append({**r._asdict(), "cust_id": x.cust_id, "ecds_field": x.ecds_field, "ecds_name": x.ecds_name,
                             "match_score": round(score, 1),
                             "match_method": "business: exact (normalized)" if score == 100 else "business: fuzzy"})
    bm = pd.DataFrame(hits)

    allm = pd.concat([pm, bm], ignore_index=True, sort=False)
    allm = allm.merge(e, on="cust_id", how="left", suffixes=("", "_e"))
    allm["state_match"] = allm.apply(lambda r: "unknown (no state in headline)" if not r.state_guess_from_headline
                                     else ("yes" if str(r.busn_state) in r.state_guess_from_headline.split(";") else "no"), axis=1)
    py = pd.to_numeric(allm.press_release_year_from_url, errors="coerce")
    ay = pd.to_numeric(allm.app_submit_date.str[:4], errors="coerce")
    allm["applied_after_press_year"] = (ay > py).map({True: "yes", False: "no"}).where(py.notna() & ay.notna(), "")

    def tier(r):
        common = r.kind == "person" and r.ecds_name_freq > 3
        if r.state_match == "no":
            return "4 name only, different state"
        if r.kind == "business":
            if r.match_score == 100 and r.state_match == "yes":
                return "1 strong"
            if r.match_score >= 95 and r.state_match == "yes":
                return "2 probable"
            return "3 possible"
        if r.state_match == "yes" and not common and (r.mi and r.mi == r.mi_ecds):
            return "1 strong"
        if r.state_match == "yes" and not common:
            return "2 probable"
        return "3 possible"
    allm["tier"] = allm.apply(tier, axis=1)
    nper = allm[allm.kind == "business"].groupby(["doj_row_id", "party"]).cust_id.nunique().rename("ecds_records_for_party")
    allm = allm.merge(nper.reset_index(), on=["doj_row_id", "party"], how="left")
    brand = (allm.kind == "business") & (allm.ecds_records_for_party > 5)
    allm.loc[brand, "tier"] = "5 brand or common business name"
    allm = allm[~((allm.kind == "business") & (allm.tier == "4 name only, different state") & (allm.match_score.astype(float) < 100))]
    cols = ["tier", "kind", "match_method", "match_score", "state_match", "applied_after_press_year",
            "doj_row_id", "case_group_id", "doj_name", "party", "role", "category_guess", "state_guess_from_headline",
            "press_release_year_from_url", "press_release_headline", "order_url",
            "ecds_field", "ecds_name", "ecds_name_freq", "cust_id", "legal_name", "dba_name", "busn_city", "busn_state",
            "busn_zip5", "app_submit_date", "firm_size", "ytd_act_ret", "prv1_act_ret", "prv2_act_ret",
            "prv1_reject_rate", "records_at_address", "records_with_phone", "ecds_records_for_party", "case_parties_on_record"]
    allm = allm.reindex(columns=cols).drop_duplicates(subset=["doj_row_id", "party", "cust_id", "ecds_field", "ecds_name"]).sort_values(["tier", "kind", "doj_name"])
    # corroboration: several parties from the same DOJ case matching the same ECDS record
    corr = allm[~allm.tier.str.startswith("5")].groupby(["case_group_id", "cust_id"]).party.nunique().rename("case_parties_on_record")
    allm = allm.drop(columns=["case_parties_on_record"]).merge(corr.reset_index(), on=["case_group_id", "cust_id"], how="left")
    allm.loc[(allm.case_parties_on_record >= 2) & (allm.state_match != "no") & ~allm.tier.str.startswith("5"), "tier"] = "1 strong"
    excl = allm[allm.tier.str.startswith("5")].groupby("party").cust_id.nunique().sort_values(ascending=False)
    print("brand/common business names set aside (ECDS records):", excl.head(15).to_dict(), "... total", len(excl))
    allm = allm[~allm.tier.str.startswith("5")].reindex(columns=cols).sort_values(["tier", "kind", "doj_name"])
    if REVIEW.exists():
        rv = pd.read_csv(REVIEW, dtype=str)
        allm["case_group_id"] = allm.case_group_id.astype(str)
        allm["cust_id"] = allm.cust_id.astype(str)
        allm = allm.merge(rv, on=["case_group_id", "cust_id"], how="left")
        print("reviewed rows:", allm.order_scope.notna().sum())
    allm.to_csv(OUT, index=False)
    print("matches:", len(allm), "| ECDS records:", allm.cust_id.nunique(), "| DOJ cases:", allm.case_group_id.nunique())
    print(allm.groupby(["tier", "kind"]).agg(rows=("cust_id", "size"), ecds=("cust_id", "nunique"), cases=("case_group_id", "nunique")))


if __name__ == "__main__":
    main()
