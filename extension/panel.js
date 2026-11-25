"use strict";
/* Side panel: shows what the current Google Maps tab is doing, the collected businesses, and batch searches. */
const $ = (s) => document.querySelector(s);
const DEFAULTS = { max: 120, mode: "auto", pause: 20, autoSend: true };
if (new URLSearchParams(location.search).get("popup")) document.body.classList.add("popup");

/* spiky flames for the card at the top (same recipe as the app's home card) */
function flamesSVG() {
  const W = 400, H = 200;
  const f = (v) => v.toFixed(1);
  const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const prof = (x) => 0.12 + 0.88 * smooth(0.15, 0.9, Math.min(1, Math.max(0, x / W)));
  function shape(n, lo, hi, lean, xSeed, hSeed) {
    const rx = rng(xSeed), rh = rng(hSeed);
    const step = W / n;
    const xs = Array.from({ length: n + 1 }, (_, i) => (i - 0.3) * step + (rx() - 0.5) * step * 0.3);
    const vy = xs.map((x) => H - H * (lo * 0.45 + (hi - lo) * prof(x) * (0.1 + 0.16 * rh())));
    let d = `M-20 ${H + 20}L${f(xs[0])} ${f(vy[0])}`;
    for (let i = 0; i < n; i++) {
      const xa = xs[i], ya = vy[i], xb = xs[i + 1], yb = vy[i + 1];
      const xt = (xa + xb) / 2 + lean * step * (0.2 + 0.3 * rh());
      const yt = H - H * (lo + (hi - lo) * prof(xt) * (0.5 + 0.5 * rh()));
      d += `C${f(xa + (xt - xa) * 0.55)} ${f(ya - (ya - yt) * 0.08)} ${f(xt - (xt - xa) * 0.18)} ${f(yt + (ya - yt) * 0.5)} ${f(xt)} ${f(yt)}`;
      d += `C${f(xt + (xb - xt) * 0.06)} ${f(yt + (yb - yt) * 0.55)} ${f(xb - (xb - xt) * 0.45)} ${f(yb - (yb - yt) * 0.08)} ${f(xb)} ${f(yb)}`;
    }
    return d + `L${W + 20} ${H + 20}Z`;
  }
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const layers = [[7, 0.12, 0.95, 0.5, ["#ff5a1a", "#c4170e", "#6e0907"], 2.8],
    [9, 0.08, 0.74, 0.45, ["#ff9a32", "#ff5016", "#c41d0e"], 2.2],
    [12, 0.05, 0.52, 0.4, ["#ffd65e", "#ffa234", "#ff5c16"], 1.7],
    [16, 0.03, 0.27, 0.35, ["#fff4c2", "#ffd45a", "#ffa63a"], 1.3]];
  const defs = layers.map(([, , , , c], i) => `<linearGradient id="pf${i}" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="${c[0]}"/><stop offset=".55" stop-color="${c[1]}"/><stop offset="1" stop-color="${c[2]}"/></linearGradient>`).join("");
  const paths = layers.map(([n, lo, hi, lean, , dur], i) => {
    const ds = [11, 23, 37].map((sd) => shape(n, lo, hi, lean, 100 + i, sd * (i + 3)));
    const anim = still ? "" : `<animate attributeName="d" dur="${dur}s" repeatCount="indefinite" calcMode="spline" keyTimes="0;.33;.66;1" keySplines=".45 0 .55 1;.45 0 .55 1;.45 0 .55 1" values="${ds.join(";")};${ds[0]}"/>`;
    return `<path fill="url(#pf${i})" d="${ds[0]}">${anim}</path>`;
  }).join("");
  return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><defs>${defs}</defs>${paths}</svg>`;
}
$("#now .fire").innerHTML = flamesSVG();

const ask = (msg) => new Promise((res) => chrome.runtime.sendMessage(msg, (r) => res(chrome.runtime.lastError ? { error: chrome.runtime.lastError.message } : r || {})));
const askTab = (tabId, msg) => new Promise((res) => {
  try { chrome.tabs.sendMessage(tabId, msg, (r) => res(chrome.runtime.lastError ? null : r || null)); } catch (e) { res(null); }
});
const get = (k) => chrome.storage.local.get(k).then((o) => o[k]);
const set = (k, v) => chrome.storage.local.set({ [k]: v });
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const note = (html, cls = "") => { const n = $("#note"); n.className = "note " + cls; n.innerHTML = html; };
/* a cell for Excel / Google Sheets: text that starts like a formula gets a ' in front so it can't run,
   but plain phone numbers such as +61 2 9332 2531 are left exactly as they are */
const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s) && !/^[+\-]?[\d\s().\-\/]+$/.test(s)) s = "'" + s;
  return `"${s.replace(/"/g, '""')}"`;
};
const CSV_COLS = [["name", "Business"], ["category", "Category"], ["phone", "Phone"], ["website", "Website"], ["address", "Address"],
  ["rating", "Rating"], ["reviews", "Reviews"], ["closed", "Closed"], ["maps_url", "Google Maps link"], ["query", "Search"], ["lat", "Latitude"], ["lon", "Longitude"]];
