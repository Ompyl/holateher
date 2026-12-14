// holateher – freight trains in Hungary, with every position recorded since 2026-12-15.
// Data: emig feed of holavonat.is, recorded by server/server.py (see server/emig.py and server/store.py).
// The same build runs on the Pi (relative API URLs) and on GitHub Pages (API through the Tailscale Funnel).
import "maplibre-gl/dist/maplibre-gl.css";  // first: kit.css overrides parts of it
import "./kit/kit.css";
import "./app.css";
import { $, esc, storage, getJSON, timeIn, delayCls, fmtDelay, onEsc } from "./kit/util.js";
import { createMap, railSwitcher, fitVisible } from "./kit/basemap.js";
import { Timebar } from "./kit/timebar.js";
import { Detail, sideList, setStatus, setBrand, bindMenu, renderChips } from "./kit/panels.js";
import { trainLayer, lineLayer, tipLines } from "./kit/trains.js";
import { initDebug } from "./kit/debug.js";
import { fmtEvn, shortNo, kindOf, countryOf, isLoco, photosUrl, googleUrl, ormUrl, parseCsv, toCsv } from "./evn.js";

const cfg = __APP__;
const T = timeIn(cfg.timezone);
const st = storage(cfg.name);
// GitHub Pages has no server of its own: the API comes from the Pi through the Funnel (CORS allowed there)
const API = location.hostname.endsWith("github.io") ? "https://spi.tail1bef37.ts.net/holateher/" : "";
const api = (/** @type {string} */ p) => getJSON(API + p);
const DATA_OLD_AFTER = 5 * 60;   // live data older than this: warning in the status line (poller stuck / feed down)
const RANGES = [1, 3, 7, 14];    // days of track shown for the selected vehicle
const GAP_S = 20 * 60;           // no row for this long inside a track = gap (vehicle left the feed)

const COLORS = { freight: "#ff8c1a", flok: "#e0b84a", passenger: "#4fc3f7", other: "#8a979d" };
const GROUPS = [
  { key: "freight", label: "Freight", title: "Trains of type T (freight)", def: true },
  { key: "flok", label: "Freight locos", title: "Locos that ran a freight train since the recording started, or are in the own loco list, now without a freight train", def: true },
  { key: "passenger", label: "Passenger", title: "Passenger trains (type S)", def: false },
  { key: "other", label: "Other vehicles", title: "Every other vehicle with GPS (no train, never seen on a freight train)", def: false },
];

setBrand(cfg.brand || cfg.name, cfg.title);

// ---------------------------------------------------------------- state
const q0 = new URLSearchParams(location.search);
const h0 = new URLSearchParams(location.hash.slice(1));
const S = {
  vehicles: /** @type {any[]} */ ([]), poll: /** @type {any} */ (null), ts: /** @type {number|null} */ (null),
  live: true, paused: false, error: /** @type {string|null} */ (null),
  sel: h0.get("loco") || q0.get("loco") || null,
  selData: /** @type {any} */ (null),
  range: RANGES.includes(+(q0.get("days") || h0.get("days") || 0)) ? +(q0.get("days") || h0.get("days")) : st.get("range", 1),
  on: /** @type {Record<string, boolean>} */ (Object.fromEntries(GROUPS.map(g => [g.key, st.get("on-" + g.key, g.def)]))),
  q: "",
  freightIds: /** @type {Set<string>} */ (new Set()),       // ran a freight train (server) or in loks.csv
  locos: /** @type {any[]} */ ([]),                          // api/locos
  own: /** @type {Map<string, Record<string, string>>} */ (new Map()),  // loks.csv by EVN
};

/** group of a vehicle: freight train, freight loco without a freight train, passenger train, other  @param {any} v */
const groupOf = v => v.kind === "freight" ? "freight" : S.freightIds.has(v.id) ? "flok" :
  v.kind === "passenger" ? "passenger" : "other";
/** @param {any} v */
const labelOf = v => v.number ? (v.kind === "freight" ? v.number : `${v.number}`) : shortNo(v.id);
/** @param {any} v */
const searchText = v => `${v.number || ""} ${v.id} ${fmtEvn(v.id)} ${shortNo(v.id)} ${v.origin || ""} ${v.dest || ""} ${S.own.get(v.id)?.beschreibung || ""} ${S.own.get(v.id)?.loktyp || ""}`.toLowerCase();
const visible = () => S.vehicles.filter(v => (S.on[groupOf(v)] || v.id === S.sel) && (!S.q || searchText(v).includes(S.q)));

