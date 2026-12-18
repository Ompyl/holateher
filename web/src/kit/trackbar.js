// Time bar of ONE vehicle (replaces the global time bar while a vehicle is selected): its track of the last 24 h / days,
// slider over its positions, playback, day picker, trains as chips. Draws through trackLayer (track.js).
//
//   const bar = new Trackbar({ el, layer, time, fetch: (key, from, to) => ..., ... });
//   bar.open(key, { day, range, at, fit });  bar.close();  bar.push(key, point);   // push: new live position, no request
//
// The window ends "now" (day = null) or at the end of an earlier day. range = days; 0 = the train running now.
// Keyboard while open: Space = play / pause, ← / → or , / . = one position, Ctrl+← / Ctrl+→ or A / D = day, Q / E = slower /
// faster, L = live, Esc = calendar, then onEscape of the app.
import { attachCalendar } from "./calendar.js";
import { $, esc, isTyping, onEsc } from "./util.js";
import { analyseTrack, durText } from "./track.js";

const SPEEDS = [1, 2, 4, 8, 16, 32, 64, 100];   // positions per second
const RANGES = [[0, "This train"], [1, "24 h"], [3, "3 days"], [7, "7 days"], [14, "14 days"]];
const MULTI_DAY_MIN_STOP_S = 600;               // 3 days and more: only longer stops

export class Trackbar {
  /**
   * @param {{el?: HTMLElement, layer: ReturnType<typeof import("./track.js").trackLayer>, time: ReturnType<typeof import("./util.js").timeIn>,
   *   fetch: (key: string, from: number, to: number) => Promise<{points: any[][], runs: Record<string, any>}>,
   *   days?: (key: string) => Promise<string[]>, store: {get: Function, set: Function},
   *   online?: (key: string) => boolean, runLabel: (run: any) => {name: string, text?: string, color?: string},
   *   fit: (coords: Array<[number, number]>) => void, onLive?: (live: boolean) => void,
   *   moment?: () => number|null, onOthers?: (show: boolean) => void, onMove?: (bar: Trackbar) => void,
   *   onWindow?: (day: string|null, range: number) => void, ranges?: Array<[number, string]>}} o
   *   points: [ts, lat, lon, bearing, moving, run, ...] (lat null = not in the feed); runs: run id -> anything for runLabel;
   *   days: ISO days with data; onLive(false): the slider shows the past (hide the live vehicles);
   *   moment: time of the vehicles the app shows on the map; onOthers(show): the slider is at that time (or live), so the
   *   other vehicles fit; false: slider moved away or playing (hide them, or load them for bar.ts in onMove);
   *   onWindow: day / range changed (put them into the address); ranges: [days, label] of the range buttons, 0 = this train
   */
  constructor(o) {
    this.o = o;
    this.el = o.el || $("trackbar");
    this.key = null; this.day = null; this.range = 1;
    this.points = []; this.runs = {}; this.t = analyseTrack([]); this.trains = []; this.days = [];
    this.cur = 0; this.live = true; this.playing = false; this.seq = 0;
    this.others = true; this.opening = false; this.openAt = /** @type {number|null} */ (null);
    this.speed = SPEEDS.includes(o.store.get("playSpeed", 8)) ? o.store.get("playSpeed", 8) : 8;
    this.render();
    this.bind();
  }

