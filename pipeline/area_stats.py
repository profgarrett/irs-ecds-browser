"""Area profiles for the map: provider statistics plus resident context, per area.

Two sets of files, both read by docs/app.js:

docs/data/areas/  (rewritten by every pipeline.build_site run; files carry the build id "v")
  state.json          labels and field lists, the United States and every state
  county/<st>.json    counties in state <st>
  tract/<st>.json     census tracts in state <st>
  zcta/<zz>.json      ZCTAs whose code starts with <zz>
  firms.json          each mapped firm's county, tract and ZCTA in points.json order,
                      run-length encoded ([value, count, value, count, ...]; -1 = none)
  Only areas with at least one record are listed. Each has
    p  provider counts in the order of "p_fields" (see P_FIELDS)
    b  brand groups with 2+ records there: [name, records, returns this season]
    x  k = filing records per 10,000 adults, kp = its percentile among areas of the same
       level; q = local filing ratio, qp = its percentile

docs/context/acs<year>-soi<year>/  (written once, when missing: it only changes with the data years)
  same layout; each area has n (name), c (ACS estimates and margins, see "acs_fields"),
  cl (bit i set = measure i has low reliability), s (SOI, see "soi_fields") and
  sp (percentile of the paid-preparer share)

Provider figures count ERO application records (one per IRS e-file application), not
businesses. Seasons are the extract's PRV2 / PRV1 / YTD columns: for the June 2026
extract, 2024, 2025 and 2026 to the extract date. They cover only providers still
authorized when the extract was made, so earlier seasons are undercounted.

Local filing ratio (states, counties, ZCTAs): returns accepted in the oldest season
(2024) from ERO records that are not also transmitters, online filers, software
developers or reporting agents, divided by residents' paid-preparer returns in IRS SOI
for tax year 2023 (filed in 2024). Local providers filed at most that share of
residents' paid-prepared returns; below 1, at least 1 - ratio were filed by providers
registered elsewhere. It is an upper bound, not a share served.
"""
from __future__ import annotations

import json
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline import areas, census, config

SEASONS = ("prv2", "prv1", "ytd")                 # oldest first
SIZES = ["tiny", "small", "medium", "large"]
ROLES = ["is_ero", "is_transmitter", "is_software_developer", "is_isp", "is_reporting_agent",
         "is_online_filer", "is_large_taxpayer"]
NOT_LOCAL = ["is_transmitter", "is_online_filer", "is_software_developer", "is_reporting_agent"]
USED_COLUMNS = {"firm_size", "geo_precision", "geo_county_geoid", "geo_tract_geoid", "geo_zcta",
                "app_submit_date", "supercompany"}
USED_PREFIXES = ("is_", "ytd_", "prv1_", "prv2_", "partners_prof_")
APP_YEARS = 10
TOP_BRANDS = 5
MIN_ADULTS = {"state": 0, "county": 0, "tract": 500, "zcta": 500}  # for percentile ranks
MIN_PREP = 100
P_FIELDS = (["rec", "f0", "f1", "f2", "t0", "t1", "t2", "a0", "a1", "a2", "j0", "j1", "j2"]
            + [f"sz{i}" for i in range(len(SIZES))] + [f"r{i}" for i in range(len(ROLES))]
            + ["cpa", "ea", "atty", "nocred", "apx", "ntr", "e0"])
ACS_KEYS = list(census.ACS_MEASURES)
SOI_FIELDS = ["returns", "prep", "vita", "eitc", "efile", "agi_avg"]


# ---------------------------------------------------------------------------
# provider measures
# ---------------------------------------------------------------------------

def _bool(df, col):
    return df[col].fillna(False).astype(bool) if col in df else pd.Series(False, index=df.index)


def _num(df, col):
    if col not in df:
        return pd.Series(0, index=df.index, dtype="int64")
    return pd.to_numeric(df[col], errors="coerce").fillna(0).astype("int64")


def season_labels(release: str | None = None) -> list[str]:
    d = date.fromisoformat(release or config.RELEASE)
    return [str(d.year - 2), str(d.year - 1), f"{d.year} to {d.strftime('%b')} {d.day}"]


def app_years(release: str | None = None) -> list[int]:
    y = date.fromisoformat(release or config.RELEASE).year
    return list(range(y - APP_YEARS + 1, y + 1))


def p_fields(years) -> list[str]:
    return P_FIELDS + [f"y{y}" for y in years]