// ---------------------------------------------------------------- map
const map = await createMap({ container: "map", center: cfg.center, zoom: cfg.zoom, ormStyleUrl: API + "ormstyle.json",
  attribution: 'Data: <a href="https://holavonat.is/" target="_blank" rel="noopener">holavonat.is</a>' });
railSwitcher(map, $("railCtl"), st);
bindMenu(map);
const track = lineLayer(map, { id: "track" });
const trains = trainLayer(map, {
  onClick: key => select(key, false),
  tooltip: p => tipLines(p.label, p.route, p.evn, p.own),
});

// ---------------------------------------------------------------- side list
const list = sideList({
  keyOf: v => v.id,
  rowHtml: v => {
    const g = groupOf(v), own = S.own.get(v.id);
    return `<b style="color:${COLORS[g]}">${v.moving ? "▲" : "●"}</b> <b>${v.number ? `${esc(v.type || "")} ${esc(v.number)}` : esc(shortNo(v.id))}</b>
      ${v.delay != null ? `<span class="small ${delayCls(v.delay)}" style="float:right">${fmtDelay(v.delay)}</span>` : ""}<br>
      ${v.origin || v.dest ? `${esc(v.origin || "?")} → ${esc(v.dest || "?")}<br>` : ""}
      <span class="muted">${esc(fmtEvn(v.id))}${own?.loktyp ? ` · ${esc(own.loktyp)}` : ""}${own?.beschreibung ? ` · ${esc(own.beschreibung)}` : ""}</span>`;
  },
  onPick: k => select(k, true),
  onSearch: q => { S.q = q.trim().toLowerCase(); render(); },
  empty: "Nothing here – switch on more groups above.",
});
/** list order: freight trains, then freight locos, passenger, other; inside by number */
const ORDER = { freight: 0, flok: 1, passenger: 2, other: 3 };
const listSort = (/** @type {any} */ a, /** @type {any} */ b) => ORDER[groupOf(a)] - ORDER[groupOf(b)] ||
  (+(a.number || 1e9) - +(b.number || 1e9)) || a.id.localeCompare(b.id);

// ---------------------------------------------------------------- detail
const detail = new Detail({
  onClose: () => {
    S.sel = S.selData = null;
    tb.setHashParam("loco", null); tb.syncHash();
    track.set([]); render();
  },
  onClick: e => {
    const el = /** @type {HTMLElement} */ (e.target);
    const tr = el.closest("tr.jump");
    if (tr) { tb.stopPlay(); tb.goTo(+(tr.getAttribute("data-ts") || 0)); return; }
    const r = el.closest("[data-range]");
    if (r) { S.range = +(r.getAttribute("data-range") || 1); st.set("range", S.range); loadTrack(true); renderDetail(); }
  },
});

let trackTimer = 0, trackSeq = 0;
/** @param {string} key @param {boolean} fly */
function select(key, fly) {
  const changed = S.sel !== key;
  S.sel = key;
  if (changed) { S.selData = null; track.set([]); }
  tb.setHashParam("loco", key);
  render();
  renderDetail();
  loadTrack(fly);
}

/** load the track of the selected vehicle for [ts - range, ts] (debounced while the slider moves) @param {boolean} fly */
function loadTrack(fly = false) {
  clearTimeout(trackTimer);
  const key = S.sel, seq = ++trackSeq;
  if (!key) return;
  trackTimer = setTimeout(async () => {
    const to = S.ts || Math.floor(Date.now() / 1000);
    try {
      const d = await api(`api/vehicle?id=${encodeURIComponent(key)}&from=${to - S.range * 86400}&to=${to}`);
      if (seq !== trackSeq) return;
      S.selData = d;
    } catch (err) {
      if (seq !== trackSeq) return;
      S.selData = { error: err.message };
    }
    drawTrack();
    renderDetail();
    if (fly) {
      const v = S.vehicles.find(x => x.id === key);
      const pts = (S.selData?.points || []).filter(p => p[1] != null && p[0] >= to - 86400).map(p => [p[2], p[1]]);
      if (v) pts.push([v.lon, v.lat]);
      if (pts.length) fitVisible(map, pts, { maxZoom: 11 });
    }
  }, S.selData ? 250 : 0);
}