const toCsv = (list) => [CSV_COLS.map(([, h]) => h)].concat(list.map((p) => CSV_COLS.map(([k]) => p[k] ?? "")))
  .map((row) => row.map(csvCell).join(",")).join("\r\n");
const n = (x) => Number(x || 0).toLocaleString();

/* ---------------------------------------------------------------- connection to the app */
async function checkConnection() {
  const c = $("#conn");
  const r = await ask({ type: "status" });
  c.className = "conn " + (r.connected ? "ok" : "bad");
  c.querySelector("span").textContent = r.connected ? "Connected" : r.paired ? "App closed" : "Not connected";
  c.title = r.connected ? "Campaign Studio is running and paired. Click to change the pairing code." : (r.error || "");
  $("#pair").hidden = !!r.connected || !!r.paired;
  drawSell(r);
  return r;
}
/* "What do you sell?": the app marks each business hot, warm or cold for that */
function drawSell(r) {
  const box = $("#sell-box"), s = $("#sell");
  box.hidden = !(r.connected && r.sells && r.sells.length);
  if (box.hidden || s._csOpen) return;
  const want = (r.sell || "") + "|" + r.sells.map(([k]) => k).join();
  if (s.dataset.k === want) return;
  s.dataset.k = want;
  s.innerHTML = (r.sell ? "" : `<option value="" selected disabled>Pick one to find hot leads…</option>`)
    + r.sells.map(([k, t]) => `<option value="${esc(k)}" ${k === r.sell ? "selected" : ""}>${esc(t)}</option>`).join("");
  box.classList.toggle("unset", !r.sell);
}
$("#sell").onchange = async (e) => {
  const r = await ask({ type: "sell", sell: e.target.value });
  if (r.error) { note(esc(r.error), "bad"); return; }
  $("#sell-box").classList.remove("unset");
  e.target.dataset.k = "";
  note(e.target.value === "any" ? "Leads won't be sorted." : "Got it. Hot leads go to the top in Campaign Studio.", "ok");
  if (jobId) { clearTimeout(jobTimer); pollJob(); }
};
$("#conn").onclick = () => { $("#pair").hidden = !$("#pair").hidden; if (!$("#pair").hidden) $("#code").focus(); };
$("#pair-btn").onclick = async () => {
  $("#pair-err").textContent = "";
  $("#pair-btn").disabled = true;
  const r = await ask({ type: "pair", code: $("#code").value });
  $("#pair-btn").disabled = false;
  if (r.error) { $("#pair-err").textContent = r.error; return; }
  $("#code").value = "";
  note("Connected to Campaign Studio ✓", "ok");
  checkConnection();
};
$("#code").addEventListener("keydown", (e) => { if (e.key === "Enter") $("#pair-btn").click(); });

/* ---------------------------------------------------------------- the current tab */
let tabId = null;
let lastState = null;

async function activeTab() {
  const [t] = await chrome.tabs.query({ active: true, currentWindow: true });
  return t || null;
}

