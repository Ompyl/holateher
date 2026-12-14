// Trains as one GPU layer: an SDF arrow icon, coloured and rotated per feature from the data.
// Much faster than one DOM marker per train, and the click hit-test comes for free.
//
// Feature properties used: key (unique id), color, bearing (deg, null = dot), label, sel (bool, set by the layer),
// stale (small red X, faded by staleOpacity: no report for a long time, e.g. parked at a border), dim (faded: e.g.
// not the focused operator), outline (colour of the thin outline, default dark), hi (persistent glow in the train colour: e.g. the focused operator's trains).
// pulse(keys, ms): the given trains pulse for a moment and all others are dimmed (draws the eye after a filter click).
// Trains at the same spot (closer than spreadPx on screen, e.g. a station) are fanned out in a small circle
// with thin spokes to the real position, so each one stays visible and clickable (recomputed on zoom).
import { canHover, esc } from "./util.js";
import { maplibregl } from "./basemap.js";

const ARROW = "M16,4 L25,25 L16,20 L7,25 Z";   // in a 32x32 box, pointing north
const DOT_R = 7;

function sdfImage(draw, size = 32) {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d");
  g.fillStyle = "#fff";
  draw(g);
  return g.getImageData(0, 0, size, size);
}

/** Red X with a dark outline (stale trains), a normal (non-SDF) image. */
function xImage() {
  const c = document.createElement("canvas");
  c.width = c.height = 28;
  const g = c.getContext("2d");
  g.lineCap = "round";
  for (const [w, col] of /** @type {Array<[number, string]>} */ ([[7, "#0d1418"], [3.6, "#ff3b3b"]])) {
    g.strokeStyle = col; g.lineWidth = w;
    g.beginPath(); g.moveTo(7, 7); g.lineTo(21, 21); g.moveTo(21, 7); g.lineTo(7, 21); g.stroke();
  }
  return g.getImageData(0, 0, 28, 28);
}

/**
 * Add a train layer to the map.
 * @param {import("maplibre-gl").Map} map
 * @param {{id?: string, labelMinZoom?: number, onClick?: (key: string) => void, size?: number, spreadPx?: number,
 *          tooltip?: (props: any) => string, beforeId?: string, staleOpacity?: number}} o
 *   spreadPx: fan-out distance (0 = off, default 14); tooltip: HTML for the hover tooltip (mouse only);
 *   staleOpacity: opacity of stale trains (default 0.5; 1 = only the red X marks them)
 */
