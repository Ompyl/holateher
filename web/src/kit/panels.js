// Side list, detail panel, status line and mobile menu – the same layout in every train map.
import { $, esc, onEsc, isPhone } from "./util.js";

/**
 * Detail panel (bottom left; bottom sheet on phones).
 * backCloses (default true): opening adds one history entry, so the browser / Android back button closes the
 * panel instead of leaving the page. Picking several trains in a row reuses that entry.
 */
export class Detail {
  /** @param {{el?: HTMLElement, onClose?: () => void, onClick?: (e: MouseEvent) => void, backCloses?: boolean}} o */
  constructor(o = {}) {
    this.el = o.el || $("detail");
    this.onClose = o.onClose;
    this.backCloses = o.backCloses ?? true;
    this.el.addEventListener("click", e => {
      if (/** @type {HTMLElement} */ (e.target).classList.contains("close")) return this.close();
      o.onClick?.(e);
    });
    if (this.backCloses) addEventListener("popstate", () => { if (this.isOpen && !history.state?.rmDetail) this.close(true); });
  }
  open(html) {
    if (this.backCloses && !history.state?.rmDetail) history.pushState({ rmDetail: true }, "", location.href);
    this.el.innerHTML = `<span class="close" title="Close (Esc)">×</span>` + html;
    this.el.style.display = "block";
  }
  /** Update the content without touching the history (e.g. a refresh while open). */
  update(html) { if (this.isOpen) this.el.innerHTML = `<span class="close" title="Close (Esc)">×</span>` + html; }
  /**
   * @param {boolean} [fromPopstate] the browser already went back
   * @returns {boolean} true if it was open
   */
  close(fromPopstate = false) {
    if (!this.isOpen) return false;
    if (this.backCloses && !fromPopstate && history.state?.rmDetail) { history.back(); return true; }  // popstate closes it
    this.el.style.display = "none";
    this.onClose?.();
    return true;
  }
  get isOpen() { return this.el.style.display === "block"; }
}

/**
 * Searchable side list. render(items) draws rows via rowHtml; a click calls onPick(key).
 * @param {{el?: HTMLElement, search?: HTMLInputElement, rowHtml: (item: any) => string, keyOf: (item: any) => string,
 *          onPick: (key: string) => void, onSearch?: (q: string) => void, empty?: string, max?: number}} o
 */
export function sideList(o) {
  const el = o.el || $("list");
  const search = o.search || /** @type {HTMLInputElement} */ ($("search"));
  let sel = null;
  el.addEventListener("click", e => {
    const k = /** @type {HTMLElement} */ (e.target).closest(".row")?.getAttribute("data-k");
    if (k == null) return;
    o.onPick(k);
    if (isPhone()) { $("side").classList.remove("open"); document.body.classList.remove("side-open"); }
  });
  let t;
  search?.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => o.onSearch?.(search.value), 120); });
  return {
    render(items) {
      el.innerHTML = items.slice(0, o.max || 1000).map(it => {
        const k = o.keyOf(it);
        return `<div class="row ${k === sel ? "sel" : ""}" data-k="${esc(k)}">${o.rowHtml(it)}</div>`;
      }).join("") || `<div class="row muted">${esc(o.empty || "Nothing matches the filters")}</div>`;
    },
    select(k) { sel = k; for (const r of el.querySelectorAll(".row")) r.classList.toggle("sel", r.getAttribute("data-k") === k); },
  };
}

/** Status line in the header: live dot + text, or history (amber dot). */
export function setStatus(html, live = true) {
  const s = $("status");
  s.classList.toggle("hist", !live);
  s.innerHTML = `<span class="dot"></span>${html}`;
}

/** Logo: "kombi|map" -> kombi + coloured "map" (like holavlak / kombimap). */
export function setBrand(text, title) {
  const [a, b = ""] = text.split("|");
  $("brand").innerHTML = `${esc(a)}<span>${esc(b)}</span>`;
  document.title = title || a + b;
}

/**
 * Mobile: the List button toggles the side panel; a tap on the map or Esc closes it.
 * @param {import("maplibre-gl").Map} [map]
 * @param {{collapsed?: boolean}} [o]  collapsed: the side list is closed on the desktop too until the button is pressed
 *   (less on screen; default of new projects)
 */
export function bindMenu(map, o = {}) {
  const side = $("side"), btn = $("menuBtn");
  document.body.classList.toggle("side-collapsed", !!o.collapsed);
  const set = on => {
    side.classList.toggle("open", on); btn.setAttribute("aria-expanded", String(on));
    document.body.classList.toggle("side-open", on);
  };
  btn.setAttribute("aria-controls", "side");
  btn.addEventListener("click", () => set(!side.classList.contains("open")));
  map?.on("click", () => { if (isPhone()) set(false); });
  const esc = (/** @type {boolean} */ ok) => { if (!ok || !side.classList.contains("open")) return false; set(false); return true; };
  onEsc(() => esc(isPhone()), 20);
  onEsc(() => esc(!!o.collapsed), 5);   // desktop: an opened train closes before the list
}

/** Toggle chips: chips(el, [{key, label, on, color?, title?}], onToggle(key)). */
export function renderChips(el, items, onToggle) {
  el.innerHTML = items.map(c => `<span class="chip ${c.on ? "" : "off"}" data-key="${esc(c.key)}" title="${esc(c.title || "")}">` +
    `${c.color ? `<i style="background:${c.color}"></i>` : ""}${esc(c.label)}</span>`).join("");
  el.onclick = e => { const k = /** @type {HTMLElement} */ (e.target).closest(".chip")?.getAttribute("data-key"); if (k != null) onToggle(k); };
}

/**
 * Focus chips: at most one item is focused (e.g. an operator whose trains are highlighted). A click on a chip focuses
 * it (the focused one again: clears), a click on an empty spot of the area (default: el) clears the focus.
 * @param {HTMLElement} el
 * @param {Array<{key: string, label: string, color?: string, title?: string}>} items
 * @param {{focused: string|null, onFocus: (key: string|null) => void, area?: HTMLElement}} o
 */
export function focusChips(el, items, o) {
  el.innerHTML = items.map(c => `<span class="chip ${c.key === o.focused ? "focus" : ""}" data-key="${esc(c.key)}" ` +
    `title="${esc(c.title || "")}"${c.color ? ` style="--c:${esc(c.color)}"` : ""}>` +
    `${c.color ? `<i style="background:${esc(c.color)}"></i>` : ""}${esc(c.label)}</span>`).join("");
  (o.area || el).onclick = e => {
    const k = /** @type {HTMLElement} */ (e.target).closest(".chip")?.getAttribute("data-key");
    if (k != null) o.onFocus(k === o.focused ? null : k);
    else if (o.focused != null) o.onFocus(null);
  };
}
