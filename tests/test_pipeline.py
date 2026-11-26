"""Tests for the ECDS pipeline.  Run:  python3 -m unittest discover -s tests -t ."""
import json
import sqlite3
import tempfile
import unittest
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

from pipeline import area_stats, areas, brands, build_site, census, clean, config, fetch_external, geocode, market, trends

try:
    import geopandas as gpd
    from shapely.geometry import box
except ImportError:  # area tests need geopandas
    gpd = None


class CleanHelpers(unittest.TestCase):
    def test_squish_and_digits(self):
        s = pd.Series(["  a   b ", "", None, "603/867-5390              "])
        self.assertEqual(clean.squish(s).tolist()[0], "a b")
        self.assertTrue(pd.isna(clean.squish(s)[1]))
        self.assertEqual(clean.digits_only(s)[3], "6038675390")

    def test_smart_title(self):
        s = pd.Series(["JOHN SMITH", "mary jones", "McDonald"])
        self.assertEqual(clean.smart_title(s).tolist(), ["John Smith", "Mary Jones", "McDonald"])

    def test_firm_size_buckets(self):
        s = pd.Series([0, 99, 100, 999, 1000, 9999, 10000], dtype="Int64")
        self.assertEqual(clean.firm_size(s).tolist(),
                         ["tiny", "tiny", "small", "small", "medium", "medium", "large"])

    def test_capped_change(self):
        cur = pd.Series([150, 0, 10, 0, 500], dtype="Int64")
        prev = pd.Series([100, 100, 0, 0, 100], dtype="Int64")
        out = clean.capped_change(cur, prev).tolist()
        self.assertAlmostEqual(out[0], 0.5)
        self.assertEqual(out[1], -1.0)
        self.assertEqual(out[2], 1.0)     # new filer
        self.assertTrue(np.isnan(out[3]))  # 0 -> 0
        self.assertEqual(out[4], 1.0)     # capped

    def test_reject_rate_zero_denominator(self):
        r = clean.safe_ratio(pd.Series([1, 0], dtype="Int64"), pd.Series([4, 0], dtype="Int64"))
        self.assertEqual(r[0], 0.25)
        self.assertTrue(np.isnan(r[1]))

    def test_brand_and_suffix(self):
        names = pd.Series(["H & R Block #123", "Jackson Hewitt Tax Service", "HRB Tax Group, Inc.",
                           "Smith CPA LLC", "DBA/ JACKSON HEWITT"])
        norm = clean.normalize_company(names)
        self.assertEqual(norm[3], "smith cpa")
        b = clean.brand_from_dba(norm).tolist()
        self.assertEqual(b[:3], ["h&r block", "jackson hewitt", "h&r block"])
        self.assertTrue(pd.isna(b[3]))
        self.assertEqual(b[4], "jackson hewitt")

    def test_po_box(self):
        s = pd.Series(["P.O. Box 12", "PO BOX 5", "123 Boxwood Ln", "Box 44", None])
        self.assertEqual(clean.is_po_box(s).tolist(), [True, True, False, True, False])

    def test_repair_split_lines(self):
        text = "A,B,C\n1,2,3\n4,\n5,6\n7,8,9\n"
        self.assertEqual(clean.repair_split_lines(text, 3), "A,B,C\n1,2,3\n4,5,6\n7,8,9\n")


