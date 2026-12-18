// holateher – freight trains in Hungary, with every position recorded since 2026-12-15.
// Data: emig feed of holavonat.is, recorded by server/server.py (see server/emig.py and server/store.py).
// The same build runs on the Pi (relative API URLs) and on GitHub Pages (API through the Tailscale Funnel).
import "maplibre-gl/dist/maplibre-gl.css";  // first: kit.css overrides parts of it
import "./kit/kit.css";
import "./app.css";
import { $, esc, storage, getJSON, timeIn, delayCls, fmtDelay, onEsc } from "./kit/util.js";
import { createMap, fitVisible, railSwitcher } from "./kit/basemap.js";
import { Timebar } from "./kit/timebar.js";
import { Detail, sideList, setStatus, setBrand, bindMenu, renderChips } from "./kit/panels.js";
import { tipLines } from "./kit/trains.js";
import { iconLayer } from "./kit/icons.js";
import { trackLayer } from "./kit/track.js";
import { Trackbar } from "./kit/trackbar.js";
import { initDebug } from "./kit/debug.js";
import { initWebcams } from "./webcams.js";
import { initLocation } from "./location.js";
import { fmtEvn, shortNo, kindOf, isDiesel, isPassengerStock, countryOf, photosUrl, parseCsv, toCsv } from "./evn.js";

const cfg = __APP__;
const T = timeIn(cfg.timezone);
const st = storage(cfg.name);
// GitHub Pages has no server of its own: the API comes from the Pi through the Funnel (CORS allowed there)
const API = location.hostname.endsWith("github.io") ? "https://spi.tail1bef37.ts.net/holateher/" : "";
const api = (/** @type {string} */ p) => getJSON(API + p);
const DATA_OLD_AFTER = 3 * 60;   // live data older than this: warning in the status line (poller stuck / feed down)

const COLORS = { freight: "#ff8c1a", active: "#e0b84a", idle: "#a39a80", passenger: "#4fc3f7", shuttle: "#a89a78", other: "#8a979d" };
const GLOW = "#2fe6d6", SELECTED = "#ff3b3b";   // glow of the freight trains, pulsing glow of the opened vehicle
// how a group looks on the map; freight trains and active freight locos are always shown, the others have a switch
const LOOK = {
  freight: { scale: 1, opacity: 1, rank: 3, ring: GLOW },
  passenger: { scale: 0.75, opacity: 0.9, rank: 2, labelMinZoom: 9 },
  active: { scale: 0.9, opacity: 1, rank: 2, labelMinZoom: 8 },
  idle: { scale: 0.8, opacity: 0.5, rank: 1, labelMinZoom: 9 },
  shuttle: { scale: 0.65, opacity: 0.5, rank: 1, labelMinZoom: 10 },
  other: { scale: 0.6, opacity: 0.5, rank: 0, labelMinZoom: 9 },
};
const SWITCHES = [
  { key: "idle", label: "Idle freight locos", title: "Known freight locos without a train that have not moved for 6 hours", def: true },
  { key: "passenger", label: "Passenger trains", title: "Passenger trains (smaller, behind the freight trains)", def: false },
  { key: "other", label: "Other vehicles", title: "Everything else with GPS: no train, never seen on a freight train", def: false },
];
// Transfer runs between the yards at the Ukrainian border (both ends there): small on the map, not in the lists
const BORDER = /^(Záhony|Csop|Fényeslitke|Eperjeske|Mándok|Tuzsér|Komoró|Tiszabezdéd)/;
const SHUTTLE = { key: "shuttle", label: "Záhony–Csop", title: "List the locos that only run between the yards around Záhony and Csop" };

setBrand(cfg.brand || cfg.name, cfg.name);

