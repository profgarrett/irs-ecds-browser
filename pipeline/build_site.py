"""Step 4: write the data files for the static map site in docs/.

Firms are written in map order (a Z-order curve), so neighbouring firms sit next to
each other in every file. Coordinates can then be stored as small differences, and
the text columns compress far better (GitHub Pages gzips JSON on the fly).

  docs/data/points.json        what the map needs to draw and filter: delta-encoded
                               coordinates, packed size/filer/approximate flags, state
  docs/data/names.json         name, supercompany, city, returns, legal name (when it says
                               more than the name); loaded after the map appears and used
                               by search and the firm lists
  docs/data/details/<N>.json   popup details for rows N*ROWS_PER_SHARD onwards
  docs/data/areas/             area profiles (see pipeline/area_stats.py), when the firms
                               have been placed in areas and the boundary files exist
  docs/geo/<year>/             area boundaries; written only when missing (pipeline/areas.py)

All data files carry the same build id ("v") so the page never mixes files from two builds.

Run:  python3 -m pipeline.build_site   (after pipeline.export)
"""
from __future__ import annotations

import gzip
import json
import math
import re
from datetime import date, datetime
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline import area_stats, areas, clean, config

SIZES = ["tiny", "small", "medium", "large"]
SITE_COLUMNS = {"cust_id", "legal_name", "dba_name", "supercompany", "firm_size", "busn_addr1", "busn_addr2",
                "busn_city", "busn_state", "busn_postal", "busn_country", "mail_city", "geo_lat", "geo_lon",
                "geo_precision", "geo_matched_address", "geo_county_name", "geo_county_geoid",
                "geo_tract_geoid", "geo_zcta", "phone", "ero_effdt", "ero_forms", "app_submit_date",
                "partner_names", "contact_names"}
ROWS_PER_SHARD = 400   # ~1,000 detail files of ~45 KB gzipped; neighbours share a file
COORD_SCALE = 100_000  # coordinates stored as whole 1e-5 degrees (about 1 m)


def _clean(v):
    if v is None or (isinstance(v, float) and math.isnan(v)) or v is pd.NA or v is pd.NaT:
        return None
    if hasattr(v, "item"):
        v = v.item()
    if isinstance(v, date):
        return v.isoformat()
    return v


def dump(obj, path):
    path.write_text(json.dumps(obj, separators=(",", ":"), ensure_ascii=False), encoding="utf-8")


def remove_stale(folder: Path, keep: set[str]):
    """Delete *.json files under `folder` whose path (relative to it) is not in `keep`."""
    for p in folder.rglob("*.json"):
        if p.relative_to(folder).as_posix() not in keep:
            p.unlink()


def _spread_bits(x: np.ndarray) -> np.ndarray:
    """Put a zero bit between each of the low 16 bits of x."""
    x = x.astype(np.uint64) & 0xFFFF
    x = (x | (x << 8)) & 0x00FF00FF
    x = (x | (x << 4)) & 0x0F0F0F0F
    x = (x | (x << 2)) & 0x33333333
    x = (x | (x << 1)) & 0x55555555
    return x


def map_order(lat, lon) -> np.ndarray:
    """Z-order (Morton) code on a 0.01-degree grid: nearby points get nearby codes."""
    gx = np.clip(((np.asarray(lon, dtype=float) + 180) * 100).astype(np.int64), 0, 0xFFFF)
    gy = np.clip(((np.asarray(lat, dtype=float) + 90) * 100).astype(np.int64), 0, 0xFFFF)
    return _spread_bits(gx) | (_spread_bits(gy) << 1)


def delta(values) -> list[int]:
    """First value, then the difference from the previous one (undone by a running sum)."""
    return np.diff(np.asarray(values, dtype=np.int64), prepend=0).tolist()


NAME_FILLER = set("llc inc pc pllc llp lp corp corporation co company ltd cpa cpas pa the and of dba plc".split())


def _name_tokens(s: str) -> set:
    return {t for t in re.findall(r"[a-z0-9]+", s.lower()) if t not in NAME_FILLER and len(t) > 1}


def informative_legal_names(legal, names) -> list[str]:
    """Legal name where it says more than the display (DBA) name, else "".
    'James Gale' beside 'James S Gale Cpa' is dropped; 'Angela C Rodriguez' beside
    "Tanti's Tax Services" is kept."""
    out = []
    for lg, n in zip(legal, names):
        a, b = _name_tokens(n), _name_tokens(lg or "")
        out.append(lg if b and not (b <= a or a <= b) else "")
    return out


def drop_redundant_brand(brands, names) -> list[str]:
    """Supercompany only helps search when the firm name doesn't already contain it."""
    return ["" if not b or b.lower() in n.lower() else b for b, n in zip(brands, names)]


