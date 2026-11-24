#!/usr/bin/env bash
# Rebuild everything from raw/. Two steps need normal internet access and are run
# separately: the geocoding upload (pipeline.geocode_submit) and the Census/IRS
# downloads for the area profiles (CENSUS_API_KEY=... python3 -m pipeline.fetch_external).
set -euo pipefail
cd "$(dirname "$0")"
python3 -m pipeline.clean
python3 -m pipeline.geocode prepare   # writes data/geocode/batches/ for new addresses
python3 -m pipeline.geocode import    # loads any Census results in data/geocode/results/
python3 -m pipeline.export
python3 -m pipeline.build_site
