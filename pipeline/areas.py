"""Place each firm in a state, county, census tract and ZCTA, and write the area
boundaries that the map draws.

Boundaries are the Census cartographic boundary files (1:500,000) downloaded by
`python3 -m pipeline.fetch_external`: states, counties and tracts from the 2024 files
(2020 tracts; Connecticut planning regions, as in the ACS 2020-2024 tables) and the
2020 ZCTAs.

  geo_precision = address  each area is the polygon that contains the firm's location.
                           A point just outside a generalized shoreline goes to the
                           nearest polygon within 1 km (geo_area_method = "nearest").
  geo_precision = zip      the location is a ZIP-code center, so there is no tract.
                           County: the polygon containing the center. ZCTA: the ZCTA
                           with the firm's ZIP code when there is one, else the polygon
                           containing the center (geo_area_method = "zip").

pipeline.export calls assign(); pipeline.build_site calls build_boundaries() when
docs/geo/<year>/ is missing.

Run:  python3 -m pipeline.areas              show how firms were placed (reads firms.pkl)
      python3 -m pipeline.areas boundaries   rewrite docs/geo/<year>/
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline import config

LEVELS = ("state", "county", "tract", "zcta")
NEAREST_M = 1000          # snap distance for points just outside every polygon
EQUAL_AREA = 5070         # CONUS Albers, for the snap distance
GEO_SCALE = 10_000        # boundary coordinates stored as whole 1e-4 degrees (~10 m)
# Simplification tolerance in degrees (shared edges stay shared: coverage simplification).
TOLERANCE = {"state": 0.004, "county": 0.0025, "tract": 0.0002, "zcta": 0.0006}

STATES = {  # FIPS -> (abbreviation, name)
    "01": ("AL", "Alabama"), "02": ("AK", "Alaska"), "04": ("AZ", "Arizona"), "05": ("AR", "Arkansas"),
    "06": ("CA", "California"), "08": ("CO", "Colorado"), "09": ("CT", "Connecticut"), "10": ("DE", "Delaware"),
    "11": ("DC", "District of Columbia"), "12": ("FL", "Florida"), "13": ("GA", "Georgia"), "15": ("HI", "Hawaii"),
    "16": ("ID", "Idaho"), "17": ("IL", "Illinois"), "18": ("IN", "Indiana"), "19": ("IA", "Iowa"),
    "20": ("KS", "Kansas"), "21": ("KY", "Kentucky"), "22": ("LA", "Louisiana"), "23": ("ME", "Maine"),
    "24": ("MD", "Maryland"), "25": ("MA", "Massachusetts"), "26": ("MI", "Michigan"), "27": ("MN", "Minnesota"),
    "28": ("MS", "Mississippi"), "29": ("MO", "Missouri"), "30": ("MT", "Montana"), "31": ("NE", "Nebraska"),
    "32": ("NV", "Nevada"), "33": ("NH", "New Hampshire"), "34": ("NJ", "New Jersey"), "35": ("NM", "New Mexico"),
    "36": ("NY", "New York"), "37": ("NC", "North Carolina"), "38": ("ND", "North Dakota"), "39": ("OH", "Ohio"),
    "40": ("OK", "Oklahoma"), "41": ("OR", "Oregon"), "42": ("PA", "Pennsylvania"), "44": ("RI", "Rhode Island"),
    "45": ("SC", "South Carolina"), "46": ("SD", "South Dakota"), "47": ("TN", "Tennessee"), "48": ("TX", "Texas"),
    "49": ("UT", "Utah"), "50": ("VT", "Vermont"), "51": ("VA", "Virginia"), "53": ("WA", "Washington"),
    "54": ("WV", "West Virginia"), "55": ("WI", "Wisconsin"), "56": ("WY", "Wyoming"), "60": ("AS", "American Samoa"),
    "66": ("GU", "Guam"), "69": ("MP", "Northern Mariana Islands"), "72": ("PR", "Puerto Rico"),
    "78": ("VI", "U.S. Virgin Islands"),
}
STATE_FIPS = {abbr: fips for fips, (abbr, _) in STATES.items()}

AREA_COLUMNS = ["geo_state_fips", "geo_county_fips", "geo_county_geoid", "geo_county_name",
                "geo_tract_geoid", "geo_zcta", "geo_area_method"]


# ---------------------------------------------------------------------------
# reading boundaries
# ---------------------------------------------------------------------------

def boundary_path(level: str) -> Path:
    return config.EXTERNAL_DIR / "geo" / f"{level}.zip"


def have_boundaries() -> bool:
    tract_ok = boundary_path("tract").exists() or any((config.EXTERNAL_DIR / "geo" / "tract").glob("*.zip"))
    return tract_ok and all(boundary_path(l).exists() for l in ("state", "county", "zcta"))


def _read_zip(path: Path, geometry: bool = True):
    import geopandas as gpd
    if not geometry:
        return pd.DataFrame(gpd.read_file(path, ignore_geometry=True))
    g = gpd.read_file(path)
    return g.set_crs(4326, allow_override=True)   # NAD83 vs WGS84: under 2 m, ignored


def read_layer(level: str, geometry: bool = True):
    """GeoDataFrame with geoid, name, state (FIPS), abbr and geometry
    (a plain DataFrame without geometry when geometry=False)."""
    import geopandas as gpd
    if level == "tract" and not boundary_path("tract").exists():
        parts = sorted((config.EXTERNAL_DIR / "geo" / "tract").glob("*.zip"))
        g = pd.concat([_read_zip(p, geometry) for p in parts], ignore_index=True)
        if geometry:
            g = gpd.GeoDataFrame(g, geometry="geometry", crs=4326)
    else:
        g = _read_zip(boundary_path(level), geometry)
    cols = {c.upper(): c for c in g.columns}
    col = lambda *names: next(cols[n] for n in names if n in cols)
    if level == "zcta":
        geoid = g[col("ZCTA5CE20", "GEOID20", "GEOID")].astype(str)
        out = pd.DataFrame({"geoid": geoid, "name": "ZIP area " + geoid, "state": "", "abbr": ""})
    else:
        out = pd.DataFrame({
            "geoid": g[col("GEOID")].astype(str),
            "name": g[col("NAMELSAD", "NAME")].astype(str),
            "state": g[col("STATEFP")].astype(str),
            "abbr": g[col("STUSPS")].astype(str) if "STUSPS" in cols else "",
        })
        if level == "state":
            out["name"] = g[col("NAME")].astype(str)
    if not geometry:
        return out.reset_index(drop=True)
    out = gpd.GeoDataFrame(out, geometry=g.geometry.values, crs=4326)
    out = out[out.geometry.notna() & ~out.geometry.is_empty].reset_index(drop=True)
    return out


# ---------------------------------------------------------------------------
# placing firms
# ---------------------------------------------------------------------------

def locate(points, polys, max_m: float = NEAREST_M):
    """For each point: geoid of the polygon containing it, else of the nearest polygon
    within max_m metres. Returns (geoid Series, snapped bool Series) on points' index."""
    import geopandas as gpd
    geoid = pd.Series(pd.NA, index=points.index, dtype="string")
    snapped = pd.Series(False, index=points.index)
    if points.empty:
        return geoid, snapped
    pts = gpd.GeoDataFrame(geometry=points)
    j = gpd.sjoin(pts, polys[["geoid", "geometry"]], predicate="within", how="inner")
    j = j[~j.index.duplicated()]
    geoid.loc[j.index] = j["geoid"].values
    miss = geoid.isna()
    if miss.any():
        far = pts[miss]
        near_idx = np.unique(polys.sindex.query(far.geometry.buffer(0.02), predicate="intersects")[1])
        if len(near_idx):
            cand = polys.iloc[near_idx][["geoid", "geometry"]].to_crs(EQUAL_AREA)
            n = gpd.sjoin_nearest(far.to_crs(EQUAL_AREA), cand, how="inner", max_distance=max_m)
            n = n[~n.index.duplicated()]
            geoid.loc[n.index] = n["geoid"].values
            snapped.loc[n.index] = True
    return geoid, snapped