def site_frame(firms: pd.DataFrame):
    """The firms the site shows, in map order (row k = firm k of points.json), with display
    names and the informative legal names. Also used by pipeline.market."""
    df = firms[(firms["geo_precision"] != "none") & firms["geo_lat"].notna() & firms["geo_lon"].notna()].copy()
    df["name"] = clean.smart_title(df["dba_name"].fillna(df["legal_name"]).fillna("(no name)"))
    df["city"] = clean.smart_title(df["busn_city"].fillna(df["mail_city"]).fillna(""))
    # State from the map location when the firm has been placed in a county (so the opening
    # map's state counts match the state profiles); else the business address state.
    df["st"] = df["busn_state"].fillna("").where(df["busn_country"].fillna("USA").eq("USA"), "")
    if "geo_county_geoid" in df:
        geo_st = df["geo_county_geoid"].astype("string").str[:2].map(
            {f: a for f, (a, _) in areas.STATES.items()}).astype("object")
        df["st"] = geo_st.where(geo_st.notna(), df["st"])
    df["ret"] = df["ytd_trnsmt_ret"].fillna(0).astype(int)
    df["lat_i"] = (df["geo_lat"] * COORD_SCALE).round().astype(int)
    df["lon_i"] = (df["geo_lon"] * COORD_SCALE).round().astype(int)
    df["morton"] = map_order(df["geo_lat"], df["geo_lon"])
    # Map order; at one spot (same building or ZIP center) the busiest firm comes first.
    df = df.sort_values(["morton", "ret", "cust_id"], ascending=[True, False, True],
                        kind="stable").reset_index(drop=True)

    names = df["name"].astype(str).tolist()
    legal = informative_legal_names(clean.smart_title(df["legal_name"].fillna("")).astype(str).tolist(), names)
    return df, names, legal


def build(firms: pd.DataFrame, out_dir: Path, rows_per_shard: int = ROWS_PER_SHARD,
          build_id: str | None = None, area_dir: Path | None = None,
          state_points: dict | None = None, market_dir: Path | None = None) -> dict:
    """Write points.json, names.json and details/ for `firms` into `out_dir`
    (and the area profiles into `area_dir`, if given). `state_points` (FIPS -> [lon, lat])
    places the per-state bubbles of the opening map; without it the page uses the firms' median."""
    build_id = build_id or datetime.now().strftime("%Y%m%d-%H%M%S")
    df, names, legal = site_frame(firms)
    states = sorted(s for s in df["st"].unique() if s)
    st_idx = {s: i for i, s in enumerate(states)}
    size = df["firm_size"].map({s: i for i, s in enumerate(SIZES)}).astype(int).to_numpy()
    filer = df["is_filer"].fillna(False).astype(int).to_numpy()
    approx = (df["geo_precision"] == "zip").astype(int).to_numpy()

    points = {
        "v": build_id,
        "release": config.RELEASE,
        "built": date.today().isoformat(),
        "rows_per_shard": rows_per_shard,
        "scale": COORD_SCALE,
        "states": states,
        "state_fips": [areas.STATE_FIPS.get(s, "") for s in states],
        "state_names": [areas.STATES.get(areas.STATE_FIPS.get(s, ""), (s, s))[1] for s in states],
        "state_pt": [(state_points or {}).get(areas.STATE_FIPS.get(s, "")) for s in states],
        "sizes": SIZES,
        "lat": delta(df["lat_i"]),
        "lon": delta(df["lon_i"]),
        "a": (size + 4 * filer + 8 * approx).tolist(),  # bits 0-1 size, bit 2 filer, bit 3 ZIP-center location
        "s": [st_idx.get(s, -1) for s in df["st"]],
    }
    name_data = {
        "v": build_id,
        "n": names,
        "sc": drop_redundant_brand(df["supercompany"].fillna("").astype(str).tolist(), names),
        "c": df["city"].astype(str).tolist(),
        "r": df["ret"].tolist(),
        "l": legal,
    }

    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "firms.json").unlink(missing_ok=True)  # single data file from older builds
    dump(points, out_dir / "points.json")
    dump(name_data, out_dir / "names.json")

    det_dir = out_dir / "details"
    det_dir.mkdir(exist_ok=True)
    addr = (df[["busn_addr1", "busn_addr2"]].fillna("").agg(" ".join, axis=1).str.strip() + ", " +
            df["city"] + ", " + df["busn_state"].fillna("") + " " + df["busn_postal"].fillna(""))
    det = pd.DataFrame({
        "id": df["cust_id"].astype(int),
        "legal": df["legal_name"], "dba": df["dba_name"], "sup": df["supercompany"],
        "addr": addr, "geo": df["geo_matched_address"], "prec": df["geo_precision"],
        "county": df["geo_county_name"], "phone": df["phone"],
        "ero": df["ero_effdt"], "roles": df[[c for c in df.columns if c.startswith("is_") and
                                            not c.startswith("is_filer")]].apply(
            lambda r: ", ".join(c[3:].replace("_", " ") for c, v in r.items() if v), axis=1),
        "ytd": df["ytd_trnsmt_ret"], "ytd_acc": df["ytd_act_ret"], "ytd_rej": df["ytd_rej_ret"],
        "prv1": df["prv1_trnsmt_ret"], "prv2": df["prv2_trnsmt_ret"],
        "rr": df["ytd_reject_rate"].round(4), "rr1": df["prv1_reject_rate"].round(4),
        "pt": df["partners_total"], "pl": df["partners_licensed"], "partners": df["partner_names"],
        "contacts": df["contact_names"],
    })
    records = det.to_dict("records")
    shards = 0
    for start in range(0, len(records), rows_per_shard):
        rows = [{k: c for k, v in r.items() if (c := _clean(v)) not in (None, "")}
                for r in records[start:start + rows_per_shard]]
        dump({"v": build_id, "rows": rows}, det_dir / f"{shards}.json")
        shards += 1
    # Files are overwritten in place; remove shards left over from a larger build.
    remove_stale(det_dir, {f"{i}.json" for i in range(shards)})
    info = {"firms": len(df), "shards": shards, "v": build_id}
    if area_dir is not None:
        info["areas"] = area_stats.build(df, area_dir, build_id)
        if market_dir is not None:
            from pipeline import market
            if market.have_inputs():
                info["market"] = market.build(df, build_id, market_dir, names=names, legal=legal)
            else:
                print("no market files: overlay cache missing (run  python3 -m pipeline.market xwalk)")
    return info