def firm_measures(df: pd.DataFrame, release: str | None = None) -> pd.DataFrame:
    """One row per firm, columns to be summed by area (names as in P_FIELDS)."""
    out = pd.DataFrame(index=df.index)
    out["rec"] = 1
    for i, col in enumerate(["is_filer_prv2", "is_filer_prv1", "is_filer"]):
        out[f"f{i}"] = _bool(df, col).astype(int)
    for i, s in enumerate(SEASONS):
        out[f"t{i}"] = _num(df, f"{s}_trnsmt_ret")
        out[f"a{i}"] = _num(df, f"{s}_act_ret")
        out[f"j{i}"] = _num(df, f"{s}_rej_ret")
    for i, s in enumerate(SIZES):
        out[f"sz{i}"] = (df["firm_size"] == s).astype(int)
    for i, r in enumerate(ROLES):
        out[f"r{i}"] = _bool(df, r).astype(int)
    cred = {k: _num(df, f"partners_prof_{k}") > 0 for k in "cea"}
    out["cpa"], out["ea"], out["atty"] = (cred[k].astype(int) for k in "cea")
    out["nocred"] = (~(cred["c"] | cred["e"] | cred["a"])).astype(int)
    out["apx"] = (df["geo_precision"] == "zip").astype(int)
    out["ntr"] = df["geo_tract_geoid"].isna().astype(int)
    local = _bool(df, "is_ero") & ~pd.concat([_bool(df, c) for c in NOT_LOCAL], axis=1).any(axis=1)
    out["e0"] = out["a0"] * local.astype(int)
    yr = pd.to_datetime(df["app_submit_date"], errors="coerce").dt.year
    for y in app_years(release):
        out[f"y{y}"] = (yr == y).astype(int)
    return out


def area_keys(df: pd.DataFrame) -> dict:
    county = df["geo_county_geoid"].astype("string")
    return {"state": county.str[:2], "county": county,
            "tract": df["geo_tract_geoid"].astype("string"), "zcta": df["geo_zcta"].astype("string")}


def brands(df: pd.DataFrame, key: pd.Series) -> dict:
    """Area -> [[brand, records, returns this season], ...] for brands with 2+ records there."""
    b = pd.DataFrame({"k": key, "b": df["supercompany"].astype("string"),
                      "r": _num(df, "ytd_trnsmt_ret")}).dropna(subset=["k", "b"])
    g = b.groupby(["k", "b"]).agg(n=("r", "size"), r=("r", "sum")).reset_index()
    g = g[g["n"] >= 2].sort_values(["k", "n", "r"], ascending=[True, False, False])
    g = g.groupby("k").head(TOP_BRANDS)
    return {k: [[r.b, int(r.n), int(r.r)] for r in grp.itertuples()] for k, grp in g.groupby("k")}


def percentile(values: pd.Series, ok: pd.Series) -> pd.Series:
    v = values.where(ok.fillna(False) & values.notna())
    return (v.rank(pct=True) * 100).round().astype("Int64")


def _r(x, nd=None):
    if x is None or x is pd.NA or (isinstance(x, float) and not np.isfinite(x)):
        return None
    return int(round(float(x))) if nd is None else round(float(x), nd)


def level_table(level: str, layer: pd.DataFrame, sums: pd.DataFrame, ctx: dict) -> pd.DataFrame:
    """One row per area: provider sums plus records per 10k adults, local filing ratio, ranks."""
    t = pd.DataFrame(index=pd.Index(layer["geoid"], name="geoid")).join(sums)
    t[sums.columns] = t[sums.columns].fillna(0).astype("int64")
    acs = ctx["acs"].get(level)
    adults = acs["adults"].reindex(t.index) if acs is not None else pd.Series(np.nan, index=t.index)
    t["per10k"] = (t["f2"] / adults * 10_000).where(adults > 0)
    t["per10k_pct"] = percentile(t["per10k"], adults >= MIN_ADULTS[level])
    soi = _soi_for(level, ctx)
    if soi is not None:
        prep = soi["prep"].reindex(t.index)
        t["ratio"] = (t["e0"] / prep).where(prep >= MIN_PREP)
        t["ratio_pct"] = percentile(t["ratio"], prep >= MIN_PREP)
    return t


def provider_records(table: pd.DataFrame, brand_map: dict, fields) -> dict:
    out = {}
    for gid, row in table[table["rec"] > 0].iterrows():
        rec = {"p": [int(row[f]) for f in fields]}
        if gid in brand_map:
            rec["b"] = brand_map[gid]
        x = {}
        for col, short, nd in (("per10k", "k", 2), ("per10k_pct", "kp", None),
                               ("ratio", "q", 3), ("ratio_pct", "qp", None)):
            if col in row and pd.notna(row[col]):
                x[short] = _r(row[col], nd)
        if x:
            rec["x"] = x
        out[gid] = rec
    return out


