"use strict";
/* Campaign Studio front-end. Plain JavaScript, no libraries. */

const TOKEN = document.querySelector('meta[name="token"]').content;
// "1" (or the untouched placeholder from an older running copy) means the app was updated while it was open
const STALE = ((document.querySelector('meta[name="stale"]') || {}).content || "__APP_STALE__") !== "0";
const view = document.getElementById("view");
let viewRefresh = null;
let renderId = 0;
let lastState = null;

/* ================================================================ helpers */

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || one + "s")}`;

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json", "X-App-Token": TOKEN },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* empty */ }
  if (res.status === 404 && STALE && path.startsWith("/api/")) throw new Error("Campaign Studio was updated. Close it and open it again to finish the update.");
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
const GET = (p) => api("GET", p);
const POST = (p, b) => api("POST", p, b || {});
const PUT = (p, b) => api("PUT", p, b || {});
const DEL = (p) => api("DELETE", p);

function toast(msg, type = "") {
  const t = document.createElement("div");
  t.className = "toast " + type;
  const ms = type === "bad" ? 7000 : 3800;
  t.innerHTML = `${icon(type === "bad" ? "alert" : type === "ok" ? "checkCircle" : type === "reply" ? "reply" : "info")}<div></div><i class="bar" style="animation-duration:${ms}ms"></i>`;
  t.querySelector("div").textContent = msg;
  $("#toasts").appendChild(t);
  setTimeout(() => { t.classList.add("out"); setTimeout(() => t.remove(), 300); }, ms);
}
const mmss = (sec) => {
  sec = Math.max(0, Math.round(sec));
  if (sec >= 3600) return `${Math.floor(sec / 3600)}h ${String(Math.floor((sec % 3600) / 60)).padStart(2, "0")}m`;
  return `${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;
};

function debounce(fn, ms) {
  let t;
  const d = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  d.flush = (...a) => { clearTimeout(t); return fn(...a); };
  return d;
}

function fmtTime(ts) {
  if (!ts) return "—";
  const d = new Date(ts * 1000), now = new Date();
  const t = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const dayDiff = Math.round((new Date(d.toDateString()) - new Date(now.toDateString())) / 86400000);
  if (dayDiff === 0) return "Today " + t;
  if (dayDiff === -1) return "Yesterday " + t;
  if (dayDiff === 1) return "Tomorrow " + t;
  return d.toLocaleDateString([], { day: "numeric", month: "short" }) + " " + t;
}
function ago(ts) {
  if (!ts) return "never";
  const s = Date.now() / 1000 - ts;
  if (s < 60) return "just now";
  if (s < 3600) return Math.floor(s / 60) + " min ago";
  if (s < 86400) return Math.floor(s / 3600) + " h ago";
  return fmtTime(ts);
}

async function withBusy(btn, label, fn) {
  if (!btn) return fn();
  const html = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span>${esc(label)}`;
  try { return await fn(); } finally { if (btn.isConnected) { btn.disabled = false; btn.innerHTML = html; } }
}

// Spiky flames for the home card: four layers of pointed flame shapes (dark red at the back, white-hot at the front).
// Each layer morphs between three shapes so the fire flickers. Taller on the right, low on the left behind the text.
const FLAMES_SVG = (() => {
  const W = 1000, H = 300;
  const f = (v) => v.toFixed(1);
  const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const prof = (x) => 0.06 + 0.94 * smooth(0.25, 0.88, Math.min(1, Math.max(0, x / W)));
  function shape(n, lo, hi, lean, xSeed, hSeed) {
    const rx = rng(xSeed), rh = rng(hSeed);
    const step = W / n;
    const xs = Array.from({ length: n + 1 }, (_, i) => (i - 0.3) * step + (rx() - 0.5) * step * 0.3);
    const vy = xs.map((x) => H - H * (lo * 0.45 + (hi - lo) * prof(x) * (0.1 + 0.16 * rh())));
    let d = `M-40 ${H + 40}L${f(xs[0])} ${f(vy[0])}`;
    for (let i = 0; i < n; i++) {
      const xa = xs[i], ya = vy[i], xb = xs[i + 1], yb = vy[i + 1];
      const xt = (xa + xb) / 2 + lean * step * (0.2 + 0.3 * rh());
      const yt = H - H * (lo + (hi - lo) * prof(xt) * (0.5 + 0.5 * rh()));
      d += `C${f(xa + (xt - xa) * 0.55)} ${f(ya - (ya - yt) * 0.08)} ${f(xt - (xt - xa) * 0.18)} ${f(yt + (ya - yt) * 0.5)} ${f(xt)} ${f(yt)}`;
      d += `C${f(xt + (xb - xt) * 0.06)} ${f(yt + (yb - yt) * 0.55)} ${f(xb - (xb - xt) * 0.45)} ${f(yb - (yb - yt) * 0.08)} ${f(xb)} ${f(yb)}`;
    }
    return d + `L${W + 40} ${H + 40}Z`;
  }
  const still = document.documentElement.classList.contains("still") || matchMedia("(prefers-reduced-motion: reduce)").matches;
  //            tongues  low   high  lean  colours (bottom -> tip)                    speed
  const layers = [[11, 0.1, 1.0, 0.5, ["#ff5a1a", "#c4170e", "#6e0907"], 2.8],
    [14, 0.07, 0.8, 0.45, ["#ff9a32", "#ff5016", "#c41d0e"], 2.2],
    [18, 0.05, 0.58, 0.4, ["#ffd65e", "#ffa234", "#ff5c16"], 1.7],
    [24, 0.03, 0.3, 0.35, ["#fff4c2", "#ffd45a", "#ffa63a"], 1.3]];
  const defs = layers.map(([, , , , c], i) => `<linearGradient id="hf${i}" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${c[0]}"/><stop offset=".55" stop-color="${c[1]}"/><stop offset="1" stop-color="${c[2]}"/></linearGradient>`).join("");
  const paths = layers.map(([n, lo, hi, lean, , dur], i) => {
    const ds = [11, 23, 37].map((s) => shape(n, lo, hi, lean, 100 + i, s * (i + 3)));
    const anim = still ? "" : `<animate attributeName="d" dur="${dur}s" repeatCount="indefinite" calcMode="spline" keyTimes="0;.33;.66;1" keySplines=".45 0 .55 1;.45 0 .55 1;.45 0 .55 1" values="${ds.join(";")};${ds[0]}"/>`;
    return `<path class="l${i + 1}" fill="url(#hf${i})" d="${ds[0]}">${anim}</path>`;
  }).join("");
  return `<svg class="flames" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><defs>${defs}</defs>${paths}</svg>`;
})();
// little sparks that drift up out of the home card's fire
const SPARKS = [[62, 3, 7, 0, -26], [70, 2, 6, 1.6, -14], [76, 3, 8, 3.1, -34], [83, 2, 5.5, .7, -10], [88, 3, 7.5, 2.4, -22], [93, 2, 6.5, 4.2, -18], [79, 2, 9, 5.3, -40], [67, 2, 8, 6.1, -12]]
  .map(([x, sz, d, w, dx]) => `<i style="--x:${x}%;--s:${sz}px;--d:${d}s;--w:${w}s;--dx:${dx}px"></i>`).join("");
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9v12h14V9"/><path d="M10 21v-6h4v6"/>',
  send: '<path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  inbox: '<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 6-10 7L2 6"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  chevronDown: '<polyline points="6 9 12 15 18 9"/>',
  plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  pause: '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>',
  trash: '<polyline points="3 6 5 6 21 6"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6M14 11v6"/><path d="M9 6V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2"/>',
  check: '<polyline points="20 6 9 17 4 12"/>',
  checkCircle: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/>',
  alert: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>',
  x: '<line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>',
  refresh: '<polyline points="23 4 23 10 17 10"/><polyline points="1 20 1 14 7 14"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
  back: '<line x1="19" y1="12" x2="5" y2="12"/><polyline points="12 19 5 12 12 5"/>',
  chevL: '<polyline points="15 18 9 12 15 6"/>',
  chevR: '<polyline points="9 18 15 12 9 6"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  external: '<path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/>',
  rocket: '<path d="M4.5 16.5c-1.5 1.26-2 5-2 5s3.74-.5 5-2c.71-.84.7-2.13-.09-2.91a2.18 2.18 0 0 0-2.91-.09z"/><path d="m12 15-3-3a22 22 0 0 1 2-3.95A12.88 12.88 0 0 1 22 2c0 2.72-.78 7.5-6 11a22.35 22.35 0 0 1-4 2z"/><path d="M9 12H4s.55-3.03 2-4c1.62-1.08 5 0 5 0"/><path d="M12 15v5s3.03-.55 4-2c1.08-1.62 0-5 0-5"/>',
  info: '<circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><polyline points="14 2 14 8 20 8"/>',
  ban: '<circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
  power: '<path d="M18.36 6.64a9 9 0 1 1-12.73 0"/><line x1="12" y1="2" x2="12" y2="12"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
  zap: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
  reply: '<polyline points="9 17 4 12 9 7"/><path d="M20 18v-2a4 4 0 0 0-4-4H4"/>',
  chart: '<path d="M3 3v18h18"/><path d="m7 15 4-4 3 3 5-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
  sparkles: '<path d="M12 3l1.8 4.6L18 9.5l-4.2 1.9L12 16l-1.8-4.6L6 9.5l4.2-1.9z"/><path d="M19 15l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>',
  key: '<circle cx="7.5" cy="15.5" r="4.5"/><path d="m10.7 12.3 9.3-9.3M17 6l3 3M14 9l2 2"/>',
  trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
  target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1"/>',
  activity: '<polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  split: '<path d="M16 3h5v5M8 3H3v5M21 3l-7 7M3 3l7 7M12 22v-8"/>',
  calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
  star: '<polygon points="12 2 15.1 8.3 22 9.3 17 14.1 18.2 21 12 17.8 5.8 21 7 14.1 2 9.3 8.9 8.3 12 2"/>',
  bounce: '<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>',
  map: '<path d="M20 10c0 6-8 12-8 12s-8-6-8-12a8 8 0 0 1 16 0Z"/><circle cx="12" cy="10" r="3"/>',
  flame: '<path d="M12 2.5c.4 3 4.9 5.4 4.9 10.6a4.9 4.9 0 0 1-9.8 0c0-2.5 1.3-4.2 2.6-5.3.1 1.8.9 3 2.1 3.5-.5-3.2-.4-5.9.2-8.8Z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>',
};
const icon = (n) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n] || ""}</svg>`;

/* ================================================================ modals */

function openModal({ title = "", sub = "", body = "", foot = "", wide = false, dismissable = true } = {}) {
  const back = document.createElement("div");
  back.className = "modal-back";
  back.innerHTML = `<div class="modal ${wide ? "wide" : ""}" role="dialog" aria-modal="true">
    <div class="modal-head"><div><h3 data-title></h3><p data-sub></p></div><button class="btn ghost icon" data-close title="Close">${icon("x")}</button></div>
    <div class="modal-body"></div><div class="modal-foot"></div></div>`;
  $("#modal-root").appendChild(back);
  const onKey = (e) => { if (e.key === "Escape" && m.dismissable) m.close(); };
  const m = {
    el: back, dismissable, onClose: null,
    body: $(".modal-body", back), foot: $(".modal-foot", back),
    set({ title: t, sub: s, body: b, foot: f } = {}) {
      if (t !== undefined) $("[data-title]", back).textContent = t;
      if (s !== undefined) { $("[data-sub]", back).innerHTML = s; $("[data-sub]", back).style.display = s ? "" : "none"; }
      if (b !== undefined) m.body.innerHTML = b;
      if (f !== undefined) { m.foot.innerHTML = f; m.foot.style.display = f ? "" : "none"; }
    },
    close() {
      if (!back.isConnected || back.classList.contains("closing")) return;
      back.classList.add("closing");
      setTimeout(() => back.remove(), 170);
      document.removeEventListener("keydown", onKey);
      if (m.onClose) m.onClose();
    },
  };
  m.set({ title, sub, body, foot });
  back.addEventListener("mousedown", (e) => { if (e.target === back && m.dismissable) m.close(); });
  $("[data-close]", back).onclick = () => m.close();
  document.addEventListener("keydown", onKey);
  return m;
}

function confirmDialog({ title, text, ok = "Confirm", danger = false }) {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal({
      title, body: `<p>${text}</p>`,
      foot: `<button class="btn" data-no>Cancel</button><button class="btn ${danger ? "danger solid" : "primary"}" data-yes>${esc(ok)}</button>`,
    });
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    m.onClose = () => { if (!done) { done = true; resolve(false); } };
    $("[data-no]", m.el).onclick = () => finish(false);
    $("[data-yes]", m.el).onclick = () => finish(true);
    $("[data-yes]", m.el).focus();
  });
}

function promptDialog({ title, label = "", value = "", ok = "Save", placeholder = "", hint = "" }) {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal({
      title,
      body: `<label class="field">${esc(label)}${hint ? `<span class="hint">${hint}</span>` : ""}<input type="text" data-in value="${esc(value)}" placeholder="${esc(placeholder)}"></label>`,
      foot: `<button class="btn" data-no>Cancel</button><button class="btn primary" data-yes>${esc(ok)}</button>`,
    });
    const input = $("[data-in]", m.el);
    const finish = (v) => { if (done) return; done = true; m.close(); resolve(v); };
    m.onClose = () => { if (!done) { done = true; resolve(null); } };
    $("[data-no]", m.el).onclick = () => finish(null);
    $("[data-yes]", m.el).onclick = () => finish(input.value.trim());
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") finish(input.value.trim()); });
    setTimeout(() => { input.focus(); input.select(); }, 30);
  });
}

/* ================================================================ chrome (sidebar, top bar) */

const NAV = [
  ["home", "Home", "home"],
  ["campaigns", "Campaigns", "send"],
  ["leads", "Leads", "users"],
  ["find", "Find leads", "map"],
  ["inbox", "Inbox", "inbox"],
  ["insights", "Insights", "chart"],
  ["accounts", "Email accounts", "mail"],
  ["settings", "Settings", "settings"],
];

function renderNav(active) {
  const unread = lastState ? lastState.unread : 0;
  const nav = $("#nav");
  if (!nav.querySelector(".nav-indicator")) {
    nav.innerHTML = `<span class="nav-indicator"></span>` + NAV.map(([key, label, ic]) =>
      `<a class="nav-item" data-key="${key}" href="#/${key}">${icon(ic)}<span>${label}</span><span class="badge-slot"></span></a>`).join("");
  }
  $$(".nav-item", nav).forEach((a) => {
    a.classList.toggle("active", a.dataset.key === active);
    if (a.dataset.key === "inbox") {
      const slot = $(".badge-slot", a);
      if (slot.dataset.n !== String(unread)) { slot.innerHTML = unread ? `<span class="badge">${unread}</span>` : ""; slot.dataset.n = unread; }
    }
  });
  const ind = $(".nav-indicator", nav), cur = $(".nav-item.active", nav);
  const first = !ind.dataset.placed;
  if (first) ind.style.transition = "none";
  if (cur) { ind.style.opacity = 1; ind.style.transform = `translateY(${cur.offsetTop}px)`; ind.dataset.placed = "1"; } else ind.style.opacity = 0;
  if (first) { void ind.offsetWidth; ind.style.transition = ""; }
}

function setTitle(t) { $("#page-title").textContent = t; document.title = t + " · Campaign Studio"; }

let lastUnread = null;
let clockSkew = 0;

async function refreshChrome() {
  try { lastState = await GET("/api/state"); } catch (e) { return; }
  const s = lastState;
  clockSkew = Date.now() / 1000 - (s.now || Date.now() / 1000);
  renderNav(currentSection);
  const toggle = $("#pause-toggle");
  toggle.checked = !s.paused_all;
  $("#pause-label").textContent = s.paused_all ? "Sending paused" : "Sending on";
  $("#pause-switch").classList.toggle("off", s.paused_all);
  if (lastUnread !== null && s.unread > lastUnread) {
    const n = s.unread - lastUnread;
    toast(n === 1 ? "New reply! Open your Inbox to read it." : `${n} new replies in your Inbox.`, "reply");
  }
  lastUnread = s.unread;
  renderEngineCard();
}

function renderEngineCard() {
  const s = lastState;
  if (!s) return;
  const running = s.active_campaigns.filter((c) => c.status === "active");
  let html;
  if (s.problems.length) {
    html = `<b><span class="dot bad"></span>Needs attention</b>${esc(s.problems[0].email)} has a problem. <a href="#/accounts">Fix it</a>`;
  } else if (s.paused_all) {
    html = `<b><span class="dot warn"></span>Sending paused</b>Nothing is sent until you switch sending back on (top right).`;
  } else if (running.length) {
    html = `<b><span class="orb"></span>Engine running</b>` + (s.next_send_at
      ? `<div class="row between" style="margin-top:4px;gap:6px"><span>Next email</span><span class="count" id="eng-count"></span></div>`
      : `<div>${esc((running[0].hint || {}).text || "Waiting for sending hours.")}</div>`);
  } else {
    html = `<b><span class="dot muted"></span>Ready</b>No campaigns are running right now.`;
  }
  $("#engine-card").innerHTML = html;
  tickCountdown();
}

function tickCountdown() {
  const el = $("#eng-count");
  if (!el || !lastState || !lastState.next_send_at) return;
  const left = lastState.next_send_at - (Date.now() / 1000 - clockSkew);
  el.textContent = left > 2 ? mmss(left) : "sending…";
}
setInterval(tickCountdown, 1000);


/* ---------- theme */
const currentTheme = () => document.documentElement.dataset.theme || "system";
const isDark = () => currentTheme() === "dark" || (currentTheme() === "system" && window.matchMedia("(prefers-color-scheme: dark)").matches);
function setTheme(t) {
  const root = document.documentElement;
  root.classList.add("theming");
  if (t === "system") delete root.dataset.theme; else root.dataset.theme = t;
  try { localStorage.setItem("cs-theme", t); } catch (e) { /* private mode */ }
  paintThemeBtn();
  setTimeout(() => root.classList.remove("theming"), 450);
}
function paintThemeBtn() { $("#theme-btn").innerHTML = icon(isDark() ? "sun" : "moon"); }
$("#theme-btn").onclick = () => setTheme(isDark() ? "light" : "dark");
window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", paintThemeBtn);
paintThemeBtn();

/* ---------- command palette (Ctrl+K) */
async function openPalette() {
  if ($(".palette-back")) return;
  const back = document.createElement("div");
  back.className = "palette-back";
  back.innerHTML = `<div class="palette"><div class="palette-in">${icon("search")}<input type="text" placeholder="Search pages, campaigns, lists and actions…" spellcheck="false" autocomplete="off"></div>
    <div class="palette-list"></div><div class="palette-foot"><span><kbd>↑</kbd> <kbd>↓</kbd> move</span><span><kbd>Enter</kbd> open</span><span><kbd>Esc</kbd> close</span></div></div>`;
  document.body.appendChild(back);
  const input = $("input", back), list = $(".palette-list", back);
  const close = () => back.remove();
  const go = (h) => () => { location.hash = h; };
  let items = [
    ...NAV.map(([k, l, ic]) => ({ group: "Go to", label: l, icon: ic, run: go(`#/${k}`) })),
    { group: "Go to", label: "Help", icon: "info", run: go("#/help") },
    { group: "Go to", label: "Do-not-contact list", icon: "ban", run: go("#/leads/blocked") },
    { group: "Actions", label: "New campaign", icon: "plus", run: () => newCampaign() },
    { group: "Actions", label: "Import leads", icon: "upload", run: () => importWizard({ onDone: () => router() }) },
    { group: "Actions", label: "Find leads on the map", icon: "map", run: go("#/find") },
    { group: "Actions", label: "Connect an email account", icon: "mail", run: () => addAccountWizard(() => router()) },
    { group: "Actions", label: "Check for new replies now", icon: "refresh", run: async () => { await POST("/api/inbox/refresh"); toast("Checking your inbox for replies…"); } },
    { group: "Actions", label: lastState && lastState.paused_all ? "Turn sending back on" : "Pause all sending", icon: lastState && lastState.paused_all ? "play" : "pause",
      run: async () => { const p = !(lastState && lastState.paused_all); await POST("/api/pause-all", { paused: p }); toast(p ? "All sending paused." : "Sending is on.", p ? "" : "ok"); refreshChrome(); } },
    { group: "Actions", label: isDark() ? "Switch to light mode" : "Switch to dark mode", icon: isDark() ? "sun" : "moon", run: () => setTheme(isDark() ? "light" : "dark") },
  ];
  let sel = 0, shown = [];
  const draw = () => {
    const q = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    shown = items.filter((it) => q.every((w) => (it.label + " " + it.group).toLowerCase().includes(w))).slice(0, 40);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    let lastGroup = "";
    list.innerHTML = shown.length ? shown.map((it, i) => {
      const head = it.group !== lastGroup ? `<div class="palette-group">${esc(it.group)}</div>` : "";
      lastGroup = it.group;
      return `${head}<div class="palette-item ${i === sel ? "sel" : ""}" data-i="${i}">${icon(it.icon)}<span>${esc(it.label)}</span>${it.hint ? `<span class="k">${esc(it.hint)}</span>` : ""}</div>`;
    }).join("") : `<div class="empty" style="padding:28px"><p style="margin:0">Nothing matches "${esc(input.value)}".</p></div>`;
    $$(".palette-item", list).forEach((el) => {
      el.onmousemove = () => { if (sel !== +el.dataset.i) { sel = +el.dataset.i; $$(".palette-item", list).forEach((x) => x.classList.toggle("sel", x === el)); } };
      el.onclick = () => run(+el.dataset.i);
    });
    const cur = $(".palette-item.sel", list); if (cur) cur.scrollIntoView({ block: "nearest" });
  };
  const run = (i) => { const it = shown[i]; if (!it) return; close(); it.run(); };
  input.addEventListener("input", () => { sel = 0; draw(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(shown.length - 1, sel + 1); draw(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(0, sel - 1); draw(); }
    else if (e.key === "Enter") { e.preventDefault(); run(sel); }
    else if (e.key === "Escape") close();
  });
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  draw();
  input.focus();
  try {
    const [{ campaigns }, { lists }] = await Promise.all([GET("/api/campaigns"), GET("/api/lists")]);
    items = items.concat(campaigns.map((c) => ({ group: "Campaigns", label: c.name, icon: "send", hint: { draft: "Draft", active: "Running", paused: "Paused", completed: "Finished" }[c.status], run: go(`#/campaigns/${c.id}`) })),
      lists.map((l) => ({ group: "Lead lists", label: l.name, icon: "users", hint: plural(l.count, "lead"), run: go(`#/leads/${l.id}`) })));
    if (back.isConnected) draw();
  } catch (e) { /* offline */ }
}
document.addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); openPalette(); }
});
$("#search-btn").onclick = () => openPalette();

