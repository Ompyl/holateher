// The way of one vehicle: pieces coloured by speed, stops with their duration, gaps without data.
// Calculation (no map) + map layers. Used by trackbar.js; also usable on its own.
//
// Points: [ts, lat, lon, ...] sorted by time, unix seconds. A point without a position (lat null = no data) is left out.
// Standing has to show up as points (first and last moment of a stand-still): a server that stores only changes adds
// the last moment itself, otherwise a long stop looks like a gap (example: holateher_v2 server/store.py history()).
import { locoSymbol } from "./symbols.js";
import { pulseImage } from "./pulse.js";
import { layTracks } from "./lanes.js";

export const SPEED_STOPS = /** @type {Array<[number, string]>} */ ([[0, "#c04bff"], [15, "#ff2e63"], [40, "#ff8c1a"], [70, "#ffe81a"], [100, "#7cff4f"], [120, "#00f5a0"]]);
export const SPEED_CAP = 120;      // from here on one colour, and not counted as maximum (mostly GPS jumps)
const C = {
  minStepM: 20,                    // smaller moves = GPS jitter
  gapS: 600,                       // longer without data: dashed grey
  smooth: 2,                       // speed averaged over this many neighbouring pieces on each side
  stopRadiusM: 60, stopMinS: 120,  // stop: this long inside this circle
  stopMergeM: 400, stopMergeGapS: 1200,  // stops this close in space and time are one stop
};
const EMPTY = /** @type {any} */ ({ type: "FeatureCollection", features: [] });