/** km/h between two points [ts, lat, lon] @param {any[]} a @param {any[]} b */
function speed(a, b) {
  const dy = (b[1] - a[1]) * 111.32, dx = (b[2] - a[2]) * 111.32 * Math.cos(a[1] * Math.PI / 180);
  const dt = b[0] - a[0];
  return dt > 0 ? Math.hypot(dx, dy) / (dt / 3600) : 0;
}
const SPEEDS = [[5, "#7d8a90"], [40, "#ff5252"], [70, "#ffb300"], [100, "#9ccc65"], [1e9, "#26c6da"]];
/** @param {number} kmh */
const speedColor = kmh => /** @type {string} */ (SPEEDS.find(s => kmh < +s[0])?.[1]);

/** track as LineStrings, one per run of points with the same speed colour; gaps split it */
function drawTrack() {
  const pts = (S.selData?.points || []);
  /** @type {any[]} */
  const feats = [];
  let cur = null, color = "";
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i];
    if (a[1] == null || b[1] == null || b[0] - a[0] > GAP_S) { cur = null; continue; }
    const c = speedColor(speed(a, b));
    if (!cur || c !== color) {
      cur = { type: "Feature", geometry: { type: "LineString", coordinates: [[a[2], a[1]]] }, properties: { key: "t" + i, color: c, width: 3.5 } };
      color = c;
      feats.push(cur);
    }
    cur.geometry.coordinates.push([b[2], b[1]]);
  }
  // from the last stored row to the vehicle's position now (the row before a long stand-still)
  const v = S.vehicles.find(x => x.id === S.sel), last = pts[pts.length - 1];
  if (v && last && last[1] != null) feats.push({ type: "Feature", geometry: { type: "LineString", coordinates: [[last[2], last[1]], [v.lon, v.lat]] },
    properties: { key: "now", color: "#7d8a90", width: 2, dashed: true } });
  track.set(feats);
}

/** consecutive points of the same run -> [{run, from, to}] (run null = without a train) */
function runsOf(pts) {
  /** @type {Array<{run: any, from: number, to: number}>} */
  const out = [];
  for (const p of pts) {
    if (p[1] == null) continue;
    const last = out[out.length - 1];
    if (last && last.run === p[5] && p[0] - last.to < 3 * 3600) last.to = p[0];
    else out.push({ run: p[5], from: p[0], to: p[0] });
  }
  return out;
}

