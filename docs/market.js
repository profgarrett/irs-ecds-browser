/* Shared data and calculations: used by the right-panel builder on the map (builder.js)
   and by the report pages (analysis.js, market-report.js).
   Data: docs/data/market/ (pipeline/market.py) and the boundary files in docs/geo/<year>/.

   A selection is written in the page address:
     sel=county:54061            one or more counties
     sel=zcta:26501,26505        ZIP areas (ZCTAs)
     sel=tract:54061010100,...   census tracts
     sel=box:-80.02,39.59,-79.90,39.66   a drawn box (west, south, east, north)
     sel=firms:54061.2320729,... checked records (county GEOID . IRS customer id)
       res=county:54061 | res=zcta:26501,...   whose residents to count (default: the
                                               county of the first checked record)
     check=54061.2320729         the practice to highlight (one or more records)
     claim=1200                  (old links: the seller's claimed returns; no longer shown)
     v=<build id>                the data build the link was made with              */
(function () {
  "use strict";
  const BASE = "data/market";
  const files = new Map();
  let benchP = null;
  const STALE = "The data was updated after this page loaded. Reload the page to see the latest data.";
  const RING_KM_PER_MILE = 1.609344;
  // Role bits (pipeline/market.py ROLE_COLS): ero 1, transmitter 2, software developer 4,
  // isp 8, reporting agent 16, online filer 32, large taxpayer 64.
  const NOT_LOCAL = 2 | 4 | 16 | 32;   // stricter rule of the local filing ratio
  const NOT_ACTIVE = 4 | 32;           // software developers and online filers are not competitors

  async function getJSON(url) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
    return res.json();
  }
  function cached(url, check) {
    if (!files.has(url)) {
      const p = (check ? bench().then(() => getJSON(url)) : getJSON(url)).then(async (d) => {
        if (check && d.v !== (await bench()).v) throw new Error(STALE);
        return d;
      });
      files.set(url, p);
      p.catch(() => files.delete(url));
    }
    return files.get(url);
  }
  function bench() {
    if (!benchP) {
      benchP = getJSON(`${BASE}/bench.json`);
      benchP.catch(() => { benchP = null; });
    }
    return benchP;
  }

  // ------------------------------------------------------------ records
  async function county(geoid) {
    const key = `county:${geoid}`;
    if (!files.has(key)) {
      const p = (async () => {
        const B = await bench();
        let d;
        try { d = await cached(`${BASE}/county/${geoid}.json`, true); }
        catch (err) { if (/\(404\)/.test(err.message)) return []; throw err; }
        const F = B.firm_fields, ix = Object.fromEntries(F.map((f, i) => [f, i]));
        return d.rows.map((r) => ({
          k: r[ix.k], id: r[ix.id], n: r[ix.n], l: r[ix.l], b: r[ix.b], c: r[ix.c], z: r[ix.z], t: r[ix.t],
          x: r[ix.x], y: r[ix.y], p: r[ix.p], s: r[ix.s], r: r[ix.r], co: geoid,
          a: [r[ix.a0], r[ix.a1], r[ix.a2]], tr: [r[ix.t0], r[ix.t1], r[ix.t2]],
          j: [r[ix.j0], r[ix.j1], r[ix.j2]],
          cr: r[ix.cr], f94: r[ix.f94], ay: r[ix.ay],
          ad: ix.ad != null ? r[ix.ad] || "" : "", ap: ix.ap != null ? r[ix.ap] || "" : "",
        }));
      })();
      files.set(key, p);
      p.catch(() => files.delete(key));
    }
    return files.get(key);
  }
  // Local ERO (for "local providers could have filed at most X%"), and active competitor:
  // an ERO record with accepted returns in the season that is not an online or software provider.
  const isLocal = (f) => (f.r & 1) === 1 && (f.r & NOT_LOCAL) === 0;
  const isCompetitor = (f) => (f.r & 1) === 1 && (f.r & NOT_ACTIVE) === 0;
  const isActive = (f, s = 1) => isCompetitor(f) && f.a[s] > 0;

  // ------------------------------------------------------------ areas
  const countyAreas = () => cached(`${BASE}/areas/county.json`, true).then((d) => d.rows);
  const zctaRows = (zz) => cached(`${BASE}/areas/zcta/${zz}.json`, true).then((d) => d.rows).catch((e) => { if (/\(404\)/.test(e.message)) return {}; throw e; });
  const tractRows = (st) => cached(`${BASE}/areas/tract/${st}.json`, true).then((d) => d.rows).catch((e) => { if (/\(404\)/.test(e.message)) return {}; throw e; });
  async function zcta(z) { return (await zctaRows(z.slice(0, 2)))[z] || null; }
  async function tract(t) { return (await tractRows(t.slice(0, 2)))[t] || null; }

  let indexP = null;
  function geoIndex() {
    if (!indexP) {
      indexP = bench().then((B) => getJSON(`${B.geo}/index.json`)).then((ix) => ({
        states: new Map(ix.states.map((s) => [s[0], { id: s[0], abbr: s[1], name: s[2], bbox: s[3], pt: s[4] }])),
        counties: new Map(ix.counties.map((c) => [c[0], { id: c[0], name: c[1], bbox: c[2], pt: c[3] }])),
        zctas: new Map(ix.zctas.map((z) => [z[0], { id: z[0], bbox: z[1], home: z[2] }])),
      }));
      indexP.catch(() => { indexP = null; });
    }
    return indexP;
  }
  // Boundaries: integer coordinates (1/scale degrees); each ring starts absolute, then differences.
  function decodeLayer(L) {
    const s = L.scale, feats = new Map();
    L.ids.forEach((id, i) => {
      let w = 180, so = 90, e = -180, n = -90;
      const polys = L.g[i].map((poly) => poly.map((ring) => {
        const out = new Array(ring.length / 2);
        let x = 0, y = 0;
        for (let j = 0; j < ring.length; j += 2) {
          x += ring[j]; y += ring[j + 1];
          const X = x / s, Y = y / s;
          out[j / 2] = [X, Y];
          if (X < w) w = X; if (X > e) e = X; if (Y < so) so = Y; if (Y > n) n = Y;
        }
        return out;
      }));
      feats.set(id, { id, polys, bbox: [w, so, e, n] });
    });
    return feats;
  }
  const layers = new Map();
  function geoLayer(rel) {
    if (!layers.has(rel)) {
      const p = bench().then((B) => getJSON(`${B.geo}/${rel}`)).then(decodeLayer);
      layers.set(rel, p);
      p.catch(() => layers.delete(rel));
    }
    return layers.get(rel);
  }
  async function shapes(kind, ids) {
    const out = [];
    if (kind === "county") {
      const L = await geoLayer("counties.json");
      for (const id of ids) if (L.get(id)) out.push(L.get(id));
    } else if (kind === "tract") {
      for (const st of [...new Set(ids.map((t) => t.slice(0, 2)))]) {
        const L = await geoLayer(`tract/${st}.json`).catch(() => new Map());
        for (const id of ids) if (id.startsWith(st) && L.get(id)) out.push(L.get(id));
      }
    } else if (kind === "zcta") {
      const ix = await geoIndex();
      const want = new Set(ids), done = new Set();
      for (const st of [...new Set(ids.map((z) => ix.zctas.get(z)?.home).filter(Boolean))]) {
        const L = await geoLayer(`zcta/${st}.json`).catch(() => new Map());
        for (const id of want) if (!done.has(id) && L.get(id)) { out.push(L.get(id)); done.add(id); }
      }
    }
    return out;
  }

  // ------------------------------------------------------------ geometry helpers
  const bboxHit = (a, b) => !(a[2] < b[0] || a[0] > b[2] || a[3] < b[1] || a[1] > b[3]);
  const inBox = (x, y, b) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];
  function unionBbox(list) {
    let w = 180, s = 90, e = -180, n = -90;
    for (const b of list) { w = Math.min(w, b[0]); s = Math.min(s, b[1]); e = Math.max(e, b[2]); n = Math.max(n, b[3]); }
    return [w, s, e, n];
  }
  function expand(b, km) {
    const lat = (b[1] + b[3]) / 2, dy = km / 110.57, dx = km / (111.32 * Math.max(Math.cos(lat * Math.PI / 180), 0.2));
    return [b[0] - dx, b[1] - dy, b[2] + dx, b[3] + dy];
  }
  function inRing(x, y, r) {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  const inPolys = (x, y, polys) => polys.some((p) => p.reduce((c, r) => (inRing(x, y, r) ? !c : c), false));
  // Distance in km from (x, y) to a set of polygons (0 inside), in a local flat projection.
  function distanceKm(x, y, feats) {
    let best = Infinity;
    const kx = 111.32 * Math.cos(y * Math.PI / 180), ky = 110.57;
    for (const f of feats) {
      if (inBox(x, y, f.bbox) && inPolys(x, y, f.polys)) return 0;
      for (const poly of f.polys) for (const r of poly) {
        for (let i = 1; i < r.length; i++) {
          const ax = (r[i - 1][0] - x) * kx, ay = (r[i - 1][1] - y) * ky, bx = (r[i][0] - x) * kx, by = (r[i][1] - y) * ky;
          const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
          let t = L > 0 ? -(ax * dx + ay * dy) / L : 0;
          t = Math.max(0, Math.min(1, t));
          const px = ax + t * dx, py = ay + t * dy, d = px * px + py * py;
          if (d < best) best = d;
        }
      }
    }
    return Math.sqrt(best);
  }
  const boxFeature = (b) => ({ id: "box", bbox: b, polys: [[[[b[0], b[1]], [b[2], b[1]], [b[2], b[3]], [b[0], b[3]], [b[0], b[1]]]]] });

  // ------------------------------------------------------------ selection <-> address
  function parse(hash) {
    const h = new URLSearchParams(String(hash || "").replace(/^#/, ""));
    const s = h.get("sel");
    if (!s) return null;
    const i = s.indexOf(":");
    const kind = s.slice(0, i), list = s.slice(i + 1).split(",").filter(Boolean);
    const sel = { kind };
    if (kind === "box") sel.box = list.map(Number);
    else if (kind === "firms") sel.firms = list.map((x) => { const [co, id] = x.split("."); return { co, id: +id }; });
    else sel.ids = list;
    const res = h.get("res");
    if (res) { const j = res.indexOf(":"); sel.res = { kind: res.slice(0, j), ids: res.slice(j + 1).split(",").filter(Boolean) }; }
    const ck = h.get("check");
    if (ck) sel.check = ck.split(",").filter(Boolean).map((x) => { const [co, id] = x.split("."); return { co, id: +id }; });
    if (h.get("claim")) sel.claim = +h.get("claim");
    if (h.get("v")) sel.v = h.get("v");
    if (!["county", "zcta", "tract", "box", "firms"].includes(kind)) return null;
    if (kind === "box" && (sel.box.length !== 4 || sel.box.some((v) => !isFinite(v)))) return null;
    return sel;
  }
  function encode(sel, extra = true) {
    const p = [];
    const pair = (f) => `${f.co}.${f.id}`;
    if (sel.kind === "box") p.push("sel=box:" + sel.box.map((v) => (+v).toFixed(4)).join(","));
    else if (sel.kind === "firms") p.push("sel=firms:" + sel.firms.map(pair).join(","));
    else p.push(`sel=${sel.kind}:` + sel.ids.join(","));
    if (sel.kind === "firms" && sel.res) p.push(`res=${sel.res.kind}:${sel.res.ids.join(",")}`);
    if (extra && sel.check && sel.check.length) p.push("check=" + sel.check.map(pair).join(","));
    if (extra && sel.claim) p.push("claim=" + Math.round(sel.claim));
    if (sel.v) p.push("v=" + sel.v);
    return p.join("&");
  }

  // ------------------------------------------------------------ sums and measures
  function addSoi(acc, s) {
    if (!s) return acc;
    for (let i = 0; i < s.length; i++) acc[i] = (acc[i] || 0) + (s[i] || 0);
    return acc;
  }
  function soiObj(B, arr) {
    const o = {};
    B.soi_fields.forEach((f, i) => { o[f] = arr && arr[i] != null ? arr[i] : null; });
    return o;
  }
  // Shares of residents' returns (IRS SOI); switchers = self-prepared with software (estimate).
  function measures(S) {
    if (!S || !S.n1) return null;
    const n = S.n1;
    return {
      n1: n, prep: S.prep,
      prep_share: S.prep / n, schc_share: S.schc / n, farm_share: S.farm / n, se_share: S.se / n,
      pship_share: S.pship / n, vita_share: S.vita / n, eitc_share: S.eitc / n, itemized_share: S.itemized / n,
      elderly_share: S.elderly / n, rac_share: S.rac / n,
      switch_n: Math.max(0, S.elf + S.cprep - S.prep - S.vita),
      switch_share: Math.max(0, S.elf + S.cprep - S.prep - S.vita) / n,
      switch_neg: S.elf + S.cprep - S.prep - S.vita < 0,
      hand_share: Math.max(0, 1 - (S.elf + S.cprep) / n),
      schc_avg: S.schc > 0 ? (S.schc_amt * 1000) / S.schc : null,
      agi_avg: (S.agi * 1000) / n,
    };
  }
  function providerTotals(rows) {
    const t = { rec: rows.length, act: [0, 0, 0], acc: [0, 0, 0], all: [0, 0, 0] };
    for (const f of rows) for (let s = 0; s < 3; s++) {
      t.all[s] += f.a[s];
      if (isActive(f, s)) { t.act[s]++; t.acc[s] += f.a[s]; }
    }
    // "Local providers filed at most X%" counts local ERO records' accepted returns in the
    // season of the SOI year (2024 = tax year 2023), as on the area profiles.
    t.local0 = rows.reduce((a, f) => a + (isLocal(f) ? f.a[0] : 0), 0);
    return t;
  }
  // Percentile of v in a table of values at 0, 5, ..., 100 percent.
  function percentile(v, table) {
    if (v == null || !isFinite(v) || !table) return null;
    if (v <= table[0]) return 0;
    if (v >= table[table.length - 1]) return 100;
    for (let i = 1; i < table.length; i++) {
      if (v <= table[i]) {
        const lo = table[i - 1], hi = table[i], step = 100 / (table.length - 1);
        return Math.round((i - 1) * step + (hi > lo ? ((v - lo) / (hi - lo)) * step : 0));
      }
    }
    return 100;
  }

  // ------------------------------------------------------------ resolve a selection
  // Returns what the builder and the report need: the records in the selection, the
  // residents counted, the sub-areas, the geometry, and a name.
  async function resolve(sel, opts = {}) {
    const B = await bench();
    const ix = await geoIndex();
    const cAreas = await countyAreas();
    const R = { sel, kind: sel.kind, notes: [], B };
    const loadCounties = async (ids) => (await Promise.all([...new Set(ids)].map(county))).flat();
    const zctaRec = async (ids) => Object.fromEntries(await Promise.all(ids.map(async (z) => [z, await zcta(z)])));
    const tractRec = async (ids) => Object.fromEntries(await Promise.all(ids.map(async (t) => [t, await tract(t)])));
    let firmCounties = [];

    // Residents: which areas, and their SOI counts.
    let res = null;     // {kind, ids}
    if (sel.kind === "county" || sel.kind === "zcta" || sel.kind === "tract") res = { kind: sel.kind, ids: sel.ids.slice() };
    else if (sel.kind === "firms") res = sel.res && sel.res.ids.length ? { kind: sel.res.kind, ids: sel.res.ids.slice() }
      : { kind: "county", ids: [sel.firms[0]?.co].filter(Boolean) };
    R.res = res;

    if (sel.kind === "box") {
      const b = sel.box;
      firmCounties = [...ix.counties.values()].filter((c) => bboxHit(c.bbox, b)).map((c) => c.id);
      const states = [...new Set(firmCounties.map((c) => c.slice(0, 2)))];
      const tr = {};
      for (const st of states) {
        const rows = await tractRows(st);
        for (const [id, t] of Object.entries(rows)) if (t.pt && inBox(t.pt[0], t.pt[1], b)) tr[id] = t;
      }
      R.res = res = { kind: "tract", ids: Object.keys(tr) };
      R.tracts = tr;
    }

    const unitsSoi = {};   // id -> soi array
    let soi = [];
    let pop = 0;
    if (res.kind === "county") {
      for (const id of res.ids) { const a = cAreas[id]; if (a) { addSoi(soi, a.s); unitsSoi[id] = a.s; pop += a.pop ? a.pop[0] : 0; } }
    } else if (res.kind === "zcta") {
      const zr = await zctaRec(res.ids);
      for (const id of res.ids) {
        const z = zr[id];
        if (z && z.s) { addSoi(soi, z.s); unitsSoi[id] = z.s; } else R.notes.push(`ZIP area ${id} has no IRS ZIP-code figures (under 100 returns or a non-residential ZIP).`);
        if (z) pop += z.pop || 0;
      }
      R.zctas = zr;
    } else if (res.kind === "tract") {
      const tr = R.tracts || await tractRec(res.ids);
      for (const id of res.ids) { const t = tr[id]; if (t) { addSoi(soi, t.s); unitsSoi[id] = t.s; pop += t.pop || 0; } }
      R.tracts = tr;
    }
    R.soiArr = soi.length ? soi : null;
    R.soi = soiObj(B, R.soiArr);
    R.pop = pop;
    R.estimated = res.kind === "tract";

    // Records in the selection.
    if (sel.kind === "county") firmCounties = sel.ids;
    if (sel.kind === "tract") firmCounties = [...new Set(sel.ids.map((t) => t.slice(0, 5)))];
    if (sel.kind === "zcta") firmCounties = [...ix.counties.values()].filter((c) => sel.ids.some((z) => ix.zctas.get(z) && bboxHit(c.bbox, ix.zctas.get(z).bbox))).map((c) => c.id);
    if (sel.kind === "firms") {
      firmCounties = sel.firms.map((f) => f.co);
      if (res.kind === "county") firmCounties = firmCounties.concat(res.ids);
      if (res.kind === "zcta") firmCounties = firmCounties.concat([...ix.counties.values()].filter((c) => res.ids.some((z) => ix.zctas.get(z) && bboxHit(c.bbox, ix.zctas.get(z).bbox))).map((c) => c.id));
    }
    const pool = await loadCounties(firmCounties);
    const inRes = (f) => res.kind === "county" ? res.ids.includes(f.co) : res.kind === "zcta" ? res.ids.includes(f.z) : res.ids.includes(f.t);
    let firms;
    if (sel.kind === "county") firms = pool.filter((f) => sel.ids.includes(f.co));
    else if (sel.kind === "zcta") firms = pool.filter((f) => sel.ids.includes(f.z));
    else if (sel.kind === "tract") firms = pool.filter((f) => sel.ids.includes(f.t));
    else if (sel.kind === "box") firms = pool.filter((f) => inBox(f.x, f.y, sel.box));
    else {
      const want = new Set(sel.firms.map((f) => f.id));
      firms = pool.filter((f) => want.has(f.id));
    }
    // De-duplicate (a county can be listed twice).
    const seen = new Set();
    R.firms = firms.filter((f) => (seen.has(f.k) ? false : seen.add(f.k)));
    const seen2 = new Set();
    R.areaFirms = sel.kind === "firms" ? pool.filter((f) => inRes(f) && (seen2.has(f.k) ? false : seen2.add(f.k))) : R.firms;
    R.pool = pool;
    if (sel.kind === "tract") {
      const nt = pool.filter((f) => sel.ids.some((t) => t.slice(0, 5) === f.co) && f.p === 1).length;
      if (nt) R.notes.push(`${nt} record${nt === 1 ? "" : "s"} placed at a ZIP-code center in ${nt === 1 ? "this county is" : "these counties are"} not in any tract and left out.`);
    }

    // Name.
    const stName = (st) => ix.states.get(st)?.abbr || st;
    const cName = (c) => ix.counties.get(c)?.name || c;
    const cityOf = (z) => {
      const cnt = new Map();
      for (const f of pool) if (f.z === z && f.c) cnt.set(f.c, (cnt.get(f.c) || 0) + 1);
      return [...cnt].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
    };
    R.zipLabel = (z) => { const c = cityOf(z); return c ? `${z} (${c})` : z; };
    const list = (a) => (a.length <= 2 ? a.join(" and ") : `${a.slice(0, -1).join(", ")} and ${a[a.length - 1]}`);
    if (sel.kind === "county") R.name = sel.ids.length === 1 ? cName(sel.ids[0]) : `${sel.ids.length} counties: ${list(sel.ids.map((c) => cName(c).replace(/, [A-Z]{2}$/, "")))}`;
    else if (sel.kind === "zcta") R.name = `${sel.ids.length === 1 ? "ZIP area" : "ZIP areas"} ${list(sel.ids.map(R.zipLabel))}`;
    else if (sel.kind === "tract") { const cos = [...new Set(sel.ids.map((t) => t.slice(0, 5)))]; R.name = `${sel.ids.length} census tract${sel.ids.length === 1 ? "" : "s"} in ${list(cos.map(cName))}`; }
    else if (sel.kind === "box") R.name = `Drawn area: ${R.firms.length} records, ${res.ids.length} census tracts`;
    else R.name = `${sel.firms.length} chosen record${sel.firms.length === 1 ? "" : "s"}; residents of ${res.kind === "county" ? list(res.ids.map(cName)) : "ZIP areas " + list(res.ids)}`;
    const states = [...new Set((sel.kind === "box" ? res.ids.map((t) => t.slice(0, 2)) : firmCounties.map((c) => c.slice(0, 2))).concat(res.kind === "county" ? res.ids.map((c) => c.slice(0, 2)) : []))];
    const stCount = new Map();
    for (const f of R.firms) stCount.set(f.co.slice(0, 2), (stCount.get(f.co.slice(0, 2)) || 0) + 1);
    R.state = [...stCount].sort((a, b) => b[1] - a[1])[0]?.[0] || states[0] || null;
    R.stateName = R.state ? ix.states.get(R.state)?.name : null;
    R.stateAbbr = R.state ? stName(R.state) : null;
    R.counties = [...new Set(firmCounties)];
    R.index = ix;
    if (opts.light) return R;

    // Geometry of the resident area (outline, distances).
    R.geom = sel.kind === "box" ? [boxFeature(sel.box)] : await shapes(res.kind, res.ids);
    R.bbox = sel.kind === "box" ? sel.box : R.geom.length ? unionBbox(R.geom.map((f) => f.bbox))
      : unionBbox(R.firms.map((f) => [f.x, f.y, f.x, f.y]));
    return R;
  }

  // Sub-areas for the opportunity table: ZIP areas (or tracts) inside the selection.
  async function subareas(R) {
    const ix = R.index;
    let kind = "zcta", ids = [];
    if (R.res.kind === "county") {
      const cA = await countyAreas();
      ids = R.res.ids.flatMap((c) => (cA[c] && cA[c].z) || []);
    } else if (R.res.kind === "zcta") ids = R.res.ids.slice();
    else if (R.sel.kind === "box") {
      const cand = [...ix.zctas.values()].filter((z) => bboxHit(z.bbox, R.sel.box)).map((z) => z.id);
      const zr = Object.fromEntries(await Promise.all(cand.map(async (z) => [z, await zcta(z)])));
      ids = cand.filter((z) => zr[z] && zr[z].pt && inBox(zr[z].pt[0], zr[z].pt[1], R.sel.box));
      if (ids.length < 2) { kind = "tract"; ids = R.res.ids.slice(); }
    } else { kind = "tract"; ids = R.res.ids.slice(); }
    // Records in each sub-area: from the selection's counties plus their neighbours.
    const pool = await ringPool(R);
    const units = [];
    for (const id of ids) {
      const a = kind === "zcta" ? await zcta(id) : await tract(id);
      if (!a) continue;
      const rows = pool.filter((f) => (kind === "zcta" ? f.z === id : f.t === id));
      const S = soiObj(R.B, a.s);
      units.push({ kind, id, name: kind === "zcta" ? R.zipLabel(id) : `Tract ${id.slice(5, 9)}.${id.slice(9)}`, pt: a.pt,
                   pop: a.pop, soi: S, rec: rows.length, act: rows.filter((f) => isActive(f)).length,
                   acc: rows.reduce((s, f) => s + (isActive(f) ? f.a[1] : 0), 0) });
    }
    for (const u of units) u.ratio = u.act > 0 && u.soi.prep ? u.soi.prep / u.act : null;
    return { kind, units };
  }

  // Records in counties within the ring distance of the selection.
  async function ringPool(R) {
    if (R._pool2) return R._pool2;
    const miles = R.B.ring_miles || 10;
    const big = expand(R.bbox, miles * RING_KM_PER_MILE);
    const ids = [...R.index.counties.values()].filter((c) => bboxHit(c.bbox, big)).map((c) => c.id);
    const rows = (await Promise.all(ids.map(county))).flat();
    const seen = new Set();
    R._pool2 = rows.filter((f) => (seen.has(f.k) ? false : seen.add(f.k)));
    return R._pool2;
  }
  // 10-mile ring: residents of ZIP areas whose center is within 10 miles of the selection,
  // and active records within 10 miles (inside the selection counts as distance 0).
  async function ring(R) {
    const miles = R.B.ring_miles || 10, km = miles * RING_KM_PER_MILE;
    const big = expand(R.bbox, km);
    const pool = await ringPool(R);
    const geom = R.geom.length ? R.geom : [boxFeature(R.bbox)];
    let act = 0, acc = 0, rec = 0;
    const dist = new Map();
    for (const f of pool) {
      if (!inBox(f.x, f.y, big)) continue;
      const d = distanceKm(f.x, f.y, geom);
      if (d <= km) { rec++; if (isActive(f)) { act++; acc += f.a[1]; } dist.set(f.k, d); }
    }
    const cand = [...R.index.zctas.values()].filter((z) => bboxHit(z.bbox, big)).map((z) => z.id);
    let soi = [];
    const zips = [];
    for (const z of cand) {
      const a = await zcta(z);
      if (!a || !a.pt || !a.s) continue;
      if (!inBox(a.pt[0], a.pt[1], big)) continue;
      if (distanceKm(a.pt[0], a.pt[1], geom) <= km) { addSoi(soi, a.s); zips.push(z); }
    }
    const S = soiObj(R.B, soi.length ? soi : null);
    return { miles, rec, act, acc, soi: S, zips, ratio: act > 0 && S.prep ? S.prep / act : null, dist };
  }

  window.Market = {
    STALE, bench, county, countyAreas, zcta, tract, geoIndex, geoLayer, shapes, parse, encode, resolve,
    subareas, ring, ringPool, measures, providerTotals, percentile, isLocal, isCompetitor, isActive, soiObj, addSoi,
    inBox, bboxHit, unionBbox, distanceKm,
  };
})();
