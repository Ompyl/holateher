// Vehicles as pictures (e.g. the front of the loco) with the number below, in one GPU symbol layer.
// Alternative to the arrows of trains.js for feeds where the vehicle type is known.
//
// Items: key, lat, lon, img (picture URL, null = own loco symbol), label, scale (1 = full size), opacity, rank (higher =
// drawn on top and picked first), ring (colour of a disc behind the picture), beam (direction of travel in degrees: the ring becomes a cone of light to the front), labelMinZoom (label only from this zoom),
// smoke (exhaust cloud above the picture, for diesel locos), props.
import { locoSymbol } from "./symbols.js";
import { smokeImages, SMOKE_VARIANTS } from "./smoke.js";
import { pulseImage } from "./pulse.js";
import { canHover } from "./util.js";
import { maplibregl } from "./basemap.js";

const BASE_PX = 64;                // a picture is scaled to this width, icon-size then means "times 64 px"
const FALLBACK = "rm-loco";
const EMPTY = /** @type {any} */ ({ type: "FeatureCollection", features: [] });

const BEAM = 256, BEAM_HALF = 0.55;  // canvas px (= 128 px at pixel ratio 2), half the opening angle
/** Cone of light to the north. @param {string} color "#rrggbb" */
function beamImage(color) {
  const c = document.createElement("canvas");
  c.width = c.height = BEAM;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext("2d")), m = BEAM / 2, r = m - 2;
  const f = g.createRadialGradient(m, m, 15, m, m, r);
  f.addColorStop(0, `${color}f2`); f.addColorStop(0.5, `${color}a6`); f.addColorStop(1, `${color}00`);
  g.fillStyle = f;
  g.beginPath(); g.moveTo(m, m + 20); g.arc(m, m, r, -Math.PI / 2 - BEAM_HALF, -Math.PI / 2 + BEAM_HALF); g.closePath(); g.fill();
  return g.getImageData(0, 0, BEAM, BEAM);
}

/**
 * @param {import("maplibre-gl").Map} map
 * @param {{id?: string, onClick?: (key: string) => void, tooltip?: (props: any) => string, beforeId?: string,
 *          px?: [number, number], accent?: string, pulse?: boolean}} o  px: picture width in px at zoom 6 and 14 (default 41, 77);
 *   accent "#rrggbb": circle around the selected one; pulse: a pulsing glow instead of the circle
 */
