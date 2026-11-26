"""Resident context for each area: ACS 2020-2024 5-year estimates and IRS SOI tax year 2023.

Reads the files in data/external/ written by `python3 -m pipeline.fetch_external`.

ACS: every measure keeps its 90% margin of error. A measure is flagged as low
reliability when its coefficient of variation (MOE / 1.645 / estimate) is above 30%,
or when the estimate is zero with a non-zero margin. Shares use the Census formula for
the MOE of a proportion (falling back to the ratio formula when the first is undefined).

SOI: county file for states and counties (US = sum of states); ZIP code file for ZCTAs,
matched on the five-digit code. ZIP codes are postal routes and ZCTAs are Census
approximations of them, so the match is close but not exact; ZIPs with fewer than 100
returns are not published by SOI.
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd

from pipeline import config

# key -> (kind, numerator variables, denominator variables)
ACS_MEASURES = {
    "pop": ("count", ["B01003_001"], None),
    "adults": ("count", ["B09021_001"], None),      # adults 18+ living in households
    "hh": ("count", ["B11001_001"], None),
    "age": ("median", ["B01002_001"], None),
    "age65": ("share", ["B09020_001"], ["B01003_001"]),
    "income": ("median", ["B19013_001"], None),
    "poverty": ("share", ["B17001_002"], ["B17001_001"]),
    "unemp": ("share", ["B23025_005"], ["B23025_003"]),
    "white": ("share", ["B03002_003"], ["B03002_001"]),
    "black": ("share", ["B03002_004"], ["B03002_001"]),
    "asian": ("share", ["B03002_006"], ["B03002_001"]),
    "hisp": ("share", ["B03002_012"], ["B03002_001"]),
    "fborn": ("share", ["B05002_013"], ["B05002_001"]),
    "lep": ("share", ["C16002_004", "C16002_007", "C16002_010", "C16002_013"], ["C16002_001"]),
    "ba": ("share", ["B15003_022", "B15003_023", "B15003_024", "B15003_025"], ["B15003_001"]),
    "selfemp": ("share", ["B19053_002"], ["B19053_001"]),
    "internet": ("share", ["B28002_002"], ["B28002_001"]),
    "snap": ("share", ["B22001_002"], ["B22001_001"]),
}
LOW_CV = 0.30
Z90 = 1.645
# Census "jam values": estimate not available / too few cases / top-coded margins.
_NA_CODES = {-999999999, -888888888, -666666666, -333333333, -222222222}


def _geoid(df: pd.DataFrame, level: str) -> pd.Series:
    if level == "us":
        return pd.Series("US", index=df.index)
    if level == "state":
        return df["state"]
    if level == "county":
        return df["state"] + df["county"]
    if level == "tract":
        return df["state"] + df["county"] + df["tract"]
    return df["zip code tabulation area"]


def read_acs_raw(level: str) -> pd.DataFrame:
    d = config.EXTERNAL_DIR / "acs"
    files = sorted((d / "tract").glob("*.json")) if level == "tract" else [d / f"{level}.json"]
    frames = []
    for f in files:
        rows = json.loads(f.read_text())
        frames.append(pd.DataFrame(rows[1:], columns=rows[0]))
    df = pd.concat(frames, ignore_index=True)
    df.index = _geoid(df, level).astype(str)
    df.index.name = "geoid"
    num = [c for c in df.columns if c[:1] in "BC" and c[-1] in "EM" and "_" in c]
    out = df[num].apply(pd.to_numeric, errors="coerce")
    est = [c for c in num if c.endswith("E")]
    moe = [c for c in num if c.endswith("M")]
    out[est] = out[est].mask(out[est].isin(_NA_CODES) | (out[est] < -1e8))
    out[moe] = out[moe].mask(out[moe] == -555555555, 0)            # controlled: no sampling error
    out[moe] = out[moe].mask(out[moe].isin(_NA_CODES) | (out[moe] < -1e8))
    out["NAME"] = df.get("NAME")
    return out


def acs_measures(raw: pd.DataFrame) -> pd.DataFrame:
    """One column per measure plus <measure>_moe and <measure>_low (bool)."""
    out = pd.DataFrame(index=raw.index)
    est = lambda vs: raw[[v + "E" for v in vs]].sum(axis=1, min_count=len(vs))
    moe = lambda vs: np.sqrt((raw[[v + "M" for v in vs]] ** 2).sum(axis=1, min_count=len(vs)))
    for key, (kind, num, den) in ACS_MEASURES.items():
        x, mx = est(num), moe(num)
        if kind == "share":
            y, my = est(den), moe(den)
            p = (x / y).where(y > 0)
            inner = mx ** 2 - p ** 2 * my ** 2
            m = np.sqrt(inner.where(inner >= 0, mx ** 2 + p ** 2 * my ** 2)) / y
            value = p
        else:
            value, m = x, mx
        cv = (m / Z90) / value
        low = (cv > LOW_CV) | ((value == 0) & (m > 0))
        out[key] = value
        out[key + "_moe"] = m.where(value.notna())
        out[key + "_low"] = low.fillna(False) & value.notna()
    return out


def acs(level: str) -> pd.DataFrame:
    return acs_measures(read_acs_raw(level))


# ---------------------------------------------------------------------------
# IRS SOI
# ---------------------------------------------------------------------------

SOI_COLUMNS = {   # output name -> SOI variable (first one present is used)
    "returns": ["N1"],
    "prep": ["PREP"],              # returns with a paid preparer's signature
    "efile": ["ELF"],              # electronically filed returns
    "vita": ["TOTAL_VITA"],        # volunteer-prepared returns (VITA + TCE)
    "eitc": ["N59660"],            # returns with the earned income credit
    "agi": ["A00100"],             # adjusted gross income, $ thousands
}


def _soi_frame(raw: pd.DataFrame) -> pd.DataFrame:
    cols = {c.upper(): c for c in raw.columns}
    out = pd.DataFrame(index=raw.index)
    for name, options in SOI_COLUMNS.items():
        src = next((cols[o] for o in options if o in cols), None)
        out[name] = pd.to_numeric(raw[src], errors="coerce") if src else np.nan
    return out


def _read_soi(name: str) -> pd.DataFrame:
    path = config.EXTERNAL_DIR / "soi" / name
    raw = pd.read_csv(path, dtype=str, encoding="latin-1")
    raw.columns = [c.strip() for c in raw.columns]
    return raw


def soi_measures(df: pd.DataFrame) -> pd.DataFrame:
    out = df[["returns", "prep", "efile", "vita", "eitc"]].copy()
    n = df["returns"].where(df["returns"] > 0)
    out["prep_share"] = df["prep"] / n
    out["vita_share"] = df["vita"] / n
    out["eitc_share"] = df["eitc"] / n
    out["efile_share"] = df["efile"] / n
    out["agi_avg"] = df["agi"] * 1000 / n
    return out


def soi_county() -> pd.DataFrame:
    """Index: 'US', 2-digit state FIPS, 5-digit county GEOID."""
    y = str(config.SOI_YEAR)[2:]
    raw = _read_soi(f"{y}incyallnoagi.csv")
    cols = {c.upper(): c for c in raw.columns}
    st = raw[cols["STATEFIPS"]].str.strip().str.zfill(2)
    co = raw[cols["COUNTYFIPS"]].str.strip().str.zfill(3)
    if "AGI_STUB" in cols:   # keep the all-incomes rows only
        raw = raw[pd.to_numeric(raw[cols["AGI_STUB"]], errors="coerce").fillna(0).eq(0)]
        st, co = st.loc[raw.index], co.loc[raw.index]
    vals = _soi_frame(raw)
    is_state = co.eq("000") & st.ne("00")
    states = vals[is_state].set_axis(st[is_state])
    counties = vals[~co.eq("000")].set_axis((st + co)[~co.eq("000")])
    us = states.sum().to_frame("US").T
    return soi_measures(pd.concat([us, states, counties]))


def soi_zip() -> pd.DataFrame:
    """Index: 5-digit ZIP code (used for the ZCTA with the same code)."""
    y = str(config.SOI_YEAR)[2:]
    raw = _read_soi(f"{y}zpallnoagi.csv")
    cols = {c.upper(): c for c in raw.columns}
    if "AGI_STUB" in cols:
        raw = raw[pd.to_numeric(raw[cols["AGI_STUB"]], errors="coerce").fillna(0).eq(0)]
    z = raw[cols["ZIPCODE"]].str.strip().str.zfill(5)
    keep = ~z.isin(["00000", "99999"])
    vals = _soi_frame(raw[keep]).set_axis(z[keep])
    vals = vals.groupby(level=0).sum(min_count=1)
    return soi_measures(vals)


def have_acs() -> bool:
    d = config.EXTERNAL_DIR / "acs"
    return all((d / f"{l}.json").exists() for l in ("us", "state", "county", "zcta")) and any((d / "tract").glob("*.json"))


def have_soi() -> bool:
    y = str(config.SOI_YEAR)[2:]
    d = config.EXTERNAL_DIR / "soi"
    return (d / f"{y}incyallnoagi.csv").exists() and (d / f"{y}zpallnoagi.csv").exists()


def context() -> dict:
    """{'acs': {level: DataFrame}, 'soi': {'county': DataFrame, 'zip': DataFrame}} (missing parts are empty)."""
    out = {"acs": {}, "soi": {}}
    if have_acs():
        for level in ("us", "state", "county", "tract", "zcta"):
            out["acs"][level] = acs(level)
    else:
        print("note: no ACS files in data/external/acs (run pipeline.fetch_external); profiles will lack demographics")
    if have_soi():
        out["soi"]["county"] = soi_county()
        out["soi"]["zip"] = soi_zip()
    else:
        print("note: no SOI files in data/external/soi (run pipeline.fetch_external); profiles will lack tax-filing data")
    return out


if __name__ == "__main__":
    ctx = context()
    for level, df in ctx["acs"].items():
        low = df[[c for c in df.columns if c.endswith("_low")]].mean().round(3)
        print(f"ACS {level}: {len(df):,} areas; share flagged low reliability (max) {low.max():.1%}")
    for name, df in ctx["soi"].items():
        print(f"SOI {name}: {len(df):,} rows; returns {df['returns'].sum():,.0f}")


# ---------------------------------------------------------------------------
# IRS SOI counts for the competitive-analysis report (pipeline.market)
# ---------------------------------------------------------------------------

# output name -> SOI variable. All are counts of returns except *_amt and agi ($ thousands),
# so any set of areas can be added up.
MARKET_SOI = {
    "n1": "N1",            # returns
    "prep": "PREP",        # with a paid preparer's signature
    "elf": "ELF",          # filed electronically
    "cprep": "CPREP",      # computer-prepared paper returns
    "vita": "TOTAL_VITA",  # volunteer-prepared (VITA + TCE)
    "eitc": "N59660",      # earned income credit
    "schc": "N00900",      # business or professional income (Schedule C)
    "schc_amt": "A00900",  # its amount, $ thousands
    "farm": "SCHF",        # farm returns (Schedule F)
    "se": "N09400",        # self-employment tax
    "pship": "N26270",     # partnership / S-corporation income
    "itemized": "N04470",  # itemized deductions
    "elderly": "ELDERLY",  # primary taxpayer 60 or older
    "rac": "RAC",          # refund anticipation checks
    "agi": "A00100",       # adjusted gross income, $ thousands
}


def _market_frame(raw: pd.DataFrame) -> pd.DataFrame:
    cols = {c.upper(): c for c in raw.columns}
    out = pd.DataFrame(index=raw.index)
    for name, var in MARKET_SOI.items():
        out[name] = pd.to_numeric(raw[cols[var]], errors="coerce") if var in cols else np.nan
    return out


def have_soi_county(year: int) -> bool:
    return (config.EXTERNAL_DIR / "soi" / f"{str(year)[2:]}incyallnoagi.csv").exists()


def soi_county_counts(year: int | None = None) -> pd.DataFrame:
    """MARKET_SOI counts for a tax year (default config.SOI_YEAR). Index: 'US', 2-digit
    state FIPS, 5-digit county GEOID (as the IRS wrote it that year: older files have the
    old Connecticut counties). Variables missing from an older file are NaN."""
    y = str(year or config.SOI_YEAR)[2:]
    raw = _read_soi(f"{y}incyallnoagi.csv")
    cols = {c.upper(): c for c in raw.columns}
    if "AGI_STUB" in cols:
        raw = raw[pd.to_numeric(raw[cols["AGI_STUB"]], errors="coerce").fillna(0).eq(0)]
    st = raw[cols["STATEFIPS"]].str.strip().str.zfill(2)
    co = raw[cols["COUNTYFIPS"]].str.strip().str.zfill(3)
    vals = _market_frame(raw)
    is_state = co.eq("000") & st.ne("00")
    states = vals[is_state].set_axis(st[is_state])
    counties = vals[~co.eq("000")].set_axis((st + co)[~co.eq("000")])
    us = states.sum().to_frame("US").T
    return pd.concat([us, states, counties])


def soi_zip_counts() -> pd.DataFrame:
    """MARKET_SOI counts by 5-digit ZIP code (ZIPs SOI pools as 99999 are dropped)."""
    y = str(config.SOI_YEAR)[2:]
    raw = _read_soi(f"{y}zpallnoagi.csv")
    cols = {c.upper(): c for c in raw.columns}
    if "AGI_STUB" in cols:
        raw = raw[pd.to_numeric(raw[cols["AGI_STUB"]], errors="coerce").fillna(0).eq(0)]
    z = raw[cols["ZIPCODE"]].str.strip().str.zfill(5)
    keep = ~z.isin(["00000", "99999"])
    vals = _market_frame(raw[keep]).set_axis(z[keep])
    return vals.groupby(level=0).sum(min_count=1)


# ---------------------------------------------------------------------------
# Census population estimates (pipeline.trends)
# ---------------------------------------------------------------------------

def popest_path():
    v = config.POPEST_VINTAGE
    return config.EXTERNAL_DIR / "popest" / f"co-est{v}-alldata.csv"


def have_popest() -> bool:
    return popest_path().exists()


def popest() -> pd.DataFrame:
    """July 1 resident population estimates, one column per year 2020..vintage.
    Index: 'US' (sum of the states and DC), 2-digit state FIPS, 5-digit county GEOID."""
    raw = pd.read_csv(popest_path(), dtype=str, encoding="latin-1")
    raw.columns = [c.strip().upper() for c in raw.columns]
    years = sorted(int(c[11:]) for c in raw.columns if c.startswith("POPESTIMATE") and c[11:].isdigit())
    vals = pd.DataFrame({y: pd.to_numeric(raw[f"POPESTIMATE{y}"], errors="coerce") for y in years}, index=raw.index)
    st = raw["STATE"].str.strip().str.zfill(2)
    co = raw["COUNTY"].str.strip().str.zfill(3)
    lev = raw["SUMLEV"].str.strip().astype(int)
    states = vals[lev.eq(40)].set_axis(st[lev.eq(40)])
    counties = vals[lev.eq(50)].set_axis((st + co)[lev.eq(50)])
    us = states.sum().to_frame("US").T
    return pd.concat([us, states, counties])