class GeocodeKeys(unittest.TestCase):
    def test_key_matches_addresscleaner_format(self):
        k = geocode.make_key(pd.Series(["1499 W Palmetto Park RD"]), pd.Series(["Suite 107"]),
                             pd.Series(["Boca Raton"]), pd.Series(["FL"]), pd.Series(["33486"]))
        self.assertEqual(k[0], "1499 w palmetto park rd suite 107, boca raton, fl 33486")

    def test_census_field_removes_quotes_and_commas(self):
        s = geocode.census_field(pd.Series(['2881 EL CAMINO REAL SUITE "G"', "12 Main St, Ste 4", "Café  Rd", None,
                                            "2470 WINDY HILL RD STE 115\\", "|6314 Corina Dr", "317 W 6th St. Suite:102",
                                            "58 East 100 North (83-13)", "O'Fallon"]))
        self.assertEqual(s.tolist(), ["2881 EL CAMINO REAL SUITE G", "12 Main St Ste 4", "Cafe Rd", "",
                                      "2470 WINDY HILL RD STE 115", "6314 Corina Dr", "317 W 6th St. Suite 102",
                                      "58 East 100 North (83-13)", "O'Fallon"])

    def test_census_street_prefers_house_number(self):
        s = geocode.census_street(pd.Series(["Suite 5", "12 Main St"]), pd.Series(["100 Oak Ave", "Ste 2"]))
        self.assertEqual(s.tolist(), ["100 Oak Ave", "12 Main St"])


class GeocodeImport(unittest.TestCase):
    """Import synthetic Census results into an empty copy of the db schema."""

    def test_import_round_trip(self):
        tmp = Path(tempfile.mkdtemp())
        db = tmp / "db.sqlite3"
        with sqlite3.connect(f"file:{config.GEOCODE_DB}?mode=ro", uri=True) as src, sqlite3.connect(db) as dst:
            for (sql,) in src.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name LIKE 'geocode_%'"):
                dst.execute(sql)
        old = (config.RESULT_DIR, config.BATCH_KEYS, config.GEOCODE_DB)
        try:
            config.RESULT_DIR = tmp / "results"
            config.RESULT_DIR.mkdir()
            config.BATCH_KEYS = tmp / "keys.csv"
            pd.DataFrame({
                "id": ["1", "2"], "batch": ["1", "1"],
                "address_key": ["4600 silver hill rd, washington, dc 20233", "1 nowhere, x, dc 00000"],
                "street": ["4600 Silver Hill Rd", "1 Nowhere"], "street2": ["", ""],
                "city": ["Washington", "X"], "state": ["DC", "DC"], "postal": ["20233", "00000"],
            }).to_csv(config.BATCH_KEYS, index=False)
            (config.RESULT_DIR / "result_0001.csv").write_text(
                '"1","4600 Silver Hill Rd, Washington, DC, 20233","Match","Exact",'
                '"4600 SILVER HILL RD, WASHINGTON, DC, 20233","-76.92748,38.84601","76355984","L",'
                '"11","001","980000","1034"\n'
                '"2","1 Nowhere, X, DC, 00000","No_Match"\n')
            geocode.import_results(db_path=db)
            geocode.import_results(db_path=db)  # second run must not duplicate
            with sqlite3.connect(db) as con:
                rows = con.execute("SELECT address_key, status, clean_address_id FROM geocode_rawaddress "
                                   "ORDER BY id").fetchall()
                self.assertEqual(len(rows), 2)
                self.assertEqual(rows[0][1], "ok")
                self.assertEqual(rows[1][1], "error")
                x, y, staddr, sub = con.execute(
                    "SELECT x, y, staddr, subregion FROM geocode_cleanaddress").fetchone()
                self.assertAlmostEqual(x, -76.92748)
                self.assertEqual(staddr, "4600 SILVER HILL RD")
                self.assertEqual(sub, "District of Columbia")
                lk = geocode.db_lookup(con)
                self.assertEqual(lk.loc[lk.raw_status == "ok", "county_fips"].iloc[0], "001")
        finally:
            config.RESULT_DIR, config.BATCH_KEYS, config.GEOCODE_DB = old