/* ================================================================ router */

let currentSection = "home";

async function router() {
  const hash = location.hash.replace(/^#\/?/, "") || "home";
  const parts = hash.split("/").map(decodeURIComponent);
  currentSection = parts[0] || "home";
  viewRefresh = null;
  view.classList.remove("no-anim");
  renderNav(currentSection);
  const my = ++renderId;
  view.scrollTop = 0;
  try {
    switch (currentSection) {
      case "home": await viewHome(my); break;
      case "campaigns": parts[1] ? await viewCampaign(my, parts[1], parts[2]) : await viewCampaigns(my); break;
      case "leads":
        if (parts[1] === "blocked") await viewSuppressions(my);
        else if (parts[1]) await viewList(my, parts[1]);
        else await viewLeads(my);
        break;
      case "find": await viewFind(my, parts[1]); break;
      case "inbox": await viewInbox(my, parts[1]); break;
      case "insights": await viewInsights(my); break;
      case "accounts": await viewAccounts(my); break;
      case "settings": await viewSettings(my); break;
      case "help": await viewHelp(my); break;
      default: location.hash = "#/home";
    }
  } catch (e) {
    if (my === renderId) view.innerHTML = `<div class="page"><div class="banner bad">${icon("alert")}<div>${esc(e.message)}</div></div></div>`;
  }
  if (my === renderId) {
    const pg = view.querySelector(".page");
    if (pg) { Array.from(pg.children).forEach((c, i) => c.style.setProperty("--i", Math.min(i, 8))); pg.classList.add("enter"); }
    hideSplash();
  }
}

let animQueued = false;
new MutationObserver(() => {
  if (animQueued) return;
  animQueued = true;
  requestAnimationFrame(() => { animQueued = false; FX.animate(view); });
}).observe(view, { childList: true, subtree: true });

const splashStart = performance.now();
function hideSplash() {
  const sp = $("#splash");
  if (!sp || sp.classList.contains("gone")) return;
  let seen = false;
  try { seen = sessionStorage.getItem("cs-splash") === "1"; sessionStorage.setItem("cs-splash", "1"); } catch (e) { /* ignore */ }
  const wait = seen ? 0 : Math.max(0, 900 - (performance.now() - splashStart));
  setTimeout(() => { sp.classList.add("gone"); setTimeout(() => sp.remove(), 600); }, wait);
}
window.addEventListener("hashchange", router);

const stale = (my) => my !== renderId;

/* ================================================================ HOME */

/* Home can show one campaign only (e.g. to share its progress) and hide lead names */
function homePref(key, val) {
  try {
    if (val === undefined) return localStorage.getItem(key) || "";
    if (val) localStorage.setItem(key, val); else localStorage.removeItem(key);
  } catch (e) { /* private mode */ }
  return "";
}
function maskName(t) {
  t = String(t || "");
  if (t.includes("@")) return t[0] + "•••@•••";
  return t.split(/\s+/).filter(Boolean).map((w) => w[0] + "•••").join(" ");
}

async function viewHome(my) {
  setTitle("Home");
  let focus = homePref("cs-home-campaign");
  const q = () => (focus ? `?campaign=${focus}` : "");
  const qa = () => (focus ? `&campaign=${focus}` : "");
  let [s, act] = await Promise.all([GET("/api/state" + q()), GET("/api/activity?limit=30" + qa())]);
  if (focus && s.focus == null) {   // that campaign was deleted
    focus = ""; homePref("cs-home-campaign", null);
    [s, act] = await Promise.all([GET("/api/state"), GET("/api/activity?limit=30")]);
  }
  lastState = s;
  if (stale(my)) return;
  const fc = focus ? s.active_campaigns[0] : null;
  const cl = s.checklist;
  const steps = [
    { done: cl.account, title: "Connect your Gmail", text: "Link the email account you want to send from. Takes about 2 minutes.", btn: "Connect Gmail", act: "account" },
    { done: cl.leads, title: "Add your leads", text: "Upload a spreadsheet (CSV) of the people you want to email.", btn: "Import leads", act: "leads" },
    { done: cl.campaign, title: "Write your emails", text: "Create a campaign: your first email plus a couple of follow-ups.", btn: "Create campaign", act: "campaign" },
    { done: cl.launched, title: "Launch it", text: "Press launch. The app sends slowly and safely, and stops when people reply.", btn: "Go to campaigns", act: "launch" },
  ];
  const current = steps.findIndex((x) => !x.done);
  const doneN = steps.filter((x) => x.done).length;
  const hour = new Date().getHours();
  const greet = hour < 5 ? "Burning the midnight oil" : hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  const running = s.active_campaigns.filter((c) => c.status === "active");
  const sub = fc ? `${fc.name}: ${fc.hint ? fc.hint.text : ""}`
    : !cl.account ? "Let's get your first campaign out the door. It takes about 10 minutes."
    : running.length ? `${plural(running.length, "campaign")} running. Replies land in your Inbox automatically.`
      : "Everything's ready. Launch a campaign whenever you like.";

  view.innerHTML = `<div class="page">
    ${s.problems.map((p) => `<div class="banner bad">${icon("alert")}<div class="grow"><b>${esc(p.email)}</b>: ${esc(p.error)}</div><a class="btn sm" href="#/accounts">Fix</a></div>`).join("")}
    ${(s.campaigns || []).length ? `<div class="home-bar">
      <label class="home-pick">Showing<select id="home-focus"><option value="">All campaigns</option>${s.campaigns.map((c) => `<option value="${c.id}" ${String(c.id) === String(focus) ? "selected" : ""}>${esc(c.name)}${c.status === "draft" ? " (not launched)" : ""}</option>`).join("")}</select></label>
      <label class="toggle small" title="Shows leads as A••• B••• so you can share a screenshot"><input type="checkbox" id="home-hide" ${homePref("cs-hide-names") ? "checked" : ""}><span class="switch"></span><span>Hide lead names</span></label>
    </div>` : ""}
    <div class="hero" id="hero">
      <div class="glow"></div>${FLAMES_SVG}
      <div class="sparks">${SPARKS}</div>
      <div class="grain"></div>
      <div class="sheen"></div><div class="glare"></div>
      <div class="hero-top"><span class="live">${fc ? (fc.status === "active" ? '<span class="dot pulse"></span>Campaign running' : `<span class="dot idle"></span>${fc.status === "draft" ? "Not launched yet" : fc.status === "paused" ? "Paused" : "Finished"}`) : running.length ? '<span class="dot pulse"></span>Engine running' : '<span class="dot idle"></span>Ready when you are'}</span>
        <span class="issuer">${icon("flame")}Campaign Studio</span></div>
      <h1>${greet}.</h1>
      <p>${esc(sub)}</p>
      <div class="row">
        <button class="btn white" data-act="campaign">${icon("plus")} New campaign</button>
        <button class="btn" data-act="leads">${icon("upload")} Import leads</button>
        <a class="btn" href="#/insights">${icon("chart")} See insights</a>
      </div>
      <div class="hero-side"><div class="big" id="hero-today">${FX.num(s.today_sent, { key: "home-today" })}</div><div class="lbl">Sent today${s.capacity ? ` · limit ${s.capacity}` : ""}</div></div>
    </div>
    ${current !== -1 ? `<div class="card card-pad" style="margin-bottom:16px">
      <div class="row between"><div><h3 style="font-size:17px">Get started in 4 steps</h3><p class="muted" style="margin:4px 0 0">Follow these in order. Each one takes a few minutes.</p></div><span class="pill grad">${doneN} of 4 done</span></div>
      <div class="steps-bar"><i style="width:${doneN * 25}%"></i></div>
      <div class="checklist">${steps.map((st, i) => `<div class="check-step ${st.done ? "done" : ""} ${i === current ? "current" : ""}">
        <div class="num">${st.done ? icon("check").replace("<svg", '<svg width="15" height="15"') : i + 1}</div>
        <h4>${st.title}</h4><p>${st.text}</p>
        ${st.done ? `<span class="small" style="color:var(--ok);font-weight:600">${icon("checkCircle").replace("<svg", '<svg width="13" height="13" style="vertical-align:-2px"')} Done</span>` : `<button class="btn ${i === current ? "primary" : ""} sm" data-act="${st.act}">${st.btn}</button>`}
      </div>`).join("")}</div></div>` : ""}
    <div class="grid stats" style="margin-bottom:16px" id="kpis">${homeKpis(s)}</div>
    <div class="grid split" style="margin-bottom:16px">
      <div class="card"><div class="card-head"><div><h3>Last 14 days</h3><p>Emails sent and replies received</p></div>
        <div class="legend"><span><i style="background:var(--c-sent)"></i>Sent</span><span><i style="background:var(--c-reply)"></i>Replies</span></div></div>
        <div class="card-body chart-box" id="home-chart"></div></div>
      <div class="card"><div class="card-head"><div><h3>Live activity</h3><p>Updates by itself</p></div><span class="pill ok"><span class="dot pulse"></span>Live</span></div>
        <div class="feed" id="feed">${feedHTML(act.items)}</div></div>
    </div>
    <div class="card" id="home-camps">${homeCamps(s)}</div>
  </div>`;
  const pick = $("#home-focus");
  if (pick) pick.onchange = () => { homePref("cs-home-campaign", pick.value || null); viewHome(renderId); };
  const hide = $("#home-hide");
  if (hide) hide.onchange = () => { homePref("cs-hide-names", hide.checked ? "1" : null); $("#feed").innerHTML = feedHTML(act.items); bindFeed(); };
  const chartData = (st) => ({ labels: st.chart.map((d) => d.day), series: [
    { key: "sent", name: "Sent", cls: "s-sent", values: st.chart.map((d) => d.sent) },
    { key: "rep", name: "Replies", cls: "s-reply", values: st.chart.map((d) => d.replies) }] });
  FX.areaChart($("#home-chart"), chartData(s));
  const hero = $("#hero");
  hero.addEventListener("pointermove", (e) => {
    const r = hero.getBoundingClientRect();
    hero.style.setProperty("--mx", `${e.clientX - r.left}px`);
    hero.style.setProperty("--my", `${e.clientY - r.top}px`);
  });
  bindHomeActions();

  let sig = { k: JSON.stringify(homeKpiSig(s)), c: JSON.stringify(s.chart), camps: JSON.stringify(s.active_campaigns), ids: new Set(act.items.map((x) => x.id)) };
  viewRefresh = async () => {
    if (currentSection !== "home" || stale(my) || document.querySelector(".modal-back")) return;
    let s2, a2;
    try { [s2, a2] = await Promise.all([GET("/api/state" + q()), GET("/api/activity?limit=30" + qa())]); } catch (e) { return; }
    act = a2;
    if (stale(my) || currentSection !== "home") return;
    if (JSON.stringify(s2.checklist) !== JSON.stringify(s.checklist)) { viewHome(renderId); return; }
    FX.setNum($("#hero-today .num"), s2.today_sent);
    const k = JSON.stringify(homeKpiSig(s2));
    if (k !== sig.k) { $("#kpis").innerHTML = homeKpis(s2); sig.k = k; }
    const c = JSON.stringify(s2.chart);
    if (c !== sig.c) { FX.areaChart($("#home-chart"), chartData(s2)); sig.c = c; }
    const cs = JSON.stringify(s2.active_campaigns);
    if (cs !== sig.camps) { $("#home-camps").innerHTML = homeCamps(s2); sig.camps = cs; bindHomeActions($("#home-camps")); }
    const fresh = a2.items.filter((x) => !sig.ids.has(x.id));
    const feed = $("#feed");
    if (fresh.length && feed) {
      if (!sig.ids.size) feed.innerHTML = "";
      feed.insertAdjacentHTML("afterbegin", feedHTML(fresh, true));
      fresh.forEach((x) => sig.ids.add(x.id));
      while (feed.children.length > 40) feed.lastElementChild.remove();
    }
    $$(".feed-item [data-at]", feed || view).forEach((el) => { el.textContent = ago(+el.dataset.at); });
    bindFeed();
  };
  viewRefresh.live = true;
  bindFeed();
}

function homeKpiSig(s) { return [s.today_sent, s.capacity, s.sent_total, s.contacted, s.replies, s.reply_rate, s.interested, s.bounces, s.spark_sent, s.spark_replies]; }

function homeKpis(s) {
  const cap = s.capacity || 0;
  const pct = cap ? Math.min(100, (100 * s.today_sent) / cap) : 0;
  const bounceRate = s.contacted ? (100 * s.bounces) / s.contacted : 0;
  return `
    <div class="card kpi lift"><div class="top"><span class="ico">${icon("zap")}</span>Sent today</div>
      <div class="value">${FX.num(s.today_sent, { key: "k-today" })}</div><div class="sub">${cap ? `of ${cap} allowed today` : "connect an account first"}</div>
      ${FX.ring(pct, { size: 46, stroke: 5 })}</div>
    <div class="card kpi lift"><div class="top"><span class="ico">${icon("send")}</span>Emails sent</div>
      <div class="value">${FX.num(s.sent_total, { key: "k-sent" })}</div><div class="sub">to ${plural(s.contacted, "person", "people")}</div>
      ${FX.sparkline(s.spark_sent || [], { w: 140, h: 46 })}</div>
    <div class="card kpi lift"><div class="top"><span class="ico green">${icon("reply")}</span>Reply rate</div>
      <div class="value">${FX.num(s.reply_rate, { dec: 1, suffix: "%", key: "k-rr" })}</div><div class="sub">${plural(s.replies, "reply", "replies")}</div>
      ${FX.sparkline(s.spark_replies || [], { w: 140, h: 46, cls: "green" })}</div>
    <div class="card kpi lift"><div class="top"><span class="ico green">${icon("star")}</span>Interested</div>
      <div class="value">${FX.num(s.interested, { key: "k-int" })}</div><div class="sub">marked in your Inbox</div></div>
    <div class="card kpi lift"><div class="top"><span class="ico ${bounceRate > 5 ? "red" : "amber"}">${icon("bounce")}</span>Bounced</div>
      <div class="value">${FX.num(s.bounces, { key: "k-bnc" })}</div><div class="sub">${bounceRate ? bounceRate.toFixed(1) + "% · " : ""}removed automatically</div></div>`;
}

function homeCamps(s) {
  return `<div class="card-head"><div><h3>${s.focus ? "This campaign" : "Your campaigns"}</h3><p>${s.focus ? "Only this campaign's numbers are shown above" : "Running and paused campaigns"}</p></div><a class="btn sm" href="#/campaigns">All campaigns ${icon("chevR")}</a></div>
    ${s.active_campaigns.length ? s.active_campaigns.map((c) => {
      const pct = c.total ? Math.round((100 * c.contacted) / c.total) : 0;
      return `<a class="camp-card" href="#/campaigns/${c.id}/results">
        ${FX.ring(pct, { size: 52, stroke: 5, cls: c.status === "active" ? "" : "amber", inner: `${pct}%` })}
        <div class="grow"><div class="row" style="gap:8px"><span class="name">${esc(c.name)}</span>${statusPill(c.status)}</div>
          <div class="small muted" style="margin:2px 0 4px">${c.contacted} of ${c.total} contacted · ${plural(c.replied, "reply", "replies")} · ${c.reply_rate}% reply rate</div>
          ${hintLine(c.hint)}</div>${icon("chevR").replace("<svg", '<svg width="18" height="18" style="color:var(--muted)"')}</a>`;
    }).join("") : `<div class="empty" style="padding:36px 20px"><p>No campaigns running yet.</p><button class="btn primary sm" data-act="campaign">${icon("plus")} Create a campaign</button></div>`}`;
}

const FEED_KIND = {
  sent: ["send", "", (w) => `First email sent to ${w}`],
  followup: ["send", "", (w, i) => `Follow-up (email ${i.step}) sent to ${w}`],
  manual: ["reply", "", (w) => `You replied to ${w}`],
  reply: ["reply", "reply", (w) => `${w} replied`],
  unsub: ["ban", "unsub", (w) => `${w} unsubscribed`],
  bounce: ["bounce", "bounce", (w) => `Email to ${w} bounced`],
};
function feedHTML(items, fresh = false) {
  if (!items.length) return `<div class="empty" style="padding:40px 16px"><p style="margin:0">Nothing yet. Activity shows up here the moment your first email goes out.</p></div>`;
  return items.map((it, i) => {
    const [ic, cls, text] = FEED_KIND[it.kind] || FEED_KIND.sent;
    const hidden = !!homePref("cs-hide-names");
    const who = hidden ? `<b>${esc(maskName(it.name || it.email))}</b>`
      : `<b>${esc(it.name || it.email)}</b>${it.company ? ` <span class="muted">· ${esc(it.company)}</span>` : ""}`;
    const click = ["reply", "unsub", "manual"].includes(it.kind);
    return `<div class="feed-item ${fresh ? "new" : ""} ${click ? "click" : ""}" style="--i:${Math.min(i, 12)}" ${click ? `data-mail="${esc(it.email)}"` : ""}>
      <span class="feed-ico ${cls}">${icon(ic)}</span>
      <div><div class="t">${text(who, it)}</div><div class="m">${it.campaign ? esc(it.campaign) + " · " : ""}<span data-at="${it.at}">${ago(it.at)}</span></div></div></div>`;
  }).join("");
}
function bindFeed() {
  $$(".feed-item[data-mail]").forEach((el) => { el.onclick = () => { location.hash = `#/inbox/${encodeURIComponent(el.dataset.mail)}`; }; });
}

function bindHomeActions(root = view) {
  $$("[data-act]", root).forEach((b) => b.addEventListener("click", () => {
    const a = b.dataset.act;
    if (a === "account") addAccountWizard(() => router());
    else if (a === "leads") importWizard({ onDone: () => router() });
    else if (a === "campaign") newCampaign();
    else if (a === "launch") location.hash = "#/campaigns";
  }));
}

function statCard(label, value, sub, opts = {}) {
  const v = typeof value === "number" ? FX.num(value, { key: (opts.key || "st") + "-" + label, dec: opts.dec || 0, suffix: opts.suffix || "" }) : esc(value);
  return `<div class="card stat lift"><div class="label">${esc(label)}</div><div class="value">${v}</div><div class="sub">${esc(sub)}</div></div>`;
}

function statusPill(status) {
  const map = { draft: ["Draft", ""], active: ["Running", "ok"], paused: ["Paused", "warn"], completed: ["Finished", "info"] };
  const [label, cls] = map[status] || [status, ""];
  return `<span class="pill ${cls}">${status === "active" ? '<span class="dot pulse"></span>' : ""}${label}</span>`;
}

function hintLine(h) {
  if (!h) return "";
  const dot = { ok: "", wait: "warn", warn: "warn", bad: "bad", muted: "muted", done: "muted" }[h.tone] ?? "muted";
  return `<div class="hint-line"><span class="dot ${dot}"></span>${esc(h.text)}</div>`;
}

/* ================================================================ CAMPAIGNS LIST */

async function newCampaign(listIds) {
  const name = await promptDialog({ title: "New campaign", label: "Give your campaign a name", value: "My first campaign", ok: "Create campaign", hint: "Only you see this name. Example: \"Restaurants in Dubai\"." });
  if (name === null) return;
  try {
    const r = await POST("/api/campaigns", { name: name || "My campaign", list_ids: listIds || [] });
    location.hash = `#/campaigns/${r.id}/leads`;
  } catch (e) { toast(e.message, "bad"); }
}

async function viewCampaigns(my) {
  setTitle("Campaigns");
  const { campaigns } = await GET("/api/campaigns");
  if (stale(my)) return;
  view.innerHTML = `<div class="page">
    <div class="page-head"><div><h2>Campaigns</h2><p>A campaign sends a series of emails to your leads, one by one, at a safe pace.</p></div>
      <button class="btn primary" id="new-camp">${icon("plus")} New campaign</button></div>
    ${campaigns.length ? `<div class="card"><div class="table-wrap"><table class="table"><thead><tr><th>Campaign</th><th>Status</th><th style="width:220px">Progress</th><th>Sent</th><th>Replies</th><th></th></tr></thead><tbody>
      ${campaigns.map((c) => `<tr class="click" data-id="${c.id}" data-status="${c.status}">
        <td><div class="cell-main">${esc(c.name)}</div><div class="cell-sub">${hintLine(c.hint)}</div></td>
        <td>${statusPill(c.status)}</td>
        <td><div class="progress"><i style="width:${c.stats.total ? (100 * c.stats.contacted / c.stats.total) : 0}%"></i></div><div class="cell-sub">${c.stats.contacted} of ${plural(c.stats.total, "lead")} contacted</div></td>
        <td>${c.stats.sent}</td>
        <td>${c.stats.replied} <span class="cell-sub">(${c.stats.reply_rate}%)</span></td>
        <td class="nowrap" style="text-align:right">
          ${c.status === "active" ? `<button class="btn sm" data-pause="${c.id}">${icon("pause")} Pause</button>` : ""}
          ${c.status === "paused" ? `<button class="btn sm" data-resume="${c.id}">${icon("play")} Resume</button>` : ""}
          <button class="btn sm ghost" data-dup="${c.id}" title="Duplicate">${icon("copy")}</button>
          <button class="btn sm ghost danger" data-del="${c.id}" title="Delete">${icon("trash")}</button>
        </td></tr>`).join("")}
    </tbody></table></div></div>`
    : `<div class="card empty"><div class="art">${icon("send")}</div><h3>No campaigns yet</h3><p>Create your first campaign. We'll start you off with a ready-made email and two follow-ups that you can edit.</p><button class="btn primary" id="new-camp-2">${icon("plus")} Create campaign</button></div>`}
  </div>`;
  $("#new-camp").onclick = () => newCampaign();
  if ($("#new-camp-2")) $("#new-camp-2").onclick = () => newCampaign();
  $$("tr[data-id]").forEach((tr) => tr.addEventListener("click", (e) => {
    if (e.target.closest("button")) return;
    location.hash = `#/campaigns/${tr.dataset.id}/${tr.dataset.status === "draft" ? "leads" : "results"}`;
  }));
  $$("[data-pause]").forEach((b) => b.onclick = async () => { await POST(`/api/campaigns/${b.dataset.pause}/pause`); toast("Campaign paused."); router(); });
  $$("[data-resume]").forEach((b) => b.onclick = async () => { try { await POST(`/api/campaigns/${b.dataset.resume}/resume`); toast("Campaign resumed.", "ok"); router(); } catch (e) { toast(e.message, "bad"); } });
  $$("[data-dup]").forEach((b) => b.onclick = async () => { const r = await POST(`/api/campaigns/${b.dataset.dup}/duplicate`); toast("Copy created."); location.hash = `#/campaigns/${r.id}/leads`; });
  $$("[data-del]").forEach((b) => b.onclick = async () => {
    if (await confirmDialog({ title: "Delete this campaign?", text: "The campaign and its schedule will be removed. Emails already sent stay in your Gmail, and replies stay in your inbox here.", ok: "Delete", danger: true })) {
      await DEL(`/api/campaigns/${b.dataset.del}`); toast("Campaign deleted."); router();
    }
  });
  viewRefresh = () => { if (currentSection === "campaigns" && !document.querySelector(".modal-back")) viewCampaigns(renderId); };
}

