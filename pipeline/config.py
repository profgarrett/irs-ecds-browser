"""Shared paths and settings for the ECDS pipeline.

Update RELEASE when a new FOIA extract is dropped into raw/.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

# --- Source files --------------------------------------------------------
RELEASE = "2026-06-22"
RAW_DIR = ROOT / "raw"
MASTER_PATH = RAW_DIR / f"FOIA-MASTER.DT{RELEASE}.TXT"
PARTNER_PATH = RAW_DIR / f"FOIA-PARTNER.DT{RELEASE}.TXT"
CONTACT_PATH = RAW_DIR / f"FOIA-CONTCT.DT{RELEASE}.TXT"
CONSOLIDATED_FIRMS_XLSX = ROOT / "old" / "consolidated_firms.xlsx"

# The IRS files are Windows-1252, not UTF-8 (e.g. 0xB2 = "²", 0xDD = "Ý").
RAW_ENCODING = "cp1252"

# --- Geocoding database (the Django addresscleaner project) -------------
GEOCODE_DB = ROOT / "addresscleaner" / "db.sqlite3"
COUNTY_FIPS_CSV = ROOT / "addresscleaner" / "data_cleanaddresscounty" / "all-geocodes-v2023.csv"
GEOCODE_DIR = ROOT / "data" / "geocode"
BATCH_DIR = GEOCODE_DIR / "batches"          # CSVs to upload to the Census geocoder
RESULT_DIR = GEOCODE_DIR / "results"         # CSVs returned by the Census geocoder
BATCH_KEYS = GEOCODE_DIR / "batch_keys.csv"  # batch row id -> address_key
CENSUS_BATCH_SIZE = 9999                     # Census limit is 10,000 rows per file

# --- Area profiles: boundaries, Census ACS, IRS SOI (pipeline.fetch_external) ---
EXTERNAL_DIR = ROOT / "data" / "external"    # downloads, not in git
GEO_YEAR = 2024     # cartographic boundary files: 2020 tracts, Connecticut planning regions
ZCTA_YEAR = 2020    # ZCTAs are redrawn only for each decennial census
ACS_YEAR = 2024     # ACS 5-year 2020-2024 (matches the 2024 boundaries)
SOI_YEAR = 2023     # IRS SOI individual income tax statistics, county and ZIP code data
SOI_TREND_YEARS = (2018, 2019, 2020, 2021, 2022)   # earlier SOI county files, for trends (market page)
POPEST_VINTAGE = 2025   # Census population estimates, counties and states, July 1 2020-2025

# --- Outputs -------------------------------------------------------------
INTERIM_DIR = ROOT / "data" / "interim"
OUTPUT_DIR = ROOT / "data" / "output"
EXPORT_CSV = OUTPUT_DIR / f"ecds_firms_{RELEASE}.csv"
DICTIONARY_MD = OUTPUT_DIR / "data_dictionary.md"
SITE_DIR = ROOT / "docs"                     # GitHub Pages serves /docs on main
SITE_DATA_DIR = SITE_DIR / "data"
SITE_AREA_DIR = SITE_DATA_DIR / "areas"          # area statistics, rebuilt with every build
SITE_GEO_DIR = SITE_DIR / "geo" / str(GEO_YEAR)  # boundaries, rebuilt only when GEO_YEAR changes
SITE_CONTEXT_DIR = SITE_DIR / "context" / f"acs{ACS_YEAR}-soi{SOI_YEAR}"  # ACS + SOI per area; rebuilt when missing

# --- Firm size buckets (YTD transmitted returns), same as the old R code -
LARGE_FIRM_SIZE = 10_000
MEDIUM_FIRM_SIZE = 1_000
SMALL_FIRM_SIZE = 100

# Cap on year-over-year change in transmitted returns (+/- 100%).
ABS_CHANGE_THRESHOLD = 1.0
