// MapLibre map = base map + OpenRailwayMap railway layers in one WebGL renderer.
// Base maps: "osm" = the normal OpenStreetMap map, greyed out and darkened (default of new projects, Emil's choice),
// "dark" = dark vector map of OpenFreeMap (default of createMap, older projects).
//
// OpenRailwayMap: openrailwaymap.app allows public apps to use its vector tiles and style without registration,
// with clear attribution (usage policy: github.com/hiddewie/OpenRailwayMap-vector/blob/master/USAGE.md).
// Its style.json has no CORS header, so the app server proxies it as ./ormstyle.json (server/railkit/ormstyle.py).
import * as maplibregl from "maplibre-gl";
import { onEsc, isPhone } from "./util.js";
import "maplibre-gl/dist/maplibre-gl.css";
// MapLibre 6 runs its tile parsing in a module worker that Vite does not pick up on its own:
// bundle it as a worker (with its shared chunk) and tell MapLibre where it is.
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
maplibregl.setWorkerUrl(workerUrl);

const ORM = "https://openrailwaymap.app";
const BASE_STYLE = "https://tiles.openfreemap.org/styles/dark";
/**
 * Looks of the "osm" base map: page colour behind the half transparent OSM tiles, and the colour that muted railway lines
 * go towards (grey: average colour of the map; on black a grey part would look like a milky veil over the tracks).
 * "black" = like the dark theme of OpenRailwayMap (35 % map over black).
 */
