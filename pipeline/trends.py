"""Trend and comparison files for the market-analysis page (docs/market.html) and the
map's left-panel area summary. Written by pipeline.market.build into docs/data/market/trend/:

  us.json      the US and every state; US percentiles of the comparison measures for
               counties and for states
  <st>.json    the state and its counties

Each area row:
  n    name (a: the state's postal abbreviation)
  pop  Census population estimates, July 1 of each year in "pop_years" (null without the file)
  acs  ACS 5-year population, and median household income
  s    IRS SOI county file, one list per year in "soi_years" (null when the area is missing
       that year, e.g. Connecticut's planning regions before the IRS used them), fields in
       "soi_fields"; agi in $ thousands
  p    provider records registered in the area: fields in "p_fields"; act = active
       tax-preparer (ERO) records with accepted returns in the season (market.active_flags),
       acc = their accepted returns, all = accepted returns of every record

Comparison measures (MEASURES) are computed here for the percentile tables and again in
the browser (docs/market-report.js) for the areas shown; keep the two definitions alike.
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from pipeline import area_stats, census, config

SOI_TREND = ["n1", "prep", "eitc", "agi", "schc", "vita"]
P_FIELDS = ["rec", "act0", "act1", "act2", "acc0", "acc1", "acc2", "all0", "all1", "all2"]
MEASURES = ["pop", "popchg", "n1chg", "prepchg", "eitcchg", "prep_share", "eitc_share", "schc_share",
            "agi_avg", "income", "per_active", "accchg"]


def soi_years() -> list[int]:
    ys = [y for y in config.SOI_TREND_YEARS if census.have_soi_county(y)]
    return ys + [config.SOI_YEAR]


def soi_series(years: list[int]) -> dict[int, pd.DataFrame]:
    out = {}
    for y in years:
        out[y] = census.soi_county_counts(y)[SOI_TREND]
    return out


def _clean(v):
    if v is None:
        return None
    try:
        f = float(v)
    except (TypeError, ValueError):
        return None
    return int(round(f)) if np.isfinite(f) else None


def measures(pop: pd.DataFrame | None, acs: pd.DataFrame, soi: dict[int, pd.DataFrame],
             prov: pd.DataFrame, ids: pd.Index) -> pd.DataFrame:
    """Comparison measures for the areas in ids (same rules as market-report.js)."""
    years = sorted(soi)
    last, first = soi[years[-1]].reindex(ids), soi[years[0]].reindex(ids) if len(years) > 1 else None
    out = pd.DataFrame(index=ids)
    if pop is not None:
        p = pop.reindex(ids)
        out["pop"] = p.iloc[:, -1].fillna(acs["pop"].reindex(ids))
        out["popchg"] = p.iloc[:, -1] / p.iloc[:, 0].where(p.iloc[:, 0] > 0) - 1
    else:
        out["pop"] = acs["pop"].reindex(ids)
        out["popchg"] = np.nan
    for k in ("n1", "prep", "eitc"):
        out[f"{k}chg"] = (last[k] / first[k].where(first[k] > 0) - 1) if first is not None else np.nan
    n = last["n1"].where(last["n1"] > 0)
    out["prep_share"] = last["prep"] / n
    out["eitc_share"] = last["eitc"] / n
    out["schc_share"] = last["schc"] / n
    out["agi_avg"] = last["agi"] * 1000 / n
    out["income"] = acs["income"].reindex(ids)
    pr = prov.reindex(ids).fillna(0)
    out["per_active"] = (last["prep"] / pr["act1"].where(pr["act1"] > 0)).where(last["prep"] >= 100)
    out["accchg"] = pr["acc1"] / pr["acc0"].where(pr["acc0"] > 0) - 1
    return out


def build(write, build_id: str, prov: pd.DataFrame, pct_table) -> dict:
    """prov: provider totals (columns P_FIELDS) indexed by 'US', state FIPS and county GEOID.
    write(obj, rel_path) writes a JSON file; pct_table(Series) -> percentile list."""
    from pipeline import areas
    years = soi_years()
    soi = soi_series(years)
    pop = census.popest() if census.have_popest() else None
    acs = pd.concat([census.acs(l)[["pop", "income"]] for l in ("us", "state", "county")])
    acs = acs[~acs.index.duplicated()]
    st_layer = areas.read_layer("state", geometry=False)
    co_layer = areas.read_layer("county", geometry=False)
    names = {"US": "United States", **dict(zip(st_layer["geoid"], st_layer["name"])),
             **{g: f"{n}, {a}" if a else n for g, n, a in zip(co_layer["geoid"], co_layer["name"], co_layer["abbr"])}}
    if not (co_layer["abbr"] != "").any():
        abbr = dict(zip(st_layer["geoid"], st_layer["abbr"]))
        names.update({g: f"{n}, {abbr.get(g[:2], '')}".rstrip(", ") for g, n in zip(co_layer["geoid"], co_layer["name"])})

    st_abbr = dict(zip(st_layer["geoid"], st_layer["abbr"]))

    def row(gid):
        r = {"n": names.get(gid, gid)}
        if len(gid) == 2:
            r["a"] = st_abbr.get(gid, "")
        r["pop"] = [_clean(v) for v in pop.loc[gid]] if pop is not None and gid in pop.index else None
        a = acs.loc[gid] if gid in acs.index else None
        r["acs"] = [_clean(a["pop"]), _clean(a["income"])] if a is not None else None
        r["s"] = [[_clean(v) for v in soi[y].loc[gid]] if gid in soi[y].index else None for y in years]
        p = prov.loc[gid] if gid in prov.index else None
        r["p"] = [_clean(p[f]) for f in P_FIELDS] if p is not None else [0] * len(P_FIELDS)
        return r

    states = sorted(g for g in st_layer["geoid"] if g in acs.index or g in prov.index)
    counties = sorted(co_layer["geoid"])
    head = {"v": build_id, "pop_years": [int(c) for c in pop.columns] if pop is not None else [],
            "pop_source": f"Census population estimates, vintage {config.POPEST_VINTAGE}" if pop is not None else "",
            "soi_years": years, "soi_fields": SOI_TREND, "p_fields": P_FIELDS, "acs": f"ACS {config.ACS_YEAR - 4}–{config.ACS_YEAR}",
            "context": config.SITE_CONTEXT_DIR.relative_to(config.SITE_DIR).as_posix(),
            "release": config.RELEASE, "seasons": area_stats.season_labels()}
    m_co = measures(pop, acs, soi, prov, pd.Index(counties))
    # States compared with states: the 50 states and DC (the SOI county file has no territories).
    m_st = measures(pop, acs, soi, prov, pd.Index([g for g in states if g in soi[years[-1]].index]))
    pct = {"county": {k: pct_table(m_co[k]) for k in MEASURES}, "state": {k: pct_table(m_st[k]) for k in MEASURES}}
    write({**head, "measures": MEASURES, "pct": pct, "rows": {g: row(g) for g in ["US"] + states}}, "trend/us.json")
    by_state = {}
    for g in counties:
        by_state.setdefault(g[:2], []).append(g)
    for st, gs in by_state.items():
        write({**head, "state": st, "rows": {g: row(g) for g in [st] + gs}}, f"trend/{st}.json")
    have = sum(1 for g in counties if pop is not None and g in pop.index)
    print(f"  trends: SOI years {years}; population estimates {'for ' + format(have, ',') + ' counties' if pop is not None else 'missing (run pipeline.fetch_external)'}")
    return {"soi_years": years, "pop": pop is not None, "states": len(by_state)}