def assign(firms: pd.DataFrame, layers: dict | None = None) -> pd.DataFrame:
    """Area columns (AREA_COLUMNS) for each firm, indexed like `firms`."""
    import geopandas as gpd
    layers = layers or {}
    get = lambda lvl: layers[lvl] if lvl in layers else layers.setdefault(lvl, read_layer(lvl))

    prec = firms["geo_precision"].astype("string")
    has = firms["geo_lat"].notna() & firms["geo_lon"].notna() & prec.isin(["address", "zip"])
    pts = gpd.GeoSeries(gpd.points_from_xy(firms.loc[has, "geo_lon"].astype(float),
                                           firms.loc[has, "geo_lat"].astype(float)),
                        index=firms.index[has], crs=4326)
    addr = prec[has].eq("address").to_numpy()
    out = pd.DataFrame(index=firms.index, columns=AREA_COLUMNS, dtype="string")

    tract, t_snap = locate(pts[addr], get("tract"))
    county = pd.Series(pd.NA, index=pts.index, dtype="string")
    county.loc[tract.index] = tract.str[:5]
    need = county.isna()
    c, c_snap = locate(pts[need.to_numpy()], get("county"))
    county.loc[c.index] = c

    zctas = get("zcta")
    zip5 = firms.loc[has, "busn_zip5"].astype("string")
    zcta = zip5.where(~pd.Series(addr, index=pts.index) & zip5.isin(set(zctas["geoid"])))
    need = zcta.isna()
    z, _ = locate(pts[need.to_numpy()], zctas)
    zcta.loc[z.index] = z
    # A street address outside every ZCTA (parks, airports...) keeps its ZIP if that is a ZCTA.
    zcta = zcta.fillna(zip5.where(zip5.isin(set(zctas["geoid"]))))

    snapped = pd.Series(False, index=pts.index)
    snapped.loc[t_snap.index] = t_snap
    snapped.loc[c_snap.index] |= c_snap & pd.Series(addr, index=pts.index).loc[c_snap.index]
    method = pd.Series("none", index=firms.index, dtype="string")
    method.loc[pts.index] = np.where(addr, np.where(snapped, "nearest", "point"), "zip")
    method.loc[pts.index[county.isna().to_numpy()]] = "none"

    names = get("county").set_index("geoid")
    label = names["name"] + ", " + names["abbr"]
    out["geo_county_geoid"] = county.reindex(firms.index)
    out["geo_tract_geoid"] = tract.reindex(firms.index)
    out["geo_zcta"] = zcta.reindex(firms.index)
    out["geo_state_fips"] = out["geo_county_geoid"].str[:2]
    out["geo_county_fips"] = out["geo_county_geoid"].str[2:]
    out["geo_county_name"] = out["geo_county_geoid"].map(names["name"]).astype("string")
    out["geo_area_method"] = method
    out.loc[out["geo_county_geoid"].isna(), ["geo_zcta", "geo_tract_geoid"]] = pd.NA
    return out


