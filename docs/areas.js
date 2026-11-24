/* Area profile panel: provider statistics, residents (ACS) and their tax returns (IRS SOI)
   for the United States, a state or a county. Opened by app.js (window.ECDSProfile.show);
   data: data/areas/ (rebuilt with the map data) and context/<acs-soi>/ (see pipeline/area_stats.py). */
(function () {
  "use strict";
  const api = window.ECDS;
  if (!api) return;
  const { esc, fmt } = api;
  const $ = (id) => document.getElementById(id);
  const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });

  const LEVELS = ["state", "county", "zcta", "tract"];
  const LEVEL_NAME = { us: "Country", state: "State", county: "County", zcta: "ZIP area", tract: "Census tract" };
  const LEVEL_PLURAL = { state: "states", county: "counties", zcta: "ZIP areas", tract: "census tracts" };
  const ROLE_LABEL = { ero: "ERO", transmitter: "Transmitter", "software developer": "Software developer",
    isp: "Online provider (ISP)", "reporting agent": "Reporting agent", "online filer": "Online filer",
    "large taxpayer": "Large taxpayer" };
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

  // ------------------------------------------------------------------ data for one area
  async function record(level, id) {
    const A = api.areas();
    if (level === "us") return { p: A.meta.us, c: A.ctxMeta.us };
    if (level === "state") return { p: A.meta.rows[id], c: A.ctxMeta.rows[id] };
    const pre = id.slice(0, 2);
    const [P, C] = await Promise.all([api.fetchJSON(`data/areas/${level}/${pre}.json`, true),
                                      api.fetchJSON(`${A.meta.context}/${level}/${pre}.json`)]);
    return { p: P.rows[id], c: C.rows[id] };
  }

  // Columns to compare with: tract -> county, US; county/ZIP area -> state, US; state -> US.
  function comparisons(level, id) {
    const A = api.areas();
    if (level === "us") return [];
    if (level === "state") return [["us", "US", "US"]];
    const st = level === "zcta" ? A.zctaById.get(id)?.home : id.slice(0, 2);
    const stAbbr = A.stateById.get(st)?.abbr || "State";
    if (level === "tract") return [["county", id.slice(0, 5), "County"], ["us", "US", "US"]];
    return st ? [["state", st, stAbbr], ["us", "US", "US"]] : [["us", "US", "US"]];
  }

  function breadcrumbs(level, id) {
    const A = api.areas();
    const out = [["us", "US", "United States"]];
    if (level === "us") return out;
    const st = level === "zcta" ? A.zctaById.get(id)?.home : id.slice(0, 2);
    if (st && A.stateById.has(st)) out.push(["state", st, A.stateById.get(st).name]);
    if (level === "tract") out.push(["county", id.slice(0, 5), A.countyById.get(id.slice(0, 5))?.name || id.slice(0, 5)]);
    return out;
  }

  // ------------------------------------------------------------------ formatting
  const ordinal = (n) => { const s = ["th", "st", "nd", "rd"], v = n % 100; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  const share = (v, d = 1) => (v == null || !isFinite(v) ? "–" : (v * 100).toFixed(d) + "%");
  const money = (v) => (v == null ? "–" : "$" + fmt.format(Math.round(v)));
  const n0 = (v) => (v == null ? "–" : fmt.format(Math.round(v)));

  function pfields(p) {
    const A = api.areas();
    if (!p) return null;
    const o = {};
    A.meta.p_fields.forEach((f, i) => { o[f] = p.p[i]; });
    return o;
  }

  function acsValues(c) {
    const A = api.areas();
    const out = {};
    if (!c || !c.c) return out;
    A.ctxMeta.acs_fields.forEach(([key, kind, unit], i) => {
      const v = c.c[2 * i], m = c.c[2 * i + 1];
      if (v == null) return;
      out[key] = { v: v / unit, m: m == null ? null : m / unit, low: !!((c.cl || 0) & (1 << i)), kind };
    });
    return out;
  }
  function soiValues(c) {
    const A = api.areas();
    if (!c || !c.s) return null;
    const o = {};
    A.ctxMeta.soi_fields.forEach((f, i) => { o[f] = c.s[i]; });
    o.sp = c.sp;
    return o;
  }
  function acsText(key, x) {
    if (!x) return "–";
    const kind = x.kind;
    if (key === "income") return money(x.v);
    if (key === "age") return x.v.toFixed(1);
    if (kind === "share") return share(x.v);
    return n0(x.v);
  }
  function moeText(key, x) {
    if (!x || x.m == null) return "";
    if (key === "income") return `± ${money(x.m)}`;
    if (key === "age") return `± ${x.m.toFixed(1)}`;
    if (x.kind === "share") return `± ${(x.m * 100).toFixed(1)} pts`;
    return `± ${n0(x.m)}`;
  }

  // ------------------------------------------------------------------ charts (inline SVG)
  function sizeBar(p) {
    const A = api.areas();
    const vals = [p.sz0, p.sz1, p.sz2, p.sz3];
    const total = vals.reduce((a, b) => a + b, 0) || 1;
    const W = 300, gap = 2;
    const nz = vals.filter((v) => v > 0).length;
    const avail = W - gap * Math.max(0, nz - 1);
    let x = 0;
    const segs = vals.map((v, i) => {
      if (!v) return "";
      const w = Math.max(2, (v / total) * avail);
      const r = `<rect x="${x.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="8" rx="4" fill="${api.SIZE_COLORS[i]}"><title>${esc(api.SIZE_LABELS[A.meta.sizes[i]])}: ${fmt.format(v)} (${share(v / total, 0)})</title></rect>`;
      x += w + gap;
      return r;
    }).join("");
    const legend = vals.map((v, i) => `<span class="lg"><span class="dot" style="background:${api.SIZE_COLORS[i]}"></span>${esc(api.SIZE_LABELS[A.meta.sizes[i]])} <b>${fmt.format(v)}</b></span>`).join("");
    return `<svg class="segbar" viewBox="0 0 ${W} 8" preserveAspectRatio="none" role="img" aria-label="Records by firm size">${segs}</svg><div class="legend">${legend}</div>`;
  }

  function seasonTable(p) {
    const A = api.areas();
    const S = A.meta.seasons;
    const maxT = Math.max(p.t0, p.t1, p.t2, 1);
    const rows = [0, 1, 2].map((i) => {
      const t = p["t" + i], j = p["j" + i];
      const w = Math.max(t ? 2 : 0, Math.round((t / maxT) * 56));
      return `<tr><th scope="row">${esc(S[i])}</th><td>${fmt.format(p["f" + i])}</td>
        <td class="barcell"><span class="ibar" style="width:${w}px"></span><span>${compact.format(t)}</span></td>
        <td>${t ? share(j / t) : "–"}</td></tr>`;
    }).join("");
    return `<table class="tbl seasons"><thead><tr><th>Season</th><th>Filing records</th><th>Returns transmitted</th><th>Rejection rate</th></tr></thead><tbody>${rows}</tbody></table>`;
  }

  function appChart(p) {
    const A = api.areas();
    const years = A.meta.app_years;
    const vals = years.map((y) => p["y" + y] || 0);
    const max = Math.max(...vals, 1);
    const W = 300, H = 64, base = 50, bw = Math.min(18, (W / years.length) - 6);
    const step = W / years.length;
    const bars = vals.map((v, i) => {
      const h = Math.max(v ? 2 : 0, (v / max) * (base - 6));
      const x = i * step + (step - bw) / 2, y = base - h;
      const r = Math.min(4, h / 2, bw / 2);
      const path = h ? `M${x},${base} v${-(h - r)} q0,${-r} ${r},${-r} h${bw - 2 * r} q${r},0 ${r},${r} v${h - r} z` : "";
      return `<g class="col"><rect x="${i * step}" y="0" width="${step}" height="${base}" fill="transparent"><title>${years[i]}: ${fmt.format(v)}</title></rect>${path ? `<path d="${path}" />` : ""}</g>`;
    }).join("");
    const iMax = vals.indexOf(Math.max(...vals));
    const label = max > 0 ? `<text x="${iMax * step + step / 2}" y="${base - Math.max(2, (vals[iMax] / max) * (base - 6)) - 3}" text-anchor="middle" class="val">${fmt.format(vals[iMax])}</text>` : "";
    return `<svg class="cols" viewBox="0 0 ${W} ${H}" role="img" aria-label="Applications submitted per year: ${years.map((y, i) => `${y} ${vals[i]}`).join(", ")}">
      <line x1="0" x2="${W}" y1="${base}" y2="${base}" class="axis"/>${bars}${label}
      <text x="${step / 2}" y="${H - 2}" text-anchor="middle" class="tick">${years[0]}</text>
      <text x="${W - step / 2}" y="${H - 2}" text-anchor="middle" class="tick">${years[years.length - 1]}</text></svg>`;
  }

  // ------------------------------------------------------------------ profile
  function showProfile(html) {
    const box = $("profile");
    box.hidden = false;
    document.body.classList.add("has-profile");
    $("profile-body").innerHTML = html;
  }

  let seqNo = 0;
  async function show(level, id) {
    const seq = ++seqNo;
    showProfile(`<p class="note">Loading…</p>`);
    try {
      await api.loadAreas();
      if (seq === seqNo) await renderProfile(seq, level, id);
    } catch (err) {
      if (seq === seqNo) showProfile(`<p class="note">${esc(err.message)}</p>`);
    }
  }
  function hide() {
    seqNo++;
    $("profile").hidden = true;
    document.body.classList.remove("has-profile");
  }

  async function renderProfile(seq, level, id) {
    const A = api.areas();
    const comps = comparisons(level, id);
    const [own, ...others] = await Promise.all([record(level, id), ...comps.map(([l, i]) => record(l, i))]);
    if (seq !== seqNo) return;
    const name = own.c?.n || (level === "us" ? "United States" : id);
    const P = pfields(own.p);
    const acs = acsValues(own.c), soi = soiValues(own.c);
    const cmp = others.map((r, i) => ({ label: comps[i][2], level: comps[i][0], p: pfields(r.p), x: r.p?.x || {},
                                         acs: acsValues(r.c), soi: soiValues(r.c) }));
    const x = own.p?.x || {};
    const crumbs = breadcrumbs(level, id).map(([l, i, n]) => `<a href="#area=${l === "us" ? "us" : `${l}:${i}`}" data-l="${l}" data-i="${i}">${esc(n)}</a>`).join(" › ");
    const S = A.meta.seasons;
    const csv = [["section", "measure", name, ...cmp.map((c) => c.label)]];
    const row = (sec, label, own, others) => csv.push([sec, label, own, ...others]);

    let h = `<div class="crumbs">${crumbs}</div>
      <div class="p-head"><span class="lvl">${esc(LEVEL_NAME[level])}</span><h2>${esc(name)}</h2></div>`;

    // Providers ---------------------------------------------------------
    h += `<section><h3>E-file providers <small>IRS extract of ${esc(A.meta.release)}</small></h3>`;
    if (!P) {
      h += `<p class="empty">No ERO application records are registered here.</p>`;
    } else {
      h += `<div class="tiles">
        <div class="tile"><span class="t-num">${fmt.format(P.rec)}</span><span class="t-lab">application records</span></div>
        <div class="tile"><span class="t-num">${fmt.format(P.f2)}</span><span class="t-lab">filed returns in ${esc(S[2])}</span></div>
        <div class="tile"><span class="t-num">${compact.format(P.t2)}</span><span class="t-lab">returns transmitted, ${esc(S[2])}</span></div>
      </div>`;
      row("Providers", "ERO application records", P.rec, cmp.map((c) => c.p?.rec ?? ""));
      row("Providers", `Records that filed returns, ${S[2]}`, P.f2, cmp.map((c) => c.p?.f2 ?? ""));
    }
    if (x.k != null || cmp.some((c) => c.x.k != null)) {
      const pctText = x.kp != null ? `${ordinal(x.kp)} percentile among US ${LEVEL_PLURAL[level]}${level === "tract" || level === "zcta" ? " with 500+ adults" : ""}` : "";
      h += `<div class="kv"><div><b>${x.k != null ? x.k.toFixed(1) : "0"}</b> filing records per 10,000 adults${pctText ? ` <span class="muted">· ${pctText}</span>` : ""}</div>
        <div class="muted">${cmp.map((c) => `${esc(c.label)} ${c.x.k != null ? c.x.k.toFixed(1) : "–"}`).join(" · ")}</div></div>`;
      row("Providers", "Filing records per 10,000 adults", x.k ?? 0, cmp.map((c) => c.x.k ?? ""));
    }
    if (P) {
      h += `<h4>Firm size <small>returns transmitted in ${esc(S[2])}</small></h4>${sizeBar(P)}`;
      const cr = [["Lists a CPA", P.cpa, "cpa"], ["Lists an enrolled agent", P.ea, "ea"],
                  ["Lists an attorney", P.atty, "atty"], ["No CPA, EA or attorney listed", P.nocred, "nocred"]];
      h += `<h4>Credentials of listed partners</h4><table class="tbl two">${cr.map(([l, v]) =>
        `<tr><th scope="row">${l}</th><td>${fmt.format(v)}</td><td>${share(v / P.rec, 0)}</td></tr>`).join("")}</table>`;
      cr.forEach(([l, v, f]) => row("Providers", `Records: ${l.toLowerCase()}`, v, cmp.map((c) => (c.p ? c.p[f] : ""))));
      const roles = A.meta.roles.map((r, i) => [ROLE_LABEL[r] || r, P["r" + i]]).filter(([, v]) => v > 0);
      if (roles.length) h += `<h4>E-file roles</h4><p class="roles">${roles.map(([l, v]) => `${esc(l)} <b>${fmt.format(v)}</b>`).join(" · ")}</p>`;
      const br = own.p.b || [];
      if (br.length) {
        h += `<h4>Brand groups with 2+ records here <small>returns in ${esc(S[2])}</small></h4><table class="tbl brands"><thead><tr><th>Brand</th><th>Records</th><th>Returns</th></tr></thead><tbody>${
          br.map(([b, n, r]) => `<tr><th scope="row">${esc(b)}</th><td>${fmt.format(n)}</td><td>${compact.format(r)}</td></tr>`).join("")}</tbody></table>`;
      }
      const notes = [];
      if (P.apx) notes.push(`${fmt.format(P.apx)} record${P.apx === 1 ? " is" : "s are"} placed at a ZIP-code center (approximate location).`);
      if (P.ntr && (level === "county" || level === "state")) notes.push(`${fmt.format(P.ntr)} of them could not be placed in a census tract.`);
      if (notes.length) h += `<p class="note">${notes.join(" ")}</p>`;
    }
    h += `</section>`;

    // Seasons -------------------------------------------------------------
    if (P) {
      h += `<section><h3>Filing seasons</h3>${seasonTable(P)}
        <p class="note">${esc(S[2])} is a partial season. Earlier seasons count only providers still authorized in ${esc(A.meta.release.slice(0, 4))}, so they are undercounted.</p>
        <h4>Applications submitted, by year <small>records still authorized</small></h4>${appChart(P)}</section>`;
      [0, 1, 2].forEach((i) => {
        row("Seasons", `Filing records ${S[i]}`, P["f" + i], cmp.map((c) => c.p?.["f" + i] ?? ""));
        row("Seasons", `Returns transmitted ${S[i]}`, P["t" + i], cmp.map((c) => c.p?.["t" + i] ?? ""));
        row("Seasons", `Returns accepted ${S[i]}`, P["a" + i], cmp.map((c) => c.p?.["a" + i] ?? ""));
        row("Seasons", `Returns rejected ${S[i]}`, P["j" + i], cmp.map((c) => c.p?.["j" + i] ?? ""));
      });
      A.meta.app_years.forEach((y) => row("Applications", `Submitted in ${y}`, P["y" + y], cmp.map((c) => c.p?.["y" + y] ?? "")));
    }

    // Residents (ACS) -------------------------------------------------------
    if (Object.keys(acs).length) {
      const head = `<tr><th></th><th>Here</th>${cmp.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr>`;
      let lowUsed = false;
      const body = ACS_GROUPS.map(([g, keys]) => {
        const rows = keys.filter((k) => acs[k] || cmp.some((c) => c.acs[k])).map((k) => {
          const cell = (v) => {
            if (!v) return `<td>–</td>`;
            if (v.low) lowUsed = true;
            return `<td title="${esc(moeText(k, v))} (90% margin of error)">${acsText(k, v)}${v.low ? "<sup>†</sup>" : ""}</td>`;
          };
          row("Residents (ACS)", ACS_LABEL[k], acs[k]?.v ?? "", cmp.map((c) => c.acs[k]?.v ?? ""));
          return `<tr><th scope="row">${esc(ACS_LABEL[k])}</th>${cell(acs[k])}${cmp.map((c) => cell(c.acs[k])).join("")}</tr>`;
        }).join("");
        return rows ? `<tr class="grp"><th colspan="${2 + cmp.length}">${g}</th></tr>${rows}` : "";
      }).join("");
      h += `<section><h3>Residents <small>${esc(A.ctxMeta.sources.acs)}</small></h3>
        <table class="tbl cmp"><thead>${head}</thead><tbody>${body}</tbody></table>
        <p class="note">Hover a value for its margin of error.${lowUsed ? " <sup>†</sup> Low reliability (coefficient of variation above 30%)." : ""}</p></section>`;
    } else if (level !== "us") {
      h += `<section><h3>Residents</h3><p class="empty">No ACS estimates for this area.</p></section>`;
    }

    // Tax filing (SOI) --------------------------------------------------------
    if (soi) {
      const sr = (label, f, fmtf, key) => {
        row("Tax filing (SOI)", label, f(soi) ?? "", cmp.map((c) => (c.soi ? f(c.soi) ?? "" : "")));
        return `<tr><th scope="row">${label}</th><td>${fmtf(f(soi))}</td>${cmp.map((c) => `<td>${c.soi ? fmtf(f(c.soi)) : "–"}</td>`).join("")}</tr>`;
      };
      const ratio = (k) => (s) => (s.returns ? s[k] / s.returns : null);
      h += `<section><h3>Residents' tax returns <small>${esc(A.ctxMeta.sources.soi)}</small></h3>
        <table class="tbl cmp"><thead><tr><th></th><th>Here</th>${cmp.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr></thead><tbody>
        ${sr("Individual returns", (s) => s.returns, n0)}
        ${sr("Signed by a paid preparer", ratio("prep"), share)}
        ${sr("Prepared by volunteers (VITA/TCE)", ratio("vita"), share)}
        ${sr("Claiming the earned income credit", ratio("eitc"), share)}
        ${sr("Filed electronically", ratio("efile"), share)}
        ${sr("Average adjusted gross income", (s) => s.agi_avg, money)}
        </tbody></table>
        ${soi.sp != null ? `<p class="note">Paid-preparer share: ${ordinal(soi.sp)} percentile among US ${LEVEL_PLURAL[level] || "areas"}.</p>` : ""}
        ${level === "zcta" ? `<p class="note">IRS ZIP code data, matched to the ZIP area with the same code. ZIP codes with fewer than 100 returns are not published.</p>` : ""}
      </section>`;
    } else if (level === "tract") {
      h += `<section><h3>Residents' tax returns</h3><p class="empty">IRS SOI publishes tax-return data by county and ZIP code, not by census tract.</p></section>`;
    }

    // Local filing ratio --------------------------------------------------------
    if (x.q != null) {
      const q = x.q;
      const reading = q < 1
        ? `Providers registered here filed at most <b>${share(q, 0)}</b> of residents' paid-prepared returns; at least ${share(1 - q, 0)} were filed by providers registered elsewhere.`
        : `Providers registered here accepted more returns than residents filed through paid preparers, so this gives no bound: they also file for people who live elsewhere, or file other kinds of returns.`;
      h += `<section><h3>Local filing ratio</h3>
        <div class="kv"><div><b>${q.toFixed(2)}</b>${x.qp != null ? ` <span class="muted">· ${ordinal(x.qp)} percentile among US ${LEVEL_PLURAL[level]}</span>` : ""}</div>
        <div class="muted">${cmp.map((c) => `${esc(c.label)} ${c.x.q != null ? c.x.q.toFixed(2) : "–"}`).join(" · ")}</div></div>
        <p>${reading}</p>
        <p class="note">Returns accepted in ${esc(S[0])} from ERO records registered here (not counting records that are also transmitters, online filers, software developers or reporting agents), divided by residents' returns signed by a paid preparer for tax year ${esc(String(+S[0] - 1))}. An upper bound on local providers' share, not a share served.</p></section>`;
      row("Local filing ratio", "Ratio", q, cmp.map((c) => c.x.q ?? ""));
    }

    h += `<footer class="p-foot"><a href="#" id="area-csv">Download this profile (CSV)</a><br>
      ${esc(A.ctxMeta.sources.geo)}. Provider records are IRS e-file applications, not businesses; a firm with several offices has several records.</footer>`;
    showProfile(h);

    $("profile-body").querySelectorAll(".crumbs a").forEach((a) => a.addEventListener("click", (e) => {
      e.preventDefault();
      api.go(a.dataset.l, a.dataset.i);
    }));
    $("area-csv").addEventListener("click", (e) => {
      e.preventDefault();
      const text = csv.map((r) => r.map((v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(",")).join("\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([text], { type: "text/csv" }));
      a.download = `area_${level}_${id}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }

  $("profile-close").addEventListener("click", () => { hide(); api.profileClosed(); });
  window.ECDSProfile = { show, hide, isOpen: () => !$("profile").hidden };
})();