// ---------------------------------------------------------------- state
const q0 = new URLSearchParams(location.search);
const h0 = new URLSearchParams(location.hash.slice(1));
const param = (/** @type {string} */ k) => h0.get(k) || q0.get(k);
const S = {
  vehicles: /** @type {any[]} */ ([]), poll: /** @type {any} */ (null), ts: /** @type {number|null} */ (null),
  freightN: 0, live: true, paused: false, error: /** @type {string|null} */ (null),
  /** all vehicles at the slider of the opened one, when that is another time than the map (ts null: not loaded yet) */
  past: /** @type {{ts: number|null, vehicles: any[]}|null} */ (null),
  sel: param("loco"),
  info: /** @type {any} */ (null),                           // api/vehicle info of the selected vehicle
  on: /** @type {Record<string, boolean>} */ ({ freight: true, active: true, ...Object.fromEntries(SWITCHES.map(g => [g.key, st.get("show-" + g.key, g.def)])),
    shuttle: st.get("show-shuttle", false) }),
  q: "",
  freightIds: /** @type {Set<string>} */ (new Set()),       // ran a freight train (server) or in loks.csv
  locos: /** @type {any[]} */ ([]),                          // api/locos
  lastFreight: /** @type {Map<string, any>} */ (new Map()),  // the same by EVN
  own: /** @type {Map<string, Record<string, string>>} */ (new Map()),  // loks.csv by EVN
  types: /** @type {{series: Record<string, {model: string|null, icon: number|null}>, evn: Record<string, number>}} */ ({ series: {}, evn: {} }),
};

/** @param {string|null|undefined} a @param {string|null|undefined} b */
const isShuttle = (a, b) => BORDER.test(a || "") && BORDER.test(b || "");
/** last freight train of a loco was a transfer run at the border  @param {string} id */
const lastWasShuttle = id => {
  const l = S.lastFreight.get(id);
  return l ? isShuttle(l.freightOrigin, l.freightDest) : isShuttle(.../** @type {[string, string]} */ ((S.own.get(id)?.letzte_strecke || "").split(" → ")));
};
/** group of a vehicle: freight train, passenger train, border shuttle, freight loco without a train number
 *  (active = it moved in the last 6 hours, idle = standing longer; abroad the feed often has no train), other  @param {any} v */
const groupOf = v => isPassengerStock(v.id) ? (v.kind === "loco" ? "other" : "passenger") :      // empty runs of railcars are type T too
  v.kind === "freight" ? (isShuttle(v.origin, v.dest) ? "shuttle" : "freight") : v.kind === "passenger" ? "passenger" :
  !S.freightIds.has(v.id) ? "other" : lastWasShuttle(v.id) ? "shuttle" : v.moving || v.moved ? "active" : "idle";
/** model name by series (first 8 digits), own list first  @param {string} id */
const modelOf = id => S.own.get(id)?.loktyp || S.types.series[id.slice(0, 8)]?.model || kindOf(id);
/** picture: special livery of this vehicle > its series > none  @param {string} id */
const imgOf = id => { const i = S.types.evn[id] ?? S.types.series[id.slice(0, 8)]?.icon; return i ? `icons/${i}.webp` : null; };
/** @param {any} v */
const routeOf = v => v.origin || v.dest ? `${v.origin || "?"} → ${v.dest || "?"}` : "";
/** @param {any} v */
const titleOf = v => v.number ? `${v.type === "T" ? "Freight" : v.type === "S" ? "Passenger" : "Train"} ${v.number}` : "No train";
/** @param {any} v */
const searchText = v => `${v.number || ""} ${v.id} ${fmtEvn(v.id)} ${shortNo(v.id)} ${v.origin || ""} ${v.dest || ""} ${S.own.get(v.id)?.beschreibung || ""} ${modelOf(v.id)}`.toLowerCase();
/** on the map (border shuttles: with a train always, without one like the idle locos)  @param {any} v */
const isOn = v => { const g = groupOf(v); return g === "shuttle" ? v.kind === "freight" || S.on.idle || S.on.shuttle : S.on[g]; };
/** the vehicles at the shown moment: that of the slider of the opened vehicle, else that of the time bar */
const shown = () => S.past ? S.past.vehicles : S.vehicles;
const visible = () => shown().filter(v => (isOn(v) || v.id === S.sel) && (!S.q || searchText(v).includes(S.q)));

// ---------------------------------------------------------------- map
const map = await createMap({ container: "map", center: cfg.center, zoom: cfg.zoom, ormStyleUrl: API + "ormstyle.json",
  base: "osm", osmLook: "black", zoomButtons: false, railMute: 0.45, railDetailZoom: 13, viewStore: st,
  attribution: 'Data: <a href="https://holavonat.is/" target="_blank" rel="noopener">holavonat.is</a> · Pictures: ' +
    '<a href="https://realtimenext.hu/" target="_blank" rel="noopener">realtimenext.hu</a>' });
