"""Download the outside data used by the area profiles (needs internet access).

Run from the repository root on a computer with normal internet access, like
geocode_submit (the Cowork sandbox cannot reach census.gov or irs.gov):

    python3 -m pipeline.fetch_external           # everything not downloaded yet
    python3 -m pipeline.fetch_external --force   # download everything again

Saves to data/external/ (not in git):
  geo/    Census cartographic boundary files, 1:500,000 (shapefile zips):
          states, counties and census tracts (2024 files: 2020 tracts, Connecticut
          planning regions) and ZCTAs (2020)
  acs/    ACS 2020-2024 5-year estimates from the Census API, one JSON file per level
          (tracts: one per state), estimates and margins of error; table labels in acs/tables/
  soi/    IRS SOI individual income tax statistics, tax year 2023: county and ZIP code CSVs;
          county CSVs for tax years 2018-2022 (trends on the market page)
  popest/ Census population estimates (vintage 2025): states and counties, 2020-2025

Standard library only. The Census API needs a free key (https://api.census.gov/data/key_signup.html):

    export CENSUS_API_KEY=your_key_here
    python3 -m pipeline.fetch_external

Afterwards run:  ./run_pipeline.sh   (or pipeline.export, then pipeline.build_site)
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path


from pipeline.config import (ACS_YEAR, EXTERNAL_DIR as EXT, GEO_YEAR, POPEST_VINTAGE, ROOT, SOI_TREND_YEARS,
                             SOI_YEAR, ZCTA_YEAR)

GEO_BASE = "https://www2.census.gov/geo/tiger"
BOUNDARIES = {
    "state": f"{GEO_BASE}/GENZ{GEO_YEAR}/shp/cb_{GEO_YEAR}_us_state_500k.zip",
    "county": f"{GEO_BASE}/GENZ{GEO_YEAR}/shp/cb_{GEO_YEAR}_us_county_500k.zip",
    "tract": f"{GEO_BASE}/GENZ{GEO_YEAR}/shp/cb_{GEO_YEAR}_us_tract_500k.zip",
    "zcta": f"{GEO_BASE}/GENZ{ZCTA_YEAR}/shp/cb_{ZCTA_YEAR}_us_zcta520_500k.zip",
}
# Used only if the national tract file is missing: one file per state.
TRACT_BY_STATE = f"{GEO_BASE}/GENZ{GEO_YEAR}/shp/cb_{GEO_YEAR}_{{st}}_tract_500k.zip"

yy = str(SOI_YEAR)[2:]
SOI_PAGES = {"county": f"https://www.irs.gov/statistics/soi-tax-stats-county-data-{SOI_YEAR}",
             "zip": "https://www.irs.gov/statistics/soi-tax-stats-individual-income-tax-statistics-zip-code-data-soi"}
SOI_FILES = {   # name -> (url, required)
    f"{yy}incyallnoagi.csv": (f"https://www.irs.gov/pub/irs-soi/{yy}incyallnoagi.csv", True),
    f"{yy}zpallnoagi.csv": (f"https://www.irs.gov/pub/irs-soi/{yy}zpallnoagi.csv", True),
    f"{yy}incydocguide.docx": (f"https://www.irs.gov/pub/irs-soi/{yy}incydocguide.docx", False),
    f"{yy}zpdoc.docx": (f"https://www.irs.gov/pub/irs-soi/{yy}zpdoc.docx", False),
}
# Earlier county files: only for trends, so a missing year is skipped, not an error.
for _y in SOI_TREND_YEARS:
    SOI_FILES[f"{str(_y)[2:]}incyallnoagi.csv"] = (f"https://www.irs.gov/pub/irs-soi/{str(_y)[2:]}incyallnoagi.csv", False)

# Census population estimates: one CSV with the US states and counties, July 1 of each year.
_pv = POPEST_VINTAGE
POPEST_PAGE = "https://www.census.gov/data/tables/time-series/demo/popest/2020s-counties-total.html"
POPEST_FILE = (f"co-est{_pv}-alldata.csv",
               f"https://www2.census.gov/programs-surveys/popest/datasets/2020-{_pv}/counties/totals/co-est{_pv}-alldata.csv")

# ACS detailed-table variables (estimate "E" and margin of error "M" are both fetched).
ACS_TABLES = {
    "B01003": ["001"],                               # total population
    "B09021": ["001"],                               # population 18 years and over
    "B09020": ["001"],                               # population 65 years and over
    "B01002": ["001"],                               # median age
    "B11001": ["001"],                               # households
    "B19013": ["001"],                               # median household income
    "B17001": ["001", "002"],                        # poverty status determined; below poverty
    "B23025": ["003", "005"],                        # civilian labor force; unemployed
    "B03002": ["001", "003", "004", "006", "012"],   # total; NH white, NH Black, NH Asian; Hispanic
    "B05002": ["001", "013"],                        # total; foreign born
    "C16002": ["001", "004", "007", "010", "013"],   # households; limited-English households (4 language groups)
    "B15003": ["001", "022", "023", "024", "025"],   # age 25+; bachelor's, master's, professional, doctorate
    "B19053": ["001", "002"],                        # households; with self-employment income
    "B28002": ["001", "002"],                        # households; with an internet subscription
    "B22001": ["001", "002"],                        # households; received SNAP
}
ACS_VARS = [f"{t}_{s}" for t, ss in ACS_TABLES.items() for s in ss]
ACS_API = f"https://api.census.gov/data/{ACS_YEAR}/acs/acs5"
ACS_LEVELS = {   # file name -> Census API geography clause
    "us": {"for": "us:1"},
    "state": {"for": "state:*"},
    "county": {"for": "county:*"},
    "zcta": {"for": "zip code tabulation area:*"},
}
STATE_FIPS = ["01", "02", "04", "05", "06", "08", "09", "10", "11", "12", "13", "15", "16", "17", "18",
              "19", "20", "21", "22", "23", "24", "25", "26", "27", "28", "29", "30", "31", "32", "33",
              "34", "35", "36", "37", "38", "39", "40", "41", "42", "44", "45", "46", "47", "48", "49",
              "50", "51", "53", "54", "55", "56", "60", "66", "69", "72", "78"]
UA = "Mozilla/5.0 (irs-ecds-browser data download; python urllib)"


def log(msg):
    print(time.strftime("%H:%M:%S"), msg, flush=True)


def get(url: str, tries: int = 4, timeout: int = 300) -> bytes:
    last = None
    for attempt in range(1, tries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                final = r.geturl()
                if "missing_key" in final or "invalid_key" in final:
                    raise RuntimeError(
                        "The Census API rejected the request: " + ("no API key was given." if "missing" in final
                        else "the API key is not valid.") + "\nGet a free key at "
                        "https://api.census.gov/data/key_signup.html, then run\n"
                        "  export CENSUS_API_KEY=your_key_here\n  python3 -m pipeline.fetch_external")
                return r.read()
        except urllib.error.HTTPError as e:
            body = e.read()[:500].decode("utf-8", "replace")
            if e.code in (400, 403, 404):   # retrying will not help
                raise RuntimeError(f"HTTP {e.code} for {url}\n{body}") from None
            last = f"HTTP {e.code}: {body}"
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            last = str(e)
        log(f"  attempt {attempt} failed ({last}); retrying")
        time.sleep(5 * attempt)
    raise RuntimeError(f"giving up on {url}: {last}")


def save(path: Path, data: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".part")
    tmp.write_bytes(data)
    tmp.replace(path)


def download(url: str, path: Path, force: bool) -> bool:
    if path.exists() and not force:
        return True
    log(f"downloading {url}")
    save(path, get(url))
    log(f"  saved {path.relative_to(ROOT)} ({path.stat().st_size / 1e6:.1f} MB)")
    return True


def boundaries(force: bool):
    d = EXT / "geo"
    for level, url in BOUNDARIES.items():
        path = d / f"{level}.zip"
        try:
            download(url, path, force)
        except RuntimeError as e:
            if level != "tract" or "HTTP 404" not in str(e):
                raise
            log("national tract file not found; downloading one file per state")
            for st in STATE_FIPS:
                try:
                    download(TRACT_BY_STATE.format(st=st), d / "tract" / f"{st}.zip", force)
                except RuntimeError as e2:
                    log(f"  no tract file for state {st}: {str(e2).splitlines()[0]}")


def acs_query(params: dict) -> list:
    q = {"get": None, **params}
    key = os.environ.get("CENSUS_API_KEY")
    if key:
        q["key"] = key
    # Estimates and margins of error in two requests (the API allows 50 variables each).
    out = None
    for kind, cols in (("E", ["NAME"] + [v + "E" for v in ACS_VARS]), ("M", [v + "M" for v in ACS_VARS])):
        q["get"] = ",".join(cols)
        url = ACS_API + "?" + urllib.parse.urlencode(q, safe=":*,")
        body = get(url)
        try:
            rows = json.loads(body)
        except json.JSONDecodeError:
            raise RuntimeError(f"Census API did not return data for {url}:\n"
                               f"{body[:300].decode('utf-8', 'replace')}") from None
        if out is None:
            out = rows
            continue
        geo_cols = [c for c in rows[0] if c not in cols]
        idx = [rows[0].index(c) for c in geo_cols]
        m = {tuple(r[i] for i in idx): r for r in rows[1:]}
        oidx = [out[0].index(c) for c in geo_cols]
        mcols = [rows[0].index(c) for c in cols]
        out[0] = out[0] + cols
        for r in out[1:]:
            mr = m.get(tuple(r[i] for i in oidx))
            r.extend([mr[i] for i in mcols] if mr else [None] * len(cols))
    return out


def acs(force: bool):
    d = EXT / "acs"
    if not os.environ.get("CENSUS_API_KEY"):
        raise RuntimeError("CENSUS_API_KEY is not set. The Census API now needs a key for every request.\n"
                           "Get a free key at https://api.census.gov/data/key_signup.html, then run\n"
                           "  export CENSUS_API_KEY=your_key_here\n  python3 -m pipeline.fetch_external")
    for table in ACS_TABLES:
        path = d / "tables" / f"{table}.json"
        if force or not path.exists():
            save(path, get(f"{ACS_API}/groups/{table}.json"))
    log("ACS table labels saved")
    for name, params in ACS_LEVELS.items():
        path = d / f"{name}.json"
        if path.exists() and not force:
            continue
        log(f"ACS {ACS_YEAR} 5-year: {name}")
        rows = acs_query(params)
        save(path, json.dumps(rows).encode())
        log(f"  {len(rows) - 1:,} rows")
    states = json.loads((d / "state.json").read_text())
    col = states[0].index("state")
    for row in states[1:]:
        st = row[col]
        path = d / "tract" / f"{st}.json"
        if path.exists() and not force:
            continue
        rows = acs_query({"for": "tract:*", "in": f"state:{st}"})
        save(path, json.dumps(rows).encode())
        log(f"ACS tracts {st}: {len(rows) - 1:,}")


def soi(force: bool):
    d = EXT / "soi"
    for name, (url, required) in SOI_FILES.items():
        try:
            download(url, d / name, force)
        except RuntimeError as e:
            if not required:
                log(f"  skipped optional {name}: {str(e).splitlines()[0]}")
                continue
            page = SOI_PAGES["zip" if "zp" in name else "county"]
            raise RuntimeError(f"{e}\nIf irs.gov blocks the script, download {name} by hand from\n"
                               f"  {page}\nand save it as {(d / name).relative_to(ROOT)}") from None


def popest(force: bool):
    name, url = POPEST_FILE
    try:
        download(url, EXT / "popest" / name, force)
    except RuntimeError as e:
        raise RuntimeError(f"{e}\nIf census.gov blocks the script, download {name} by hand from\n"
                           f"  {POPEST_PAGE}\nand save it as data/external/popest/{name}") from None


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--force", action="store_true", help="download files again")
    ap.add_argument("--only", choices=["acs", "geo", "soi", "popest"], nargs="+", help="just these sources")
    a = ap.parse_args(argv)
    steps = a.only or ["geo", "soi", "popest", "acs"]
    failed = []
    for step in steps:
        try:
            {"acs": acs, "geo": boundaries, "soi": soi, "popest": popest}[step](a.force)
        except (RuntimeError, OSError, ValueError) as e:
            failed.append(step)
            log(f"FAILED {step}: {e}")
    total = sum(p.stat().st_size for p in EXT.rglob("*") if p.is_file())
    log(f"data/external/ holds {total / 1e6:.0f} MB")
    if failed:
        log("Some downloads failed (see above). Re-run to retry; finished files are skipped.")
        sys.exit(1)
    log("Done. Next: python3 -m pipeline.areas")


if __name__ == "__main__":
    main()
