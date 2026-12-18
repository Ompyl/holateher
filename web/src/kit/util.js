// Small helpers shared by all kit modules: DOM, escaping, local storage, JSON fetch, time in a fixed time zone.

/** @param {string} id */
export const $ = id => /** @type {HTMLElement} */ (document.getElementById(id));

/** HTML-escape any value. */
export const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/** Per-app local storage: const st = storage("holavlak"); st.set("k", v); st.get("k", def). */
export function storage(prefix) {
  return {
    get(key, def) { try { const v = JSON.parse(localStorage.getItem(`${prefix}.${key}`)); return v ?? def; } catch { return def; } },
    set(key, val) { try { localStorage.setItem(`${prefix}.${key}`, JSON.stringify(val)); } catch { /* private mode */ } },
  };
}

/** Requests made through getJSON (shown by the debug view, handy to spot polling mistakes). */
export const netStats = { requests: 0, bytes: 0, errors: 0, since: Date.now() };

/**
 * fetch JSON relative to the page (works under a sub-path); throws on HTTP errors, {error} bodies and
 * network failures (the message says which). Server down or offline -> "network error", never an unhandled TypeError.
 */
export async function getJSON(url) {
  let r, text;
  try {
    r = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(30000) });
    text = await r.text();
  } catch (e) {
    netStats.errors++;
    throw new Error(`network error (${e.message})`);
  }
  netStats.requests++; netStats.bytes += text.length;
  let j;
  try { j = JSON.parse(text); } catch { j = { error: `HTTP ${r.status}` }; }
  if (!r.ok || j?.error) { netStats.errors++; throw new Error(j?.error || `HTTP ${r.status}`); }
  return j;
}

/** True when typing in a field (keyboard shortcuts must not fire then). Range sliders do not count. */
export const isTyping = e => {
  const t = /** @type {HTMLElement} */ (e.target);
  return (t.tagName === "INPUT" && /** @type {HTMLInputElement} */ (t).type !== "range") || t.tagName === "TEXTAREA" ||
    t.tagName === "SELECT" || t.isContentEditable;
};

/**
 * Esc closes one thing at a time, the topmost first. Register a closer with a priority (higher = first);
 * it returns true when it closed something. Defaults used by the kit: menus / popups 30, side list 20, detail 10.
 * @param {() => boolean|void} fn
 * @param {number} [prio]
 */
export function onEsc(fn, prio = 10) {
  escHandlers.push({ fn, prio });
  escHandlers.sort((a, b) => b.prio - a.prio);
  if (!escBound) {
    escBound = true;
    addEventListener("keydown", e => {
      if (e.key !== "Escape" || isTyping(e)) return;
      for (const h of escHandlers) if (h.fn() === true) { e.preventDefault(); return; }
    });
  }
}
/** @type {Array<{fn: () => boolean|void, prio: number}>} */
const escHandlers = [];
let escBound = false;

/** Mouse-like pointer (tooltips only there: on touch they would cover the map after every tap). */
export const canHover = () => matchMedia("(hover: hover) and (pointer: fine)").matches;

/** Phone layout (same breakpoint as kit.css). */
export const isPhone = () => matchMedia("(max-width: 760px)").matches;

/**
 * Time helpers for one time zone (all timestamps are unix seconds).
 * @param {string} tz e.g. "Europe/Vienna"
 */
export function timeIn(tz) {
  const fmtTime = new Intl.DateTimeFormat("de-AT", { timeZone: tz, hour: "2-digit", minute: "2-digit" });
  const fmtDay = new Intl.DateTimeFormat("de-AT", { timeZone: tz, weekday: "short", day: "2-digit", month: "2-digit" });
  const fmtIso = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "numeric",
    day: "numeric", hour: "numeric", minute: "numeric" });
  const T = {
    /** "14:05" */
    hm: ts => ts ? fmtTime.format(ts * 1000) : "–",
    /** "Mo., 23.11. 14:05" */
    dayHm: ts => ts ? `${fmtDay.format(ts * 1000)} ${T.hm(ts)}` : "–",
    /** "2026-11-23" (local day of ts) */
    isoDay: ts => fmtIso.format(ts * 1000),
    today: () => T.isoDay(Date.now() / 1000),
    /** unix time of local midnight of an ISO day (DST-safe) */
    midnight(iso) {
      const [y, m, d] = iso.split("-").map(Number);
      const target = Date.UTC(y, m - 1, d) / 1000;
      let guess = target;
      for (let i = 0; i < 2; i++) {
        const p = Object.fromEntries(parts.formatToParts(guess * 1000).map(x => [x.type, x.value]));
        guess -= Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute) / 1000 - target;
      }
      return guess;
    },
    /** ISO day plus n days */
    shiftDay(iso, n) { const d = new Date(iso + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); },
    /** "Mo., 23.11." for an ISO day */
    dayLabel: iso => fmtDay.format((T.midnight(iso) + 43200) * 1000),
    /** time shown with the date only if it is not on the given reference day */
    smartHm: (ts, refTs) => ts && refTs && T.isoDay(ts) === T.isoDay(refTs) ? T.hm(ts) : T.dayHm(ts),
  };
  return T;
}

/** Delay helpers (minutes). */
export const delayCls = m => m >= 60 ? "vlate" : m >= 10 ? "late" : "ok";
export function fmtDelay(m) {
  if (m == null) return "";
  if (m <= 0) return m < 0 ? `${m} min` : "on time";
  return m >= 60 ? `+${Math.floor(m / 60)} h ${m % 60} min` : `+${m} min`;
}

/** Stable colour for any string, from a palette that reads well on the dark map. */
export const PALETTE = ["#ff8c1a", "#4fc3f7", "#7cff4f", "#ff4d9d", "#ffd23f", "#b388ff", "#00e5c0", "#ff6b4a", "#9ccc65",
  "#40a9ff", "#f06292", "#ffab40", "#80deea", "#e040fb", "#c6ff00", "#ff8a80"];
export function colorFor(key) {
  let h = 2166136261;
  for (const c of String(key)) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
  return PALETTE[h % PALETTE.length];
}