bindMenu(map, { collapsed: true });
// railway lines button (shows the current mode, a click changes it): a map control, so it always sits right above the (i) of the attribution
const rails = document.createElement("div");
rails.id = "rails"; rails.className = "maplibregl-ctrl";
railSwitcher(map, rails, st, { modes: { usage: "Infrastructure", voltage_frequency: "Electrification" }, toggle: true });
map.addControl({ onAdd: () => rails, onRemove: () => rails.remove() }, "bottom-right");
const loc = initLocation(map, st);       // above the railway lines button
initWebcams(map);
const vehicles = iconLayer(map, {
  px: [46, 80], accent: SELECTED, pulse: true,
  onClick: key => select(key),
  tooltip: p => tipLines(p.title, p.route, p.sub),
});
const bar = new Trackbar({
  layer: trackLayer(map, { beforeId: vehicles.firstLayer, hm: T.hm, accent: SELECTED, pulse: true }), time: T, store: st,
  fetch: async (id, from, to) => {
    const d = await api(`api/vehicle?id=${id}&from=${from}&to=${to}`);
    if (id === S.sel) { S.info = d.info; renderDetail(); }
    return d;
  },
  days: async id => [...new Set((await api(`api/days?id=${id}`)).buckets.flatMap((/** @type {number} */ t) => [T.isoDay(t), T.isoDay(t + 21599)]))],
  ranges: [[1, "24h"], [3, "3d"], [7, "7d"], [14, "14d"]],      // one single train: the chips above the bar
  online: id => S.vehicles.some(v => v.id === id),
  runLabel: r => ({ name: r.number || "?", text: routeOf(r), color: r.type === "T" ? COLORS.freight : r.type === "S" ? COLORS.passenger : undefined }),
  fit: coords => fitVisible(map, coords, { maxZoom: 13, gap: 55 }),
  onLive: live => {
    if (live && S.sel && tb.mode !== "live") tb.goLive();
  },
  moment: () => S.live ? null : S.ts,
  onOthers: () => applyOthers(),
  onMove: () => { renderDetail(); followSlider(); },
  onWindow: (day, range) => { tb.setHashParam("day", day); tb.setHashParam("days", range === 1 ? null : range); },
});

/** Slider at another time than the map: the other vehicles follow it, or are hidden (settings). */
function applyOthers() {
  const same = bar.others, follow = st.get("pastOthers", true);
  S.past = same || !follow ? null : { ts: null, vehicles: bar.ts ? S.vehicles : [] };
  vehicles.show(same || follow);
  render();
  followSlider();
}

/** Load all vehicles for the moment of the slider: one request at a time, always for the newest position. */
let following = false;
async function followSlider() {
  if (following) return;
  following = true;
  try {
    while (S.past && bar.ts && bar.ts !== S.past.ts) {
      const ts = bar.ts;
      /** @type {any[]} */
      let list = [];
      try { list = (await api(`api/state?ts=${ts}`)).trains; } catch (e) { console.warn("vehicles of that moment not loaded", e); }
      if (!S.past) break;                        // live again in the meantime
      S.past = { ts, vehicles: list };
      render();
      await new Promise(r => setTimeout(r, bar.playing ? 1000 : 120));
    }
  } finally { following = false; }
}

// ---------------------------------------------------------------- side list
const list = sideList({
  keyOf: v => v.id,
  rowHtml: v => {
    const g = groupOf(v), own = S.own.get(v.id);
    return `<b style="color:${COLORS[g]}">${v.number ? esc(titleOf(v)) : esc(shortNo(v.id))}</b>
      ${v.delay != null ? `<span class="small ${delayCls(v.delay)}" style="float:right">${fmtDelay(v.delay)}</span>` : ""}<br>
      ${routeOf(v) ? `${esc(routeOf(v))}<br>` : ""}
      <span class="muted">${esc(shortNo(v.id))} · ${esc(modelOf(v.id))}${own?.beschreibung ? ` · ${esc(own.beschreibung)}` : ""}</span>`;
  },
  onPick: k => select(k, { fit: true }),
  onSearch: q => { S.q = q.trim().toLowerCase(); render(); },
  empty: "Nothing here – switch on more vehicles above.",
});
/** list order: freight trains, active and idle freight locos, passenger, other; inside by number */
const ORDER = { freight: 0, active: 1, idle: 2, passenger: 3, shuttle: 4, other: 5 };
const listSort = (/** @type {any} */ a, /** @type {any} */ b) => ORDER[groupOf(a)] - ORDER[groupOf(b)] ||
  (+(a.number || 1e9) - +(b.number || 1e9)) || a.id.localeCompare(b.id);