  render() {
    this.el.hidden = true;
    this.el.innerHTML = `<div class="row">
        <button class="play" type="button" title="Play / pause (Space)">▶</button>
        <div class="time"></div>
        <button class="live" type="button" title="Back to the live position (L)">Live</button>
        <input class="slider" type="range" min="0" max="0" value="0" aria-label="Position in time">
        <button class="speed" type="button" title="Playback speed (Q slower, E faster)"></button>
      </div>
      <div class="row">
        <div class="grp"><button class="prev" type="button" title="Previous day with data (A)">‹</button>
          <div class="daywrap"><button class="daybtn" type="button" title="Pick a day"></button><div class="cal panel"></div></div>
          <button class="next" type="button" title="Next day with data (D)">›</button></div>
        <div class="seg">${(this.o.ranges || RANGES).map(([n, l]) => `<button type="button" data-n="${n}">${l}</button>`).join("")}</div>
        <button class="fit" type="button" title="Show the whole track">Fit</button>
        <div class="info"></div>
      </div>
      <div class="runs"></div>`;
    const q = c => /** @type {HTMLElement} */ (this.el.querySelector("." + c));
    this.ui = { play: q("play"), time: q("time"), live: q("live"), slider: /** @type {HTMLInputElement} */ (q("slider")), speed: q("speed"),
                prev: q("prev"), next: q("next"), day: q("daybtn"), cal: q("cal"), seg: q("seg"), fit: q("fit"), info: q("info"), runs: q("runs") };
    this.ui.speed.textContent = `${this.speed}x`;
  }

  bind() {
    const u = this.ui, T = this.o.time;
    u.play.addEventListener("click", () => this.togglePlay());
    u.live.addEventListener("click", () => this.goLive());
    u.slider.addEventListener("input", () => { this.stop(); this.to(+u.slider.value); });
    u.speed.addEventListener("click", () => this.setSpeed(SPEEDS[(SPEEDS.indexOf(this.speed) + 1) % SPEEDS.length]));
    u.prev.addEventListener("click", () => this.stepDay(-1));
    u.next.addEventListener("click", () => this.stepDay(1));
    u.fit.addEventListener("click", () => this.o.fit(this.t.coords));
    u.seg.addEventListener("click", e => {
      const n = /** @type {HTMLElement} */ (e.target).closest("button")?.dataset.n;
      if (n == null || +n === this.range) return;
      this.range = +n;
      this.load({ fit: true });
    });
    u.runs.addEventListener("click", e => {
      const k = /** @type {HTMLElement} */ (e.target).closest("button")?.dataset.k;
      if (k == null) return;
      const r = this.trains[+k];
      this.stop(); this.to(r.i0);
      this.o.fit(this.t.coords.slice(r.i0, r.i1 + 1));
    });
    attachCalendar(u.day, u.cal, { current: () => this.day || T.today(), today: T.today, max: T.today,
      has: iso => iso === T.today() || !this.days.length || this.days.includes(iso), onPick: iso => this.pickDay(iso) });
    onEsc(() => {
      if (!u.cal.classList.contains("open")) return false;
      u.cal.classList.remove("open");
      return true;
    }, 30);
    addEventListener("keydown", e => {
      if (!this.key || isTyping(e) || e.altKey) return;
      const ctrl = e.ctrlKey || e.metaKey, k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      /** @type {Record<string, () => void>} */
      const plain = { " ": () => { if (!e.repeat) this.togglePlay(); }, ArrowLeft: () => this.step(-1), ArrowRight: () => this.step(1), ",": () => this.step(-1),
        ".": () => this.step(1), a: () => { if (!e.repeat) this.stepDay(-1); }, d: () => { if (!e.repeat) this.stepDay(1); },
        q: () => this.bumpSpeed(-1), e: () => this.bumpSpeed(1), l: () => this.goLive() };
      const act = ctrl ? { ArrowLeft: plain.a, ArrowRight: plain.d }[k] : plain[k];
      if (!act) return;
      e.preventDefault();
      act();
    });
    // a focused button must not be "clicked" by the Space that plays / pauses
    addEventListener("keyup", e => { if (this.key && e.code === "Space" && !isTyping(e)) e.preventDefault(); });
    // --dock-h: height for the layout (detail panel, zoom buttons)
    new ResizeObserver(() => document.body.style.setProperty("--dock-h", `${this.el.offsetHeight}px`)).observe(this.el);
  }