# ---------------------------------------------------------------------------
# resident context (static)
# ---------------------------------------------------------------------------

def _acs_unit(key: str) -> int:
    """Stored as integers: shares in tenths of a percent, age in tenths of a year."""
    return 1000 if census.ACS_MEASURES[key][0] == "share" else 10 if key == "age" else 1


def acs_array(row) -> tuple[list, int]:
    vals, low = [], 0
    for i, key in enumerate(ACS_KEYS):
        v, m, u = row.get(key), row.get(key + "_moe"), _acs_unit(key)
        ok = v is not None and pd.notna(v)
        vals.append(int(round(float(v) * u)) if ok else None)
        vals.append(int(round(float(m) * u)) if ok and m is not None and pd.notna(m) else None)
        if ok and row.get(key + "_low"):
            low |= 1 << i
    return vals, low


def soi_array(row) -> list | None:
    if row is None or not (row.get("returns") or 0) > 0:
        return None
    return [None if pd.isna(row.get(k)) else int(round(float(row[k]))) for k in SOI_FIELDS]


def _soi_for(level: str, ctx: dict):
    if level in ("us", "state", "county"):
        return ctx["soi"].get("county")
    if level == "zcta":
        return ctx["soi"].get("zip")
    return None


def context_records(level: str, ids, names: dict, ctx: dict) -> dict:
    acs = ctx["acs"].get(level)
    acs_rows = acs.to_dict("index") if acs is not None else {}
    soi = _soi_for(level, ctx)
    soi_rows, prep_pct = {}, {}
    if soi is not None:
        soi_rows = soi.to_dict("index")
        if level != "us":
            ok = soi["returns"] >= 200
            if level in ("state", "county"):
                ok &= soi.index.str.len() == (2 if level == "state" else 5)
            prep_pct = percentile(soi["prep_share"], ok).dropna().astype(int).to_dict()
    out = {}
    for gid in ids:
        rec = {"n": names.get(gid, gid)}
        a = acs_rows.get(gid)
        if a is not None:
            rec["c"], cl = acs_array(a)
            if cl:
                rec["cl"] = cl
        sa = soi_array(soi_rows.get(gid))
        if sa:
            rec["s"] = sa
            if gid in prep_pct:
                rec["sp"] = prep_pct[gid]
        out[gid] = rec
    return out


def area_names(layers: dict, geo_index: dict) -> dict:
    st, co, tr, z = (layers[lvl] for lvl in areas.LEVELS)
    co_names = dict(zip(co["geoid"], co["name"] + ", " + co["abbr"]))
    z_home = {zz: sfips for zz, _, sfips in geo_index["zctas"]}
    st_abbr = dict(zip(st["geoid"], st["abbr"]))
    return {
        "state": dict(zip(st["geoid"], st["name"])),
        "county": co_names,
        "tract": {g: f"{n}, {co_names.get(g[:5], '')}" for g, n in zip(tr["geoid"], tr["name"])},
        "zcta": {zz: f"ZIP area {zz}" + (f" ({st_abbr[z_home[zz]]})" if z_home.get(zz) in st_abbr else "")
                 for zz in z["geoid"]},
    }


# ---------------------------------------------------------------------------
# writing
# ---------------------------------------------------------------------------

def rle(values) -> list:
    v = np.asarray(values, dtype=np.int64)
    if len(v) == 0:
        return []
    starts = np.r_[0, np.flatnonzero(np.diff(v)) + 1]
    counts = np.diff(np.r_[starts, len(v)])
    return np.column_stack([v[starts], counts]).ravel().tolist()


def firm_codes(df: pd.DataFrame) -> dict:
    """Per firm (in df's order): county GEOID, tract code within the county, ZCTA, as integers."""
    as_int = lambda s: pd.to_numeric(s, errors="coerce").fillna(-1).astype("int64")
    tract = df["geo_tract_geoid"].astype("string")
    return {"county": rle(as_int(df["geo_county_geoid"])),
            "tract": rle(as_int(tract.str[5:])),
            "zcta": rle(as_int(df["geo_zcta"]))}


