"""Data for the competitive-analysis report (docs/analysis.html) and the right-panel builder.

docs/data/market/   (rewritten by every build; every file carries the build id "v")
  bench.json             field lists, US and state totals, US percentiles, multi-office brands
  county/<GEOID>.json    one row per mapped provider record in the county (fields in "f")
  areas/county.json      every county: SOI counts, population, main ZCTAs
  areas/zcta/<zz>.json   ZCTAs by first two digits: SOI counts, point, main county, population
  areas/tract/<st>.json  tracts by state: SOI counts (estimated), point, population
  trend/us.json, trend/<st>.json   trends and comparison measures (pipeline.trends)

Resident figures are IRS SOI tax year 2023 counts (census.MARKET_SOI), so any set of areas
can be summed. Counties use the SOI county file. ZCTAs use the SOI ZIP file with the same
code. Tracts have no SOI file: ZIP figures are split across tracts and then scaled so the
tracts of each county add up to the county file.

How a ZIP is split across tracts:
  - HUD-USPS ZIP-tract crosswalk (RES_RATIO), when a file is in data/external/hud/;
  - otherwise a population-weighted overlay of the ZCTA and tract boundary files: each
    tract's ACS population is spread over its area, and a ZCTA's residents are split by the
    population of its pieces. Cached per state in data/interim/xwalk/.
The same pieces give each ZCTA a population-weighted center and a main county.

Active record: an ERO record with accepted returns in the season that is not also a
software developer or online filer (Intuit, TaxAct, payroll companies...). Transmitters and
reporting agents stay in: most are local practices. (The "local filing ratio" of the area
profiles keeps its stricter rule, area_stats.NOT_LOCAL.)

The extract's balance-due and EFT counts are all zero (June 2026), so they are not written.

Run:  python3 -m pipeline.market xwalk     build the overlay cache (resumable; ~2-4 min)
      python3 -m pipeline.market           write docs/data/market/ for the current build
"""
from __future__ import annotations

import json
import math
import sys
import time
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline import area_stats, areas, brands, census, config, trends

OUT_DIR = config.SITE_DATA_DIR / "market"
XWALK_DIR = config.INTERIM_DIR / "xwalk"
HUD_DIR = config.EXTERNAL_DIR / "hud"
EQUAL_AREA = 6933           # EASE-Grid 2.0, equal-area everywhere (incl. Alaska, Hawaii)
RING_MILES = 10
MILE_KM = 1.609344
SOI_FIELDS = list(census.MARKET_SOI)
PCTS = list(range(0, 101, 5))
SEASONS = area_stats.SEASONS        # prv2, prv1, ytd = 2024, 2025, 2026 to the extract date
ROLE_COLS = ["is_ero", "is_transmitter", "is_software_developer", "is_isp", "is_reporting_agent",
             "is_online_filer", "is_large_taxpayer"]
FIRM_FIELDS = ["k", "id", "n", "l", "b", "c", "z", "t", "x", "y", "p", "s", "r",
               "a0", "a1", "a2", "t0", "t1", "t2", "j0", "j1", "j2", "cr", "f94", "ay", "ad", "ap"]
NOT_ACTIVE_ROLES = ["is_software_developer", "is_online_filer"]


# ---------------------------------------------------------------------------
# ZCTA x tract overlay
# ---------------------------------------------------------------------------

def _xwalk_path(st: str) -> Path:
    return XWALK_DIR / f"{st}.csv"