  // ------------------------------------------------------------ open / close
  /**
   * @param {string} key
   * @param {{day?: string|null, range?: number, at?: number|null, fit?: boolean, img?: string|null}} [opt]
   *   at: put the slider to this moment; img: picture of the marker
   */
  async open(key, opt = {}) {
    const T = this.o.time;
    this.stop();
    this.key = key;
    this.points = []; this.runs = {}; this.days = [];
    this.range = (this.o.ranges || RANGES).some(r => r[0] === opt.range) ? opt.range : 1;   // every vehicle starts with 24 h unless told otherwise
    this.day = opt.day && opt.day < T.today() ? opt.day : null;
    this.openAt = opt.at ?? null;
    this.opening = opt.at != null;       // until the track is here: not live, although there are no points yet
    this.setLive(this.day == null && opt.at == null);
    this.build();
    this.el.hidden = false;
    document.body.classList.add("trackbar-open");
    this.o.layer.markerImage(opt.img || null);
    this.o.days?.(key).then(d => { if (this.key === key) { this.days = d; this.renderWindow(); } }, () => {});
    await this.load(opt);
    if (this.key === key) this.opening = false;
  }

  close() {
    if (!this.key) return;
    this.stop();
    this.key = null; this.seq++;
    this.points = [];
    this.o.layer.set(null); this.o.layer.marker(null); this.o.layer.cursor(Infinity);
    this.el.hidden = true;
    this.ui.cal.classList.remove("open");
    document.body.classList.remove("trackbar-open");
    this.setLive(true);
    this.setOthers(true);
  }

  // ------------------------------------------------------------ data
  window() {
    const T = this.o.time, n = this.range || 2;   // "this train" looks for its start in the last two days
    if (!this.day) { const to = Math.floor(Date.now() / 1000); return { from: to - n * 86400, to }; }
    return { from: T.midnight(T.shiftDay(this.day, 1 - n)), to: T.midnight(T.shiftDay(this.day, 1)) - 1 };
  }

  /** @param {{at?: number|null, fit?: boolean, keep?: boolean}} [opt]  keep: quiet reload, the slider stays */
  async load(opt = {}) {
    if (this.day && this.range === 0) this.range = 1;
    const seq = ++this.seq, key = this.key, { from, to } = this.window();
    if (!opt.keep) { this.stop(); this.renderWindow(); this.o.onWindow?.(this.day, this.range); this.ui.info.textContent = "loading…"; }
    let d;
    try { d = await this.o.fetch(key, from, to); } catch (e) {
      if (seq === this.seq && !opt.keep) { this.points = []; this.build(); this.ui.info.innerHTML = `<span class="vlate">${esc(e.message)}</span>`; }
      return;
    }
    if (seq !== this.seq) return;
    const at = opt.at ?? (opt.keep && !this.atEnd ? this.t.times[this.cur] : null);
    this.all = d.points.filter(p => p[1] != null);
    this.points = this.all;
    this.runs = d.runs || {};
    if (this.range === 0) this.cutTrain();
    this.build(at);
    if (opt.fit && this.points.length) this.o.fit(this.t.coords);
  }

  /** range 0: only the points of the run at the end of the track (no run: the last 24 h) */
  cutTrain() {
    const last = this.all[this.all.length - 1];
    const i = last?.[5] != null ? this.all.findIndex(p => p[5] === last[5]) : this.all.findIndex(p => p[0] >= last?.[0] - 86400);
    this.points = this.all.slice(Math.max(0, i));
  }

  /** New live position of the open vehicle. @param {string} key @param {any[]} p @param {Record<string, any>} [runs] */
  push(key, p, runs) {
    const last = this.points[this.points.length - 1];
    if (key !== this.key || this.day || !last || p[0] <= last[0]) return;
    // standing: the last moment of the stand-still moves on instead of adding a point per update
    const prev = this.points[this.points.length - 2], same = (a, b) => a && a[1] === b[1] && a[2] === b[2] && a[5] === b[5];
    if (same(last, p) && same(prev, p)) this.points[this.points.length - 1] = p; else this.points.push(p);
    Object.assign(this.runs, runs || {});
    this.build(this.atEnd ? null : this.t.times[this.cur]);
  }