export function iconLayer(map, o = {}) {
  const id = o.id || "vehicles", [p0, p1] = o.px || [41, 77], accent = o.accent || "#1f8a8a";
  let items = [], selected = null, seq = 0, shownAll = true;
  /** @type {Map<string, Promise<void>>} */
  const loading = new Map();
  if (!map.hasImage(FALLBACK)) map.addImage(FALLBACK, locoSymbol(), { pixelRatio: 2 });
  map.addSource(id, { type: "geojson", data: EMPTY });
  /** @type {any} */
  const scale = ["get", "scale"];
  /** value * scale, interpolated over the zoom @param {number} a @param {number} b @returns {any} */
  const zoomed = (a, b) => ["interpolate", ["linear"], ["zoom"], 6, ["*", a, scale], 14, ["*", b, scale]];
  map.addLayer({ id: `${id}-ring`, type: "circle", source: id, filter: ["all", ["!=", ["get", "ring"], null], ["==", ["get", "beam"], null]],
    layout: { "circle-sort-key": ["get", "rank"] },
    paint: { "circle-radius": zoomed(p0 * 0.56, p1 * 0.56), "circle-color": ["get", "ring"], "circle-opacity": 0.55, "circle-blur": 0.55 } }, o.beforeId);
  // 128 px image: at icon-size 1 it fits a picture of 46 px
  map.addLayer({ id: `${id}-beam`, type: "symbol", source: id, filter: ["!=", ["get", "beam"], null],
    layout: { "icon-image": ["concat", "rm-beam-", ["get", "beamColor"]], "icon-size": zoomed(p0 / 46, p1 / 46), "icon-rotate": ["get", "beam"],
      "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true, "symbol-sort-key": ["get", "rank"] } }, o.beforeId);
  const pulse = o.pulse ? pulseImage(map, accent, () => shownAll && items.some(t => t.key === selected)) : null;
  if (pulse) map.addLayer({ id: `${id}-sel`, type: "symbol", source: id, filter: ["get", "sel"],
    layout: { "icon-image": pulse.name, "icon-size": zoomed(p0 * 1.9 / 64, p1 * 1.9 / 64), "icon-allow-overlap": true, "icon-ignore-placement": true } }, o.beforeId);
  else map.addLayer({ id: `${id}-sel`, type: "circle", source: id, filter: ["get", "sel"],
    paint: { "circle-radius": zoomed(p0 * 0.6, p1 * 0.6), "circle-color": accent, "circle-opacity": 0.3,
             "circle-stroke-color": accent, "circle-stroke-width": 2.5 } }, o.beforeId);
  map.addLayer({ id, type: "symbol", source: id,
    layout: {
      "icon-image": ["get", "img"], "icon-size": zoomed(p0 / BASE_PX, p1 / BASE_PX), "icon-allow-overlap": true,
      "icon-ignore-placement": true,          // pictures must not push the numbers of their neighbours away
      "symbol-sort-key": ["get", "rank"],
      // a zoom step has to be the outermost expression: labels of items with labelMinZoom > 0 appear from zoom 9
      "text-field": ["step", ["zoom"], ["case", [">", ["get", "labelMinZoom"], 0], "", ["get", "label"]], 9, ["get", "label"]],
      "text-offset": ["interpolate", ["linear"], ["zoom"],
        6, ["case", [">=", scale, 0.9], ["literal", [0, p0 * 0.034]], ["literal", [0, p0 * 0.027]]],
        14, ["case", [">=", scale, 0.9], ["literal", [0, p1 * 0.035]], ["literal", [0, p1 * 0.028]]]],
      "text-font": ["Noto Sans Bold"], "text-size": 11.5, "text-anchor": "top", "text-optional": true,
    },
    paint: { "icon-opacity": ["get", "opacity"], "text-opacity": ["get", "opacity"],
             "text-color": "#1b262b", "text-halo-color": "#fff", "text-halo-width": 1.6 } }, o.beforeId);

  // the pictures end about 28 px (of 64) above their centre; the cloud starts there
  map.addLayer({ id: `${id}-smoke`, type: "symbol", source: id, filter: [">=", ["get", "smoke"], 0],
    layout: { "icon-image": ["concat", "rm-smoke-", ["to-string", ["get", "smoke"]]], "icon-size": zoomed(p0 / BASE_PX, p1 / BASE_PX),
      "icon-anchor": "bottom", "icon-offset": [2, -25], "icon-allow-overlap": true, "icon-ignore-placement": true,
      "symbol-sort-key": ["get", "rank"] },
    paint: { "icon-opacity": ["get", "opacity"] } }, o.beforeId);
  const smoke = smokeImages(map, () => shownAll && items.some(t => t.smoke));

  /** load a picture once; a broken one becomes the own symbol @param {string} url */
  function ensure(url) {
    if (!loading.has(url)) {
      loading.set(url, map.loadImage(url).then(r => r.data, e => { console.warn("picture not loaded", url, e); return null; }).then(img => {
        if (map.hasImage(url)) return;
        if (img) map.addImage(url, img, { pixelRatio: img.width / BASE_PX }); else map.addImage(url, locoSymbol(), { pixelRatio: 2 });
      }));
    }
    return loading.get(url);
  }

  // overlapping pictures: the one on top (highest rank) counts
  const pick = fs => (fs || []).reduce((best, f) => !best || f.properties.rank > best.properties.rank ? f : best, null);
  if (o.onClick) {
    map.on("click", id, e => { const f = pick(e.features); if (f) o.onClick(String(f.properties.key)); });
    map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", id, () => { map.getCanvas().style.cursor = ""; });
  }
  if (o.tooltip && canHover()) {
    const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 20, maxWidth: "280px" });
    let shown = null;
    const hide = () => { pop.remove(); shown = null; };
    map.on("mousemove", id, e => {
      const f = pick(e.features);
      if (!f) return;
      pop.setLngLat(f.geometry.coordinates);
      if (shown !== f.properties.key) { shown = f.properties.key; pop.setHTML(o.tooltip(f.properties)); }
      if (!pop.isOpen()) pop.addTo(map);
    });
    map.on("mouseleave", id, hide);
    map.on("movestart", hide);
  }

  async function draw() {
    const mine = ++seq;
    // wait for all pictures: MapLibre draws nothing for an unknown image
    await Promise.all([...new Set(items.map(t => t.img).filter(Boolean))].map(ensure));
    if (mine !== seq) return;       // a newer draw has taken over
    for (const t of items) if (t.beam != null && t.ring && !map.hasImage(`rm-beam-${t.ring}`)) map.addImage(`rm-beam-${t.ring}`, beamImage(t.ring), { pixelRatio: 2 });
    /** @type {any} */ (map.getSource(id)).setData({ type: "FeatureCollection", features: items.map(t => ({
      type: "Feature", geometry: { type: "Point", coordinates: [t.lon, t.lat] },
      properties: { key: t.key, img: t.img || FALLBACK, label: t.label || "", scale: t.scale ?? 1, opacity: t.opacity ?? 1,
                    rank: t.key === selected ? 1e6 : t.rank || 0, ring: (pulse && t.key === selected ? null : t.ring) ?? null, labelMinZoom: t.labelMinZoom || 0,
                    beam: t.ring ? t.beam ?? null : null, beamColor: t.ring || "",
                    sel: t.key === selected,
                    smoke: t.smoke ? [...String(t.key)].reduce((n, ch) => n + ch.charCodeAt(0), 0) % SMOKE_VARIANTS : -1,
                    ...(t.props || {}) } })) });
  }
  const layers = [`${id}-ring`, `${id}-beam`, `${id}-sel`, id, `${id}-smoke`];
  return {
    /** lowest layer: pass it as beforeId to layers that belong under the vehicles */
    firstLayer: layers[0],
    /** @param {Array<{key: string, lat: number, lon: number, img?: string|null, label?: string, scale?: number, opacity?: number,
     *                 rank?: number, ring?: string|null, beam?: number|null, labelMinZoom?: number, smoke?: boolean, props?: object}>} list */
    set(list) { items = list; return draw(); },
    /** @param {string|null} key */
    select(key) { if (key !== selected) { selected = key; draw(); } },
    /** @param {boolean} on  hide / show all vehicles (e.g. while one vehicle's past is played) */
    show(on) { shownAll = on; for (const l of layers) map.setLayoutProperty(l, "visibility", on ? "visible" : "none"); },
    /** @param {boolean} on  false: exhaust clouds and glow stand still (idle tab, saves power) */
    animate(on) { smoke.animate(on); pulse?.animate(on); },
  };
}
