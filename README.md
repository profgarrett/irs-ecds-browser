# Tax Practice Research (IRS ECDS e-File Provider Browser)

Cleans the IRS Electronic Filing (ECDS) FOIA extract, exports one firm-level file,
and publishes a static site for tax practices (owners, people opening or buying a firm)
on GitHub Pages (`docs/`): a map of every e-file firm, a market analysis of any state or
county, and a competitive analysis of the firms in any area. The map has two panels: the
left one is about the **area**, the right one about the **firms**. A large Nation / State /
County toggle at the top of the left panel sets the level:

- **Nation** (default): state borders and one bubble per state with its abbreviation and
  number of firms. Click a state (bubble or anywhere inside it) to open it.
- **State**: that state's county borders and one bubble per county with its number of firms.
  Click a county to open it.
- **County**: every firm in the county as a dot; click a dot for the firm's details.

The toggle goes back up a level, or down again to the last state or county opened.

**Left panel (area)**: a short summary of the US, state or county on the map (`summary.js`):
population (Census estimate for the latest July 1, else ACS) and its change since 2020,
returns filed by the area's active tax preparers last season, and residents' returns
claiming the EITC (IRS SOI). The **Market analysis** button opens `market.html` for that
area (`market.html#area=county:54061`, `#area=state:54`, `#area=us`): at a glance; how the
area compares with the other counties of its state (or the other states), with its rank
and its percentile among all US counties (states) for population, growth, paid-prepared
and EITC shares and their change, Schedule C share, income, paid returns per active
preparer; a sortable table of all those counties (states); trends (population 2020–2025,
residents' returns, paid-prepared returns, EITC and Schedule C returns over the SOI tax
years, indexed to the first year, against the state and the US; tax preparers by season);
client mix; ACS demographics; a print layout.