// ---------------------------------------------------------------- detail
const detail = new Detail({
  onClose: () => {
    S.sel = S.info = null;
    bar.close();
    tb.keysOff = false;
    for (const k of ["loco", "day", "days"]) tb.setHashParam(k, null);
    tb.syncHash();
    render();
  },
});

/**
 * Open a vehicle: panel + its own time bar with the last 24 h.
 * @param {string} key @param {{day?: string|null, range?: number, fit?: boolean}} [o]
 */
function select(key, o = {}) {
  const at = o.day ? null : S.past ? bar.ts : S.live ? null : S.ts;      // in the past: stay at that moment
  S.sel = key; S.info = null;
  tb.stopPlay(); tb.keysOff = true;
  renderDetail();
  tb.setHashParam("loco", key);                // after renderDetail: opening adds the history entry for the back button
  render();
  return bar.open(key, { range: o.range, fit: o.fit, img: imgOf(key), day: at ? T.isoDay(at) : o.day, at });
}

/** the live position of the selected vehicle goes on its track without a request */
function pushLive() {
  const v = S.live && S.sel ? S.vehicles.find(x => x.id === S.sel) : null;
  if (!v || !S.ts) return;
  const known = Object.keys(bar.runs).find(k => bar.runs[k].trainId === v.trainId);
  const run = v.trainId ? (known ? +known || known : `live ${v.trainId}`) : null;
  bar.push(S.sel, [S.ts, v.lat, v.lon, v.bearing, v.moving ? 1 : 0, run, v.delay],
    run && !known ? { [run]: { trainId: v.trainId, number: v.number, type: v.type, origin: v.origin, dest: v.dest } } : {});
}
setInterval(() => { if (S.sel && S.live && !S.paused && !document.hidden) bar.load({ keep: true }); }, 10 * 60000);   // old end of the window moves on

let detailHtml = "";
function renderDetail() {
  if (!S.sel) return;
  const id = S.sel, own = S.own.get(id), info = S.info;
  // what the slider shows: now, or the train of that moment
  const now = S.live ? S.vehicles.find(x => x.id === id) : null, p = bar.key === id ? bar.points[bar.cur] : null;
  const v = bar.live || !p ? now : { ...(bar.runs[p[5]] || {}), moving: !!p[4], delay: p[6] };
  const last = info?.freightTs && !isPassengerStock(id) ? `<b>Last freight</b><span>${esc(info.freightNumber || "?")} <span class="muted">${T.smartHm(info.freightTs, Date.now() / 1000)}</span><br>
      ${esc(routeOf({ origin: info.freightOrigin, dest: info.freightDest }))}</span>` : own?.letzter_gueterzug ?
    `<b>Last freight</b><span>${esc(own.letzter_gueterzug)} <span class="muted">${esc(own.zuletzt_gueterzug || "")}</span><br>${esc(own.letzte_strecke || "")}</span>` : "";
  const img = imgOf(id);
  const html = `<div class="head">${img ? `<img src="${img}" alt="">` : ""}<div>
      <div class="title">${v ? esc(titleOf(v)) : "Not in the feed"}</div>
      <div class="route">${v && routeOf(v) ? esc(routeOf(v)) : esc(shortNo(id))}</div></div></div>
    <div class="kv"><b>Loco</b><span>${esc(fmtEvn(id))} <span class="muted">${esc(countryOf(id))}</span></span>
      <b>Type</b><span>${esc(modelOf(id) || "–")}</span>
      ${v ? `<b>Status</b><span>${v.moving ? "moving" : "standing"}${v.delay != null ? ` · <span class="${delayCls(v.delay)}">${fmtDelay(v.delay)}</span>` : ""}</span>` : ""}
      ${v?.type === "T" ? "" : last}
      ${(now && groupOf(now) === "shuttle") || (!now && lastWasShuttle(id)) ? `<b>Group</b><span class="muted">Záhony–Csop shuttle</span>` : ""}
      ${own?.beschreibung || own?.notiz ? `<b>Note</b><span>${esc([own.beschreibung, own.notiz].filter(Boolean).join(" · "))}</span>` : ""}
      <b>Photos</b><span><a href="${photosUrl(id)}" target="_blank" rel="noopener">bahnbilder.de ↗</a></span></div>
`;
  // only when something changed: the slider calls this for every position
  if (!detail.isOpen) detail.open(html); else if (html !== detailHtml) detail.update(html);
  detailHtml = html;
}

