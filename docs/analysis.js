/* Competitive analysis report (analysis.html): the firms competing in a selection. The
   selection is in the address (see market.js); everything is computed in the browser from
   docs/data/market/. The area itself (population, trends, comparisons) is on market.html. */
(function () {
  "use strict";
  const M = window.Market;
  const $ = (id) => document.getElementById(id);
  const fmt = new Intl.NumberFormat("en-US");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n0 = (v) => (v == null || !isFinite(v) ? "–" : fmt.format(Math.round(v)));
  const pc = (v, d = 1) => (v == null || !isFinite(v) ? "–" : (v * 100).toFixed(d) + "%");
  const money = (v) => (v == null || !isFinite(v) ? "–" : "$" + fmt.format(Math.round(v)));
  const ratio = (a, b) => (a != null && b ? a / b : null);
  const chg = (a, b) => (b > 0 ? (a - b) / b : null);
  const signed = (v) => (v == null ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + (Math.abs(v) * 100).toFixed(1) + "%");
  const SIZE_NAMES = { tiny: "Tiny (<100)", small: "Small (100+)", medium: "Medium (1k+)", large: "Large (10k+)" };
  const PAGE = 50;

  let B, R, T, sel, mz, stM, usM, ctx;

  // ------------------------------------------------------------ main
  async function main() {
    sel = M.parse(location.hash);
    if (!sel) {
      $("report").innerHTML = `<section class="r-empty"><h1>No selection</h1><p>Open the <a href="index.html">map</a>, open a county (or pick firms) in the right panel, and press <b>Run competitive analysis</b>.</p></section>`;
      return;
    }
    B = await M.bench();
    R = await M.resolve(sel);
    T = M.providerTotals(R.areaFirms);
    mz = M.measures(R.soi);
    const st = R.state && B.states[R.state];
    stM = st ? M.measures(M.soiObj(B, st.s)) : null;
    usM = M.measures(M.soiObj(B, B.us.s));
    ctx = { st, us: B.us, level: R.kind === "county" || (R.kind === "firms" && R.res.kind === "county") ? "county" : "zcta" };
    render();
    document.title = `${R.name} · Competitive analysis · Tax Practice Research`;
    if (window.ECDSTrack) window.ECDSTrack.reportView("analysis", {
      area_level: sel.kind, area_name: R.name, selection: location.hash.slice(1),
      area_id: sel.kind === "box" ? sel.box.join(",") : sel.kind === "firms" ? sel.firms.map((f) => f.id).join(",") : sel.ids.join(",") });
  }

  function render() {
    const stale = sel.v && sel.v !== B.v
      ? `<p class="r-stale">The data have been rebuilt since this link was made; figures may differ from the first time it was opened.</p>` : "";
    $("report").innerHTML = `
      ${stale}
      <section class="r-head">
        <p class="r-kicker">Competitive analysis</p>
        <h1>${esc(R.name)}</h1>
        <p class="r-dates">Providers: IRS e-file (ECDS) extract of ${esc(B.release)} · Residents: IRS SOI tax year ${B.soi_year}${R.estimated ? " (estimated for tracts from ZIP data)" : ""} · Population: ${esc(B.acs)}</p>
        ${R.notes.length ? `<ul class="r-notes">${R.notes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul>` : ""}
      </section>
      ${competitors()}
      ${glance()}
      ${window.Report.clientMix({ mz, stM, usM, stAbbr: R.stateAbbr, soiYear: B.soi_year, estimated: R.estimated })}
      ${growth()}
      ${firmList()}
      ${notes()}`;
    wireChart();
    wireFirmList();
    wireActions();
  }

  const cmpLine = (here, st, us, f) => `<span class="cmp">${R.stateAbbr ? `${esc(R.stateAbbr)} ${f(st)} · ` : ""}US ${f(us)}</span>`;

  // ------------------------------------------------------------ 2. at a glance
  function glance() {
    const prep = R.soi.prep, act = T.act[1];
    const tiles = [
      { n: n0(prep), l: "Residents' paid-prepared returns", s: mz ? `${pc(mz.prep_share)} of ${n0(mz.n1)} returns` : "No IRS figures for this area",
        c: mz ? cmpLine(mz.prep_share, stM?.prep_share, usM.prep_share, pc) : "" },
      { n: n0(act), l: "Active provider records, 2025", s: `${n0(T.rec)} records in all; ${n0(T.rec - act)} filed no 2025 returns as a tax preparer (ERO)`, c: "" },
      { n: mz ? pc(mz.schc_share) : "–", l: "Schedule C returns (self-employed)", s: mz ? `Farm ${pc(mz.farm_share)} · self-employment tax ${pc(mz.se_share)}` : "",
        c: mz ? cmpLine(mz.schc_share, stM?.schc_share, usM.schc_share, pc) : "" },
    ];
    return `<section class="r-sec" id="glance">
      <h2>At a glance</h2>
      <div class="r-tiles">${tiles.map((t) => `<div class="r-tile${t.hi ? " hi" : ""}"><span class="r-n">${t.n}</span><span class="r-l">${esc(t.l)}</span>${t.s ? `<span class="r-s">${esc(t.s)}</span>` : ""}${t.c}</div>`).join("")}</div>
    </section>`;
  }

  // ------------------------------------------------------------ 1. competitors (first)
  let compRows = [], compSort = { key: "a1", dir: -1 }, compQuery = "", compShowAll = false, marketAcc = 0;
  function competitors() {
    const firms = R.firms;
    const C = M.providerTotals(firms);
    const totalAcc = R.areaFirms.reduce((s, f) => s + f.a[1], 0);
    const groups = new Map();
    for (const f of firms) {
      const g = f.b || `#${f.id}`;
      const x = groups.get(g) || { name: f.b || f.n, brand: !!f.b, rec: 0, acc: 0, act: 0 };
      x.rec++; x.acc += f.a[1]; if (M.isActive(f)) x.act++;
      groups.set(g, x);
    }
    const G = [...groups.values()].sort((a, b) => b.acc - a.acc);
    const sum = G.reduce((s, g) => s + g.acc, 0);
    const top3 = sum ? G.slice(0, 3).reduce((s, g) => s + g.acc, 0) / sum : null;
    let cum = 0, n80 = 0;
    for (const g of G) { if (cum >= 0.8 * sum) break; cum += g.acc; n80++; }
    const sizes = B.sizes.map((s, i) => [s, firms.filter((f) => f.s === i).length]);
    const cred = [["CPA listed", 1], ["Enrolled agent listed", 2], ["Attorney listed", 4]].map(([l, b]) => [l, firms.filter((f) => f.cr & b).length]);
    const none = firms.filter((f) => !f.cr).length;
    const groupSize = new Map();
    for (const f of R.pool) if (f.b) groupSize.set(f.b, (groupSize.get(f.b) || 0) + 1);
    const showBrand = (f) => (f.b && (B.chains[f.b] || groupSize.get(f.b) > 1) ? f.b : "");
    compRows = firms.map((f) => ({ f, brand: showBrand(f), share: totalAcc ? f.a[1] / totalAcc : null, ch: chg(f.a[1], f.a[0]), rr: f.tr[1] ? f.j[1] / f.tr[1] : null }));
    marketAcc = totalAcc;
    const lead = firms.length
      ? `${n0(firms.length)} provider records filed ${n0(sum)} accepted returns in 2025; ${n0(C.act[1])} were active tax preparers (ERO records with 2025 returns)${top3 != null && G.length > 3 ? `. The three largest brand groups filed ${pc(top3, 0)} of the returns` : ""}.`
      : "No provider records in this selection.";
    return `<section class="r-sec" id="competitors">
      <h2>Who competes here, and how big are they?</h2>
      <p class="r-lead">${esc(lead)}${sel.kind === "firms" ? ` Shares are of all ${n0(totalAcc)} returns accepted in 2025 from records in the residents' area.` : ""}</p>
      ${firms.length ? `<div class="r-two">
        <figure class="r-fig">${barChart(firms)}<figcaption>Largest 15 records by accepted returns in 2025, with their share of the ${n0(totalAcc)} returns filed by all records ${sel.kind === "firms" ? "in the residents' area" : "here"}${sel.check ? "; the highlighted practice in orange" : ""}. Click a name for its details in the firm list below.</figcaption></figure>
        <div>
          <table class="r-table r-small"><thead><tr><th>Brand group</th><th>Records here</th><th>2025 returns</th><th>Share</th></tr></thead>
          <tbody>${G.slice(0, 8).map((g) => `<tr><th>${esc(g.name)}${g.brand && B.chains[g.name] ? ` <span class="tag">${fmt.format(B.chains[g.name])} records nationally</span>` : ""}</th><td>${g.rec}</td><td>${n0(g.acc)}</td><td>${pc(sum ? g.acc / sum : null)}</td></tr>`).join("")}</tbody></table>
          <p class="r-foot">${n80} brand group${n80 === 1 ? "" : "s"} filed 80% of the returns. Records of one practice that share a name are grouped; generic names such as "Tax Services" are not.</p>
          <dl class="r-facts">
            ${sizes.map(([s, n]) => `<dt>${esc(SIZE_NAMES[s] || s)}</dt><dd>${n}</dd>`).join("")}
            ${cred.map(([l, n]) => `<dt>${l}</dt><dd>${n}</dd>`).join("")}<dt>No credential listed</dt><dd>${none}</dd>
          </dl>
          <p class="r-foot">Size bands use returns transmitted in 2026 to ${esc(B.seasons[2].replace(/^\d+ to /, ""))}, as on the map.</p>
        </div></div>
` : ""}
    </section>`;
  }
  function barChart(firms) {
    const top = firms.slice().sort((a, b) => b.a[1] - a.a[1]).slice(0, 15).filter((f) => f.a[1] > 0);
    if (!top.length) return `<p class="r-foot">No accepted returns in 2025.</p>`;
    const W = 560, rowH = 22, left = 210, right = 108, H = top.length * rowH + 8, max = top[0].a[1];
    const checked = new Set((sel.check || []).map((c) => c.id));
    const bars = top.map((f, i) => {
      const w = Math.max(2, ((W - left - right) * f.a[1]) / max), y = 4 + i * rowH;
      const name = f.n.length > 30 ? f.n.slice(0, 29) + "…" : f.n;
      const share = marketAcc ? f.a[1] / marketAcc : null;
      return `<g><a href="#firm-${f.id}" data-id="${f.id}" class="bl-link"><title>${esc(f.n)}: show its details in the firm list</title><text x="${left - 8}" y="${y + 14}" text-anchor="end" class="bl">${esc(name)}</text></a>
        <rect x="${left}" y="${y + 3}" width="${w.toFixed(1)}" height="${rowH - 7}" rx="2" class="${checked.has(f.id) ? "bar chk" : "bar"}"><title>${esc(f.n)}: ${fmt.format(f.a[1])} returns, ${pc(share)} of the market</title></rect>
        <text x="${(left + w + 5).toFixed(1)}" y="${y + 14}" class="bv">${fmt.format(f.a[1])} <tspan class="bs">· ${pc(share)}</tspan></text></g>`;
    }).join("");
    return `<svg class="r-bars" viewBox="0 0 ${W} ${H}" role="img" aria-label="Accepted returns in 2025 and share of the market for the 15 largest records">${bars}</svg>`;
  }
  function wireChart() {
    const svg = document.querySelector("#competitors .r-bars");
    if (!svg) return;
    svg.addEventListener("click", (e) => {
      const a = e.target.closest("a[data-id]");
      if (!a) return;
      e.preventDefault();
      jumpTo(+a.dataset.id);
    });
  }
  // Scroll to a record in the firm list (showing all rows and clearing the filter if needed).
  function jumpTo(id) {
    if (!document.getElementById(`firm-${id}`)) {
      compQuery = ""; compShowAll = true;
      if ($("comp-q")) $("comp-q").value = "";
      drawComp();
    }
    const tr = document.getElementById(`firm-${id}`);
    if (!tr) return;
    tr.scrollIntoView({ behavior: "smooth", block: "center" });
    tr.classList.remove("flash"); void tr.offsetWidth; tr.classList.add("flash");
    const name = tr.querySelector(".f-name");
    if (name) name.focus({ preventScroll: true });
  }

  // ------------------------------------------------------------ 5. the firm list (last)
  function firmList() {
    if (!R.firms.length) return "";
    return `<section class="r-sec" id="firms">
      <h2>Every firm in the selection</h2>
      <p class="r-lead">${n0(R.firms.length)} provider records. Point at (or tap) a name to see the firm's address on a map; click a column to sort.</p>
      <div class="r-tabletools"><input id="comp-q" type="search" placeholder="Filter by name, city or ZIP" aria-label="Filter the firm list"><span id="comp-count" class="r-foot"></span></div>
      <div class="r-tablewrap"><table class="r-table" id="comp-table">
        <thead><tr>
          <th data-k="n">Record</th><th data-k="b">Brand group</th><th data-k="c">City · ZIP</th>
          <th data-k="a0">${esc(B.seasons[0])}</th><th data-k="a1">${esc(B.seasons[1])}</th><th data-k="a2">${esc(B.seasons[2])}</th>
          <th data-k="ch">Change ${esc(B.seasons[0])}–${esc(B.seasons[1].slice(2))}</th><th data-k="share">Share ${esc(B.seasons[1])}</th>
          <th data-k="rr">Rejection rate ${esc(B.seasons[1])}</th><th data-k="s">Size</th><th>Listed</th><th data-k="ay">Applied</th>
        </tr></thead><tbody></tbody></table></div>
      <button type="button" class="r-more" id="comp-more" hidden></button>
      <p class="r-foot">Accepted returns per season (2024 and 2025 are full calendar years). A record is one IRS e-file application; a practice can hold several. Brand group is shown for chains and for practices with several records. Counts of records that are also transmitters or payroll reporting agents can include returns sent for others or payroll forms. "Listed" = a partner of that type is listed on the application. Payroll: authorized for Form 94x. Addresses are the business address on the application; about 5% of records are mapped at their ZIP code's center.</p>
    </section>`;
  }
  function wireFirmList() {
    const table = $("comp-table");
    if (!table) return;
    table.querySelectorAll("th[data-k]").forEach((th) => th.addEventListener("click", () => {
      const k = th.dataset.k;
      compSort = { key: k, dir: compSort.key === k ? -compSort.dir : (["n", "b", "c"].includes(k) ? 1 : -1) };
      drawComp();
    }));
    $("comp-q").addEventListener("input", () => { compQuery = $("comp-q").value.trim().toLowerCase(); drawComp(); });
    $("comp-more").addEventListener("click", () => { compShowAll = true; drawComp(); });
    wireFirmPop(table);
    drawComp();
  }

  // ------------------------------------------------------------ pop-up map of one firm
  // Shown while the pointer is on a firm's name (or the name has keyboard focus); on touch
  // screens a tap on the name opens it and a tap elsewhere closes it.
  let pop = null, popMap = null, popMarker = null, popTimer = null, popId = null, popAnchor = null;
  const noHover = () => window.matchMedia("(hover: none)").matches;
  function wireFirmPop(table) {
    const firmOf = (el) => {
      const n = el && el.closest(".f-name");
      return n ? R.firms.find((f) => f.id === +n.dataset.id) : null;
    };
    table.addEventListener("mouseover", (e) => {
      const f = firmOf(e.target);
      if (!f || noHover()) return;
      clearTimeout(popTimer);
      const el = e.target.closest(".f-name");
      popTimer = setTimeout(() => showPop(f, el), popId === null ? 180 : 0);
    });
    table.addEventListener("mouseout", (e) => {
      if (!e.target.closest(".f-name") || noHover()) return;
      if (e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest(".f-name") === e.target.closest(".f-name")) return;
      clearTimeout(popTimer);
      popTimer = setTimeout(hidePop, 120);
    });
    // Keyboard focus (on touch screens a tap focuses the name too: the click below handles it).
    table.addEventListener("focusin", (e) => { const f = firmOf(e.target); if (f && !noHover()) { clearTimeout(popTimer); showPop(f, e.target.closest(".f-name")); } });
    table.addEventListener("focusout", (e) => { if (e.target.closest(".f-name") && !noHover()) { clearTimeout(popTimer); popTimer = setTimeout(hidePop, 120); } });
    table.addEventListener("click", (e) => {
      const f = firmOf(e.target);
      if (!f || !noHover()) return;
      if (popId === f.id) hidePop(); else showPop(f, e.target.closest(".f-name"));
    });
    document.addEventListener("click", (e) => { if (noHover() && popId !== null && !e.target.closest(".f-name")) hidePop(); });
    // On scroll the pop-up follows its name, and closes once the name leaves the screen.
    window.addEventListener("scroll", () => {
      if (popId === null || !popAnchor) return;
      const r = popAnchor.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight) hidePop(); else place(popAnchor);
    }, { passive: true });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") hidePop(); });
  }
  function showPop(f, anchor) {
    if (!pop) {
      pop = document.createElement("div");
      pop.className = "f-pop";
      pop.id = "firm-pop";
      pop.setAttribute("role", "tooltip");
      pop.innerHTML = `<div class="f-pop-text"></div><div class="f-pop-map"></div>`;
      document.body.appendChild(pop);
    }
    popId = f.id;
    popAnchor = anchor || null;
    if (window.ECDSTrack) window.ECDSTrack.firmView({ firm_id: String(f.id), firm_name: f.n, firm_county: f.co, ui_source: "analysis_list" });
    pop.querySelector(".f-pop-text").innerHTML = `<b>${esc(f.n)}</b>${f.l ? `<span class="muted">${esc(f.l)}</span>` : ""}
      <span>${esc(f.ad || "Street address not listed")}</span><span>${esc(f.c)}${f.ap ? `, ${esc(f.ap)}` : ""}</span>
      ${f.p ? `<span class="f-pop-note">Approximate location: mapped at the ZIP code's center</span>` : ""}`;
    pop.hidden = false;
    pop.classList.add("on");
    place(anchor);
    if (anchor) anchor.setAttribute("aria-describedby", "firm-pop");
    if (!window.maplibregl) { pop.querySelector(".f-pop-map").hidden = true; return; }
    const center = [f.x, f.y], zoom = f.p ? 11.5 : 13.5;
    if (!popMap) {
      popMap = new maplibregl.Map({ container: pop.querySelector(".f-pop-map"), style: "https://tiles.openfreemap.org/styles/positron",
        center, zoom, interactive: false, attributionControl: { compact: true } });
      let failed = false;
      popMap.on("error", (e) => {
        if (!failed && e && e.error && /style|Failed to fetch|NetworkError/i.test(String(e.error.message))) {
          failed = true;
          popMap.setStyle({ version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#eef0f2" } }] });
        }
      });
      const others = () => {
        if (popMap.getSource("others")) return;
        popMap.addSource("others", { type: "geojson", data: { type: "FeatureCollection",
          features: R.firms.map((g) => ({ type: "Feature", properties: {}, geometry: { type: "Point", coordinates: [g.x, g.y] } })) } });
        popMap.addLayer({ id: "others", type: "circle", source: "others", paint: { "circle-radius": 3.5, "circle-color": "#7d93a8", "circle-opacity": 0.7, "circle-stroke-color": "#fff", "circle-stroke-width": 1 } });
      };
      popMap.on("load", others);
      popMap.on("style.load", () => { if (failed) others(); });
      popMarker = new maplibregl.Marker({ color: "#c0412f" }).setLngLat(center).addTo(popMap);
    } else {
      popMap.resize();
      popMap.jumpTo({ center, zoom });
      popMarker.setLngLat(center);
    }
  }
  function place(anchor) {
    const W = pop.offsetWidth, H = pop.offsetHeight, vw = window.innerWidth, vh = window.innerHeight;
    const r = anchor ? anchor.getBoundingClientRect() : { left: 20, right: 20, top: 20, bottom: 20 };
    let left = r.right + 12, top = r.top - 10;
    if (left + W > vw - 8) left = Math.max(8, Math.min(r.left, vw - W - 8));
    if (left !== r.right + 12) top = r.bottom + 8 + H > vh - 8 ? r.top - H - 8 : r.bottom + 8;
    top = Math.max(8, Math.min(top, vh - H - 8));
    pop.style.left = `${Math.round(left)}px`;
    pop.style.top = `${Math.round(top)}px`;
  }
  function hidePop() {
    clearTimeout(popTimer);
    if (!pop) return;
    pop.classList.remove("on");
    pop.hidden = true;
    popId = null;
    popAnchor = null;
  }
  function drawComp() {
    const key = compSort.key, dir = compSort.dir;
    const val = (r) => key === "share" ? r.share : key === "ch" ? r.ch : key === "rr" ? r.rr : key === "b" ? r.brand
      : key[0] === "a" && key.length === 2 ? r.f.a[+key[1]] : r.f[key];
    let rows = compRows;
    if (compQuery) rows = rows.filter((r) => `${r.f.n} ${r.f.l} ${r.brand} ${r.f.c} ${r.f.z}`.toLowerCase().includes(compQuery));
    rows = rows.slice().sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir;
    });
    const shown = compShowAll ? rows : rows.slice(0, PAGE);
    const checked = new Set((sel.check || []).map((c) => c.id));
    const tags = (f) => [
      !M.isCompetitor(f) ? ((f.r & 1) ? "online or software provider" : "not a tax preparer (ERO) record") : !M.isActive(f) ? "no 2025 returns" : "",
      f.r & 2 ? "also a transmitter" : "", f.r & 16 ? "also files payroll (reporting agent)" : "",
      f.p ? "ZIP-center location" : "",
    ].filter(Boolean).map((t) => `<span class="tag">${t}</span>`).join("");
    $("comp-table").querySelector("tbody").innerHTML = shown.map(({ f, brand, share, ch, rr }) => `
      <tr id="firm-${f.id}" class="${checked.has(f.id) ? "chk" : ""}${M.isActive(f) ? "" : " inactive"}">
        <th><span class="f-name" tabindex="0" data-id="${f.id}">${esc(f.n)}</span>${f.l ? `<span class="sub">${esc(f.l)}</span>` : ""}${tags(f)}</th>
        <td>${esc(brand || "–")}</td>
        <td>${esc(f.c)}${f.z ? ` · ${esc(f.z)}` : ""}</td>
        <td>${n0(f.a[0])}</td><td><b>${n0(f.a[1])}</b></td><td>${n0(f.a[2])}</td>
        <td>${signed(ch)}</td><td>${pc(share)}</td><td>${pc(rr)}</td>
        <td>${esc((B.sizes[f.s] || "").replace(/^./, (c) => c.toUpperCase()))}</td>
        <td>${[f.cr & 1 ? "CPA" : "", f.cr & 2 ? "EA" : "", f.cr & 4 ? "Atty" : "", f.f94 ? "Payroll" : ""].filter(Boolean).join(", ") || "–"}</td>
        <td>${f.ay || "–"}</td>
      </tr>`).join("");
    $("comp-table").querySelectorAll("th[data-k]").forEach((th) => th.setAttribute("aria-sort", th.dataset.k === key ? (dir > 0 ? "ascending" : "descending") : "none"));
    $("comp-count").textContent = `${fmt.format(shown.length)} of ${fmt.format(rows.length)} records`;
    const more = $("comp-more");
    more.hidden = compShowAll || rows.length <= PAGE;
    more.textContent = `Show all ${fmt.format(rows.length)} records`;
  }

  // ------------------------------------------------------------ 4. growth (3 = client mix, report.js)
  function growth() {
    const firms = R.areaFirms;
    const t = M.providerTotals(firms);
    const allAcc = [0, 1, 2].map((s) => firms.reduce((a, f) => a + f.a[s], 0));
    const c1 = chg(t.acc[1], t.acc[0]), c2 = chg(t.act[1], t.act[0]);
    const usC = chg(B.us.acc[1], B.us.acc[0]);
    const stC = ctx.st ? chg(ctx.st.acc[1], ctx.st.acc[0]) : null;
    const years = []; for (let y = +B.release.slice(0, 4) - 9; y <= +B.release.slice(0, 4); y++) years.push(y);
    const byYear = years.map((y) => R.firms.filter((f) => f.ay === y).length);
    const moved = (v, one) => (v == null ? "could not be compared" : Math.abs(v) < 0.0005 ? (one ? "was unchanged" : "were unchanged") : `${v > 0 ? "rose" : "fell"} ${pc(Math.abs(v))}`);
    const lead = t.acc[0] ? `Accepted returns of active records here ${moved(c1)} from ${B.seasons[0]} to ${B.seasons[1]} (${R.stateAbbr ? `${R.stateAbbr} ${signed(stC)}, ` : ""}US ${signed(usC)}); the number of active records ${moved(c2, true)}.` : "No active records in these seasons.";
    return `<section class="r-sec" id="growth">
      <h2>Is the area growing?</h2>
      <p class="r-lead">${esc(lead)}</p>
      <div class="r-two">
        <div class="r-tablewrap"><table class="r-table r-small">
          <thead><tr><th>Season</th><th>Active records</th><th>Their accepted returns</th><th>All records' accepted returns</th></tr></thead>
          <tbody>${[0, 1, 2].map((s) => `<tr><th>${esc(B.seasons[s])}</th><td>${n0(t.act[s])}</td><td>${n0(t.acc[s])}</td><td>${n0(allAcc[s])}</td></tr>`).join("")}</tbody></table>
          <p class="r-foot">${esc(B.seasons[2])} is a partial season (extensions are filed through October). The extract lists only providers still authorized on ${esc(B.release)}, so earlier seasons miss providers that have since left and growth is overstated; compare with the state and US figures, which share the same bias.</p></div>
        <figure class="r-fig">${columns(years, byYear)}<figcaption>Records in the selection by year the e-file application was submitted (current records only).</figcaption></figure>
      </div>
    </section>`;
  }
  function columns(years, vals) {
    const W = 420, H = 150, base = 120, max = Math.max(1, ...vals), step = W / years.length;
    const bars = vals.map((v, i) => {
      const h = (v / max) * (base - 18), x = i * step + 6;
      return `<rect x="${x.toFixed(1)}" y="${(base - h).toFixed(1)}" width="${(step - 12).toFixed(1)}" height="${h.toFixed(1)}" class="bar"><title>${years[i]}: ${v}</title></rect>
        <text x="${(x + (step - 12) / 2).toFixed(1)}" y="${(base - h - 4).toFixed(1)}" text-anchor="middle" class="bv">${v}</text>
        <text x="${(x + (step - 12) / 2).toFixed(1)}" y="${base + 16}" text-anchor="middle" class="bl">${String(years[i]).slice(2)}</text>`;
    }).join("");
    return `<svg class="r-cols" viewBox="0 0 ${W} ${H}" role="img" aria-label="Records by application year: ${years.map((y, i) => `${y} ${vals[i]}`).join(", ")}"><line x1="0" x2="${W}" y1="${base}" y2="${base}" class="axis"/>${bars}</svg>`;
  }

  // ------------------------------------------------------------ 6. notes
  function notes() {
    return `<section class="r-sec r-notes-sec" id="notes">
      <h2>Notes and sources</h2>
      <ul>
        <li><b>Provider record</b>: one IRS e-file application (EFIN). A practice can hold several; a chain has one per office.</li>
        <li><b>Active record</b>: a tax-preparer (ERO) record with accepted returns in 2025, leaving out online and software providers (software developers and online filers such as Intuit or payroll companies).</li>
        <li><b>Share of the market</b>: a record's accepted returns in 2025 ÷ the accepted returns of every record ${sel.kind === "firms" ? "in the residents' area" : "in the selection"}. Records also file for clients from elsewhere, and residents use providers elsewhere.</li>
        <li><b>Tracts and drawn boxes</b>: IRS publishes no tract figures. ZIP figures are split across tracts ${B.tract_method === "hud" ? "by the HUD-USPS ZIP–tract crosswalk (residential addresses)" : "by population, using the overlap of ZIP areas and tracts"}, then scaled so each county's tracts add up to the county figures.</li>
        <li><b>Limits</b>: the extract covers only providers still authorized on ${esc(B.release)}; SOI counts are rounded to the nearest 10 and items under 20 returns are dropped; about 5% of records are placed at a ZIP-code center rather than a street address.</li>
      </ul>
      <p class="r-foot">Sources: IRS Electronic Filing (ECDS) FOIA extract of ${esc(B.release)}; <a href="https://www.irs.gov/statistics/soi-tax-stats-individual-income-tax-statistics-zip-code-data-soi">IRS SOI individual income tax statistics</a>, county and ZIP code data, tax year ${B.soi_year}; Census ${esc(B.acs)} 5-year estimates; Census 2024 cartographic boundaries${B.tract_method === "hud" ? "; HUD-USPS ZIP Code crosswalk" : ""}.</p>
    </section>`;
  }

  // ------------------------------------------------------------ actions
  function editHref() {
    let co = null;
    if (sel.kind === "county") co = sel.ids[0];
    else if (sel.kind === "tract") co = sel.ids[0].slice(0, 5);
    else if (sel.kind === "zcta") co = (R.zctas && R.zctas[sel.ids[0]] && R.zctas[sel.ids[0]].co) || null;
    else if (sel.kind === "firms") co = R.res.kind === "county" ? R.res.ids[0] : sel.firms[0].co;
    else if (sel.kind === "box") {
      const n = new Map();
      for (const f of R.firms) n.set(f.co, (n.get(f.co) || 0) + 1);
      co = [...n].sort((x, y) => y[1] - x[1])[0]?.[0] || null;
    }
    const s2 = { ...sel }; delete s2.v;
    return "index.html#" + (co ? `area=county:${co}&` : "") + M.encode(s2);
  }
  // The market analysis of the county (or state) the selection is in.
  function marketHref() {
    const m = /area=county:(\d{5})/.exec(editHref());
    return m ? `market.html#area=county:${m[1]}` : R.state ? `market.html#area=state:${R.state}` : "market.html#area=us";
  }
  // Top bar: Back (to the map, with this selection) and the switch to the market analysis.
  function wireActions() {
    $("r-back").href = editHref();
    $("v-market").href = marketHref();
  }
  window.addEventListener("hashchange", () => {
    const s = M.parse(location.hash);
    if (s && M.encode(s) !== M.encode(sel)) location.reload();
  });
  main().catch((err) => {
    $("report").innerHTML = `<section class="r-empty"><h1>Could not build the analysis</h1><p>${esc(err.message)}</p><p><a href="index.html">Back to the map</a></p></section>`;
    console.error(err);
  });
})();