  /** @param {number|null} [at] */
  build(at = null) {
    const T = this.o.time, pts = this.points, u = this.ui;
    // a moment inside a stand-still has no point of its own: add it, else the slider would jump to the end of the stop
    const next = at == null ? -1 : pts.findIndex(p => p[0] >= at), a = pts[next - 1], z = pts[next];
    if (a && z[0] > at && a[1] === z[1] && a[2] === z[2]) pts.splice(next, 0, [at, ...a.slice(1)]);
    this.t = analyseTrack(pts);
    this.o.layer.set(pts.length ? this.t : null, { minStopS: this.range > 1 ? MULTI_DAY_MIN_STOP_S : 0 });
    // trains: consecutive points of the same run
    this.trains = [];
    pts.forEach((p, i) => {
      if (p[5] == null) return;
      const r = this.trains[this.trains.length - 1];
      if (r && r.run === p[5]) r.i1 = i; else this.trains.push({ run: p[5], i0: i, i1: i });
    });
    const multi = pts.length > 1 && T.isoDay(pts[0][0]) !== T.isoDay(pts[pts.length - 1][0]);
    u.runs.innerHTML = this.trains.map((r, k) => {
      const l = this.o.runLabel(this.runs[r.run] || {}), a = this.t.times[r.i0], b = this.t.times[r.i1];
      return `<button type="button" data-k="${k}" title="${esc(l.text || "")}"><b style="color:${esc(l.color || "inherit")}">${esc(l.name)}</b>
        <small>${multi ? T.dayHm(a) : T.hm(a)}–${T.hm(b)} ${esc(l.text || "")}</small></button>`;
    }).join("");
    u.runs.hidden = !this.trains.length;
    u.slider.max = String(Math.max(0, pts.length - 1));
    this.renderWindow();
    if (!pts.length) {
      this.o.layer.marker(null);
      this.setLive(!this.day && !this.opening);
      this.setOthers(this.live || (this.opening && this.openAt === this.o.moment?.()));
      u.time.textContent = "–";
      u.info.textContent = this.day ? "No positions on this day." : "No positions in this time.";
      return;
    }
    let i = pts.length - 1;
    if (at != null) { i = this.t.times.findIndex(t => t > at); i = i < 0 ? pts.length - 1 : Math.max(0, i - 1); }   // last point up to then
    this.to(i, this.playing || at != null);   // a given moment is never live, even when the track ends there
  }