function render(st) {
  lastState = st;
  watchJob((st && !st.blocked && st.job) || "");
  const now = $("#now");
  const busy = !!(st && st.collecting);
  now.classList.toggle("busy", busy);
  $("#now-bar").hidden = !busy;
  $("#now-live").textContent = busy ? "Collecting" : "";
  $("#stop").hidden = !busy && !(st && st.batch);
  $("#open-maps").hidden = !!st;
  $("#collect").hidden = !st || busy || !!(st && st.batch);
  $("#collect").disabled = !!(st && (st.blocked || (!st.results && !st.single)));
  $("#now-tag").textContent = st && st.batch ? st.batch : "This tab";
  const msg = $("#now-msg");
  msg.className = "msg " + ((st && st.cls) || "");
  if (!st) {
    $("#now-q").textContent = "Open Google Maps";
    $("#now-count").hidden = true;
    msg.textContent = "Search for a type of business there, for example “dentists in Austin”. Then come back here.";
    return;
  }
  if (st.blocked) {
    $("#now-q").textContent = "Google wants a quick check";
    $("#now-count").hidden = true;
    msg.textContent = "Complete the check on the page yourself, wait a few minutes, then carry on.";
    msg.className = "msg bad";
    return;
  }
  $("#now-q").textContent = st.results || st.single ? st.query : "Google Maps";
  const shown = busy || st.found != null;
  $("#now-count").hidden = !shown;
  if (shown) {
    $("#now-found").textContent = n(st.found);
    $("#now-unit").textContent = busy ? "found so far" : st.found === 1 ? "business found" : "businesses found";
  }
  if (st.msg) msg.innerHTML = st.msg;
  else if (st.single) msg.textContent = "This is one business. Collect it, or search for a type of business to get a whole list.";
  else if (st.results) msg.textContent = "Ready. Collect scrolls the list for you and reads each business.";
  else msg.textContent = "Search for a type of business, for example “dentists in Austin”.";
  const open = msg.querySelector("[data-open]");
  if (open) open.onclick = () => ask({ type: "openApp", job: open.dataset.open || "" });
}

/* after a search is sent, show how Campaign Studio is getting on with finding the emails */
let jobId = "", jobTimer = null;
function watchJob(id) {
  if (id === jobId) return;
  jobId = id;
  clearTimeout(jobTimer);
  $("#job").hidden = !id;
  if (id) pollJob();
}
async function pollJob() {
  const id = jobId;
  if (!id) return;
  const j = await ask({ type: "job", id });
  if (id !== jobId) return;
  const box = $("#job");
  if (j.error) {
    box.innerHTML = `<div class="jrow"><span>${esc(j.error)}</span></div>`;
    jobTimer = setTimeout(pollJob, 5000);
    return;
  }
  const running = j.status === "running";
  const pct = j.with_site ? Math.round((100 * j.checked) / j.with_site) : running ? 5 : 100;
  box.innerHTML = `<div class="jhead"><b>${running ? "Finding emails…" : j.status === "cancelled" ? "Stopped" : "Emails found"}</b><span>${running ? `${n(j.checked)} of ${n(j.with_site)} websites checked` : ""}</span></div>
    <div class="jbar"><i style="width:${running ? Math.max(4, pct) : 100}%"></i></div>
    <div class="jnums">${!running && j.sell && j.sell !== "any"
      ? `<div class="hotn"><b>${n(j.hot)}</b><span>hot ${j.hot === 1 ? "lead" : "leads"}</span></div>`
      : `<div><b>${n(j.checked)}</b><span>websites checked</span></div>`}<div class="em"><b>${n(j.safe ?? j.emails)}</b><span>safe emails</span></div></div>
    ${!running && (j.risky || j.dropped || j.closed) ? `<p class="jfine">${[
      j.dropped ? `${n(j.dropped)} bad ${j.dropped === 1 ? "address" : "addresses"} thrown out` : "",
      j.risky ? `${n(j.risky)} risky left unticked` : "",
      j.closed ? `${n(j.closed)} closed ${j.closed === 1 ? "business" : "businesses"} skipped` : ""].filter(Boolean).join(" · ")}</p>` : ""}
    ${!running && !j.sell ? `<p class="jfine">Pick <b>What do you sell?</b> above to see which ones are hot leads.</p>` : ""}
    ${!running && j.hidden_reviews ? `<p class="jfine">Google Maps hid the number of reviews. Sign in to Google in this browser and collect again for better hot leads.</p>` : ""}
    <button class="btn hot block" id="job-open" type="button">${running ? "Watch it in Campaign Studio" : j.sell && j.sell !== "any" && j.hot ? `See the ${n(j.hot)} hot ${j.hot === 1 ? "lead" : "leads"} in Campaign Studio` : `See the ${n(j.safe ?? j.emails)} safe emails in Campaign Studio`}</button>`;
  $("#job-open").onclick = () => ask({ type: "openApp", job: id });
  if (running) jobTimer = setTimeout(pollJob, 1500);
}

