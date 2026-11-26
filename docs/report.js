/* Shared by the two report pages: the competitive analysis (analysis.js) and the market
   analysis (market-report.js). Formatting helpers, the client-mix section, small SVG charts
   and the "Subscribe for updates" panel in the top bar. */
(function () {
  "use strict";
  const fmt = new Intl.NumberFormat("en-US");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const n0 = (v) => (v == null || !isFinite(v) ? "–" : fmt.format(Math.round(v)));
  const pc = (v, d = 1) => (v == null || !isFinite(v) ? "–" : (v * 100).toFixed(d) + "%");
  const money = (v) => (v == null || !isFinite(v) ? "–" : "$" + fmt.format(Math.round(v)));
  const signed = (v, d = 1) => (v == null || !isFinite(v) ? "–" : (v > 0 ? "+" : v < 0 ? "−" : "") + (Math.abs(v) * 100).toFixed(d) + "%");
  const ordinal = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };

  // ------------------------------------------------------------ client mix (IRS SOI shares)
  // mz, stM, usM: Market.measures() of the area, its state and the US.
  function clientMix(o) {
    const { mz, stM, usM, stAbbr, soiYear, estimated, title } = o;
    const head = `<h2>${esc(title || "Client mix: signs of complex, higher-fee returns")}</h2>`;
    if (!mz) return `<section class="r-sec" id="mix">${head}<p class="r-lead">No IRS figures for the residents of this area.</p></section>`;
    const rows = [
      ["Paid-prepared", "prep_share"], ["Schedule C (self-employed)", "schc_share"], ["Self-employment tax", "se_share"],
      ["Partnership or S-corp income", "pship_share"], ["Farm (Schedule F)", "farm_share"], ["Itemized deductions", "itemized_share"],
      ["Earned income credit", "eitc_share"], ["Taxpayer 60 or older", "elderly_share"], ["Refund anticipation check", "rac_share"],
      ["Volunteer-prepared (VITA, TCE)", "vita_share"], ["Self-prepared with software (estimate)", "switch_share"], ["Hand-prepared on paper (estimate)", "hand_share"],
    ];
    const bar = (here, us) => {
      if (here == null || !us || mz === usM) return "";
      const d = Math.max(-1, Math.min(1, here / us - 1));
      const w = Math.abs(d) * 50;
      return `<span class="dv"><span class="dv-mid"></span><span class="dv-bar ${d >= 0 ? "pos" : "neg"}" style="${d >= 0 ? "left:50%" : "right:50%"};width:${w.toFixed(1)}%"></span></span>`;
    };
    const lines = [];
    if (mz !== usM) {
      const cx = mz.schc_share / usM.schc_share;
      lines.push(`Schedule C returns are ${cx >= 1 ? cx.toFixed(1) + "×" : pc(cx, 0) + " of"} the US rate${mz.farm_share > 1.5 * usM.farm_share ? `, and farm returns are ${(mz.farm_share / usM.farm_share).toFixed(1)}× the US rate` : ""}.`);
      if (mz.switch_share > usM.switch_share && mz.agi_avg < usM.agi_avg) lines.push("Many residents prepare their own returns with software, but average income is below the US: many of these are likely simple returns.");
      else if (mz.switch_share > usM.switch_share) lines.push("More residents than usual prepare their own returns with software: a pool of possible new clients.");
    } else {
      lines.push(`${pc(mz.prep_share, 0)} of US returns had a paid preparer; ${pc(mz.schc_share, 0)} reported self-employment (Schedule C) income.`);
    }
    const cols = mz === usM ? ["US"] : stM && stM !== mz ? ["Here", stAbbr || "State", "US"] : ["Here", "US"];
    const vals = (k) => (mz === usM ? [mz[k]] : stM && stM !== mz ? [mz[k], stM[k], usM[k]] : [mz[k], usM[k]]);
    const fmtRow = (l, k, f) => `<tr><th>${l}</th>${vals(k).map((v, i) => `<td>${i === 0 ? `<b>${f(v)}</b>` : f(v)}</td>`).join("")}${mz === usM ? "" : `<td>${bar(mz[k], usM[k])}</td>`}</tr>`;
    return `<section class="r-sec" id="mix">
      ${head}
      <p class="r-lead">${esc(lines.join(" "))}</p>
      <div class="r-tablewrap"><table class="r-table r-mix">
        <thead><tr><th>Share of residents' returns</th>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}${mz === usM ? "" : `<th class="dvh">Here vs US <small>(−100% … +100%)</small></th>`}</tr></thead>
        <tbody>${rows.map(([l, k]) => fmtRow(l, k, pc)).join("")}
          ${fmtRow("Average Schedule C income", "schc_avg", money)}
          ${fmtRow("Average adjusted gross income", "agi_avg", money)}
        </tbody></table></div>
      <p class="r-foot">IRS SOI, tax year ${soiYear}, by the ZIP code or county on the return${estimated ? "; tract figures estimated from ZIP data" : ""}. Self-prepared with software = e-filed plus computer-prepared paper returns, minus paid and volunteer returns; it assumes nearly all paid and volunteer returns are e-filed or prepared with software.${mz.switch_neg ? " Here the estimate came out below zero and is shown as 0." : ""}</p>
    </section>`;
  }

  // ------------------------------------------------------------ line chart (inline SVG)
  // series: [{ name, values: [..], cls }] over labels; null values leave gaps.
  // opts: { index: true } plots each series as 100 × value / its first value.
  function lineChart(labels, series, opts = {}) {
    const W = opts.width || 420, H = opts.height || 190, L = 44, R = 64, T = 12, B = 26;
    const data = series.map((s) => {
      const base = s.values.find((v) => v != null && v > 0);
      return { ...s, pts: s.values.map((v) => (v == null ? null : opts.index ? (base ? (100 * v) / base : null) : v)) };
    });
    const all = data.flatMap((s) => s.pts).filter((v) => v != null);
    if (!all.length) return `<p class="r-foot">No figures.</p>`;
    let lo = Math.min(...all), hi = Math.max(...all);
    if (opts.zero) lo = Math.min(0, lo);
    if (hi === lo) { hi += 1; lo -= 1; }
    const pad = (hi - lo) * 0.12;
    lo -= opts.zero ? 0 : pad; hi += pad;
    const ticks = niceTicks(lo, hi, 4);
    lo = Math.min(lo, ticks[0]); hi = Math.max(hi, ticks[ticks.length - 1]);
    const x = (i) => L + (labels.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (labels.length - 1));
    const y = (v) => T + ((hi - v) * (H - T - B)) / (hi - lo);
    const dec = ticks.length > 1 && Math.abs((ticks[1] - ticks[0]) % 1) > 1e-9 ? 1 : 0;
    const tf = opts.tickFormat || ((v) => (opts.index ? v.toFixed(dec) : compactNum(v)));
    const grid = ticks.map((t) => `<line x1="${L}" x2="${W - R + 8}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" class="gl"/><text x="${L - 6}" y="${(y(t) + 3.5).toFixed(1)}" text-anchor="end" class="tk">${esc(tf(t))}</text>`).join("");
    const base = opts.index ? `<line x1="${L}" x2="${W - R + 8}" y1="${y(100).toFixed(1)}" y2="${y(100).toFixed(1)}" class="gl base"/>` : "";
    const xl = labels.map((l, i) => `<text x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="middle" class="tk">${esc(l)}</text>`).join("");
    const lastY = [];
    const lines = data.map((s) => {
      let d = "", pen = false;
      s.pts.forEach((v, i) => {
        if (v == null) { pen = false; return; }
        d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true;
      });
      const dots = s.pts.map((v, i) => (v == null ? "" : `<circle cx="${x(i).toFixed(1)}" cy="${y(v).toFixed(1)}" r="${s.cls === "main" ? 3.2 : 2.2}"><title>${esc(s.name)}, ${esc(labels[i])}: ${esc(opts.valueFormat ? opts.valueFormat(s.values[i], v) : fmt.format(s.values[i]))}</title></circle>`)).join("");
      const li = s.pts.map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0).pop();
      let lab = "";
      if (li != null && li >= 0 && opts.labels !== false) {
        let ly = y(s.pts[li]);
        for (const o of lastY) if (Math.abs(o - ly) < 12) ly = o + (ly >= o ? 12 : -12);
        lastY.push(ly);
        lab = `<text x="${(x(li) + 7).toFixed(1)}" y="${(ly + 4).toFixed(1)}" class="sl">${esc(s.short || s.name)}</text>`;
      }
      return `<g class="ln ${s.cls || ""}"><path d="${d}"/>${dots}${lab}</g>`;
    }).join("");
    const aria = opts.aria || series.map((s) => `${s.name}: ${s.values.map((v, i) => `${labels[i]} ${v == null ? "n/a" : fmt.format(v)}`).join(", ")}`).join("; ");
    return `<svg class="r-line" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(aria)}">${grid}${base}${xl}${lines}</svg>`;
  }
  function niceTicks(lo, hi, n) {
    const span = hi - lo, raw = span / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) || 10 * mag;
    const out = [];
    for (let t = Math.ceil(lo / step) * step; t <= hi + 1e-9; t += step) out.push(+t.toFixed(10));
    return out;
  }
  const compactFmt = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
  const compactNum = (v) => compactFmt.format(v);

  // ------------------------------------------------------------ "Subscribe for updates"
  // The button in the top bar opens the MailerLite sign-up form below it (the form is drawn
  // into .ml-embedded by MailerLite's script, loaded in the page head).
  (function subscribe() {
    const btn = document.getElementById("r-sub"), panel = document.getElementById("r-subpanel");
    if (!btn || !panel) return;
    const set = (open) => { panel.hidden = !open; btn.setAttribute("aria-expanded", String(open)); };
    const close = () => { if (!panel.hidden) { set(false); btn.focus(); } };
    btn.addEventListener("click", () => set(panel.hidden));
    panel.querySelector(".r-subclose").addEventListener("click", close);
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    document.addEventListener("click", (e) => { if (!panel.hidden && !panel.contains(e.target) && !btn.contains(e.target)) set(false); });
  })();

  window.Report = { fmt, esc, n0, pc, money, signed, ordinal, clientMix, lineChart, compactNum };
})();