def _size(path: Path) -> str:
    raw = path.read_bytes()
    return f"{len(raw) / 1e6:.1f} MB ({len(gzip.compress(raw, 6)) / 1e6:.2f} MB gzipped)"


def _dir_size(path: Path) -> str:
    files = list(path.rglob("*.json"))
    raw = sum(p.stat().st_size for p in files)
    gz = sum(len(gzip.compress(p.read_bytes(), 6)) for p in files)
    return f"{len(files):,} files, {raw / 1e6:.1f} MB ({gz / 1e6:.1f} MB gzipped)"


def main():
    df = pd.read_pickle(config.INTERIM_DIR / "firms.pkl")
    area_dir = None
    if "geo_tract_geoid" not in df or df["geo_tract_geoid"].notna().sum() == 0:
        print("no area profiles: firms are not placed in tracts (run pipeline.fetch_external, then pipeline.export)")
    elif not areas.have_boundaries():
        print("no area profiles: boundary files missing (run pipeline.fetch_external)")
    else:
        area_dir = config.SITE_AREA_DIR
        if not (config.SITE_GEO_DIR / "index.json").exists():
            print(f"writing area boundaries to {config.SITE_GEO_DIR.relative_to(config.ROOT)} ...")
            areas.build_boundaries()
        if not (config.SITE_CONTEXT_DIR / "state.json").exists():
            print(f"writing Census and IRS figures per area to {config.SITE_CONTEXT_DIR.relative_to(config.ROOT)} ...")
            area_stats.build_context()
    # Keep only what the site uses (the full table is ~1.4 GB in memory).
    df = df[[c for c in df.columns if c in SITE_COLUMNS or c.startswith(("is_", "ytd_", "prv1_", "prv2_", "partners_"))]]
    state_points = areas.state_label_points() if areas.have_boundaries() else None
    info = build(df, config.SITE_DATA_DIR, area_dir=area_dir, state_points=state_points,
                 market_dir=config.SITE_DATA_DIR / "market" if area_dir is not None else None)
    d = config.SITE_DATA_DIR
    det = sorted((d / "details").glob("*.json"), key=lambda p: p.stat().st_size)
    print(f"{info['firms']:,} firms, build {info['v']}")
    print(f"  points.json {_size(d / 'points.json')}")
    print(f"  names.json  {_size(d / 'names.json')}")
    print(f"  details/    {info['shards']} files, largest {_size(det[-1])}")
    if area_dir is not None:
        print("  areas/      " + _dir_size(area_dir) + "  " +
              ", ".join(f"{n:,} {l}" for l, n in info["areas"]["areas"].items()))
        print("  geo/        " + _dir_size(config.SITE_GEO_DIR))
        print("  context/    " + _dir_size(config.SITE_CONTEXT_DIR))
        if "market" in info:
            print("  market/     " + _dir_size(config.SITE_DATA_DIR / "market"))


if __name__ == "__main__":
    main()