def build_xwalk(budget_s: float = 150.0) -> bool:
    """Write data/interim/xwalk/<st>.csv (zcta, tract, share of the tract's area, piece area
    in km2, piece center) for states not yet done. Returns True when every state is done."""
    import geopandas as gpd
    import shapely
    t0 = time.time()
    XWALK_DIR.mkdir(parents=True, exist_ok=True)
    tracts = areas.read_layer("tract")
    todo = sorted(s for s in tracts["state"].unique() if not _xwalk_path(s).exists())
    if not todo:
        return True
    zctas = areas.read_layer("zcta")[["geoid", "geometry"]].to_crs(EQUAL_AREA)
    zctas = zctas.rename(columns={"geoid": "zcta"})
    for st in todo:
        if time.time() - t0 > budget_s:
            print(f"  stopping for now: {len(todo) - todo.index(st)} states left (run again)")
            return False
        t = tracts.loc[tracts["state"] == st, ["geoid", "geometry"]].to_crs(EQUAL_AREA)
        t = t.rename(columns={"geoid": "tract"}).reset_index(drop=True)
        pairs = gpd.sjoin(t, zctas, predicate="intersects", how="inner")
        ta = t.geometry.values[pairs.index.values]
        za = zctas.geometry.values[pairs["index_right"].values]
        inter = shapely.intersection(ta, za)
        area = shapely.area(inter)
        share = area / np.maximum(shapely.area(ta), 1e-9)
        keep = share > 1e-5
        cen = gpd.GeoSeries(shapely.point_on_surface(inter[keep]), crs=EQUAL_AREA).to_crs(4326)
        out = pd.DataFrame({"zcta": pairs["zcta"].values[keep], "tract": pairs["tract"].values[keep],
                            "share": np.round(share[keep], 6), "km2": np.round(area[keep] / 1e6, 5),
                            "x": np.round(cen.x.values, 5), "y": np.round(cen.y.values, 5)})
        # Tracts no ZCTA touches (water, generalization gaps) are left out.
        out.to_csv(_xwalk_path(st), index=False)
        print(f"  {st}: {len(t):,} tracts, {len(out):,} pieces ({time.time() - t0:.0f}s)")
    return True


def have_inputs() -> bool:
    return any(XWALK_DIR.glob("*.csv")) and census.have_soi() and census.have_acs()


def read_xwalk() -> pd.DataFrame:
    parts = sorted(XWALK_DIR.glob("*.csv"))
    if not parts:
        raise FileNotFoundError("no overlay cache: run  python3 -m pipeline.market xwalk")
    df = pd.concat([pd.read_csv(p, dtype={"zcta": str, "tract": str}) for p in parts], ignore_index=True)
    return df


def hud_weights() -> pd.DataFrame | None:
    """ZIP -> tract residential ratios from a HUD-USPS crosswalk file in data/external/hud/
    (columns ZIP, TRACT, RES_RATIO; .csv or .xlsx), or None."""
    files = sorted(HUD_DIR.glob("*.csv")) + sorted(HUD_DIR.glob("*.xlsx")) if HUD_DIR.exists() else []
    if not files:
        return None
    f = files[-1]
    raw = pd.read_csv(f, dtype=str) if f.suffix == ".csv" else pd.read_excel(f, dtype=str)
    cols = {c.upper(): c for c in raw.columns}
    w = pd.DataFrame({"zcta": raw[cols["ZIP"]].str.zfill(5), "tract": raw[cols["TRACT"]].str.zfill(11),
                      "w": pd.to_numeric(raw[cols["RES_RATIO"]], errors="coerce").fillna(0)})
    w = w[w["w"] > 0]
    print(f"  ZIP-tract weights from HUD file {f.name} ({len(w):,} rows)")
    return w


def overlay_weights(xw: pd.DataFrame, tract_pop: pd.Series) -> pd.DataFrame:
    """Pieces with their population and each ZCTA's split over tracts (w sums to 1 per ZCTA)."""
    xw = xw.copy()
    xw["pop"] = xw["share"] * xw["tract"].map(tract_pop).fillna(0)
    zpop = xw.groupby("zcta")["pop"].transform("sum")
    zkm = xw.groupby("zcta")["km2"].transform("sum")
    xw["w"] = np.where(zpop > 0, xw["pop"] / zpop.where(zpop > 0, 1), xw["km2"] / zkm.where(zkm > 0, 1))
    return xw


