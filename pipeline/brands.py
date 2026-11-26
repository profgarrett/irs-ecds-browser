"""Brand groups for the competitive-analysis report.

`supercompany` (pipeline.clean) already merges H&R Block and Jackson Hewitt offices and
a hand-made list of large firms. Several chains are still split by spelling ("Liberty Tax
Service", "Liberty Tax", "Libertytax", "Liberty Tax Service #4689", "Liberty Tax Suburban"),
and some supercompanies are generic words ("Tax Services") shared by unrelated firms.

brand_group() returns the group a record belongs to for concentration measures:
  - a chain named by CHAIN_RULES,
  - "" (no group: the record stands alone) when the name is only generic words,
  - otherwise the supercompany itself (offices of one practice that share a DBA).
"""
from __future__ import annotations

import re

import pandas as pd

# (pattern on the lowercased supercompany or DBA, brand group). First match wins.
CHAIN_RULES = [
    (r"^(dba\s+)?liberty\s*tax|\bdba liberty tax", "Liberty Tax"),
    (r"^(dba\s+)?(h\s*&\s*r\s*block|hr block|block advisors)", "H&R Block"),
    (r"^(dba\s+)?jackson\s*hewitt", "Jackson Hewitt"),
    (r"^(keystone tax|kts tax)", "Keystone Tax Solutions"),
    (r"^world (finance|acceptance)", "World Finance"),
    (r"^security finance", "Security Finance"),
    (r"^padgett", "Padgett Business Services"),
    (r"^(cliftonlarsonallen|clifton larson allen)", "CliftonLarsonAllen"),
    (r"^fiesta auto insurance", "Fiesta Auto Insurance"),
    (r"^instant tax service", "Instant Tax Service"),
]
_RULES = [(re.compile(p), b) for p, b in CHAIN_RULES]

# A name made only of these words does not identify a business.
GENERIC_WORDS = set("""
tax taxes service services preparer preparers preparation prep accounting accountant accountants
bookkeeping solutions solution time income professional professionals pro pros office offices center
centre consulting consultant consultants financial multi multiservice multiservices multiservicios
and the of plus more express group associates assoc business businesses advisors advisor advisory
return returns refund refunds filing file efile e insurance notary agency llc inc corp co self dba
""".split())
CHAIN_MIN_RECORDS = 10   # a brand group this large nationally is labeled a chain


def _tokens(s: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", s.lower())


def is_generic(name: str) -> bool:
    t = _tokens(name or "")
    return not t or all(w in GENERIC_WORDS for w in t)


def brand_group_one(supercompany: str, dba: str = "") -> str:
    for text in (supercompany or "", dba or ""):
        low = text.lower().strip()
        for rx, brand in _RULES:
            if rx.search(low):
                return brand
    if is_generic(supercompany):
        return ""
    return supercompany or ""


def brand_groups(supercompany: pd.Series, dba: pd.Series | None = None) -> pd.Series:
    sc = supercompany.fillna("").astype(str)
    d = dba.fillna("").astype(str) if dba is not None else pd.Series("", index=sc.index)
    cache: dict = {}
    out = []
    for a, b in zip(sc, d):
        key = (a, b)
        if key not in cache:
            cache[key] = brand_group_one(a, b)
        out.append(cache[key])
    return pd.Series(out, index=sc.index, dtype=object)


def chains(groups: pd.Series, min_records: int = CHAIN_MIN_RECORDS) -> dict:
    """Brand group -> records nationally, for groups large enough to call a chain."""
    vc = groups[groups != ""].value_counts()
    named = {b for _, b in CHAIN_RULES}
    keep = vc[(vc >= min_records) | vc.index.isin(named)]
    return {str(k): int(v) for k, v in keep.items()}
