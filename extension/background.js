"use strict";
/* Campaign Studio Maps Collector: talks to the Campaign Studio app running on this computer. */

const PORTS = Array.from({ length: 26 }, (_, i) => 8765 + i);

async function getPairing() {
  const { pairing } = await chrome.storage.local.get("pairing");
  return pairing || null;
}

function parseCode(code) {
  const m = String(code || "").trim().match(/^CS-(\d{2,5})-([0-9a-f]{12,64})$/i);
  return m ? { port: +m[1], key: m[2].toLowerCase() } : null;
}

async function hello(port, key, wait = 2000) {
  let r;
  try {
    r = await fetch(`http://127.0.0.1:${port}/api/ext/hello?browser=${/Edg\//.test(navigator.userAgent) ? "edge" : "chrome"}`, { headers: { "X-Ext-Key": key }, signal: AbortSignal.timeout(wait) });
  } catch (e) {
    return null; // nothing listening on this port
  }
  if (r.status === 401) throw new Error("PAIR");
  if (!r.ok) return null;
  const j = await r.json().catch(() => null);
  return j && j.app === "campaign-studio" ? j : null;
}

/* find the running app (its port can change), using the saved pairing key */
async function findApp() {
  const p = await getPairing();
  if (!p || !p.key) throw new Error("Not connected yet. Click the extension icon and paste the pairing code from Campaign Studio.");
  const ports = [p.port, ...PORTS.filter((x) => x !== p.port)];
  for (let attempt = 0; attempt < 3; attempt++) {
    for (const port of attempt ? [p.port] : ports) {
      try {
        // the usual port gets plenty of time (the app may be busy checking websites); the others are a quick scan
        const info = await hello(port, p.key, port === p.port ? 8000 : 1500);
        if (info) {
          if (port !== p.port) await chrome.storage.local.set({ pairing: { ...p, port } });
          return { port, key: p.key, info };
        }
      } catch (e) {
        if (e.message === "PAIR") throw new Error("The pairing code has changed. Copy the new code from Campaign Studio (Find leads → Extension setup).");
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error("Campaign Studio isn't running. Open it on this computer, then try again.");
}

async function sendPlaces(label, places) {
  const app = await findApp();
  const out = [];
  // send in chunks so very big collections don't make one huge request
  for (let i = 0; i < places.length; i += 1500) {
    const chunk = places.slice(i, i + 1500);
    const r = await fetch(`http://127.0.0.1:${app.port}/api/ext/places`, {
      method: "POST", headers: { "Content-Type": "application/json", "X-Ext-Key": app.key },
      body: JSON.stringify({ label: places.length > 1500 ? `${label} (part ${out.length + 1})` : label, places: chunk }),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `Campaign Studio said no (${r.status}).`);
    out.push(j);
  }
  return { ok: true, jobs: out, url: out[out.length - 1].url, count: places.length };
}

function csvDownload(filename, csv) {
  const url = "data:text/csv;charset=utf-8," + encodeURIComponent("﻿" + csv);
  return chrome.downloads.download({ url, filename: filename.replace(/[\\/:*?"<>|]+/g, " ").slice(0, 120), saveAs: false });
}

/* clicking the toolbar icon opens the side panel (or, in a browser without side panels, the same page as a popup) */
function setupPanel() {
  if (chrome.sidePanel && chrome.sidePanel.setPanelBehavior) {
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  } else {
    chrome.action.setPopup({ popup: "panel.html?popup=1" });
  }
}
chrome.runtime.onInstalled.addListener(setupPanel);
chrome.runtime.onStartup.addListener(setupPanel);
setupPanel();

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (!msg || typeof msg.type !== "string" || msg.type.startsWith("cs:")) return false; // tab <-> panel messages
  (async () => {
    switch (msg.type) {
      case "openPanel": {
        if (!chrome.sidePanel || !sender.tab) throw new Error("No side panel");
        await chrome.sidePanel.open({ windowId: sender.tab.windowId });
        return { ok: true };
      }
      case "whoami": return { tabId: sender.tab ? sender.tab.id : null };
      case "pair": {
        const p = parseCode(msg.code);
        if (!p) throw new Error("That doesn't look like a pairing code. It looks like CS-8765-1a2b3c…");
        let ok = null;
        try { ok = await hello(p.port, p.key); } catch (e) { throw new Error("Campaign Studio didn't accept this code. Copy it again from the app."); }
        if (!ok) {
          await chrome.storage.local.set({ pairing: p });
          await findApp(); // maybe the app moved to another port
        } else {
          await chrome.storage.local.set({ pairing: p });
        }
        return { ok: true };
      }
      case "status": {
        try { const a = await findApp(); return { connected: true, port: a.port, sell: a.info.sell || "", sells: a.info.sells || [] }; }
        catch (e) { return { connected: false, error: e.message, paired: !!(await getPairing()) }; }
      }
      case "send": return await sendPlaces(msg.label || "Google Maps", msg.places || []);
      case "sell": {
        const app = await findApp();
        const r = await fetch(`http://127.0.0.1:${app.port}/api/ext/sell`, {
          method: "POST", headers: { "Content-Type": "application/json", "X-Ext-Key": app.key }, body: JSON.stringify({ sell: msg.sell }) });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "Campaign Studio couldn't save that.");
        return j;
      }
      case "job": {
        const app = await findApp();
        const r = await fetch(`http://127.0.0.1:${app.port}/api/ext/jobs/${encodeURIComponent(msg.id)}`, { headers: { "X-Ext-Key": app.key } });
        const j = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(j.error || "Campaign Studio couldn't find that search.");
        return j;
      }
      case "download": await csvDownload(msg.filename, msg.csv); return { ok: true };
      case "open": await chrome.tabs.create({ url: msg.url }); return { ok: true };
      case "openApp": { const a = await findApp(); await chrome.tabs.create({ url: `http://127.0.0.1:${a.port}/#/find${msg.job ? "/" + msg.job : ""}` }); return { ok: true }; }
      case "startQueue": {
        const tab = await chrome.tabs.create({ url: msg.url, active: true });
        const { queue } = await chrome.storage.local.get("queue");
        await chrome.storage.local.set({ queue: { ...queue, tabId: tab.id } });
        return { ok: true };
      }
      default: throw new Error("Unknown request");
    }
  })().then((r) => reply(r), (e) => reply({ error: e.message || String(e) }));
  return true; // reply asynchronously
});