/* ================================================================ CAMPAIGN DETAIL */

const DAY_LABELS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

async function viewCampaign(my, id, tab) {
  let c = await GET(`/api/campaigns/${id}`);
  if (stale(my)) return;
  const launched = c.status !== "draft";
  tab = tab || (launched ? "results" : "leads");
  setTitle(c.name);
  const tabs = [
    ...(launched ? [["results", "Results", ""]] : []),
    ["leads", "Leads", "1"], ["emails", "Emails", "2"], ["schedule", "Schedule", "3"], ["launch", launched ? "Status" : "Launch", "4"],
  ];
  view.innerHTML = `<div class="page">
    <a href="#/campaigns" class="small">${icon("back").replace("<svg", '<svg width="14" height="14" style="vertical-align:-2px"')} All campaigns</a>
    <div class="page-head" style="margin-top:8px;margin-bottom:10px">
      <div style="flex:1;min-width:280px">
        <div class="row"><input class="camp-title" id="camp-name" value="${esc(c.name)}" title="Click to rename">${statusPill(c.status)}</div>
        <div style="margin-top:4px" id="camp-hint">${hintLine(c.hint)}</div>
      </div>
      <div class="row"><span class="save-state" id="save-state"></span><span id="camp-actions"></span></div>
    </div>
    <div class="tabs">${tabs.map(([k, label, n]) => `<a class="tab ${tab === k ? "active" : ""}" href="#/campaigns/${id}/${k}">${n ? `<span class="n">${n}</span>` : ""}${label}</a>`).join("")}</div>
    <div id="tab-body"></div>
  </div>`;

  const renderActions = () => {
    const a = $("#camp-actions");
    if (!a) return;
    if (c.status === "draft") a.innerHTML = tab === "launch" ? "" : `<a class="btn primary" href="#/campaigns/${id}/launch">${icon("rocket")} Review & launch</a>`;
    else if (c.status === "active") a.innerHTML = `<button class="btn" id="btn-pause">${icon("pause")} Pause</button>`;
    else a.innerHTML = `<button class="btn primary" id="btn-resume">${icon("play")} Resume</button>`;
    if ($("#btn-pause")) $("#btn-pause").onclick = async () => { c = await POST(`/api/campaigns/${id}/pause`); toast("Campaign paused. Nothing more will be sent from it."); router(); };
    if ($("#btn-resume")) $("#btn-resume").onclick = async (e) => {
      await withBusy(e.currentTarget, "Resuming…", async () => {
        try { c = await POST(`/api/campaigns/${id}/resume`); toast("Campaign is running again.", "ok"); router(); } catch (err) { toast(err.message, "bad"); }
      });
    };
  };
  renderActions();

  const saveState = (t) => { const el = $("#save-state"); if (el) el.textContent = t; };
  const save = async (patch) => {
    saveState("Saving…");
    try {
      c = await PUT(`/api/campaigns/${id}`, patch);
      saveState("All changes saved");
      const h = $("#camp-hint"); if (h) h.innerHTML = hintLine(c.hint);
      return c;
    } catch (e) { saveState(""); toast(e.message, "bad"); throw e; }
  };
  const fitName = () => { const el = $("#camp-name"); if (el) el.size = Math.max(10, el.value.length + 1); };
  fitName();
  $("#camp-name").addEventListener("input", fitName);
  $("#camp-name").addEventListener("change", (e) => save({ name: e.target.value }).then(() => setTitle(c.name)));
  $("#camp-name").addEventListener("keydown", (e) => { if (e.key === "Enter") e.target.blur(); });

  const ctx = { id, get c() { return c; }, set c(v) { c = v; }, save, my };
  const body = $("#tab-body");
  if (tab === "leads") await tabLeads(ctx, body);
  else if (tab === "emails") await tabEmails(ctx, body);
  else if (tab === "schedule") await tabSchedule(ctx, body);
  else if (tab === "launch") await tabLaunch(ctx, body);
  else await tabResults(ctx, body);
}