const OSM_LOOKS = {
  grey: { background: "#1b262b", saturation: -0.5, opacity: 0.5, mute: "#7c8280" },
  black: { background: "#000000", saturation: -0.6, opacity: 0.35, mute: "#000000" },
};
/** OSM raster tiles over the page colour. Glyphs: the fonts swapFonts() uses. @param {{background: string, saturation: number, opacity: number}} look */
const osmStyle = look => ({
  version: 8, name: "osm", glyphs: "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf",
  sources: { osm: { type: "raster", tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"], tileSize: 256, maxzoom: 19 } },
  layers: [
    { id: "base-bg", type: "background", paint: { "background-color": look.background } },
    { id: "osm", type: "raster", source: "osm", paint: { "raster-saturation": look.saturation, "raster-opacity": look.opacity } },
  ],
});
// ORM parts we never want on top of another base map
const DROP_SOURCES = new Set(["dem", "openhistoricalmap", "route", "route_stops", "search"]);
export const ORM_PREFIX = "orm-";
export const ATTRIBUTION = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · ' +
  '<a href="https://openfreemap.org">OpenFreeMap</a> · Tracks: <a href="https://openrailwaymap.app">OpenRailwayMap</a>';
const ATTRIBUTION_OSM = '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · ' +
  'Tracks: <a href="https://openrailwaymap.app">OpenRailwayMap</a>';

/** ORM font stacks ("Noto-Sans-Bold" via MapLibre font-faces) -> glyph fonts that OpenFreeMap serves. */
function swapFonts(v) {
  if (Array.isArray(v)) {
    if (v.length && typeof v[0] === "string" && /^(Noto-Sans|Fira-Code)/.test(v[0]))
      return [/Italic/.test(v[0]) ? "Noto Sans Italic" : /Bold|Medium/.test(v[0]) ? "Noto Sans Bold" : "Noto Sans Regular"];
    return v.map(swapFonts);
  }
  return v;
}

/**
 * Mix a line colour with another one (0 = as it is, 1 = the other one). Paler lines without transparency: translucent ones look
 * grainy, because the many short pieces of a railway line overlap at every joint.
 * @param {any} color @param {number} k @param {string} to @returns {any}
 */
function muted(color, k, to) {
  // a zoom expression has to stay the outermost one: mix its output colours
  if (Array.isArray(color) && JSON.stringify(color).includes('["zoom"]')) {
    if (color[0] === "step") return color.map((v, i) => i >= 2 && i % 2 === 0 ? muted(v, k, to) : v);
    if (color[0] === "interpolate") return color.map((v, i) => i >= 4 && i % 2 === 0 ? muted(v, k, to) : v);
    if (color[0] === "let") return color.map((v, i) => i === color.length - 1 ? muted(v, k, to) : v);
  }
  return ["interpolate", ["linear"], k, 0, color, 1, to];
}

/**
 * Merge the base style and the ORM style into one style.
 * @param {any} base   OpenFreeMap style JSON
 * @param {any} orm    openrailwaymap.app/style.json
 * @param {{railOpacity?: number, railMute?: number, railDetailZoom?: number, muteTo?: string}} opts  railMute: see muted(), used instead of
 *   railOpacity; railOpacity < 1 dims the ORM lines so the app's own layers
 *   stand out; ORM station dots and labels only from railDetailZoom on (they clutter the overview)
 */
export function mergeStyles(base, orm, { railOpacity = 0.9, railMute = 0, railDetailZoom = 9, muteTo = OSM_LOOKS.grey.mute } = {}) {
  const abs = u => typeof u === "string" && u.startsWith("/") ? ORM + u : u;
  const sources = { ...base.sources };
  for (const [k, src] of Object.entries(orm.sources)) {
    if (DROP_SOURCES.has(k)) continue;
    const { encoding, ...rest } = /** @type {any} */ (src);  // without "mlt" the server answers with MVT, works in every MapLibre
    const s = { ...rest };
    if (s.url) s.url = abs(s.url);
    if (s.tiles) s.tiles = s.tiles.map(abs);
    sources[ORM_PREFIX + k] = s;
  }
  // base layers: no icons (the base sprite would clash with the ORM sprite ids), labels stay
  const baseLayers = base.layers.map(l => {
    if (l.layout && "icon-image" in l.layout) {
      const { "icon-image": _, ...layout } = l.layout;
      return { ...l, layout };
    }
    return l;
  });
  const ormLayers = orm.layers.filter(l => l.source && !DROP_SOURCES.has(l.source) && orm.sources[l.source]).map(l => {
    const out = { ...l, id: ORM_PREFIX + l.id, source: ORM_PREFIX + l.source };
    if (out.layout?.["text-font"]) out.layout = { ...out.layout, "text-font": swapFonts(out.layout["text-font"]) };
    if ((out.type === "symbol" || out.type === "circle") && railDetailZoom) out.minzoom = Math.max(out.minzoom || 0, railDetailZoom);
    // ORM's translucent shade over tunnels stays as it is: mixed with an opaque colour it would hide the tracks
    if (l.id.endsWith("_tunnel_cover")) return out;
    if (out.type === "line" && railMute > 0) {
      out.paint = { ...(out.paint || {}), "line-color": muted(out.paint?.["line-color"] ?? "#000", railMute, muteTo) };
    } else if (out.type === "line" && railOpacity < 1) {
      const p = { ...(out.paint || {}) };
      const o = p["line-opacity"];
      if (o === undefined) p["line-opacity"] = railOpacity;
      else if (typeof o === "number") p["line-opacity"] = o * railOpacity;
      out.paint = p;
    }
    return out;
  });
  const sprite = Array.isArray(orm.sprite) ? orm.sprite.map(x => ({ ...x, url: abs(x.url) })) : abs(orm.sprite);
  const state = { ...orm.state, theme: { default: "dark" }, openHistoricalMap: { default: false }, hillshade: { default: false } };
  return { version: 8, name: "railmap", glyphs: base.glyphs, sprite, state, sources, layers: [...baseLayers, ...ormLayers] };
}

/**
 * Create the map. Resolves once the style is parsed ("style.load", not "load": "load" waits until every visible
 * tile of the base map AND the railway layers has arrived, which delays the trains by seconds on a slow line).
 * App layers added afterwards sit on top of the railway lines.
 * Falls back to the base map alone if the ORM style is not available.
 * @param {{container: string|HTMLElement, center: [number, number], zoom: number, ormStyleUrl?: string, base?: "osm"|"dark", osmLook?: "grey"|"black",
 *          baseStyleUrl?: string, zoomButtons?: boolean, railOpacity?: number, railMute?: number, railDetailZoom?: number, attribution?: string,
 *          viewStore?: {get: Function, set: Function}}} o
 *   base: see the top of this file; osmLook: brightness of "osm", see OSM_LOOKS; railMute: 0.7 keeps trains and tracks readable on "osm", about 0.45 on its "black" look;
 *   viewStore: storage() of the app, the last map view is kept there and used instead of center / zoom
 * @returns {Promise<maplibregl.Map>}
 */
export async function createMap(o) {
  const look = OSM_LOOKS[o.osmLook || "grey"];
  const [base, orm] = await Promise.all([
    o.base === "osm" && !o.baseStyleUrl ? osmStyle(look) : fetch(o.baseStyleUrl || BASE_STYLE).then(r => r.json()),
    fetch(o.ormStyleUrl || "ormstyle.json").then(r => r.ok ? r.json() : null).catch(() => null),
  ]);
  if (!orm) console.warn("OpenRailwayMap style not available, base map only");
  const style = orm ? mergeStyles(base, orm, { railOpacity: o.railOpacity, railMute: o.railMute, railDetailZoom: o.railDetailZoom, muteTo: look.mute }) : base;
  const view = o.viewStore?.get("view", null);
  const map = new maplibregl.Map({
    container: o.container, style, center: view?.center || o.center, zoom: view?.zoom ?? o.zoom,
    attributionControl: false, dragRotate: false, pitchWithRotate: false, maxPitch: 0,
  });
  map.touchZoomRotate.disableRotation();
  map.keyboard.disable();  // arrow keys belong to the time bar
  map.addControl(new maplibregl.AttributionControl({ compact: true, customAttribution: [o.attribution, o.base === "osm" ? ATTRIBUTION_OSM : ATTRIBUTION].filter(Boolean).join(" · ") }));
  if (o.zoomButtons !== false) map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "bottom-right");
  // phones: the attribution starts as the (i) button, open it would cover a good part of the map
  if (isPhone()) map.once("load", () => map.getContainer().querySelector(".maplibregl-ctrl-attrib")?.classList.remove("maplibregl-compact-show"));
  if (o.viewStore) map.on("moveend", () => o.viewStore.set("view", { center: map.getCenter().toArray(), zoom: map.getZoom() }));
  await new Promise(res => map.once("style.load", res));
  return map;
}

/**
 * Zoom to coordinates so that they are not hidden under the header, side list, detail panel or time bar
 * (measures the real panel rectangles, works for desktop and phone layout).
 * @param {maplibregl.Map} map
 * @param {Array<[number, number]>} coords  [[lon, lat], ...]
 * @param {{maxZoom?: number, gap?: number, panels?: string[]}} [o]  panels: element ids that cover the map
 */
export function fitVisible(map, coords, o = {}) {
  if (!coords?.length) return;
  const maxZoom = o.maxZoom ?? 13;
  if (coords.length === 1) { map.easeTo({ center: coords[0], zoom: Math.max(map.getZoom(), Math.min(11, maxZoom)) }); return; }
  const W = innerWidth, H = innerHeight, gap = o.gap ?? 24;
  const pad = { top: gap, bottom: gap, left: gap, right: gap };
  for (const sel of o.panels || ["header", "side", "detail", "timebar", "trackbar", "railCtl"]) {
    const el = document.getElementById(sel) || document.querySelector(sel);
    if (!el || !el.offsetParent) continue;  // hidden
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    // a panel along a whole edge pushes that edge in; a box in a corner pushes the shorter way
    /** @type {Array<[keyof typeof pad, number, number]>} */
    const opts = [["top", r.bottom, H], ["bottom", H - r.top, H], ["left", r.right, W], ["right", W - r.left, W]];
    const best = opts.filter(([, v, full]) => v > 0 && v < full).sort((a, b) => a[1] - b[1])[0];
    if (best) pad[best[0]] = Math.max(pad[best[0]], best[1] + gap);
  }
  // never leave less than a third of the screen for the route
  if (pad.left + pad.right > W * 0.67) { const k = W * 0.67 / (pad.left + pad.right); pad.left *= k; pad.right *= k; }
  if (pad.top + pad.bottom > H * 0.67) { const k = H * 0.67 / (pad.top + pad.bottom); pad.top *= k; pad.bottom *= k; }
  const b = new maplibregl.LngLatBounds(coords[0], coords[0]);
  for (const c of coords) b.extend(c);
  map.fitBounds(b, { padding: pad, maxZoom, duration: 600 });
}

// [mode, label, description, pictogram (SVG content, stroke = currentColor), colour]
const svg = (body, color) => `<svg viewBox="0 0 24 24" aria-hidden="true" style="color:${color}"><g fill="none" ` +
  `stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</g></svg>`;
export const RAIL_MODES = [
  ["off", "Off", "No railway layer", svg('<circle cx="12" cy="12" r="8.5"/><path d="M6 6l12 12"/>', "#9fb2b8")],
  ["usage", "Tracks", "Main and branch lines (OpenRailwayMap standard)",
    svg('<path d="M8.5 2.5 6 21.5M15.5 2.5 18 21.5"/><path d="M6.4 7h11.2M5.8 12h12.4M5.2 17h13.6" stroke-width="1.7"/>', "#ff9a2e")],
  ["voltage_frequency", "Electrification", "Overhead line voltage, black = none",
    svg('<path d="M13.5 2.5 5.5 13.5h6l-1.5 8 8.5-11.5h-6z"/>', "#ffd23f")],
  ["train_protection", "Train protection", "Train protection systems (LZB, ETCS ...)",
    svg('<path d="M12 2.5 4.5 5.5v6c0 4.6 3.2 8.4 7.5 10 4.3-1.6 7.5-5.4 7.5-10v-6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>', "#5fd18b")],
];
const CHEVRON = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" ' +
  'stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

/**
 * Railway layer switcher (off / tracks / electrification / train protection): a button with the current mode's
 * pictogram that opens a list (click elsewhere / Esc closes it). Uses the ORM global state "tracks"; the choice is
 * kept in local storage.
 *
 * Off hides the ORM layers (hidden layers load no tiles). Switching back on restores each layer's OWN visibility:
 * in the ORM style it is an expression of the global state "tracks", so setting "visible" would show the layers
 * of all modes at once.
 * @param {maplibregl.Map} map
 * @param {HTMLElement} el
 * @param {{get: Function, set: Function}} st  storage() of the app
 * @param {{modes?: Record<string, string>, toggle?: boolean}} [o]  toggle: no list, a click goes to the next mode; modes: only these, key -> label, the first one is the default
 *   (keys: off, usage, voltage_frequency, train_protection)
 */
export function railSwitcher(map, el, st, o = {}) {
  const names = o.modes, modes = names ? Object.keys(names).flatMap(k => RAIL_MODES.filter(m => m[0] === k).map(m => [k, names[k], m[2], m[3]])) : RAIL_MODES;
  const first = names ? modes[0][0] : "usage";
  const orig = new Map(map.getStyle().layers.filter(l => l.id.startsWith(ORM_PREFIX))
    .map(l => [l.id, /** @type {any} */ (l).layout?.visibility ?? "visible"]));
  if (!orig.size) { el.style.display = "none"; return; }
  let mode = st.get("railMode", first);
  if (!modes.some(m => m[0] === mode)) mode = first;
  let shownOff = false;
  el.classList.add("railsel");
  el.innerHTML = `<button class="railbtn" type="button" aria-haspopup="listbox" aria-expanded="false"
    title="Railway lines from OpenRailwayMap"></button><div class="railmenu" role="listbox" aria-label="Railway layer" hidden></div>`;
  const btn = /** @type {HTMLElement} */ (el.querySelector(".railbtn")), menu = /** @type {HTMLElement} */ (el.querySelector(".railmenu"));
  const open = on => { menu.hidden = !on; btn.setAttribute("aria-expanded", String(on)); el.classList.toggle("open", on); };
  const apply = () => {
    const [, label, , icon] = modes.find(m => m[0] === mode);
    btn.innerHTML = `${icon}<span class="rl">Rails</span><b>${label}</b>${CHEVRON}`;
    menu.innerHTML = modes.map(([k, l, desc, ic]) => `<button type="button" role="option" data-mode="${k}"
      aria-selected="${k === mode}">${ic}<span><b>${l}</b><small>${desc}</small></span></button>`).join("");
    if (o.toggle) {
      btn.title = `Railway lines: ${label} (click to change)`;
      btn.setAttribute("aria-label", btn.title);
    }
    if (mode === "off") {
      for (const id of orig.keys()) map.setLayoutProperty(id, "visibility", "none");
      shownOff = true;
      return;
    }
    /** @type {any} */ (map).setGlobalStateProperty("tracks", mode);
    if (shownOff) { for (const [id, v] of orig) map.setLayoutProperty(id, "visibility", v); shownOff = false; }
  };
  const choose = (/** @type {string} */ m) => { if (m !== mode) { mode = m; st.set("railMode", m); apply(); } };
  if (o.toggle) {
    btn.removeAttribute("aria-haspopup"); btn.removeAttribute("aria-expanded");
    btn.addEventListener("click", e => { e.stopPropagation(); choose(modes[(modes.findIndex(m => m[0] === mode) + 1) % modes.length][0]); });
    apply();
    return;
  }
  btn.addEventListener("click", e => { e.stopPropagation(); open(menu.hidden); });
  menu.addEventListener("click", e => {
    e.stopPropagation();
    const m = /** @type {HTMLElement} */ (e.target).closest("button")?.dataset.mode;
    if (!m) return;
    open(false);
    choose(m);
  });
  document.addEventListener("pointerdown", e => { if (!menu.hidden && !el.contains(/** @type {Node} */ (e.target))) open(false); }, true);
  onEsc(() => { if (menu.hidden) return false; open(false); btn.focus(); return true; }, 30);
  apply();
}

export { maplibregl };
