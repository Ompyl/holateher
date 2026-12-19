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
  repeatS: 180,                    // the same position sent again for at most this long
  gapS: 600,                       // longer without data: dashed grey
  smooth: 2,                       // speed averaged over this many neighbouring pieces on each side
  stopRadiusM: 60, stopMinS: 120,  // stop: this long inside this circle
  stopMergeM: 400, stopMergeGapS: 1200,  // stops this close in space and time are one stop
};
/** @param {string} c "#rrggbb" @param {number} k share of black */
const mixBlack = (c, k) => "#" + [1, 3, 5].map(i => Math.round(parseInt(c.slice(i, i + 2), 16) * (1 - k)).toString(16).padStart(2, "0")).join("");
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

/**
 * Positions [lon, lat]. Trackers sometimes send the same position again although the vehicle goes on; the next one is then
 * twice as far away. Such repeats are put on the way in between, according to their time. They are recognised by a next step
 * that no train can do from a stand-still (more than 0.6 m/s2 all the time).
 * @param {Array<any[]>} points [ts, lat, lon, bearing, moving, ...]
 */
export function positions(points) {
  const out = /** @type {Array<[number, number]>} */ (points.map(p => [p[2], p[1]]));
  for (let i = 0; i < points.length - 2; i++) {
    let j = i;
    while (j + 1 < points.length && points[j + 1][1] === points[i][1] && points[j + 1][2] === points[i][2] && points[j + 1][4]) j++;
    const a = points[i], z = points[j + 1], last = points[j];
    if (j > i && z && a[4] && last[0] - a[0] <= C.repeatS && distM(out[i], out[j + 1]) > 0.3 * (z[0] - last[0]) ** 2) {
      for (let k = i + 1; k <= j; k++) {
        const f = (points[k][0] - a[0]) / (z[0] - a[0]);
        out[k] = [a[2] + (z[2] - a[2]) * f, a[1] + (z[1] - a[1]) * f];
      }
    }
    i = Math.max(i, j - 1);
  }
  return out;
}