/* ---------- tab: leads */
async function tabLeads(ctx, body) {
  const { lists } = await GET("/api/lists");
  if (stale(ctx.my)) return;
  const render = () => {
    const c = ctx.c;
    body.innerHTML = `<div class="grid cols-2" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
      <div class="card card-pad">
        <h3>Who should get this campaign?</h3>
        <p class="muted" style="margin-top:4px">Tick one or more lead lists. If someone is in several lists, they are only emailed once.</p>
        <div class="stack" style="margin:16px 0">
          ${lists.length ? lists.map((l) => `<label class="option-card ${c.list_ids.includes(l.id) ? "on" : ""}">
              <input type="checkbox" data-list="${l.id}" ${c.list_ids.includes(l.id) ? "checked" : ""}>
              <div class="grow"><div class="cell-main">${esc(l.name)}</div><div class="cell-sub">${plural(l.count, "lead")}${l.campaigns.filter((n) => n !== c.name).length ? " · also used in " + esc(l.campaigns.filter((n) => n !== c.name).join(", ")) : ""}</div></div>
            </label>`).join("") : `<div class="banner">${icon("info")}<div>You don't have any leads yet. Import a spreadsheet to get started.</div></div>`}
        </div>
        <button class="btn" id="imp">${icon("upload")} Import new leads</button>
      </div>
      <div class="card card-pad">
        <div class="stat" style="padding:0"><div class="label">People in this campaign</div><div class="value">${c.stats.total}</div>
        <div class="sub">${c.stats.total ? "Leads on your do-not-contact list are skipped automatically." : "Pick a list on the left."}</div></div>
        <div class="divider"></div>
        <p class="small muted">Tip: start with a small list (20–50 people) to test your emails before sending to everyone.</p>
        <a class="btn primary" href="#/campaigns/${ctx.id}/emails" style="margin-top:8px">Next: write your emails ${icon("chevR")}</a>
      </div></div>`;
    $$("[data-list]", body).forEach((cb) => cb.addEventListener("change", async () => {
      const ids = $$("[data-list]", body).filter((x) => x.checked).map((x) => +x.dataset.list);
      await ctx.save({ list_ids: ids });
      render();
    }));
    $("#imp", body).onclick = () => importWizard({
      onDone: async (res) => {
        const r = await GET("/api/lists");
        lists.splice(0, lists.length, ...r.lists);
        if (res && res.list_id && !ctx.c.list_ids.includes(res.list_id)) await ctx.save({ list_ids: [...ctx.c.list_ids, res.list_id] });
        render();
      },
    });
  };
  render();
}

/* ---------- tab: emails (sequence editor) */
const SPAM_WORDS = ["free", "guarantee", "guaranteed", "act now", "limited time", "urgent", "winner", "cash", "100%", "risk-free", "risk free",
  "click here", "buy now", "order now", "special promotion", "no obligation", "double your", "earn money", "make money", "$$$", "best price",
  "cheap", "discount", "offer expires", "congratulations", "dear friend", "exclusive deal", "once in a lifetime", "lowest price", "miracle",
  "fast cash", "loan", "bonus", "apply now", "call now", "not spam", "this isn't spam", "100% free", "no cost", "incredible deal"];
const OK_CAPS = /^(HTML|HTTP|HTTPS|SEO|USA|UK|UAE|CEO|CTO|CFO|COO|LLC|LTD|ASAP|FAQ|API|CRM|B2B|B2C|SAAS|SMS|PDF|ROI|KPI|AI|IT|PR|HR)$/;

function scoreEmail(subject, body, followup) {
  const text = (body || "").replace(/\{\{\s*signature\s*\}\}/gi, "").replace(/\{\{[^}]*\}\}/g, "Name").replace(/\{([^{}]*\|[^{}]*)\}/g, (m, a) => a.split("|")[0]);
  const words = text.trim().split(/\s+/).filter(Boolean).length;
  const items = [];
  let score = 100;
  if (words < 20) { score -= 8; items.push(["warn", `Very short (${words} words). Add a line about why you're reaching out.`]); }
  else if (words <= 125) items.push(["ok", `Good length: ${words} words.`]);
  else if (words <= 200) { score -= 12; items.push(["warn", `A bit long (${words} words). Under 125 words gets more replies.`]); }
  else { score -= 22; items.push(["bad", `Too long (${words} words). Aim for under 125.`]); }
  const personal = /\{\{\s*(?!signature\b|sender_)[a-z0-9_]+/i.test((subject || "") + " " + (body || ""));
  if (personal) items.push(["ok", "Personalised with each lead's details."]);
  else { score -= 15; items.push(["bad", "Not personalised. Add {{first_name}} or {{company}}."]); }
  const hay = ((subject || "") + " " + text).toLowerCase();
  const found = SPAM_WORDS.filter((w) => new RegExp(`(^|[^a-z])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z]|$)`, "i").test(hay));
  if (found.length) { score -= Math.min(30, found.length * 8); items.push([found.length > 2 ? "bad" : "warn", `Spam-filter words: ${found.slice(0, 5).map((w) => `"${w}"`).join(", ")}.`]); }
  else items.push(["ok", "No spam-filter trigger words."]);
  const links = (text.match(/https?:\/\/|www\./gi) || []).length;
  if (links > 1) { score -= 12; items.push(["warn", `${links} links. Use one at most.`]); }
  else if (links === 1 && !followup) { score -= 4; items.push(["warn", "Has a link. First emails without links reach the inbox more often."]); }
  else items.push(["ok", "No extra links."]);
  const caps = (text.match(/\b[A-Z]{4,}\b/g) || []).filter((w) => !OK_CAPS.test(w)).length;
  const excl = ((subject || "") + text).split("!").length - 1;
  if (caps || excl > 1) {
    score -= Math.min(15, caps * 5 + Math.max(0, excl - 1) * 4);
    items.push(["warn", `${caps ? `${caps} ALL-CAPS word${caps > 1 ? "s" : ""}` : ""}${caps && excl > 1 ? " and " : ""}${excl > 1 ? `${excl} exclamation marks` : ""}. Calm text reads as more personal.`]);
  }
  if (/\?/.test(text)) items.push(["ok", "Asks a question, so replying is easy."]);
  else { score -= 10; items.push(["warn", "No question. End with one simple question."]); }
  if (!followup || (subject || "").trim()) {
    const sw = (subject || "").trim().split(/\s+/).filter(Boolean).length;
    if (!(subject || "").trim()) { score -= 20; items.push(["bad", "Missing subject line."]); }
    else if (sw > 9 || subject.length > 60) { score -= 8; items.push(["warn", "Long subject. 2–7 words works best."]); }
    else items.push(["ok", "Subject length is good."]);
  }
  score = Math.max(0, Math.min(100, Math.round(score)));
  const grade = score >= 85 ? ["Great", "ok"] : score >= 70 ? ["Good", "ok"] : score >= 50 ? ["Needs work", "warn"] : ["Risky", "bad"];
  items.sort((a, b) => ({ bad: 0, warn: 1, ok: 2 }[a[0]] - { bad: 0, warn: 1, ok: 2 }[b[0]]));
  return { score, grade, items };
}

async function tabEmails(ctx, body) {
  let steps = ctx.c.steps.map((s) => ({ subject: s.subject, body: s.body, delay_days: s.delay_days, variants: (s.variants || []).map((v) => ({ ...v })) }));
  let sel = 0, ver = 0;
  let leadIndex = 0;
  let lastField = null;
  let customKeys = [];
  const L = "ABCD";
  const cur = () => (ver === 0 ? steps[sel] : steps[sel].variants[ver - 1]);

  const doSave = debounce(() => ctx.save({ steps }), 900);
  const doPreview = debounce(() => preview(), 500);
  const doScore = debounce(() => renderScore(), 250);

  body.innerHTML = `<div class="seq">
    <div><div class="seq-list" id="seq-list"></div>
      <button class="btn" id="add-step" style="margin-top:12px;width:100%">${icon("plus")} Add a follow-up email</button>
      <div class="card card-pad small" style="margin-top:16px">
        <h4 style="margin-bottom:6px">Tips for good emails</h4>
        <ul style="padding-left:18px;margin:0;color:var(--text-2)">
          <li>Keep it short: under 120 words.</li>
          <li>Write like a person, not an ad. No ALL CAPS, "FREE!!!", or many links.</li>
          <li>Use their first name and company to make it personal.</li>
          <li>Ask one simple question at the end.</li>
          <li>Not sure which wording works? Use <b>A/B test</b> to try two versions.</li>
        </ul>
      </div>
    </div>
    <div class="stack">
      <div class="card card-pad" id="editor"></div>
      <div class="card card-pad" id="score"></div>
      <div class="preview" id="preview"></div>
    </div></div>`;

  const renderList = () => {
    $("#seq-list", body).innerHTML = steps.map((s, i) => `
      ${i > 0 ? `<div class="seq-wait">${icon("clock").replace("<svg", '<svg width="14" height="14"')} Wait <input type="number" min="0" max="365" value="${s.delay_days}" data-delay="${i}"> days, then</div>` : ""}
      <button class="seq-step ${i === sel ? "active" : ""}" data-step="${i}">
        <b>${i === 0 ? "Email 1 (first email)" : `Email ${i + 1} (follow-up)`}${s.variants.length ? `<span class="pill info ab-pill">A/B${s.variants.length > 1 ? "/" + L.slice(2, s.variants.length + 1).split("").join("/") : ""}</span>` : ""}</b>
        <span>${esc(i > 0 && !s.subject.trim() ? "Reply in same thread" : s.subject || "No subject yet")}</span>
      </button>`).join("");
    $$("[data-step]", body).forEach((b) => b.onclick = () => { sel = +b.dataset.step; ver = 0; renderList(); renderEditor(); preview(); });
    $$("[data-delay]", body).forEach((inp) => inp.addEventListener("input", () => {
      steps[+inp.dataset.delay].delay_days = Math.max(0, parseInt(inp.value || "0", 10) || 0);
      doSave();
    }));
  };

  const varChips = () => {
    const base = [["first_name", "First name"], ["last_name", "Last name"], ["company", "Company"], ["email", "Email"], ["signature", "Signature"]];
    const extra = customKeys.filter((k) => !base.some(([b]) => b === k)).slice(0, 8).map((k) => [k, k.replace(/_/g, " ")]);
    return [...base, ...extra].map(([k, label]) => `<button class="chip" data-var="${esc(k)}" title="Inserts {{${esc(k)}}}">+ ${esc(label)}</button>`).join("") +
      `<button class="chip" data-spin title="Picks one option at random for each person">+ Random greeting</button>`;
  };
  const bindChips = () => {
    $$("[data-var]", body).forEach((b) => b.onclick = () => insertAtCursor(lastField || $("#f-body", body), `{{${b.dataset.var}${b.dataset.var === "first_name" ? "|there" : ""}}}`));
    const sp = $("[data-spin]", body); if (sp) sp.onclick = () => insertAtCursor(lastField || $("#f-body", body), "{Hi|Hello|Hey}");
  };

  const renderEditor = () => {
    const st = steps[sel];
    const n = st.variants.length + 1;
    if (ver >= n) ver = 0;
    const s = cur();
    $("#editor", body).innerHTML = `
      <div class="row between" style="margin-bottom:12px"><h3>${sel === 0 ? "Email 1" : `Email ${sel + 1}`}${n > 1 ? ` <span class="muted" style="font-weight:500">· version ${L[ver]}</span>` : ""}</h3>
        <div class="row">${sel > 0 && ver === 0 ? `<button class="btn sm ghost danger" id="del-step">${icon("trash")} Remove email</button>` : ""}
        <button class="btn sm" id="test-step">${icon("send")} Send me a test</button></div></div>
      <div class="ab-bar">
        ${n > 1 ? `<div class="seg">${Array.from({ length: n }, (_, i) => `<button data-ver="${i}" class="${i === ver ? "on" : ""}">Version ${L[i]}</button>`).join("")}</div>` : ""}
        ${n < 4 ? `<button class="btn sm ${n === 1 ? "" : "ghost"}" id="add-ver">${icon("split")} ${n === 1 ? "A/B test this email" : "Add version " + L[n]}</button>` : ""}
        ${ver > 0 ? `<button class="btn sm ghost danger" id="del-ver">${icon("trash")} Remove version ${L[ver]}</button>` : ""}
        ${n > 1 ? `<span class="small muted">Leads are split evenly between versions. Results show which one gets more replies.</span>` : ""}
      </div>
      <label class="field">Subject line
        ${sel > 0 ? `<span class="hint">Leave empty to send this as a reply in the same email thread (recommended for follow-ups).</span>` : `<span class="hint">Short and personal works best, e.g. "Quick question, {{first_name}}".</span>`}
        <input type="text" id="f-subject" value="${esc(s.subject)}" placeholder="${sel > 0 ? "(empty = same thread)" : "Subject"}"></label>
      <div class="var-bar"><span class="small muted">Insert:</span>${varChips()}</div>
      <textarea id="f-body" class="editor-body" spellcheck="true">${esc(s.body)}</textarea>
      <details style="margin-top:10px"><summary class="small">How do the {{curly brackets}} work?</summary>
        <div class="small" style="margin-top:8px;color:var(--text-2)">
          <p><code>{{first_name}}</code> is replaced with each person's first name from your spreadsheet. Any column from your file works, e.g. <code>{{city}}</code>.</p>
          <p><code>{{first_name|there}}</code> uses "there" when the first name is missing, so you get "Hi there," instead of "Hi ,".</p>
          <p><code>{Hi|Hello|Hey}</code> picks one at random for each person, so not every email is identical.</p>
          <p><code>{{signature}}</code> is replaced with the signature from your email account settings.</p>
        </div></details>`;
    const subj = $("#f-subject", body), txt = $("#f-body", body);
    lastField = txt;
    [subj, txt].forEach((el) => el.addEventListener("focus", () => { lastField = el; }));
    subj.addEventListener("input", () => {
      cur().subject = subj.value; doSave(); doPreview(); doScore();
      if (ver === 0) { const sp = $(`[data-step="${sel}"] span`, body); if (sp) sp.textContent = sel > 0 && !subj.value.trim() ? "Reply in same thread" : subj.value || "No subject yet"; }
    });
    txt.addEventListener("input", () => { cur().body = txt.value; doSave(); doPreview(); doScore(); });
    bindChips();
    $$("[data-ver]", body).forEach((b) => b.onclick = () => { ver = +b.dataset.ver; renderEditor(); preview(); });
    if ($("#add-ver", body)) $("#add-ver", body).onclick = () => {
      st.variants.push({ subject: st.subject, body: st.body });
      ver = st.variants.length; doSave.flush(); renderList(); renderEditor(); preview();
      toast(`Version ${L[ver]} added. Change its wording so you can see which one gets more replies.`);
      const t = $("#f-body", body); if (t) t.focus();
    };
    if ($("#del-ver", body)) $("#del-ver", body).onclick = async () => {
      if (!(await confirmDialog({ title: `Remove version ${L[ver]}?`, text: "Leads who would have got this version get the others instead.", ok: "Remove", danger: true }))) return;
      st.variants.splice(ver - 1, 1); ver = 0; doSave.flush(); renderList(); renderEditor(); preview();
    };
    if ($("#del-step", body)) $("#del-step", body).onclick = async () => {
      if (!(await confirmDialog({ title: `Remove email ${sel + 1}?`, text: "This follow-up will be removed from the campaign.", ok: "Remove", danger: true }))) return;
      steps.splice(sel, 1); sel = Math.max(0, sel - 1); ver = 0; doSave.flush(); renderList(); renderEditor(); preview();
    };
    $("#test-step", body).onclick = (e) => sendTest(e.currentTarget);
    renderScore();
  };

  const renderScore = () => {
    const box = $("#score", body);
    if (!box) return;
    const s = cur();
    const r = scoreEmail(s.subject, s.body, sel > 0);
    const cls = r.score >= 80 ? "green" : r.score >= 55 ? "amber" : "red";
    const list = `<div class="score-list">${r.items.map(([t, msg]) => `<div class="score-item ${t}">${icon(t === "ok" ? "checkCircle" : "alert")}<span>${esc(msg)}</span></div>`).join("")}</div>`;
    const fg = $(".ring-fg", box);
    if (fg) {
      const c = parseFloat(fg.style.getPropertyValue("--c"));
      fg.style.animation = "none"; fg.style.transition = "stroke-dashoffset .6s cubic-bezier(.16,1,.3,1)";
      fg.style.strokeDashoffset = c * (1 - r.score / 100);
      const ring = $(".ring", box); ring.className = "ring " + cls;
      $(".ring-in", box).innerHTML = `${r.score}<small>score</small>`;
      $(".score-grade", box).className = "pill score-grade " + r.grade[1];
      $(".score-grade", box).textContent = r.grade[0];
      $(".score-list", box).outerHTML = list;
      return;
    }
    box.innerHTML = `<div class="row between" style="margin-bottom:12px"><h3>${icon("sparkles").replace("<svg", '<svg width="16" height="16" style="vertical-align:-3px;color:var(--primary)"')} Email health check</h3><span class="pill score-grade ${r.grade[1]}">${r.grade[0]}</span></div>
      <div class="score-card">${FX.ring(r.score, { size: 78, stroke: 8, cls, inner: `${r.score}<small>score</small>` })}${list}</div>`;
  };

  const insertAtCursor = (el, text) => {
    const start = el.selectionStart ?? el.value.length, end = el.selectionEnd ?? el.value.length;
    el.value = el.value.slice(0, start) + text + el.value.slice(end);
    el.focus();
    el.selectionStart = el.selectionEnd = start + text.length;
    el.dispatchEvent(new Event("input"));
  };

  const preview = async () => {
    let p;
    try { p = await POST(`/api/campaigns/${ctx.id}/preview`, { step: sel, steps, lead_index: leadIndex, variant: ver }); } catch (e) { return; }
    if (!$("#preview", body)) return;
    const keysChanged = JSON.stringify(p.custom_keys) !== JSON.stringify(customKeys);
    customKeys = p.custom_keys;
    if (keysChanged) { const vb = $(".var-bar", body); if (vb) { vb.innerHTML = `<span class="small muted">Insert:</span>${varChips()}`; bindChips(); } }
    const who = p.is_sample ? "an example person (add leads to see real ones)" : `${esc([p.lead.first_name, p.lead.last_name].filter(Boolean).join(" ") || p.lead.email)}`;
    $("#preview", body).innerHTML = `
      <div class="preview-head">
        <div class="row between" style="margin-bottom:8px"><b>${icon("eye").replace("<svg", '<svg width="15" height="15" style="vertical-align:-3px"')} Preview for ${who}${steps[sel].variants.length ? ` · version ${L[ver]}` : ""}</b>
          ${p.lead_total > 1 ? `<span class="row" style="gap:4px"><button class="btn sm icon" id="pv-prev">${icon("chevL")}</button><span class="small muted">${(leadIndex % p.lead_total) + 1} / ${p.lead_total}</span><button class="btn sm icon" id="pv-next">${icon("chevR")}</button></span>` : ""}</div>
        <div><span>From</span><span>${esc(p.from)}</span></div>
        <div><span>To</span><span>${esc(p.lead.email)}</span></div>
        <div><span>Subject</span><b>${esc(p.subject)}</b></div>
      </div>
      ${p.missing.length ? `<div class="banner warn" style="margin:12px 16px 0">${icon("alert")}<div>This person has no <b>${p.missing.map(esc).join(", ")}</b>, so it shows up empty. Add a fallback like <code>{{${esc(p.missing[0])}|something}}</code>.</div></div>` : ""}
      <div class="preview-body">${esc(p.body)}</div>`;
    if ($("#pv-prev", body)) $("#pv-prev", body).onclick = () => { leadIndex = (leadIndex - 1 + p.lead_total) % p.lead_total; preview(); };
    if ($("#pv-next", body)) $("#pv-next", body).onclick = () => { leadIndex = (leadIndex + 1) % p.lead_total; preview(); };
  };

  const sendTest = async (btn) => {
    const accounts = (await GET("/api/accounts")).accounts;
    if (!accounts.length) { toast("Connect an email account first.", "bad"); return; }
    const to = await promptDialog({ title: "Send a test email", label: "Send the test to", value: accounts[0].email, ok: "Send test", hint: "The test uses your first lead's details so you see exactly what they'll get." });
    if (!to) return;
    await withBusy(btn, "Sending…", async () => {
      try { const r = await POST(`/api/campaigns/${ctx.id}/test`, { step: sel, steps, to, variant: ver }); toast(`Test email sent to ${r.sent_to}. Check your inbox.`, "ok"); }
      catch (e) { toast(e.message, "bad"); }
    });
  };

  $("#add-step", body).onclick = () => {
    if (steps.length >= 20) { toast("That's a lot of follow-ups. 2–4 emails in total usually works best."); return; }
    steps.push({ subject: "", body: "Hi {{first_name|there}},\n\n\n\n{{signature}}", delay_days: 3, variants: [] });
    sel = steps.length - 1; ver = 0; doSave.flush(); renderList(); renderEditor(); preview();
    const t = $("#f-body", body); if (t) { t.focus(); t.selectionStart = t.selectionEnd = t.value.indexOf("\n\n") + 2; }
  };

  renderList(); renderEditor(); preview();
}

/* ---------- tab: schedule */
async function tabSchedule(ctx, body) {
  const { accounts } = await GET("/api/accounts");
  if (stale(ctx.my)) return;
  const render = () => {
    const c = ctx.c;
    const perDay = Math.min(c.daily_limit, accounts.filter((a) => c.account_ids.includes(a.id)).reduce((t, a) => t + a.daily_limit, 0));
    body.innerHTML = `<div class="grid cols-2" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
      <div class="stack">
        <div class="card card-pad">
          <h3>Send from</h3><p class="muted" style="margin:4px 0 12px">If you pick several accounts, the emails are spread across them.</p>
          ${accounts.length ? `<div class="stack">${accounts.map((a) => `<label class="option-card ${c.account_ids.includes(a.id) ? "on" : ""}">
            <input type="checkbox" data-acct="${a.id}" ${c.account_ids.includes(a.id) ? "checked" : ""}>
            <div class="grow"><div class="cell-main">${esc(a.email)}</div><div class="cell-sub">Up to ${a.limit_today} emails today${a.warming ? ` (warming up to ${a.daily_limit}/day)` : ""}${a.status !== "ok" ? " · has a problem" : ""}${a.paused ? " · paused" : ""}</div></div>
          </label>`).join("")}</div>` : `<div class="banner warn">${icon("alert")}<div class="grow">No email account connected yet.</div><button class="btn sm primary" id="add-acct">Connect Gmail</button></div>`}
        </div>
        <div class="card card-pad">
          <h3>When to send</h3><p class="muted" style="margin:4px 0 12px">Emails only go out on these days and hours (your computer's clock). Weekday business hours get the most replies.</p>
          <div class="days">${DAY_LABELS.map((d, i) => `<button class="day ${c.days.includes(i) ? "on" : ""}" data-day="${i}">${d}</button>`).join("")}</div>
          <div class="row" style="margin-top:14px">
            <label class="field">From<input type="time" id="t-start" value="${esc(c.start_time)}" style="width:140px"></label>
            <label class="field">Until<input type="time" id="t-end" value="${esc(c.end_time)}" style="width:140px"></label>
          </div>
        </div>
        <div class="card card-pad">
          <h3>Limits & behaviour</h3>
          <div class="stack" style="margin-top:12px">
            <label class="field">Most emails per day for this campaign
              <span class="hint">Includes follow-ups. Each email account also has its own daily limit to keep it safe.</span>
              <input type="number" id="daily" min="1" max="10000" value="${c.daily_limit}"></label>
            <label class="toggle"><input type="checkbox" id="stop" ${c.stop_on_reply ? "checked" : ""}><span class="switch"></span>
              <span>Stop emailing a person once they reply <span class="hint">(strongly recommended)</span></span></label>
          </div>
        </div>
      </div>
      <div class="stack">
        <div class="card card-pad">
          <h3>What to expect</h3>
          <p class="muted small" style="margin-top:6px">${c.stats.pending} people still to contact × ${plural(c.steps.length, "email")} each.</p>
          <div class="stat" style="padding:8px 0 0"><div class="value">${c.estimate_days ? "≈ " + plural(c.estimate_days, "day") : "—"}</div>
          <div class="sub">to finish, sending up to ${perDay || 0} emails a day and waiting the days you set between follow-ups</div></div>
          <div class="divider"></div>
          <p class="small" style="color:var(--text-2)">${icon("info").replace("<svg", '<svg width="14" height="14" style="vertical-align:-2px"')} Emails are sent one at a time, a few minutes apart, so they look natural. Your computer needs to be on with Campaign Studio open (it can be minimised).</p>
        </div>
        <a class="btn primary" href="#/campaigns/${ctx.id}/launch">Next: review & launch ${icon("chevR")}</a>
      </div></div>`;
    $$("[data-acct]", body).forEach((cb) => cb.addEventListener("change", async () => {
      await ctx.save({ account_ids: $$("[data-acct]", body).filter((x) => x.checked).map((x) => +x.dataset.acct) }); render();
    }));
    $$("[data-day]", body).forEach((b) => b.onclick = async () => {
      const d = +b.dataset.day;
      const days = c.days.includes(d) ? c.days.filter((x) => x !== d) : [...c.days, d].sort();
      await ctx.save({ days }); render();
    });
    $("#t-start", body).addEventListener("change", (e) => ctx.save({ start_time: e.target.value }));
    $("#t-end", body).addEventListener("change", (e) => ctx.save({ end_time: e.target.value }));
    $("#daily", body).addEventListener("change", async (e) => { await ctx.save({ daily_limit: +e.target.value || 50 }); render(); });
    $("#stop", body).addEventListener("change", (e) => ctx.save({ stop_on_reply: e.target.checked }));
    if ($("#add-acct", body)) $("#add-acct", body).onclick = () => addAccountWizard(() => router());
  };
  render();
}

/* ---------- tab: launch */
async function tabLaunch(ctx, body) {
  const [{ problems }, { accounts }, { lists }] = await Promise.all([GET(`/api/campaigns/${ctx.id}/check`), GET("/api/accounts"), GET("/api/lists")]);
  if (stale(ctx.my)) return;
  const c = ctx.c;
  const usedAccts = accounts.filter((a) => c.account_ids.includes(a.id)).map((a) => a.email);
  const usedLists = lists.filter((l) => c.list_ids.includes(l.id)).map((l) => l.name);
  const item = (ok, html) => `<div class="launch-item ${ok ? "ok" : "bad"}">${icon(ok ? "checkCircle" : "alert")}<div>${html}</div></div>`;
  body.innerHTML = `<div class="grid cols-2" style="grid-template-columns:minmax(0,1.4fr) minmax(0,1fr)">
    <div class="card card-pad">
      <h3>${c.status === "draft" ? "Ready to launch?" : "Campaign summary"}</h3>
      <div class="launch-list" style="margin-top:16px">
        ${item(c.stats.total > 0, `<b>${plural(c.stats.total, "person", "people")}</b> from ${usedLists.length ? esc(usedLists.join(", ")) : "no list yet"} <a href="#/campaigns/${ctx.id}/leads">change</a>`)}
        ${item(c.steps.length > 0, `<b>${plural(c.steps.length, "email")}</b> in the sequence: ${c.steps.map((s, i) => i === 0 ? "first email" : `follow-up after ${plural(s.delay_days, "day")}`).join(", ")} <a href="#/campaigns/${ctx.id}/emails">edit</a>`)}
        ${item(usedAccts.length > 0, `Sending from <b>${usedAccts.length ? esc(usedAccts.join(", ")) : "no account yet"}</b> <a href="#/campaigns/${ctx.id}/schedule">change</a>`)}
        ${item(c.days.length > 0, `${c.days.map((d) => DAY_LABELS[d]).join(", ") || "No days"}, ${esc(c.start_time)}–${esc(c.end_time)}, up to ${c.daily_limit} emails a day <a href="#/campaigns/${ctx.id}/schedule">change</a>`)}
        ${item(true, c.stop_on_reply ? "Stops automatically when someone replies" : "Keeps sending even after replies")}
      </div>
      ${problems.length ? `<div class="banner bad" style="margin-top:18px">${icon("alert")}<div><b>Fix these first:</b><ul style="margin:6px 0 0;padding-left:18px">${problems.map((p) => `<li>${esc(p)}</li>`).join("")}</ul></div></div>` : ""}
    </div>
    <div class="stack">
      <div class="card card-pad">
        <h4>1. Send yourself a test</h4>
        <p class="small muted" style="margin:4px 0 10px">See exactly what your leads will get, in your own inbox.</p>
        <button class="btn" id="test">${icon("send")} Send test email</button>
      </div>
      <div class="card card-pad">
        ${c.status === "draft" ? `<h4>2. Launch</h4>
          <p class="small muted" style="margin:4px 0 12px">Sending starts at the next sending time. You can pause any time.</p>
          <button class="btn primary lg" id="launch" ${problems.length ? "disabled" : ""}>${icon("rocket")} Launch campaign</button>`
        : `<h4>Status</h4><div style="margin:8px 0 12px">${statusPill(c.status)}</div>${hintLine(c.hint)}
          <div class="row" style="margin-top:14px">${c.status === "active" ? `<button class="btn" id="pause">${icon("pause")} Pause</button>` : `<button class="btn primary" id="resume">${icon("play")} Resume</button>`}
          <a class="btn" href="#/campaigns/${ctx.id}/results">See results</a></div>`}
      </div>
    </div></div>`;
  $("#test", body).onclick = async (e) => {
    const btn = e.currentTarget;
    const to = await promptDialog({ title: "Send a test email", label: "Send the test to", value: accounts[0] ? accounts[0].email : "", ok: "Send test" });
    if (!to) return;
    await withBusy(btn, "Sending…", async () => {
      try { const r = await POST(`/api/campaigns/${ctx.id}/test`, { step: 0, to }); toast(`Test sent to ${r.sent_to}.`, "ok"); } catch (err) { toast(err.message, "bad"); }
    });
  };
  if ($("#launch", body)) $("#launch", body).onclick = async (e) => {
    if (!(await confirmDialog({ title: "Launch this campaign?", text: `Campaign Studio will start emailing ${plural(c.stats.total, "person", "people")}, a few at a time, during your sending hours. You can pause whenever you like.`, ok: "Yes, launch it" }))) return;
    try { await POST(`/api/campaigns/${ctx.id}/launch`); FX.confetti({ count: 180 }); toast("Campaign launched! It will start sending during your sending hours.", "ok"); location.hash = `#/campaigns/${ctx.id}/results`; refreshChrome(); }
    catch (err) { toast(err.message, "bad"); }
  };
  if ($("#pause", body)) $("#pause", body).onclick = async () => { await POST(`/api/campaigns/${ctx.id}/pause`); toast("Paused."); router(); };
  if ($("#resume", body)) $("#resume", body).onclick = async () => { try { await POST(`/api/campaigns/${ctx.id}/resume`); toast("Running again.", "ok"); router(); } catch (err) { toast(err.message, "bad"); } };
}

/* ---------- tab: results */
const LEAD_STATUS = {
  pending: ["Not contacted yet", ""], active: ["In progress", "info"], completed: ["Sequence finished", ""],
  replied: ["Replied", "ok"], bounced: ["Bounced", "bad"], unsubscribed: ["Unsubscribed", "warn"],
  failed: ["Failed", "bad"], skipped: ["Skipped", ""],
};
const INTEREST = { interested: ["Interested", "ok"], meeting: ["Meeting booked", "ok"], later: ["Maybe later", "warn"], not_interested: ["Not interested", ""], wrong_person: ["Wrong person", ""] };

async function tabResults(ctx, body) {
  let filter = "", offset = 0, rows = [], total = 0;
  const c = ctx.c;
  const stepsHTML = (cc) => `<div class="card-head"><div><h3>Emails in this campaign</h3><p>Replies are counted for the last email each person got before replying</p></div></div>
      <div class="card-body" style="padding-top:8px;padding-bottom:8px">${cc.steps.map((st, i) => {
        const ss = cc.step_stats[i] || { sent: 0, replies: 0, variants: [] };
        const versions = [{ subject: st.subject }].concat(st.variants || []);
        const head = `<div class="row between" style="padding:10px 0 4px"><div><b>Email ${i + 1}</b> <span class="cell-sub">${i === 0 ? "first email" : `after ${plural(st.delay_days, "day")}`}</span></div>
          <span class="small"><b>${ss.sent}</b> <span class="muted">sent</span> · <b>${ss.replies}</b> <span class="muted">replies</span></span></div>`;
        if ((ss.variants || []).length <= 1) return head + `<div class="cell-sub" style="padding-bottom:10px;border-bottom:1px solid var(--border)">${esc(i > 0 && !st.subject.trim() ? "(reply in same thread)" : st.subject)}</div>`;
        const best = Math.max(1, ...ss.variants.map((v) => v.rate));
        return head + ss.variants.map((v) => `<div class="variant-row ${v.winner ? "win" : ""}">
          <span class="v">${v.label}</span>
          <span class="cell-sub" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc((versions[v.variant] || {}).subject || (i > 0 ? "(reply in same thread)" : ""))}</span>
          <span class="small"><b>${v.sent}</b> sent</span><span class="small"><b>${v.replies}</b> replies</span>
          <span class="row" style="gap:8px;flex-wrap:nowrap"><span class="progress" style="flex:1;min-width:40px"><i style="width:${(100 * v.rate) / best}%"></i></span><b class="small">${v.rate}%</b>${v.winner ? `<span class="pill grad ab-pill">${icon("trophy").replace("<svg", '<svg width="11" height="11"')} Winner</span>` : ""}</span>
        </div>`).join("") + `<div class="small muted" style="padding:4px 0 10px;border-bottom:1px solid var(--border)">${ss.variants.every((v) => v.sent >= 20) ? "" : "A winner is picked once every version has been sent at least 20 times."}</div>`;
      }).join("")}</div>`;
  const statsHTML = (s) => `
      ${statCard("People", s.total, `${s.pending} not contacted yet`)}
      ${statCard("Contacted", s.contacted, `${s.sent} emails sent · ${s.sent_today} today`)}
      ${statCard("Replied", s.replied, `${s.reply_rate}% reply rate`)}
      ${statCard("Interested", s.interested, "marked in your inbox")}
      ${statCard("Bounced", s.bounced, `${s.unsubscribed} unsubscribed`)}`;
  body.innerHTML = `
    <div class="grid stats" style="margin-bottom:16px" id="res-stats">${statsHTML(c.stats)}</div>
    <div class="card" style="margin-bottom:16px" id="res-steps">${stepsHTML(c)}</div>
    <div class="card"><div class="card-head" style="flex-wrap:wrap"><h3>People</h3><div class="chips" id="filters">
      ${[["", "All"], ["pending", "Not contacted"], ["active", "In progress"], ["replied", "Replied"], ["completed", "Finished"], ["bounced", "Bounced"], ["unsubscribed", "Unsubscribed"]].map(([k, l]) => `<button class="chip ${k === filter ? "active" : ""}" data-f="${k}">${l}</button>`).join("")}
    </div></div><div class="table-wrap" id="cl-table"></div></div>`;

  const load = async (append) => {
    const r = await GET(`/api/campaigns/${ctx.id}/leads?status=${filter}&offset=${offset}`);
    total = r.total;
    rows = append ? rows.concat(r.leads) : r.leads;
    const steps = c.steps.length;
    $("#cl-table", body).innerHTML = rows.length ? `<table class="table"><thead><tr><th>Person</th><th>Status</th><th>Progress</th><th>Next email</th><th>Last sent</th></tr></thead><tbody>
      ${rows.map((l) => {
        const [lab, cls] = LEAD_STATUS[l.status] || [l.status, ""];
        const name = [l.first_name, l.last_name].filter(Boolean).join(" ");
        return `<tr class="${l.replied_at ? "click" : ""}" data-email="${esc(l.email)}">
          <td><div class="cell-main">${esc(name || l.email)}</div><div class="cell-sub">${esc(name ? l.email : "")}${l.company ? (name ? " · " : "") + esc(l.company) : ""}</div></td>
          <td><span class="pill ${cls}" ${l.error ? `title="${esc(l.error)}"` : ""}>${lab}</span>${l.interest && INTEREST[l.interest] ? ` <span class="pill ${INTEREST[l.interest][1]}">${INTEREST[l.interest][0]}</span>` : ""}</td>
          <td class="nowrap">${Math.min(l.next_step, steps)} of ${steps} sent</td>
          <td class="nowrap">${l.status === "active" ? fmtTime(l.next_send_at) : l.status === "pending" ? "Waiting in line" : "—"}</td>
          <td class="nowrap">${l.last_sent_at ? fmtTime(l.last_sent_at) : "—"}<div class="cell-sub">${esc(l.account_email || "")}</div></td></tr>`;
      }).join("")}</tbody></table>
      ${rows.length < total ? `<div style="padding:12px;text-align:center"><button class="btn sm" id="more">Show more (${total - rows.length} left)</button></div>` : ""}`
      : `<div class="empty" style="padding:30px"><p>Nobody here yet.</p></div>`;
    $$("tr.click", body).forEach((tr) => tr.onclick = () => { location.hash = `#/inbox/${encodeURIComponent(tr.dataset.email)}`; });
    if ($("#more", body)) $("#more", body).onclick = () => { offset = rows.length; load(true); };
  };
  $$("[data-f]", body).forEach((b) => b.onclick = () => { filter = b.dataset.f; offset = 0; $$("[data-f]", body).forEach((x) => x.classList.toggle("active", x === b)); load(false); });
  await load(false);
  viewRefresh = async () => {
    if (!location.hash.endsWith("/results") || document.querySelector(".modal-back") || stale(ctx.my)) return;
    const fresh = await GET(`/api/campaigns/${ctx.id}`);
    if (stale(ctx.my)) return;
    ctx.c = fresh;
    const st = $("#res-stats", body); if (st) st.innerHTML = statsHTML(fresh.stats);
    const sp = $("#res-steps", body); if (sp) sp.innerHTML = stepsHTML(fresh);
    const h = $("#camp-hint"); if (h) h.innerHTML = hintLine(fresh.hint);
    if (rows.length <= 100) { offset = 0; load(false); }
  };
}

/* ================================================================ INSIGHTS */

async function viewInsights(my) {
  setTitle("Insights");
  let days = 30;
  try { days = +(localStorage.getItem("cs-ins-days") ?? 30); } catch (e) { /* ignore */ }
  let heatMode = "arrive";
  view.innerHTML = `<div class="page">
    <div class="page-head"><div><h2>Insights</h2><p>What's working in your outreach, in plain English.</p></div>
      <div class="seg" id="range">${[[7, "7 days"], [30, "30 days"], [90, "90 days"], [0, "All time"]].map(([d, l]) => `<button data-d="${d}" class="${d === days ? "on" : ""}">${l}</button>`).join("")}</div></div>
    <div id="ins-body"><div class="grid stats" style="margin-bottom:16px">${'<div class="card skel" style="height:118px"></div>'.repeat(5)}</div>
      <div class="grid split"><div class="card skel" style="height:300px"></div><div class="card skel" style="height:300px"></div></div></div></div>`;
  const body = $("#ins-body");

  const render = (d) => {
    const t = d.totals;
    const maxF = Math.max(1, d.funnel[0].n);
    const maxCamp = Math.max(1, ...d.campaigns.map((c) => c.reply_rate));
    body.innerHTML = `
      <div class="grid stats" style="margin-bottom:16px">
        <div class="card kpi lift"><div class="top"><span class="ico">${icon("users")}</span>People contacted</div><div class="value">${FX.num(t.contacted, { key: "i-cont" })}</div><div class="sub">${FX.fmt(t.sent)} emails sent</div></div>
        <div class="card kpi lift"><div class="top"><span class="ico green">${icon("reply")}</span>Reply rate</div><div class="value">${FX.num(t.reply_rate, { dec: 1, suffix: "%", key: "i-rr" })}</div><div class="sub">${plural(t.replied, "reply", "replies")}</div>
          ${FX.ring(Math.min(100, t.reply_rate * 10), { size: 46, stroke: 5, cls: "green" })}</div>
        <div class="card kpi lift"><div class="top"><span class="ico green">${icon("star")}</span>Positive replies</div><div class="value">${FX.num(t.interested, { key: "i-int" })}</div><div class="sub">${t.positive_rate}% of replies are interested</div></div>
        <div class="card kpi lift"><div class="top"><span class="ico">${icon("calendar")}</span>Meetings booked</div><div class="value">${FX.num(t.meetings, { key: "i-meet" })}</div><div class="sub">label replies in your Inbox</div></div>
        <div class="card kpi lift"><div class="top"><span class="ico ${t.bounce_rate > 5 ? "red" : "amber"}">${icon("shield")}</span>Bounce rate</div><div class="value">${FX.num(t.bounce_rate, { dec: 1, suffix: "%", key: "i-br" })}</div><div class="sub">${t.bounce_rate < 2 ? "healthy" : t.bounce_rate < 5 ? "keep an eye on it" : "too high, clean your lists"}</div>
          ${FX.ring(Math.max(0, 100 - t.bounce_rate * 10), { size: 46, stroke: 5, cls: t.bounce_rate < 2 ? "green" : t.bounce_rate < 5 ? "amber" : "red" })}</div>
      </div>
      <div class="grid split" style="margin-bottom:16px">
        <div class="card"><div class="card-head"><div><h3>Sent vs. replies</h3><p>${d.days ? `Last ${d.days} days` : "All time"}</p></div>
          <div class="legend"><span><i style="background:var(--c-sent)"></i>Sent</span><span><i style="background:var(--c-reply)"></i>Replies</span></div></div>
          <div class="card-body chart-box" id="ins-chart"></div></div>
        <div class="card"><div class="card-head"><div><h3>Your funnel</h3><p>From first email to booked meeting</p></div>${icon("target").replace("<svg", '<svg width="18" height="18" style="color:var(--muted)"')}</div>
          <div class="card-body"><div class="funnel">${d.funnel.map((f, i) => `<div class="funnel-row">
            <span class="lbl">${esc(f.label)}<b style="display:block;font:700 17px var(--font-display);color:var(--text)">${FX.fmt(f.n)}</b></span>
            <div class="funnel-bar"><i style="width:${Math.max(f.n ? 3 : 0.5, (100 * f.n) / maxF)}%;--i:${i};opacity:${1 - i * 0.12}"></i></div>
            <span class="pct">${i === 0 ? "<b>100%</b>" : `<b>${d.funnel[i - 1].n ? Math.round((100 * f.n) / d.funnel[i - 1].n) : 0}%</b> of prev.`}</span></div>`).join("")}</div></div></div>
      </div>
      <div class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>${icon("sparkles").replace("<svg", '<svg width="17" height="17" style="vertical-align:-3px;color:var(--primary)"')} What the numbers say</h3><p>Takeaways from your own results</p></div></div>
        <div class="card-body"><div class="tips">${d.tips.map((tp, i) => `<div class="tip ${tp.tone}" style="--i:${i}">${icon(tp.tone === "good" ? "checkCircle" : tp.tone === "info" ? "info" : "alert")}<div>${esc(tp.text)}</div></div>`).join("")}</div></div></div>
      <div class="grid split" style="margin-bottom:16px">
        <div class="card"><div class="card-head"><div><h3>Best times</h3><p id="heat-sub"></p></div>
          <div class="seg" id="heat-mode"><button data-m="arrive">When people reply</button><button data-m="send">Best time to send</button></div></div>
          <div class="card-body" id="heat"></div></div>
        <div class="card"><div class="card-head"><div><h3>Which email gets replies</h3><p>Share of replies by email in the sequence</p></div></div>
          <div class="card-body">${d.steps.length ? d.steps.map((st, i) => `<div class="hbar"><span>Email ${st.step}</span><div class="track"><i class="${i ? "" : "green"}" style="width:${st.share}%;--i:${i}"></i></div><b style="text-align:right">${st.share}%</b></div>`).join("")
            : `<p class="muted" style="margin:0">Once people reply, you'll see whether your first email or the follow-ups do the work.</p>`}
            <div class="divider"></div>
            <p class="small muted" style="margin:0">${icon("info").replace("<svg", '<svg width="13" height="13" style="vertical-align:-2px"')} Most replies to cold email come from follow-ups. If a later email does well here, keep it.</p></div></div>
      </div>
      <div class="card" style="margin-bottom:16px"><div class="card-head"><div><h3>Sending activity</h3><p>Every email sent over the last 12 months</p></div></div>
        <div class="card-body">${FX.calendar(d.calendar)}</div></div>
      <div class="grid cols-2">
        <div class="card"><div class="card-head"><div><h3>Campaign leaderboard</h3><p>Ranked by reply rate</p></div>${icon("trophy").replace("<svg", '<svg width="18" height="18" style="color:#f59e0b"')}</div>
          ${d.campaigns.length ? `<div class="table-wrap"><table class="table"><tbody>${d.campaigns.map((c, i) => `<tr class="click" data-camp="${c.id}">
            <td style="width:34px"><span class="avatar sm" style="${i ? "background:var(--surface-3);color:var(--text-2)" : ""}">${i + 1}</span></td>
            <td><div class="cell-main">${esc(c.name)}</div><div class="cell-sub">${c.contacted} contacted · ${c.replied} replied · ${c.interested} interested</div>
              <div class="track" style="height:6px;border-radius:99px;background:var(--surface-3);margin-top:6px;overflow:hidden"><i style="display:block;height:100%;width:${(100 * c.reply_rate) / maxCamp}%;background:var(--grad);border-radius:99px;animation:grow 1s var(--out) both;transform-origin:left"></i></div></td>
            <td class="nowrap" style="text-align:right"><b style="font-size:16px">${c.reply_rate}%</b><div class="cell-sub">reply rate</div></td></tr>`).join("")}</tbody></table></div>`
            : `<div class="empty" style="padding:30px"><p style="margin:0">Launch a campaign to see it ranked here.</p></div>`}</div>
        <div class="card"><div class="card-head"><div><h3>Email account health</h3><p>Higher is safer for your sender reputation</p></div>${icon("shield").replace("<svg", '<svg width="18" height="18" style="color:var(--muted)"')}</div>
          <div class="card-body stack">${d.accounts.length ? d.accounts.map((a) => `<div class="health">
            ${FX.ring(a.score, { size: 56, stroke: 6, cls: a.score >= 75 ? "green" : a.score >= 55 ? "amber" : "red", inner: `${a.score}` })}
            <div class="grow"><div class="row" style="gap:8px"><b style="overflow:hidden;text-overflow:ellipsis">${esc(a.email)}</b><span class="pill ${a.score >= 75 ? "ok" : a.score >= 55 ? "warn" : "bad"}">${esc(a.label)}</span></div>
              <div class="small muted">${a.sent} sent · ${a.reply_rate}% replies · ${a.bounce_rate}% bounces · ${a.sent_today}/${a.limit_today} today</div>
              ${a.notes.length ? `<div class="small" style="color:var(--text-2);margin-top:2px">${a.notes.map(esc).join(" · ")}</div>` : ""}</div></div>`).join("")
            : `<p class="muted" style="margin:0">Connect an email account to see its health score.</p>`}</div></div>
      </div>`;
    FX.areaChart($("#ins-chart"), { labels: d.series.map((x) => x.label), series: [
      { key: "sent", name: "Sent", cls: "s-sent", values: d.series.map((x) => x.sent) },
      { key: "rep", name: "Replies", cls: "s-reply", values: d.series.map((x) => x.replies) }] });
    const DN = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
    const drawHeat = () => {
      $$("#heat-mode button").forEach((b) => b.classList.toggle("on", b.dataset.m === heatMode));
      if (heatMode === "arrive") {
        $("#heat-sub").textContent = "When replies land in your inbox (your time)";
        $("#heat").innerHTML = FX.heatmap(d.arrive, { tip: (dd, h, c) => `${DN[dd]} ${String(h).padStart(2, "0")}:00 · ${c} repl${c === 1 ? "y" : "ies"}` });
      } else {
        $("#heat-sub").textContent = "Reply rate by the time the email was sent";
        $("#heat").innerHTML = FX.heatmap(d.send_rate, { value: (c) => (c[0] >= 3 ? c[1] / c[0] : 0),
          tip: (dd, h, c) => `${DN[dd]} ${String(h).padStart(2, "0")}:00 · ${c[0]} sent, ${c[1]} replied${c[0] ? ` (${Math.round((100 * c[1]) / c[0])}%)` : ""}` });
      }
    };
    $$("#heat-mode button").forEach((b) => b.onclick = () => { heatMode = b.dataset.m; drawHeat(); });
    drawHeat();
    $$("tr[data-camp]").forEach((tr) => tr.onclick = () => { location.hash = `#/campaigns/${tr.dataset.camp}/results`; });
  };

  const load = async () => {
    const d = await GET(`/api/insights?days=${days}`);
    if (stale(my)) return;
    render(d);
  };
  $$("#range button").forEach((b) => b.onclick = async () => {
    days = +b.dataset.d;
    try { localStorage.setItem("cs-ins-days", days); } catch (e) { /* ignore */ }
    $$("#range button").forEach((x) => x.classList.toggle("on", x === b));
    await load();
  });
  await load();
}

/* ================================================================ LEADS */

async function viewLeads(my) {
  setTitle("Leads");
  const r = await GET("/api/lists");
  if (stale(my)) return;
  view.innerHTML = `<div class="page">
    <div class="page-head"><div><h2>Leads</h2><p>The people you want to email, organised in lists.</p></div>
      <div class="row"><button class="btn" id="new-list">${icon("plus")} Empty list</button><button class="btn primary" id="import">${icon("upload")} Import leads</button></div></div>
    <div class="tabs"><a class="tab active" href="#/leads">Lead lists</a><a class="tab" href="#/leads/blocked">Do-not-contact list <span class="pill">${r.suppressed}</span></a></div>
    ${r.lists.length ? `<div class="card"><div class="table-wrap"><table class="table"><thead><tr><th>List</th><th>Leads</th><th>Used in</th><th>Created</th><th></th></tr></thead><tbody>
      ${r.lists.map((l) => `<tr class="click" data-id="${l.id}"><td class="cell-main">${esc(l.name)}</td><td>${l.count}</td><td>${l.campaigns.length ? esc(l.campaigns.join(", ")) : '<span class="muted">Not used yet</span>'}</td><td class="muted">${fmtTime(l.created_at)}</td>
        <td style="text-align:right" class="nowrap"><button class="btn sm" data-use="${l.id}">${icon("send")} Use in campaign</button></td></tr>`).join("")}
      </tbody></table></div></div><p class="small muted" style="margin-top:10px">${plural(r.total_unique, "unique email")} across all lists.</p>`
    : `<div class="card empty"><div class="art">${icon("users")}</div><h3>Add your first leads</h3><p>Upload a spreadsheet saved as CSV, or copy and paste straight from Excel or Google Sheets. You only need an email column; first name and company make your emails more personal.</p><button class="btn primary" id="import-2">${icon("upload")} Import leads</button></div>`}
  </div>`;
  const imp = () => importWizard({ onDone: (res) => { if (res && res.list_id) location.hash = `#/leads/${res.list_id}`; else router(); } });
  $("#import").onclick = imp;
  if ($("#import-2")) $("#import-2").onclick = imp;
  $("#new-list").onclick = async () => {
    const name = await promptDialog({ title: "New list", label: "List name", placeholder: "e.g. Cafes in Dubai", ok: "Create" });
    if (!name) return;
    const l = await POST("/api/lists", { name });
    location.hash = `#/leads/${l.id}`;
  };
  $$("tr[data-id]").forEach((tr) => tr.addEventListener("click", (e) => { if (!e.target.closest("button")) location.hash = `#/leads/${tr.dataset.id}`; }));
  $$("[data-use]").forEach((b) => b.onclick = () => newCampaign([+b.dataset.use]));
}

async function viewList(my, id) {
  let search = "", offset = 0, rows = [];
  const first = await GET(`/api/lists/${id}/leads`);
  if (stale(my)) return;
  setTitle(first.list.name);
  view.innerHTML = `<div class="page">
    <a href="#/leads" class="small">${icon("back").replace("<svg", '<svg width="14" height="14" style="vertical-align:-2px"')} All lists</a>
    <div class="page-head" style="margin-top:8px"><div><h2 id="list-name">${esc(first.list.name)}</h2><p id="list-count"></p></div>
      <div class="row">
        <button class="btn ghost sm" id="rename">${icon("edit")} Rename</button>
        <button class="btn ghost sm danger" id="del-list">${icon("trash")} Delete list</button>
        <button class="btn" id="add-one">${icon("plus")} Add one</button>
        <button class="btn" id="import">${icon("upload")} Import more</button>
        <button class="btn primary" id="use">${icon("send")} Use in campaign</button>
      </div></div>
    <div class="card"><div class="card-head"><input type="search" id="search" placeholder="Search name, email or company…" style="max-width:340px"></div>
    <div class="table-wrap" id="leads-table"></div></div></div>`;

  const render = (data) => {
    $("#list-count").textContent = `${plural(data.total, "lead")}${search ? " match your search" : ""}`;
    const cols = data.columns.slice(0, 3);
    $("#leads-table").innerHTML = rows.length ? `<table class="table"><thead><tr><th>Email</th><th>First name</th><th>Last name</th><th>Company</th>${cols.map((c) => `<th>${esc(c)}</th>`).join("")}<th>Status</th><th></th></tr></thead><tbody>
      ${rows.map((l) => `<tr><td class="cell-main">${esc(l.email)}</td><td>${esc(l.first_name)}</td><td>${esc(l.last_name)}</td><td>${esc(l.company)}</td>
        ${cols.map((c) => `<td>${esc((l.custom || {})[c] || "")}</td>`).join("")}
        <td>${l.suppressed ? `<span class="pill bad">Do not contact</span>` : l.campaign_status ? `<span class="pill ${(LEAD_STATUS[l.campaign_status.status] || ["", ""])[1]}" title="${esc(l.campaign_status.name)}">${(LEAD_STATUS[l.campaign_status.status] || [l.campaign_status.status])[0]}</span>` : '<span class="muted small">Not in a campaign</span>'}</td>
        <td style="text-align:right"><button class="btn sm ghost danger icon" data-del="${l.id}" title="Remove from list">${icon("trash")}</button></td></tr>`).join("")}
      </tbody></table>${rows.length < data.total ? `<div style="padding:12px;text-align:center"><button class="btn sm" id="more">Show more (${data.total - rows.length} left)</button></div>` : ""}`
      : `<div class="empty" style="padding:36px"><p>${search ? "No leads match your search." : "This list is empty. Import a CSV or add leads one by one."}</p></div>`;
    $$("[data-del]").forEach((b) => b.onclick = async () => { await DEL(`/api/leads/${b.dataset.del}`); toast("Lead removed."); offset = 0; load(false); });
    if ($("#more")) $("#more").onclick = () => { offset = rows.length; load(true); };
  };
  const load = async (append) => {
    const data = await GET(`/api/lists/${id}/leads?search=${encodeURIComponent(search)}&offset=${offset}`);
    rows = append ? rows.concat(data.leads) : data.leads;
    render(data);
  };
  rows = first.leads; render(first);
  $("#search").addEventListener("input", debounce((e) => { search = e.target.value; offset = 0; load(false); }, 300));
  $("#import").onclick = () => importWizard({ listId: +id, onDone: () => { offset = 0; load(false); } });
  $("#use").onclick = () => newCampaign([+id]);
  $("#rename").onclick = async () => {
    const name = await promptDialog({ title: "Rename list", label: "List name", value: $("#list-name").textContent });
    if (!name) return;
    await PUT(`/api/lists/${id}`, { name }); $("#list-name").textContent = name; setTitle(name);
  };
  $("#del-list").onclick = async () => {
    if (await confirmDialog({ title: "Delete this list?", text: "All leads in this list will be deleted. People who haven't been emailed yet won't be contacted.", ok: "Delete list", danger: true })) {
      await DEL(`/api/lists/${id}`); toast("List deleted."); location.hash = "#/leads";
    }
  };
  $("#add-one").onclick = () => {
    const m = openModal({
      title: "Add a lead",
      body: `<div class="stack"><label class="field">Email<input type="email" name="email"></label>
        <div class="grid cols-2"><label class="field">First name<input type="text" name="first_name"></label><label class="field">Last name<input type="text" name="last_name"></label></div>
        <label class="field">Company<input type="text" name="company"></label></div>`,
      foot: `<button class="btn" data-close2>Cancel</button><button class="btn primary" data-save>Add lead</button>`,
    });
    $("[data-close2]", m.el).onclick = () => m.close();
    $("[name=email]", m.el).focus();
    $("[data-save]", m.el).onclick = async () => {
      const v = (n) => $(`[name=${n}]`, m.el).value;
      try { await POST("/api/leads", { list_id: +id, email: v("email"), first_name: v("first_name"), last_name: v("last_name"), company: v("company") }); m.close(); toast("Lead added.", "ok"); offset = 0; load(false); }
      catch (e) { toast(e.message, "bad"); }
    };
  };
}

async function viewSuppressions(my) {
  setTitle("Do-not-contact list");
  const r = await GET("/api/suppressions");
  if (stale(my)) return;
  const reason = { bounce: ["Bounced", "bad"], unsubscribed: ["Asked to unsubscribe", "warn"], manual: ["Added by you", ""] };
  view.innerHTML = `<div class="page">
    <div class="page-head"><div><h2>Leads</h2><p>The people you want to email, organised in lists.</p></div></div>
    <div class="tabs"><a class="tab" href="#/leads">Lead lists</a><a class="tab active" href="#/leads/blocked">Do-not-contact list <span class="pill">${r.items.length}</span></a></div>
    <div class="grid cols-2" style="grid-template-columns:minmax(0,1.5fr) minmax(0,1fr)">
      <div class="card">${r.items.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Email</th><th>Why</th><th>Added</th><th></th></tr></thead><tbody>
        ${r.items.map((s) => `<tr><td class="cell-main">${esc(s.email)}</td><td><span class="pill ${(reason[s.reason] || ["", ""])[1]}">${(reason[s.reason] || [s.reason])[0]}</span></td><td class="muted">${fmtTime(s.created_at)}</td>
        <td style="text-align:right"><button class="btn sm ghost" data-rm="${esc(s.email)}">Remove</button></td></tr>`).join("")}</tbody></table></div>`
        : `<div class="empty"><div class="art">${icon("ban")}</div><h3>Nobody here yet</h3><p>People who unsubscribe or whose address bounces are added automatically, so they're never emailed again.</p></div>`}</div>
      <div class="card card-pad"><h3>Block emails</h3><p class="muted small" style="margin:4px 0 10px">Paste email addresses (one per line) of people who should never be emailed, for example existing clients.</p>
        <textarea id="block-text" placeholder="name@example.com"></textarea>
        <button class="btn primary" id="block" style="margin-top:10px">${icon("ban")} Add to do-not-contact list</button></div>
    </div></div>`;
  $("#block").onclick = async () => {
    const res = await POST("/api/suppressions", { text: $("#block-text").value });
    toast(`${plural(res.added, "address", "addresses")} added.`, "ok"); router();
  };
  $$("[data-rm]").forEach((b) => b.onclick = async () => {
    if (await confirmDialog({ title: "Allow emailing again?", text: `${esc(b.dataset.rm)} will be removed from the do-not-contact list. Only do this if you're sure they want to hear from you.`, ok: "Remove" })) {
      await DEL(`/api/suppressions?email=${encodeURIComponent(b.dataset.rm)}`); router();
    }
  });
}

