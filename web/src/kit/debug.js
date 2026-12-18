// Debug view (Minecraft F3 style): F3 toggles it, `?debug` / `#debug` in the address opens it (phones have no F3).
// Shows map state (zoom, centre, mouse position, fps, tiles), time bar state, poller status and the requests made
// through getJSON. F3 + C copies all of it as text (also while closed), with the address, the browser and the last errors.
//  Costs nothing while closed; while open it only reads state (no extra requests).
import { esc, netStats } from "./util.js";
import { maplibregl } from "./basemap.js";

/**
 * @param {{map: import("maplibre-gl").Map, timebar?: import("./timebar.js").Timebar, time?: ReturnType<typeof import("./util.js").timeIn>,
 *          version?: string, extra?: () => string[]}} o  extra: project lines (selected train, counts ...)
 */
export function initDebug(o) {
  let box = null, timer = 0, frames = 0, fps = 0, fpsT = 0, mouse = null;
  const T = o.time, map = o.map;
  const ago = s => s == null ? "–" : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`;
  const deg = (v, p, n) => `${Math.abs(v).toFixed(5)}° ${v >= 0 ? p : n}`;
  map.on("mousemove", e => { mouse = e.lngLat; });
  /** @type {string[]} */
  const errors = [];
  const note = (/** @type {any} */ x) => { errors.push(`${new Date().toISOString().slice(11, 19)} ${x?.stack || x?.message || x}`.slice(0, 400)); if (errors.length > 5) errors.shift(); };
  addEventListener("error", e => note(e.error || e.message));
  addEventListener("unhandledrejection", e => note(e.reason));
  map.on("error", e => note(e.error));

  function frame() {
    if (!box) return;
    frames++;
    const now = performance.now();
    if (now - fpsT >= 1000) { fps = Math.round(frames * 1000 / (now - fpsT)); frames = 0; fpsT = now; }
    requestAnimationFrame(frame);
  }

  function lines() {
    const c = map.getCenter(), z = map.getZoom(), now = Date.now() / 1000, tb = o.timebar;
    const out = [
      `${o.version || "railmap"} · MapLibre ${maplibregl.getVersion?.() || "?"}`,
      `${box ? `${fps} fps · ` : ""}${innerWidth}×${innerHeight} @${+devicePixelRatio.toFixed(2)}x · ${matchMedia("(max-width: 760px)").matches ? "phone" : "desktop"} layout`,
      "",
      `Zoom ${z.toFixed(2)} (tiles z${Math.floor(z)}) · bearing ${map.getBearing().toFixed(0)}°`,
      `Centre ${deg(c.lat, "N", "S")}, ${deg(c.lng, "E", "W")}`,
      `Mouse ${mouse ? `${deg(mouse.lat, "N", "S")}, ${deg(mouse.lng, "E", "W")}` : "–"}`,
      `Tiles loaded: ${map.areTilesLoaded() ? "yes" : "no"}`,
    ];
    if (tb) {
      out.push("", `Mode ${tb.mode}${tb.paused ? " (paused, idle)" : ""}${tb.playTimer ? ` · playing ${tb.playSpeed}x` : ""}`,
        `Shown ${tb.ts && T ? T.dayHm(tb.ts) : "–"} (${tb.ts ? ago(now - tb.ts) + " ago" : "no data"})`,
        `Day ${tb.day || "–"} · ${tb.snaps.length} snapshots · first day ${tb.dayMin || "–"}`,
        `Idle for ${ago((Date.now() - tb.lastActivity) / 1000)} (pause after ${Math.round(tb.o.idleMs / 60000)} min)`);
    }
    const min = (Date.now() - netStats.since) / 60000;
    out.push("", `Requests ${netStats.requests} · ${(netStats.bytes / 1048576).toFixed(2)} MB · ${netStats.errors} errors` +
      ` · ${(netStats.requests / Math.max(min, 1)).toFixed(1)}/min`);
    for (const l of o.extra?.() || []) out.push(l);
    return out;
  }

  const render = () => { if (box) box.innerHTML = lines().map(t => t ? `<span>${esc(t)}</span>` : "<br>").join(""); };

  function toggle(on = !box) {
    if (on === !!box) return;
    if (on) {
      box = document.createElement("div");
      box.className = "rm-debug";
      document.body.append(box);
      fpsT = performance.now(); frames = 0;
      requestAnimationFrame(frame);
      timer = window.setInterval(render, 250);
      render();
    } else {
      clearInterval(timer);
      box.remove();
      box = null;
    }
  }

  /** everything as text */
  const text = () => [...lines(), "", `Address ${location.href}`, `Time ${new Date().toISOString()}`, `Browser ${navigator.userAgent}`,
    ...(errors.length ? ["", "Last errors:", ...errors] : [])].join("\n");

  async function copy() {
    const s = text();
    let ok = true;
    try { await navigator.clipboard.writeText(s); } catch {       // no permission or no https
      const a = document.createElement("textarea");
      a.value = s; a.style.cssText = "position:fixed;opacity:0";
      document.body.append(a); a.select();
      ok = document.execCommand("copy"); a.remove();
    }
    const t = document.createElement("div");
    t.className = "rm-copied"; t.setAttribute("role", "status");
    t.textContent = ok ? "Debug info copied" : "Debug info could not be copied";
    document.querySelector(".rm-copied")?.remove();
    document.body.append(t); setTimeout(() => t.remove(), 1800);
  }

  let held = false, combo = false;
  addEventListener("keydown", e => {
    if (e.key === "F3") {
      e.preventDefault();  // F3 = "find" in some browsers
      if (!e.repeat) { held = true; combo = false; }
    } else if (held && e.code === "KeyC") {
      e.preventDefault(); e.stopPropagation();
      if (!e.repeat) { combo = true; copy(); }
    }
  }, true);
  // open / close on letting go, so that F3 + C does neither
  addEventListener("keyup", e => { if (e.key === "F3" && held) { held = false; if (!combo) toggle(); } });
  addEventListener("blur", () => { held = false; });
  if (/(^|[?&#])debug(\b|=)/.test(location.search + location.hash)) toggle(true);
  return { toggle, text };
}