// ---------------------------------------------------------------- loco table
const locoPanel = /** @type {HTMLElement} */ ($("locos"));
let locoSort = st.get("locoSort", "last");
function locoRows() {
  const byId = new Map(S.locos.map(l => [l.id, l]));
  const ids = new Set([...byId.keys(), ...S.own.keys()]);
  const nowById = new Map(S.vehicles.map(v => [v.id, v]));
  return [...ids].map(id => {
    const l = byId.get(id), o = S.own.get(id), v = nowById.get(id);
    const lastTs = l?.freightTs || (o?.zuletzt_gueterzug ? T.midnight(o.zuletzt_gueterzug) + 43200 : 0);
    return { id, l, o, v, lastTs, shuttle: v ? groupOf(v) === "shuttle" : lastWasShuttle(id),
      type: modelOf(id), desc: o?.beschreibung || "",
      train: l?.freightNumber || o?.letzter_gueterzug || "",
      route: l ? [l.freightOrigin, l.freightDest].filter(Boolean).join(" → ") : o?.letzte_strecke || "",
      runs: l?.freightRuns || 0,
      now: v ? (v.number ? `${v.type || ""} ${v.number}` : v.moving ? "moving, no train" : "standing") : "not in feed" };
  });
}
function renderLocos() {
  if (locoPanel.hidden) return;
  const f = (/** @type {HTMLInputElement} */ ($("locoFilter")).value || "").toLowerCase();
  const all = locoRows(), hide = !f && !S.on.shuttle;      // a search finds the border shuttles too
  let rows = all.filter(r => !(hide && r.shuttle) && (!f || `${r.id} ${fmtEvn(r.id)} ${r.type} ${r.desc} ${r.train} ${r.route} ${r.now}`.toLowerCase().includes(f)));
  const cmp = { last: (a, b) => b.lastTs - a.lastTs, evn: (a, b) => a.id.localeCompare(b.id), runs: (a, b) => b.runs - a.runs,
    type: (a, b) => a.type.localeCompare(b.type) || b.lastTs - a.lastTs }[locoSort] || (() => 0);
  rows = rows.sort(cmp);
  const th = (k, t) => `<th data-sort="${k}" class="${locoSort === k ? "on" : ""}">${t}</th>`;
  $("locoTable").innerHTML = `<table><tr>${th("evn", "Vehicle")}${th("type", "Type")}<th>Description</th><th>Last freight train</th>
    ${th("last", "When")}${th("runs", "Runs")}<th>Now</th></tr>${rows.map(r => `<tr data-id="${r.id}">
    <td class="nowrap"><b>${esc(fmtEvn(r.id))}</b></td><td>${esc(r.type)}</td><td>${esc(r.desc)}</td>
    <td>${esc(r.train)} <span class="muted">${esc(r.route)}</span></td>
    <td class="nowrap muted">${r.l?.freightTs ? T.dayHm(r.lastTs) : r.lastTs ? T.dayLabel(T.isoDay(r.lastTs)) : ""}</td><td>${r.runs || ""}</td>
    <td class="${r.v ? (r.v.kind === "freight" ? "fr" : "") : "muted"}">${esc(r.now)}</td></tr>`).join("")}</table>`;
  const hidden = hide ? all.filter(r => r.shuttle).length : 0;
  $("locoCount").textContent = `${rows.length} locos${hidden ? ` · ${hidden} Záhony–Csop hidden` : ""}`;
}
/** @param {boolean} [show] */
function toggleLocos(show = locoPanel.hidden === true) {
  locoPanel.hidden = !show;
  $("locoBtn").classList.toggle("on", show);
  if (show) { refreshLocos(); renderLocos(); }
}
$("locoBtn").addEventListener("click", () => toggleLocos());
$("locoClose").addEventListener("click", () => toggleLocos(false));
$("locoFilter").addEventListener("input", renderLocos);
$("locoTable").addEventListener("click", e => {
  const el = /** @type {HTMLElement} */ (e.target);
  const s = el.closest("th[data-sort]");
  if (s) { locoSort = s.getAttribute("data-sort") || "last"; st.set("locoSort", locoSort); return renderLocos(); }
  const tr = el.closest("tr[data-id]");
  if (tr) { toggleLocos(false); select(tr.getAttribute("data-id") || "", { fit: true }); }
});
$("locoExport").addEventListener("click", () => {
  const rows = locoRows().sort((a, b) => b.lastTs - a.lastTs);
  const csv = toCsv([["EVN", "Type", "Description", "Last freight train", "Route", "Last freight (local)", "Freight runs", "Now", "Note"],
    ...rows.map(r => [fmtEvn(r.id), r.type, r.desc, r.train, r.route, r.l?.freightTs ? T.dayHm(r.lastTs) : r.o?.zuletzt_gueterzug || "", r.runs, r.now, r.o?.notiz || ""])]);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `holateher-locos-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
});
onEsc(() => { if (locoPanel.hidden) return false; toggleLocos(false); return true; }, 25);

let locosAt = 0;
async function refreshLocos() {
  if (Date.now() - locosAt < 60000) return;
  locosAt = Date.now();
  try {
    S.locos = (await api("api/locos")).locos.filter((/** @type {any} */ l) => !isPassengerStock(l.id));
    S.lastFreight = new Map(S.locos.map(l => [l.id, l]));
    S.freightIds = new Set([...S.locos.map(l => l.id), ...S.own.keys()]);
    render(); renderLocos();
  } catch (e) { console.warn("locos not loaded", e); locosAt = 0; }
}

// ---------------------------------------------------------------- render
function render() {
  const vis = visible();
  // in the past the marker of the track stands for the opened vehicle
  vehicles.set(vis.filter(v => !S.past || v.id !== S.sel).map(v => {
    const g = groupOf(v), own = S.own.get(v.id), look = LOOK[g];
    return { key: v.id, lat: v.lat, lon: v.lon, img: imgOf(v.id), label: v.number || shortNo(v.id), smoke: isDiesel(v.id), ...look,
      beam: v.moving ? v.bearing : null,                 // freight trains: light to the front while moving, glow while standing
      ...(v.id === S.sel ? { opacity: 1, scale: Math.max(look.scale, 0.8) } : {}),
      props: { title: v.number ? titleOf(v) : shortNo(v.id), route: routeOf(v),
        sub: [modelOf(v.id), own?.beschreibung, v.delay != null ? fmtDelay(v.delay) : "", v.moving ? "moving" : "standing"].filter(Boolean).join(" · ") } };
  }));
  vehicles.select(S.sel);
  list.render(vis.filter(v => S.on.shuttle || S.q || groupOf(v) !== "shuttle").sort(listSort));
  list.select(S.sel);
  /** @type {Record<string, number>} */
  const counts = {};
  for (const v of shown()) counts[groupOf(v)] = (counts[groupOf(v)] || 0) + 1;
  S.freightN = counts.freight || 0;
  const chips = [...SWITCHES, SHUTTLE].map(g => ({ key: g.key, label: `${g.label} ${counts[g.key] || 0}`, on: S.on[g.key], title: g.title }));
  const toggle = (/** @type {string} */ k) => { S.on[k] = !S.on[k]; st.set("show-" + k, S.on[k]); render(); renderLocos(); };
  renderChips($("chips"), chips.filter(c => c.key === "idle" || c.key === "passenger"), toggle);
  renderChips($("moreChips"), chips.filter(c => c.key === "shuttle" || c.key === "other"), toggle);
  renderStatus();
}
function renderStatus() {
  if (S.error) return setStatus(`<span class="vlate">${esc(S.error)}</span> · retrying`, S.live);
  if (S.past?.ts) { $("status").classList.remove("paused"); return setStatus(`History · ${T.dayHm(S.past.ts)}`, false); }
  if (S.live && S.paused) { setStatus("Paused (no activity) · move the mouse or tap to resume", true); $("status").classList.add("paused"); return; }
  $("status").classList.remove("paused");
  if (!S.live) return setStatus(S.ts ? `History · ${T.dayHm(S.ts)}` : "History · no data for this day", false);
  const age = S.ts ? Date.now() / 1000 - S.ts : null;
  setStatus(`<b>${S.freightN}</b> freight train${S.freightN === 1 ? "" : "s"}` +
    (age != null && age > DATA_OLD_AFTER ? ` · <span class="warn">data ${Math.round(age / 60)} min old</span>` : ""));
}

// ---------------------------------------------------------------- time bar
const tb = new Timebar({
  el: $("timebar"), time: T, clientKey: cfg.name,
  liveRefreshMs: 15000,
  async load(ts) {
    const d = await api(`api/state${ts ? `?ts=${ts}` : ""}`);
    const changed = d.ts !== S.ts;
    S.vehicles = d.trains; S.ts = d.ts; S.poll = d.poll; S.live = ts == null; S.error = null;
    render();
    if (S.sel && changed) { pushLive(); renderDetail(); }
    if (S.live) refreshLocos();
    return d.ts;
  },
  snapshots: (from, to) => api(`api/snapshots?from=${from}&to=${to}`),
  heartbeat: { url: API + "api/heartbeat", onPoll: p => { S.poll = p; renderStatus(); } },
  onError: e => { S.error = e.message; renderStatus(); },
  onIdle: paused => { S.paused = paused; vehicles.animate(!paused); renderStatus(); },
  onEscape: () => detail.close(),
});
setInterval(() => { if (S.live && !S.paused) renderStatus(); }, 5000);
/** debug view: the opened vehicle, its slider and the points around it as they came */
function trackInfo() {
  if (!S.sel || bar.key !== S.sel) return [];
  const p = bar.points, i = bar.cur, hms = (/** @type {number} */ ts) => new Date(ts * 1000).toLocaleTimeString("en-GB", { timeZone: cfg.timezone });
  return ["", `Vehicle ${S.sel} · ${modelOf(S.sel)} · ${bar.live ? "live" : "past"} · window ${bar.day || "now"}, ${bar.range} d`,
    `Slider ${bar.ts ? `${T.dayHm(bar.ts)} (${bar.ts})` : "–"} · point ${i + 1} of ${p.length} · ${bar.t.speedAt[i] ?? "–"} km/h · others ${S.past ? `at ${S.past.ts}` : "same moment"}`,
    ...p.slice(Math.max(0, i - 2), i + 3).map(q => `${q === p[i] ? ">" : " "} ${hms(q[0])} ${q[1]}, ${q[2]} · ${q[3] ?? "–"}° · ${q[4] ? "moving" : "standing"} · run ${bar.runs[q[5]]?.number || "–"}`), ""];
}
initDebug({ map, timebar: tb, time: T, version: cfg.name,
  extra: () => [...trackInfo(), `Vehicles ${S.vehicles.length} (${visible().length} shown) · freight locos known ${S.freightIds.size} · selected ${S.sel || "–"}`,
    `Poller: ${S.poll?.polls ?? "?"} files · ${S.poll?.requests ?? "?"} requests · median delay ${S.poll?.delayMedian ?? "?"} s · ${S.poll?.lastInfo || ""}`] });

// ---------------------------------------------------------------- header: clock, menu (phone), links
function tick() {
  $("clock").textContent = new Date().toLocaleTimeString("en-GB", { timeZone: cfg.timezone });
  setTimeout(tick, 1005 - Date.now() % 1000);
}
tick();
let clicks = 0, clickAt = 0;
$("clock").addEventListener("click", () => {
  clicks = Date.now() - clickAt < 1500 ? clicks + 1 : 1; clickAt = Date.now();
  if (clicks >= 7) { clicks = 0; window.open("https://server.properties/", "_blank", "noopener"); }
});
const openTools = (/** @type {boolean} */ on) => { document.body.classList.toggle("tools-open", on); $("toolsBtn").setAttribute("aria-expanded", String(on)); };
const toolsOpen = () => document.body.classList.contains("tools-open");
$("toolsBtn").addEventListener("click", () => openTools(!toolsOpen()));
$("tools").addEventListener("click", e => { if (/** @type {HTMLElement} */ (e.target).closest("button")) openTools(false); });
map.on("click", () => openTools(false));
onEsc(() => { if (!toolsOpen()) return false; openTools(false); return true; }, 28);
// settings
const openSettings = (/** @type {boolean} */ on) => { $("settings").hidden = !on; $("setBtn").setAttribute("aria-expanded", String(on)); $("setBtn").classList.toggle("on", on); };
$("setBtn").addEventListener("click", () => openSettings(!!$("settings").hidden));
addEventListener("pointerdown", e => { if (!$("settings").hidden && !/** @type {HTMLElement} */ (e.target).closest("#settings, #setBtn")) openSettings(false); });
// a focused switch counts as typing for onEsc
$("settings").addEventListener("keydown", e => { if (e.key === "Escape") { e.stopPropagation(); openSettings(false); $("setBtn").focus(); } });
onEsc(() => { if ($("settings").hidden) return false; openSettings(false); return true; }, 29);
const setOthers = /** @type {HTMLInputElement} */ ($("setOthers")), setLoc = /** @type {HTMLInputElement} */ ($("setLoc"));
setOthers.checked = st.get("pastOthers", true);
setOthers.addEventListener("change", () => { st.set("pastOthers", setOthers.checked); applyOthers(); });
$("setLocRow").hidden = !loc.available;
setLoc.checked = loc.on;
setLoc.addEventListener("change", () => loc.toggle(setLoc.checked));
loc.onChange = on => { setLoc.checked = on; };
// MapLibre zoom n shows the same scale as zoom n + 1 of the 256 px tile maps
const view = () => { const c = map.getCenter(); return { lat: c.lat.toFixed(5), lon: c.lng.toFixed(5), z: Math.round(map.getZoom() + 1) }; };
$("googleBtn").addEventListener("click", () => { const p = view(); window.open(`https://www.google.com/maps/@${p.lat},${p.lon},${p.z}z`, "_blank", "noopener"); });
$("earthBtn").addEventListener("click", () => {
  // Earth wants the camera distance: height of the visible map in metres, seen with a field of view of 35 degrees.
  // It counts from sea level: 150 m is the usual ground height in Hungary, the minimum keeps the camera above ground
  const p = view(), metres = map.getContainer().clientHeight * 78271.517 * Math.cos(+p.lat * Math.PI / 180) / 2 ** map.getZoom();
  window.open(`https://earth.google.com/web/@${p.lat},${p.lon},150a,${Math.max(400, Math.round(metres / (2 * Math.tan(17.5 * Math.PI / 180))))}d,35y,0h,0t,0r`, "_blank", "noopener");
});
$("ormBtn").addEventListener("click", () => { const p = view(); window.open(`https://openrailwaymap.app/#view=${p.z - 1}/${p.lat}/${p.lon}`, "_blank", "noopener"); });

// own loco list (editable in the repository: web/public/data/loks.csv)
try {
  const r = await fetch("data/loks.csv", { cache: "no-cache" });
  if (r.ok) for (const row of parseCsv(await r.text())) if (/^\d{12}$/.test(row.evn)) S.own.set(row.evn, row);
} catch (e) { console.warn("loks.csv not loaded", e); }
S.freightIds = new Set(S.own.keys());
// model names and pictures by series (tools/build-icons.py)
try { S.types = await getJSON("data/vehicles.json"); } catch (e) { console.warn("vehicles.json not loaded", e); }

try { await tb.start(); } catch (e) { S.error = e.message; }
// On GitHub Pages the API is cross-origin. Devices inside the Tailscale network resolve the Funnel host to a
// private address, and Chrome blocks public pages from reaching private addresses: open the Pi's own page there.
if (API && S.ts == null && /network error/.test(S.error || "")) location.replace(API + location.search + location.hash);
if (S.sel) {
  const day = (param("day") || param("date") || "").replace(/^(\d{4})(\d\d)(\d\d)$/, "$1-$2-$3");
  select(S.sel, { fit: true, range: param("days") ? +param("days") : 1, day: /^\d{4}-\d\d-\d\d$/.test(day) ? day : null });
}
/** @type {any} */ (window).__map = map;
/** @type {any} */ (window).__tb = tb;
/** @type {any} */ (window).__S = S;
/** @type {any} */ (window).__bar = bar;
/** @type {any} */ (window).__railmapReady = true;