def zcta_info(xw: pd.DataFrame, layer) -> pd.DataFrame:
    """Per ZCTA: population, population-weighted center (else a point inside), main county."""
    g = xw.assign(co=xw["tract"].str[:5], wx=xw["x"] * xw["pop"], wy=xw["y"] * xw["pop"])
    s = g.groupby("zcta").agg(pop=("pop", "sum"), wx=("wx", "sum"), wy=("wy", "sum"))
    out = pd.DataFrame(index=pd.Index(layer["geoid"], name="zcta"))
    rp = layer.geometry.representative_point()
    out["x"] = np.round(rp.x.values, 4)
    out["y"] = np.round(rp.y.values, 4)
    out = out.join(s)
    ok = out["pop"] > 0
    out.loc[ok, "x"] = (out.loc[ok, "wx"] / out.loc[ok, "pop"]).round(4)
    out.loc[ok, "y"] = (out.loc[ok, "wy"] / out.loc[ok, "pop"]).round(4)
    byco = g.groupby(["zcta", "co"])[["pop", "km2"]].sum().reset_index()
    byco = byco.sort_values(["zcta", "pop", "km2"], ascending=[True, False, False]).drop_duplicates("zcta")
    out["county"] = byco.set_index("zcta")["co"]
    out["pop"] = out["pop"].fillna(0)
    return out.drop(columns=["wx", "wy"])


def tract_estimates(zip_soi: pd.DataFrame, w: pd.DataFrame, county_soi: pd.DataFrame,
                    tract_ids: pd.Index, tract_pop: pd.Series) -> pd.DataFrame:
    """SOI counts per tract: ZIP counts split by w (zcta, tract, w), then scaled so the tracts
    of each county add up to the county file (tracts get the county's figures by population
    when the ZIP split leaves the county empty)."""
    vals = zip_soi.fillna(0)
    m = w[["zcta", "tract", "w"]].merge(vals, left_on="zcta", right_index=True, how="inner")
    est = m[SOI_FIELDS].multiply(m["w"], axis=0).groupby(m["tract"]).sum()
    est = est.reindex(tract_ids).fillna(0)
    co = pd.Series(est.index.str[:5], index=est.index)
    pop = tract_pop.reindex(est.index).fillna(0)
    sums = est.groupby(co).transform("sum")
    copop = pop.groupby(co).transform("sum")
    target = county_soi.reindex(co.values).set_axis(est.index).fillna(0)[SOI_FIELDS]
    by_split = est / sums.where(sums > 0)
    by_pop = (pop / copop.where(copop > 0)).to_numpy()[:, None] * np.ones((1, len(SOI_FIELDS)))
    share = by_split.where(sums > 0, pd.DataFrame(by_pop, index=est.index, columns=SOI_FIELDS)).fillna(0)
    return share * target


# ---------------------------------------------------------------------------
# provider records
# ---------------------------------------------------------------------------

def _num(df, col):
    return pd.to_numeric(df[col], errors="coerce").fillna(0).astype("int64") if col in df else \
        pd.Series(0, index=df.index, dtype="int64")


def _bool(df, col):
    return df[col].fillna(False).astype(bool) if col in df else pd.Series(False, index=df.index)


def local_ero(df) -> pd.Series:
    return _bool(df, "is_ero") & ~pd.concat([_bool(df, c) for c in area_stats.NOT_LOCAL], axis=1).any(axis=1)


def competitor(df) -> pd.Series:
    """ERO records that are not software developers or online filers."""
    return _bool(df, "is_ero") & ~pd.concat([_bool(df, c) for c in NOT_ACTIVE_ROLES], axis=1).any(axis=1)


def active_flags(df) -> pd.DataFrame:
    ok = competitor(df)
    return pd.DataFrame({f"act{i}": ok & (_num(df, f"{s}_act_ret") > 0) for i, s in enumerate(SEASONS)})