class BuildSite(unittest.TestCase):
    @staticmethod
    def _firms():
        n = 6
        return pd.DataFrame({
            "cust_id": pd.array([10, 11, 12, 13, 14, 15], dtype="Int64"),
            "geo_precision": ["address", "zip", "address", "none", "address", "zip"],
            "geo_lat": [39.62950, 39.62950, 34.05220, np.nan, 39.62951, 38.90000],
            "geo_lon": [-79.95590, -79.95590, -118.24370, np.nan, -79.95591, -77.03000],
            "dba_name": pd.array(["ACME TAX", None, "LA TAX", "GONE", "H&R BLOCK 123", "DC CPA"], dtype="string"),
            "legal_name": ["ACME TAX LLC", "BETA CPA", "LA TAX INC", "GONE", "HRB GROUP", "DC CPA PC"],
            "supercompany": pd.array(["Acme Tax", "Beta", "Someone Else", "", "H&R Block", None], dtype="string"),
            "busn_city": ["MORGANTOWN", "MORGANTOWN", "LOS ANGELES", "X", "MORGANTOWN", None],
            "mail_city": [None, None, None, None, None, "WASHINGTON"],
            "busn_state": ["WV", "WV", "CA", "WV", "WV", "DC"],
            "busn_country": ["USA"] * n,
            "busn_addr1": ["1 MAIN ST", "2 HIGH ST", "3 SUNSET BLVD", "X", "5 MAIN ST", "6 K ST"],
            "busn_addr2": [None] * n,
            "busn_postal": ["26505", "26505", "90012", "26505", "26505", "20001"],
            "ytd_trnsmt_ret": pd.array([50, 5000, 20000, 1, None, 0], dtype="Int64"),
            "firm_size": ["tiny", "medium", "large", "tiny", "tiny", "tiny"],
            "is_filer": pd.array([True, True, True, True, False, False], dtype="boolean"),
            "is_filer_prv1": [True] * n,
            "is_ero": [True, False, True, False, True, False],
            "geo_matched_address": [None] * n, "geo_county_name": ["Monongalia County"] * n,
            "phone": ["3045550100"] * n, "ero_effdt": [date(2014, 12, 23)] * n,
            "ytd_act_ret": [0] * n, "ytd_rej_ret": [0] * n,
            "prv1_trnsmt_ret": [0] * n, "prv2_trnsmt_ret": [0] * n,
            "ytd_reject_rate": [np.nan] * n, "prv1_reject_rate": [0.12346] * n,
            "partners_total": [1] * n, "partners_licensed": [0] * n,
            "partner_names": ["Jane Doe (CPA)"] * n, "contact_names": [None] * n,
        })

    def test_informative_legal_names(self):
        self.assertEqual(build_site.informative_legal_names(
            ["James Gale", "Angela C Rodriguez", "Zankas And Barnes", "", None],
            ["James S Gale Cpa", "Tanti's Tax Services", "Zankas And Barnes P.C.", "X Tax", "Y Tax"]),
            ["", "Angela C Rodriguez", "", "", ""])

    def test_brand_dropped_when_in_name(self):
        self.assertEqual(build_site.drop_redundant_brand(["Acme", "H&R Block", "Other", ""],
                                                         ["Acme Tax", "H&R Block 123", "Beta", "X"]),
                         ["", "", "Other", ""])

    def test_build_round_trip(self):
        src = self._firms()
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            (out / "firms.json").write_text("{}")          # leftovers from an older build
            (out / "details").mkdir()
            (out / "details" / "999.json").write_text("{}")
            info = build_site.build(src, out, rows_per_shard=2, build_id="test")
            P = json.loads((out / "points.json").read_text())
            N_ = json.loads((out / "names.json").read_text())
            shards = sorted((out / "details").glob("*.json"), key=lambda p: int(p.stem))

            self.assertFalse((out / "firms.json").exists())
            self.assertEqual([p.name for p in shards], ["0.json", "1.json", "2.json"])
            self.assertEqual(info, {"firms": 5, "shards": 3, "v": "test"})
            self.assertEqual(P["v"], "test")
            self.assertEqual(N_["v"], "test")

            rows = [r for p in shards for r in self._shard(p)]
            ids = [r["id"] for r in rows]
            self.assertEqual(sorted(ids), [10, 11, 12, 14, 15])  # 13 has no location
            lat = np.cumsum(P["lat"]) / P["scale"]
            lon = np.cumsum(P["lon"]) / P["scale"]
            by_id = src.set_index(src["cust_id"].astype(int))
            for k, cid in enumerate(ids):
                s = by_id.loc[cid]
                self.assertAlmostEqual(lat[k], s.geo_lat, places=5)
                self.assertAlmostEqual(lon[k], s.geo_lon, places=5)
                a = P["a"][k]
                self.assertEqual(P["sizes"][a & 3], s.firm_size)
                self.assertEqual((a >> 2) & 1, int(s.is_filer))
                self.assertEqual((a >> 3) & 1, int(s.geo_precision == "zip"))
                self.assertEqual(N_["r"][k], 0 if pd.isna(s.ytd_trnsmt_ret) else int(s.ytd_trnsmt_ret))
            k = ids.index(11)
            self.assertEqual((N_["n"][k], N_["c"][k]), ("Beta Cpa", "Morgantown"))
            self.assertEqual(P["states"][P["s"][k]], "WV")
            wv = P["states"].index("WV")
            self.assertEqual((P["state_fips"][wv], P["state_names"][wv], P["state_pt"][wv]),
                             ("54", "West Virginia", None))
            self.assertEqual(N_["c"][ids.index(15)], "Washington")
            self.assertEqual(N_["sc"][ids.index(10)], "")              # "Acme Tax" is in the name
            self.assertEqual(N_["sc"][ids.index(12)], "Someone Else")
            self.assertEqual(N_["l"][ids.index(11)], "")                # no DBA: the name is the legal name
            self.assertEqual(N_["l"][ids.index(14)], "Hrb Group")       # says more than "H&R Block 123"
            # Same spot: busier firm first; the Morgantown firms are neighbours.
            self.assertEqual(ids.index(11) + 1, ids.index(10))
            self.assertEqual(abs(ids.index(14) - ids.index(10)), 1)
            d = rows[ids.index(10)]
            self.assertEqual((d["ero"], d["roles"], d["rr1"]), ("2014-12-23", "ero", 0.1235))
            self.assertNotIn("rr", d)
            self.assertNotIn("contacts", d)

    @staticmethod
    def _shard(path):
        data = json.loads(path.read_text())
        assert data["v"] == "test"
        return data["rows"]


