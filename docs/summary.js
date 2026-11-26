/* Left panel: a short summary of the area on the map (the US, a state or a county) and the
   link to its market analysis (market.html). Data: docs/data/market/trend/ (pipeline/trends.py).
   Called by app.js after every move (window.ECDSSummary.show). */
(function () {
  "use strict";
  const api = window.ECDS;
  if (!api) return;
  const { esc, fmt } = api;
  const $ = (id) => document.getElementById(id);
  const BASE = "data/market/trend";
  const files = new Map();
  const n0 = (v) => (v == null || !isFinite(v) ? "–" : fmt.format(Math.round(v)));
  // Rounded for the tiles: 105,822 -> 106K, 1,792,147 -> 1.79M (the exact figure on hover).
  const round3 = new Intl.NumberFormat("en-US", { notation: "compact", maximumSignificantDigits: 3 });
  const nr = (v) => (v == null || !isFinite(v) ? "–" : round3.format(Math.round(v)));
  const signed = (v) => (v == null || !isFinite(v) ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + (Math.abs(v) * 100).toFixed(1) + "%");
  const pc = (v) => (v == null || !isFinite(v) ? "–" : (v * 100).toFixed(1) + "%");

  function load(name) {
    if (!files.has(name)) {
      const p = api.getJSON(`${BASE}/${name}.json`).then((d) => {
        const D = api.data();
        if (D && d.v !== D.v) throw new Error(api.STALE);
        return d;
      });
      files.set(name, p);
      p.catch(() => files.delete(name));
    }
    return files.get(name);
  }

  // Values for one area row of a trend file.
  function values(T, r) {
    if (!r) return null;
    const pop = r.pop && r.pop[r.pop.length - 1] != null ? r.pop[r.pop.length - 1] : r.acs ? r.acs[0] : null;
    const popYear = r.pop && r.pop[r.pop.length - 1] != null ? T.pop_years[T.pop_years.length - 1] : null;
    const growth = r.pop && r.pop[0] > 0 && r.pop[r.pop.length - 1] != null ? r.pop[r.pop.length - 1] / r.pop[0] - 1 : null;
    const last = r.s[r.s.length - 1];
    const f = (k) => (last ? last[T.soi_fields.indexOf(k)] : null);
    const p = (k) => r.p[T.p_fields.indexOf(k)];
    return { pop, popYear, growth, n1: f("n1"), eitc: f("eitc"), acc: p("acc1"), act: p("act1") };
  }

  function href(V) {
    const area = V.level === "nation" ? "us" : `${V.level}:${V[V.level]}`;
    return `market.html#area=${area}`;
  }

  let seq = 0;
  async function show(V) {
    const my = ++seq;
    const box = $("area-summary"), go = $("market-go");
    go.href = href(V);
    go.textContent = V.level === "nation" ? "Market analysis: United States" : `Market analysis: ${api.placeName(V.level).replace(/, [A-Z]{2}$/, "")}`;
    let T, U, row, st = null, us;
    try {
      U = await load("us");
      us = U.rows.US;
      if (V.level === "nation") { T = U; row = us; }
      else if (V.level === "state") { T = U; row = U.rows[V.state]; }
      else { T = await load(V.state); row = T.rows[V.county]; }
      if (V.level !== "nation") st = U.rows[V.state];
    } catch (err) {
      if (my === seq) box.innerHTML = `<p class="muted">${esc(err.message)}</p>`;
      return;
    }
    if (my !== seq) return;
    if (!row) { box.innerHTML = `<p class="muted">No figures for this area.</p>`; return; }
    const v = values(T, row), vs = V.level === "county" ? values(U, st) : null, vu = values(U, us);
    const D = api.data();
    const season = D ? +D.release.slice(0, 4) - 1 : "";
    const cmp = [vs && V.level === "county" ? `${esc(D ? (D.states[D.stateIdx.get(V.state)] || "State") : "State")} ${signed(vs.growth)}` : "",
                 V.level !== "nation" ? `US ${signed(vu.growth)}` : ""].filter(Boolean).join(" · ");
    const soiYear = T.soi_years[T.soi_years.length - 1];
    const tiles = [
      { n: nr(v.pop), exact: v.pop, l: "Population", s: v.popYear ? `Census estimate, July ${v.popYear}` : `${T.acs} average` },
      { n: signed(v.growth), l: `Growth since ${T.pop_years[0] || 2020}`, s: v.growth == null ? "Population estimates not loaded" : cmp || "Change in population",
        cls: v.growth > 0 ? "up" : v.growth < 0 ? "down" : "" },
      { n: nr(v.acc), exact: v.acc, l: `Returns filed by local tax preparers, ${season}`, s: `${nr(v.act)} active preparer record${v.act === 1 ? "" : "s"}` },
      { n: nr(v.eitc), exact: v.eitc, l: `Returns claiming the EITC, ${soiYear}`, s: v.n1 ? `${pc(v.eitc / v.n1)} of residents' ${nr(v.n1)} returns` : "" },
    ];
    box.innerHTML = `<div class="a-tiles">${tiles.map((t) => `<div class="a-tile"><span class="a-n ${t.cls || ""}"${t.exact != null && isFinite(t.exact) ? ` title="${n0(t.exact)}"` : ""}>${t.n}</span><span class="a-l">${esc(t.l)}</span>${t.s ? `<span class="a-s">${t.s}</span>` : ""}</div>`).join("")}</div>`;
  }

  window.ECDSSummary = { show, load };
})();