/** Everything about a track at once. @param {Array<any[]>} points [ts, lat, lon, ...] */
export function analyseTrack(points) {
  const coords = positions(points), times = points.map(p => p[0]);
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

const ARROW_Z = 13, ARROW_PX = 42, ARROW_FREE_PX = 18;      // all arrows from this zoom on, about this far apart (half as many per level further out); least distance
/**
 * Direction arrows at fixed places: every so many metres of the way, counted from its start, so they stay when it grows.
 * Where one would touch the arrow of another way it moves a little along its own way, or comes at a closer zoom.
 * @param {ReturnType<typeof analyseTrack>} t @param {ReturnType<typeof layTracks>} laid
 * @returns {Array<{at: [number, number], bearing: number, side: number, k: number, by: number, z: number}>}  z: from this zoom on
 */
export function trackArrows(t, laid) {
  /** @type {Array<{m: number, d: number, a: [number, number], b: [number, number], l: typeof laid[0]}>} */
  const legs = [];
  let m = 0;
  for (const l of laid) {
    if (t.pieces[l.k].kmh <= 5) continue;                                       // shunting and jitter
    for (let i = 1; i < l.coords.length; i++) {
      const d = distM(l.coords[i - 1], l.coords[i]);
      if (d > 0) legs.push({ m, d, a: l.coords[i - 1], b: l.coords[i], l });
      m += d;
    }
  }
  if (!legs.length) return [];
  const cos = Math.cos(legs[0].a[1] * Math.PI / 180), metres = (/** @type {number} */ px, /** @type {number} */ z) => px * 78271.5 * cos / 2 ** z;
  const step = metres(ARROW_PX, ARROW_Z), last = ARROW_Z + 2, res = [];
  /** per zoom level: places taken, by cell */
  const taken = Array.from({ length: last + 1 }, () => /** @type {Map<number, number[][]>} */ (new Map())), cell = (/** @type {number} */ i, /** @type {number} */ j) => i * 4194304 + j;
  const size = taken.map((_, z) => metres(ARROW_FREE_PX, z));
  /** the arrow at x metres */
  const place = (/** @type {number} */ x) => {
    if (x <= 0 || x >= m) return null;
    let lo = 0, hi = legs.length - 1;
    while (lo < hi) { const c = (lo + hi + 1) >> 1; if (legs[c].m <= x) lo = c; else hi = c - 1; }
    const { m: m0, d, a, b, l } = legs[lo], f = Math.min(1, (x - m0) / d);
    if (!Number.isInteger(l.side)) return null;                                 // on the way into a lane
    return { at: /** @type {[number, number]} */ ([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]), side: l.side, k: l.k, by: l.by,
      bearing: Math.atan2((b[0] - a[0]) * cos, b[1] - a[1]) * 180 / Math.PI };
  };
  const free = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ z, /** @type {number} */ k, /** @type {number} */ end) => {
    const s = size[z], cx = Math.floor(x / s), cy = Math.floor(y / s);
    for (let i = cx - 1; i <= cx + 1; i++) for (let j = cy - 1; j <= cy + 1; j++)
      for (const q of taken[z].get(cell(i, j)) || []) 
        if (Math.max(q[2], k) < Math.min(q[3], end) && Math.hypot(q[0] - x, q[1] - y) < s) return false;        // only if both show at the same time
    return true;
  };
  const all = Array.from({ length: Math.floor(m / step) }, (_, i) => ({ n: i + 1, z: Math.max(4, ARROW_Z - Math.log2((i + 1) & -(i + 1))) }));
  for (const { n, z: z0 } of all.sort((p, q) => p.z - q.z || p.n - q.n)) {
    search: for (let z = z0; z <= last; z++) for (const shift of [0, 0.5, -0.5, 0.25, -0.25]) {
      const p = place(n * step + shift * metres(ARROW_PX, z));
      if (!p) continue;
      const x = p.at[0] * 111320 * cos, y = p.at[1] * 110540;
      let ok = true;
      const end = p.by < 0 ? Infinity : p.by, spot = [x, y, p.k, end];
      for (let c = z; ok && c <= last; c++) ok = free(x, y, c, p.k, end);                 // also at the closer zooms: others may have come there before
      if (!ok) continue;
      for (let c = z; c <= last; c++) {
        const key = cell(Math.floor(x / size[c]), Math.floor(y / size[c])), list = taken[c].get(key);
        if (list) list.push(spot); else taken[c].set(key, [spot]);
      }
      res.push({ ...p, z });
      break search;
    }
  }
  return res.sort((p, q) => p.k - q.k);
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
  g.lineJoin = "round"; g.strokeStyle = "#000"; g.lineWidth = 4; g.fillStyle = "#e3e8ea";
  g.beginPath(); g.moveTo(6, 9); g.lineTo(28, 16); g.lineTo(6, 23); g.lineTo(17, 16); g.closePath(); g.stroke(); g.fill();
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
   * Width of the coloured line: the curve of the railway lines of OpenRailwayMap (2 px up to zoom 14, 3 px at 16, further
   * out thinner with base 1.2) times 2.5, but thinner already from zoom 9 on.
   */
  const WIDTH = /** @type {Array<[number, number]>} */ ([[0, 1.25], [9, 5], [14, 5], [16, 7.5]]);
  /** everything about the way is a multiple of that width @param {any} factor number or expression @returns {any} */
  const ways = factor => ["interpolate", ["exponential", 1.2], ["zoom"], ...WIDTH.flatMap(([z, w]) => [z, ["*", w, factor]])];
  const widthAt = (/** @type {number} */ z) => {
    const k = WIDTH.findIndex((w, i) => i === WIDTH.length - 2 || z < WIDTH[i + 1][0]), [z0, a] = WIDTH[k], [z1, b] = WIDTH[k + 1];
    return a + (b - a) * Math.min(1, (1.2 ** (z - z0) - 1) / (1.2 ** (z1 - z0) - 1));
  };
  if (!map.hasImage("rm-chevron")) map.addImage("rm-chevron", chevron(), { pixelRatio: 2 });
  map.addImage(img, locoSymbol(), { pixelRatio: 2 });
  map.addSource(id, { type: "geojson", data: EMPTY });
  map.addSource(`${id}-arrows`, { type: "geojson", data: EMPTY });
  map.addSource(`${id}-stops`, { type: "geojson", data: EMPTY, cluster: true, clusterRadius: 26, clusterMaxZoom: 14,
    clusterProperties: { min: ["+", ["get", "min"]] } });
  map.addSource(`${id}-cursor`, { type: "geojson", data: EMPTY });
  const add = (/** @type {any} */ l) => map.addLayer(l, o.beforeId);
  // Two ways side by side (lanes.js): each half a way off the centre line. A way has three parts in one layer: black edge,
  // darker rim, bright core with soft sides. One layer, so that a newer way with its edge is on top where ways cross.
  const EDGE = 1.45, OFF = 0.69, side = ["get", "side"], part = ["get", "part"];      // part: 0 edge, 1 rim, 2 core
  const round = { "line-join": "round", "line-cap": "round" }, solid = ["!", ["get", "gap"]];
  /** the speed colours, mixed with black @param {number} dark 0-1 @returns {any} */
  const colors = dark => ["interpolate", ["linear"], ["get", "kmh"], ...SPEED_STOPS.flatMap(([v, c]) => [v, mixBlack(c, dark)])];
  add({ id: `${id}-gap`, type: "line", source: id, filter: ["get", "gap"],
    paint: { "line-color": "#dfe7ea", "line-width": ways(0.42), "line-dasharray": [1.5, 2] } });
  // the part after the slider: flat line ends, round ones would overlap and show as beads when translucent
  add({ id: `${id}-later`, type: "line", source: id, layout: { "line-join": "round", "line-sort-key": ["get", "z"] }, filter: ["all", solid, ["==", ["get", "by"], -1], ["<", part, 2]],
    paint: { "line-color": ["case", ["==", part, 0], "#000", colors(0.1)], "line-width": ways(["match", part, 0, EDGE * 0.8, 0.75]), "line-offset": ways(["*", OFF, side]), "line-opacity": 0 } });
  add({ id: `${id}-line`, type: "line", source: id, layout: { ...round, "line-sort-key": ["get", "z"] }, filter: solid,
    paint: { "line-color": ["match", part, 0, "#000", 1, colors(0.45), colors(0)], "line-width": ways(["match", part, 0, EDGE, 1, 1, 0.9]),
             "line-blur": ways(["match", part, 2, 0.45, 0]), "line-offset": ways(["*", OFF, side]) } });
  const arrow = /** @type {[number, number]} */ ([0.72, 0.95]), sizeAt = (/** @type {number} */ z) => arrow[0] + (arrow[1] - arrow[0]) * Math.min(1, (z - 6) / 8);
  const shift = (/** @type {number} */ z) => { const y = OFF * widthAt(z) / sizeAt(z); return ["match", side, 1, ["literal", [0, y]], -1, ["literal", [0, -y]], ["literal", [0, 0]]]; };
  add({ id: `${id}-arrows`, type: "symbol", source: `${id}-arrows`, filter: ["<=", ["get", "z"], ["zoom"]],
    layout: { "icon-image": "rm-chevron", "icon-size": zoomW(...arrow), "icon-rotate": ["-", ["get", "bearing"], 90], "icon-rotation-alignment": "map",
              "icon-offset": ["interpolate", ["linear"], ["zoom"], ...[5, 7, 9, 11, 14, 15, 16].flatMap(z => [z, shift(z)])],
              "icon-allow-overlap": true, "icon-ignore-placement": true } });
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
  let shown = NaN, imgSeq = 0;
  /** Ways into the map: their place is the same for every position of the slider. @param {ReturnType<typeof analyseTrack>|null} t */
  function draw(t) {
    if (!t) { src(`${id}-arrows`).setData(EMPTY); return src(id).setData(EMPTY); }
    const feature = (/** @type {object} */ properties, /** @type {any} */ coordinates) => ({ type: "Feature", properties, geometry: { type: "LineString", coordinates } });
    const laid = layTracks(t), from = new Map(), to = new Map();
    for (const l of laid) { if (!from.has(l.k)) from.set(l.k, l.coords[0]); to.set(l.k, l.coords[l.coords.length - 1]); }
    src(id).setData({ type: "FeatureCollection", features: [
      ...t.pieces.flatMap((p, k) => p.gap ? [feature({ gap: true, i: p.j - 1 }, [to.get(k - 1) || t.coords[p.i], from.get(k + 1) || t.coords[p.j]])] : []),
      ...laid.flatMap(l => [0, 1, 2].map(part => feature({ gap: false, part, side: l.side, by: l.by, z: 3 * l.order + part,
        kmh: t.pieces[l.k].kmh, i: t.pieces[l.k].j - 1 }, l.coords)))] });
    // by: index of the point from which on a newer way covers this one
    src(`${id}-arrows`).setData({ type: "FeatureCollection", features: trackArrows(t, laid).map(a => ({ type: "Feature",
      properties: { side: a.side, bearing: a.bearing, z: a.z, i: t.pieces[a.k].j - 1, by: a.by < 0 ? 1e9 : t.pieces[a.by].j - 1 }, geometry: { type: "Point", coordinates: a.at } })) });
  }
  const api = {
    /** @param {ReturnType<typeof analyseTrack>|null} t @param {{minStopS?: number}} [opt] */
    set(t, opt = {}) {
      draw(t);
      src(`${id}-stops`).setData(t ? { type: "FeatureCollection", features: t.stops.filter(s => s.s >= (opt.minStopS || 0)).map(s => ({ type: "Feature",
        properties: { min: s.s / 60, short: durText(s.s), long: `${o.hm(t.times[s.i0])}–${o.hm(t.times[s.i1])} (${durText(s.s)})` },
        geometry: { type: "Point", coordinates: s.at } })) } : EMPTY);
    },
    /** Everything after point i is drawn faint. @param {number} i */
    cursor(i) {
      if (i === shown) return;
      shown = i;
      const op = (/** @type {number} */ a, /** @type {number} */ b) => /** @type {any} */ (i === Infinity ? a : ["case", ["<", ["get", "i"], i], a, b]);
      map.setPaintProperty(`${id}-line`, "line-opacity", op(1, 0));
      map.setPaintProperty(`${id}-later`, "line-opacity", op(0, 0.45));
      map.setPaintProperty(`${id}-gap`, "line-opacity", op(0.85, 0.3));
      map.setPaintProperty(`${id}-arrows`, "icon-opacity", ["case", ["all", ["<", ["get", "i"], Math.min(i, 1e8)], [">=", ["get", "by"], Math.min(i, 1e8)]], 1, 0]);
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
