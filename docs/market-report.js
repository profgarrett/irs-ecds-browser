/* Market analysis (market.html): the US, a state or a county as a market for a tax
   practice. Who lives there, how many returns residents file and with whose help, how the
   area compares with the other counties of its state (or the other states), and how it has
   changed. The firms competing there are on analysis.html.

   Address: market.html#area=county:54061 | #area=state:54 | #area=us
   Data: data/market/trend/ (pipeline/trends.py), data/market/bench.json and
   areas/county.json (pipeline/market.py), and the ACS context files (pipeline/area_stats.py). */
(function () {
  "use strict";
  const M = window.Market, Rp = window.Report;
  const { fmt, esc, n0, pc, money, signed, ordinal } = Rp;
  const $ = (id) => document.getElementById(id);
  const TREND = "data/market/trend";

  const ACS_LABEL = {
    pop: "Population", adults: "Adults 18+ in households", hh: "Households", age: "Median age",
    age65: "Age 65 and over", income: "Median household income", poverty: "Below poverty level",
    unemp: "Unemployment rate", ba: "Bachelor's degree or higher (age 25+)",
    selfemp: "Households with self-employment income", internet: "Households with an internet subscription",
    snap: "Households receiving SNAP", hisp: "Hispanic or Latino", white: "White, not Hispanic",
    black: "Black, not Hispanic", asian: "Asian, not Hispanic", fborn: "Foreign-born",
    lep: "Limited-English households",
  };
  const ACS_GROUPS = [
    ["People", ["pop", "adults", "age", "age65", "fborn"]],
    ["Income and work", ["income", "poverty", "unemp", "selfemp", "snap", "ba"]],
    ["Households", ["hh", "internet", "lep"]],
    ["Race and ethnicity", ["hisp", "white", "black", "asian"]],
  ];

  let B, U, T, A, peers, me, stMe, usMe;
  let peerSort = { key: "pop", dir: -1 };

  // ------------------------------------------------------------ data
  const files = new Map();
  function load(url, build = true) {
    if (!files.has(url)) {
      const p = fetch(url, { cache: "no-cache" }).then((r) => {
        if (!r.ok) throw new Error(`Could not load ${url} (${r.status})`);
        return r.json();
      }).then((d) => {
        if (build && B && d.v !== B.v) throw new Error(M.STALE);
        return d;
      });
      files.set(url, p);
      p.catch(() => files.delete(url));
    }
    return files.get(url);
  }

  function parseArea(hash) {
    const m = /area=(us|state|county|tract):?(\d*)/.exec(hash || "");
    if (!m || m[1] === "us") return { level: "us", id: "US" };
    if (m[1] === "state" && m[2].length >= 2) return { level: "state", id: m[2].slice(0, 2) };
    if ((m[1] === "county" || m[1] === "tract") && m[2].length >= 5) return { level: "county", id: m[2].slice(0, 5) };
    return { level: "us", id: "US" };
  }

  // Comparison measures of one area row (same rules as pipeline/trends.py measures()).
  function measuresOf(X, r) {
    if (!r) return null;
    const fi = (k) => X.soi_fields.indexOf(k);
    const last = r.s[r.s.length - 1], first = r.s.length > 1 ? r.s[0] : null;
    const pl = r.pop ? r.pop[r.pop.length - 1] : null;
    const get = (row, k) => (row ? row[fi(k)] : null);
    const chg = (k) => (first && last && get(first, k) > 0 && get(last, k) != null ? get(last, k) / get(first, k) - 1 : null);
    const n = get(last, "n1") > 0 ? get(last, "n1") : null;
    const p = (k) => r.p[X.p_fields.indexOf(k)];
    const prep = get(last, "prep");
    return {
      pop: pl != null ? pl : r.acs ? r.acs[0] : null, popEst: pl != null,
      popchg: r.pop && r.pop[0] > 0 && pl != null ? pl / r.pop[0] - 1 : null,
      n1chg: chg("n1"), prepchg: chg("prep"), eitcchg: chg("eitc"),
      n1: n, prep, eitc: get(last, "eitc"),
      prep_share: n && prep != null ? prep / n : null,
      eitc_share: n && get(last, "eitc") != null ? get(last, "eitc") / n : null,
      schc_share: n && get(last, "schc") != null ? get(last, "schc") / n : null,
      agi_avg: n && get(last, "agi") != null ? (get(last, "agi") * 1000) / n : null,
      income: r.acs ? r.acs[1] : null,
      per_active: prep >= 100 && p("act1") > 0 ? prep / p("act1") : null,
      accchg: p("acc0") > 0 ? p("acc1") / p("acc0") - 1 : null,
      acc1: p("acc1"), act1: p("act1"),
    };
  }

  // ------------------------------------------------------------ main
  async function main() {
    const area = parseArea(location.hash);
    $("report").innerHTML = `<p class="r-loading"><span class="spinner"></span> Building the market analysis…</p>`;
    B = await M.bench();
    U = await load(`${TREND}/us.json`);
    const st = area.level === "us" ? null : area.id.slice(0, 2);
    T = area.level === "county" ? await load(`${TREND}/${st}.json`) : U;
    const row = T.rows[area.id];
    if (!row) throw new Error(`No figures for ${area.level} ${area.id}.`);
    let soiArr = null;
    if (area.level === "us") soiArr = B.us.s;
    else if (area.level === "state") soiArr = B.states[st] ? B.states[st].s : null;
    else soiArr = ((await M.countyAreas())[area.id] || {}).s || null;
    const [ctxS, ctxC] = await Promise.all([load(`${U.context}/state.json`, false),
      area.level === "county" ? load(`${U.context}/county/${st}.json`, false) : null]);
    A = { ...area, st, row, name: row.n, stRow: st ? U.rows[st] : null, stAbbr: st ? (U.rows[st] || {}).a || "" : "", ctxS, ctxC };
    me = measuresOf(T, row);
    stMe = area.level === "county" ? measuresOf(U, A.stRow) : null;
    usMe = measuresOf(U, U.rows.US);
    const lastSoi = (X, r) => r.s[r.s.length - 1];
    peers = area.level === "county"
      ? Object.keys(T.rows).filter((id) => id.length === 5).map((id) => ({ id, row: T.rows[id], m: measuresOf(T, T.rows[id]) }))
      : Object.keys(U.rows).filter((id) => id !== "US" && id.length === 2 && lastSoi(U, U.rows[id])).map((id) => ({ id, row: U.rows[id], m: measuresOf(U, U.rows[id]) }));
    A.mz = M.measures(M.soiObj(B, soiArr));
    A.stM = area.level === "county" && B.states[st] ? M.measures(M.soiObj(B, B.states[st].s)) : null;
    A.usM = M.measures(M.soiObj(B, B.us.s));
    if (area.level === "us") A.mz = A.usM;
    peerSort = { key: "pop", dir: -1 };
    render();
    document.title = `${A.name} · Market analysis · Tax Practice Research`;
    if (window.ECDSTrack) window.ECDSTrack.reportView("market", { area_level: A.level === "us" ? "nation" : A.level, area_id: A.level === "us" ? "US" : A.id, area_name: A.name });
  }

  function render() {
    const stale = U.v !== B.v ? `<p class="r-stale">${esc(M.STALE)}</p>` : "";
    $("report").innerHTML = `
      ${stale}
      ${head()}
      ${glance()}
      ${compare()}
      ${trends()}
      ${Rp.clientMix({ mz: A.mz, stM: A.stM, usM: A.usM, stAbbr: A.stAbbr, soiYear: B.soi_year, title: "Residents' returns: signs of complex, higher-fee returns" })}
      ${people()}
      ${notes()}`;
    wirePeers();
    wireActions();
    window.scrollTo(0, 0);
  }

  // ------------------------------------------------------------ helpers
  const levelPlural = () => (A.level === "county" ? "counties" : "states");
  const peerWord = () => (A.level === "county" ? `${A.stRow ? A.stRow.n : "state"} counties` : "states");
  const popYears = () => U.pop_years;
  const soiFirst = () => U.soi_years[0], soiLast = () => U.soi_years[U.soi_years.length - 1];
  const hasPop = () => U.pop_years.length > 0;
  const hasSoiTrend = () => U.soi_years.length > 1;
  function cmp(f, k) {
    const parts = [];
    if (stMe) parts.push(`${esc(A.stAbbr || "State")} ${f(stMe[k])}`);
    if (A.level !== "us") parts.push(`US ${f(usMe[k])}`);
    return parts.length ? `<span class="cmp">${parts.join(" · ")}</span>` : "";
  }
  function usPct(k) {
    if (A.level === "us") return null;
    const tbl = U.pct && U.pct[A.level] && U.pct[A.level][k];
    return M.percentile(me[k], tbl);
  }
  // "higher than 62% of all US counties", or the lower side for the bottom half.
  function pctText(p) {
    if (p == null) return "";
    if (p >= 100) return `highest of all US ${levelPlural()}`;
    if (p <= 0) return `lowest of all US ${levelPlural()}`;
    return p >= 50 ? `higher than ${p}% of all US ${levelPlural()}` : `lower than ${100 - p}% of all US ${levelPlural()}`;
  }
  function rankOf(k, v) {
    const vals = peers.map((p) => p.m[k]).filter((x) => x != null && isFinite(x));
    if (v == null || !vals.length) return null;
    return { r: 1 + vals.filter((x) => x > v).length, n: vals.length };
  }
  function areaHref(level, id) { return level === "us" ? "#area=us" : `#area=${level}:${id}`; }

  // ------------------------------------------------------------ head
  function head() {
    const crumbs = [`<a href="${areaHref("us")}">United States</a>`];
    if (A.st && A.stRow) crumbs.push(A.level === "state" ? esc(A.stRow.n) : `<a href="${areaHref("state", A.st)}">${esc(A.stRow.n)}</a>`);
    if (A.level === "county") crumbs.push(esc(A.name.replace(/, [A-Z]{2}$/, "")));
    const src = [
      hasPop() ? `Population: ${esc(U.pop_source)} (July ${popYears()[0]}–${popYears()[popYears().length - 1]})` : `Population: ${esc(U.acs)}`,
      `Residents' returns: IRS SOI tax year${hasSoiTrend() ? `s ${soiFirst()}–${soiLast()}` : ` ${soiLast()}`}`,
      `Tax preparers: IRS e-file (ECDS) extract of ${esc(B.release)}`,
      `Demographics: ${esc(U.acs)}`,
    ];
    return `<section class="r-head">
      <p class="r-kicker">Market analysis</p>
      <nav class="m-crumbs" aria-label="Area">${crumbs.join(" › ")}</nav>
      <h1>${esc(A.name)}</h1>
      <p class="r-dates">${src.join(" · ")}</p>
    </section>`;
  }

  // ------------------------------------------------------------ at a glance
  function glance() {
    const pYear = hasPop() ? popYears()[popYears().length - 1] : null;
    const share = A.level === "county" && stMe && stMe.pop ? `${pc(me.pop / stMe.pop)} of ${esc(A.stRow.n)}` : "";
    const perPct = usPct("per_active");
    const tiles = [
      { n: n0(me.pop), l: "Population", s: (me.popEst ? `Census estimate, July ${pYear}` : `${esc(U.acs)} average`) + (share ? ` · ${share}` : "") },
      { n: signed(me.popchg), l: hasPop() ? `Population change, ${popYears()[0]}–${pYear}` : "Population change", s: hasPop() ? "" : "Population estimates are not in this build.",
        c: hasPop() ? cmp(signed, "popchg") : "", cls: me.popchg > 0 ? "up" : me.popchg < 0 ? "down" : "" },
      { n: n0(me.n1), l: `Residents' tax returns, ${soiLast()}`, s: !hasSoiTrend() ? "" : me.n1chg != null ? `${signed(me.n1chg)} since ${soiFirst()}` : `No IRS figures for this area in ${soiFirst()}`, c: hasSoiTrend() && me.n1chg != null ? cmp(signed, "n1chg") : "" },
      { n: n0(me.prep), l: "Prepared by a paid preparer", s: `${pc(me.prep_share)} of residents' returns`, c: cmp(pc, "prep_share") },
      { n: n0(me.eitc), l: "Claiming the earned income credit (EITC)", s: `${pc(me.eitc_share)} of residents' returns`, c: cmp(pc, "eitc_share") },
      { n: n0(me.acc1), l: `Returns filed by local tax preparers, ${B.seasons[1]}`, s: `${n0(me.act1)} active tax-preparer records · ${signed(me.accchg)} from ${B.seasons[0]}`, c: cmp(signed, "accchg") },
      { n: n0(me.per_active), l: "Paid-prepared returns per active preparer", s: perPct != null ? pctText(perPct).replace(/^./, (c) => c.toUpperCase()) : "", c: cmp(n0, "per_active"), hi: true },
      { n: money(me.income), l: "Median household income", s: esc(U.acs), c: cmp(money, "income") },
    ];
    return `<section class="r-sec" id="glance">
      <h2>At a glance</h2>
      <div class="r-tiles m-tiles">${tiles.map((t) => `<div class="r-tile${t.hi ? " hi" : ""}"><span class="r-n ${t.cls || ""}">${t.n}</span><span class="r-l">${esc(t.l)}</span>${t.s ? `<span class="r-s">${t.s}</span>` : ""}${t.c || ""}</div>`).join("")}</div>
    </section>`;
  }

  // ------------------------------------------------------------ comparisons
  // key, label, format, log scale for the strip
  function measureList() {
    const y0 = hasPop() ? popYears()[0] : 2020, y1 = hasPop() ? popYears()[popYears().length - 1] : "";
    return [
      ["pop", "Population", n0, true],
      ["popchg", `Population change, ${y0}–${y1}`, signed],
      ["n1chg", `Change in residents' returns, ${soiFirst()}–${soiLast()}`, signed],
      ["prep_share", `Paid-prepared share of returns, ${soiLast()}`, pc],
      ["prepchg", `Change in paid-prepared returns, ${soiFirst()}–${soiLast()}`, signed],
      ["eitc_share", `Returns claiming the EITC, ${soiLast()}`, pc],
      ["eitcchg", `Change in EITC claims, ${soiFirst()}–${soiLast()}`, signed],
      ["schc_share", `Self-employed (Schedule C) share, ${soiLast()}`, pc],
      ["agi_avg", `Average income per return (AGI), ${soiLast()}`, money],
      ["income", "Median household income", money],
      ["per_active", "Paid-prepared returns per active preparer", n0],
      ["accchg", `Change in local preparers' returns, ${B.seasons[0]}–${B.seasons[1]}`, signed],
    ].filter(([k]) => peers.some((p) => p.m[k] != null));
  }

  function strip(k, f, log) {
    const vals = peers.map((p) => p.m[k]).filter((v) => v != null && isFinite(v) && (!log || v > 0));
    if (!vals.length || me[k] == null) return "";
    const refs = [];
    if (!log) {
      if (stMe && stMe[k] != null) refs.push([A.stAbbr || "State", stMe[k]]);
      if (usMe[k] != null) refs.push(["US", usMe[k]]);
    }
    const t = (v) => (log ? Math.log10(v) : v);
    // Scale from the 5th to the 95th percentile of the other areas (widened to show this
    // area and the references): a few extreme areas would squash the rest. Values beyond
    // the scale are drawn at its ends.
    const sorted = vals.map(t).sort((a, b) => a - b);
    const q = (f) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(f * (sorted.length - 1))))];
    const keep = [q(0.05), q(0.95), t(me[k]), ...refs.map((r) => t(r[1]))];
    let lo = Math.min(...keep), hi = Math.max(...keep);
    if (hi === lo) { lo -= 1; hi += 1; }
    const W = 400, H = 44, P = 10;
    const x = (v) => P + ((Math.min(hi, Math.max(lo, t(v))) - lo) * (W - 2 * P)) / (hi - lo);
    const ticks = peers.filter((p) => p.m[k] != null && p.id !== A.id && (!log || p.m[k] > 0))
      .map((p) => `<line x1="${x(p.m[k]).toFixed(1)}" x2="${x(p.m[k]).toFixed(1)}" y1="14" y2="30" class="pk"><title>${esc(p.row.n)}: ${esc(f(p.m[k]))}</title></line>`).join("");
    // Reference labels above the line; the second goes below when they would touch.
    const below = refs.length === 2 && Math.abs(x(refs[0][1]) - x(refs[1][1])) < 22;
    const rf = refs.map(([l, v], i) => {
      const bot = below && i === 1;
      return `<g class="rf"><line x1="${x(v).toFixed(1)}" x2="${x(v).toFixed(1)}" y1="${bot ? 12 : 9}" y2="${bot ? 34 : 32}"/><text x="${x(v).toFixed(1)}" y="${bot ? 43 : 7}" text-anchor="middle">${esc(l)}</text><title>${esc(l)}: ${esc(f(v))}</title></g>`;
    }).join("");
    const mk = `<circle cx="${x(me[k]).toFixed(1)}" cy="22" r="6.5" class="mk"><title>${esc(A.name)}: ${esc(f(me[k]))}</title></circle>`;
    const axis = `<line x1="${P}" x2="${W - P}" y1="22" y2="22" class="ax"/>`;
    return `<svg class="m-stripsvg" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(A.name)} ${esc(f(me[k]))} among ${vals.length} ${esc(levelPlural())}">${axis}${ticks}${rf}${mk}</svg>`;
  }

  function compare() {
    if (A.level === "us") {
      return `<section class="r-sec" id="compare">
        <h2>States compared</h2>
        <p class="r-lead">Pick a state to see how it compares with the others, or open it on the map to go down to its counties.</p>
        ${peerTable()}
      </section>`;
    }
    const list = measureList();
    const rows = list.map(([k, label, f, log]) => {
      const rk = rankOf(k, me[k]);
      const p = usPct(k);
      const rkText = rk ? (rk.r <= (rk.n + 1) / 2 ? `${rk.r === 1 ? "Highest" : ordinal(rk.r) + " highest"} of ${rk.n} ${esc(peerWord())}`
        : `${rk.n - rk.r + 1 === 1 ? "Lowest" : ordinal(rk.n - rk.r + 1) + " lowest"} of ${rk.n} ${esc(peerWord())}`) : "";
      const pText = pctText(p);
      return `<div class="m-strip">
        <div class="m-sl"><span class="m-lab">${esc(label)}</span><span class="m-val">${esc(f(me[k]))}</span></div>
        <div class="m-sv">${strip(k, f, log)}</div>
        <div class="m-rank">${rkText}${rkText && pText ? "<br>" : ""}${pText}</div>
      </div>`;
    }).join("");
    const lead = compareLead();
    return `<section class="r-sec" id="compare">
      <h2>How ${esc(A.name.replace(/, [A-Z]{2}$/, ""))} compares</h2>
      <p class="r-lead">${esc(lead)}</p>
      <div class="m-strips">${rows}</div>
      <p class="r-foot">Each line is one of the ${peers.length} ${esc(peerWord())}${A.level === "county" ? "" : " (with DC)"}; the dot is ${esc(A.name)}${A.level === "county" ? `; ${esc(A.stAbbr)} and US mark the state and national figures` : "; US marks the national figure"}. Population is on a log scale; the few most extreme ${levelPlural()} are drawn at the ends of each line.</p>
      <h3 class="m-sub">All ${esc(peerWord())}</h3>
      ${peerTable()}
    </section>`;
  }
  function compareLead() {
    const parts = [];
    const rp = rankOf("pop", me.pop);
    if (rp) parts.push(`${A.name.replace(/, [A-Z]{2}$/, "")} is the ${rp.r === 1 ? "largest" : ordinal(rp.r) + " largest"} of ${rp.n} ${peerWord()} by population`);
    if (me.popchg != null) {
      const p = usPct("popchg");
      const g = p == null ? "" : p <= 0 ? `the lowest growth rate of all US ${levelPlural()}` : p >= 100 ? `the highest growth rate of all US ${levelPlural()}` : `a growth rate ${pctText(p)}`;
      parts.push(`its population ${me.popchg >= 0 ? "grew" : "fell"} ${pc(Math.abs(me.popchg))} since ${popYears()[0]}${g ? ` (${g})` : ""}`);
    }
    const pa = usPct("per_active");
    if (pa != null) parts.push(pa <= 0 ? `it has the fewest paid-prepared returns per active tax preparer of all US ${levelPlural()}`
      : pa >= 100 ? `it has the most paid-prepared returns per active tax preparer of all US ${levelPlural()}`
      : `its paid-prepared returns per active tax preparer are ${pctText(pa)}`);
    if (!parts.length) return "";
    let s = parts[0];
    if (parts.length === 2) s += `, and ${parts[1]}`;
    if (parts.length === 3) s += `; ${parts[1]}, and ${parts[2]}`;
    return s + ".";
  }

  const PEER_COLS = () => [
    ["n", A.level === "county" ? "County" : "State", null],
    ["pop", "Population", n0], ["popchg", hasPop() ? `Change since ${popYears()[0]}` : "Population change", signed],
    ["n1", `Returns ${soiLast()}`, n0], ["prep_share", "Paid share", pc], ["eitc_share", "EITC share", pc],
    ["schc_share", "Schedule C share", pc], ["per_active", "Paid returns per active preparer", n0],
    ["acc1", `Returns filed by local preparers ${B.seasons[1]}`, n0], ["income", "Median household income", money],
  ].filter(([k]) => k === "n" || peers.some((p) => p.m[k] != null));
  function peerTable() {
    const cols = PEER_COLS();
    return `<div class="r-tablewrap m-peerwrap"><table class="r-table m-peers" id="peer-table">
      <thead><tr>${cols.map(([k, l]) => `<th data-k="${k}">${esc(l)}</th>`).join("")}</tr></thead>
      <tbody></tbody></table></div>
      <p class="r-foot">Click a column to sort; click a name for its market analysis.</p>`;
  }
  function drawPeers() {
    const tb = document.querySelector("#peer-table tbody");
    if (!tb) return;
    const cols = PEER_COLS();
    const { key, dir } = peerSort;
    const val = (p) => (key === "n" ? p.row.n : p.m[key]);
    const rows = peers.slice().sort((a, b) => {
      const x = val(a), y = val(b);
      if (x == null && y == null) return 0;
      if (x == null) return 1;
      if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(y) : x - y) * dir;
    });
    const lvl = A.level === "county" ? "county" : "state";
    tb.innerHTML = rows.map((p) => `<tr class="${p.id === A.id ? "chk" : ""}">${cols.map(([k, , f]) => k === "n"
      ? `<th><a href="${areaHref(lvl, p.id)}">${esc(p.row.n.replace(/, [A-Z]{2}$/, ""))}</a></th>`
      : `<td>${f(p.m[k])}</td>`).join("")}</tr>`).join("");
    document.querySelectorAll("#peer-table th[data-k]").forEach((th) => th.setAttribute("aria-sort", th.dataset.k === key ? (dir > 0 ? "ascending" : "descending") : "none"));
  }
  function wirePeers() {
    document.querySelectorAll("#peer-table th[data-k]").forEach((th) => th.addEventListener("click", () => {
      const k = th.dataset.k;
      peerSort = { key: k, dir: peerSort.key === k ? -peerSort.dir : k === "n" ? 1 : -1 };
      drawPeers();
    }));
    drawPeers();
  }

  // ------------------------------------------------------------ trends
  function series(X, r, k) {
    const i = X.soi_fields.indexOf(k);
    return r.s.map((y) => (y && y[i] != null ? y[i] : null));
  }
  function lines(get, opts) {
    const out = [{ name: A.name, short: A.level === "us" ? "US" : A.level === "state" ? A.stAbbr : "Here", values: get(T, A.row), cls: "main" }];
    if (A.level === "county" && A.stRow) out.push({ name: A.stRow.n, short: A.stAbbr, values: get(U, A.stRow), cls: "st" });
    if (A.level !== "us") out.push({ name: "United States", short: "US", values: get(U, U.rows.US), cls: "us" });
    return out;
  }
  const idxFmt = (raw, idx) => `${fmt.format(raw)} (${idx.toFixed(1)} on the index)`;
  function trends() {
    const charts = [];
    if (hasPop()) {
      charts.push(`<figure class="r-fig m-chart"><h4>Population, ${popYears()[0]} = 100</h4>
        ${Rp.lineChart(popYears().map(String), lines((X, r) => r.pop || popYears().map(() => null)), { index: true, valueFormat: idxFmt })}
        <figcaption>July 1 estimates: ${esc(A.level === "us" ? "US" : A.name.replace(/, [A-Z]{2}$/, ""))} ${signed(me.popchg)}${stMe ? `, ${esc(A.stAbbr)} ${signed(stMe.popchg)}` : ""}${A.level !== "us" ? `, US ${signed(usMe.popchg)}` : ""}.</figcaption></figure>`);
    }
    if (hasSoiTrend()) {
      const yrs = U.soi_years.map(String);
      const change = (v) => (v[0] > 0 && v[v.length - 1] != null ? v[v.length - 1] / v[0] - 1 : null);
      for (const [k, title] of [["n1", "Residents' tax returns"], ["prep", "Paid-prepared returns"], ["eitc", "Returns claiming the EITC"], ["schc", "Self-employed (Schedule C) returns"]]) {
        const L = lines((X, r) => series(X, r, k));
        charts.push(`<figure class="r-fig m-chart"><h4>${esc(title)}, ${soiFirst()} = 100</h4>
          ${Rp.lineChart(yrs, L, { index: true, valueFormat: idxFmt })}
          <figcaption>Tax years ${soiFirst()}–${soiLast()}: ${L.map((l) => `${esc(l.short === "Here" ? A.name.replace(/, [A-Z]{2}$/, "") : l.short)} ${signed(change(l.values))}`).join(", ")}.</figcaption></figure>`);
      }
    }
    const lead = trendLead();
    const missing = [];
    if (!hasPop()) missing.push("Population estimates by year");
    if (!hasSoiTrend()) missing.push("IRS figures for earlier tax years");
    return `<section class="r-sec" id="trends">
      <h2>How has it changed?</h2>
      ${lead ? `<p class="r-lead">${esc(lead)}</p>` : ""}
      ${missing.length ? `<p class="r-foot">${esc(missing.join(" and "))} are not in this build of the data.</p>` : ""}
      ${charts.length ? `<div class="m-charts">${charts.join("")}</div>
      <p class="r-foot">Lines show change relative to the first year (= 100), so areas of any size can be compared.${hasSoiTrend() ? " Tax years 2020 and 2021 include many returns filed mainly to claim pandemic stimulus payments, and 2021 a temporary expansion of the earned income credit, so counts for those years run high. A year with no figure means the IRS published none for this area that year (Connecticut used its old counties before the planning regions)." : ""}</p>` : ""}
      ${numbers()}
      <h3 class="m-sub">Tax preparers registered here, by filing season</h3>
      ${seasonTable()}
    </section>`;
  }
  function trendLead() {
    const s = [];
    if (me.popchg != null) s.push(`Population ${me.popchg >= 0 ? "grew" : "fell"} ${pc(Math.abs(me.popchg))} from ${popYears()[0]} to ${popYears()[popYears().length - 1]}${A.level !== "us" ? ` (US ${signed(usMe.popchg)})` : ""}.`);
    if (me.prepchg != null) s.push(`Paid-prepared returns ${me.prepchg >= 0 ? "rose" : "fell"} ${pc(Math.abs(me.prepchg))} from tax year ${soiFirst()} to ${soiLast()}${A.level !== "us" ? ` (US ${signed(usMe.prepchg)})` : ""}, and EITC claims ${me.eitcchg >= 0 ? "rose" : "fell"} ${pc(Math.abs(me.eitcchg))}.`);
    if (me.accchg != null) s.push(`Local tax preparers filed ${pc(Math.abs(me.accchg))} ${me.accchg >= 0 ? "more" : "fewer"} returns in ${B.seasons[1]} than in ${B.seasons[0]}.`);
    return s.join(" ");
  }
  function numbers() {
    const rows = [];
    const i = (k) => T.soi_fields.indexOf(k);
    U.soi_years.forEach((y, j) => {
      const s = A.row.s[j];
      if (!s) { rows.push(`<tr><th>${y}</th><td colspan="7" class="muted">no figures</td></tr>`); return; }
      const n = s[i("n1")];
      rows.push(`<tr><th>${y}</th><td>${n0(n)}</td><td>${n0(s[i("prep")])}</td><td>${pc(n ? s[i("prep")] / n : null)}</td><td>${n0(s[i("eitc")])}</td><td>${n0(s[i("schc")])}</td><td>${n0(s[i("vita")])}</td><td>${money(n ? (s[i("agi")] * 1000) / n : null)}</td></tr>`);
    });
    const pop = hasPop() ? `<div class="r-tablewrap"><table class="r-table r-small m-poptable">
        <thead><tr><th>July 1</th>${popYears().map((y) => `<th>${y}</th>`).join("")}</tr></thead>
        <tbody>${lines((X, r) => r.pop || []).map((l) => `<tr><th>${esc(l.name)}</th>${popYears().map((y, j) => `<td>${n0(l.values[j])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : "";
    return `<details class="m-numbers"><summary>Show the numbers</summary>
      ${pop}
      <div class="r-tablewrap"><table class="r-table r-small">
        <thead><tr><th>Tax year</th><th>Returns</th><th>Paid-prepared</th><th>Paid share</th><th>EITC claims</th><th>Schedule C</th><th>Volunteer-prepared</th><th>Average AGI</th></tr></thead>
        <tbody>${rows.join("")}</tbody></table></div>
      <p class="r-foot">${esc(A.name)}. IRS SOI county data; counts rounded by the IRS.</p>
    </details>`;
  }
  function seasonTable() {
    const p = (r, k) => r.p[U.p_fields.indexOf(k)];
    const row = A.row;
    const chg = (r) => (p(r, "acc0") > 0 ? p(r, "acc1") / p(r, "acc0") - 1 : null);
    return `<div class="r-tablewrap"><table class="r-table r-small">
        <thead><tr><th>Season</th><th>Active tax-preparer records</th><th>Their accepted returns</th><th>All records' accepted returns</th></tr></thead>
        <tbody>${[0, 1, 2].map((s) => `<tr><th>${esc(B.seasons[s])}</th><td>${n0(p(row, "act" + s))}</td><td>${n0(p(row, "acc" + s))}</td><td>${n0(p(row, "all" + s))}</td></tr>`).join("")}</tbody></table></div>
      <p class="r-foot">Change in active preparers' returns, ${esc(B.seasons[0])} to ${esc(B.seasons[1])}: ${signed(chg(row))}${A.level === "county" && A.stRow ? ` (${esc(A.stAbbr)} ${signed(chg(A.stRow))}` : " ("}${A.level !== "us" ? `${A.level === "county" ? ", " : ""}US ${signed(chg(U.rows.US))})` : ")"}. ${esc(B.seasons[2])} is a partial season. The extract lists only providers still authorized on ${esc(B.release)}, so earlier seasons miss providers that have since left and growth is overstated. "All records" includes online and software providers registered here.</p>`;
  }

  // ------------------------------------------------------------ demographics (ACS)
  function acsValues(meta, c) {
    const out = {};
    if (!c || !c.c) return out;
    meta.acs_fields.forEach(([key, kind, unit], i) => {
      const v = c.c[2 * i], m = c.c[2 * i + 1];
      if (v == null) return;
      out[key] = { v: v / unit, m: m == null ? null : m / unit, low: !!((c.cl || 0) & (1 << i)), kind };
    });
    return out;
  }
  function acsText(key, x) {
    if (!x) return "–";
    if (key === "income") return money(x.v);
    if (key === "age") return x.v.toFixed(1);
    if (x.kind === "share") return pc(x.v);
    return n0(x.v);
  }
  function moeText(key, x) {
    if (!x || x.m == null) return "";
    if (key === "income") return `± ${money(x.m)}`;
    if (key === "age") return `± ${x.m.toFixed(1)}`;
    if (x.kind === "share") return `± ${(x.m * 100).toFixed(1)} pts`;
    return `± ${n0(x.m)}`;
  }
  function people() {
    const S = A.ctxS;
    const own = A.level === "us" ? { c: S.us.c } : A.level === "state" ? S.rows[A.st] : A.ctxC && A.ctxC.rows[A.id];
    const cols = [[A.level === "us" ? "US" : "Here", acsValues(S, own)]];
    if (A.level === "county") cols.push([A.stAbbr || "State", acsValues(S, S.rows[A.st])]);
    if (A.level !== "us") cols.push(["US", acsValues(S, { c: S.us.c })]);
    if (!Object.keys(cols[0][1]).length) return "";
    const body = ACS_GROUPS.map(([g, keys]) => `<tr class="grp"><th colspan="${cols.length + 1}">${esc(g)}</th></tr>` + keys.map((k) => `<tr><th>${esc(ACS_LABEL[k])}</th>${cols.map(([, v], i) => {
      const x = v[k];
      return `<td${x && x.m != null ? ` title="${esc(moeText(k, x))}"` : ""}>${i === 0 ? "<b>" : ""}${acsText(k, x)}${x && x.low ? "<sup>*</sup>" : ""}${i === 0 ? "</b>" : ""}</td>`;
    }).join("")}</tr>`).join("")).join("");
    return `<section class="r-sec" id="people">
      <h2>Who lives here</h2>
      <div class="r-tablewrap"><table class="r-table r-small m-acs">
        <thead><tr><th></th>${cols.map(([l]) => `<th>${esc(l)}</th>`).join("")}</tr></thead>
        <tbody>${body}</tbody></table></div>
      <p class="r-foot">${esc(U.acs)} 5-year estimates (an average over the five years). Hover a figure for its 90% margin of error; * = low reliability (coefficient of variation above 30%).</p>
    </section>`;
  }

  // ------------------------------------------------------------ notes
  function notes() {
    return `<section class="r-sec r-notes-sec" id="notes">
      <h2>Notes and sources</h2>
      <ul>
        <li><b>Population</b>: ${hasPop() ? `${esc(U.pop_source)}, July 1 of each year; change is from July ${popYears()[0]}.` : `${esc(U.acs)} 5-year estimates.`} Median household income and the demographics are ${esc(U.acs)} 5-year estimates.</li>
        <li><b>Residents' returns</b>: IRS SOI individual income tax statistics by county, tax years ${hasSoiTrend() ? `${soiFirst()}–${soiLast()}` : soiLast()}, counted by the county on the return. Paid-prepared = returns with a paid preparer's signature.</li>
        <li><b>Returns filed by local tax preparers</b>: accepted returns, in the ${esc(B.seasons[1])} filing season, of active tax-preparer (ERO) records registered in the area, leaving out online and software providers. Preparers also file for clients from elsewhere, and residents use preparers elsewhere.</li>
        <li><b>Paid-prepared returns per active preparer</b>: residents' paid-prepared returns (tax year ${B.soi_year}) ÷ tax-preparer records with accepted returns in ${esc(B.seasons[1])}.</li>
        <li><b>Comparisons</b>: ranks are among the ${A.level === "us" ? "states" : esc(peerWord())}; US percentiles among all ${A.level === "state" ? "states and DC" : "US counties"} with figures.</li>
      </ul>
      <p class="r-foot">Sources: ${hasPop() ? `<a href="https://www.census.gov/data/tables/time-series/demo/popest/2020s-counties-total.html">Census population estimates</a>; ` : ""}<a href="https://www.irs.gov/statistics/soi-tax-stats-county-data">IRS SOI county data</a>; IRS Electronic Filing (ECDS) FOIA extract of ${esc(B.release)}; Census ${esc(U.acs)} 5-year estimates.</p>
    </section>`;
  }

  // ------------------------------------------------------------ actions
  // Top bar: Back (to the map, at this area) and the switch to the competitive analysis,
  // which needs a county.
  function wireActions() {
    $("r-back").href = "index.html" + (A.level === "us" ? "" : `#area=${A.level}:${A.id}`);
    const comp = $("v-comp");
    if (A.level === "county") {
      comp.href = "analysis.html#" + M.encode({ kind: "county", ids: [A.id], v: B.v });
      comp.removeAttribute("aria-disabled"); comp.removeAttribute("title");
    } else {
      comp.removeAttribute("href");
      comp.setAttribute("aria-disabled", "true");
      comp.title = "Open a county to see its competitive analysis";
    }
  }
  window.addEventListener("beforeprint", () => document.querySelectorAll("details.m-numbers").forEach((d) => { d.open = true; }));
  function run() {
    main().catch((err) => {
      $("report").innerHTML = `<section class="r-empty"><h1>Could not build the market analysis</h1><p>${esc(err.message)}</p><p><a href="index.html">Back to the map</a></p></section>`;
      console.error(err);
    });
  }
  window.addEventListener("hashchange", run);
  run();
})();