function renderDetail() {
  if (!S.sel) return;
  const id = S.sel, v = S.vehicles.find(x => x.id === id), d = S.selData, info = d?.info, own = S.own.get(id);
  const g = v ? groupOf(v) : "other";
  const now = v ? `<div class="kv">
      <b>Now</b><span>${v.number ? `<b style="color:${COLORS[g]}">${esc(v.type === "T" ? "Freight" : v.type === "S" ? "Passenger" : "Train")} ${esc(v.number)}</b>
        ${v.origin || v.dest ? `· ${esc(v.origin || "?")} → ${esc(v.dest || "?")}` : ""}
        ${v.delay != null ? `<span class="${delayCls(v.delay)}">${fmtDelay(v.delay)}</span>` : ""}` : '<span class="muted">no train</span>'}</span>
      <b>State</b><span>${v.moving ? "moving" : "standing"}${v.since && S.live ? ` <span class="muted">· last change ${T.smartHm(v.since, S.ts)}</span>` : ""}</span>
      <b>Position</b><span><a href="${googleUrl(v.lat, v.lon)}" target="_blank" rel="noopener">Google Maps</a> ·
        <a href="${ormUrl(v.lat, v.lon)}" target="_blank" rel="noopener">OpenRailwayMap</a></span></div>`
    : `<div class="muted" style="margin-top:6px">Not in the feed at ${S.ts ? T.dayHm(S.ts) : "this moment"}.</div>`;
  const fr = info?.freightTs ? `<b>Last freight</b><span><b>${esc(info.freightNumber || "?")}</b>
      ${info.freightOrigin || info.freightDest ? `· ${esc(info.freightOrigin || "?")} → ${esc(info.freightDest || "?")}` : ""}
      <span class="muted">· ${T.smartHm(info.freightTs, S.ts)} · ${info.freightRuns}× freight since ${T.dayLabel(T.isoDay(info.firstSeen))}</span></span>`
    : own?.letzter_gueterzug ? `<b>Last freight</b><span>${esc(own.letzter_gueterzug)} · ${esc(own.letzte_strecke || "")}
      <span class="muted">· ${esc(own.zuletzt_gueterzug || "")} (own list)</span></span>` : "";
  const pts = d?.points || [];
  const runs = runsOf(pts).reverse();
  const rs = d?.runs || {};
  const runRows = runs.map(r => {
    const ri = rs[r.run];
    const name = ri ? `<b style="color:${ri.type === "T" ? COLORS.freight : COLORS.passenger}">${esc(ri.type || "")} ${esc(ri.number || "")}</b>
      <span class="muted">${ri.origin || ri.dest ? `${esc(ri.origin || "?")} → ${esc(ri.dest || "?")}` : ""}</span>` : '<span class="muted">no train</span>';
    return `<tr class="jump ${S.ts != null && S.ts >= r.from && S.ts <= r.to + 60 ? "now" : ""}" data-ts="${r.from}">
      <td>${name}</td><td class="muted nowrap">${T.smartHm(r.from, S.ts)} – ${T.hm(r.to)}</td></tr>`;
  }).join("");
  const html = `<div class="title">${esc(fmtEvn(id))}</div>
    <div class="muted">${esc([own?.loktyp || kindOf(id), countryOf(id)].filter(Boolean).join(" · "))}
      · <a href="${photosUrl(id)}" target="_blank" rel="noopener">photos</a></div>
    ${own?.beschreibung ? `<div>${esc(own.beschreibung)}</div>` : ""}
    ${now}
    ${fr ? `<div class="kv">${fr}</div>` : ""}
    ${own?.notiz ? `<div class="muted" style="margin-top:4px">${esc(own.notiz)}</div>` : ""}
    <div class="sub">Track <span class="seg ranges">${RANGES.map(r => `<button type="button" data-range="${r}" class="${r === S.range ? "on" : ""}">${r === 1 ? "24 h" : r + " days"}</button>`).join("")}</span></div>
    <div class="legend">${SPEEDS.map((s, i) => `<span><i style="background:${s[1]}"></i>${i === 0 ? "stand" : i === SPEEDS.length - 1 ? `>${SPEEDS[i - 1][0]}` : `<${s[0]}`}</span>`).join("")} km/h</div>
    ${!d ? '<div class="muted">loading…</div>' : d.error ? `<div class="vlate">${esc(d.error)}</div>` :
      !runs.length ? '<div class="muted">No positions in this time range.</div>' :
      `<table><tr><th>Train <span class="muted">(click: jump there)</span></th><th>Time</th></tr>${runRows}</table>`}`;
  if (detail.isOpen) detail.update(html); else detail.open(html);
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
    return { id, l, o, v, lastTs,
      type: o?.loktyp || kindOf(id), desc: o?.beschreibung || "",
      train: l?.freightNumber || o?.letzter_gueterzug || "",
      route: l ? [l.freightOrigin, l.freightDest].filter(Boolean).join(" → ") : o?.letzte_strecke || "",
      runs: l?.freightRuns || 0,
      now: v ? (v.number ? `${v.type || ""} ${v.number}` : v.moving ? "moving, no train" : "standing") : "not in feed" };
  });
}
function renderLocos() {
  if (locoPanel.hidden) return;
  const f = (/** @type {HTMLInputElement} */ ($("locoFilter")).value || "").toLowerCase();
  let rows = locoRows().filter(r => !f || `${r.id} ${fmtEvn(r.id)} ${r.type} ${r.desc} ${r.train} ${r.route} ${r.now}`.toLowerCase().includes(f));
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
  $("locoCount").textContent = `${rows.length} locos`;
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
  if (tr) { toggleLocos(false); select(tr.getAttribute("data-id") || "", true); }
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
    S.locos = (await api("api/locos")).locos;
    S.freightIds = new Set([...S.locos.map(l => l.id), ...S.own.keys()]);
    render(); renderLocos();
  } catch (e) { console.warn("locos not loaded", e); locosAt = 0; }
}

