/* Tax Practice Research — map of IRS e-file providers; static site, data built by
   pipeline/build_site.py and pipeline/market.py.

   Three views, chosen with the toggle at the top of the panel or by clicking the map:
     nation  state borders and one bubble per state (abbreviation and number of firms)
     state   county borders and one bubble per county of the chosen state
     county  every firm in the chosen county
   The left panel is about the area: the level toggle, a short summary of the area drawn by
   summary.js (window.ECDSSummary) and a link to the market analysis (market.html). The right
   panel is about the firms: search, the largest firms, filters (all drawn here) and the
   competitive-analysis builder (builder.js, through the hooks below). Counts and the list
   follow the search box, the filters and a ZIP / tract / box selection in the builder. */
(function () {
  "use strict";

  const BASEMAP = "https://tiles.openfreemap.org/styles/positron";
  const FALLBACK_STYLE = {
    version: 8, sources: {},
    layers: [{ id: "bg", type: "background", paint: { "background-color": "#e9edf0" } }],
  };
  const SIZE_LABELS = { tiny: "Tiny <100", small: "Small 100+", medium: "Medium 1k+", large: "Large 10k+" };
  const css = getComputedStyle(document.documentElement);
  const SIZE_COLORS = ["tiny", "small", "medium", "large"].map((s) => css.getPropertyValue("--size-" + s).trim());
  const LEVELS = ["nation", "state", "county"];
  const HINT = {
    nation: "Click a state to see its counties.",
    state: "Click a county to see its firms.",
    county: "Click a firm for details, or another county to move there.",
  };
  const LIST_SIZE = 100;         // firms listed in the right panel
  const CLUSTER_ABOVE = 60000;   // a county is never clustered; a very broad search may be
  const US_BOUNDS = [[-124.8, 24.4], [-66.9, 49.4]];   // lower 48

  const $ = (id) => document.getElementById(id);
  const fmt = new Intl.NumberFormat("en-US");
  const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const pct = (v) => (v == null ? "–" : (v * 100).toFixed(1) + "%");
  const num = (v) => (v == null ? "–" : fmt.format(v));
  const phone = (p) => (p && p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : p || "");
  const pad5 = (n) => String(n).padStart(5, "0");
  const EMPTY = { type: "FeatureCollection", features: [] };
  const narrow = () => window.matchMedia("(max-width: 640px)").matches;

  let D = null;            // points.json, decoded (see loadData)
  let names = null;        // names.json: n, sc, c, r — loaded after the map is drawn
  let namesReady = null;
  let searchText = null;
  let mapReady = false, dataReady = false;
  const detailCache = new Map();

  // Current view, and the last state / county chosen (the toggle can go back to them).
  const V = { level: "nation", state: null, county: null };
  const mem = { state: null, county: null };
  // Set by builder.js: map clicks, list checkboxes, navigation and the address.
  const hooks = { mapClick: null, suppress: null, listExtra: null, listClick: null, nav: null, hash: null };
  // Set by builder.js when "Compare firms in" selects ZIP areas, tracts or a box: the firm
  // count and list then show the firms in that selection ({ keys: Set of firm indexes,
  // label }); the map keeps showing the whole view.
  let scope = null;

  // ---------------------------------------------------------------- map
  const map = new maplibregl.Map({
    container: "map", style: BASEMAP, center: [-96, 38.5], zoom: 3.6, minZoom: 2, maxZoom: 17,
    attributionControl: { compact: true },
  });
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.GeolocateControl({ fitBoundsOptions: { maxZoom: 11 } }), "top-right");

  let styleFailed = false;
  map.on("error", (e) => {
    if (!mapReady && !styleFailed && e && e.error && /style|Failed to fetch|NetworkError/i.test(String(e.error.message))) {
      styleFailed = true;
      map.setStyle(FALLBACK_STYLE);
    }
  });
  map.on("load", onMapReady);
  map.on("style.load", () => { if (!mapReady) onMapReady(); });

  function onMapReady() {
    if (mapReady) return;
    mapReady = true;
    const hasGlyphs = !!map.getStyle().glyphs;
    for (const id of ["area-mask", "area-sel", "borders"]) map.addSource(id, { type: "geojson", data: EMPTY });
    map.addSource("firms", { type: "geojson", data: EMPTY, cluster: false, clusterRadius: 48, clusterMaxZoom: 11 });
    map.addLayer({ id: "area-mask", type: "fill", source: "area-mask", paint: { "fill-color": "#16212b", "fill-opacity": 0.14 } });
    map.addLayer({ id: "borders", type: "line", source: "borders",
      paint: { "line-color": "#5f6f7e", "line-opacity": 0.75, "line-width": 0.9 } });
    map.addLayer({ id: "area-sel-casing", type: "line", source: "area-sel", paint: { "line-color": "#ffffff", "line-width": 4.5, "line-opacity": 0.9 } });
    map.addLayer({ id: "area-sel-line", type: "line", source: "area-sel", paint: { "line-color": "#1f5f8b", "line-width": 2.2 } });
    map.addLayer({
      id: "clusters", type: "circle", source: "firms", filter: ["has", "point_count"],
      paint: {
        "circle-color": ["step", ["get", "point_count"], "#5b8fb9", 100, "#2f6f9f", 1000, "#1f4e79", 10000, "#14324f"],
        "circle-radius": ["step", ["get", "point_count"], 13, 100, 17, 1000, 22, 10000, 28],
        "circle-opacity": 0.85, "circle-stroke-width": 2, "circle-stroke-color": "rgba(255,255,255,.85)",
      },
    });
    if (hasGlyphs) {
      map.addLayer({
        id: "cluster-count", type: "symbol", source: "firms", filter: ["has", "point_count"],
        layout: { "text-field": ["get", "point_count_abbreviated"], "text-size": 12, "text-font": ["Noto Sans Bold"] },
        paint: { "text-color": "#fff" },
      });
    }
    map.addLayer({
      id: "points", type: "circle", source: "firms", filter: ["!", ["has", "point_count"]],
      paint: {
        "circle-radius": ["interpolate", ["linear"], ["zoom"], 5, ["+", 3, ["get", "z"]], 14, ["+", 6, ["*", 2, ["get", "z"]]]],
        "circle-color": ["case", ["==", ["get", "f"], 1], ["match", ["get", "z"], 0, SIZE_COLORS[0], 1, SIZE_COLORS[1], 2, SIZE_COLORS[2], SIZE_COLORS[3]], "#ffffff"],
        "circle-stroke-color": ["match", ["get", "z"], 0, SIZE_COLORS[0], 1, SIZE_COLORS[1], 2, SIZE_COLORS[2], SIZE_COLORS[3]],
        "circle-stroke-width": ["case", ["==", ["get", "f"], 1], 1, 2],
        "circle-opacity": ["case", ["==", ["get", "p"], 1], 0.55, 0.95],
        "circle-stroke-opacity": ["case", ["==", ["get", "p"], 1], 0.6, 1],
      },
    });

    map.on("click", "clusters", async (e) => {
      if (hooks.suppress && hooks.suppress()) return;
      const f = e.features[0];
      const src = map.getSource("firms");
      const zoom = await src.getClusterExpansionZoom(f.properties.cluster_id);
      if (zoom > 11 || map.getZoom() >= 11) {
        const leaves = await src.getClusterLeaves(f.properties.cluster_id, 200, 0);
        showList(f.geometry.coordinates, leaves.map((l) => l.properties.i));
      } else {
        map.easeTo({ center: f.geometry.coordinates, zoom });
      }
    });
    map.on("click", "points", (e) => {
      if (hooks.suppress && hooks.suppress()) return;
      const feats = e.features;
      if (feats.length > 1) showList(e.lngLat, feats.map((f) => f.properties.i));
      else showFirm(feats[0].geometry.coordinates, feats[0].properties.i, "map_dot");
    });
    for (const l of ["clusters", "points"]) {
      map.on("mouseenter", l, () => (map.getCanvas().style.cursor = "pointer"));
      map.on("mouseleave", l, () => (map.getCanvas().style.cursor = ""));
    }
    map.on("mousedown", () => { popupAtDown = !!(popup && popup.isOpen()); });
    map.on("touchstart", () => { popupAtDown = !!(popup && popup.isOpen()); });
    map.on("click", onMapClick);
    if (dataReady) start();
  }

  // ---------------------------------------------------------------- data
  // "no-cache" makes the browser check with the server (a quick 304 when unchanged),
  // so a cached file from an older build is never mixed with newer ones.
  async function getJSON(url) {
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) throw new Error(`Could not load ${url} (${res.status})`);
    return res.json();
  }
  const STALE = "The map data was updated after this page loaded. Reload the page to see the latest data.";

  async function loadData() {
    const P = await getJSON("data/points.json");
    const N = P.lat.length;
    // Firms are in map order and each coordinate is stored as the change from the previous firm.
    const x = new Float64Array(N), y = new Float64Array(N);
    const z = new Uint8Array(N), f = new Uint8Array(N), p = new Uint8Array(N);
    let lon = 0, lat = 0;
    for (let k = 0; k < N; k++) {
      lon += P.lon[k]; lat += P.lat[k];
      x[k] = lon / P.scale; y[k] = lat / P.scale;
      const a = P.a[k];   // bits 0-1 size, bit 2 filer, bit 3 approximate (ZIP-center) location
      z[k] = a & 3; f[k] = (a >> 2) & 1; p[k] = (a >> 3) & 1;
    }
    D = { v: P.v, release: P.release, states: P.states, sizes: P.sizes, rowsPerShard: P.rows_per_shard,
          N, x, y, z, f, p, s: Int16Array.from(P.s),
          stateFips: P.state_fips || [], stateNames: P.state_names || P.states,
          statePt: statePoints(P.state_pt || [], P.states.length, x, y, P.s) };
    D.stateIdx = new Map(D.stateFips.map((fp, i) => [fp, i]));
    $("release").textContent = `ECDS FOIA extract of ${D.release} · ${fmt.format(D.N)} firms mapped`;
    buildSizeChips();
    namesReady = getJSON("data/names.json").then((n) => {
      if (n.v !== D.v) throw new Error(STALE);
      return (names = n);
    });
    namesReady.catch((err) => { $("search").placeholder = "Search unavailable: " + err.message; });
    dataReady = true;
    $("loading").hidden = true;
    if (mapReady) start();
  }

  // Bubble position per state: from the build (inside the state's outline), else the
  // median location of the state's firms.
  function statePoints(pts, n, x, y, s) {
    const out = pts.slice(0, n);
    const missing = [];
    for (let i = 0; i < n; i++) if (!out[i]) missing.push(i);
    if (!missing.length) return out;
    const xs = Array.from({ length: n }, () => []), ys = Array.from({ length: n }, () => []);
    for (let k = 0; k < x.length; k++) if (s[k] >= 0 && !out[s[k]]) { xs[s[k]].push(x[k]); ys[s[k]].push(y[k]); }
    const med = (a) => { a.sort((p, q) => p - q); return a[a.length >> 1]; };
    for (const i of missing) if (xs[i].length) out[i] = [med(xs[i]), med(ys[i])];
    return out;
  }

  // Area data (pipeline/area_stats.py, pipeline/areas.py): loaded the first time a state is opened.
  const A = { files: new Map(), geo: new Map(), available: null };
  function fetchJSON(url, build) {
    if (!A.files.has(url)) {
      const p = getJSON(url).then((d) => {
        if (build && d.v !== D.v) throw new Error(STALE);
        return d;
      });
      A.files.set(url, p);
      p.catch(() => A.files.delete(url));
    }
    return A.files.get(url);
  }
  let areasReady = null;
  function loadAreas() {
    if (!areasReady) {
      areasReady = (async () => {
        const meta = await fetchJSON("data/areas/state.json", true);
        const [ctx, index] = await Promise.all([fetchJSON(`${meta.context}/state.json`), fetchJSON(`${meta.geo}/index.json`)]);
        Object.assign(A, { meta, ctxMeta: ctx, index });
        A.stateById = new Map(index.states.map((s) => [s[0], { id: s[0], abbr: s[1], name: s[2], bbox: s[3], pt: s[4] }]));
        A.countyById = new Map(index.counties.map((c) => [c[0], { id: c[0], name: c[1], bbox: c[2], pt: c[3] }]));
        A.zctaById = new Map(index.zctas.map((zz) => [zz[0], { id: zz[0], bbox: zz[1], home: zz[2] }]));
        const f = await fetchJSON("data/areas/firms.json", true);
        A.county = unrle(f.county, D.N);
      })();
      areasReady.catch(() => { areasReady = null; });
    }
    return areasReady;
  }
  function unrle(arr, n) {
    const out = new Int32Array(n);
    let k = 0;
    for (let i = 0; i < arr.length; i += 2) { out.fill(arr[i], k, k + arr[i + 1]); k += arr[i + 1]; }
    return out;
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
  let geoDir = null;
  async function geoFile(rel) {
    if (!geoDir) {
      // The boundary folder is named in the area data; fall back to the default.
      try { geoDir = (await fetchJSON("data/areas/state.json", true)).geo; } catch (err) { geoDir = "geo/2024"; }
    }
    if (!A.geo.has(rel)) {
      const p = fetchJSON(`${geoDir}/${rel}`).then(decodeLayer);
      A.geo.set(rel, p);
      p.catch(() => A.geo.delete(rel));
    }
    return A.geo.get(rel);
  }
  function inRing(x, y, r) {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const xi = r[i][0], yi = r[i][1], xj = r[j][0], yj = r[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }
  function findIn(feats, x, y) {
    for (const f of feats.values()) {
      const b = f.bbox;
      if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) continue;
      if (f.polys.some((p) => p.reduce((c, r) => (inRing(x, y, r) ? !c : c), false))) return f;
    }
    return null;
  }
  const toFeature = (f) => ({ type: "Feature", properties: { id: f.id }, geometry: { type: "MultiPolygon", coordinates: f.polys } });

  // ---------------------------------------------------------------- filters
  function buildSizeChips() {
    $("sizes").innerHTML = D.sizes.map((s, i) => `
      <label class="size-chip"><input type="checkbox" value="${i}" checked>
        <span class="dot" style="background:${SIZE_COLORS[i]}"></span>${esc(SIZE_LABELS[s] || s)}
      </label>`).join("");
  }

  function currentFilter() {
    const filer = document.querySelector('input[name="filer"]:checked').value;
    const sizes = new Set([...document.querySelectorAll("#sizes input:checked")].map((x) => +x.value));
    const approx = $("approx").checked;
    const q = $("search").value.trim().toLowerCase();
    return { filer, sizes, approx, q };
  }

  function matches(k, F) {
    if (F.filer !== "all" && D.f[k] !== +F.filer) return false;
    if (!F.sizes.has(D.z[k])) return false;
    if (!F.approx && D.p[k] === 1) return false;
    if (F.q) {
      if (!searchText) searchText = names.n.map((n, i) => [n, names.sc[i], names.c[i], names.l ? names.l[i] : ""].join(" | ").toLowerCase());
      if (!F.q.split(/\s+/).every((w) => searchText[k].includes(w))) return false;
    }
    return true;
  }

  // One line under "Filters" saying what the filters currently keep.
  function filterSummary(F) {
    const parts = [F.filer === "1" ? "filers this year" : F.filer === "0" ? "non-filers" : "all firms"];
    if (F.sizes.size < 4) parts.push(`${F.sizes.size} of 4 sizes`);
    if (!F.approx) parts.push("exact locations only");
    $("adv-note").textContent = parts.join(" · ");
  }

  // ---------------------------------------------------------------- drawing
  let waitingForNames = false;
  function apply() {
    if (!D || !mapReady) return;
    const F = currentFilter();
    filterSummary(F);
    if (F.q && !names) {
      $("count").textContent = "…";
      if (!waitingForNames) {
        waitingForNames = true;
        namesReady.then(() => { waitingForNames = false; apply(); }, () => {});
      }
      return;
    }
    const lvl = V.level;
    const byCounty = lvl !== "nation" && A.county;
    if (lvl !== "nation" && A.available && !A.county) return;   // still loading
    // Firms in the current state or county (without area data: the state by address).
    let inScope = null;
    if (lvl === "state") {
      const st = +V.state, si = D.stateIdx.get(V.state);
      inScope = byCounty ? (k) => A.county[k] >= 0 && Math.floor(A.county[k] / 1000) === st : (k) => D.s[k] === si;
    } else if (lvl === "county") {
      const co = +V.county;
      inScope = (k) => A.county[k] === co;
    }
    const showFirms = lvl === "county" || (lvl === "state" && !byCounty);
    const stateCounts = new Int32Array(D.states.length);
    const countyCounts = new Map();
    const feats = [];
    const top = [];   // the LIST_SIZE firms with the most returns, most first
    const addTop = (k) => {
      const r = names.r[k];
      if (top.length === LIST_SIZE && r <= names.r[top[LIST_SIZE - 1]]) return;
      let lo = 0, hi = top.length;
      while (lo < hi) { const mid = (lo + hi) >> 1; if (names.r[top[mid]] >= r) lo = mid + 1; else hi = mid; }
      top.splice(lo, 0, k);
      if (top.length > LIST_SIZE) top.pop();
    };
    let total = 0;
    for (let k = 0; k < D.N; k++) {
      const inView = (!inScope || inScope(k)) && !(lvl === "nation" && D.s[k] < 0);   // (abroad or not placed in a state)
      const inList = scope ? scope.keys.has(k) : inView;
      if (!inView && !inList) continue;
      if (!matches(k, F)) continue;
      if (inList) {
        total++;
        if (names) addTop(k);
      }
      if (!inView) continue;
      if (lvl === "nation") stateCounts[D.s[k]]++;
      else if (!showFirms) countyCounts.set(A.county[k], (countyCounts.get(A.county[k]) || 0) + 1);
      else feats.push({ type: "Feature", geometry: { type: "Point", coordinates: [D.x[k], D.y[k]] },
                        properties: { i: k, z: D.z[k], f: D.f[k], p: D.p[k] } });
    }
    if (lvl === "nation") {
      drawBubbles([...stateCounts].map((n, i) => ({
        key: "s" + i, n, pt: D.statePt[i], abbr: D.states[i], name: D.stateNames[i] || D.states[i],
        go: () => D.stateFips[i] && goState(D.stateFips[i]),
      })), "state");
    } else if (!showFirms) {
      drawBubbles([...countyCounts].filter(([c]) => c >= 0).map(([c, n]) => {
        const info = A.countyById.get(pad5(c)) || {};
        return { key: "c" + c, n, pt: info.pt, name: info.name || pad5(c), go: () => goCounty(pad5(c)) };
      }), "county");
    } else {
      drawBubbles([], "none");
    }
    setClustering(feats.length > CLUSTER_ABOVE);
    map.getSource("firms").setData(showFirms ? { type: "FeatureCollection", features: feats } : EMPTY);
    $("count").textContent = fmt.format(total);
    $("count-label").textContent = scope ? `firms in ${scope.label}` : lvl === "nation" ? "firms in the US"
      : lvl === "state" ? `firms in ${placeName("state")}` : `firms in ${placeName("county")}`;
    renderResults(names ? top : null, total);
    if (!names && !waitingForNames) {
      waitingForNames = true;
      namesReady.then(() => { waitingForNames = false; apply(); }, () => {});
    }
  }

  let clusterOn = false;
  function setClustering(on) {
    if (on === clusterOn) return;
    clusterOn = on;
    map.getSource("firms").setClusterOptions({ cluster: on, clusterRadius: 48, clusterMaxZoom: 11 });
  }

  // Bubbles are HTML buttons placed on the map: they need no map fonts and work from the
  // keyboard. Area grows with the count; smaller bubbles sit on top where they overlap.
  const markers = new Map();
  function drawBubbles(items, kind) {
    const live = items.filter((b) => b.n > 0 && b.pt);
    const max = Math.max(1, ...live.map((b) => b.n));
    const keep = new Set();
    const small = window.innerWidth < 700;
    for (const b of live) {
      keep.add(b.key);
      let m = markers.get(b.key);
      if (!m) {
        const el = document.createElement("button");
        el.type = "button";
        el.className = `bubble bubble-${kind}`;   // before the Marker adds its own classes
        el.addEventListener("click", (e) => { e.stopPropagation(); m.go(); });
        m = { el, marker: new maplibregl.Marker({ element: el }).setLngLat(b.pt).addTo(map) };
        markers.set(b.key, m);
      }
      m.go = b.go;
      const r = kind === "state"
        ? (small ? 15 + 11 * Math.sqrt(b.n / max) : 19 + 21 * Math.sqrt(b.n / max))
        : (small ? 10 + 9 * Math.sqrt(b.n / max) : 12 + 16 * Math.sqrt(b.n / max));
      const d = 2 * Math.round(r);
      m.el.hidden = false;
      m.el.style.width = m.el.style.height = `${d}px`;
      m.el.style.zIndex = String(1000 - d);
      m.el.innerHTML = kind === "state"
        ? `<b>${esc(b.abbr)}</b><span>${compact.format(b.n)}</span>`
        : `<span>${compact.format(b.n)}</span>`;
      const next = kind === "state" ? "its counties" : "its firms";
      m.el.title = `${b.name}: ${fmt.format(b.n)} firms. Click to see ${next}.`;
      m.el.setAttribute("aria-label", `${b.name}: ${fmt.format(b.n)} firms. Show ${next}.`);
    }
    markers.forEach((m, key) => { if (!keep.has(key)) m.el.hidden = true; });
  }

  async function drawBorders() {
    const seq = ++bordersSeq;
    let feats = [];
    try {
      if (V.level === "nation") {
        feats = [...(await geoFile("states.json")).values()];
      } else if (A.available) {
        const all = await geoFile("counties.json");
        feats = [...all.values()].filter((f) => f.id.startsWith(V.state));
      }
    } catch (err) { return; }   // no boundary files: the map works without borders
    if (seq !== bordersSeq) return;
    map.getSource("borders").setData({ type: "FeatureCollection", features: feats.map(toFeature) });
    map.setPaintProperty("borders", "line-width", V.level === "nation" ? 0.9 : 0.6);
  }
  let bordersSeq = 0;

  function drawSelection(f) {
    if (!f) {
      map.getSource("area-sel").setData(EMPTY);
      map.getSource("area-mask").setData(EMPTY);
      return;
    }
    map.getSource("area-sel").setData(toFeature(f));
    const world = [[-180, -85], [180, -85], [180, 85], [-180, 85], [-180, -85]];
    const holes = f.polys.map((p) => p[0].slice().reverse());
    map.getSource("area-mask").setData({ type: "Feature", properties: {}, geometry: { type: "Polygon", coordinates: [world, ...holes] } });
  }

  // Map padding that leaves the panels uncovered.
  function padding() {
    const panel = $("panel").getBoundingClientRect();
    if (narrow()) return { top: 30, bottom: Math.min(window.innerHeight * 0.55, panel.height) + 20, left: 15, right: 15 };
    const right = document.body.classList.contains("has-builder") ? 420 : 60;
    return { top: 40, bottom: 40, left: panel.right + 30, right };
  }
  function fit(bbox, maxZoom) {
    map.fitBounds([[bbox[0], bbox[1]], [bbox[2], bbox[3]]], { padding: padding(), maxZoom, duration: 700 });
  }

  // ---------------------------------------------------------------- navigation
  let navSeq = 0;
  function placeName(level) {
    if (level === "state") return (A.stateById && A.stateById.get(V.state)?.name) || D.stateNames[D.stateIdx.get(V.state)] || V.state;
    if (level === "county") return (A.countyById && A.countyById.get(V.county)?.name) || V.county;
    return "United States";
  }

  function goNation(opts = {}) {
    ++navSeq;
    Object.assign(V, { level: "nation", state: null, county: null });
    drawSelection(null);
    drawBorders();
    if (opts.fit !== false) map.fitBounds(US_BOUNDS, { padding: padding(), duration: opts.instant ? 0 : 700 });
    afterNav();
  }

  async function goState(fips, opts = {}) {
    const seq = ++navSeq;
    if (mem.state !== fips) mem.county = null;
    mem.state = fips;
    Object.assign(V, { level: "state", state: fips, county: null });
    setBusy(true);
    try {
      if (A.available) await loadAreas();
      const st = (await geoFile("states.json")).get(fips);
      if (seq !== navSeq) return;
      drawSelection(st);
      drawBorders();
      if (opts.fit !== false && st) fit(st.bbox, 9);
    } catch (err) { showError(err); }
    if (seq === navSeq) { setBusy(false); afterNav(); }
  }

  async function goCounty(geoid, opts = {}) {
    if (!A.available) return;
    const seq = ++navSeq;
    Object.assign(V, { level: "county", state: geoid.slice(0, 2), county: geoid });
    if (mem.state !== V.state) mem.county = null;
    Object.assign(mem, { state: V.state, county: geoid });
    setBusy(true);
    try {
      await loadAreas();
      const co = (await geoFile("counties.json")).get(geoid);
      if (seq !== navSeq) return;
      drawSelection(co);
      drawBorders();
      if (opts.fit !== false && co) fit(co.bbox, 12.5);
    } catch (err) { showError(err); }
    if (seq === navSeq) { setBusy(false); afterNav(); }
  }

  function setBusy(on) {
    document.body.classList.toggle("busy", on);
    if (on) $("count-label").textContent = "loading…";
  }
  function showError(err) { $("view-hint").textContent = err.message; }

  function afterNav() {
    updateToggle();
    if (hooks.nav) hooks.nav({ ...V });
    writeHash();
    if (window.ECDSTrack) window.ECDSTrack.areaView(...trackArea());
    apply();
    if (window.ECDSSummary) window.ECDSSummary.show({ ...V });
  }

  // Usage analytics (track.js): the area on the map, sent with area_view and every other event.
  function trackArea() { return [V.level, V.level === "nation" ? "US" : V[V.level], placeName(V.level)]; }
  if (window.ECDSTrack) {
    window.ECDSTrack.setContext(() => { const [area_level, area_id, area_name] = trackArea(); return { area_level, area_id, area_name }; });
  }

  function updateToggle() {
    document.querySelectorAll("#view-toggle button").forEach((b) => {
      const lvl = b.dataset.level;
      b.setAttribute("aria-checked", String(lvl === V.level));
      b.disabled = (lvl === "state" && !mem.state) || (lvl === "county" && (!mem.county || !A.available));
      b.title = b.disabled ? (lvl === "state" ? "Click a state on the map first" : "Click a county on the map first") : "";
    });
    const crumbs = [];
    if (V.level !== "nation") crumbs.push(placeName("state"));
    if (V.level === "county") crumbs.push(placeName("county").replace(/, [A-Z]{2}$/, ""));
    $("place").textContent = crumbs.length ? crumbs.join(" › ") : "United States";
    $("view-hint").textContent = V.level === "state" && !A.available ? "Click a firm for details." : HINT[V.level];
  }

  function onToggle(level) {
    if (level === "nation") goNation();
    else if (level === "state" && mem.state) goState(mem.state);
    else if (level === "county" && mem.county) goCounty(mem.county);
  }

  // A click on the map (not on a firm or a bubble, and not just to close a popup)
  // opens the state or county under it.
  let popupAtDown = false;
  async function onMapClick(e) {
    if (hooks.suppress && hooks.suppress()) return;
    if (popupAtDown) return;
    const layers = ["clusters", "points"].filter((l) => map.getLayer(l));
    if (map.queryRenderedFeatures(e.point, { layers }).length) return;
    if (hooks.mapClick && (await hooks.mapClick(e))) return;
    const { lng, lat } = e.lngLat;
    try {
      if (V.level === "nation" || !A.available) {
        const st = findIn(await geoFile("states.json"), lng, lat);
        if (st && (V.level !== "state" || st.id !== V.state)) goState(st.id);
        return;
      }
      const co = findIn(await geoFile("counties.json"), lng, lat);
      if (!co) return;
      if (V.level === "state" && !co.id.startsWith(V.state)) goState(co.id.slice(0, 2));
      else if (co.id !== V.county) goCounty(co.id);
    } catch (err) { /* outside every area */ }
  }

  // #area=state:54 / #area=county:54061 (also tract:<11 digits> -> its county); #area=us = the nation.
  function currentHash() {
    const parts = V.level === "nation" ? [] : [`area=${V.level}:${V[V.level]}`];
    const extra = hooks.hash ? hooks.hash() : "";
    if (extra) parts.push(extra);
    return parts.length ? "#" + parts.join("&") : "";
  }
  let started = false;   // until start() has read the address, nothing may rewrite it
  function writeHash() {
    if (!started) return;
    const h = currentHash();
    if (location.hash !== h) history.replaceState(null, "", h || location.pathname + location.search);
  }
  function fromHash(opts) {
    const m = /area=(us|state|county|tract|zcta):?(\d*)/.exec(location.hash);
    if (!m) return false;
    if (m[1] === "us") { goNation(opts); return true; }
    if (m[1] === "state" && m[2]) { goState(m[2].slice(0, 2), opts); return true; }
    if ((m[1] === "county" || m[1] === "tract") && m[2].length >= 5 && A.available) { goCounty(m[2].slice(0, 5), opts); return true; }
    return false;
  }

  async function start() {
    // Area data present? Without it the map still shows state bubbles and firms by state.
    try { const r = await fetch("data/areas/state.json", { method: "HEAD", cache: "no-cache" }); A.available = r.ok; }
    catch (err) { A.available = false; }
    started = true;
    if (!fromHash({})) goNation({ instant: true });
    window.addEventListener("hashchange", () => {
      if (location.hash !== currentHash()) fromHash({});
    });
  }

  // ---------------------------------------------------------------- search results
  // Firms in the current area, most returns first (returns transmitted this season).
  function renderResults(list, total) {
    const place = scope ? scope.label : V.level === "nation" ? "the US" : placeName(V.level);
    $("results-title").textContent = `Largest firms in ${place.replace(/, [A-Z]{2}$/, "")}`;
    if (!list) {
      $("results-note").textContent = "";
      $("result-list").innerHTML = `<li class="muted">Loading the firm list…</li>`;
      return;
    }
    $("results-note").textContent = total > list.length
      ? `top ${fmt.format(list.length)} of ${fmt.format(total)} by returns, ${seasonLabel()}`
      : `${fmt.format(total)} by returns, ${seasonLabel()}`;
    $("result-list").innerHTML = list.length ? list.map((k) => `
      <li tabindex="0" data-k="${k}">${hooks.listExtra ? hooks.listExtra(k) : ""}<span class="r-name">${esc(names.n[k])}</span>
      ${names.l && names.l[k] ? `<span class="r-biz">${esc(names.l[k])}</span>` : ""}
      <span class="r-meta">${esc(names.c[k])}${D.s[k] >= 0 ? ", " + D.states[D.s[k]] : ""} · ${num(names.r[k])} returns</span></li>`).join("")
      : `<li class="muted">No firms match the search and filters ${scope ? "in the selection" : "here"}.</li>`;
  }
  // "2026 to Jun 22": the season of the YTD return counts.
  function seasonLabel() {
    const d = new Date(D.release + "T12:00:00");
    return `${d.getFullYear()} to ${d.toLocaleString("en-US", { month: "short" })} ${d.getDate()}`;
  }
  $("result-list").addEventListener("click", (e) => {
    const box = e.target.closest("input.r-check");
    if (box) { if (hooks.listClick) hooks.listClick(+box.dataset.k, box.checked); return; }
    if (e.target.closest("label.r-checkwrap")) return;
    openFromList(e.target.closest("li"));
  });
  $("result-list").addEventListener("keydown", (e) => { if (e.key === "Enter") openFromList(e.target.closest("li")); });
  // Open the firm's county, then the firm.
  async function openFromList(li) {
    if (!li || li.dataset.k == null) return;
    const k = +li.dataset.k;
    const ll = [D.x[k], D.y[k]];
    if (A.available) {
      try { await loadAreas(); } catch (err) { /* show the firm anyway */ }
      if (A.county && A.county[k] >= 0 && pad5(A.county[k]) !== V.county) await goCounty(pad5(A.county[k]), { fit: false });
    }
    map.flyTo({ center: ll, zoom: Math.max(map.getZoom(), 13), offset: [0, Math.round(map.getContainer().clientHeight * 0.25)] });
    showFirm(ll, k, "firm_list");
  }

  // ---------------------------------------------------------------- popups
  let popup = null;
  function openPopup(lngLat, html) {
    if (popup) popup.remove();
    popup = new maplibregl.Popup({ maxWidth: "360px", focusAfterOpen: false, offset: 10 }).setLngLat(lngLat).setHTML(html).addTo(map);
    return popup;
  }

  async function showList(lngLat, ks) {
    ks = [...new Set(ks)];
    const head = `<div class="pop"><h2>${fmt.format(ks.length)} firms here</h2>`;
    if (!names) {
      openPopup(lngLat, `${head}<p class="note">Loading names…</p></div>`);
      try { await namesReady; } catch (err) { popup.setHTML(`${head}<p class="note">${esc(err.message)}</p></div>`); return; }
    }
    ks.sort((a, b) => names.r[b] - names.r[a]);
    const html = `${head}
      <p class="note">Firms at the same address or ZIP-code center.</p>
      <ul class="pop-list">${ks.map((k) => `<li data-k="${k}">${esc(names.n[k])} <span class="note">· ${num(names.r[k])} returns</span></li>`).join("")}</ul></div>`;
    const p = openPopup(lngLat, html);
    p.getElement().querySelector(".pop-list").addEventListener("click", (e) => {
      const li = e.target.closest("li");
      if (li) showFirm(lngLat, +li.dataset.k, "map_dot_list");
    });
  }

  // Popup details for firm k are row k % rowsPerShard of details/<k / rowsPerShard>.json.
  async function details(k) {
    const shard = Math.floor(k / D.rowsPerShard);
    if (!detailCache.has(shard)) {
      const req = getJSON(`data/details/${shard}.json`);
      detailCache.set(shard, req);
      req.catch(() => detailCache.delete(shard));   // allow a retry on the next click
    }
    const S = await detailCache.get(shard);
    if (S.v !== D.v) throw new Error(STALE);
    return S.rows[k % D.rowsPerShard] || {};
  }

  // src says where the click came from (usage analytics): map_dot, map_dot_list, firm_list.
  async function showFirm(lngLat, k, src) {
    const title = names ? `<h2>${esc(names.n[k])}</h2>` : "";
    openPopup(lngLat, `<div class="pop">${title}<p class="note">Loading details…</p></div>`);
    let d = {};
    try { d = await details(k); } catch (err) {
      if (err.message === STALE) { popup.setHTML(`<div class="pop">${title}<p class="note">${esc(STALE)}</p></div>`); return; }
      d = {};
    }
    if (window.ECDSTrack) window.ECDSTrack.firmView({
      firm_id: d.id != null ? String(d.id) : undefined, firm_name: d.dba || (names && names.n[k]) || d.legal,
      firm_state: D.states[D.s[k]], firm_county: A.county && A.county[k] >= 0 ? pad5(A.county[k]) : undefined,
      firm_size: D.sizes[D.z[k]], ui_source: src || "map" });
    const list = (s) => (s ? `<ul>${s.split("; ").map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p class="note">None listed</p>`);
    const sizeName = D.sizes[D.z[k]];
    const html = `<div class="pop">
      <h2>${esc(d.dba || (names && names.n[k]) || d.legal || "")}</h2>
      ${d.legal && d.legal !== d.dba ? `<p class="legal">${esc(d.legal)}</p>` : ""}
      <div class="badges">
        <span class="badge">${D.f[k] ? "Filer" : "Non-filer"} this year</span>
        <span class="badge">${esc(SIZE_LABELS[sizeName] || sizeName)}</span>
        ${d.sup && d.sup.toLowerCase() !== (d.dba || "").toLowerCase() ? `<span class="badge">${esc(d.sup)}</span>` : ""}
        ${d.prec === "zip" ? `<span class="badge">Approx. location</span>` : ""}
      </div>
      <dl>
        <dt>Address</dt><dd>${esc(d.addr || "")}</dd>
        ${d.county ? `<dt>County</dt><dd>${esc(d.county)}</dd>` : ""}
        ${d.phone ? `<dt>Phone</dt><dd>${esc(phone(d.phone))}</dd>` : ""}
        ${d.ero ? `<dt>ERO since</dt><dd>${esc(d.ero)}</dd>` : ""}
        ${d.roles ? `<dt>Roles</dt><dd>${esc(d.roles)}</dd>` : ""}
        ${d.id ? `<dt>Customer ID</dt><dd>${d.id}</dd>` : ""}
      </dl>
      <table>
        <tr><th>Returns</th><th>This year</th><th>Prior</th><th>2 yrs ago</th></tr>
        <tr><td>Transmitted</td><td>${num(d.ytd)}</td><td>${num(d.prv1)}</td><td>${num(d.prv2)}</td></tr>
        <tr><td>Reject rate</td><td>${pct(d.rr)}</td><td>${pct(d.rr1)}</td><td></td></tr>
      </table>
      <h3>Partners (${num(d.pt || 0)}, ${num(d.pl || 0)} licensed)</h3>${list(d.partners)}
      <h3>Contacts</h3>${list(d.contacts)}
    </div>`;
    if (popup && popup.isOpen()) popup.setHTML(html); else openPopup(lngLat, html);
  }

  // ---------------------------------------------------------------- UI wiring
  let t = null;
  const debounced = () => { clearTimeout(t); t = setTimeout(apply, 250); };
  $("search").addEventListener("input", debounced);
  document.querySelectorAll('input[name="filer"]').forEach((x) => x.addEventListener("change", apply));
  $("sizes").addEventListener("change", apply);
  $("approx").addEventListener("change", apply);
  document.querySelectorAll("#view-toggle button").forEach((b) => b.addEventListener("click", () => onToggle(b.dataset.level)));
  $("toggle").addEventListener("click", () => {
    const body = $("panel-body");
    const open = body.hidden;
    body.hidden = !open;
    $("toggle").setAttribute("aria-expanded", String(open));
    // On a phone the two panels would cover each other: opening one folds the other.
    if (open && narrow() && document.body.classList.contains("builder-open")) {
      document.body.classList.remove("builder-open");
      $("b-collapse").setAttribute("aria-expanded", "false");
    }
  });
  if (narrow()) { $("panel-body").hidden = true; $("toggle").setAttribute("aria-expanded", "false"); }

  // Used by summary.js (left-panel area summary) and builder.js (the right panel).
  window.ECDS = {
    map, getJSON, fetchJSON, loadAreas, STALE, esc, fmt, num, pct, SIZE_COLORS, SIZE_LABELS, hooks,
    data: () => D,
    areas: () => A,
    names: () => names,
    namesReady: () => namesReady,
    view: () => ({ ...V }),
    placeName,
    refresh: () => apply(),
    setScope(s) {
      if (!s && !scope) return;
      scope = s;
      apply();
    },
    writeHash: () => writeHash(),
    fit: (bbox, maxZoom) => fit(bbox, maxZoom),
    mapReady: () => mapReady,
    showFirm: (k, src) => showFirm([D.x[k], D.y[k]], k, src),
    go(level, id) {
      if (level === "us" || level === "nation") goNation();
      else if (level === "state") goState(id);
      else if (level === "county") goCounty(id);
    },
  };

  loadData().catch((err) => { $("loading-text").textContent = err.message; });
})();
