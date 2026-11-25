"use strict";
/* Campaign Studio visual effects: count-ups, rings, charts, heatmaps, confetti, tooltips. No libraries. */

const FX = (() => {
  const reduce = () => document.documentElement.classList.contains("still") || window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const ease = (t) => 1 - Math.pow(1 - t, 3);
  let uidN = 0;
  const uid = (p = "fx") => `${p}${++uidN}`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  /* ---------------------------------------------------------- numbers */
  const fmt = (n, dec = 0) => Number(n).toLocaleString(undefined, { minimumFractionDigits: dec, maximumFractionDigits: dec });

  const memory = new Map(); // remembers the last value shown for a keyed number, so re-renders don't recount from 0
  function countUp(el) {
    const to = parseFloat(el.dataset.count);
    const dec = +(el.dataset.dec || 0), suf = el.dataset.suffix || "", pre = el.dataset.prefix || "";
    const key = el.dataset.key;
    const prev = key && memory.has(key) ? memory.get(key) : parseFloat(el.dataset.shown);
    const from = isFinite(prev) ? prev : 0;
    el.dataset.shown = to;
    if (key) memory.set(key, to);
    if (!isFinite(to) || reduce() || from === to) { el.textContent = pre + fmt(isFinite(to) ? to : 0, dec) + suf; return; }
    const dur = Math.min(1400, 600 + Math.abs(to - from) * 8), t0 = performance.now();
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / dur);
      el.textContent = pre + fmt(from + (to - from) * ease(p), dec) + suf;
      if (p < 1) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
  const num = (n, { dec = 0, suffix = "", prefix = "", key = "" } = {}) => {
    const start = key && memory.has(key) ? memory.get(key) : 0;
    return `<span class="num" data-count="${+n || 0}" data-dec="${dec}" data-suffix="${esc(suffix)}" data-prefix="${esc(prefix)}"${key ? ` data-key="${esc(key)}"` : ""}>${prefix}${fmt(start, dec)}${suffix}</span>`;
  };

  /* update a number in place (keeps the old value so it counts from there) */
  function setNum(el, n) { if (!el) return; el.dataset.count = n; countUp(el); }

  function animate(root = document) {
    root.querySelectorAll("[data-count]:not([data-done])").forEach((el) => { el.dataset.done = "1"; countUp(el); });
    root.querySelectorAll(".reveal").forEach((el, i) => { if (!el.style.getPropertyValue("--i")) el.style.setProperty("--i", i); });
  }

  /* ---------------------------------------------------------- ring gauge */
  function ring(pct, { size = 64, stroke = 7, cls = "", inner = "" } = {}) {
    const r = (size - stroke) / 2, c = 2 * Math.PI * r;
    const p = Math.max(0, Math.min(100, +pct || 0));
    const gid = uid("rg");
    return `<div class="ring ${cls}" style="width:${size}px;height:${size}px">
      <svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
        <defs><linearGradient id="${gid}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" class="g1"/><stop offset="1" class="g2"/></linearGradient></defs>
        <circle class="ring-bg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}"/>
        <circle class="ring-fg" cx="${size / 2}" cy="${size / 2}" r="${r}" stroke-width="${stroke}" stroke="url(#${gid})"
          stroke-dasharray="${c}" style="--c:${c};--off:${c * (1 - p / 100)}" transform="rotate(-90 ${size / 2} ${size / 2})"/>
      </svg><div class="ring-in">${inner}</div></div>`;
  }

  /* ---------------------------------------------------------- smooth path */
  function smooth(pts) {
    if (pts.length < 2) return pts.length ? `M${pts[0][0]},${pts[0][1]}` : "";
    let d = `M${pts[0][0]},${pts[0][1]}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[i - 1] || pts[i], p1 = pts[i], p2 = pts[i + 1], p3 = pts[i + 2] || p2;
      const t = 0.18;
      let c1y = p1[1] + (p2[1] - p0[1]) * t, c2y = p2[1] - (p3[1] - p1[1]) * t;
      const lo = Math.min(p1[1], p2[1]), hi = Math.max(p1[1], p2[1]);
      c1y = Math.max(lo, Math.min(hi, c1y)); c2y = Math.max(lo, Math.min(hi, c2y)); // no overshoot below zero
      d += ` C${p1[0] + (p2[0] - p0[0]) * t},${c1y} ${p2[0] - (p3[0] - p1[0]) * t},${c2y} ${p2[0]},${p2[1]}`;
    }
    return d;
  }

  function sparkline(values, { w = 120, h = 34, cls = "" } = {}) {
    const v = values.length ? values : [0];
    const max = Math.max(1, ...v), n = Math.max(1, v.length - 1);
    const pts = v.map((y, i) => [+(i * w / n).toFixed(1), +(h - 3 - (y / max) * (h - 6)).toFixed(1)]);
    const gid = uid("sp");
    const line = smooth(pts);
    return `<svg class="spark ${cls}" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="none">
      <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-opacity=".35" class="sg"/><stop offset="1" stop-opacity="0" class="sg"/></linearGradient></defs>
      <path d="${line} L${w},${h} L0,${h} Z" fill="url(#${gid})" class="spark-area"/>
      <path d="${line}" class="spark-line" pathLength="1"/></svg>`;
  }

  /* ---------------------------------------------------------- area chart with hover */
  function areaChart(el, { labels, series, height = 230 }) {
    const W = Math.max(320, el.clientWidth || 600), H = height, pl = 34, pr = 12, pt = 14, pb = 26;
    const iw = W - pl - pr, ih = H - pt - pb;
    const n = labels.length;
    const max = Math.max(4, ...series.flatMap((s) => s.values));
    const nice = (() => { const p = Math.pow(10, Math.floor(Math.log10(max))); return Math.ceil(max / p) * p; })();
    const x = (i) => pl + (n > 1 ? (i * iw) / (n - 1) : iw / 2);
    const y = (v) => pt + ih - (v / nice) * ih;
    const ticks = [0, 0.25, 0.5, 0.75, 1].map((t) => Math.round(nice * t));
    const every = Math.ceil(n / Math.max(2, Math.floor(iw / 64)));
    let svg = `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" class="area-chart" preserveAspectRatio="none">`;
    svg += `<defs>${series.map((s) => `<linearGradient id="ag-${s.key}-${el.id || "c"}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" class="${s.cls}" stop-opacity=".32"/><stop offset="1" class="${s.cls}" stop-opacity="0"/></linearGradient>`).join("")}</defs>`;
    svg += ticks.map((t) => `<line x1="${pl}" x2="${W - pr}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${pl - 8}" y="${y(t) + 4}" class="axis" text-anchor="end">${t}</text>`).join("");
    svg += labels.map((l, i) => (i % every === 0 || i === n - 1) && !(i !== n - 1 && n - 1 - i < every) ? `<text x="${x(i)}" y="${H - 6}" class="axis" text-anchor="middle">${esc(l)}</text>` : "").join("");
    series.forEach((s) => {
      const pts = s.values.map((v, i) => [x(i), y(v)]);
      const line = smooth(pts);
      svg += `<path d="${line} L${x(n - 1)},${y(0)} L${x(0)},${y(0)} Z" fill="url(#ag-${s.key}-${el.id || "c"})" class="area-fill"/>`;
      svg += `<path d="${line}" class="area-line ${s.cls}" pathLength="1"/>`;
    });
    svg += `<line class="cross" x1="0" x2="0" y1="${pt}" y2="${pt + ih}" style="opacity:0"/>`;
    svg += series.map((s) => `<circle class="hover-dot ${s.cls}" r="4.5" cx="0" cy="0" style="opacity:0" data-k="${s.key}"/>`).join("");
    svg += `<rect class="hit" x="${pl}" y="${pt}" width="${iw}" height="${ih}" fill="transparent"/></svg>`;
    el.innerHTML = svg + `<div class="chart-tip" style="opacity:0"></div>`;
    const root = el.querySelector("svg"), tip = el.querySelector(".chart-tip"), cross = el.querySelector(".cross");
    const hit = el.querySelector(".hit");
    const move = (ev) => {
      const r = root.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(n - 1, Math.round(((px - pl) / iw) * (n - 1))));
      cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.style.opacity = 1;
      series.forEach((s) => { const d = el.querySelector(`.hover-dot[data-k="${s.key}"]`); d.setAttribute("cx", x(i)); d.setAttribute("cy", y(s.values[i])); d.style.opacity = 1; });
      tip.innerHTML = `<b>${esc(labels[i])}</b>${series.map((s) => `<div><i class="${s.cls}"></i>${esc(s.name)}<span>${s.values[i]}</span></div>`).join("")}`;
      const left = (x(i) / W) * r.width;
      tip.style.left = Math.min(r.width - 150, Math.max(0, left + 12)) + "px";
      tip.style.top = "8px"; tip.style.opacity = 1;
    };
    hit.addEventListener("mousemove", move);
    hit.addEventListener("mouseleave", () => { tip.style.opacity = 0; cross.style.opacity = 0; el.querySelectorAll(".hover-dot").forEach((d) => (d.style.opacity = 0)); });
  }

  /* ---------------------------------------------------------- heatmap (7 x 24) */
  function heatmap(cells, { days = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"], value = (c) => c, tip = (d, h, c) => "" } = {}) {
    const vals = cells.flat().map(value);
    const max = Math.max(0.0001, ...vals);
    let html = `<div class="heat"><div class="heat-hours"><span></span>${Array.from({ length: 24 }, (_, h) => `<span>${h % 3 === 0 ? String(h).padStart(2, "0") : ""}</span>`).join("")}</div>`;
    cells.forEach((row, d) => {
      html += `<div class="heat-row"><span class="heat-day">${days[d]}</span>${row.map((c, h) => {
        const v = value(c), lvl = v <= 0 ? 0 : Math.max(1, Math.ceil((v / max) * 5));
        return `<i class="hc l${lvl}" style="--d:${(d * 24 + h) * 4}ms" data-tip="${esc(tip(d, h, c))}"></i>`;
      }).join("")}</div>`;
    });
    return html + `<div class="heat-legend"><span>Less</span>${[0, 1, 2, 3, 4, 5].map((l) => `<i class="hc l${l}"></i>`).join("")}<span>More</span></div></div>`;
  }

  /* ---------------------------------------------------------- calendar (GitHub style) */
  function calendar(days) {
    const max = Math.max(1, ...days.map((d) => d.n));
    const lead = days.length ? days[0].wday : 0;
    const cells = Array.from({ length: lead }, () => null).concat(days);
    const weeks = [];
    for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
    const mon = (d) => new Date(d + "T12:00:00").toLocaleDateString([], { month: "short" });
    let lastMonth = "";
    return `<div class="cal"><div class="cal-months">${weeks.map((w) => {
      const startDay = w.find((x) => x && +x.date.slice(8, 10) <= 7);
      const m = startDay ? mon(startDay.date) : "";
      const show = m && m !== lastMonth; if (show) lastMonth = m; return `<span>${show ? m : ""}</span>`;
    }).join("")}</div><div class="cal-grid">${weeks.map((w, wi) => `<div class="cal-week">${w.map((d) => d ? `<i class="hc l${d.n ? Math.max(1, Math.ceil((d.n / max) * 5)) : 0}" style="--d:${wi * 14}ms" data-tip="${esc(new Date(d.date + "T12:00:00").toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" }))}: ${d.n} email${d.n === 1 ? "" : "s"}"></i>` : "<i class=\"hc blank\"></i>").join("")}</div>`).join("")}</div></div>`;
  }

  /* ---------------------------------------------------------- tooltips for [data-tip] */
  let tipEl = null;
  document.addEventListener("mouseover", (e) => {
    const t = e.target.closest && e.target.closest("[data-tip]");
    if (!t || !t.dataset.tip) { if (tipEl) tipEl.style.opacity = 0; return; }
    if (!tipEl) { tipEl = document.createElement("div"); tipEl.className = "fx-tip"; document.body.appendChild(tipEl); }
    tipEl.textContent = t.dataset.tip;
    const r = t.getBoundingClientRect();
    tipEl.style.opacity = 1;
    const w = tipEl.offsetWidth;
    tipEl.style.left = Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + "px";
    tipEl.style.top = Math.max(8, r.top - tipEl.offsetHeight - 8) + "px";
  });

  /* ---------------------------------------------------------- confetti */
  function confetti({ x = 0.5, y = 0.35, count = 140, spread = 1 } = {}) {
    if (reduce()) return;
    const cv = document.createElement("canvas");
    cv.className = "confetti";
    const dpr = window.devicePixelRatio || 1;
    cv.width = innerWidth * dpr; cv.height = innerHeight * dpr;
    document.body.appendChild(cv);
    const ctx = cv.getContext("2d"); ctx.scale(dpr, dpr);
    const colors = ["#ff8a3d", "#f04a1f", "#c4192b", "#ffc56b", "#ffe2c8", "#22c55e", "#ff6b3d"];
    const parts = Array.from({ length: count }, () => {
      const a = -Math.PI / 2 + (Math.random() - 0.5) * Math.PI * 0.9 * spread, v = 7 + Math.random() * 9;
      return { x: innerWidth * x, y: innerHeight * y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.4,
        w: 6 + Math.random() * 6, h: 8 + Math.random() * 8, c: colors[(Math.random() * colors.length) | 0], life: 0, shape: Math.random() < 0.3 ? 1 : 0 };
    });
    const t0 = performance.now();
    const frame = (now) => {
      ctx.clearRect(0, 0, innerWidth, innerHeight);
      let alive = 0;
      parts.forEach((p) => {
        p.vy += 0.28; p.vx *= 0.985; p.vy *= 0.985; p.x += p.vx; p.y += p.vy; p.r += p.vr; p.life++;
        if (p.y < innerHeight + 40) alive++;
        const fade = Math.max(0, 1 - (now - t0) / 3200);
        ctx.save(); ctx.globalAlpha = fade; ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c;
        if (p.shape) { ctx.beginPath(); ctx.arc(0, 0, p.w / 2.4, 0, Math.PI * 2); ctx.fill(); }
        else ctx.fillRect(-p.w / 2, -p.h / 4, p.w, p.h / 2 * (0.4 + Math.abs(Math.sin(p.life / 6))));
        ctx.restore();
      });
      if (alive && now - t0 < 3400) requestAnimationFrame(frame); else cv.remove();
    };
    requestAnimationFrame(frame);
  }

  /* ---------------------------------------------------------- ripple on buttons */
  document.addEventListener("pointerdown", (e) => {
    const b = e.target.closest && e.target.closest(".btn, .nav-item, .chip");
    if (!b || reduce() || b.disabled) return;
    const r = b.getBoundingClientRect(), s = Math.max(r.width, r.height) * 1.6;
    const dot = document.createElement("span");
    dot.className = "ripple";
    dot.style.cssText = `width:${s}px;height:${s}px;left:${e.clientX - r.left - s / 2}px;top:${e.clientY - r.top - s / 2}px`;
    b.appendChild(dot);
    setTimeout(() => dot.remove(), 600);
  });

  return { animate, countUp, setNum, num, fmt, ring, sparkline, areaChart, heatmap, calendar, confetti, uid, reduce };
})();