let refreshing = null;
async function refreshTab() {
  clearTimeout(refreshing);
  refreshing = setTimeout(async () => {
    const t = await activeTab();
    tabId = t ? t.id : null;
    const st = tabId != null ? await askTab(tabId, { type: "cs:state" }) : null;
    render(st && st.ok ? st : null);
  }, 120);
}
/* while this panel is open, the red button on the Maps pages in this window hides itself: every 1.5 seconds we tell
   each tab "the panel is open". A tab shows its button again a few seconds after that stops (panel closed),
   which also works after a page reloads or moves to the next search. */
let myWindow = null;
const tellTabs = async (type) => {
  try {
    if (myWindow == null) myWindow = (await chrome.windows.getCurrent()).id;
    for (const t of await chrome.tabs.query({ windowId: myWindow })) {
      try { chrome.tabs.sendMessage(t.id, { type }, () => void chrome.runtime.lastError); } catch (e) { /* tab not ready */ }
    }
  } catch (e) { /* window closing */ }
};
tellTabs("cs:panel");
setInterval(() => tellTabs("cs:panel"), 1500);
addEventListener("pagehide", () => tellTabs("cs:panel-closed"));
chrome.tabs.onActivated.addListener(refreshTab);
chrome.tabs.onUpdated.addListener((id, info) => { if (id === tabId && (info.status || info.url)) refreshTab(); });
chrome.windows && chrome.windows.onFocusChanged && chrome.windows.onFocusChanged.addListener(refreshTab);
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg && msg.type === "cs:live" && sender.tab && sender.tab.id === tabId) render(msg.state);
  // a Maps page that just loaded asks whether the panel is open in its window (so its red button stays hidden)
  if (msg && msg.type === "cs:panel?" && sender.tab && myWindow != null && sender.tab.windowId === myWindow) reply({ open: true });
});

$("#collect").onclick = async () => {
  if (tabId == null) return;
  $("#collect").disabled = true;
  const r = await askTab(tabId, { type: "cs:collect" });
  if (!r) { note("Reload the Google Maps page (F5), then try again.", "bad"); refreshTab(); }
};
$("#stop").onclick = async () => {
  const q = await get("queue");
  if (q && q.running) await set("queue", { ...q, running: false, paused: q.idx < q.items.length });
  if (tabId != null) await askTab(tabId, { type: "cs:stop" });
};
$("#open-maps").onclick = () => ask({ type: "open", url: "https://www.google.com/maps" });

/* ---------------------------------------------------------------- collected businesses */
async function counts() {
  const all = Object.values((await get("places")) || {});
  const unsent = all.filter((p) => !p.sent).length;
  $("#total").textContent = n(all.length);
  $("#send").hidden = !unsent;
  $("#send").textContent = `Send ${n(unsent)} waiting to Campaign Studio`;
}

$("#send").onclick = async () => {
  const all = (await get("places")) || {};
  const list = Object.values(all).filter((p) => !p.sent);
  if (!list.length) return;
  $("#send").disabled = true;
  note("Sending…");
  const queries = [...new Set(list.map((p) => p.query).filter(Boolean))];
  const label = queries.length === 1 ? queries[0] : queries.length ? `${queries[0]} + ${queries.length - 1} more` : "Google Maps";
  const r = await ask({ type: "send", label, places: list });
  if (r.error) { note(esc(r.error), "bad"); $("#send").disabled = false; counts(); checkConnection(); return; }
  const fresh = (await get("places")) || {};
  list.forEach((p) => { if (fresh[p.id]) fresh[p.id].sent = true; });
  await set("places", fresh);
  const job = r.jobs[r.jobs.length - 1].job_id;
  note(`Sent ${n(r.count)}. Campaign Studio is finding their emails. <a id="watch">Watch it</a>`, "ok");
  $("#watch").onclick = () => ask({ type: "openApp", job });
  $("#send").disabled = false;
  counts();
};

$("#csv").onclick = async () => {
  const list = Object.values((await get("places")) || {});
  if (!list.length) { note("Nothing collected yet.", "bad"); return; }
  await ask({ type: "download", filename: `Google Maps businesses ${new Date().toISOString().slice(0, 10)}.csv`, csv: toCsv(list) });
  note(`Saved ${n(list.length)} businesses to your Downloads folder.`, "ok");
};