class GeocodeChecks(unittest.TestCase):
    def test_implausible_match(self):
        g = pd.DataFrame({
            "matched_address": ["243 Main St, Hackensack, NJ, 07601, USA",      # other state and ZIP
                                "1101 N CARRIER PKWY, GRAND PRAIRIE, TX, 75050",  # state typo, same ZIP
                                "5 X ST, BOSTON, MA, 02110", None],
            "state": ["CT", "LA", "MA", "WV"], "zip5": ["06360", "75050", "02111", "26505"]})
        self.assertEqual(geocode.implausible_match(g).tolist(), [True, False, False, False])


@unittest.skipIf(gpd is None, "geopandas not installed")
class Areas(unittest.TestCase):
    """Two side-by-side counties, one tract each, two ZCTAs (26525 covers only half of county 2)."""

    @staticmethod
    def layers():
        def layer(ids, names, boxes, state="54", abbr="WV"):
            return gpd.GeoDataFrame({"geoid": ids, "name": names, "state": state, "abbr": abbr},
                                    geometry=[box(*b) for b in boxes], crs=4326)
        left, right = (-81, 38, -80, 40), (-80, 38, -79, 40)
        return {"state": layer(["54"], ["West Virginia"], [(-81, 38, -79, 40)]),
                "county": layer(["54061", "54077"], ["Monongalia County", "Preston County"], [left, right]),
                "tract": layer(["54061010100", "54077960100"], ["Census Tract 101", "Census Tract 9601"], [left, right]),
                "zcta": layer(["26505", "26525"], ["ZIP area 26505", "ZIP area 26525"], [left, (-80, 38, -79, 39)], "", "")}

    @staticmethod
    def firms():
        return pd.DataFrame({
            "cust_id": [1, 2, 3, 4, 5, 6],
            "geo_precision": ["address", "address", "zip", "none", "address", "address"],
            "geo_lon": [-80.5, -78.995, -79.5, np.nan, -100.0, -79.5],
            "geo_lat": [39.0, 38.5, 39.5, np.nan, 30.0, 39.5],
            "busn_zip5": pd.array(["26505", "26525", "26505", None, "77001", "26525"], dtype="string"),
        })

    def test_assign(self):
        a = areas.assign(self.firms(), self.layers())
        self.assertEqual(a["geo_area_method"].tolist(), ["point", "nearest", "zip", "none", "none", "point"])
        self.assertEqual(a["geo_county_geoid"].tolist()[:3], ["54061", "54077", "54077"])
        self.assertEqual(a["geo_state_fips"][0], "54")
        self.assertEqual(a["geo_county_fips"][0], "061")
        self.assertEqual(a["geo_county_name"][1], "Preston County")
        self.assertEqual(a["geo_tract_geoid"][0], "54061010100")
        self.assertTrue(pd.isna(a["geo_tract_geoid"][2]))         # ZIP-center: no tract
        self.assertEqual(a["geo_zcta"][2], "26505")                 # ZIP-center: the firm's own ZIP
        self.assertEqual(a["geo_zcta"][5], "26525")                 # outside every ZCTA: falls back to its ZIP
        self.assertTrue(a.loc[[3, 4], "geo_county_geoid"].isna().all())

    def test_pad_fips(self):
        df = pd.DataFrame({"geo_state_fips": ["4", "54", None], "geo_county_fips": ["13", "061", None],
                           "geo_county_name": ["Maricopa County", "Monongalia County", None]})
        a = areas.pad_fips(df)
        self.assertEqual(a["geo_county_geoid"].tolist()[:2], ["04013", "54061"])
        self.assertEqual(a["geo_area_method"].tolist(), ["geocoder", "geocoder", "none"])

    def test_encode_geometry_round_trip(self):
        enc = areas.encode_geometry(box(-80.5, 39.0, -80.25, 39.5), scale=10_000)
        ring = np.cumsum(np.array(enc[0][0]).reshape(-1, 2), axis=0) / 10_000
        self.assertEqual(ring.min(axis=0).tolist(), [-80.5, 39.0])
        self.assertEqual(ring.max(axis=0).tolist(), [-80.25, 39.5])

    def test_area_stats_build(self):
        f = self.firms()
        f = f.join(areas.assign(f, self.layers()))
        n = len(f)
        f["firm_size"] = ["tiny", "small", "tiny", "tiny", "large", "medium"]
        f["supercompany"] = pd.array(["H&R Block", "H&R Block", "Solo", None, "X", "H&R Block"], dtype="string")
        for col, vals in {"is_filer": [1, 1, 0, 1, 1, 1], "is_filer_prv1": [1] * n, "is_filer_prv2": [0] * n,
                          "is_ero": [1, 1, 1, 1, 1, 0], "is_transmitter": [0, 1, 0, 0, 0, 0]}.items():
            f[col] = pd.array([bool(v) for v in vals], dtype="boolean")
        f["prv2_act_ret"] = [100, 50, 10, 0, 0, 7]
        f["ytd_trnsmt_ret"] = [5, 6, 0, 0, 1, 2]
        f["partners_prof_c"] = [1, 0, 0, 0, 0, 2]
        f["app_submit_date"] = [date(2025, 1, 2), date(2020, 5, 1), None, None, None, date(2025, 3, 3)]
        layers = {k: pd.DataFrame(v.drop(columns="geometry")) for k, v in self.layers().items()}
        ctx = {"acs": {}, "soi": {}}
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            (out / "county").mkdir()
            (out / "county" / "99.json").write_text("{}")                  # left from an older build
            info = area_stats.build(f, out, "test", layers=layers, ctx=ctx)
            S = json.loads((out / "state.json").read_text())
            F = S["p_fields"]
            us = dict(zip(F, S["us"]["p"]))
            self.assertEqual(us["rec"], 4)                                   # placed in a county
            self.assertEqual(S["rows"]["54"]["p"], S["us"]["p"])
            C = json.loads((out / "county" / "54.json").read_text())["rows"]
            mon, pre = (dict(zip(F, C[g]["p"])) for g in ("54061", "54077"))
            self.assertEqual((mon["rec"], pre["rec"]), (1, 3))
            self.assertEqual(pre["ntr"], 1)                                  # the ZIP-center record
            self.assertEqual(pre["e0"], 10)       # 50 is from a transmitter, 7 from a non-ERO
            self.assertEqual(pre["cpa"], 1)
            self.assertEqual(pre[f"y2025"], 1)
            self.assertEqual(C["54077"]["b"], [["H&R Block", 2, 8]])
            self.assertFalse((out / "county" / "99.json").exists())
            T = json.loads((out / "tract" / "54.json").read_text())["rows"]
            self.assertEqual(sum(r["p"][0] for r in T.values()), 3)
            codes = json.loads((out / "firms.json").read_text())
            self.assertEqual(codes["county"], [54061, 1, 54077, 2, -1, 2, 54077, 1])
            self.assertEqual(codes["tract"], [10100, 1, 960100, 1, -1, 3, 960100, 1])
            self.assertEqual(info["areas"]["county"], 2)

    def test_rle(self):
        self.assertEqual(area_stats.rle([5, 5, 5, -1, 7, 7]), [5, 3, -1, 1, 7, 2])
        self.assertEqual(area_stats.rle([]), [])