/* ---------- import wizard */
function importWizard({ listId = null, onDone } = {}) {
  let text = "", fileName = "", preview = null;
  const m = openModal({ title: "Import leads", wide: true, dismissable: false });

  const stage1 = () => {
    m.set({
      sub: "Step 1 of 2 · Choose your spreadsheet",
      body: `<div class="drop" id="drop">${icon("upload")}<h4 style="margin-top:8px">Drop your CSV file here, or click to choose</h4>
          <p class="small muted" style="margin:4px 0 0">In Excel: File → Save As → "CSV UTF-8". In Google Sheets: File → Download → CSV.</p>
          <input type="file" id="file" accept=".csv,.txt,.tsv,text/csv" hidden></div>
        <div class="row" style="margin:14px 0 6px;justify-content:space-between"><b class="small">Or paste rows from Excel / Google Sheets (include the header row)</b>
          <a href="#" id="example" class="small">Download an example file</a></div>
        <textarea id="paste" placeholder="email,first_name,company&#10;sara@bakery.com,Sara,Sara's Bakery" style="min-height:130px"></textarea>`,
      foot: `<button class="btn left" data-cancel>Cancel</button><button class="btn primary" id="next">Next ${icon("chevR")}</button>`,
    });
    $("[data-cancel]", m.el).onclick = () => m.close();
    const drop = $("#drop", m.el), file = $("#file", m.el);
    drop.onclick = () => file.click();
    drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
    drop.addEventListener("dragleave", () => drop.classList.remove("over"));
    drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); if (e.dataTransfer.files[0]) readFile(e.dataTransfer.files[0]); });
    file.onchange = () => { if (file.files[0]) readFile(file.files[0]); };
    $("#example", m.el).onclick = (e) => {
      e.preventDefault();
      const csv = "email,first_name,last_name,company,city\nsara@example.com,Sara,Khan,Sara's Bakery,Dubai\njohn@example.com,John,Smith,Smith Plumbing,London\n";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      a.download = "example-leads.csv"; a.click();
    };
    $("#next", m.el).onclick = (e) => { text = $("#paste", m.el).value; fileName = ""; if (!text.trim()) { toast("Choose a file or paste some rows first.", "bad"); return; } goPreview(e.currentTarget); };
  };

  const readFile = (f) => {
    if (/\.xlsx?$/i.test(f.name)) { toast("That's an Excel file. Please save it as CSV first: File → Save As → CSV UTF-8.", "bad"); return; }
    const reader = new FileReader();
    reader.onload = () => {
      let t = reader.result;
      if (t.includes("�")) {
        const r2 = new FileReader();
        r2.onload = () => { text = r2.result; fileName = f.name; goPreview(); };
        r2.readAsText(f, "windows-1252");
        return;
      }
      text = t; fileName = f.name; goPreview();
    };
    reader.readAsText(f, "utf-8");
  };

  const goPreview = async (btn) => {
    try {
      preview = await withBusy(btn, "Reading…", () => POST("/api/leads/preview", { text }));
    } catch (e) { toast(e.message, "bad"); return; }
    stage2();
  };

  const stage2 = async () => {
    const { lists } = await GET("/api/lists");
    const h = preview.headers;
    const opt = (sel) => `<option value="">— none —</option>` + h.map((x, i) => `<option value="${i}" ${sel === i ? "selected" : ""}>${esc(x)}</option>`).join("");
    const fields = [["email", "Email address", true], ["first_name", "First name"], ["last_name", "Last name"], ["full_name", "Full name", false, "Use if first and last name are in one column"], ["company", "Company"]];
    const mapped = new Set(Object.values(preview.mapping).filter((v) => v !== null));
    const extra = h.filter((_, i) => !mapped.has(i));
    m.set({
      sub: `Step 2 of 2 · Check your columns${fileName ? " from " + esc(fileName) : ""} · ${plural(preview.total, "row")} found`,
      body: `<div class="grid cols-2" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr);align-items:start">
          <div><h4 style="margin-bottom:10px">Which column is which?</h4><div class="map-grid">
            ${fields.map(([k, label, req, hint]) => `<div><b class="small">${label}${req ? " *" : ""}</b>${hint ? `<div class="hint">${hint}</div>` : ""}</div><select data-map="${k}">${opt(preview.mapping[k])}</select>`).join("")}
          </div>
          ${extra.length ? `<p class="small muted" style="margin-top:12px">Other columns are kept too and can be used in emails: ${extra.slice(0, 6).map((x) => `<code>{{${esc(x.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, ""))}}}</code>`).join(" ")}</p>` : ""}
          </div>
          <div><h4 style="margin-bottom:10px">Save into</h4>
            <div class="stack">
              <label class="option-card ${listId ? "" : "on"}"><input type="radio" name="dest" value="new" ${listId ? "" : "checked"}><div class="grow"><div class="cell-main">A new list</div>
                <input type="text" id="new-name" value="${esc(fileName ? fileName.replace(/\.[^.]+$/, "") : "Leads " + new Date().toLocaleDateString())}" style="margin-top:6px"></div></label>
              ${lists.length ? `<label class="option-card ${listId ? "on" : ""}"><input type="radio" name="dest" value="old" ${listId ? "checked" : ""}><div class="grow"><div class="cell-main">An existing list</div>
                <select id="old-list" style="margin-top:6px">${lists.map((l) => `<option value="${l.id}" ${l.id === listId ? "selected" : ""}>${esc(l.name)} (${l.count})</option>`).join("")}</select></div></label>` : ""}
            </div></div></div>
        <h4 style="margin:18px 0 8px">First rows of your file</h4>
        <div class="card table-wrap" style="box-shadow:none"><table class="table"><thead><tr>${h.map((x) => `<th>${esc(x)}</th>`).join("")}</tr></thead>
          <tbody>${preview.sample.map((r) => `<tr>${r.map((v) => `<td class="small">${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`,
      foot: `<button class="btn left" id="back">${icon("chevL")} Back</button><button class="btn primary" id="go">${icon("upload")} Import ${plural(preview.total, "lead")}</button>`,
    });
    $$("input[name=dest]", m.el).forEach((r) => r.onchange = () => $$(".option-card", m.el).forEach((c) => c.classList.toggle("on", $("input[name=dest]", c).checked)));
    $("#back", m.el).onclick = stage1;
    $("#go", m.el).onclick = async (e) => {
      const mapping = {};
      $$("[data-map]", m.el).forEach((s) => { mapping[s.dataset.map] = s.value === "" ? null : +s.value; });
      if (mapping.email === null) { toast("Choose which column has the email addresses.", "bad"); return; }
      const dest = ($("input[name=dest]:checked", m.el) || {}).value || "new";
      const payload = { text, mapping };
      if (dest === "old") payload.list_id = +$("#old-list", m.el).value; else payload.new_list_name = $("#new-name", m.el).value;
      try {
        const res = await withBusy(e.currentTarget, "Importing…", () => POST("/api/leads/import", payload));
        stage3(res);
      } catch (err) { toast(err.message, "bad"); }
    };
  };

  const stage3 = (res) => {
    m.dismissable = true;
    m.set({
      sub: "",
      body: `<div class="empty" style="padding:20px"><div class="art" style="background:var(--ok-soft);color:var(--ok)">${icon("check")}</div>
        <h3>${plural(res.added, "lead")} imported</h3>
        <p>${[res.duplicates ? `${plural(res.duplicates, "duplicate")} skipped (already in the list)` : "", res.invalid ? `${plural(res.invalid, "row")} skipped because the email address wasn't valid` : "", res.suppressed ? `${res.suppressed} are on your do-not-contact list and won't be emailed` : ""].filter(Boolean).join(". ") || "Everything looked good."}</p></div>`,
      foot: `<button class="btn primary" id="done">Done</button>`,
    });
    $("#done", m.el).onclick = () => { m.close(); if (onDone) onDone(res); };
    m.onClose = null;
  };
  stage1();
}

/* ================================================================ INBOX */

async function viewInbox(my, selected) {
  setTitle("Inbox");
  let filter = "all";
  view.innerHTML = `<div class="page" style="max-width:none">
    <div class="page-head"><div><h2>Inbox</h2><p>Replies to your campaigns, from every connected email account.</p></div></div>
    <div class="card inbox">
    <div class="inbox-list"><div class="card-head" style="flex-direction:column;align-items:stretch;gap:10px">
      <div class="row between"><h3>Replies</h3><button class="btn sm" id="refresh" title="Replies are checked every 3 minutes automatically">${icon("refresh")} Check now</button></div>
      <div class="chips">${[["all", "All replies"], ["unread", "Unread"], ["interested", "Interested"], ["auto", "Auto-replies"]].map(([k, l]) => `<button class="chip ${k === filter ? "active" : ""}" data-f="${k}">${l}</button>`).join("")}</div></div>
      <div id="threads"></div></div>
    <div class="thread" id="thread"></div></div></div>`;

  const loadThreads = async () => {
    const { threads } = await GET(`/api/inbox?filter=${filter}`);
    if (stale(my)) return;
    $("#threads").innerHTML = threads.length ? threads.map((t) => `
      <div class="thread-item ${t.unread ? "unread" : ""} ${t.email === selected ? "active" : ""}" data-email="${esc(t.email)}">
        <div class="top"><span class="who">${esc(t.name || t.email)}</span><span class="small muted nowrap">${ago(t.last_at)}</span></div>
        <div class="row" style="gap:6px">${t.kind === "unsubscribe" ? '<span class="pill warn">Unsubscribed</span>' : ""}${t.kind === "auto" ? '<span class="pill">Auto-reply</span>' : ""}${t.interest && INTEREST[t.interest] ? `<span class="pill ${INTEREST[t.interest][1]}">${INTEREST[t.interest][0]}</span>` : ""}<span class="small muted" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(t.campaign || "")}</span></div>
        <div class="snip">${esc(t.snippet || t.subject)}</div>
      </div>`).join("")
      : `<div class="empty" style="padding:40px 20px"><div class="art">${icon("inbox")}</div><h3>No replies yet</h3><p>When someone replies to a campaign email, it shows up here automatically. The app checks your Gmail every 3 minutes.</p></div>`;
    $$(".thread-item").forEach((el) => el.onclick = () => { selected = el.dataset.email; history.replaceState(null, "", `#/inbox/${encodeURIComponent(selected)}`); $$(".thread-item").forEach((x) => x.classList.toggle("active", x === el)); el.classList.remove("unread"); loadThread(); });
  };

  const loadThread = async () => {
    const box = $("#thread");
    if (!selected) { box.innerHTML = `<div class="empty" style="margin:auto"><p>Pick a conversation on the left.</p></div>`; return; }
    const t = await GET(`/api/inbox/thread?email=${encodeURIComponent(selected)}`);
    if (stale(my)) return;
    const name = [t.lead.first_name, t.lead.last_name].filter(Boolean).join(" ");
    const cl = t.campaign_lead || {};
    box.innerHTML = `
      <div class="thread-head"><div><div class="cell-main" style="font-size:16px">${esc(name || t.email)}</div><div class="cell-sub">${esc(t.email)}${t.lead.company ? " · " + esc(t.lead.company) : ""}${cl.campaign ? " · " + esc(cl.campaign) : ""}</div></div>
        <div class="row"><select id="interest" style="width:180px"><option value="">Label this lead…</option>${Object.entries(INTEREST).map(([k, [l]]) => `<option value="${k}" ${cl.interest === k ? "selected" : ""}>${l}</option>`).join("")}</select>
        ${t.suppressed ? '<span class="pill bad">On do-not-contact list</span>' : `<button class="btn sm" id="block" title="Never email this person again">${icon("ban")} Don't email again</button>`}</div></div>
      <div class="thread-msgs" id="msgs">${t.messages.map((msg) => {
        const out = msg.direction === "out";
        const label = out ? (msg.kind === "manual" ? "You replied" : `You · Email ${(msg.step ?? 0) + 1}`) : msg.kind === "auto" ? "Auto-reply" : msg.kind === "bounce" ? "Bounce notice" : msg.kind === "blocked" ? "Gmail blocked this email" : esc(name || t.email);
        const rest = !out && msg.body.length > msg.new_text.length + 20 ? msg.body.slice(msg.new_text.length).trim() : "";
        return `<div class="msg ${out ? "out" : ""} ${msg.kind}">
          <div class="meta"><b>${label}${msg.kind === "unsubscribe" ? ' <span class="pill warn">asked to unsubscribe</span>' : ""}</b><span>${fmtTime(msg.created_at)}</span></div>
          <div class="small" style="font-weight:600;margin-bottom:4px">${esc(msg.subject)}</div>
          <div class="text">${esc(out ? msg.body : msg.new_text || msg.body)}</div>
          ${rest ? `<details><summary class="small muted">Show earlier messages</summary><div class="quoted">${esc(rest)}</div></details>` : ""}
        </div>`;
      }).join("")}</div>
      <div class="composer"><textarea id="reply" placeholder="Write your reply to ${esc(name || t.email)}…"></textarea>
        <div class="row between"><span class="small muted">Sent from your Gmail in the same thread. Your signature is added automatically.</span><button class="btn primary" id="send">${icon("reply")} Send reply</button></div></div>`;
    const msgs = $("#msgs"); msgs.scrollTop = msgs.scrollHeight;
    $("#interest").onchange = async (e) => {
      await POST("/api/inbox/interest", { email: t.email, interest: e.target.value });
      if (e.target.value === "meeting") { FX.confetti({ count: 160 }); toast("Meeting booked. Nice work!", "ok"); }
      else toast("Label saved.");
      loadThreads();
    };
    if ($("#block")) $("#block").onclick = async () => {
      if (await confirmDialog({ title: "Stop emailing this person?", text: `${esc(t.email)} will be added to your do-not-contact list and removed from all campaigns.`, ok: "Don't email again", danger: true })) {
        await POST("/api/inbox/unsubscribe", { email: t.email }); toast("Done. They won't be emailed again."); loadThread();
      }
    };
    $("#send").onclick = async (e) => {
      const text = $("#reply").value.trim();
      if (!text) { toast("Write a reply first.", "bad"); return; }
      await withBusy(e.currentTarget, "Sending…", async () => {
        try { await POST("/api/inbox/reply", { email: t.email, body: text }); toast("Reply sent.", "ok"); loadThread(); loadThreads(); }
        catch (err) { toast(err.message, "bad"); }
      });
    };
    refreshChrome();
  };

  $$("[data-f]").forEach((b) => b.onclick = () => { filter = b.dataset.f; $$("[data-f]").forEach((x) => x.classList.toggle("active", x === b)); loadThreads(); });
  $("#refresh").onclick = async (e) => {
    await withBusy(e.currentTarget, "Checking…", async () => {
      await POST("/api/inbox/refresh");
      await new Promise((r) => setTimeout(r, 6000));
      await loadThreads();
    });
    toast("Inbox checked.");
  };
  await loadThreads();
  await loadThread();
  viewRefresh = () => { if (currentSection === "inbox") loadThreads(); };
}

/* ================================================================ ACCOUNTS */

async function viewAccounts(my) {
  setTitle("Email accounts");
  const { accounts } = await GET("/api/accounts");
  if (stale(my)) return;
  view.innerHTML = `<div class="page">
    <div class="page-head"><div><h2>Email accounts</h2><p>The inboxes your campaigns send from. Replies are read from here too.</p></div>
      <button class="btn primary" id="add">${icon("plus")} Connect account</button></div>
    ${accounts.length ? `<div class="stack">${accounts.map((a) => {
      const pct = a.limit_today ? Math.min(100, (100 * a.sent_today) / a.limit_today) : 0;
      const pill = a.status !== "ok" ? '<span class="pill bad">Problem</span>' : a.paused ? '<span class="pill warn">Paused</span>' : '<span class="pill ok">Connected</span>';
      return `<div class="card"><div class="acct">
        <div class="avatar">${esc(a.email[0].toUpperCase())}</div>
        <div class="grow"><div class="cell-main">${esc(a.email)}</div><div class="cell-sub">${esc(a.from_name || "No sender name")} · ${esc(a.provider_label)}</div>
          <div class="row small" style="margin-top:6px;gap:8px">${pill}<span class="muted">Replies checked ${ago(a.last_checked_at)}</span></div></div>
        <div class="meter"><div class="row between small"><span class="muted">Sent today</span><b>${a.sent_today} / ${a.limit_today}</b></div>
          <div class="progress"><i style="width:${pct}%"></i></div>
          <div class="small muted">${a.warming ? `Warming up: +${a.ramp_step}/day until ${a.daily_limit}` : `Daily limit ${a.daily_limit}`}</div></div>
        <div class="row">
          <button class="btn sm" data-test="${a.id}">Test</button>
          <button class="btn sm" data-edit="${a.id}">${icon("settings")} Settings</button>
          <button class="btn sm" data-pause="${a.id}" data-paused="${a.paused}">${a.paused ? icon("play") + " Resume" : icon("pause") + " Pause"}</button>
          <button class="btn sm ghost danger icon" data-del="${a.id}" title="Remove account">${icon("trash")}</button>
        </div></div>
        ${a.status !== "ok" ? `<div class="banner bad" style="margin:0 20px 16px">${icon("alert")}<div class="grow">${esc(a.last_error)}</div><button class="btn sm" data-edit="${a.id}">Update password</button></div>` : ""}
        ${a.status === "ok" && a.last_error ? `<div class="banner warn" style="margin:0 20px 16px">${icon("alert")}<div>Last send attempt: ${esc(a.last_error)} (it will retry automatically)</div></div>` : ""}
        ${a.imap_error ? `<div class="banner warn" style="margin:0 20px 16px">${icon("alert")}<div>Can't read replies: ${esc(a.imap_error)}</div></div>` : ""}
      </div>`;
    }).join("")}</div>
    <div class="banner" style="margin-top:20px">${icon("info")}<div><b>Keeping your Gmail safe:</b> a normal Gmail account should send no more than about 30–50 cold emails a day. New accounts start lower and "warm up" a little more each day. Sending too much too fast is the #1 reason accounts get blocked.</div></div>`
    : `<div class="card empty"><div class="art">${icon("mail")}</div><h3>Connect your Gmail</h3><p>Campaign Studio sends emails through your own Gmail account, so they arrive just like emails you write yourself. It takes about 2 minutes.</p><button class="btn primary" id="add-2">${icon("plus")} Connect Gmail</button></div>`}
  </div>`;
  const add = () => addAccountWizard(() => router());
  $("#add").onclick = add;
  if ($("#add-2")) $("#add-2").onclick = add;
  $$("[data-test]").forEach((b) => b.onclick = async () => {
    await withBusy(b, "Testing…", async () => {
      try {
        const r = await POST(`/api/accounts/${b.dataset.test}/test`);
        if (r.test.smtp_ok && r.test.imap_ok) toast("All good: sending and reading replies both work.", "ok");
        else toast(r.test.smtp_error || r.test.imap_error, "bad");
      } catch (e) { toast(e.message, "bad"); }
    });
    router();
  });
  $$("[data-edit]").forEach((b) => b.onclick = () => editAccount(accounts.find((a) => a.id === +b.dataset.edit)));
  $$("[data-pause]").forEach((b) => b.onclick = async () => {
    const paused = b.dataset.paused !== "1";
    await PUT(`/api/accounts/${b.dataset.pause}`, { paused });
    toast(paused ? "This account won't send anything until you resume it." : "Account resumed.");
    router();
  });
  $$("[data-del]").forEach((b) => b.onclick = async () => {
    if (await confirmDialog({ title: "Remove this account?", text: "Campaign Studio will stop sending from it and stop reading its replies. Nothing is deleted from your Gmail.", ok: "Remove", danger: true })) {
      await DEL(`/api/accounts/${b.dataset.del}`); toast("Account removed."); router();
    }
  });
}

function addAccountWizard(onDone) {
  const m = openModal({ title: "Connect an email account", dismissable: false });
  const choose = () => {
    m.set({
      sub: "Which email do you want to send from?",
      body: `<div class="provider-grid">
        <button class="provider rec" data-p="gmail"><b>Gmail</b><span class="small muted">Recommended. Any @gmail.com or Google Workspace address.</span></button>
        <button class="provider" data-p="other"><b>Another provider</b><span class="small muted">Zoho, Yahoo, Outlook, or email on your own website domain.</span></button></div>`,
      foot: "",
    });
    $("[data-p=gmail]", m.el).onclick = gmail;
    $("[data-p=other]", m.el).onclick = other;
  };

  const gmail = () => {
    m.set({
      sub: "Gmail needs a special \"App Password\" so this app can send for you. Follow these 3 steps.",
      body: `<div class="steps-guide">
        <div class="guide-step"><div class="n">1</div><div class="c"><b>Turn on 2-Step Verification</b>
          <p class="small muted" style="margin:2px 0 8px">Google only gives out App Passwords when 2-Step Verification is on. If it's already on, skip to step 2.</p>
          <a class="btn sm" href="https://myaccount.google.com/signinoptions/twosv" target="_blank" rel="noopener">${icon("external")} Open Google security settings</a></div></div>
        <div class="guide-step"><div class="n">2</div><div class="c"><b>Create an App Password</b>
          <p class="small muted" style="margin:2px 0 8px">On that page, type <b>Campaign Studio</b> as the app name and click <b>Create</b>. Google shows a 16-letter code like <code>abcd efgh ijkl mnop</code>. Copy it.</p>
          <a class="btn sm" href="https://myaccount.google.com/apppasswords" target="_blank" rel="noopener">${icon("external")} Open App Passwords</a></div></div>
        <div class="guide-step"><div class="n">3</div><div class="c"><b>Fill this in</b>
          <div class="stack" style="margin-top:10px">
            <label class="field">Your name<span class="hint">What people see as the sender, e.g. "Sam from Bright Studio".</span><input type="text" name="from_name" autocomplete="name"></label>
            <label class="field">Gmail address<input type="email" name="email" placeholder="you@gmail.com" autocomplete="email"></label>
            <label class="field">App Password<span class="hint">The 16-letter code from step 2. This is <b>not</b> your normal Gmail password.</span><input type="password" name="password" autocomplete="off" placeholder="abcd efgh ijkl mnop"></label>
          </div></div></div></div>`,
      foot: `<button class="btn left" id="back">${icon("chevL")} Back</button><button class="btn primary" id="connect">Connect Gmail</button>`,
    });
    $("#back", m.el).onclick = choose;
    $("[name=from_name]", m.el).focus();
    $("#connect", m.el).onclick = (e) => submit(e.currentTarget, { provider: "gmail" });
  };

  const other = () => {
    m.set({
      sub: "Enter the login details from your email provider.",
      body: `<div class="stack">
        <label class="field">Provider<select name="provider">
          <option value="zoho">Zoho Mail</option><option value="yahoo">Yahoo Mail</option><option value="outlook">Outlook / Hotmail</option><option value="custom">Other (enter server details)</option></select></label>
        <div class="banner warn hidden" id="outlook-warn">${icon("alert")}<div>Microsoft has switched off password logins for most personal Outlook and Hotmail accounts, so this may not work. Gmail is the easiest option.</div></div>
        <label class="field">Your name<input type="text" name="from_name"></label>
        <label class="field">Email address<input type="email" name="email"></label>
        <label class="field">Password<span class="hint">Many providers require an "app password". Check your provider's security settings.</span><input type="password" name="password" autocomplete="off"></label>
        <div id="custom" class="hidden"><div class="grid cols-3">
          <label class="field">SMTP server<input type="text" name="smtp_host" placeholder="smtp.example.com"></label>
          <label class="field">SMTP port<input type="number" name="smtp_port" value="465" style="width:100%"></label>
          <label class="field">Security<select name="smtp_security"><option value="ssl">SSL</option><option value="starttls">STARTTLS</option><option value="none">None</option></select></label>
          <label class="field">IMAP server<input type="text" name="imap_host" placeholder="imap.example.com"></label>
          <label class="field">IMAP port<input type="number" name="imap_port" value="993" style="width:100%"></label>
          <label class="field">Security<select name="imap_security"><option value="ssl">SSL</option><option value="starttls">STARTTLS</option><option value="none">None</option></select></label>
        </div><label class="field" style="margin-top:12px">Login username <span class="hint">(leave empty to use the email address)</span><input type="text" name="username"></label></div>
      </div>`,
      foot: `<button class="btn left" id="back">${icon("chevL")} Back</button><button class="btn primary" id="connect">Connect</button>`,
    });
    const prov = $("[name=provider]", m.el);
    prov.onchange = () => { $("#custom", m.el).classList.toggle("hidden", prov.value !== "custom"); $("#outlook-warn", m.el).classList.toggle("hidden", prov.value !== "outlook"); };
    $("#back", m.el).onclick = choose;
    $("#connect", m.el).onclick = (e) => {
      const extra = { provider: prov.value };
      if (prov.value === "custom") ["smtp_host", "smtp_port", "smtp_security", "imap_host", "imap_port", "imap_security", "username"].forEach((k) => { extra[k] = $(`[name=${k}]`, m.el).value; });
      submit(e.currentTarget, extra);
    };
  };

  const submit = async (btn, extra) => {
    const v = (n) => ($(`[name=${n}]`, m.el) || {}).value || "";
    if (!v("email") || !v("password")) { toast("Please fill in the email address and password.", "bad"); return; }
    let r;
    try {
      r = await withBusy(btn, "Testing the connection…", () => POST("/api/accounts", { ...extra, email: v("email"), password: v("password"), from_name: v("from_name") }));
    } catch (e) {
      const old = $(".banner.bad", m.body); if (old) old.remove();
      m.body.insertAdjacentHTML("afterbegin", `<div class="banner bad">${icon("alert")}<div>${esc(e.message)}</div></div>`);
      m.body.scrollTop = 0;
      return;
    }
    const a = r.account;
    m.dismissable = true;
    m.set({
      sub: "",
      body: `<div class="empty" style="padding:16px"><div class="art" style="background:var(--ok-soft);color:var(--ok)">${icon("check")}</div>
        <h3>${esc(a.email)} is connected</h3>
        <p>To keep your account safe, it starts slowly: up to <b>${a.limit_today} emails today</b>, growing by ${a.ramp_step} each day up to <b>${a.daily_limit} a day</b>. You can change this under Settings on the account.</p>
        ${r.test.imap_ok ? "" : `<div class="banner warn" style="text-align:left">${icon("alert")}<div>Sending works, but reading replies failed: ${esc(r.test.imap_error)}</div></div>`}</div>`,
      foot: `<button class="btn primary" id="done">Done</button>`,
    });
    $("#done", m.el).onclick = () => { m.close(); if (onDone) onDone(a); };
  };
  choose();
}

function editAccount(a) {
  const m = openModal({
    title: "Account settings", sub: esc(a.email), wide: true,
    body: `<div class="grid cols-2" style="align-items:start">
      <div class="stack">
        <label class="field">Sender name<span class="hint">What people see in their inbox.</span><input type="text" name="from_name" value="${esc(a.from_name)}"></label>
        <label class="field">Signature<span class="hint">Added to the bottom of every email (or wherever you put {{signature}}).</span><textarea name="signature" style="min-height:110px">${esc(a.signature)}</textarea></label>
        <label class="field">Change ${a.provider === "gmail" ? "App Password" : "password"}<span class="hint">Leave empty to keep the current one.</span><input type="password" name="password" autocomplete="off"></label>
      </div>
      <div class="stack">
        <label class="field">Most emails per day<span class="hint">For a normal Gmail, 30–50 is safe. Gmail blocks accounts that send over 500 a day.</span><input type="number" name="daily_limit" min="1" max="2000" value="${a.daily_limit}"></label>
        <div><b class="small">Wait between emails (minutes)</b><div class="hint">A random pause in this range makes sending look natural.</div>
          <div class="row" style="margin-top:6px"><input type="number" name="min_delay" min="1" max="600" value="${a.min_delay}" style="width:90px"> to <input type="number" name="max_delay" min="1" max="600" value="${a.max_delay}" style="width:90px"> minutes</div></div>
        <label class="toggle"><input type="checkbox" name="ramp_enabled" ${a.ramp_enabled ? "checked" : ""}><span class="switch"></span><span>Warm up slowly <span class="hint">(recommended for new accounts)</span></span></label>
        <div class="row small">Start at <input type="number" name="ramp_start" min="1" value="${a.ramp_start}" style="width:80px"> emails a day, add <input type="number" name="ramp_step" min="0" value="${a.ramp_step}" style="width:80px"> each day</div>
      </div></div>`,
    foot: `<button class="btn" data-cancel>Cancel</button><button class="btn primary" data-save>Save</button>`,
  });
  $("[data-cancel]", m.el).onclick = () => m.close();
  $("[data-save]", m.el).onclick = async (e) => {
    const v = (n) => $(`[name=${n}]`, m.el);
    const patch = {
      from_name: v("from_name").value, signature: v("signature").value, daily_limit: +v("daily_limit").value,
      min_delay: +v("min_delay").value, max_delay: +v("max_delay").value, ramp_enabled: v("ramp_enabled").checked,
      ramp_start: +v("ramp_start").value, ramp_step: +v("ramp_step").value,
    };
    if (v("password").value.trim()) patch.password = v("password").value;
    try {
      await withBusy(e.currentTarget, patch.password ? "Testing…" : "Saving…", () => PUT(`/api/accounts/${a.id}`, patch));
      m.close(); toast("Saved.", "ok"); router();
    } catch (err) { toast(err.message, "bad"); }
  };
}

/* ================================================================ SETTINGS */

async function viewSettings(my) {
  setTitle("Settings");
  const s = await GET("/api/settings");
  if (stale(my)) return;
  view.innerHTML = `<div class="page settings-page">
    <div class="page-head"><div><h2>Settings</h2><p>How Campaign Studio looks, what goes in every email, and how it keeps you safe.</p></div></div>
    <div class="card" style="margin-bottom:16px"><div class="card-head"><h3>Appearance</h3></div><div class="card-body row between">
      <div><b>Theme</b><div class="hint">System follows your Windows light/dark setting.</div></div>
      <div class="seg" id="theme-seg">${[["system", "System"], ["light", "Light"], ["dark", "Dark"]].map(([k, l]) => `<button data-t="${k}" class="${currentTheme() === k ? "on" : ""}">${l}</button>`).join("")}</div></div></div>
    <div class="card" style="margin-bottom:16px"><div class="card-head"><h3>Every email</h3></div><div class="card-body stack">
      <label class="toggle"><input type="checkbox" id="optout" ${s.optout_enabled === "1" ? "checked" : ""}><span class="switch"></span><span>Add an "unsubscribe" line at the bottom</span></label>
      <textarea id="optout-text" style="min-height:70px">${esc(s.optout_text)}</textarea>
      <p class="hint" style="margin-top:-4px">When someone replies "unsubscribe", "remove me" or similar, they're added to your do-not-contact list automatically.</p>
      <label class="field">Your business address <span class="hint">Recommended. Laws such as the US CAN-SPAM Act require marketing emails to include a postal address. Leave empty to skip.</span>
        <textarea id="postal" style="min-height:70px" placeholder="Design Studio, 12 Example Street, City, Country">${esc(s.postal_address)}</textarea></label>
      <div><button class="btn primary" id="save">Save</button></div>
    </div></div>
    <div class="card" style="margin-bottom:16px"><div class="card-head"><h3>Safety</h3></div><div class="card-body stack">
      <label class="toggle"><input type="checkbox" id="skipc" ${s.skip_contacted !== "0" ? "checked" : ""}><span class="switch"></span>
        <span>Never email the same person in two campaigns<div class="hint">If someone was already emailed by another campaign, they're skipped.</div></span></label>
      <label class="toggle"><input type="checkbox" id="cstop" ${s.company_stop !== "0" ? "checked" : ""}><span class="switch"></span>
        <span>When anyone at a company replies, stop emailing that company<div class="hint">For example, if mary@acme.com replies, john@acme.com gets no more emails from that campaign. Doesn't apply to gmail.com, yahoo.com and similar.</div></span></label>
    </div></div>
    <div class="card"><div class="card-head"><h3>App</h3></div><div class="card-body stack">
      <label class="toggle"><input type="checkbox" id="startup" ${s.startup_enabled ? "checked" : ""}><span class="switch"></span>
        <span>Start Campaign Studio when Windows starts<div class="hint">It runs quietly in the background, so campaigns keep sending after a restart.</div></span></label>
      <div class="divider"></div>
      <div class="row between"><div><b>Desktop shortcut</b><div class="hint">${s.desktop_shortcut ? "There's a Campaign Studio icon on your desktop." : "Put a Campaign Studio icon on your desktop."}</div></div><button class="btn" id="shortcut">${s.desktop_shortcut ? "Re-create" : "Create"} shortcut</button></div>
      <div class="divider"></div>
      <div class="row between"><div><b>Your data</b><div class="hint mono">${esc(s.data_dir)}</div><div class="hint">Leads, campaigns and settings are saved here. Copy this folder to back them up.</div></div><button class="btn" id="folder">${icon("folder")} Open folder</button></div>
      <div class="divider"></div>
      <div class="row between"><div><b>Quit Campaign Studio</b><div class="hint">Closing the window keeps it sending in the background. Quit stops it completely until you open it again.</div></div><button class="btn danger" id="quit">${icon("power")} Quit app</button></div>
    </div></div>
    <p class="small muted" style="text-align:center;margin-top:18px">Campaign Studio ${esc((lastState && lastState.version) || "")} · Your data stays on this computer. · Free and open source (MIT licence).</p></div>`;
  $$("#theme-seg button").forEach((b) => b.onclick = () => { setTheme(b.dataset.t); $$("#theme-seg button").forEach((x) => x.classList.toggle("on", x === b)); });
  const optoutState = () => { $("#optout-text").disabled = !$("#optout").checked; };
  $("#optout").addEventListener("change", optoutState);
  optoutState();
  $("#save").onclick = async () => {
    await PUT("/api/settings", { optout_enabled: $("#optout").checked, optout_text: $("#optout-text").value, postal_address: $("#postal").value });
    toast("Settings saved.", "ok");
  };
  for (const [id, key] of [["skipc", "skip_contacted"], ["cstop", "company_stop"]]) {
    $("#" + id).onchange = async (e) => { await PUT("/api/settings", { [key]: e.target.checked }); toast("Saved.", "ok"); };
  }
  $("#startup").onchange = async (e) => {
    try { const r = await POST("/api/startup", { enabled: e.target.checked }); toast(r.startup_enabled ? "Will start with Windows." : "Won't start with Windows."); }
    catch (err) { toast(err.message, "bad"); e.target.checked = !e.target.checked; }
  };
  $("#shortcut").onclick = async () => { try { await POST("/api/desktop-shortcut"); toast("Shortcut created on your desktop.", "ok"); router(); } catch (e) { toast(e.message, "bad"); } };
  $("#folder").onclick = () => POST("/api/open-data-folder");
  $("#quit").onclick = async () => {
    if (!(await confirmDialog({ title: "Quit Campaign Studio?", text: "Campaigns stop sending until you open the app again.", ok: "Quit", danger: true }))) return;
    await POST("/api/quit");
    document.body.innerHTML = `<div class="empty" style="padding-top:20vh"><h3>Campaign Studio has stopped.</h3><p>You can close this window. Open it again from the desktop icon.</p></div>`;
  };
}

/* ================================================================ FIND LEADS */

const FIND_STATUS = {
  queued: ["Waiting…", ""], checking: ["Checking website…", "busy"], none: ["No email on their website", ""],
  no_site: ["No website listed", ""], blocked: ["Website blocks automatic checks", ""], social: ["Only has a social media page", ""],
  error: ["Website didn't load", ""], skipped: ["Skipped", ""], closed: ["Closed on Google Maps", ""],
};
const QUALITY = {
  best: ["Safest", "ok", "Found on their own website, at their own domain, and that domain receives email."],
  good: ["Good", "ok", "Found on their website and clearly theirs."],
  risky: ["Risky", "warn", "Left unticked: it may bounce or not be read. Tick it yourself if you're sure."],
};
const HEAT = { hot: ["Hot", 0], warm: ["Warm", 1], cold: ["Cold", 2] };
const heatRank = (r) => (r.heat ? HEAT[r.heat][1] : 3) * 2 + (r.email ? 0 : 1);
const sellPicker = (sells, sell, id) => `<label class="sell-pick"><span>${icon("flame")}What do you sell?</span><select id="${id}">
  ${sell ? "" : `<option value="" selected disabled>Pick one to find hot leads…</option>`}${sells.map(([k, t]) => `<option value="${k}" ${k === sell ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>`;
const hostName = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return u || ""; } };

/* Find leads: businesses come from Google Maps through the browser extension; this page shows them arrive,
   finds their emails, and lets you add them to a list. */
async function viewFind(my, jobId) {
  setTitle("Find leads");
  let meta = await GET("/api/finder/meta");
  if (stale(my)) return;
  if (!jobId && meta.running) jobId = meta.running;
  // coming back to the page: show your latest search again if it's from the last few hours
  if (!jobId && meta.history.length && Date.now() / 1000 - meta.history[0].created_at < 3 * 3600) jobId = `h${meta.history[0].id}`;

  view.innerHTML = `<div class="page find">
    <div class="page-head"><div><h2>Find leads</h2><p>Collect businesses on Google Maps with the Campaign Studio browser extension. Campaign Studio then visits each one's website to find an email address.</p></div>
      <div class="row">${sellPicker(meta.sells || [], meta.sell, "f-sell")}<button class="btn" id="x-setup">${icon("globe")} Extension setup</button></div></div>
    <div class="card find-hero find-how" id="f-how"></div>
    <div id="f-live"></div>
    <div id="f-results"></div>
    <div id="f-history"></div>
  </div>`;
  $("#x-setup").onclick = () => extensionDialog();
  $("#f-sell").onchange = async (e) => {
    try {
      await POST("/api/finder/sell", { sell: e.target.value });
      const first = e.target.querySelector("option[value='']");
      if (first) first.disabled = first.hidden = true;
      if (current) { const j = await GET(`/api/finder/jobs/${current}`); if (!stale(my) && curR) curR.update(j, true); }
      toast(e.target.value === "any" ? "Leads won't be sorted." : "Hot leads are now at the top.", "ok");
    } catch (err) { toast(err.message, "bad"); }
  };

  const drawHow = () => {
    const live = meta.ext_seen && meta.now - meta.ext_seen < 90;
    const setUp = !!meta.ext_seen || meta.history.length > 0;
    const steps = [
      ["Add the extension", "Once, in Chrome or Edge. It takes about two minutes.", setUp],
      ["Search Google Maps", "For example “dentists in Austin” or “cafes in Melbourne”.", false],
      ["Press Collect", "In the extension's side panel. The businesses arrive here by themselves and Campaign Studio finds their emails.", false]];
    $("#f-how").innerHTML = `<div class="how-steps">${steps.map(([t, d, done], i) => `
        <div class="how-step ${done ? "done" : ""}"><span class="n">${done ? icon("check") : i + 1}</span><div><b>${t}</b><p>${d}</p></div></div>`).join("")}</div>
      <div class="how-side">
        <span class="conn-pill ${live ? "ok" : setUp ? "" : "off"}"><i></i>${live ? "Extension connected" : setUp ? "Extension set up" : "Extension not set up yet"}</span>
        ${setUp ? `<button class="btn primary lg" id="f-maps">${icon("map")} Open Google Maps</button>`
          : `<button class="btn primary lg" id="f-setup">${icon("globe")} Set up the extension</button>`}
      </div>`;
    const mb = $("#f-maps");
    if (mb) mb.onclick = () => POST("/api/finder/open-maps").then((r) => { if (r.browser) toast(`Opening Google Maps in ${r.browser}…`, "ok"); }).catch((err) => toast(err.message, "bad"));
    const sb = $("#f-setup");
    if (sb) sb.onclick = () => extensionDialog();
  };
  drawHow();

  let shownHistory = "";
  const drawHistory = (items) => {
    const box = $("#f-history");
    if (!box) return;
    shownHistory = items.map((h) => h.id).join(",");
    box.innerHTML = items.length ? `<div class="find-history"><div class="row" style="justify-content:space-between;margin-bottom:8px"><span class="small muted" style="font-weight:650">Your searches</span><button class="btn sm ghost" id="fh-clear">${icon("x")} Clear all</button></div><div class="chips">
      ${items.map((h) => `<span class="chip ${current === `h${h.id}` ? "active" : ""}" data-h="${h.id}">${icon("map")}${esc(h.label)}<span class="muted" style="font-weight:500">· ${ago(h.created_at)}</span><b class="x" data-del="${h.id}" title="Remove">×</b></span>`).join("")}</div></div>` : "";
    $$("[data-h]", box).forEach((c) => c.onclick = (e) => {
      if (e.target.closest("[data-del]")) return;
      location.hash = `#/find/h${c.dataset.h}`;
    });
    const ca = $("#fh-clear", box);
    if (ca) ca.onclick = async () => {
      if (!(await confirmDialog({ title: "Clear all searches?", text: "This removes the searches and their results from this page. Leads you already added to a list stay in Leads.", ok: "Clear all", danger: true }))) return;
      await DEL("/api/finder/history");
      if (poll) { clearInterval(poll); poll = null; }
      current = null;
      $("#f-live").innerHTML = ""; $("#f-results").innerHTML = "";
      drawHistory([]);
      if (location.hash !== "#/find") history.replaceState(null, "", "#/find");
      toast("Cleared.", "ok");
    };
    $$("[data-del]", box).forEach((x) => x.onclick = async () => {
      await DEL(`/api/finder/history/${x.dataset.del}`);
      items = items.filter((h) => String(h.id) !== x.dataset.del);
      drawHistory(items);
    });
  };

  /* ---------------- live search + results */
  let poll = null, current = null, curR = null;
  const runJob = (job) => {
    if (poll) clearInterval(poll);
    poll = null;
    current = job.id;
    const R = curR = findResults(job, my, () => { if (poll) { clearInterval(poll); poll = null; } });
    if (job.status !== "running") { R.update(job); return; }
    let busy = false;
    poll = setInterval(async () => {
      if (stale(my) || !document.body.contains(R.root)) { clearInterval(poll); poll = null; return; }
      if (busy) return;
      busy = true;
      try {
        const j = await GET(`/api/finder/jobs/${job.id}`);
        if (stale(my)) return;
        R.update(j);
        if (j.status !== "running") { clearInterval(poll); poll = null; }
      } catch (err) { /* keep trying */ } finally { busy = false; }
    }, 650);
  };
  drawHistory(meta.history);
  const onRemoved = async () => {
    if (stale(my)) { document.removeEventListener("find-removed", onRemoved); return; }
    current = null;
    try { const m = await GET("/api/finder/meta"); if (!stale(my)) drawHistory(m.history); } catch (e) { /* later */ }
  };
  document.addEventListener("find-removed", onRemoved);
  if (jobId) {
    try { const j = await GET(`/api/finder/jobs/${jobId}`); if (!stale(my)) runJob(j); }
    catch (err) { toast(err.message, "bad"); }
  }

  // a new search sent from Google Maps shows up here by itself
  const watch = setInterval(async () => {
    if (stale(my) || !document.body.contains($("#f-how"))) { clearInterval(watch); return; }
    try {
      const m = await GET("/api/finder/meta");
      if (stale(my)) return;
      meta = m;
      drawHow();
      if (m.history.map((h) => h.id).join(",") !== shownHistory) drawHistory(m.history);
      if (m.running && m.running !== current && !poll) {
        const j = await GET(`/api/finder/jobs/${m.running}`);
        if (stale(my)) return;
        runJob(j);
        toast(`${plural(j.found, "business", "businesses")} arrived from Google Maps.`, "ok");
      }
    } catch (err) { /* the app is busy for a moment */ }
  }, 3000);
}

function findResults(job0, my, stopPolling) {
  const live = $("#f-live"), res = $("#f-results");
  const sel = new Set(), touched = new Set();
  const rows = new Map();
  const sigs = new Map();
  let filter = job0.status === "running" ? "all" : "email";
  let filterTouched = false;
  let search = "";
  let job = job0;
  let savedBanner = "";

  live.innerHTML = `<div class="card find-live">
      <div class="radar"><i class="ring1"></i><i class="ring2"></i><i class="ring3"></i><div class="sweep"></div><div class="blips"></div><div class="radar-c">${icon("map")}</div></div>
      <div class="find-live-info">
        <div class="find-steps">${["From Google Maps", "Visit websites", "Done"].map((s, i) => `<span class="fstep" data-st="${i}"><b>${i + 1}</b>${s}</span>`).join("")}</div>
        <h3 class="find-msg"></h3>
        <div class="find-counters">
          <div><span class="lbl">Businesses found</span><b id="fc-found">${FX.num(0, { key: "fc-found" })}</b></div>
          <div><span class="lbl">Websites checked</span><b><span id="fc-checked">${FX.num(0, { key: "fc-checked" })}</span><small id="fc-of"></small></b></div>
          <div class="em"><span class="lbl">Emails found</span><b id="fc-emails">${FX.num(0, { key: "fc-emails" })}</b></div>
        </div>
        <div class="progress find-prog"><i style="width:2%"></i></div>
        <div class="row" style="margin-top:12px"><button class="btn sm" id="f-stop">${icon("x")} Stop</button><span class="small muted" id="f-note"></span></div>
      </div></div>`;
  res.innerHTML = "";
  const root = live.firstElementChild;
  ["fc-found", "fc-checked", "fc-emails"].forEach((k) => FX.setNum($(`#${k} .num`) || $(`#${k}`), 0));
  $("#f-stop").onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      const j = await POST(`/api/finder/jobs/${job.id}/stop`);
      if (j && j.id) { stopPolling(); update(j); toast("Stopped."); }
    } catch (err) { toast(err.message, "bad"); e.currentTarget.disabled = false; }
  };

  const blips = new Map();
  const drawBlips = (list, area) => {
    const box = $(".blips", root);
    if (!box || !area) return;
    const w = Math.max(1e-6, area.east - area.west), h = Math.max(1e-6, area.north - area.south);
    list.forEach((r, i) => {
      if (r.lat == null || r.lon == null) return;
      const k = r.key || r.id;
      let el = blips.get(k);
      if (!el) {
        let x = (r.lon - area.west) / w - 0.5, y = (area.north - r.lat) / h - 0.5;
        const d = Math.hypot(x, y); if (d > 0.46) { x *= 0.46 / d; y *= 0.46 / d; }
        el = document.createElement("i");
        el.style.left = `${(x + 0.5) * 100}%`; el.style.top = `${(y + 0.5) * 100}%`;
        el.style.animationDelay = `${Math.min(i, 60) * 18}ms`;
        box.appendChild(el); blips.set(k, el);
      }
      el.className = r.email ? "mail" : r.website ? "web" : "";
    });
  };

  const emailCell = (r) => {
    if (r.email) {
      const qd = QUALITY[r.quality] || QUALITY.good;
      const tag = r.existing ? `<span class="pill sm">Already in your leads</span>`
        : `<span class="pill ${qd[1]} sm" title="${esc(r.quality_note || qd[2])}">${r.quality === "risky" ? "" : "✓ "}${qd[0]}</span>`;
      return `<div class="em-line"><b>${esc(r.email)}</b>${tag}</div>${r.emails && r.emails.length > 1 ? `<div class="cell-sub">+${r.emails.length - 1} more: ${esc(r.emails.slice(1, 3).join(", "))}</div>` : ""}`;
    }
    const [t, cls] = FIND_STATUS[r.status] || [r.status, ""];
    return cls === "busy" ? `<span class="checking"><i class="spin"></i>${t}</span>` : `<span class="muted small">${t}</span>`;
  };
  const heatLine = (r) => r.heat ? `<div class="heat-line ${r.heat}"><span class="heat ${r.heat}">${r.heat === "hot" ? icon("flame") : ""}${HEAT[r.heat][0]}</span>${esc((r.heat_why || []).join(" · "))}</div>` : "";
  const rowSig = (r) => [r.status, r.email, r.existing, r.quality, sel.has(r.id), r.heat, (r.heat_why || []).join()].join("|");
  const rowHTML = (r) => `<td class="ck"><input type="checkbox" ${r.email ? "" : "disabled"} ${sel.has(r.id) ? "checked" : ""}></td>
      <td><div class="cell-main">${esc(r.name)}</div><div class="cell-sub">${esc([r.category, r.address].filter(Boolean).join(" · "))}</div>${heatLine(r)}</td>
      <td class="em-cell">${emailCell(r)}</td>
      <td class="nowrap small">${esc(r.phone || "")}</td>
      <td class="nowrap">${r.website ? `<a href="#" class="site" data-url="${esc(r.website)}">${esc(hostName(r.website))} ${icon("external")}</a>` : '<span class="muted small">—</span>'}</td>`;

  const visible = (r) => (filter === "all" || (filter === "hot" ? r.heat === "hot" || r.heat === "warm" : r.email)) && (!search || (r.name + " " + r.email + " " + r.address + " " + r.category).toLowerCase().includes(search));

  const drawShell = () => {
    res.innerHTML = `<div class="card find-res">
      <div class="card-head find-toolbar"><div><h3 id="fr-title"></h3><p id="fr-sub"></p></div>
        <div class="row"><div class="seg" id="fr-filter"><button data-f="hot"></button><button data-f="email"></button><button data-f="all"></button></div>
          <input type="search" id="fr-search" placeholder="Filter results…" style="width:170px">
          <button class="btn" id="fr-csv">${icon("file")} Download CSV</button>
          <button class="btn ghost" id="fr-remove" title="Remove this search from the page">${icon("x")} Remove</button>
          <button class="btn primary" id="fr-save">${icon("plus")} <span id="fr-save-l">Add to leads</span></button></div></div>
      <div id="fr-banner"></div>
      <div class="table-wrap"><table class="table find-table"><thead><tr><th class="ck"><input type="checkbox" id="fr-all" title="Tick all with an email"></th><th>Business</th><th>Email</th><th>Phone</th><th>Website</th></tr></thead><tbody></tbody></table>
        <div class="empty" id="fr-empty" hidden style="padding:34px"><p style="margin:0"></p></div></div>
      <div class="find-foot small muted" id="fr-foot"></div></div>`;
    $$("#fr-filter button").forEach((b) => b.onclick = () => { filter = b.dataset.f; filterTouched = true; paint(); });
    $("#fr-search").addEventListener("input", debounce(() => { search = $("#fr-search").value.trim().toLowerCase(); paint(); }, 150));
    $("#fr-all").onchange = (e) => {
      job.results.filter((r) => r.email && visible(r)).forEach((r) => { touched.add(r.id); if (e.target.checked) sel.add(r.id); else sel.delete(r.id); });
      paint();
    };
    $("#fr-csv").onclick = () => downloadCsv();
    $("#fr-remove").onclick = async () => {
      if (!(await confirmDialog({ title: "Remove this search?", text: "Its results leave this page. Leads you already added to a list stay in Leads.", ok: "Remove", danger: true }))) return;
      await DEL(`/api/finder/jobs/${job.id}`);
      stopPolling();
      live.innerHTML = ""; res.innerHTML = "";
      if (location.hash !== "#/find") history.replaceState(null, "", "#/find");
      document.dispatchEvent(new CustomEvent("find-removed"));
      toast("Removed.", "ok");
    };
    $("#fr-save").onclick = () => saveDialog();
    $("tbody", res).addEventListener("click", (e) => {
      const a = e.target.closest("a.site");
      if (a) { e.preventDefault(); POST("/api/open-url", { url: a.dataset.url }).catch((err) => toast(err.message, "bad")); return; }
      const tr = e.target.closest("tr[data-id]");
      if (!tr || e.target.closest("a")) return;
      const r = job.results[+tr.dataset.id];
      if (!r || !r.email) return;
      touched.add(r.id);
      if (sel.has(r.id)) sel.delete(r.id); else sel.add(r.id);
      paint();
    });
  };

  const paint = () => {
    const list = job.results || [];
    if (!list.length) { res.innerHTML = ""; return; }
    if (!$(".find-res", res)) drawShell();
    const nEmail = list.filter((r) => r.email).length;
    $("#fr-title").textContent = job.place ? `${job.what} in ${job.place}` : job.what;
    $("#fr-sub").textContent = `${plural(list.length, "business", "businesses")} · ${plural(nEmail, "email address", "email addresses")} · from Google Maps`;
    const nHot = list.filter((r) => r.heat === "hot" || r.heat === "warm").length;
    const scored = list.some((r) => r.heat);
    if (!scored && filter === "hot") filter = "email";
    $$("#fr-filter button").forEach((b) => {
      b.classList.toggle("on", b.dataset.f === filter);
      b.hidden = b.dataset.f === "hot" && !scored;
      b.textContent = b.dataset.f === "email" ? `With email (${nEmail})` : b.dataset.f === "hot" ? `Hot & warm (${nHot})` : `All (${list.length})`;
    });
    const tb = $("tbody", res);
    let shown = 0;
    list.forEach((r, i) => {
      let tr = rows.get(r.id);
      const vis = visible(r);
      if (!tr) {
        tr = document.createElement("tr");
        tr.dataset.id = r.id;
        tr.className = "fr-row";
        tr.style.setProperty("--i", Math.min(i, 24));
        tb.appendChild(tr);
        rows.set(r.id, tr);
      }
      const s = rowSig(r);
      if (sigs.get(r.id) !== s) {
        const wasEmail = (sigs.get(r.id) || "").split("|")[1];
        tr.innerHTML = rowHTML(r);
        tr.classList.toggle("click", !!r.email);
        tr.classList.toggle("selected", sel.has(r.id));
        if (r.email && sigs.has(r.id) && !wasEmail) { tr.classList.remove("flash"); void tr.offsetWidth; tr.classList.add("flash"); }
        sigs.set(r.id, s);
      }
      tr.hidden = !vis;
      if (vis) shown++;
    });
    if (job.status !== "running") {
      const order = list.slice().sort((a, b) => heatRank(a) - heatRank(b) || a.id - b.id);
      const key = order.map((r) => r.id).join(",");
      if (tb.dataset.order !== key) { order.forEach((r) => tb.appendChild(rows.get(r.id))); tb.dataset.order = key; }
    }
    const emp = $("#fr-empty");
    emp.hidden = shown > 0;
    $("p", emp).textContent = filter === "email" && !search ? (job.status === "running" ? "Email addresses will appear here as they're found…" : "No email addresses found on these websites. Try “All” to see the businesses.") : filter === "hot" && !search ? "No hot or warm leads in this search. Try “All”, or a different area." : "Nothing matches your filter.";
    const n = sel.size;
    $("#fr-save-l").textContent = n ? `Add ${plural(n, "lead")} to a list` : "Add to leads";
    $("#fr-save").disabled = !n;
    const selectable = list.filter((r) => r.email && visible(r));
    $("#fr-all").checked = selectable.length > 0 && selectable.every((r) => sel.has(r.id));
    $("#fr-banner").innerHTML = savedBanner;
    bindBanner();
    $("#fr-foot").innerHTML = "Business details come from Google Maps, emails from each business's own website. Every email is checked: addresses that would bounce are thrown out, <b>Safest</b> and <b>Good</b> ones are ticked for you, <b>Risky</b> ones are left unticked."
      + (list.some((r) => r.heat) ? " <b>Hot</b> and <b>Warm</b> come from what you sell: their Google reviews and what their website shows. <b>Cold</b> ones are left unticked." : " Pick <b>What do you sell?</b> at the top to see which businesses are hot leads for you.");
  };

  const bindBanner = () => {
    const c = $("#fb-camp"), o = $("#fb-open");
    if (c) c.onclick = () => newCampaign([+c.dataset.list]);
    if (o) o.onclick = () => { location.hash = `#/leads/${o.dataset.list}`; };
  };

  const update = (j, resort) => {
    job = j;
    if (resort) {
      touched.clear(); sel.clear();
      if (j.results.some((r) => r.heat)) { filter = "hot"; filterTouched = true; }
    }
    const running = j.status === "running";
    const st = { locating: 0, searching: 0, websites: 1, done: 2 }[j.phase] ?? 0;
    $$(".fstep", root).forEach((el) => { const i = +el.dataset.st; el.classList.toggle("done", i < st || (i === 2 && !running && j.status === "done")); el.classList.toggle("on", i === st && running); });
    root.classList.toggle("running", running);
    root.classList.toggle("finished", !running);
    $(".find-msg", root).textContent = j.status === "error" ? "Couldn't finish this search"
      : running ? j.message
      : j.status === "cancelled" ? "Search stopped"
      : j.results.length ? `Found ${plural(j.emails, "email address", "email addresses")} from ${plural(j.found, "business", "businesses")}` : j.message || "No businesses found";
    const risky = j.results.filter((r) => r.email && r.quality === "risky").length;
    const hotN = j.results.filter((r) => r.heat === "hot").length;
    if (!running && j.results.length) $("#f-note").dataset.extra = [j.results.some((r) => r.heat) ? `${hotN} hot ${hotN === 1 ? "lead" : "leads"}, at the top.` : "",
      j.heat && j.heat.hidden_reviews ? "Google Maps hid how many reviews each business has, because that browser isn't signed in to Google. Sign in to Google there and collect again for better hot leads." : "",
      risky ? `${risky} risky ${risky === 1 ? "one is" : "ones are"} left unticked.` : ""].filter(Boolean).join(" ");
    FX.setNum($("#fc-found .num"), j.found || (j.preview || []).length);
    FX.setNum($("#fc-checked .num"), j.checked);
    FX.setNum($("#fc-emails .num"), j.emails);
    $("#fc-of").textContent = j.with_site ? ` / ${FX.fmt(j.with_site)}` : "";
    const pct = !running ? 100 : st === 0 ? 6 : 8 + 92 * (j.with_site ? j.checked / j.with_site : 1);
    $(".find-prog > i", root).style.width = `${pct}%`;
    $("#f-stop").style.display = running ? "" : "none";
    $("#f-note").innerHTML = j.status === "error" ? `<span style="color:var(--bad)">${esc(j.error)}</span>` : esc([j.note, $("#f-note").dataset.extra].filter(Boolean).join(" "));
    drawBlips(j.results.length ? j.results : (j.preview || []), j.area);
    // auto-tick new emails (unless you changed that row yourself), and switch to "With email" when done
    j.results.forEach((r) => {
      if (touched.has(r.id)) return;
      if (r.email && !r.existing && r.quality !== "risky" && r.heat !== "cold") sel.add(r.id); else sel.delete(r.id);
    });
    if (!running && !filterTouched && j.results.some((r) => r.email)) filter = j.results.some((r) => r.heat === "hot" || r.heat === "warm") ? "hot" : "email";
    paint();
    if (!running) stopPolling();
  };

  const chosen = () => job.results.filter((r) => sel.has(r.id) && r.email);

  const downloadCsv = () => {
    const list = sel.size ? chosen() : job.results.filter(visible);
    // text that starts like a formula gets a ' so Excel won't run it; plain phone numbers (+61 2 9332 2531) stay as they are
    const q = (v) => { let t = String(v ?? ""); if (/^[=+\-@\t\r]/.test(t) && !/^[+\-]?[\d\s().\-\/]+$/.test(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; };
    const lines = [["Email", "Email check", "Lead", "Why", "Business", "Phone", "Website", "Address", "Category", "Rating", "Reviews", "Other emails"].map(q).join(",")]
      .concat(list.map((r) => [r.email, r.email ? (QUALITY[r.quality] || QUALITY.good)[0] : "", r.heat ? HEAT[r.heat][0] : "", (r.heat_why || []).join("; "),
        r.name, r.phone, r.website, r.address, r.category, r.rating, r.reviews, (r.emails || []).slice(1).join(" ")].map(q).join(",")));
    const blob = new Blob(["﻿" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${job.place ? `${job.what} in ${job.place}` : job.what}.csv`.replace(/[\\/:*?"<>|]+/g, " ");
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    toast(`Saved ${plural(list.length, "row")} to your Downloads folder.`, "ok");
  };

  const saveDialog = async () => {
    const picks = chosen();
    if (!picks.length) return;
    const { lists } = await GET("/api/lists");
    const def = (job.place ? `${job.what} in ${job.place}` : job.what).slice(0, 100);
    const m = openModal({
      title: `Add ${plural(picks.length, "lead")}`, sub: "They'll be ready to use in a campaign.",
      body: `<div class="stack">
        <label class="option-card on" data-o="new"><input type="radio" name="dest" value="new" checked><div class="grow"><b>A new list</b>
          <input type="text" id="fs-name" value="${esc(def)}" style="margin-top:8px"></div></label>
        ${lists.length ? `<label class="option-card" data-o="old"><input type="radio" name="dest" value="old"><div class="grow"><b>An existing list</b>
          <select id="fs-list" style="margin-top:8px">${lists.map((l) => `<option value="${l.id}">${esc(l.name)} (${l.count})</option>`).join("")}</select></div></label>` : ""}
        <div class="banner" style="margin:4px 0 0">${icon("info")}<div>These are businesses, so you usually won't have a first name. Start your email with <b>{{first_name|there}}</b> ("Hi there") and use <b>{{company}}</b> for the business name.</div></div></div>`,
      foot: `<button class="btn" data-no>Cancel</button><button class="btn primary" data-yes>${icon("plus")} Add ${plural(picks.length, "lead")}</button>`,
    });
    $$("input[name=dest]", m.el).forEach((r) => r.onchange = () => $$(".option-card", m.el).forEach((c) => c.classList.toggle("on", $("input", c).checked)));
    $("#fs-list", m.el) && ($("#fs-list", m.el).onfocus = () => { $("input[value=old]", m.el).checked = true; $$(".option-card", m.el).forEach((c) => c.classList.toggle("on", $("input", c).checked)); });
    $("[data-no]", m.el).onclick = () => m.close();
    $("[data-yes]", m.el).onclick = async (e) => {
      const old = $("input[value=old]", m.el) && $("input[value=old]", m.el).checked;
      try {
        const r = await withBusy(e.currentTarget, "Adding…", () => POST("/api/finder/save", {
          job_id: job.id, ids: picks.map((p) => p.id), list_id: old ? +$("#fs-list", m.el).value : null, new_list_name: old ? "" : $("#fs-name", m.el).value.trim() || def }));
        m.close();
        FX.confetti();
        toast(`Added ${plural(r.added, "lead")}${r.duplicates ? ` (${r.duplicates} were already in that list)` : ""}.`, "ok");
        picks.forEach((p) => { p.existing = true; sel.delete(p.id); touched.add(p.id); });
        savedBanner = `<div class="banner ok" style="margin:0 16px 12px">${icon("checkCircle")}<div class="grow"><b>${plural(r.added, "lead")} added.</b> Ready for a campaign.</div>
          <button class="btn sm" id="fb-open" data-list="${r.list_id}">Open list</button><button class="btn sm primary" id="fb-camp" data-list="${r.list_id}">${icon("send")} Create a campaign</button></div>`;
        paint();
      } catch (err) { toast(err.message, "bad"); }
    };
  };

  update(job0);
  return { root, update };
}

async function extensionDialog() {
  const x = await GET("/api/finder/extension");
  const m = openModal({ title: "Set up the Google Maps extension", sub: "Collect businesses straight from Google Maps in Chrome or Edge. Campaign Studio then finds their emails. You do this once.", wide: true });
  const draw = (code) => m.set({
    body: `<div class="gsteps">
      <div class="gstep"><span class="n">1</span><div><b>Open the extension folder</b><p>Campaign Studio puts the extension in a folder on this computer.</p>
        <button class="btn sm" id="x-folder">${icon("folder")} Open extension folder</button></div></div>
      <div class="gstep"><span class="n">2</span><div><b>Add it to Chrome or Edge</b><p>Go to <b>chrome://extensions</b> (or <b>edge://extensions</b>), turn on <b>Developer mode</b>, click <b>Load unpacked</b> and choose that folder.</p></div></div>
      <div class="gstep"><span class="n">3</span><div><b>Connect it with this code</b><p>Click the extension's icon in your browser's toolbar. A side panel opens: paste this code there. You only do this once.</p>
        <div class="row" style="flex-wrap:nowrap"><input type="text" readonly id="x-code" value="${esc(code)}" class="mono" style="flex:1;font-weight:650;letter-spacing:.02em"><button class="btn primary" id="x-copy">${icon("copy")} Copy</button></div></div></div>
      <div class="gstep"><span class="n">4</span><div><b>Collect</b><p>Sign in to Google in that browser and search Google Maps (e.g. "dentists in Austin"). In the side panel press <b>Collect this search</b>. The businesses arrive in Campaign Studio by themselves and their emails are found.</p></div></div></div>`,
    foot: `<button class="btn ghost left" id="x-reset" title="Disconnects any browser using the old code">New code</button><button class="btn" data-x-close>Done</button>`,
  });
  const bind = () => {
    $("#x-folder", m.el).onclick = async (e) => { try { await withBusy(e.currentTarget, "Opening…", () => POST("/api/finder/extension/open-folder")); } catch (err) { toast(err.message, "bad"); } };
    $("#x-copy", m.el).onclick = async () => {
      const inp = $("#x-code", m.el);
      try { await navigator.clipboard.writeText(inp.value); } catch (e) { inp.select(); document.execCommand("copy"); }
      toast("Pairing code copied.", "ok");
    };
    $("#x-code", m.el).onclick = (e) => e.target.select();
    $("[data-x-close]", m.el).onclick = () => m.close();
    $("#x-reset", m.el).onclick = async () => {
      if (!(await confirmDialog({ title: "Make a new pairing code?", text: "Any browser connected with the old code stops working until you paste the new one.", ok: "New code" }))) return;
      const n = await POST("/api/finder/extension/reset");
      draw(n.code); bind(); toast("New pairing code made.", "ok");
    };
  };
  draw(x.code); bind();
}

/* ================================================================ HELP */

async function viewHelp() {
  setTitle("Help");
  view.innerHTML = `<div class="page help" style="max-width:820px">
    <div class="card card-pad">
      <h2>How Campaign Studio works</h2>
      <p style="margin-top:8px">Campaign Studio sends personalised emails to a list of people, one at a time, from your own Gmail. If they don't reply, it follows up a few days later. When someone replies, it stops and shows the reply in your Inbox. Everything runs on this computer, so there's no monthly fee.</p>

      <h3>The 4 steps</h3>
      <ol>
        <li><b>Connect your Gmail</b> (Email accounts). You'll create a Google "App Password": a special 16-letter password just for this app.</li>
        <li><b>Import leads</b> (Leads). A CSV spreadsheet with at least an email column. First name and company columns let you personalise.</li>
        <li><b>Create a campaign</b> (Campaigns). Pick the leads, write your first email and follow-ups, and choose sending days and hours.</li>
        <li><b>Launch</b>. Send yourself a test first, then launch. Watch progress under Results and replies in Inbox.</li>
      </ol>

      <h3>Keeping your Gmail account safe</h3>
      <ul>
        <li><b>Go slow.</b> A normal Gmail should send about 30–50 cold emails a day at most. Gmail's hard limit is 500 a day, but sending that many cold emails gets accounts blocked.</li>
        <li><b>Keep warm-up on.</b> New accounts start at 10 emails a day and grow a little every day.</li>
        <li><b>Only email people who'd plausibly want to hear from you.</b> Avoid bought lists. Lots of bounces and spam reports hurt your account.</li>
        <li><b>Write like a human.</b> Short, personal, plain text, one link at most.</li>
        <li><b>Respect opt-outs.</b> Keep the unsubscribe line on. People who say "unsubscribe" are blocked automatically.</li>
        <li>Want to send more? Connect a second or third Gmail account and select them all in the campaign. Sending is spread across them.</li>
      </ul>

      <h3>Personalising emails</h3>
      <table class="kbd-table">
        <tr><td><code>{{first_name}}</code></td><td>Their first name from your spreadsheet. Any column works, e.g. <code>{{city}}</code>.</td></tr>
        <tr><td><code>{{first_name|there}}</code></td><td>Uses "there" if the first name is missing.</td></tr>
        <tr><td><code>{Hi|Hello|Hey}</code></td><td>Picks one at random, so emails aren't all identical.</td></tr>
        <tr><td><code>{{signature}}</code></td><td>Your signature from the account settings.</td></tr>
        <tr><td><code>{{sender_first_name}}</code></td><td>Your first name.</td></tr>
      </table>

      <h3>Questions</h3>
      <details><summary>Why isn't anything sending?</summary><p>Open the campaign. The line under its name explains exactly what it's waiting for: sending hours, the daily limit, or an account problem. Also check that the switch at the top right says "Sending on".</p></details>
      <details><summary>Does my computer need to stay on?</summary><p>Yes. Because it runs on your computer, emails only go out while the computer is on and awake and Campaign Studio is running. You can close the window: it keeps working in the background. Turn on "Start when Windows starts" in Settings so it keeps going after a restart.</p></details>
      <details><summary>Will the emails look like they came from me?</summary><p>Yes. They're sent through your own Gmail, so they also appear in your Gmail "Sent" folder. Follow-ups are sent as replies in the same thread.</p></details>
      <details><summary>How are replies detected?</summary><p>Every 3 minutes the app checks your Gmail inbox for replies from your leads. It doesn't mark them as read in Gmail. Out-of-office auto-replies are recognised and don't stop the sequence.</p></details>
      <details><summary>Can I track opens and clicks?</summary><p>No. Open tracking needs a public web server and often hurts delivery, so this app focuses on replies, which are what matter.</p></details>
      <details><summary>Where is my data?</summary><p>On this computer only. Settings → "Your data" shows the folder and has a button to open it. Copy that folder to make a backup. Your Gmail App Password is encrypted with your Windows login.</p></details>
      <details><summary>What is A/B testing?</summary><p>In the Emails tab, click "A/B test this email" to write a second version (for example a different subject line). Your leads are split evenly between the versions, and the Results tab shows which one gets more replies. A winner is marked once each version has been sent at least 20 times.</p></details>
      <details><summary>What does the email health check mean?</summary><p>While you write, Campaign Studio checks for things that hurt replies or delivery: too many words, spammy phrases like "FREE" or "act now", lots of links, ALL CAPS, no personalisation, and no question at the end. Aim for a score above 80.</p></details>
      <details><summary>Keyboard shortcut</summary><p>Press <kbd>Ctrl</kbd> + <kbd>K</kbd> anywhere to search campaigns and lead lists, or to jump to any page.</p></details>
    </div></div>`;
}

/* ================================================================ start */

if (STALE) {
  const b = document.createElement("div");
  b.className = "update-bar";
  b.innerHTML = `${icon("info")}<span><b>Campaign Studio was updated.</b> Restart it to finish. It takes a few seconds.</span><button class="btn sm primary" id="restart-now">Restart now</button>`;
  $(".main").prepend(b);
  $("#restart-now").onclick = async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = "Restarting…";
    try { await POST("/api/restart"); } catch (err) {
      toast("Couldn't restart by itself. Restart your computer to finish the update.", "bad");
      btn.disabled = false; btn.textContent = "Restart now"; return;
    }
    await new Promise((r) => setTimeout(r, 1800));
    for (let i = 0; i < 40; i++) {
      try { if ((await fetch("/api/ping", { cache: "no-store" })).ok) break; } catch (err) { /* still starting */ }
      await new Promise((r) => setTimeout(r, 500));
    }
    location.reload();
  };
}
refreshChrome();
router();
setInterval(() => {
  refreshChrome();
  if (viewRefresh) { if (!viewRefresh.live) view.classList.add("no-anim"); viewRefresh(); }
}, 20000);