def dump(obj, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def _writer(out_dir: Path):
    written = set()

    def write(obj, rel):
        dump(obj, out_dir / rel)
        written.add(rel)
    return write, written


def _write_levels(write, recs: dict, extra: dict, layers: dict):
    """One file per state (counties, tracts) or 2-digit prefix (ZCTAs), even when empty,
    so the set of files is the same from build to build."""
    for level in ("county", "tract", "zcta"):
        groups = {k: {} for k in layers[level]["geoid"].str[:2].unique()}
        for gid, rec in recs[level].items():
            groups.setdefault(gid[:2], {})[gid] = rec
        for k, rows in groups.items():
            write({**extra, "rows": rows}, f"{level}/{k}.json")


def _layers(layers):
    layers = layers if layers is not None else {}
    for lvl in areas.LEVELS:
        if lvl not in layers:
            layers[lvl] = areas.read_layer(lvl, geometry=False)
    return layers


def build_context(out_dir: Path | None = None, layers: dict | None = None, ctx: dict | None = None,
                  geo_index: dict | None = None) -> Path:
    """Names, ACS and SOI per area into docs/context/<tag>/ (written when missing)."""
    from pipeline.build_site import remove_stale
    out_dir = out_dir or config.SITE_CONTEXT_DIR
    layers = _layers(layers)
    ctx = ctx if ctx is not None else census.context()
    geo_index = geo_index or json.loads((config.SITE_GEO_DIR / "index.json").read_text())
    names = area_names(layers, geo_index)
    write, written = _writer(out_dir)
    meta = {"acs_fields": [[k, census.ACS_MEASURES[k][0], _acs_unit(k)] for k in ACS_KEYS],
            "soi_fields": SOI_FIELDS,
            "sources": {"acs": f"ACS {config.ACS_YEAR - 4}–{config.ACS_YEAR} 5-year estimates",
                        "soi": f"IRS SOI individual income tax statistics, tax year {config.SOI_YEAR}",
                        "geo": f"Census {config.GEO_YEAR} cartographic boundaries "
                               f"(2020 tracts, {config.ZCTA_YEAR} ZCTAs)"},
            "has": {"acs": bool(ctx["acs"]), "soi": bool(ctx["soi"])}}
    recs = {lvl: context_records(lvl, list(layers[lvl]["geoid"]), names[lvl], ctx) for lvl in areas.LEVELS}
    us = context_records("us", ["US"], {"US": "United States"}, ctx)["US"]
    write({**meta, "us": us, "rows": recs["state"]}, "state.json")
    _write_levels(write, recs, {}, layers)
    remove_stale(out_dir, written)
    return out_dir


def build(df: pd.DataFrame, out_dir: Path, build_id: str, layers: dict | None = None,
          ctx: dict | None = None) -> dict:
    """Provider statistics per area for firms `df` (already in map order) into out_dir."""
    from pipeline.build_site import remove_stale
    layers = _layers(layers)
    ctx = ctx if ctx is not None else census.context()
    years = app_years()
    fields = p_fields(years)
    write, written = _writer(out_dir)
    write({"v": build_id, **firm_codes(df)}, "firms.json")

    used = [c for c in df.columns if c in USED_COLUMNS or c.startswith(USED_PREFIXES)]
    placed = df.loc[df["geo_county_geoid"].notna(), used]
    m = firm_measures(placed)
    keys = area_keys(placed)
    tables, recs = {}, {}
    for level in areas.LEVELS:
        sums = m.groupby(keys[level]).sum()
        tables[level] = level_table(level, layers[level], sums, ctx)
        recs[level] = provider_records(tables[level], brands(placed, keys[level]), fields)

    # United States: every firm placed in a state.
    us_t = m.sum().to_frame("US").T
    acs_us, soi_c = ctx["acs"].get("us"), ctx["soi"].get("county")
    if acs_us is not None:
        us_t["per10k"] = us_t["f2"] / acs_us.loc["US", "adults"] * 10_000
    if soi_c is not None:
        us_t["ratio"] = us_t["e0"] / soi_c.loc["US", "prep"]
    us_rec = provider_records(us_t, brands(placed, pd.Series("US", index=placed.index)), fields)["US"]

    meta = {"v": build_id, "release": config.RELEASE, "seasons": season_labels(), "app_years": years,
            "p_fields": fields, "sizes": SIZES, "roles": [r[3:].replace("_", " ") for r in ROLES],
            "geo": config.SITE_GEO_DIR.relative_to(config.SITE_DIR).as_posix(),
            "context": config.SITE_CONTEXT_DIR.relative_to(config.SITE_DIR).as_posix(),
            "unplaced": int(df["geo_county_geoid"].isna().sum())}
    write({**meta, "us": us_rec, "rows": recs["state"]}, "state.json")
    _write_levels(write, recs, {"v": build_id}, layers)
    remove_stale(out_dir, written)   # files from an older build that this one did not write
    return {"areas": {lvl: len(r) for lvl, r in recs.items()}, "files": len(written), "tables": tables, "us": us_rec}