class Census(unittest.TestCase):
    def test_acs_measures(self):
        cols = {}
        for key, (kind, num, den) in census.ACS_MEASURES.items():
            for v in num + (den or []):
                cols[v + "E"], cols[v + "M"] = [100.0, 100.0], [10.0, 10.0]
        raw = pd.DataFrame(cols, index=["A", "B"])
        raw.loc["A", "B17001_002E"], raw.loc["A", "B17001_001E"] = 20, 200
        raw.loc["A", "B17001_002M"], raw.loc["A", "B17001_001M"] = 5, 20
        raw.loc["B", "B19013_001E"] = np.nan                                  # jam value already removed
        raw.loc["B", "B05002_013E"], raw.loc["B", "B05002_013M"] = 0, 12      # zero with a margin
        m = census.acs_measures(raw)
        self.assertAlmostEqual(m.loc["A", "poverty"], 0.1)
        self.assertAlmostEqual(m.loc["A", "poverty_moe"], np.sqrt(5 ** 2 - 0.01 * 20 ** 2) / 200)
        self.assertFalse(m.loc["A", "poverty_low"])
        self.assertTrue(pd.isna(m.loc["B", "income"]))
        self.assertFalse(m.loc["B", "income_low"])
        self.assertTrue(m.loc["B", "fborn_low"])
        self.assertAlmostEqual(m.loc["A", "lep"], 4.0)                        # four 100s over 100
        # Proportion formula is undefined here (p > 1), so the ratio formula is used.
        self.assertAlmostEqual(m.loc["A", "lep_moe"], np.sqrt(20 ** 2 + 4 ** 2 * 10 ** 2) / 100)


