/* Usage analytics (setup: ANALYTICS.md in the repo root).

   Pushes named events to the Google Tag Manager data layer (container GTM-5VNP3XL3); one GA4
   Event tag in GTM forwards them to Google Analytics, and GA4's BigQuery export keeps every
   event with all its parameters. Loaded in the <head> of index.html, market.html and
   analysis.html, right after the GTM snippet; the page scripts call window.ECDSTrack.

   Events
     area_view      map moved to the nation, a state or a county        (app.js afterNav)
     firm_view      a firm's details were opened                         (app.js showFirm, analysis.js showPop)
     firm_select    a firm was ticked for the competitive analysis       (builder.js)
     firm_search    the firm search box settled on a term                (here)
     filter_change  a filter or a "Compare firms in" option changed      (here)
     report_view    market.html or analysis.html built a report          (market-report.js, analysis.js)
     print          a report was printed                                 (here)
     subscribe_open the "Subscribe for updates" panel was opened         (here)

   Every push carries every key in KEYS (unused ones undefined): GTM merges pushes into one
   data-layer state, and this keeps a value from an earlier event out of a later one.
   Parameter names avoid GA4's own (source, search_term), which GA4 treats specially.
   On localhost, or with ?debug_track in the address, events are also logged to the console. */
(function () {
  "use strict";
  const LOG_SEARCH_TERMS = true;   // false: firm_search sends only the number of results
  const KEYS = ["area_level", "area_id", "area_name", "firm_id", "firm_name", "firm_state", "firm_county",
                "firm_size", "ui_source", "search_query", "result_count", "filter_name", "filter_value",
                "report_type", "selection"];
  const debug = /^(localhost|127\.0\.0\.1|\[::1\]|)$/.test(location.hostname) || /[?&]debug_track\b/.test(location.search);
  window.dataLayer = window.dataLayer || [];

  // GA4 keeps at most 100 characters of a parameter value.
  const clean = (v) => (v == null || v === "" || (typeof v === "number" && !isFinite(v)) ? undefined
    : typeof v === "string" ? v.slice(0, 100) : v);

  // Where the reader is (set by the page): added to every event that doesn't name its own area.
  let context = () => ({});

  function event(name, params) {
    const p = { ...context(), ...(params || {}) };
    const msg = { event: name };
    for (const k of KEYS) msg[k] = clean(p[k]);
    try { window.dataLayer.push(msg); } catch (err) { /* never break the page */ }
    if (debug) console.log(`[track] ${JSON.stringify(msg)}`);
  }

  // ------------------------------------------------------------ map: areas
  let lastArea = null, areaCount = 0;
  function areaView(level, id, name) {
    const key = `${level}:${id}`;
    if (key === lastArea) return;
    lastArea = key;
    const source = areaCount++ ? "navigate" : /area=/.test(location.hash) ? "deep_link" : "landing";
    event("area_view", { area_level: level, area_id: id, area_name: name, ui_source: source });
  }

  // ------------------------------------------------------------ firms
  // The same firm from the same place within 30 s counts once (hover popups, double clicks).
  const recent = new Map();
  function firmView(params) {
    const key = `${params.firm_id || params.firm_name}|${params.ui_source}`;
    const now = Date.now();
    if (recent.has(key) && now - recent.get(key) < 30000) return;
    recent.set(key, now);
    event("firm_view", params);
  }

  // ------------------------------------------------------------ reports
  function referrerSource() {
    if (!document.referrer) return "direct";
    try {
      const r = new URL(document.referrer);
      if (r.origin !== location.origin) return "external";
      const page = r.pathname.split("/").pop();
      return page.startsWith("market") ? "market" : page.startsWith("analysis") ? "analysis" : "map";
    } catch (err) { return "direct"; }
  }
  let reports = 0;
  function reportView(type, params) {
    const area = { area_level: params.area_level, area_id: params.area_id, area_name: params.area_name };
    context = () => ({ report_type: type, ...area });
    event("report_view", { ...params, report_type: type, ui_source: reports++ ? "in_page" : referrerSource() });
  }

  // ------------------------------------------------------------ search (any page)
  // Logged once the box has been still for 1.5 s, and only when the term changed.
  let searchTimer = null, lastTerm = "";
  document.addEventListener("input", (e) => {
    const box = e.target;
    if (!box || (box.id !== "search" && box.id !== "comp-q")) return;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const term = box.value.trim().toLowerCase().replace(/\s+/g, " ");
      if (!term || term === lastTerm) return;
      lastTerm = term;
      const count = box.id === "search" ? parseInt((document.getElementById("count") || {}).textContent?.replace(/\D/g, ""), 10) : undefined;
      event("firm_search", { search_query: LOG_SEARCH_TERMS ? term : undefined, result_count: count,
                             ui_source: box.id === "search" ? "map" : "analysis_list" });
    }, 1500);
  });

  // ------------------------------------------------------------ filters (map page)
  const FILTERS = { filer: "filer", bmode: "compare_by", blevel: "compare_level", bres: "count_residents" };
  document.addEventListener("change", (e) => {
    const x = e.target;
    if (!x || x.tagName !== "INPUT") return;
    let name, value;
    if (FILTERS[x.name]) { name = FILTERS[x.name]; value = x.value; }
    else if (x.closest && x.closest("#sizes")) { name = "size"; value = `${x.closest("label").textContent.trim()}: ${x.checked ? "on" : "off"}`; }
    else if (x.id === "approx") { name = "approx_locations"; value = x.checked ? "on" : "off"; }
    else return;
    event("filter_change", { filter_name: name, filter_value: value });
  });

  // ------------------------------------------------------------ clicks
  // Capture phase: runs before the page's own handlers, so aria-expanded is still the old state.
  document.addEventListener("click", (e) => {
    const el = e.target && e.target.closest ? e.target.closest("#r-sub") : null;
    if (el && el.getAttribute("aria-expanded") !== "true") event("subscribe_open", {});
  }, true);

  let printed = 0;
  window.addEventListener("beforeprint", () => { if (!printed++) event("print", {}); });

  window.ECDSTrack = { event, areaView, firmView, reportView, setContext(fn) { context = fn; } };
})();