  // ------------------------------------------------------------ slider, playback
  /** @param {number} i @param {boolean} [playing] */
  to(i, playing = false) {
    const n = this.points.length;
    if (!n) return;
    i = Math.max(0, Math.min(n - 1, Math.round(i)));
    this.cur = i;
    const T = this.o.time, u = this.ui, t = this.t, p = this.points[i];
    u.slider.value = String(i);
    this.setLive(!this.day && !playing && i === n - 1 && (this.o.online?.(this.key) ?? true));
    // the feed can repeat an old position for a moment: then the track has no point at exactly that time, the last one counts
    const m = this.o.moment?.(), own = this.live || (!this.playing && m != null && p[0] <= m && !(this.points[i + 1]?.[0] <= m));
    this.o.layer.marker(own ? null : t.coords[i]);   // else the vehicle itself is on the map
    this.setOthers(own);
    this.o.layer.cursor(i === n - 1 ? Infinity : i);
    u.time.innerHTML = `${T.hm(p[0])}<small>${T.dayHm(p[0]).replace(/ [^ ]*$/, "")}</small>`;
    const kmh = t.speedAt[i], stop = t.stops.find(s => i >= s.i0 && i <= s.i1);
    const long = t.stops.filter(s => s.s >= (this.range > 1 ? MULTI_DAY_MIN_STOP_S : 0)).length;
    u.info.innerHTML = `<span class="now">${stop && kmh < 5 ? `standing <b>${durText(stop.s)}</b>` : `<b>${kmh >= 120 ? "120+" : kmh} km/h</b>`}</span>
      <span class="sum"><b>${t.km.toFixed(0)} km</b> · max <b>${t.vmax} km/h</b> · ${long} stop${long === 1 ? "" : "s"}</span>`;
    const k = this.trains.findIndex(r => i >= r.i0 && i <= r.i1);
    [...u.runs.children].forEach((b, j) => {
      b.classList.toggle("on", j === k);
      if (j === k) u.runs.scrollLeft = /** @type {HTMLElement} */ (b).offsetLeft - u.runs.offsetLeft - u.runs.clientWidth / 2;
    });
    this.o.onMove?.(this);
  }
  get atEnd() { return this.live || (!this.playing && this.cur >= this.t.times.length - 1); }
  /** shown moment (unix seconds) */
  get ts() { return this.t.times[this.cur] ?? null; }

  setLive(on) {
    this.ui.live.classList.toggle("on", on);
    if (on === this.live) return;
    this.live = on;
    this.o.onLive?.(on);
  }
  setOthers(show) {
    if (show === this.others) return;
    this.others = show;
    this.o.onOthers?.(show);
  }
  goLive() {
    this.stop();
    if (this.day) { this.day = null; this.load(); } else this.to(this.points.length - 1);
  }
  step(d) { this.stop(); this.to(this.cur + d); }

  togglePlay() {
    if (this.playing) { this.stop(); this.to(this.cur); return; }
    if (this.points.length < 2) return;
    this.playing = true;
    this.ui.play.textContent = "⏸";
    this.to(this.cur >= this.points.length - 1 ? 0 : this.cur, true);   // from the end: start at the beginning
    let last = 0, acc = 0;
    const frame = now => {
      if (!this.playing) return;
      if (last) acc += (now - last) / 1000 * this.speed;
      last = now;
      if (acc >= 1) {
        const n = Math.floor(acc); acc -= n;
        if (this.cur + n >= this.points.length - 1) { this.stop(); this.to(this.points.length - 1); return; }
        this.to(this.cur + n, true);
      }
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }
  stop() { this.playing = false; this.ui.play.textContent = "▶"; }
  setSpeed(x) { this.speed = x; this.ui.speed.textContent = `${x}x`; this.o.store.set("playSpeed", x); }
  bumpSpeed(d) { this.setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, SPEEDS.indexOf(this.speed) + d))]); }

  // ------------------------------------------------------------ days
  pickDay(iso) { this.day = iso >= this.o.time.today() ? null : iso; this.load({ fit: true }); }
  /** next day with data in that direction (today always counts) @param {number} d */
  neighbour(d) {
    const T = this.o.time, today = T.today(), cur = this.day || today;
    const days = [...new Set([...this.days, today])].sort();
    return d > 0 ? days.find(x => x > cur) : days.filter(x => x < cur).pop();
  }
  stepDay(d) { const iso = this.neighbour(d); if (iso) this.pickDay(iso); }

  renderWindow() {
    const T = this.o.time, u = this.ui;
    for (const b of /** @type {NodeListOf<HTMLElement>} */ (u.seg.querySelectorAll("button"))) {
      b.classList.toggle("on", +b.dataset.n === this.range);
      if (b.dataset.n === "0") b.hidden = !!this.day;
    }
    u.day.textContent = this.day ? T.dayLabel(this.day) : "Today";
    u.prev.toggleAttribute("disabled", !this.neighbour(-1));
    u.next.toggleAttribute("disabled", !this.neighbour(1));
  }
}