/** Distance in metres. @param {[number, number]} a [lon, lat] @param {[number, number]} b */
export function distM(a, b) {
  const rad = Math.PI / 180;
  const s = Math.sin((b[1] - a[1]) * rad / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin((b[0] - a[0]) * rad / 2) ** 2;
  return 12742000 * Math.asin(Math.sqrt(s));
}
/** "12 min" / "1 h 05" @param {number} s */
export const durText = s => { const m = Math.round(s / 60); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, "0")}`; };

/**
 * Short pieces, each with its own smoothed speed. i / j = index of its first / last point.
 * @param {Array<[number, number]>} coords @param {number[]} times
 * @returns {Array<{i: number, j: number, m: number, gap: boolean, kmh: number}>}
 */
export function speedPieces(coords, times) {
  const kept = coords.length ? [0] : [];
  for (let i = 1; i < coords.length; i++) if (distM(coords[kept[kept.length - 1]], coords[i]) >= C.minStepM) kept.push(i);
  const steps = [];
  for (let k = 0; k < kept.length - 1; k++) {
    const i = kept[k], j = kept[k + 1], dt = times[j] - times[j - 1];  // only the last step: before it the vehicle stood at i
    steps.push({ i, j, m: distM(coords[i], coords[j]), dt, gap: dt > C.gapS, kmh: 0 });
  }
  for (let k = 0; k < steps.length; k++) {
    let m = 0, dt = 0;
    for (let n = Math.max(0, k - C.smooth); n <= Math.min(steps.length - 1, k + C.smooth); n++)
      if (!steps[n].gap && steps[n].dt > 0) { m += steps[n].m; dt += steps[n].dt; }
    steps[k].kmh = Math.min(SPEED_CAP, Math.round(dt > 0 ? m / dt * 3.6 : 0));
  }
  return steps;
}

/**
 * Stops: at least stopMinS inside stopRadiusM; stops close together are merged.
 * @param {Array<[number, number]>} coords @param {number[]} times
 * @returns {Array<{i0: number, i1: number, s: number, at: [number, number]}>}
 */
export function findStops(coords, times) {
  const out = [];
  // a long time without data ends a stop, unless both ends are the very same position (= stored stand-still)
  const known = (/** @type {number} */ j) => times[j + 1] - times[j] <= C.gapS || distM(coords[j], coords[j + 1]) < 1;
  let i = 0;
  while (i < coords.length) {
    let j = i;
    while (j + 1 < coords.length && distM(coords[i], coords[j + 1]) < C.stopRadiusM && known(j)) j++;
    if (times[j] - times[i] < C.stopMinS) { i++; continue; }
    let x = 0, y = 0;
    for (let k = i; k <= j; k++) { x += coords[k][0]; y += coords[k][1]; }
    const f = { i0: i, i1: j, s: times[j] - times[i], at: /** @type {[number, number]} */ ([x / (j - i + 1), y / (j - i + 1)]) };
    const p = out[out.length - 1];
    if (p && distM(p.at, f.at) < C.stopMergeM && times[i] - times[p.i1] <= C.stopMergeGapS) {
      const w = p.s / (p.s + f.s);   // centre weighted by duration
      out[out.length - 1] = { i0: p.i0, i1: j, s: times[j] - times[p.i0], at: [p.at[0] * w + f.at[0] * (1 - w), p.at[1] * w + f.at[1] * (1 - w)] };
    } else out.push(f);
    i = j + 1;
  }
  return out;
}

/** Everything about a track at once. @param {Array<any[]>} points [ts, lat, lon, ...] */
export function analyseTrack(points) {
  const coords = /** @type {Array<[number, number]>} */ (points.map(p => [p[2], p[1]])), times = points.map(p => p[0]);
  const pieces = speedPieces(coords, times), stops = findStops(coords, times);
  const speedAt = new Array(points.length).fill(0);
  let m = 0, vmax = 0;
  for (const p of pieces) {
    if (p.gap) continue;
    // the speed belongs to the last step of a piece; before it the vehicle stood
    speedAt[p.j] = p.kmh;
    m += p.m;
    if (p.kmh < SPEED_CAP) vmax = Math.max(vmax, p.kmh);
  }
  return { coords, times, pieces, stops, speedAt, km: m / 1000, vmax };
}

/** Legend: speed gradient with ticks, stop and gap symbols (CSS classes in kit.css). */
export const speedLegend = () => `<div class="rm-speed"><div class="bar" style="background:linear-gradient(to right, ${
  SPEED_STOPS.map(([v, c]) => `${c} ${Math.round(v / SPEED_CAP * 100)}%`).join(", ")})"></div>
  <div class="ticks"><span>0</span><span>30</span><span>60</span><span>90</span><span>120+ km/h</span></div>
  <div class="keys"><span><i class="stop"></i>stop</span><span><i class="gap"></i>no data</span></div></div>`;

function chevron() {
  const c = document.createElement("canvas");
  c.width = c.height = 32;
  const g = c.getContext("2d");
  g.lineJoin = "round"; g.strokeStyle = "#000"; g.lineWidth = 4.5; g.fillStyle = "#c3cacd";
  g.beginPath(); g.moveTo(7, 9.5); g.lineTo(27, 16); g.lineTo(7, 22.5); g.lineTo(10, 16); g.closePath(); g.stroke(); g.fill();
  return g.getImageData(0, 0, 32, 32);
}

/**
 * Map layers of a track: pieces by speed (dark casing, direction arrows), gaps, stops (clustered), vehicle marker.
 * @param {import("maplibre-gl").Map} map
 * @param {{id?: string, beforeId?: string, hm: (ts: number) => string, accent?: string, pulse?: boolean}} o  hm: time text for the stop labels;
 *   accent "#rrggbb": circle around the marker; pulse: a pulsing glow instead of the circle
 */
export function trackLayer(map, o) {
  const id = o.id || "track", accent = o.accent || "#1f8a8a";
  const img = `${id}-marker`;
  /** @returns {any} */
  const zoomW = (a, b) => ["interpolate", ["linear"], ["zoom"], 6, a, 14, b];
  /**
   * Like zoomW(a, b) from zoom 9 on; further out the way shrinks with the map (half the width per zoom level), down to
   * a quarter at zoom 7, so that it stays visible in the overview. Value at one zoom level.
   * @param {number} a @param {number} b @param {number} z
   */
  const at = (a, b, z) => z >= 9 ? a + (b - a) * (z - 6) / 8 : (a + (b - a) * 3 / 8) * 2 ** (z - 9);
  const WIDTH_ZOOMS = [7, 7.5, 8, 8.5, 9, 14];
  /** the same as an expression, optionally times a property @param {number} a @param {number} b @param {any} [times] @returns {any} */
  const mapW = (a, b, times) => ["interpolate", ["linear"], ["zoom"], ...WIDTH_ZOOMS.flatMap(z => [z, times ? ["*", at(a, b, z), times] : at(a, b, z)])];
  if (!map.hasImage("rm-chevron")) map.addImage("rm-chevron", chevron(), { pixelRatio: 2 });
  map.addImage(img, locoSymbol(), { pixelRatio: 2 });
  map.addSource(id, { type: "geojson", data: EMPTY });
  map.addSource(`${id}-stops`, { type: "geojson", data: EMPTY, cluster: true, clusterRadius: 26, clusterMaxZoom: 14,
    clusterProperties: { min: ["+", ["get", "min"]] } });
  map.addSource(`${id}-cursor`, { type: "geojson", data: EMPTY });
  const add = (/** @type {any} */ l) => map.addLayer(l, o.beforeId);
  // two ways side by side (lanes.js): each half a way off the centre line
  const OFF = /** @type {[number, number]} */ ([2.9, 5]), side = ["get", "side"];
  const offset = mapW(...OFF, side);
  const round = { "line-join": "round", "line-cap": "round" }, solid = ["!", ["get", "gap"]], edge = ["get", "edge"];
  const color = /** @type {any} */ (["case", edge, "#000", ["interpolate", ["linear"], ["get", "kmh"], ...SPEED_STOPS.flat()]]);
  /** width of the black edge / of the coloured line @param {number} e0 @param {number} e1 @param {number} l0 @param {number} l1 */
  const width = (e0, e1, l0, l1) => ["interpolate", ["linear"], ["zoom"], ...WIDTH_ZOOMS.flatMap(z => [z, ["case", edge, at(e0, e1, z), at(l0, l1, z)]])];
  add({ id: `${id}-gap`, type: "line", source: id, filter: ["get", "gap"],
    paint: { "line-color": "#dfe7ea", "line-width": mapW(2.2, 2.2), "line-dasharray": [1.5, 2] } });
  // the part after the slider: flat line ends, round ones would overlap and show as beads when translucent
  add({ id: `${id}-later`, type: "line", source: id, layout: { "line-join": "round", "line-sort-key": ["get", "z"] }, filter: solid,
    paint: { "line-color": color, "line-width": width(5, 8.5, 2.5, 5), "line-offset": offset, "line-opacity": 0 } });
  // edge and line in one layer: where ways cross, the newer one with its edge is on top
  add({ id: `${id}-line`, type: "line", source: id, layout: { ...round, "line-sort-key": ["get", "z"] }, filter: solid,
    paint: { "line-color": color, "line-width": width(5.5, 9.5, 3.5, 7), "line-offset": offset } });
  const arrow = /** @type {[number, number]} */ ([0.62, 0.95]), sizeAt = (/** @type {number} */ z) => arrow[0] + (arrow[1] - arrow[0]) * (z - 6) / 8;
  const shift = (/** @type {number} */ z) => ["match", side, 1, ["literal", [0, at(...OFF, z) / sizeAt(z)]], -1, ["literal", [0, -at(...OFF, z) / sizeAt(z)]], ["literal", [0, 0]]];
  add({ id: `${id}-arrows`, type: "symbol", source: id, minzoom: 8, filter: ["all", solid, ["!", edge], [">", ["get", "kmh"], 5]],
    layout: { "symbol-placement": "line", "symbol-spacing": 80, "icon-image": "rm-chevron", "icon-size": zoomW(...arrow),
              "icon-offset": ["interpolate", ["linear"], ["zoom"], ...[8, 8.5, 9, 11, 14].flatMap(z => [z, shift(z)])],
              "icon-allow-overlap": true, "icon-rotation-alignment": "map" } });
  // stop: purple disc (size = duration) with a dark centre; hidden in the overview
  const radius = ["interpolate", ["linear"], ["get", "min"], 2, 6, 30, 10, 180, 16, 720, 20];
  add({ id: `${id}-stop`, type: "circle", source: `${id}-stops`, minzoom: 8,
    paint: { "circle-color": "#b23cff", "circle-opacity": 0.6, "circle-radius": radius } });
  add({ id: `${id}-stop-core`, type: "circle", source: `${id}-stops`, minzoom: 8,
    paint: { "circle-color": "#2e0a4d", "circle-opacity": 0.9, "circle-radius": radius, "circle-blur": 1 } });
  const mins = ["round", ["get", "min"]], cluster = ["concat", ["case", ["<", ["get", "min"], 60], ["concat", ["to-string", mins], " min"],
    ["concat", "≈ ", ["to-string", ["round", ["/", ["get", "min"], 60]]], " h"]], " · ", ["to-string", ["get", "point_count"]], " stops"];
  add({ id: `${id}-stop-label`, type: "symbol", source: `${id}-stops`, minzoom: 10,
    layout: { "text-field": ["step", ["zoom"], ["case", ["has", "point_count"], cluster, ["get", "short"]], 13, ["case", ["has", "point_count"], cluster, ["get", "long"]]],
              "text-font": ["Noto Sans Bold"], "text-size": 11, "text-offset": [0, 1.2], "text-anchor": "top", "symbol-sort-key": ["-", 0, ["get", "min"]] },
    paint: { "text-color": "#f6ecff", "text-halo-color": "rgba(13,20,24,.9)", "text-halo-width": 1.6 } });
  // the marker sits on top of everything
  let marked = false;
  if (o.pulse) map.addLayer({ id: `${id}-cursor-halo`, type: "symbol", source: `${id}-cursor`,
    layout: { "icon-image": pulseImage(map, accent, () => marked).name, "icon-size": zoomW(1.37, 2.4), "icon-allow-overlap": true, "icon-ignore-placement": true } });
  else map.addLayer({ id: `${id}-cursor-halo`, type: "circle", source: `${id}-cursor`,
    paint: { "circle-radius": zoomW(24, 44), "circle-color": accent, "circle-opacity": 0.25, "circle-stroke-color": accent, "circle-stroke-width": 2.5 } });
  map.addLayer({ id: `${id}-cursor`, type: "symbol", source: `${id}-cursor`,
    layout: { "icon-image": img, "icon-size": zoomW(0.64, 1.2), "icon-allow-overlap": true, "icon-ignore-placement": true } });

  const src = (/** @type {string} */ s) => /** @type {any} */ (map.getSource(s));
  let shown = NaN, imgSeq = 0, timer = 0;
  let track = /** @type {ReturnType<typeof analyseTrack>|null} */ (null), laid = NaN;
  /** Ways into the map. Which passes count as the newest depends on the slider. */
  function draw() {
    clearTimeout(timer); timer = 0; laid = shown;
    const t = track;
    if (!t) return src(id).setData(EMPTY);
    const feature = (/** @type {object} */ properties, /** @type {any} */ coordinates) => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
    src(id).setData({ type: "FeatureCollection", features: [
      ...t.pieces.filter(p => p.gap).map(p => feature({ gap: true, i: p.j - 1 }, [t.coords[p.i], t.coords[p.j]])),
      ...layTracks(t, shown).flatMap(l => [true, false].map(edge => feature({ gap: false, edge, side: l.side, z: 2 * l.order + (edge ? 0 : 1),
        kmh: t.pieces[l.k].kmh, i: t.pieces[l.k].j - 1 }, l.coords)))] });
  }
  const api = {
    /** @param {ReturnType<typeof analyseTrack>|null} t @param {{minStopS?: number}} [opt] */
    set(t, opt = {}) {
      track = t;
      draw();
      src(`${id}-stops`).setData(t ? { type: "FeatureCollection", features: t.stops.filter(s => s.s >= (opt.minStopS || 0)).map(s => ({ type: "Feature",
        properties: { min: s.s / 60, short: durText(s.s), long: `${o.hm(t.times[s.i0])}–${o.hm(t.times[s.i1])} (${durText(s.s)})` },
        geometry: { type: "Point", coordinates: s.at } })) } : EMPTY);
    },
    /** Everything after point i is drawn faint. @param {number} i */
    cursor(i) {
      if (i === shown) return;
      shown = i;
      if (track && !timer) timer = window.setTimeout(() => { timer = 0; if (shown !== laid) draw(); }, 700);   // not for every step of the playback
      const op = (/** @type {number} */ a, /** @type {number} */ b) => /** @type {any} */ (i === Infinity ? a : ["case", ["<", ["get", "i"], i], a, b]);
      map.setPaintProperty(`${id}-line`, "line-opacity", op(1, 0));
      map.setPaintProperty(`${id}-later`, "line-opacity", op(0, 0.45));
      map.setPaintProperty(`${id}-gap`, "line-opacity", op(0.85, 0.3));
      map.setPaintProperty(`${id}-arrows`, "icon-opacity", op(1, 0));
    },
    /** @param {[number, number]|null} at [lon, lat], null = no marker */
    marker(at) { marked = !!at; src(`${id}-cursor`).setData(at ? { type: "Feature", properties: {}, geometry: { type: "Point", coordinates: at } } : EMPTY); },
    /** Picture of the marker (null = own loco symbol). @param {string|null} url */
    async markerImage(url) {
      const mine = ++imgSeq;
      const data = url ? await map.loadImage(url).then(r => r.data, () => null) : null;
      if (mine !== imgSeq) return;
      if (map.hasImage(img)) map.removeImage(img);
      if (data) map.addImage(img, data, { pixelRatio: data.width / 64 }); else map.addImage(img, locoSymbol(), { pixelRatio: 2 });
    },
  };
  api.cursor(Infinity);
  return api;
}
