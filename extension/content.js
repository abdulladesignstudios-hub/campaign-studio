"use strict";
/* Campaign Studio Maps Collector: runs on Google Maps. Reads the businesses in your search results,
   reports to the extension's side panel, and hands them to Campaign Studio (which then finds their emails). */
(() => {
  if (window.__csMapsCollector) return;
  window.__csMapsCollector = true;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const between = (a, b) => a + Math.random() * (b - a);
  const clean = (s) => String(s || "").replace(/[‎‏‪-‮-]/g, "").replace(/\s+/g, " ").trim();
  const digits = (s) => String(s || "").replace(/\D/g, "").length;
  const isPhone = (s) => /^[+(]?[\d][\d\s().\-]{5,}\d$/.test(s) && digits(s) >= 7 && digits(s) <= 15;
  const isHours = (s) => /^(open|closed|closes|opens|open 24 hours|temporarily closed|permanently closed|hours|reopens)\b/i.test(s);
  const SKIP_LINE = /^(sponsored|ad|book online|order online|directions|website|reserve a table|get quote|call|share|save|menu|appointments?|delivery|takeout|dine-in|no reviews|online appointments|on-site services)$/i;
  const DEFAULTS = { max: 120, mode: "auto", pause: 20, autoSend: true };

  /* ------------------------------------------------------------ storage helpers */
  const store = {
    get: (k) => chrome.storage.local.get(k).then((o) => o[k]),
    set: (k, v) => chrome.storage.local.set({ [k]: v }),
  };
  // always sent to the app; "auto" decides by itself whether each business needs opening for its website
  const settings = async () => Object.assign({}, DEFAULTS, (await store.get("settings")) || {}, { autoSend: true, mode: "auto" });
  const ask = (msg) => new Promise((resolve) => {
    try { chrome.runtime.sendMessage(msg, (r) => resolve(chrome.runtime.lastError ? { error: chrome.runtime.lastError.message } : r || {})); }
    catch (e) { resolve({ error: "The extension was updated. Reload this page (F5)." }); }
  });

  /* ------------------------------------------------------------ reading Google Maps */
  function unwrap(url) {
    try {
      const u = new URL(url, location.href);
      if (/(^|\.)google\./.test(u.hostname) && u.pathname.startsWith("/url")) return unwrap(u.searchParams.get("q") || u.searchParams.get("url") || "");
      [...u.searchParams.keys()].filter((k) => /^(utm_|gclid|fbclid|y_source)/i.test(k)).forEach((k) => u.searchParams.delete(k));
      return u.href;
    } catch (e) { return ""; }
  }
  const isOwnSite = (url) => {
    try {
      const h = new URL(url).hostname;
      return /^https?:$/.test(new URL(url).protocol) && !/(^|\.)(google|gstatic|goo\.gl|googleusercontent|g\.page)\b/.test(h);
    } catch (e) { return false; }
  };
  const placeId = (href) => { const m = href.match(/!1s(0x[0-9a-f]+:0x[0-9a-f]+)/i) || href.match(/!19s([\w-]+)/); return m ? m[1] : href.split("?")[0]; };
  const coords = (href) => { const m = href.match(/!3d(-?\d+(?:\.\d+)?)!4d(-?\d+(?:\.\d+)?)/); return m ? [+m[1], +m[2]] : [null, null]; };
  const feedEl = () => document.querySelector('div[role="feed"]');
  const endOfList = (f) => /reached the end of the list/i.test((f.innerText || "").slice(-600));
  // closed businesses never get an email: nobody reads it, or it bounces
  const closedState = (text) => /permanently closed/i.test(text) ? "permanent" : /temporarily closed/i.test(text) ? "temporary" : "";
  const cardLinks = () => Array.from(document.querySelectorAll('div[role="feed"] a[href*="/maps/place/"]')).filter((a) => a.getAttribute("aria-label"));

  // "1,234" -> "1234", "1.2K" -> "1200"
  const countOf = (s) => {
    const m = String(s || "").replace(/\s/g, "").match(/^([\d.,]+)([KkMm])?$/);
    if (!m) return "";
    if (!m[2]) return m[1].replace(/\D/g, "");
    return String(Math.round(parseFloat(m[1].replace(",", ".")) * (/k/i.test(m[2]) ? 1e3 : 1e6)));
  };
  function ratingOf(root, text) {
    let rating = "", reviews = "";
    const img = root.querySelector('[role="img"][aria-label*="star" i]');
    const lbl = img ? img.getAttribute("aria-label") : "";
    let m = lbl.match(/(\d+(?:[.,]\d)?)\s*stars?\s*([\d.,]+\s*[KkMm]?)?/i);
    if (m) { rating = m[1].replace(",", "."); reviews = countOf(m[2]); }
    if (!reviews) {
      const r = Array.from(root.querySelectorAll("[aria-label]")).map((e) => e.getAttribute("aria-label")).find((l) => /^[\d.,]+\s*[KkMm]?\s*reviews?$/i.test(l.trim()));
      if (r) reviews = countOf(r.replace(/reviews?/i, ""));
    }
    m = text.match(/(\d[.,]\d)\s*\(\s*([\d.,]+[KkMm]?)\s*\)/);
    if (m) { rating = rating || m[1].replace(",", "."); reviews = reviews || countOf(m[2]); }
    return [rating, reviews];
  }

  function parseCard(a) {
    const card = a.closest('[role="article"]') || a.parentElement;
    const name = clean(a.getAttribute("aria-label"));
    const href = a.href;
    const [lat, lon] = coords(href);
    const text = card.innerText || "";
    const [rating, reviews] = ratingOf(card, text);
    let website = "";
    const w = card.querySelector('a[data-value="Website" i], a[aria-label*="website" i]');
    if (w) website = unwrap(w.href);
    if (!isOwnSite(website)) website = "";
    let category = "", address = "", phone = "";
    for (const raw of text.split("\n")) {
      const line = clean(raw);
      if (!line || line === name || SKIP_LINE.test(line) || /^\d[.,]\d(\s|\(|$)/.test(line) || /^\(?[\d.,]+[KkMm]?\)?$/.test(line) || /^[“"']/.test(line)) continue;
      const segs = line.split(/\s*[·⋅•]\s*/).map(clean).filter(Boolean);
      for (const s of segs) if (!phone && isPhone(s)) phone = s;
      if (!category && segs.length && /\p{L}/u.test(segs[0]) && !isHours(segs[0]) && !isPhone(segs[0]) && !/^\$+/.test(segs[0])) {
        category = segs[0];
        address = segs.slice(1).filter((s) => !isPhone(s) && !isHours(s) && !/^[$€£₹]+[–-]?[$€£₹]*$/.test(s)).join(", ");
      }
    }
    // Google's own "Book online" / "Reserve a table" button: they already take bookings online
    const mapsBooking = text.split("\n").some((l) => /^(book online|reserve a table|online appointments|book)$/i.test(clean(l)));
    return { id: placeId(href), name, category, address, phone, website, rating, reviews, lat, lon, maps_url: href.split("?")[0], hasSiteButton: !!w, closed: closedState(text), maps_booking: mapsBooking };
  }

  function detailsPanel(name) {
    const mains = Array.from(document.querySelectorAll('div[role="main"][aria-label]'));
    return mains.find((m) => clean(m.getAttribute("aria-label")) === name) || null;
  }

  function parseDetails(root) {
    const q = (s) => root.querySelector(s);
    const site = q('a[data-item-id="authority"]');
    const phoneEl = q('[data-item-id^="phone:tel:"]');
    const addrEl = q('[data-item-id="address"]');
    const catEl = q('button[jsaction*="category"]');
    let phone = "";
    if (phoneEl) {
      const lbl = phoneEl.getAttribute("aria-label") || "";
      phone = clean(lbl.replace(/^[^:]*:\s*/, "")) || clean(phoneEl.innerText) || phoneEl.getAttribute("data-item-id").replace("phone:tel:", "");
    }
    const h1 = q("h1");
    const [rating, reviews] = ratingOf(root, root.innerText || "");
    return {
      name: h1 ? clean(h1.innerText) : "",
      website: site && isOwnSite(unwrap(site.href)) ? unwrap(site.href) : "",
      phone, address: addrEl ? clean(addrEl.innerText) : "", category: catEl ? clean(catEl.innerText) : "", rating, reviews,
      closed: closedState((root.innerText || "").slice(0, 1500)),
    };
  }

  /* the page for a single business (when a search matches only one place, or you opened one) */
  function singlePlace() {
    if (feedEl()) return null;
    const main = Array.from(document.querySelectorAll('div[role="main"][aria-label]')).pop();
    if (!main || !main.querySelector("h1")) return null;
    const d = parseDetails(main);
    if (!d.name) return null;
    const [lat, lon] = coords(location.href);
    return { id: placeId(location.href), lat, lon, maps_url: location.href.split("?")[0], ...d };
  }

  const blocked = () => location.pathname.startsWith("/sorry") || /unusual traffic|not a robot/i.test(document.body ? document.body.innerText.slice(0, 3000) : "");

  /* ------------------------------------------------------------ collecting */
  let stopFlag = false;
  let collecting = false;
  let panelSeen = 0;

  async function waitFor(fn, ms = 15000, step = 300) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      const v = fn();
      if (v) return v;
      if (stopFlag) return null;
      await sleep(step);
    }
    return null;
  }

  async function savePlaces(list, query) {
    const all = (await store.get("places")) || {};
    let added = 0;
    for (const p of list) {
      if (!p.name) continue;
      const old = all[p.id];
      if (!old) added++;
      const merged = Object.assign({}, old || {}, Object.fromEntries(Object.entries(p).filter(([, v]) => v !== "" && v != null)));
      delete merged.hasSiteButton;
      merged.query = (old && old.query) || query || "";
      merged.collected_at = (old && old.collected_at) || Date.now();
      merged.sent = old ? old.sent && !(p.website && !old.website) : false;
      all[p.id] = merged;
    }
    await store.set("places", all);
    return added;
  }

  const currentQuery = () => {
    const box = document.querySelector("#searchboxinput, input[name='q']");
    const m = location.pathname.match(/\/maps\/search\/([^/]+)/);
    return clean(box && box.value) || (m ? decodeURIComponent(m[1].replace(/\+/g, " ")) : "") || "Google Maps";
  };

  async function collect({ max, mode, query, onProgress }) {
    collecting = true;
    stopFlag = false;
    const seen = new Map();
    let details = 0, newCount = 0;
    try {
      const one = singlePlace();
      if (one && !feedEl()) {
        newCount += await savePlaces([one], query);
        onProgress({ found: 1, details: 0, msg: "Saved this business." });
        return { found: 1, added: newCount, ids: [one.id] };
      }
      const feed = await waitFor(feedEl, 15000);
      if (!feed) {
        if (blocked()) throw new Error("BLOCKED");
        const lone = singlePlace();
        if (lone) { newCount += await savePlaces([lone], query); return { found: 1, added: newCount, ids: [lone.id] }; }
        throw new Error("No list of results here. Search for something like “dentists in Austin” first.");
      }
      let idle = 0;
      // open a business only when the list didn't show its website (the list shows it for some, not all)
      const needsOpen = (p) => mode === "complete" || (mode !== "fast" && !p.website && !p.closed);
      const missed = [];   // businesses whose page didn't open in time (slow connection): tried again at the end
      // open one business's page in Maps and read its website, phone and address
      async function openAndRead(a, p, waits) {
        const ready = () => { const m = detailsPanel(p.name); return m && m.querySelector("h1") && m.querySelector("[data-item-id]") ? m : null; };
        let panel = null;
        for (const ms of waits) {
          if (stopFlag || !a.isConnected) break;
          a.scrollIntoView({ block: "center" });
          a.click();
          panel = await waitFor(ready, ms, 250);
          if (panel) break;
        }
        if (!panel) return false;
        await sleep(350);
        const d = parseDetails(panel);
        Object.keys(d).forEach((key) => { if (d[key] && key !== "name") p[key] = d[key]; });
        details++;
        return true;
      }
      let why = "max";
      while (!stopFlag && seen.size < max) {
        if (blocked()) throw new Error("BLOCKED");
        const links = cardLinks();
        const fresh = [];
        for (const a of links) {
          if (seen.size >= max) break;
          const id = placeId(a.href);
          if (seen.has(id)) continue;
          const p = parseCard(a);
          seen.set(id, p);
          fresh.push([a, p]);
        }
        if (fresh.length) {
          idle = 0;
          const quick = fresh.filter(([, p]) => !needsOpen(p));
          const toOpen = fresh.filter(([, p]) => needsOpen(p));
          if (quick.length) newCount += await savePlaces(quick.map(([, p]) => p), query);
          {
            for (let k = 0; k < toOpen.length; k++) {
              const p = toOpen[k][1];
              while (document.hidden && !stopFlag) await sleep(700); // a tab in the background can't open businesses
              if (stopFlag) {
                // stopped: keep what the list already showed for the rest
                newCount += await savePlaces(toOpen.slice(k).map(([, x]) => x), query);
                break;
              }
              // Maps sometimes redraws the list after a click: find this business's card again
              const a = toOpen[k][0].isConnected ? toOpen[k][0] : cardLinks().find((x) => placeId(x.href) === p.id);
              if (a && !(await openAndRead(a, p, [7000, 6000])) && !stopFlag) missed.push(p);
              newCount += await savePlaces([p], query); // always saved, with or without the extra details
              onProgress({ found: seen.size, details, msg: `Reading ${p.name}…` });
              if (a) await sleep(between(600, 1300));
            }
          }
          onProgress({ found: seen.size, details, msg: `Found ${seen.size} so far, scrolling for more…` });
        }
        if (seen.size >= max) break;
        const f = feedEl();
        if (!f) { why = "nofeed"; break; }
        if (endOfList(f)) { why = "end"; break; }
        // Chrome barely runs a Maps tab that's in the background, so the list stops loading: wait until it's in front again
        if (document.hidden) {
          onProgress({ found: seen.size, details, msg: `Paused at ${seen.size}: keep this Google Maps tab in front while it collects.` });
          while (document.hidden && !stopFlag) await sleep(700);
          idle = 0;
          continue;
        }
        if (!fresh.length) idle++;
        if (idle >= 10) { why = "idle"; break; } // nothing new after many tries (about a minute): Maps has no more
        if (idle && idle % 3 === 0) {
          // Maps sometimes stops loading until the list moves a little: scroll up a bit, then back down
          f.scrollTop = Math.max(0, f.scrollHeight - f.clientHeight - 900);
          await sleep(700);
        }
        const last = cardLinks().pop();
        if (last) last.scrollIntoView({ block: "end" });
        f.scrollTop = f.scrollHeight;
        f.dispatchEvent(new WheelEvent("wheel", { deltaY: 600, bubbles: true }));
        await sleep(between(1400, 2400) + idle * 500);
      }
      // second try for the ones whose page didn't open (often just a slow moment on the connection)
      for (let k = 0; k < missed.length && !stopFlag; k++) {
        const p = missed[k];
        while (document.hidden && !stopFlag) await sleep(700);
        onProgress({ found: seen.size, details, msg: `Trying again: ${p.name} (${k + 1} of ${missed.length})…` });
        const a = cardLinks().find((x) => placeId(x.href) === p.id);
        if (a && (await openAndRead(a, p, [12000]))) await savePlaces([p], query);
        await sleep(between(600, 1200));
      }
      if (stopFlag) why = "stopped";
      console.log("[Campaign Studio] collected", seen.size, "stopped because:", why);
      return { found: seen.size, added: newCount, details, ids: [...seen.keys()], why };
    } finally {
      collecting = false;
    }
  }

  /* ------------------------------------------------------------ CSV */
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

  /* ------------------------------------------------------------ sending */
  /* send one search's businesses (all of them, also ones collected before, so the app shows the whole search) */
  async function sendIds(label, ids) {
    const all = (await store.get("places")) || {};
    const list = (ids || []).map((id) => all[id]).filter(Boolean);
    if (!list.length) return { error: "Nothing to send." };
    const r = await ask({ type: "send", label, places: list });
    if (r.error) return r;
    const fresh = (await store.get("places")) || {};
    list.forEach((p) => { if (fresh[p.id]) fresh[p.id].sent = true; });
    await store.set("places", fresh);
    const job = r.jobs[r.jobs.length - 1].job_id;
    await store.set("lastSend", { at: Date.now(), count: list.length, job, label });
    return { ...r, job };
  }

  async function sendUnsent(label) {
    const all = (await store.get("places")) || {};
    const list = Object.values(all).filter((p) => !p.sent);
    if (!list.length) return { error: "Nothing new to send. Everything has already gone to Campaign Studio." };
    const r = await ask({ type: "send", label, places: list });
    if (r.error) return r;
    const fresh = (await store.get("places")) || {};
    list.forEach((p) => { if (fresh[p.id]) fresh[p.id].sent = true; });
    await store.set("places", fresh);
    await store.set("lastSend", { at: Date.now(), count: list.length, job: r.jobs[r.jobs.length - 1].job_id });
    return r;
  }

  /* ------------------------------------------------------------ what this tab is doing (shown in the side panel) */
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const live = { collecting: false, found: null, details: 0, msg: "", cls: "", batch: "", job: "" };
  let total = 0;

  function stateNow() {
    const results = !!feedEl();
    return { ok: true, query: currentQuery(), results, single: !results && !!singlePlace(), blocked: blocked(), ...live };
  }
  function pushLive() {
    updatePill();
    try { chrome.runtime.sendMessage({ type: "cs:live", state: stateNow() }).catch(() => {}); } catch (e) { /* extension reloaded */ }
  }
  const setMsg = (html, cls = "") => { live.msg = html; live.cls = cls; pushLive(); };
  const setBusy = (b) => { live.collecting = b; pushLive(); };

  async function refreshCounts() {
    total = Object.keys((await store.get("places")) || {}).length;
    updatePill();
  }

  async function doCollect() {
    const s = await settings();
    live.found = 0;
    live.details = 0;
    live.job = "";
    setBusy(true);
    setMsg("Reading the results…");
    const query = currentQuery();
    try {
      const r = await collect({ max: s.max, mode: s.mode, query, onProgress: (p) => { live.found = p.found; live.details = p.details; setMsg(esc(p.msg)); refreshCounts(); } });
      const stopped = stopFlag;
      live.found = r.found;
      await refreshCounts();
      // stays "busy" until it has also been sent to Campaign Studio (no second Collect in the middle of sending)
      const what = `${r.found} ${r.found === 1 ? "business" : "businesses"}`;
      if (!r.found) { setMsg("No businesses in this list.", "bad"); return r; }
      if (!s.autoSend) { setMsg(`${stopped ? "Stopped. " : ""}Collected ${what}. Press <b>Send</b> below so Campaign Studio finds their emails.`, "ok"); return r; }
      setMsg(`${stopped ? "Stopped. " : ""}Collected ${what}. Sending to Campaign Studio…`);
      const sent = await sendIds(query, r.ids);
      if (sent.error) {
        setMsg(`${stopped ? "Stopped. " : ""}Collected ${what}, but Campaign Studio didn't get them yet: ${esc(sent.error)} Press <b>Send</b> below once it's open.`, "bad");
        return r;
      }
      live.job = sent.job;
      const end = r.why === "end" || r.why === "idle" ? " That's everything Google Maps showed for this search." : r.why === "max" ? " (the most per search)." : "";
      setMsg(`${stopped ? "Stopped. " : ""}Sent ${what} to Campaign Studio.${end} It's now finding their emails.`, "ok");
      return r;
    } catch (e) {
      live.collecting = false;
      if (e.message === "BLOCKED") setMsg("Google wants to check you're a person. Complete the check on the page yourself, wait a few minutes, then carry on.", "bad");
      else setMsg(esc(e.message), "bad");
      throw e;
    } finally {
      setBusy(false);
    }
  }

  chrome.runtime.onMessage.addListener((msg, sender, reply) => {
    if (!msg || typeof msg.type !== "string" || !msg.type.startsWith("cs:") || msg.type === "cs:live") return;
    if (msg.type === "cs:state") reply(stateNow());
    else if (msg.type === "cs:collect") { if (!collecting && !live.collecting) doCollect().catch(() => {}); reply({ ok: true }); }
    else if (msg.type === "cs:stop") { if (collecting) { stopFlag = true; setMsg("Stopping…"); } reply({ ok: true }); }
    else if (msg.type === "cs:panel") { panelSeen = Date.now(); showPill(); reply({ ok: true }); }
    else if (msg.type === "cs:panel-closed") { panelSeen = 0; showPill(); reply({ ok: true }); }
  });

  chrome.storage.onChanged.addListener((ch) => {
    if (ch.places) refreshCounts();
    if (ch.queue && ch.queue.newValue && !ch.queue.newValue.running && collecting) stopFlag = true;
  });

  // Google Maps changes page without reloading: when you search something new, start fresh in the panel
  let lastKey = "";
  setInterval(() => {
    const key = location.pathname + "|" + !!feedEl();
    if (key === lastKey) return;
    lastKey = key;
    if (!collecting && !live.batch) { live.found = null; live.msg = ""; live.cls = ""; live.job = ""; }
    pushLive();
  }, 1000);

  /* ------------------------------------------------------------ the small button on the map */
  const host = document.createElement("div");
  host.id = "cs-maps-collector";
  host.style.cssText = "position:fixed;z-index:2147483000;right:64px;bottom:26px;";
  const shadow = host.attachShadow({ mode: "open" });
  shadow.innerHTML = `<style>
    :host { all: initial; }
    * { box-sizing: border-box; font-family: "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; }
    [hidden] { display: none !important; }
    .pill { position: relative; overflow: hidden; display: inline-flex; align-items: center; gap: 9px; height: 40px; padding: 0 8px 0 5px; border-radius: 99px; cursor: pointer; color: #fff4ec; font-weight: 650; font-size: 13px; user-select: none;
      background: linear-gradient(180deg, rgba(255, 255, 255, .16), transparent 55%), linear-gradient(105deg, #7a0d0b 0%, #b8180f 55%, #e8431a 100%);
      box-shadow: 0 0 0 1px rgba(255, 210, 180, .35) inset, 0 14px 30px -12px rgba(222, 52, 23, .8), 0 4px 12px -6px rgba(60, 0, 0, .5);
      animation: in .45s cubic-bezier(.16, 1, .3, 1); transition: transform .15s; }
    .pill:hover { transform: translateY(-1px); } .pill:active { transform: scale(.98); }
    @keyframes in { from { opacity: 0; transform: translateY(12px) scale(.96); } }
    .logo { width: 30px; height: 30px; border-radius: 99px; display: grid; place-items: center; flex: none; position: relative;
      background: linear-gradient(180deg, #ffd65e, #ff8a2a 55%, #f0461b); box-shadow: 0 1px 0 rgba(255, 255, 255, .45) inset, 0 0 10px rgba(255, 160, 40, .6); }
    .logo svg { width: 15px; height: 15px; }
    .busy .logo::after { content: ""; position: absolute; inset: -3px; border-radius: 99px; border: 2px solid transparent; border-top-color: #ffd27a; border-right-color: #ffb347; animation: spin .9s linear infinite; }
    @keyframes spin { to { transform: rotate(360deg); } }
    .t { white-space: nowrap; padding-right: 6px; } .t b { font-variant-numeric: tabular-nums; }
    .x { width: 26px; height: 26px; border-radius: 99px; border: 0; background: rgba(70, 4, 4, .35); color: #fff; cursor: pointer; font-size: 10px; display: grid; place-items: center; }
    .x:hover { background: rgba(255, 120, 120, .3); color: #fff; }
    .tip { position: absolute; right: 0; bottom: 48px; width: 250px; padding: 10px 12px; border-radius: 12px; background: #8c100c; color: #fff4ec; font-size: 12.5px; line-height: 1.4; box-shadow: 0 14px 30px -10px rgba(0, 0, 0, .6); animation: in .3s ease; }
  </style>
  <div class="pill" data-a="open" title="Open the Campaign Studio panel">
    <span class="logo"><svg viewBox="0 0 24 24" fill="#fff"><path d="M12 2.5c.4 3 4.9 5.4 4.9 10.6a4.9 4.9 0 0 1-9.8 0c0-2.5 1.3-4.2 2.6-5.3.1 1.8.9 3 2.1 3.5-.5-3.2-.4-5.9.2-8.8Z"/></svg></span>
    <span class="t" data-v="t">Campaign Studio</span>
    <button class="x" data-a="stop" title="Stop" hidden>■</button>
  </div>
  <div class="tip" data-v="tip" hidden>Click the <b>Campaign Studio</b> icon in your browser's toolbar (top right) to open the panel.</div>`;
  const $ = (s) => shadow.querySelector(s);

  function updatePill() {
    const pill = $(".pill");
    pill.classList.toggle("busy", live.collecting);
    $('[data-a="stop"]').hidden = !live.collecting;
    $('[data-v="t"]').innerHTML = live.collecting ? `Collecting · <b>${live.found || 0}</b>`
      : live.batch ? esc(live.batch)
        : total ? `<b>${total.toLocaleString()}</b> collected` : "Collect with Campaign Studio";
  }

  // hide this button while the side panel is open in this window (the panel sends a short "I'm open" every 1.5 seconds)
  function showPill() { host.style.display = Date.now() - panelSeen < 4000 ? "none" : ""; }
  setInterval(showPill, 1000);

  let tipTimer = null;
  shadow.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-a]");
    if (!b) return;
    if (b.dataset.a === "stop") {
      e.stopPropagation();
      stopFlag = true;
      const q = await store.get("queue");
      if (q && q.running) await store.set("queue", { ...q, running: false, paused: q.idx < q.items.length });
      setMsg("Stopping…");
      return;
    }
    const r = await ask({ type: "openPanel" });
    if (r.error) {
      $('[data-v="tip"]').hidden = false;
      clearTimeout(tipTimer);
      tipTimer = setTimeout(() => { $('[data-v="tip"]').hidden = true; }, 6000);
    }
  });

  /* ------------------------------------------------------------ batch searches (one tab works through a list) */
  const searchUrl = (q) => `${location.origin}/maps/search/${encodeURIComponent(q).replace(/%20/g, "+")}/`;
  const onSearchFor = (q) => {
    const m = location.pathname.match(/\/maps\/search\/([^/]+)/);
    return m && clean(decodeURIComponent(m[1].replace(/\+/g, " "))).toLowerCase() === clean(q).toLowerCase();
  };

  async function runQueue() {
    const me = await ask({ type: "whoami" });
    let q = await store.get("queue");
    for (let i = 0; i < 12 && q && q.running && q.tabId == null; i++) { await sleep(250); q = await store.get("queue"); }
    if (!q || !q.running || q.tabId !== me.tabId) return;
    const item = q.items[q.idx];
    if (!item) { await store.set("queue", { ...q, running: false }); return; }
    if (!onSearchFor(item.q)) { location.href = searchUrl(item.q); return; }
    const s = await settings();
    const tag = `Batch · ${q.idx + 1} of ${q.items.length}`;
    live.batch = tag;
    live.found = 0;
    live.job = "";
    setBusy(true);
    setMsg("Reading the results…");
    let res = { found: 0 };
    try {
      res = await collect({ max: s.max, mode: s.mode, query: item.q, onProgress: (p) => { live.found = p.found; setMsg(esc(p.msg)); refreshCounts(); } });
    } catch (e) {
      live.collecting = false;
      if (e.message === "BLOCKED") {
        await store.set("queue", { ...(await store.get("queue")), running: false, paused: true, note: "Google asked to check you're a person." });
        live.batch = "";
        setMsg("Google wants to check you're a person. Complete the check yourself, wait a few minutes, then press Resume batch.", "bad");
        return;
      }
      res = { found: 0, error: e.message };
    }
    live.collecting = false;
    live.found = res.found;
    q = await store.get("queue");
    q.items[q.idx] = { ...item, status: res.error ? "error" : "done", found: res.found, error: res.error || "" };
    if (!q.running) { await store.set("queue", q); live.batch = ""; setMsg("Batch stopped. Press Resume batch to carry on."); return; }
    if (s.autoSend && res.found) {
      setMsg("Sending to Campaign Studio…");
      const r = await sendIds(item.q, res.ids);
      q.items[q.idx].sent = !r.error;
      if (r.error) q.items[q.idx].error = r.error;
    }
    q.idx += 1;
    if (q.idx >= q.items.length) {
      q.running = false;
      q.finished = Date.now();
      await store.set("queue", q);
      live.batch = "";
      if (s.autoSend) {
        // anything that didn't go through earlier (app busy or closed for a moment) gets one more try
        const left = Object.values((await store.get("places")) || {}).filter((p) => !p.sent).length;
        if (left) {
          const r = await sendUnsent(`${q.items.length} Google Maps searches`);
          if (r.error) { setMsg(`Batch finished, but ${left} businesses couldn't be sent: ${esc(r.error)} Press Send when the app is open.`, "bad"); return; }
          q.items.forEach((it) => { it.sent = true; it.error = ""; });
          await store.set("queue", q);
        }
      }
      setMsg(`Batch finished: ${q.items.length} searches.${s.autoSend ? ' Everything went to Campaign Studio. <a data-open="">Open it</a>' : " Press Send to give them to Campaign Studio."}`, "ok");
      return;
    }
    await store.set("queue", q);
    // a short, friendly pause between searches
    const wait = Math.round(s.pause * between(0.8, 1.3));
    for (let t = wait; t > 0; t--) {
      const cur = await store.get("queue");
      if (!cur || !cur.running) { live.batch = ""; setMsg("Batch stopped. Press Resume batch to carry on."); return; }
      live.msg = `Next search in ${t}s: ${esc(q.items[q.idx].q)}`;
      live.cls = "";
      pushLive();
      await sleep(1000);
    }
    location.href = searchUrl(q.items[q.idx].q);
  }

  /* ------------------------------------------------------------ start */
  (async () => {
    if (location.pathname.startsWith("/sorry")) {
      const q = await store.get("queue");
      if (q && q.running) await store.set("queue", { ...q, running: false, paused: true, note: "Google asked to check you're a person." });
      pushLive();
      return; // no button on Google's check page
    }
    // if the side panel is already open in this window, keep the red button hidden from the start
    try { chrome.runtime.sendMessage({ type: "cs:panel?" }, (r) => { void chrome.runtime.lastError; if (r && r.open) { panelSeen = Date.now(); showPill(); } }); } catch (e) { /* extension reloaded */ }
    document.documentElement.appendChild(host);
    await refreshCounts();
    const q = await store.get("queue");
    if (q && q.running) runQueue();
    else pushLive();
  })();
})();