let clearArmed = 0;
$("#clear").onclick = async () => {
  // ask in place instead of a system pop-up: the first click asks, a second click within 4 s clears
  const a = $("#clear");
  if (Date.now() - clearArmed > 4000) {
    clearArmed = Date.now();
    a.textContent = "Click again to clear";
    a.classList.add("armed");
    note("This empties the extension's list. Anything already sent to Campaign Studio stays there.");
    setTimeout(() => { if (Date.now() - clearArmed >= 4000) { a.textContent = "Clear"; a.classList.remove("armed"); } }, 4100);
    return;
  }
  clearArmed = 0;
  a.textContent = "Clear";
  a.classList.remove("armed");
  await set("places", {});
  note("Cleared.");
  counts();
};

/* ---------------------------------------------------------------- batch searches */
async function loadSettings() {
  const s = Object.assign({}, DEFAULTS, (await get("settings")) || {});
  $("#max").value = String(s.max);
  $("#pause").value = String(s.pause);

}
async function saveSettings() {
  const s = Object.assign({}, DEFAULTS, (await get("settings")) || {});
  Object.assign(s, { max: +$("#max").value, mode: "auto", pause: +$("#pause").value, autoSend: true });
  await set("settings", s);
}
["#max", "#pause"].forEach((id) => $(id).addEventListener("change", saveSettings));

async function drawQueue() {
  const q = await get("queue");
  const box = $("#progress");
  const running = !!(q && q.running);
  $("#start").hidden = running;
  $("#bstop").hidden = !running;
  $("#start").textContent = q && q.paused && !running ? "Resume" : "Start";
  if (running) $("#batch").open = true;
  if (!q || !q.items || !q.items.length) { box.innerHTML = ""; return; }
  const done = q.items.filter((i) => i.status === "done").length;
  const found = q.items.reduce((t, i) => t + (i.found || 0), 0);
  box.innerHTML = `<div class="head2">${running ? `Working on search ${Math.min(q.idx + 1, q.items.length)} of ${q.items.length}` : q.paused ? `Paused after ${done} of ${q.items.length} searches` : `Done: ${q.items.length} searches, all sent to Campaign Studio`}${q.note ? ` · ${esc(q.note)}` : ""}</div>` +
    q.items.map((it, i) => {
      const cur = running && i === q.idx;
      const s = it.status === "done" ? "✓" : it.status === "error" ? "!" : cur ? "◌" : "·";
      return `<div class="it ${cur ? "cur" : ""} ${it.status === "error" ? "err" : ""}" title="${esc(it.error || "")}"><span class="s">${s}</span><span class="q2">${esc(it.q)}</span><span class="n">${it.found != null ? `${n(it.found)} ${it.found === 1 ? "business" : "businesses"}` : ""}</span></div>`;
    }).join("");
}

$("#start").onclick = async () => {
  await saveSettings();
  const old = await get("queue");
  let items, idx = 0;
  const typed = $("#queries").value.split("\n").map((s) => s.trim()).filter(Boolean).join("\n");
  const same = old && old.items && old.items.map((i) => i.q).join("\n") === typed;
  if (old && old.paused && same && old.idx < old.items.length) {
    items = old.items; idx = old.idx; // carry on where it stopped
  } else {
    const qs = [...new Set(typed.split("\n").filter(Boolean))].slice(0, 300);
    if (!qs.length) { note("Type at least one search, one per line.", "bad"); return; }
    items = qs.map((q) => ({ q, status: "waiting" }));
  }
  await set("queue", { items, idx, running: true, paused: false, tabId: null, started: Date.now() });
  const url = `https://www.google.com/maps/search/${encodeURIComponent(items[idx].q).replace(/%20/g, "+")}/`;
  const r = await ask({ type: "startQueue", url });
  if (r.error) note(esc(r.error), "bad");
  drawQueue();
};
$("#bstop").onclick = async () => {
  const q = await get("queue");
  if (q) await set("queue", { ...q, running: false, paused: q.idx < q.items.length });
  drawQueue();
};

chrome.storage.onChanged.addListener((ch) => {
  if (ch.places) counts();
  if (ch.queue) { drawQueue(); refreshTab(); }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) { checkConnection(); refreshTab(); } });

(async () => {
  await loadSettings();
  counts();
  drawQueue();
  const q = await get("queue");
  if (q && q.items && !$("#queries").value) $("#queries").value = q.items.map((i) => i.q).join("\n");
  refreshTab();
  checkConnection();
  setInterval(checkConnection, 30000);
})();