class FetchExternal(unittest.TestCase):
    def test_acs_query_merges_estimates_and_margins(self):
        import urllib.parse

        def fake(url, **kw):
            q = urllib.parse.parse_qs(urllib.parse.urlparse(url).query)
            cols = q["get"][0].split(",")
            rows = [[f"{c}-{st}{co}" for c in cols] + [st, co] for st, co in (("54", "061"), ("01", "001"))]
            if cols[0].endswith("M"):
                rows.reverse()
            return json.dumps([cols + ["state", "county"]] + rows).encode()
        old, fetch_external.get = fetch_external.get, fake
        try:
            out = fetch_external.acs_query({"for": "county:*"})
        finally:
            fetch_external.get = old
        h = out[0]
        self.assertEqual(len(h), 1 + 2 * len(fetch_external.ACS_VARS) + 2)
        r = out[1]
        self.assertEqual(r[h.index("B01003_001M")], "B01003_001M-54061")
        self.assertEqual(r[h.index("NAME")], "NAME-54061")


class Market(unittest.TestCase):
    def test_brand_groups(self):
        sc = pd.Series(["Liberty Tax Service", "Libertytax", "Dba Liberty Tax Service", "Liberty Tax Suburban",
                        "Tax Services", "H&R Block", "Block Advisors", "Smith Cpa", "Self"])
        g = brands.brand_groups(sc)
        self.assertEqual(list(g), ["Liberty Tax"] * 4 + ["", "H&R Block", "H&R Block", "Smith Cpa", ""])
        ch = brands.chains(pd.Series(["Liberty Tax"] * 3 + ["Smith Cpa"] * 12 + ["Jones"] * 2), min_records=10)
        self.assertEqual(ch, {"Smith Cpa": 12, "Liberty Tax": 3})

    def test_tract_estimates_add_up_to_counties(self):
        f = market.SOI_FIELDS
        zip_soi = pd.DataFrame([[100] * len(f), [50] * len(f)], index=["11111", "22222"], columns=f, dtype=float)
        w = pd.DataFrame({"zcta": ["11111", "11111", "22222"], "tract": ["54061000100", "54061000200", "54003000100"],
                          "w": [0.25, 0.75, 1.0]})
        county = pd.DataFrame([[200] * len(f), [40] * len(f)], index=["54061", "54003"], columns=f, dtype=float)
        tracts = pd.Index(["54061000100", "54061000200", "54061000300", "54003000100"])
        pop = pd.Series([100, 300, 0, 50], index=tracts)
        est = market.tract_estimates(zip_soi, w, county, tracts, pop)
        self.assertAlmostEqual(est.loc["54061000100", "n1"], 50.0)   # 25 of 100, scaled to the county's 200
        self.assertAlmostEqual(est.loc["54061000200", "n1"], 150.0)
        self.assertAlmostEqual(est.loc["54061000300", "n1"], 0.0)
        self.assertAlmostEqual(est.loc["54003000100", "prep"], 40.0)

    def test_overlay_weights_by_population(self):
        xw = pd.DataFrame({"zcta": ["11111", "11111", "22222"], "tract": ["t1", "t2", "t2"],
                           "share": [1.0, 0.5, 0.5], "km2": [1.0, 2.0, 2.0], "x": [0, 1, 1], "y": [0, 0, 0]})
        out = market.overlay_weights(xw, pd.Series({"t1": 100, "t2": 200}))
        self.assertEqual(list(out["pop"]), [100.0, 100.0, 100.0])
        self.assertEqual(list(out["w"]), [0.5, 0.5, 1.0])

    def test_shares_clip_switchers(self):
        soi = pd.DataFrame({k: [100.0] for k in market.SOI_FIELDS})
        soi[["elf", "cprep", "prep", "vita"]] = [[90.0, 5.0, 60.0, 5.0]]
        self.assertAlmostEqual(market.shares(soi)["switch_share"].iloc[0], 0.30)
        soi[["prep"]] = [[95.0]]
        self.assertEqual(market.shares(soi)["switch_share"].iloc[0], 0.0)

    def test_ring_counts(self):
        # Points 0, 5, 20 km east of the origin; ring of 10 km around the origin and 20 km out.
        kx = 111.32
        qx = np.array([0.0, 5 / kx, 20 / kx]); qy = np.zeros(3)
        out = market.ring_counts(np.array([0.0, 20 / kx]), np.array([0.0, 0.0]), qx, qy, np.array([1.0, 2.0, 4.0]), 10.0)
        self.assertEqual(list(out), [3.0, 4.0])

    def test_active_flags(self):
        df = pd.DataFrame({"is_ero": [True, True, True, False], "is_transmitter": [True, False, False, False],
                           "is_software_developer": [False, True, False, False], "is_online_filer": [False, False, False, False],
                           "prv2_act_ret": [5, 5, 0, 5], "prv1_act_ret": [5, 5, 5, 5], "ytd_act_ret": [0, 0, 0, 0]})
        a = market.active_flags(df)
        self.assertEqual(list(a["act1"]), [True, False, True, False])   # transmitters count; software developers do not
        self.assertEqual(list(a["act0"]), [True, False, False, False])