def firm_rows(df: pd.DataFrame, names: list, legal: list, groups: pd.Series) -> pd.DataFrame:
    """One row per record (df in map order; k = position in points.json)."""
    out = pd.DataFrame(index=df.index)
    out["k"] = np.arange(len(df))
    out["id"] = df["cust_id"].astype("int64")
    out["n"] = names
    out["l"] = legal
    out["b"] = groups.values
    out["c"] = df["city"].astype(str).values
    out["z"] = df["geo_zcta"].astype("string").fillna("").values
    out["t"] = df["geo_tract_geoid"].astype("string").fillna("").values
    out["x"] = df["geo_lon"].round(5).values
    out["y"] = df["geo_lat"].round(5).values
    out["p"] = (df["geo_precision"] == "zip").astype(int).values
    out["s"] = df["firm_size"].map({s: i for i, s in enumerate(area_stats.SIZES)}).fillna(0).astype(int).values
    bits = np.zeros(len(df), dtype=np.int64)
    for i, c in enumerate(ROLE_COLS):
        bits |= _bool(df, c).to_numpy().astype(np.int64) << i
    out["r"] = bits
    for i, s in enumerate(SEASONS):
        out[f"a{i}"] = _num(df, f"{s}_act_ret").values
        out[f"t{i}"] = _num(df, f"{s}_trnsmt_ret").values
        out[f"j{i}"] = _num(df, f"{s}_rej_ret").values
    cr = np.zeros(len(df), dtype=np.int64)
    for i, k in enumerate("cea"):
        cr |= (_num(df, f"partners_prof_{k}") > 0).to_numpy().astype(np.int64) << i
    out["cr"] = cr
    forms = df["ero_forms"].astype("string").fillna("") if "ero_forms" in df else pd.Series("", index=df.index)
    out["f94"] = forms.str.contains(r"(?:^|;)\s*94[0-9X]", regex=True).fillna(False).astype(int).values
    out["ay"] = pd.to_datetime(df["app_submit_date"], errors="coerce").dt.year.fillna(0).astype(int).values
    # Business address for the report's map pop-up: street line ("ad") and "ST 12345" ("ap").
    txt = lambda c: df[c].astype("string").fillna("").str.strip() if c in df else pd.Series("", index=df.index)
    out["ad"] = (txt("busn_addr1") + " " + txt("busn_addr2")).str.strip().values
    out["ap"] = (txt("busn_state") + " " + txt("busn_postal").str[:5]).str.strip().values
    return out


# ---------------------------------------------------------------------------
# rings and percentiles
# ---------------------------------------------------------------------------

def _km(x1, y1, x2, y2):
    """Distance in km (equirectangular; fine within a few dozen km)."""
    kx = 111.32 * np.cos(np.radians((y1 + y2) / 2))
    return np.hypot((x2 - x1) * kx, (y2 - y1) * 110.57)


def ring_counts(px, py, qx, qy, qw, radius_km):
    """For each point p: sum of weights qw of points q within radius_km (grid buckets)."""
    cell = 0.25
    gx = np.floor(qx / cell).astype(np.int64)
    gy = np.floor(qy / cell).astype(np.int64)
    order = np.lexsort((gy, gx))
    keys = gx[order] * 100000 + gy[order]
    uniq, start = np.unique(keys, return_index=True)
    end = np.r_[start[1:], len(keys)]
    span = {int(k): (s, e) for k, s, e in zip(uniq, start, end)}
    qxo, qyo, qwo = qx[order], qy[order], qw[order]
    out = np.zeros(len(px))
    for i in range(len(px)):
        cx, cy = math.floor(px[i] / cell), math.floor(py[i] / cell)
        rx = int(math.ceil(radius_km / (111.32 * max(math.cos(math.radians(py[i])), 0.2) * cell)))
        ry = int(math.ceil(radius_km / (110.57 * cell)))
        tot = 0.0
        for a in range(cx - rx, cx + rx + 1):
            for b in range(cy - ry, cy + ry + 1):
                se = span.get(a * 100000 + b)
                if se is None:
                    continue
                s, e = se
                d = _km(px[i], py[i], qxo[s:e], qyo[s:e])
                tot += qwo[s:e][d <= radius_km].sum()
        out[i] = tot
    return out


