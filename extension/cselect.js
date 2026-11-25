/* Campaign Studio dropdowns.
   Windows draws <select> menus in its own grey-and-blue style, which looks out of place in the app.
   This swaps every <select> for a button and menu in the app's own style. The real <select> stays in
   the page (hidden), so code keeps reading and setting .value and listening for "change" as before.
   The same file is used by the browser extension. Add data-native to a <select> to keep the system one. */
(function () {
  "use strict";
  const CHEV = '<svg class="cs-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>';
  const TICK = '<svg class="cs-tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>';
  const proto = HTMLSelectElement.prototype;
  const VALUE = Object.getOwnPropertyDescriptor(proto, "value");
  const INDEX = Object.getOwnPropertyDescriptor(proto, "selectedIndex");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  let open = null; // { sel, btn, menu, items, active }

  function close(refocus) {
    if (!open) return;
    const o = open;
    open = null;
    o.sel._csOpen = false;
    o.btn.setAttribute("aria-expanded", "false");
    o.btn.classList.remove("open");
    o.menu.classList.add("leaving");
    setTimeout(() => o.menu.remove(), 120);
    if (refocus) o.btn.focus({ preventScroll: true });
  }

  function choose(o, opt) {
    if (!opt || opt.disabled) return;
    const changed = VALUE.get.call(o.sel) !== opt.value || o.sel.selectedOptions[0] !== opt;
    opt.selected = true;
    refresh(o.sel);
    close(true);
    if (changed) {
      o.sel.dispatchEvent(new Event("input", { bubbles: true }));
      o.sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
  }

  function setActive(o, i) {
    if (!o.items.length) return;
    i = Math.max(0, Math.min(o.items.length - 1, i));
    o.items.forEach((el) => el.classList.remove("active"));
    o.active = i;
    const el = o.items[i];
    el.classList.add("active");
    el.scrollIntoView({ block: "nearest" });
  }

  function place(o) {
    const r = o.btn.getBoundingClientRect();
    const m = o.menu;
    m.style.minWidth = `${Math.round(r.width)}px`;
    m.style.maxWidth = `${Math.max(r.width, Math.min(420, innerWidth - 16))}px`;
    const below = innerHeight - r.bottom - 8, above = r.top - 8;
    const want = Math.min(m.scrollHeight, 320);
    const up = below < Math.min(want, 200) && above > below;
    m.style.maxHeight = `${Math.max(120, Math.min(320, up ? above - 6 : below - 6))}px`;
    const w = m.offsetWidth;
    m.style.left = `${Math.round(Math.max(8, Math.min(r.left, innerWidth - w - 8)))}px`;
    m.style.top = up ? "" : `${Math.round(r.bottom + 6)}px`;
    m.style.bottom = up ? `${Math.round(innerHeight - r.top + 6)}px` : "";
    m.classList.toggle("up", up);
  }

  function openMenu(sel, btn) {
    if (open && open.sel === sel) { close(true); return; }
    close();
    const menu = document.createElement("div");
    menu.className = "cs-menu";
    menu.setAttribute("role", "listbox");
    const items = [];
    let html = "";
    const add = (opt) => {
      if (opt.hidden || (opt.disabled && opt.value === "")) return; // a "Pick one…" prompt isn't a choice
      const cur = opt.selected && !(opt.disabled && opt.value === "");
      html += `<div class="cs-opt${cur ? " cur" : ""}${opt.disabled ? " dis" : ""}" role="option" aria-selected="${cur}" data-i="${opt.index}">${TICK}<span>${esc(opt.text)}</span></div>`;
    };
    for (const child of sel.children) {
      if (child.tagName === "OPTGROUP") {
        html += `<div class="cs-group">${esc(child.label)}</div>`;
        Array.from(child.children).forEach(add);
      } else add(child);
    }
    menu.innerHTML = html;
    menu.querySelectorAll(".cs-opt").forEach((el) => { if (!el.classList.contains("dis")) items.push(el); });
    document.body.appendChild(menu);
    open = { sel, btn, menu, items, active: -1 };
    sel._csOpen = true;
    btn.setAttribute("aria-expanded", "true");
    btn.classList.add("open");
    place(open);
    const cur = items.findIndex((el) => el.classList.contains("cur"));
    setActive(open, cur < 0 ? 0 : cur);
    const o = open;
    menu.addEventListener("mousedown", (e) => e.preventDefault()); // keep focus on the button
    menu.addEventListener("click", (e) => {
      const el = e.target.closest(".cs-opt");
      if (el && !el.classList.contains("dis")) choose(o, sel.options[+el.dataset.i]);
    });
    menu.addEventListener("mousemove", (e) => {
      const el = e.target.closest(".cs-opt");
      const i = items.indexOf(el);
      if (i >= 0 && i !== o.active) { items.forEach((x) => x.classList.remove("active")); el.classList.add("active"); o.active = i; }
    });
  }

  let typed = "", typedAt = 0;
  function onKey(e, sel, btn) {
    const k = e.key;
    if (!open || open.sel !== sel) {
      if (["ArrowDown", "ArrowUp", "Enter", " ", "F4"].includes(k) || (k === "ArrowDown" && e.altKey)) { e.preventDefault(); openMenu(sel, btn); }
      return;
    }
    const o = open;
    if (k === "Escape") { e.preventDefault(); close(true); }
    else if (k === "Tab") close();
    else if (k === "ArrowDown") { e.preventDefault(); setActive(o, o.active + 1); }
    else if (k === "ArrowUp") { e.preventDefault(); setActive(o, o.active - 1); }
    else if (k === "Home" || k === "PageUp") { e.preventDefault(); setActive(o, 0); }
    else if (k === "End" || k === "PageDown") { e.preventDefault(); setActive(o, o.items.length - 1); }
    else if (k === "Enter" || k === " ") { e.preventDefault(); const el = o.items[o.active]; if (el) choose(o, sel.options[+el.dataset.i]); }
    else if (k.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // type the first letters to jump to an option
      typed = Date.now() - typedAt > 700 ? k.toLowerCase() : typed + k.toLowerCase();
      typedAt = Date.now();
      const i = o.items.findIndex((el) => el.textContent.trim().toLowerCase().startsWith(typed));
      if (i >= 0) setActive(o, i);
    }
  }

  function refresh(sel) {
    const btn = sel._csBtn;
    if (!btn) return;
    const opt = sel.options[INDEX.get.call(sel)];
    const ph = !opt || (opt.disabled && opt.value === "");
    btn.querySelector(".cs-val").textContent = opt ? opt.text : "";
    btn.classList.toggle("placeholder", ph);
    btn.disabled = sel.disabled;
    btn.title = sel.title || "";
  }

  function enhance(sel) {
    if (sel._csBtn || sel.multiple || sel.size > 1 || sel.hasAttribute("data-native")) return;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = ("cs-btn " + sel.className).trim();
    if (sel.getAttribute("style")) btn.setAttribute("style", sel.getAttribute("style"));
    btn.setAttribute("aria-haspopup", "listbox");
    btn.setAttribute("aria-expanded", "false");
    if (sel.id) btn.dataset.for = sel.id;
    btn.innerHTML = `<span class="cs-val"></span>${CHEV}`;
    sel.classList.add("cs-native");
    sel.tabIndex = -1;
    sel.setAttribute("aria-hidden", "true");
    sel.after(btn);
    sel._csBtn = btn;
    // code that sets .value or .selectedIndex updates the button too
    Object.defineProperty(sel, "value", { configurable: true, get() { return VALUE.get.call(this); }, set(v) { VALUE.set.call(this, v); refresh(this); } });
    Object.defineProperty(sel, "selectedIndex", { configurable: true, get() { return INDEX.get.call(this); }, set(v) { INDEX.set.call(this, v); refresh(this); } });
    new MutationObserver(() => refresh(sel)).observe(sel, { childList: true, subtree: true, attributes: true, characterData: true });
    sel.addEventListener("focus", () => btn.focus());
    sel.addEventListener("change", () => refresh(sel));
    btn.addEventListener("click", () => openMenu(sel, btn));
    btn.addEventListener("keydown", (e) => onKey(e, sel, btn));
    btn.addEventListener("blur", () => { if (open && open.sel === sel) setTimeout(() => { if (open && open.sel === sel && document.activeElement !== btn) close(); }, 0); });
    refresh(sel);
  }

  function scan(root) {
    if (root.tagName === "SELECT") enhance(root);
    else if (root.querySelectorAll) root.querySelectorAll("select").forEach(enhance);
  }

  document.addEventListener("mousedown", (e) => { if (open && !open.menu.contains(e.target) && !open.btn.contains(e.target)) close(); }, true);
  addEventListener("resize", () => close());
  document.addEventListener("scroll", (e) => { if (open && !open.menu.contains(e.target)) close(); }, true);
  addEventListener("hashchange", () => close());

  const start = () => {
    scan(document.body);
    new MutationObserver((muts) => {
      for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1) scan(n);
      if (open && !open.btn.isConnected) close();
    }).observe(document.body, { childList: true, subtree: true });
  };
  if (document.body) start(); else document.addEventListener("DOMContentLoaded", start);
})();