def pad_fips(df: pd.DataFrame) -> pd.DataFrame:
    """Fallback when boundary files are missing: zero-pad the geocoder's FIPS codes."""
    out = pd.DataFrame(index=df.index, columns=AREA_COLUMNS, dtype="string")
    st = df["geo_state_fips"].astype("string").str.strip().str.zfill(2)
    co = df["geo_county_fips"].astype("string").str.strip().str.zfill(3)
    ok = st.str.fullmatch(r"\d{2}") & co.str.fullmatch(r"\d{3}")
    out["geo_state_fips"] = st.where(ok)
    out["geo_county_fips"] = co.where(ok)
    out["geo_county_geoid"] = (st + co).where(ok)
    out["geo_county_name"] = df["geo_county_name"].astype("string").where(ok)
    out["geo_area_method"] = pd.Series(np.where(ok.fillna(False), "geocoder", "none"), index=df.index)
    return out


# ---------------------------------------------------------------------------
# boundary files for the map
# ---------------------------------------------------------------------------

def simplify(g, tol: float):
    """Coverage simplification keeps shared borders shared; falls back per polygon."""
    try:
        s = g.geometry.simplify_coverage(tol)
    except Exception as e:  # invalid coverage, old GEOS
        print(f"    coverage simplification failed ({e}); simplifying polygons one by one")
        s = g.geometry.simplify(tol, preserve_topology=True)
    g = g.copy()
    g.geometry = s.make_valid()
    return g


def encode_geometry(geom, scale: int = GEO_SCALE) -> list:
    """[[ring, ...], ...] per polygon; ring = first x,y as integers, then differences."""
    polys = []
    for poly in getattr(geom, "geoms", [geom]):
        if poly.geom_type != "Polygon" or poly.is_empty:
            continue
        rings = []
        for i, ring in enumerate([poly.exterior, *poly.interiors]):
            xy = np.round(np.asarray(ring.coords)[:, :2] * scale).astype(np.int64)
            keep = np.ones(len(xy), bool)
            keep[1:] = np.any(np.diff(xy, axis=0) != 0, axis=1)
            xy = xy[keep]
            if len(xy) < 4:
                if i == 0:
                    break      # outer ring collapsed: drop the polygon
                continue
            d = np.diff(xy, axis=0, prepend=[[0, 0]])
            rings.append(d.ravel().tolist())
        if rings:
            polys.append(rings)
    return polys


def write_layer(g, path: Path, level: str, year: int):
    feats = [(gid, encode_geometry(geom)) for gid, geom in zip(g["geoid"], g.geometry)]
    feats = [(gid, enc) for gid, enc in feats if enc]
    data = {"year": year, "level": level, "scale": GEO_SCALE,
            "ids": [f[0] for f in feats], "g": [f[1] for f in feats]}
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")