// ---------------------------------------------------------------- render
function render() {
  const vis = visible();
  trains.set(vis.map(v => {
    const g = groupOf(v), own = S.own.get(v.id);
    return { key: v.id, lat: v.lat, lon: v.lon, bearing: v.moving ? v.bearing : null, color: COLORS[g],
      label: labelOf(v), dim: g === "other" || (g === "flok" && !v.number && !v.moving),
      hi: g === "freight",
      props: { route: v.origin || v.dest ? `${v.origin || "?"} → ${v.dest || "?"}` : v.number ? "" : "no train",
        evn: fmtEvn(v.id) + (own?.loktyp ? ` · ${own.loktyp}` : ""), own: own?.beschreibung || "",
        label: v.number ? `${v.type === "T" ? "Freight" : v.type === "S" ? "Passenger" : "Train"} ${v.number}` : shortNo(v.id) } };
  }));
  trains.select(S.sel);
  list.render(vis.slice().sort(listSort));
  list.select(S.sel);
  /** @type {Record<string, number>} */
  const counts = {};
  for (const v of S.vehicles) counts[groupOf(v)] = (counts[groupOf(v)] || 0) + 1;
  renderChips($("chips"), GROUPS.map(g => ({ key: g.key, color: COLORS[g.key], label: `${g.label} ${counts[g.key] || 0}`,
    on: S.on[g.key], title: g.title })), k => { S.on[k] = !S.on[k]; st.set("on-" + k, S.on[k]); render(); });
  renderStatus();
}
function renderStatus() {
  if (S.error) return setStatus(`<span class="vlate">${esc(S.error)}</span> · retrying`, S.live);
  if (S.live && S.paused) { setStatus("Paused (no activity) · move the mouse or tap to resume", true); $("status").classList.add("paused"); return; }
  $("status").classList.remove("paused");
  if (!S.live) return setStatus(S.ts ? `History · ${T.dayHm(S.ts)}` : "History · no data for this day", false);
  const age = S.ts ? Date.now() / 1000 - S.ts : null;
  const old = age != null && age > DATA_OLD_AFTER;
  setStatus(`Live · ${T.hm(S.ts)}` +
    (age != null ? ` <span class="${old ? "warn" : "muted"}">(${age < 120 ? Math.round(age) + " s" : Math.round(age / 60) + " min"} ago)</span>` : "") +
    (S.poll?.lastError ? ` · <span class="vlate">${esc(S.poll.lastError)}</span>` : ""));
}

// ---------------------------------------------------------------- time bar
let lastTrackTs = 0;
const tb = new Timebar({
  el: $("timebar"), time: T, clientKey: cfg.name,
  liveRefreshMs: 15000,
  async load(ts) {
    const d = await api(`api/state${ts ? `?ts=${ts}` : ""}`);
    const changed = d.ts !== S.ts;
    S.vehicles = d.trains; S.ts = d.ts; S.poll = d.poll; S.live = ts == null; S.error = null;
    render();
    if (S.sel && changed) {
      renderDetail();
      // live: the track grows by one point per update; reload it at most every 2 min, the dashed end follows the train
      if (!S.live || d.ts - lastTrackTs > 120) { lastTrackTs = d.ts; loadTrack(false); } else drawTrack();
    }
    if (S.live) refreshLocos();
    return d.ts;
  },
  snapshots: (from, to) => api(`api/snapshots?from=${from}&to=${to}`),
  heartbeat: { url: API + "api/heartbeat", onPoll: p => { S.poll = p; renderStatus(); } },
  onError: e => { S.error = e.message; renderStatus(); },
  onIdle: paused => { S.paused = paused; renderStatus(); },
  onEscape: () => detail.close(),
});
setInterval(() => { if (S.live && !S.paused) renderStatus(); }, 5000);
initDebug({ map, timebar: tb, time: T, version: cfg.name,
  extra: () => [`Vehicles ${S.vehicles.length} (${visible().length} shown) · freight locos known ${S.freightIds.size} · selected ${S.sel || "–"}`,
    `Poller: ${S.poll?.polls ?? "?"} files · ${S.poll?.requests ?? "?"} requests · median delay ${S.poll?.delayMedian ?? "?"} s · ${S.poll?.lastInfo || ""}`] });

// own loco list (editable in the repository: web/public/data/loks.csv)
try {
  const r = await fetch("data/loks.csv", { cache: "no-cache" });
  if (r.ok) for (const row of parseCsv(await r.text())) if (/^\d{12}$/.test(row.evn)) S.own.set(row.evn, row);
} catch (e) { console.warn("loks.csv not loaded", e); }
S.freightIds = new Set(S.own.keys());

try { await tb.start(); } catch (e) { S.error = e.message; }
// On GitHub Pages the API is cross-origin. Devices inside the Tailscale network resolve the Funnel host to a
// private address, and Chrome blocks public pages from reaching private addresses: open the Pi's own page there.
if (API && S.ts == null && /network error/.test(S.error || "")) location.replace(API + location.search + location.hash);
if (S.sel) select(S.sel, true);
/** @type {any} */ (window).__map = map;
/** @type {any} */ (window).__tb = tb;
/** @type {any} */ (window).__S = S;
/** @type {any} */ (window).__railmapReady = true;
void isLoco;