**Right panel (firms)**: at the top, "Compare firms in" chooses what to compare: the
current county, ZIP areas / census tracts clicked on the map, a box drawn on the map, or
firms ticked in the list. Below it: the number of firms, "Filters" (collapsible: filing
status, firm size, approximate locations), the firm search, and the largest firms in the
current nation, state or county (top 100 by returns this season: name, legal business name
when it adds something, city, state and returns; click one to open it); the list and all
counts follow the search and the filters, and narrow to the selection when ZIP areas,
tracts or a box are chosen (the map still shows the whole view).
**Run competitive analysis** opens `analysis.html` with the selection in its address (e.g.
`analysis.html#sel=zcta:26501,26505&check=54061.14181949`). The report shows, in order:
who competes here (the 15 largest records with their returns and share of the market — a
click on a name jumps to it in the firm list — brand groups, sizes, credentials); at a
glance (residents' paid-prepared returns, active records, Schedule C share); the client mix
(also on the market page); growth over the extract's three seasons; and every firm in the
selection (sortable, filterable; pointing at a name shows its business address on a small
map). It has a print layout. Links: `#area=state:54`, `#area=county:54061`.

**Report pages (top bar)**: on `market.html` and `analysis.html`, **Back** (left of the
site title) returns to the map at that area or with that selection; on the right, a switch
between the market and competitive analysis of the same place (the competitive analysis
needs a county), and **Subscribe for updates**, which opens the MailerLite sign-up form
(account 723162, form `RjZfUL`; MailerLite's universal script is loaded in the head of both
pages).

Replaces the R code in `old/` (`data_load_functions.R`). Gender, PTIN, and ACS
steps from the R code are not ported.

## Layout

| Path | What |
|---|---|
| `raw/` | IRS FOIA files `FOIA-MASTER`, `FOIA-PARTNER`, `FOIA-CONTCT` (not in git) |
| `pipeline/config.py` | Paths, release date, firm-size thresholds |
| `pipeline/clean.py` | Step 1 – load and clean the three files |
| `pipeline/geocode.py` | Step 2 – match addresses to `addresscleaner/db.sqlite3`, write Census batches, import results |
| `pipeline/geocode_submit.py` | Upload batches to the Census geocoder (needs internet; standard library only) |
| `pipeline/fetch_external.py` | Download boundaries, ACS, SOI (2018–2023) and Census population estimates (needs internet; standard library only) |
| `pipeline/areas.py` | Place firms in state / county / tract / ZCTA; write map boundaries to `docs/geo/<year>/` |
| `pipeline/census.py` | ACS measures (with margins of error) and SOI measures per area |
| `pipeline/export.py` | Step 3 – `data/output/ecds_firms_<release>.csv` + `data_dictionary.md` (calls `areas.assign`) |
| `pipeline/area_stats.py` | Area profiles: provider statistics per area (`docs/data/areas/`) and resident context (`docs/context/`) |
| `pipeline/build_site.py` | Step 4 – data files for the map in `docs/data/` (and the area files) |
| `pipeline/market.py` | Competitive-analysis data in `docs/data/market/` (called by `build_site`); `python3 -m pipeline.market xwalk` builds the ZIP–tract overlay cache once |
| `pipeline/brands.py` | Brand groups (chains split by spelling, generic names) for the competitor tables |
| `pipeline/trends.py` | Market-page trend and comparison files in `docs/data/market/trend/` (called by `market`) |
| `docs/` | The static website (GitHub Pages); `app.js` is the map, the Nation / State / County views and the firm list, `summary.js` the left-panel area summary, `builder.js` the competitive-analysis options, `market.js` the shared data and selection code, `report.js` shared report code, `market.html`/`market-report.js` the market analysis, `analysis.html`/`analysis.js` the competitive analysis. `areas.js` (the old area-profile panel) is no longer loaded |
| `docs/track.js` | Usage analytics: events to Google Tag Manager / GA4 / BigQuery; setup and queries in `ANALYTICS.md` |
| `serve.js` | Local preview server for `docs/` (`node serve.js`) |
| `tests/` | `python3 -m unittest discover -s tests -t .` |

## Run

```bash
pip install -r requirements.txt
./run_pipeline.sh                 # or run the steps one at a time, see the script
```

### Preview the site locally

```bash
node serve.js          # http://127.0.0.1:8080/   (node serve.js 3000 for another port)
```

`serve.js` serves `docs/` with no dependencies (Node 18+). Opening `docs/index.html`
straight from disk won't work, because browsers block `fetch()` of the `data/` files
over `file://`.

### Geocoding

1. `python3 -m pipeline.geocode prepare` looks up each firm's business address
   (mailing address if business is blank) in `addresscleaner/db.sqlite3`, using the
   same `address_key` format as that project. Addresses not found are written to
   `data/geocode/batches/batch_NNNN.csv` (≤ 9,999 rows each; Census limit is 10,000).
   PO boxes and non-US addresses are skipped.
2. `python3 -m pipeline.geocode_submit` uploads the batches one at a time to
   <https://geocoding.geo.census.gov/geocoder/geographies/addressbatch> and saves
   `data/geocode/results/result_NNNN.csv`. Each batch takes ~3–20 minutes; stop and
   re-run any time, finished batches are skipped. Output is also logged to
   `data/geocode/submit.log`. (You can also upload a batch by hand through the
   Census web form and save the download under the same name.)

   If a batch keeps failing with HTTP 400:
   - Make sure only one upload runs at a time (don't use `--workers 2`).
   - `python3 -m pipeline.geocode_submit --only N --split` sends batch N in
     1,000-row pieces and halves any piece the Census rejects until the bad rows
     are found. Good rows are saved as the normal result; rejected rows are listed
     in `data/geocode/rejected_rows.csv`.
   - Batch files contain no quotes or commas inside fields (the Census parser is
     not a full CSV parser). `python3 -m pipeline.geocode rebuild-batches`
     rewrites any batch without results from `batch_keys.csv`, keeping the ids.
3. `python3 -m pipeline.geocode import` copies `db.sqlite3` to
   `db.sqlite3.bak-YYYYMMDD` (once per day), then adds every result to the database:
   matches become `CleanAddress` + `CleanAddressCounty` rows linked from a new
   `RawAddress` (`status='ok'`, score 100 = exact, 90 = non-exact); no-matches are
   stored as `RawAddress` with `status='error'` so they are not re-sent.
4. Re-run `export` and `build_site`. Firms still without a street-level match are
   placed at the average location of geocoded addresses in their ZIP code
   (`geo_precision = zip`). So are firms whose stored match is in another state *and*
   another ZIP code than their address (793 in the June 2026 extract; mostly older
   addresscleaner matches such as a Norwich, CT office matched to Hackensack, NJ).

### Area profiles

On a computer with normal internet access, once per data year:

```bash
export CENSUS_API_KEY=your_key      # free: https://api.census.gov/data/key_signup.html
python3 -m pipeline.fetch_external  # ~250 MB into data/external/ (not in git); re-run to resume
```

This downloads the Census 2024 cartographic boundary files (states, counties, 2020
tracts; 2020 ZCTAs), ACS 2020–2024 5-year estimates (via the Census API, which now
requires a key), the IRS SOI tax year 2023 county and ZIP code files, the SOI county files
for tax years 2018–2022 (`SOI_TREND_YEARS`, for the market page's trends) and the Census
population estimates for states and counties, July 2020–2025 (`POPEST_VINTAGE`). The last
two need no key: `python3 -m pipeline.fetch_external --only soi popest`. Then
`./run_pipeline.sh` (or `export` + `build_site`) does the rest:

- `export` places every firm in a state, county, tract and ZCTA by its map location
  (`geo_county_geoid`, `geo_tract_geoid`, `geo_zcta`, `geo_area_method`). This replaces
  the geocoder's FIPS columns, which were not zero-padded for older addresses. Firms at
  a ZIP-code center get a county and ZCTA but no tract. Connecticut uses its planning
  regions, as ACS 2020–2024 and SOI 2023 do.
- `build_site` writes `docs/geo/<year>/` (boundaries, ~78 MB) and `docs/context/acs<y>-soi<y>/`
  (names, ACS and SOI per area, ~26 MB) only when they are missing, and `docs/data/areas/`
  (provider statistics, ~18 MB) on every run. The first two only change with the data
  years, so git stores them once.

What a profile shows: ERO application records, filers and returns for the extract's
three seasons, firm size, partner credentials, e-file roles, brand groups, applications
by year; filing records per 10,000 adults (with its percentile among US areas of the same
kind); ACS measures with margins of error (low reliability marked when the coefficient
of variation is above 30%); SOI returns, paid-preparer, VITA, EITC and e-file shares
(counties, states, ZIP areas only); and the local filing ratio, an upper bound on the
share of residents' paid-prepared returns filed by providers registered in the area
(see the notes at the top of `pipeline/area_stats.py`). Profiles have shareable URLs
(`#area=county:54061`) and a CSV download.

To move to newer data, change `GEO_YEAR`, `ACS_YEAR` or `SOI_YEAR` in `pipeline/config.py`,
run `fetch_external`, and rebuild; new `docs/geo/` and `docs/context/` folders are written.

### Competitive analysis data

`build_site` also writes `docs/data/market/` (~81 MB, ~26 MB gzipped) when the overlay
cache exists, including `trend/us.json` and `trend/<state>.json` (population and SOI series,
provider totals by season, US percentiles of the comparison measures; `pipeline/trends.py`)
for the market page and the left-panel summary. Without the population or earlier SOI
files the site still works; the growth figures and trend charts are left out. Create it once (about a minute; resumable):

```
python3 -m pipeline.market xwalk   # data/interim/xwalk/<state>.csv
python3 -m pipeline.market         # rewrite docs/data/market/ for the current build only
```

IRS SOI has no tract figures, so tract and box selections split the ZIP figures across
tracts and scale them to the county totals. The split uses a population-weighted overlay of
the ZCTA and tract boundaries, or the HUD-USPS ZIP–tract crosswalk (residential ratio) when a
file with columns ZIP, TRACT, RES_RATIO is in `data/external/hud/` (`.csv` or `.xlsx`;
download from huduser.gov with a free HUD User account). See the notes at the top of
`pipeline/market.py`.

### Publish on GitHub Pages

```bash
git add -A && git commit -m "Build site for <release>"
git remote add origin https://github.com/<you>/irs-ecds-browser.git   # first time
git push -u origin main
```

Then in the GitHub repository: **Settings → Pages → Build and deployment → Deploy
from a branch → `main` / `/docs`**. The map loads MapLibre from `docs/vendor/` and
basemap tiles from OpenFreeMap (no API key).

`docs/data/` is about 180 MB, within GitHub's limits, but each rebuild adds that much
to the repo history. What a visitor downloads (GitHub Pages gzips JSON on the fly):

| File | Gzipped | When |
|---|---|---|
| `points.json` | 1.6 MB | on page load; the state bubbles, the filters and every firm's location |
| `geo/2024/states.json` | 0.3 MB | on page load; state borders |
| `names.json` | 5.3 MB | right after the map appears; the firm list and search |
| `details/<N>.json` | ~45 KB each (999 files) | when a popup opens; nearby firms share a file |
| `areas/state.json` + `areas/firms.json` + `geo/2024/index.json` + `context/.../state.json` | ~1.2 MB | first state opened (each firm's county; county bubble positions) |
| `geo/2024/counties.json` | 1.2 MB | first state opened (county borders); tract and ZCTA boundaries are not used by the page now |

Firms are stored in map order with delta-encoded coordinates, which keeps these small
(see the notes at the top of `pipeline/build_site.py`). All three carry the same build
id, so a visitor whose page loaded before a redeploy is asked to reload rather than
shown another firm's details.

## New FOIA release

Drop the new files into `raw/`, change `RELEASE` in `pipeline/config.py`, and run
`./run_pipeline.sh` plus the geocoding upload. Only addresses not already in the
database are sent to the Census Bureau.

## Notes on the data

- Files are Windows-1252 encoded, not UTF-8.
- The partner file has stray `"` characters in `LICENSED-IND` (`...,",C`), so it is read with quoting off.
- One contact record is split across two lines; it is re-joined.
- Partner professional type codes: A = Attorney, C = CPA, E = Enrolled Agent; B, O, P, R, T, X are kept as codes.
- `firm_size` follows the R code: tiny < 100 returns (including 0), small 100+, medium 1,000+, large 10,000+. `is_filer` marks firms with any returns transmitted this year.