export function trainLayer(map, o = {}) {
  const id = o.id || "trains";
  const size = o.size || 1.1;
  const spreadPx = o.spreadPx ?? 14;
  const labelMinZoom = o.labelMinZoom ?? 10;
  const staleOpacity = o.staleOpacity ?? 0.5;
  if (!map.hasImage("rm-arrow")) {
    map.addImage("rm-arrow", sdfImage(g => g.fill(new Path2D(ARROW))), { sdf: true, pixelRatio: 2 });
    map.addImage("rm-dot", sdfImage(g => { g.beginPath(); g.arc(16, 16, DOT_R, 0, 7); g.fill(); }), { sdf: true, pixelRatio: 2 });
    map.addImage("rm-x", xImage(), { pixelRatio: 2 });
  }
  // spokes of fanned-out groups (under the trains)
  map.addSource(`${id}-spread`, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: `${id}-spread`, type: "line", source: `${id}-spread`, filter: ["==", ["geometry-type"], "LineString"],
    paint: { "line-color": "#cfd8dc", "line-width": 1, "line-opacity": 0.45 } }, o.beforeId);
  map.addLayer({ id: `${id}-spread-c`, type: "circle", source: `${id}-spread`, filter: ["==", ["geometry-type"], "Point"],
    paint: { "circle-radius": 2.5, "circle-color": "#cfd8dc", "circle-opacity": 0.7 } }, o.beforeId);
  map.addSource(id, { type: "geojson", data: { type: "FeatureCollection", features: [] }, promoteId: "key" });
  /** @type {any} */
  const icon = ["case", ["==", ["get", "bearing"], null], "rm-dot", "rm-arrow"];
  // persistent glow (hi) and the short pulse, both underneath the trains
  map.addLayer({ id: `${id}-hi`, type: "symbol", source: id, filter: ["all", ["get", "hi"], ["!", ["get", "sel"]]],
    layout: { "icon-image": icon, "icon-size": size * 1.9, "icon-rotate": ["coalesce", ["get", "bearing"], 0],
              "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true },
    paint: { "icon-color": ["get", "color"], "icon-opacity": 0.5, "icon-halo-color": ["get", "color"],
             "icon-halo-width": 4, "icon-halo-blur": 4 } }, o.beforeId);
  map.addLayer({ id: `${id}-pulse`, type: "symbol", source: id, filter: ["get", "pulse"],
    layout: { "icon-image": icon, "icon-size": size * 1.6, "icon-rotate": ["coalesce", ["get", "bearing"], 0],
              "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true },
    paint: { "icon-color": ["get", "color"], "icon-opacity": 0.6, "icon-halo-color": ["get", "color"],
             "icon-halo-width": 4, "icon-halo-blur": 4 } }, o.beforeId);
  // halo for the selected train (drawn underneath)
  map.addLayer({ id: `${id}-sel`, type: "symbol", source: id, filter: ["==", ["get", "sel"], true],
    layout: { "icon-image": icon, "icon-size": size * 2.1, "icon-rotate": ["coalesce", ["get", "bearing"], 0],
              "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true },
    paint: { "icon-color": ["get", "color"], "icon-opacity": 0.45 } }, o.beforeId);
  const faded = /** @type {any} */ (["case", ["get", "sel"], 1, ["get", "dim"], 0.22, ["any", ["get", "hi"], ["get", "pulse"]], 1,
    ["get", "stale"], staleOpacity, 1]);
  map.addLayer({ id, type: "symbol", source: id,
    layout: { "icon-image": icon, "icon-size": size, "icon-rotate": ["coalesce", ["get", "bearing"], 0],
              "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-ignore-placement": true,
              "symbol-sort-key": ["case", ["get", "sel"], 3, ["any", ["get", "hi"], ["get", "pulse"]], 2, ["get", "dim"], 0, 1] },
    paint: { "icon-color": ["get", "color"], "icon-halo-color": ["coalesce", ["get", "outline"], "#0d1418"], "icon-halo-width": 1.6,
             "icon-opacity": faded } }, o.beforeId);
  map.addLayer({ id: `${id}-stale`, type: "symbol", source: id, filter: ["all", ["get", "stale"], ["!", ["get", "dim"]]],
    layout: { "icon-image": "rm-x", "icon-size": size * 0.8, "icon-allow-overlap": true, "icon-ignore-placement": true },
    paint: { "icon-opacity": 0.9 } }, o.beforeId);
  map.addLayer({ id: `${id}-label`, type: "symbol", source: id, minzoom: labelMinZoom,
    layout: { "text-field": ["get", "label"], "text-font": ["Noto Sans Bold"], "text-size": 11, "text-offset": [0, 1.3],
              "text-anchor": "top", "text-optional": true },
    paint: { "text-color": "#fff", "text-halo-color": "#000", "text-halo-width": 1.5, "text-opacity": faded } }, o.beforeId);

  let selected = null, items = [], pulsing = null, pulseEnd = 0, pulseRaf = 0;
  // fan out items that are closer than spreadPx on screen (greedy groups, stable order inside a group)
  function spread() {
    const pos = new Map(), spokes = [];
    if (!spreadPx) { for (const t of items) pos.set(t.key, [t.lon, t.lat]); return { pos, spokes }; }
    const groups = [];
    const pts = items.map(t => ({ t, p: map.project([t.lon, t.lat]) })).sort((a, b) => a.t.key < b.t.key ? -1 : 1);
    for (const it of pts) {
      const g = groups.find(g => Math.hypot(g.c.x - it.p.x, g.c.y - it.p.y) < spreadPx);
      if (g) g.items.push(it); else groups.push({ c: it.p, items: [it] });
    }
    const roomy = map.getZoom() >= labelMinZoom;  // labels need more space
    for (const g of groups) {
      if (g.items.length === 1) { const t = g.items[0].t; pos.set(t.key, [t.lon, t.lat]); continue; }
      const n = g.items.length, rad = roomy ? 13 + 2.5 * n : 8 + 1.5 * n;
      const center = map.unproject(g.c).toArray();
      g.items.forEach((it, i) => {
        const a = -Math.PI / 2 + 2 * Math.PI * i / n;
        const ll = map.unproject([g.c.x + Math.cos(a) * rad, g.c.y + Math.sin(a) * rad]).toArray();
        pos.set(it.t.key, ll);
        spokes.push({ type: "Feature", geometry: { type: "LineString", coordinates: [center, ll] }, properties: {} });
      });
      spokes.push({ type: "Feature", geometry: { type: "Point", coordinates: center }, properties: {} });
    }
    return { pos, spokes };
  }
  const draw = () => {
    const { pos, spokes } = spread();
    /** @type {any} */ (map.getSource(id)).setData({ type: "FeatureCollection",
      features: items.map(t => ({ type: "Feature", geometry: { type: "Point", coordinates: pos.get(t.key) },
        properties: { key: t.key, color: t.color, bearing: t.bearing ?? null, label: t.label || "", stale: !!t.stale,
                      dim: !!t.dim || (!!pulsing && !pulsing.has(t.key) && t.key !== selected), hi: !!t.hi,
                      pulse: !!pulsing?.has(t.key), outline: t.outline ?? null, sel: t.key === selected,
                      ...(t.props || {}) } })) });
    /** @type {any} */ (map.getSource(`${id}-spread`)).setData({ type: "FeatureCollection", features: spokes });
  };
  if (spreadPx) map.on("zoomend", draw);
  if (o.onClick) {
    map.on("click", id, e => { const k = e.features?.[0]?.properties?.key; if (k != null) o.onClick(String(k)); });
    map.on("mouseenter", id, () => { map.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", id, () => { map.getCanvas().style.cursor = ""; });
  }
  if (o.tooltip && canHover()) {
    const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, offset: 14, maxWidth: "280px" });
    map.on("mousemove", id, e => {
      const f = e.features?.[0];
      if (!f) return;
      pop.setLngLat(/** @type {any} */ (f.geometry).coordinates).setHTML(o.tooltip(f.properties)).addTo(map);
    });
    map.on("mouseleave", id, () => pop.remove());
  }
  // pulse: the glow of the pulsing trains grows and shrinks (3 beats a second) until pulseEnd
  const beat = () => {
    const left = pulseEnd - performance.now();
    if (left <= 0 || !pulsing) { pulsing = null; pulseRaf = 0; map.setLayoutProperty(`${id}-pulse`, "icon-size", size * 1.6); draw(); return; }
    const k = (1 - Math.cos(left / 1000 * Math.PI * 2 * 1.5)) / 2;   // 0..1
    map.setLayoutProperty(`${id}-pulse`, "icon-size", size * (1.4 + 0.9 * k));
    map.setPaintProperty(`${id}-pulse`, "icon-opacity", 0.35 + 0.45 * k);
    pulseRaf = requestAnimationFrame(beat);
  };
  return {
    /**
     * @param {Array<{lat: number, lon: number, key: string, color: string, bearing?: number|null, label?: string,
     *                stale?: boolean, dim?: boolean, hi?: boolean, outline?: string, props?: object}>} list
     *   outline: colour of the thin outline (default dark, e.g. white for passenger trains);
     *   props: extra feature properties (tooltip)
     */
    set(list) { items = list; draw(); },
    select(key) { selected = key; draw(); },
    /**
     * Let these trains pulse for ms (default 3000) and dim all others meanwhile; an empty list stops a pulse.
     * @param {string[]} keys @param {number} [ms]
     */
    pulse(keys, ms = 3000) {
      pulsing = keys?.length ? new Set(keys) : null;
      pulseEnd = performance.now() + ms;
      draw();
      if (pulsing && !pulseRaf) pulseRaf = requestAnimationFrame(beat);
    },
  };
}

/**
 * Split a route at the train's position: the driven part solid, the rest dashed (features for lineLayer).
 * @param {Array<[number, number]>} route  [[lon, lat], ...]
 * @param {[number, number]} pos  current position [lon, lat]
 * @param {{color: string, idx?: number, width?: number}} o  idx = index of the last passed route point
 *   (from the data); without it the route point nearest to pos is used
 */
export function routeSplit(route, pos, o) {
  if (!route?.length) return [];
  let i = o.idx;
  if (i == null) {
    let best = Infinity;
    route.forEach((c, k) => { const d = (c[0] - pos[0]) ** 2 + (c[1] - pos[1]) ** 2; if (d < best) { best = d; i = k; } });
  }
  i = Math.max(0, Math.min(route.length - 1, i));
  const done = [...route.slice(0, i + 1), pos], rest = [pos, ...route.slice(i + 1)];
  const w = o.width || 4;
  const f = (coords, dashed) => ({ type: "Feature", geometry: { type: "LineString", coordinates: coords },
    properties: { key: dashed ? "rest" : "done", color: o.color, width: dashed ? w * 0.7 : w, dashed } });
  return [rest.length > 1 && f(rest, true), done.length > 1 && f(done, false)].filter(Boolean);
}

/** Tooltip helper: escaped lines joined with <br>. */
export const tipLines = (...lines) => lines.filter(Boolean).map(esc).join("<br>");

/**
 * Line layer for routes / corridors (one GeoJSON source). Features: LineString with properties color, width, dashed, key.
 * Clicks report the keys of ALL features under the cursor (overlapping corridors included).
 * @param {import("maplibre-gl").Map} map
 * @param {{id?: string, beforeId?: string, onClick?: (keys: string[], e: any) => void, hitPx?: number}} o
 */
export function lineLayer(map, o = {}) {
  const id = o.id || "lines";
  map.addSource(id, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  /** @type {any} */
  const base = { type: "line", source: id, layout: { "line-cap": "round", "line-join": "round" } };
  map.addLayer({ ...base, id: `${id}-solid`, filter: ["!", ["get", "dashed"]],
    paint: { "line-color": ["get", "color"], "line-width": ["get", "width"], "line-opacity": ["coalesce", ["get", "opacity"], 0.85] } }, o.beforeId);
  map.addLayer({ ...base, id: `${id}-dashed`, filter: ["get", "dashed"], layout: { "line-join": "round" },
    paint: { "line-color": ["get", "color"], "line-width": ["get", "width"], "line-opacity": ["coalesce", ["get", "opacity"], 0.6],
             "line-dasharray": [2, 2] } }, o.beforeId);
  map.addSource(`${id}-hi`, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
  map.addLayer({ id: `${id}-hi-glow`, type: "line", source: `${id}-hi`, paint: { "line-color": "#fff", "line-width": 10, "line-opacity": 0.3 },
    layout: { "line-cap": "round", "line-join": "round" } });
  map.addLayer({ id: `${id}-hi`, type: "line", source: `${id}-hi`, paint: { "line-color": "#fff", "line-width": 3.5 },
    layout: { "line-cap": "round", "line-join": "round" } });
  const layers = [`${id}-solid`, `${id}-dashed`];
  if (o.onClick) {
    const px = o.hitPx ?? 6;
    map.on("click", e => {
      const box = /** @type {any} */ ([[e.point.x - px, e.point.y - px], [e.point.x + px, e.point.y + px]]);
      const hits = map.queryRenderedFeatures(box, { layers });
      if (hits.length) o.onClick([...new Set(hits.map(f => String(f.properties.key)))], e);
    });
    for (const l of layers) {
      map.on("mouseenter", l, () => { map.getCanvas().style.cursor = "pointer"; });
      map.on("mouseleave", l, () => { map.getCanvas().style.cursor = ""; });
    }
  }
  return {
    /** @param {any[]} features GeoJSON LineString features */
    set(features) { /** @type {any} */ (map.getSource(id)).setData({ type: "FeatureCollection", features }); },
    /** @param {Array<Array<[number, number]>>} lines  [[lon, lat], ...] each */
    highlight(lines) {
      /** @type {any} */ (map.getSource(`${id}-hi`)).setData({ type: "FeatureCollection",
        features: (lines || []).map(c => ({ type: "Feature", geometry: { type: "LineString", coordinates: c }, properties: {} })) });
    },
  };
}