def shares(soi: pd.DataFrame) -> pd.DataFrame:
    n = soi["n1"].where(soi["n1"] > 0)
    out = pd.DataFrame(index=soi.index)
    out["prep_share"] = soi["prep"] / n
    out["schc_share"] = soi["schc"] / n
    out["farm_share"] = soi["farm"] / n
    out["se_share"] = soi["se"] / n
    out["pship_share"] = soi["pship"] / n
    out["vita_share"] = soi["vita"] / n
    out["eitc_share"] = soi["eitc"] / n
    out["switch_share"] = ((soi["elf"] + soi["cprep"] - soi["prep"] - soi["vita"]).clip(lower=0)) / n
    return out


def pct_table(values: pd.Series) -> list | None:
    v = values.replace([np.inf, -np.inf], np.nan).dropna()
    if len(v) < 20:
        return None
    q = np.percentile(v.to_numpy(), PCTS)
    return [round(float(x), 4) for x in q]


# ---------------------------------------------------------------------------
# writing
# ---------------------------------------------------------------------------

def _int_list(row) -> list:
    return [None if (v is None or (isinstance(v, float) and not np.isfinite(v))) else int(round(float(v))) for v in row]


def build(df: pd.DataFrame, build_id: str, out_dir: Path | None = None, names=None, legal=None) -> dict:
    """df: the site's firms in map order (build_site.site_frame)."""
    from pipeline.build_site import remove_stale
    out_dir = out_dir or OUT_DIR
    t0 = time.time()
    written = set()

    def write(obj, rel):
        _dump(obj, out_dir / rel)
        written.add(rel)

    names = names if names is not None else df["name"].astype(str).tolist()
    legal = legal if legal is not None else [""] * len(df)
    groups = brands.brand_groups(df["supercompany"], df["dba_name"])
    chain = brands.chains(groups)
    rows = firm_rows(df, names, legal, groups)
    act = active_flags(df)

    # --- resident data
    county_soi = census.soi_county_counts()
    zip_soi = census.soi_zip_counts()
    acs = {lvl: census.acs(lvl)[["pop", "adults"]] for lvl in ("county", "tract", "zcta", "state", "us")}
    tracts = areas.read_layer("tract")
    zl = areas.read_layer("zcta")
    tract_pop = acs["tract"]["pop"].reindex(tracts["geoid"]).fillna(0)
    xw = overlay_weights(read_xwalk(), tract_pop)
    zinfo = zcta_info(xw, zl)
    hud = hud_weights()
    w = hud if hud is not None else xw[["zcta", "tract", "w"]]
    t_est = tract_estimates(zip_soi, w, county_soi, pd.Index(tracts["geoid"]), tract_pop)
    trp = tracts.geometry.representative_point()
    tpt = pd.DataFrame({"x": np.round(trp.x.values, 4), "y": np.round(trp.y.values, 4)}, index=tracts["geoid"].values)
    print(f"  market: resident data ready ({time.time() - t0:.0f}s)")

    # --- provider records per county
    placed = df["geo_county_geoid"].notna().to_numpy()
    county_of = df["geo_county_geoid"].astype("string")
    fields_out = FIRM_FIELDS
    rec = rows[fields_out]
    for co, idx in pd.Series(np.arange(len(df)))[placed].groupby(county_of[placed].to_numpy()):
        part = rec.iloc[idx.to_numpy()]
        write({"v": build_id, "county": co, "rows": part.values.tolist()}, f"county/{co}.json")
    print(f"  market: county files ({time.time() - t0:.0f}s)")

    # --- active records and accepted returns by area
    m = pd.DataFrame({"rec": 1, "act0": act["act0"].astype(int), "act1": act["act1"].astype(int),
                      "act2": act["act2"].astype(int),
                      "e0": rows["a0"] * act["act0"], "e1": rows["a1"] * act["act1"], "e2": rows["a2"] * act["act2"],
                      "all0": rows["a0"], "all1": rows["a1"], "all2": rows["a2"]},
                     index=df.index)
    by_co = m[placed].groupby(county_of[placed].to_numpy()).sum()
    zc = df["geo_zcta"].astype("string")
    by_z = m[zc.notna().to_numpy()].groupby(zc[zc.notna()].to_numpy()).sum()

    # --- area files
    co_layer = areas.read_layer("county", geometry=False)
    zips_of = zinfo.dropna(subset=["county"]).reset_index().groupby("county")["zcta"].apply(sorted)
    crow = {}
    for gid in co_layer["geoid"]:
        s = county_soi.loc[gid, SOI_FIELDS] if gid in county_soi.index else None
        a = acs["county"].loc[gid] if gid in acs["county"].index else None
        crow[gid] = {"s": _int_list(s) if s is not None else None,
                     "pop": _int_list([a["pop"], a["adults"]]) if a is not None else None,
                     "z": zips_of.get(gid, [])}
    write({"v": build_id, "rows": crow}, "areas/county.json")

    zrows = {}
    for z, r in zinfo.iterrows():
        s = zip_soi.loc[z, SOI_FIELDS] if z in zip_soi.index else None
        zrows.setdefault(z[:2], {})[z] = {"s": _int_list(s) if s is not None else None,
                                          "pt": [r["x"], r["y"]], "co": r["county"] if isinstance(r["county"], str) else "",
                                          "pop": int(round(r["pop"]))}
    for k, v in zrows.items():
        write({"v": build_id, "rows": v}, f"areas/zcta/{k}.json")

    trows = {}
    for gid, s in t_est.iterrows():
        trows.setdefault(gid[:2], {})[gid] = {"s": _int_list(s.values), "pt": [tpt.at[gid, "x"], tpt.at[gid, "y"]],
                                              "pop": int(tract_pop.get(gid, 0))}
    for k, v in trows.items():
        write({"v": build_id, "rows": v}, f"areas/tract/{k}.json")
    print(f"  market: area files ({time.time() - t0:.0f}s)")

    # --- benchmarks
    def totals(soi_row, a_row, prov):
        return {"s": _int_list(soi_row[SOI_FIELDS]) if soi_row is not None else None,
                "pop": _int_list([a_row["pop"], a_row["adults"]]) if a_row is not None else None,
                "rec": int(prov["rec"]), "act": [int(prov[f"act{i}"]) for i in range(3)],
                "acc": [int(prov[f"e{i}"]) for i in range(3)]}
    st_of = county_of.str[:2]
    by_st = m[placed].groupby(st_of[placed].to_numpy()).sum()
    states = {}
    for st in sorted(by_st.index):
        states[st] = totals(county_soi.loc[st] if st in county_soi.index else None,
                            acs["state"].loc[st] if st in acs["state"].index else None, by_st.loc[st])
    us = totals(county_soi.loc["US"], acs["us"].iloc[0], m[placed].sum())

    csh = shares(county_soi.loc[[g for g in county_soi.index if len(g) == 5]])
    cact = by_co["act1"].reindex(csh.index).fillna(0)
    cprep = county_soi.loc[csh.index, "prep"]
    csh["per_active"] = (cprep / cact.where(cact > 0)).where(cprep >= 100)
    zs = zip_soi[zip_soi["n1"] >= 200]
    zsh = shares(zs)
    zact = by_z["act1"].reindex(zsh.index).fillna(0)
    zsh["per_active"] = (zs["prep"] / zact.where(zact > 0)).where(zs["prep"] >= 100)
    # 10-mile rings around every ZCTA center: paid returns and active records within.
    zi = zinfo.join(zip_soi[["prep"]], how="left")
    zi = zi[zi["x"].notna()]
    fx = df["geo_lon"].to_numpy()[act["act1"].to_numpy()]
    fy = df["geo_lat"].to_numpy()[act["act1"].to_numpy()]
    rk = RING_MILES * MILE_KM
    ring_act = ring_counts(zi["x"].to_numpy(), zi["y"].to_numpy(), fx, fy, np.ones(len(fx)), rk)
    ring_prep = ring_counts(zi["x"].to_numpy(), zi["y"].to_numpy(), zi["x"].to_numpy(), zi["y"].to_numpy(),
                            zi["prep"].fillna(0).to_numpy(), rk)
    ring = pd.Series(np.where((ring_act > 0) & (ring_prep >= 100), ring_prep / np.maximum(ring_act, 1), np.nan),
                     index=zi.index)
    print(f"  market: rings ({time.time() - t0:.0f}s)")
    pct = {"county": {k: pct_table(csh[k]) for k in csh.columns},
           "zcta": {k: pct_table(zsh[k]) for k in zsh.columns}}
    pct["zcta"]["ring"] = pct_table(ring)
    pct["county"]["zero_active_prep1000"] = int(((cact == 0) & (cprep >= 1000)).sum())

    bench = {"v": build_id, "release": config.RELEASE, "seasons": area_stats.season_labels(),
             "soi_year": config.SOI_YEAR, "acs": f"ACS {config.ACS_YEAR - 4}–{config.ACS_YEAR}",
             "soi_fields": SOI_FIELDS, "firm_fields": fields_out, "sizes": area_stats.SIZES,
             "roles": [r[3:].replace("_", " ") for r in ROLE_COLS], "ring_miles": RING_MILES,
             "pcts": PCTS, "pct": pct, "us": us, "states": states, "chains": chain,
             "tract_method": "hud" if hud is not None else "overlay",
             "geo": config.SITE_GEO_DIR.relative_to(config.SITE_DIR).as_posix()}
    write(bench, "bench.json")

    # --- trends and comparisons (market page, left-panel area summary)
    prov = pd.concat([m[placed].sum().to_frame("US").T, by_st, by_co])
    prov = prov.rename(columns={"e0": "acc0", "e1": "acc1", "e2": "acc2"})[trends.P_FIELDS]
    trends.build(write, build_id, prov, pct_table)
    remove_stale(out_dir, written)
    print(f"  market: {len(written):,} files ({time.time() - t0:.0f}s)")
    return {"files": len(written), "bench": bench}


def _dump(obj, path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False), encoding="utf-8")


def main():
    if len(sys.argv) > 1 and sys.argv[1] == "xwalk":
        done = build_xwalk()
        print("overlay cache complete" if done else "overlay cache incomplete: run again")
        return
    from pipeline import build_site
    firms = pd.read_pickle(config.INTERIM_DIR / "firms.pkl")
    firms = firms[[c for c in firms.columns if c in build_site.SITE_COLUMNS
                   or c.startswith(("is_", "ytd_", "prv1_", "prv2_", "partners_"))]]
    df, names, legal = build_site.site_frame(firms)
    del firms
    pts = json.loads((config.SITE_DATA_DIR / "points.json").read_text())
    if len(pts["lat"]) != len(df):
        raise SystemExit("points.json does not match firms.pkl: run pipeline.build_site")
    info = build(df, pts["v"], names=names, legal=legal)
    print(f"wrote {OUT_DIR.relative_to(config.ROOT)}: {info['files']:,} files")


if __name__ == "__main__":
    main()
