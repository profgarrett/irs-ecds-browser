/* Right panel ("Firm analysis"): app.js draws the filters, the search box and the largest
   firms; this file adds the competitive-analysis options (always open, at the top of the
   panel) and the button that opens analysis.html. Three ways to select: an area (the
   current county, or ZIP areas / census tracts clicked on the map), a box drawn on the
   map, or firms ticked in the firm list.
   Uses app.js (window.ECDS and its hooks) and market.js (window.Market). */
(function () {
  "use strict";
  const api = window.ECDS, M = window.Market;
  if (!api || !M) return;
  const { esc, fmt, map, hooks } = api;
  const $ = (id) => document.getElementById(id);
  const pad5 = (n) => String(n).padStart(5, "0");
  const EMPTY = { type: "FeatureCollection", features: [] };
  const LIMITS = { units: 50, boxRecords: 5000, boxTracts: 600 };

  const S = {
    mode: "area", level: "county",
    units: new Map(),      // ZIP area or tract id -> feature (selected)
    box: null,             // [w, s, e, n]
    firms: new Map(),      // customer id -> { co, id, k, n }
    res: "county",         // firms mode: residents of the county, or of the firms' ZIP areas
    drawing: false,
  };
  let view = api.view();
  let candidates = new Map();   // clickable units around the current county
  let lastR = null;

  // ------------------------------------------------------------ panel
  const body = $("b-mode-body");
  function renderMode() {
    document.querySelectorAll('input[name="bmode"]').forEach((x) => { x.checked = x.value === S.mode; });
    if (S.mode === "area") {
      body.innerHTML = `
        <div class="seg seg-small" role="radiogroup" aria-label="Area level">
          ${["county", "zcta", "tract"].map((l) => `<label><input type="radio" name="blevel" value="${l}" ${S.level === l ? "checked" : ""}><span>${l === "county" ? "County" : l === "zcta" ? "ZIP" : "Tract"}</span></label>`).join("")}
        </div>
        <p class="b-hint" id="b-area-hint"></p>
        <div class="chips" id="b-chips"></div>`;
      body.querySelectorAll('input[name="blevel"]').forEach((x) => x.addEventListener("change", () => {
        S.level = x.value; S.units.clear(); changed(); drawUnits();
      }));
    } else if (S.mode === "box") {
      body.innerHTML = `
        <button type="button" class="b-btn" id="b-draw">${S.box ? "Draw again" : "Draw a box on the map"}</button>
        ${S.box ? `<button type="button" class="link-btn b-clear" id="b-clear-box">Clear</button>` : ""}
        <p class="b-hint">${S.drawing ? "Drag on the map to draw the box (on a phone, tap two corners)." : S.box ? "Records inside the box are the competitors; tracts whose center is inside are the residents." : "Press the button, then drag on the map."}</p>`;
      $("b-draw").addEventListener("click", startDrawing);
      if ($("b-clear-box")) $("b-clear-box").addEventListener("click", () => { S.box = null; drawBox(); changed(); });
    } else {
      body.innerHTML = `
        <p class="b-hint">Tick firms in the firm list below. They become the only competitors in the report.</p>
        <div class="chips" id="b-chips"></div>
        <fieldset class="field b-res"><legend class="field-label">Count residents of</legend>
          <div class="seg seg-small" role="radiogroup">
            <label><input type="radio" name="bres" value="county" ${S.res === "county" ? "checked" : ""}><span>The county</span></label>
            <label><input type="radio" name="bres" value="zcta" ${S.res === "zcta" ? "checked" : ""}><span>Their ZIP areas</span></label>
          </div></fieldset>`;
      body.querySelectorAll('input[name="bres"]').forEach((x) => x.addEventListener("change", () => { S.res = x.value; changed(); }));
    }
    renderChips();
  }

  function renderChips() {
    const box = $("b-chips");
    if (!box) return;
    let items = [];
    if (S.mode === "area" && S.level !== "county") items = [...S.units.keys()].map((id) => [id, S.level === "zcta" ? `ZIP ${id}` : `Tract ${id.slice(5, 9)}.${id.slice(9)}`]);
    if (S.mode === "firms") items = [...S.firms.values()].map((f) => [String(f.id), f.n]);
    box.innerHTML = items.map(([id, label]) => `<span class="chip">${esc(label)}<button type="button" data-id="${esc(id)}" aria-label="Remove ${esc(label)}">×</button></span>`).join("");
    box.querySelectorAll("button").forEach((b) => b.addEventListener("click", () => {
      if (S.mode === "firms") S.firms.delete(+b.dataset.id); else S.units.delete(b.dataset.id);
      changed(); drawUnitsSel(); api.refresh();
    }));
    const hint = $("b-area-hint");
    if (hint) {
      hint.textContent = S.level === "county"
        ? (view.level === "county" ? `The selection is the county you are in: ${api.placeName("county")}.` : "Click a state, then a county, on the map.")
        : (view.level === "county" ? `Click ${S.level === "zcta" ? "ZIP areas" : "tracts"} on the map to add or remove them (up to ${LIMITS.units}).`
          : "Open a county first (click a state, then a county).");
    }
  }

  // ------------------------------------------------------------ map layers
  let layersReady = false;
  function setupLayers() {
    if (layersReady || !api.mapReady()) return;
    layersReady = true;
    for (const id of ["b-units", "b-units-sel", "b-box"]) map.addSource(id, { type: "geojson", data: EMPTY });
    map.addLayer({ id: "b-units-fill", type: "fill", source: "b-units-sel", paint: { "fill-color": "#1f5f8b", "fill-opacity": 0.22 } }, "points");
    map.addLayer({ id: "b-units-line", type: "line", source: "b-units", paint: { "line-color": "#1f5f8b", "line-width": 0.8, "line-opacity": 0.55, "line-dasharray": [2, 1.5] } }, "points");
    map.addLayer({ id: "b-units-sel-line", type: "line", source: "b-units-sel", paint: { "line-color": "#1f5f8b", "line-width": 2 } }, "points");
    map.addLayer({ id: "b-box-fill", type: "fill", source: "b-box", paint: { "fill-color": "#c0412f", "fill-opacity": 0.08 } }, "points");
    map.addLayer({ id: "b-box-line", type: "line", source: "b-box", paint: { "line-color": "#c0412f", "line-width": 2, "line-dasharray": [3, 2] } }, "points");
    drawUnits(); drawBox();
  }
  function whenMapReady(fn) { if (api.mapReady() && map.isStyleLoaded()) fn(); else setTimeout(() => whenMapReady(fn), 150); }

  const toFeature = (f) => ({ type: "Feature", properties: { id: f.id }, geometry: { type: "MultiPolygon", coordinates: f.polys } });
  let unitsSeq = 0;
  async function drawUnits() {
    if (!layersReady) return;
    const seq = ++unitsSeq;
    candidates = new Map();
    if (S.mode === "area" && S.level !== "county" && view.level === "county" && view.county) {
      try {
        const ix = await M.geoIndex();
        const co = ix.counties.get(view.county);
        if (co) {
          if (S.level === "zcta") {
            const ids = [...ix.zctas.values()].filter((z) => M.bboxHit(z.bbox, co.bbox)).map((z) => z.id);
            for (const f of await M.shapes("zcta", ids)) candidates.set(f.id, f);
          } else {
            const L = await M.geoLayer(`tract/${view.county.slice(0, 2)}.json`);
            for (const [id, f] of L) if (id.startsWith(view.county)) candidates.set(id, f);
          }
        }
      } catch (err) { /* boundaries missing: nothing to click */ }
    }
    if (seq !== unitsSeq) return;
    map.getSource("b-units").setData({ type: "FeatureCollection", features: [...candidates.values()].map(toFeature) });
    drawUnitsSel();
  }
  function drawUnitsSel() {
    if (!layersReady) return;
    const feats = S.mode === "area" && S.level !== "county" ? [...S.units.values()].filter(Boolean).map(toFeature) : [];
    map.getSource("b-units-sel").setData({ type: "FeatureCollection", features: feats });
  }
  function drawBox(b) {
    if (!layersReady) return;
    const bb = b || (S.mode === "box" ? S.box : null);
    map.getSource("b-box").setData(bb ? { type: "Feature", properties: {}, geometry: { type: "Polygon",
      coordinates: [[[bb[0], bb[1]], [bb[2], bb[1]], [bb[2], bb[3]], [bb[0], bb[3]], [bb[0], bb[1]]]] } } : EMPTY);
  }

  function inside(f, x, y) {
    const b = f.bbox;
    if (x < b[0] || x > b[2] || y < b[1] || y > b[3]) return false;
    return M.distanceKm(x, y, [f]) === 0;
  }
  hooks.mapClick = async (e) => {
    if (S.mode !== "area" || S.level === "county" || view.level !== "county") return false;
    const { lng, lat } = e.lngLat;
    const hit = [...candidates.values()].find((f) => inside(f, lng, lat));
    if (!hit) return false;
    if (S.units.has(hit.id)) S.units.delete(hit.id);
    else if (S.units.size < LIMITS.units) S.units.set(hit.id, hit);
    drawUnitsSel(); changed();
    return true;
  };
  hooks.suppress = () => S.drawing;

  // ------------------------------------------------------------ drawing a box
  let start = null, touchCorner = null;
  function startDrawing() {
    S.drawing = true; start = null; touchCorner = null;
    map.dragPan.disable(); map.boxZoom.disable(); map.doubleClickZoom.disable();
    map.getCanvas().style.cursor = "crosshair";
    document.body.classList.add("drawing");
    renderMode();
  }
  function stopDrawing() {
    S.drawing = false; start = null; touchCorner = null;
    map.dragPan.enable(); map.boxZoom.enable(); map.doubleClickZoom.enable();
    map.getCanvas().style.cursor = "";
    document.body.classList.remove("drawing");
  }
  const rect = (a, b) => [Math.min(a.lng, b.lng), Math.min(a.lat, b.lat), Math.max(a.lng, b.lng), Math.max(a.lat, b.lat)];
  function finish(a, b) {
    const bb = rect(a, b);
    stopDrawing();
    if (Math.abs(bb[2] - bb[0]) < 1e-4 || Math.abs(bb[3] - bb[1]) < 1e-4) { drawBox(); renderMode(); return; }
    S.box = bb; drawBox(); renderMode(); changed();
  }
  map.on("mousedown", (e) => { if (S.drawing) { start = e.lngLat; e.preventDefault(); } });
  map.on("mousemove", (e) => { if (S.drawing && start) drawBox(rect(start, e.lngLat)); });
  map.on("mouseup", (e) => { if (S.drawing && start) finish(start, e.lngLat); });
  map.on("touchend", (e) => {
    if (!S.drawing || !e.lngLat) return;
    if (!touchCorner) { touchCorner = e.lngLat; drawBox(rect(touchCorner, touchCorner)); }
    else finish(touchCorner, e.lngLat);
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && S.drawing) { stopDrawing(); drawBox(); renderMode(); } });

  // ------------------------------------------------------------ firms in the list
  const checkedK = new Set();
  hooks.listExtra = (k) => S.mode !== "firms" ? ""
    : `<label class="r-checkwrap" title="Include in the analysis"><input type="checkbox" class="r-check" data-k="${k}" ${checkedK.has(k) ? "checked" : ""} aria-label="Include in the analysis"></label>`;
  hooks.listClick = async (k, on) => {
    const row = await rowOf(k);
    if (!row) return;
    if (on) {
      S.firms.set(row.id, { co: row.co, id: row.id, k, n: row.n }); checkedK.add(k);
      if (window.ECDSTrack) window.ECDSTrack.event("firm_select", { firm_id: String(row.id), firm_name: row.n, firm_county: row.co, ui_source: "compare_firms" });
    }
    else { S.firms.delete(row.id); checkedK.delete(k); }
    renderChips(); changed();
  };
  async function rowOf(k) {
    await api.loadAreas();
    const c = api.areas().county;
    if (!c || c[k] < 0) return null;
    const rows = await M.county(pad5(c[k]));
    return rows.find((r) => r.k === k) || null;
  }

  // ------------------------------------------------------------ selection and summary
  function currentSel() {
    let sel = null;
    if (S.mode === "area") {
      if (S.level === "county") sel = view.level === "county" && view.county ? { kind: "county", ids: [view.county] } : null;
      else sel = S.units.size ? { kind: S.level, ids: [...S.units.keys()] } : null;
    } else if (S.mode === "box") sel = S.box ? { kind: "box", box: S.box } : null;
    else if (S.firms.size) {
      const firms = [...S.firms.values()].map((f) => ({ co: f.co, id: f.id }));
      const res = S.res === "zcta" ? null : { kind: "county", ids: [view.level === "county" && view.county ? view.county : firms[0].co] };
      sel = { kind: "firms", firms, res };
    }
    return sel;
  }
  hooks.hash = () => { const sel = currentSel(); return sel ? M.encode(sel) : ""; };

  let sumSeq = 0, sumTimer = null;
  function changed(resummarize = true) {
    renderChips();
    api.writeHash();
    if (resummarize) { clearTimeout(sumTimer); sumTimer = setTimeout(summarize, 120); }
    else updateGo();
  }
  async function summarize() {
    const seq = ++sumSeq;
    const out = $("b-summary");
    const sel = currentSel();
    lastR = null;
    if (!sel || !listFollows(sel)) api.setScope(null);
    if (!sel) { out.innerHTML = `<p class="b-empty">${emptyText()}</p>`; updateGo(); return; }
    out.innerHTML = `<p class="b-empty">Counting…</p>`;
    try {
      if (sel.kind === "firms" && S.res === "zcta") {
        const rows = await Promise.all(sel.firms.map(async (f) => (await M.county(f.co)).find((r) => r.id === f.id)));
        sel.res = { kind: "zcta", ids: [...new Set(rows.filter((r) => r && r.z).map((r) => r.z))] };
      }
      const R = await M.resolve(sel, { light: true });
      if (seq !== sumSeq) return;
      lastR = R;
      if (listFollows(sel)) api.setScope({ keys: new Set(R.firms.map((f) => f.k).filter((k) => k != null)), label: scopeLabel(sel) });
      const t = M.providerTotals(R.areaFirms);
      const tooBig = sel.kind === "box" && (R.firms.length > LIMITS.boxRecords || R.res.ids.length > LIMITS.boxTracts);
      const prep = R.soi.prep;
      out.innerHTML = `
        <p class="b-sumname">${esc(R.name)}</p>
        <dl class="b-sum">
          <dt>Provider records</dt><dd>${fmt.format(R.firms.length)}${sel.kind === "firms" ? ` <span class="muted">of ${fmt.format(t.rec)} in the area</span>` : ""}</dd>
          <dt>Active in 2025</dt><dd>${fmt.format(t.act[1])}</dd>
          <dt>Paid-prepared returns</dt><dd>${prep != null ? fmt.format(prep) : "–"}${R.estimated ? " <span class=\"muted\">(est.)</span>" : ""}</dd>
          <dt>Per active record</dt><dd>${prep && t.act[1] ? fmt.format(Math.round(prep / t.act[1])) : "–"}</dd>
        </dl>
        ${tooBig ? `<p class="b-warn">The box is too large (limit ${fmt.format(LIMITS.boxRecords)} records and ${LIMITS.boxTracts} tracts). Draw a smaller one.</p>` : ""}`;
      S.tooBig = tooBig;
    } catch (err) {
      if (seq === sumSeq) { out.innerHTML = `<p class="b-warn">${esc(err.message)}</p>`; api.setScope(null); }
    }
    updateGo();
  }
  // The firm list and count below follow a ZIP / tract / box selection. A whole county is
  // already the map's view, and in Firms mode the list is where firms are ticked.
  const listFollows = (sel) => sel.kind === "zcta" || sel.kind === "tract" || sel.kind === "box";
  function scopeLabel(sel) {
    if (sel.kind === "box") return "the drawn box";
    const n = sel.ids.length, what = sel.kind === "zcta" ? "ZIP area" : "census tract";
    return n === 1 ? `the selected ${what}` : `${n} selected ${what}s`;
  }
  function emptyText() {
    if (S.mode === "area") return S.level === "county" ? "Open a county to select it." : `No ${S.level === "zcta" ? "ZIP areas" : "tracts"} selected yet.`;
    if (S.mode === "box") return "No box drawn yet.";
    return "No firms ticked yet. Open a county and tick firms in the firm list.";
  }
  async function updateGo() {
    const sel = currentSel();
    const a = $("b-go");
    const ok = sel && !S.tooBig;
    a.setAttribute("aria-disabled", String(!ok));
    a.classList.toggle("disabled", !ok);
    if (!ok) { a.removeAttribute("href"); return; }
    let v = "";
    try { v = (await M.bench()).v; } catch (err) { /* no market data */ }
    const s2 = { ...sel, v };
    if (sel.kind === "firms" && S.res === "zcta" && lastR && lastR.res.kind === "zcta") s2.res = lastR.res;
    a.href = "analysis.html#" + M.encode(s2);
  }

  // ------------------------------------------------------------ wiring
  document.querySelectorAll('input[name="bmode"]').forEach((x) => x.addEventListener("change", () => {
    if (S.drawing) stopDrawing();
    S.mode = x.value;
    renderMode(); drawUnits(); drawBox(); api.refresh(); changed();
  }));
  $("b-collapse").addEventListener("click", () => {
    const open = document.body.classList.toggle("builder-open");
    $("b-collapse").setAttribute("aria-expanded", String(open));
    if (open && window.matchMedia("(max-width: 640px)").matches && !$("panel-body").hidden) {
      $("panel-body").hidden = true;
      $("toggle").setAttribute("aria-expanded", "false");
    }
  });

  hooks.nav = (V) => {
    view = V;
    whenMapReady(setupLayers);
    drawUnits();
    renderChips();
    changed();
  };

  // Restore a selection from the address (e.g. "Back" on the competitive analysis).
  async function restore() {
    const sel = M.parse(location.hash);
    if (!sel) return;
    if (sel.kind === "county") { S.mode = "area"; S.level = "county"; }
    else if (sel.kind === "zcta" || sel.kind === "tract") {
      S.mode = "area"; S.level = sel.kind;
      try { for (const f of await M.shapes(sel.kind, sel.ids)) S.units.set(f.id, f); } catch (err) { /* ignore */ }
    } else if (sel.kind === "box") {
      S.mode = "box"; S.box = sel.box;
      setTimeout(() => api.fit(sel.box, 14), /area=/.test(location.hash) ? 1500 : 300);
    } else if (sel.kind === "firms") {
      S.mode = "firms";
      for (const f of sel.firms) {
        const row = (await M.county(f.co).catch(() => [])).find((r) => r.id === f.id);
        if (row) { S.firms.set(row.id, { co: row.co, id: row.id, k: row.k, n: row.n }); checkedK.add(row.k); }
      }
      if (sel.res && sel.res.kind === "zcta") S.res = "zcta";
    }
    renderMode(); drawUnits(); drawUnitsSel(); drawBox(); api.refresh(); changed();
  }

  document.body.classList.add("has-builder");
  $("builder").hidden = false;
  renderMode();
  whenMapReady(setupLayers);
  restore().finally(() => summarize());
})();