def label_points(g, tolerance: float) -> list:
    """[lon, lat] inside each area (pole of inaccessibility of its largest polygon):
    where the map puts the area's bubble."""
    from shapely.ops import polylabel
    out = []
    for geom in g.geometry:
        big = max(getattr(geom, "geoms", [geom]), key=lambda p: p.area)
        pt = polylabel(big, tolerance=tolerance)
        out.append([round(pt.x, 4), round(pt.y, 4)])
    return out


def _bbox(g) -> list:
    b = g.geometry.bounds.round(3)
    return b[["minx", "miny", "maxx", "maxy"]].values.tolist()


def build_boundaries(out_dir: Path | None = None, layers: dict | None = None) -> Path:
    """docs/geo/<year>/: states.json, counties.json, tract/<st>.json, zcta/<st>.json, index.json."""
    import geopandas as gpd
    out_dir = out_dir or config.SITE_GEO_DIR
    year = config.GEO_YEAR
    layers = layers or {}
    get = lambda lvl: layers[lvl] if lvl in layers else layers.setdefault(lvl, read_layer(lvl))
    states, counties, tracts, zctas = (get(l) for l in LEVELS)
    print(f"  boundaries: {len(states)} states, {len(counties):,} counties, "
          f"{len(tracts):,} tracts, {len(zctas):,} ZCTAs")

    write_layer(simplify(states, TOLERANCE["state"]), out_dir / "states.json", "state", year)
    write_layer(simplify(counties, TOLERANCE["county"]), out_dir / "counties.json", "county", year)
    for st, g in tracts.groupby("state"):
        write_layer(simplify(g, TOLERANCE["tract"]), out_dir / "tract" / f"{st}.json", "tract", year)

    # ZCTAs cross state lines: each state's file holds every ZCTA that touches it.
    zs = simplify(zctas, TOLERANCE["zcta"])
    hit = gpd.sjoin(zctas[["geoid", "geometry"]], states[["geoid", "geometry"]].rename(columns={"geoid": "st"}),
                    predicate="intersects", how="inner")
    touch = hit.groupby("geoid")["st"].agg(lambda s: sorted(set(s)))
    # Home state (for the index): the state containing the ZCTA's interior point.
    rp = gpd.GeoDataFrame(zctas[["geoid"]], geometry=zctas.representative_point(), crs=4326)
    home = gpd.sjoin(rp, states[["geoid", "geometry"]].rename(columns={"geoid": "st"}),
                     predicate="within", how="left").drop_duplicates("geoid").set_index("geoid")["st"]
    zs = zs.set_index("geoid")
    for st in sorted(states["geoid"]):
        ids = [z for z, sts in touch.items() if st in sts]
        if ids:
            write_layer(zs.loc[ids].reset_index(), out_dir / "zcta" / f"{st}.json", "zcta", year)

    index = {
        "year": year,
        # [id, abbreviation, name, bbox, label point] and [id, name, bbox, label point]
        "states": [[r.geoid, r.abbr, r.name, b, pt] for r, b, pt in
                   zip(states.itertuples(), _bbox(states), label_points(states, 0.02))],
        "counties": [[r.geoid, f"{r.name}, {r.abbr}", b, pt] for r, b, pt in
                     zip(counties.itertuples(), _bbox(counties), label_points(counties, 0.003))],
        "zctas": [[r.geoid, b, (home.get(r.geoid) if isinstance(home.get(r.geoid), str) else
                                (touch.get(r.geoid) or [""])[0])]
                  for r, b in zip(zctas.itertuples(), _bbox(zctas))],
    }
    index["states"].sort()
    index["counties"].sort()
    index["zctas"].sort()
    (out_dir / "index.json").write_text(json.dumps(index, separators=(",", ":")), encoding="utf-8")
    return out_dir


def state_label_points() -> dict:
    """FIPS -> [lon, lat] inside each state (pole of inaccessibility of its largest polygon),
    where the map puts the state's firm-count bubble."""
    st = read_layer("state")
    return dict(zip(st["geoid"], label_points(st, 0.02)))


def main():
    if not have_boundaries():
        print("Boundary files missing: run  python3 -m pipeline.fetch_external  first")
        sys.exit(1)
    if len(sys.argv) > 1 and sys.argv[1] == "boundaries":
        d = build_boundaries()
        size = sum(p.stat().st_size for p in d.rglob("*.json"))
        print(f"wrote {d.relative_to(config.ROOT)} ({size / 1e6:.1f} MB)")
        return
    df = pd.read_pickle(config.INTERIM_DIR / "firms.pkl")
    print("geo_area_method:", df["geo_area_method"].value_counts(dropna=False).to_dict()
          if "geo_area_method" in df else "(not assigned yet: run pipeline.export)")


if __name__ == "__main__":
    main()