class Trends(unittest.TestCase):
    def test_popest_states_counties_us(self):
        rows = [
            "SUMLEV,REGION,DIVISION,STATE,COUNTY,STNAME,CTYNAME,ESTIMATESBASE2020,POPESTIMATE2020,POPESTIMATE2021,POPESTIMATE2025",
            "040,3,5,54,000,West Virginia,West Virginia,1793755,1791420,1785526,1766107",
            "050,3,5,54,061,West Virginia,Monongalia County,105822,105612,106412,108000",
            "040,3,5,11,000,District of Columbia,District of Columbia,689545,670868,668791,702250",
            "050,3,5,11,001,District of Columbia,District of Columbia,689545,670868,668791,702250",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            old = config.EXTERNAL_DIR
            try:
                config.EXTERNAL_DIR = Path(tmp)
                (Path(tmp) / "popest").mkdir()
                census.popest_path().write_text("\n".join(rows), encoding="latin-1")
                self.assertTrue(census.have_popest())
                pop = census.popest()
            finally:
                config.EXTERNAL_DIR = old
        self.assertEqual(list(pop.columns), [2020, 2021, 2025])          # ESTIMATESBASE is not a year column
        self.assertEqual(pop.loc["US", 2025], 1766107 + 702250)         # US = sum of the states, not of counties
        self.assertEqual(pop.loc["54061", 2020], 105612)
        self.assertEqual(pop.loc["54", 2021], 1785526)

    def test_measures(self):
        ids = pd.Index(["54061", "54003"])
        pop = pd.DataFrame({2020: [100.0, 200.0], 2025: [110.0, np.nan]}, index=ids)
        acs = pd.DataFrame({"pop": [105.0, 190.0], "income": [50000.0, 60000.0]}, index=ids)
        f = trends.SOI_TREND
        y18 = pd.DataFrame([[100, 40, 10, 5000, 10, 1], [0, 0, 0, 0, 0, 0]], index=ids, columns=f, dtype=float)
        y23 = pd.DataFrame([[120, 60, 9, 7200, 12, 2], [50, 20, 5, 3000, 5, 1]], index=ids, columns=f, dtype=float)
        prov = pd.DataFrame({k: [0, 0] for k in trends.P_FIELDS}, index=ids)
        prov.loc["54061", ["act1", "acc0", "acc1"]] = [2, 100, 150]
        m = trends.measures(pop, acs, {2018: y18, 2023: y23}, prov, ids)
        self.assertAlmostEqual(m.loc["54061", "popchg"], 0.10)
        self.assertEqual(m.loc["54003", "pop"], 190.0)                 # no estimate: ACS population
        self.assertTrue(np.isnan(m.loc["54003", "popchg"]))
        self.assertAlmostEqual(m.loc["54061", "prepchg"], 0.5)
        self.assertTrue(np.isnan(m.loc["54003", "n1chg"]))             # nothing to compare with in 2018
        self.assertAlmostEqual(m.loc["54061", "eitc_share"], 9 / 120)
        self.assertAlmostEqual(m.loc["54061", "agi_avg"], 60000.0)
        self.assertTrue(np.isnan(m.loc["54061", "per_active"]))        # fewer than 100 paid returns
        self.assertAlmostEqual(m.loc["54061", "accchg"], 0.5)


if __name__ == "__main__":
    unittest.main()
