// Time bar for snapshot-based maps (from holavlak): Live button, day navigation with calendar,
// slider over the snapshots of the day, play / step, keyboard control, #t=<unix> in the URL,
// and a live heartbeat that tells the server someone is watching (so it can poll its source more often).
//
// The app supplies two functions:
//   load(ts | null) -> Promise<number|null>   render the state at snapshot ts (null = latest), return its timestamp
//   snapshots(from, to) -> Promise<{ts: number[], first?: number}>   snapshot times in a range (unix seconds)
//
// Keyboard: Space = play / pause, hold Space = 4x speed while held, ← / → = previous / next snapshot,
// Ctrl+← / Ctrl+→ = previous / next day, L = live, Esc = close the calendar, else onEscape().
//
// Robustness: a failing load (server restarting, offline) calls onError and the bar keeps working; the next
// live refresh tries again. Nobody touched the page for idleMs: live refresh and heartbeat pause (onIdle(true)),
// the next mouse / touch / key resumes at once (onIdle(false)) - a forgotten tab costs nothing.
import { attachCalendar } from "./calendar.js";
import { onEsc, isTyping } from "./util.js";

const HOLD_MS = 280;

export class Timebar {
  /**
   * @param {{el: HTMLElement, time: ReturnType<typeof import("./util.js").timeIn>,
   *          load: (ts: number|null) => Promise<number|null>,
   *          snapshots: (from: number, to: number) => Promise<{ts: number[], first?: number}>,
   *          liveRefreshMs?: number, playMs?: number,
   *          heartbeat?: {url: string, everyMs?: number, onPoll?: (status: any) => void} | null,
   *          idleMs?: number, onIdle?: (paused: boolean) => void, onError?: (err: Error) => void,
   *          onChange?: (tb: Timebar) => void, onEscape?: () => boolean|void, clientKey?: string}} o
   */
  constructor(o) {
    this.o = { liveRefreshMs: 20000, playMs: 600, idleMs: 15 * 60000, ...o };
    this.lastActivity = Date.now();
    this.paused = false;  // idle: live refresh / heartbeat paused
    this.T = o.time;
    this.mode = "live";   // live | history
    this.ts = null;       // timestamp of the shown snapshot
    this.day = null;      // ISO day shown in the slider
    this.snaps = [];      // snapshot timestamps of that day
    this.dayMin = null;   // first day with data
    this.playTimer = null; this.playSpeed = 1;
    /** @type {{ts: number|null}|null} */
    this.wish = null;     // moment to load next
    /** @type {Promise<void>|null} */
    this.loading = null;
    this.keysOff = false; // true: another bar (trackbar.js) has the keyboard
    this.render();
    this.bind();
  }

  // ------------------------------------------------------------ markup
  render() {
    this.o.el.innerHTML = `
      <button class="live on" title="Back to the live map">Live</button>
      <div class="grp">
        <button class="dayPrev" title="Previous day (Ctrl+←)">‹</button>
        <div class="daywrap"><button class="daybtn" title="Pick a day">–</button><div class="cal panel"></div></div>
        <button class="dayNext" title="Next day (Ctrl+→)">›</button>
      </div>
      <div class="grp">
        <button class="stepPrev" title="Previous snapshot (←)">⏮</button>
        <button class="play" title="Play (Space, hold Space for 4x)">▶</button>
        <button class="stepNext" title="Next snapshot (→)">⏭</button>
      </div>
      <input class="slider" type="range" min="0" max="0" value="0" aria-label="Snapshot of the day">
      <span class="when"></span>`;
    const q = c => /** @type {HTMLElement} */ (this.o.el.querySelector("." + c));
    this.el = { live: q("live"), dayBtn: q("daybtn"), cal: q("cal"), play: q("play"), when: q("when"),
                slider: /** @type {HTMLInputElement} */ (q("slider")), dayPrev: q("dayPrev"), dayNext: q("dayNext"),
                stepPrev: q("stepPrev"), stepNext: q("stepNext") };
  }

  bind() {
    const e = this.el, T = this.T;
    e.live.addEventListener("click", () => this.goLive());
    e.slider.addEventListener("input", () => { this.stopPlay(); this.sliderTo(+e.slider.value); });
    e.stepPrev.addEventListener("click", () => { this.stopPlay(); this.sliderTo(+e.slider.value - 1); });
    e.stepNext.addEventListener("click", () => { this.stopPlay(); this.sliderTo(+e.slider.value + 1); });
    e.play.addEventListener("click", () => this.togglePlay());
    e.dayPrev.addEventListener("click", () => this.stepDay(-1));
    e.dayNext.addEventListener("click", () => this.stepDay(1));
    attachCalendar(e.dayBtn, e.cal, { current: () => this.day, today: T.today, min: () => this.dayMin, max: T.today,
                                      onPick: iso => this.changeDay(iso) });
    this.bindKeys();
    this.bindActivity();
    // live: re-read the latest state regularly (cheap, it comes from the own server)
    setInterval(() => {
      if (this.idle()) return this.setPaused(true);
      if (this.mode === "live" && !document.hidden) this.refreshLive();
    }, this.o.liveRefreshMs);
    document.addEventListener("visibilitychange", () => {
      if (!document.hidden && this.mode === "live") {
        this.lastActivity = Date.now(); this.setPaused(false); this.refreshLive(); this.beat();
      }
    });
    if (this.o.heartbeat) this.bindHeartbeat();
  }

  /** No pointer / key for idleMs. */
  idle() { return Date.now() - this.lastActivity > this.o.idleMs; }

  setPaused(p) {
    if (p === this.paused) return;
    this.paused = p;
    this.o.onIdle?.(p);
  }

  bindActivity() {
    for (const ev of ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"]) {
      addEventListener(ev, () => {
        this.lastActivity = Date.now();
        if (this.paused) {  // back from idle: fresh data and a heartbeat right away
          this.setPaused(false);
          if (this.mode === "live") { this.refreshLive(); this.beat(); }
        }
      }, { passive: true, capture: true });
    }
  }

  // ------------------------------------------------------------ public API
  /** Start from the URL hash (#t=...) or live. */
  async start() {
    const t = +new URLSearchParams(location.hash.slice(1)).get("t");
    if (t) await this.goTo(t); else await this.goLive();
  }

  async goLive() {
    this.stopPlay();
    this.mode = "live";
    this.updateHash();
    await this.show(null);
    if (this.ts) await this.loadDay(this.T.isoDay(this.ts));
    this.beat();
  }

  async goTo(ts) {
    this.mode = "history";
    const s = this.el.slider;
    if (!this.day || this.T.isoDay(ts) !== this.day || !this.snaps.length || ts > this.snaps.at(-1)) await this.loadDay(this.T.isoDay(ts), ts);
    else s.value = String(this.indexAt(ts));
    const snap = this.snaps[+s.value] ?? ts;
    this.updateHash(snap);
    await this.show(snap);
  }

  /** Set or remove an own parameter in the URL hash (e.g. the selected train); "t" is managed here. */
  setHashParam(key, val) {
    const p = new URLSearchParams(location.hash.slice(1));
    if (val == null || val === "") p.delete(key); else p.set(key, val);
    // keep history.state: Detail({backCloses}) marks its history entry there
    history.replaceState(history.state, "", p.toString() ? "#" + p : location.pathname + location.search);
  }

  // ------------------------------------------------------------ internals
  /**
   * Show a moment. One load at a time, then the newest wish: dragging the slider asks for dozens of moments, and loaded
   * all at once they would be drawn late and in the wrong order. Resolves when this moment or a newer one is shown.
   */
  show(ts) {
    this.wish = { ts };
    this.loading ||= this.loadWishes();
    return this.loading;
  }

  async loadWishes() {
    await null;            // this.loading is set first
    while (this.wish) {
      const { ts } = this.wish;
      this.wish = null;
      try {
        this.ts = (await this.o.load(ts)) ?? null;
        this.renderState();
      } catch (e) {
        // keep the shown state; live mode tries again on the next refresh
        if (!this.wish) this.o.onError?.(/** @type {Error} */ (e));
      }
    }
    this.loading = null;   // right after the last look at the wish, so that none gets lost
  }

  async refreshLive() {
    const before = this.ts;
    await this.show(null);
    if (this.ts && this.ts !== before && this.day) {
      // a new snapshot arrived while watching live: extend the slider (or switch to the new day)
      if (this.T.isoDay(this.ts) !== this.day) await this.loadDay(this.T.isoDay(this.ts));
      else if (!this.snaps.includes(this.ts)) {
        this.snaps.push(this.ts);
        this.el.slider.max = String(this.snaps.length - 1);
        this.el.slider.value = String(this.snaps.length - 1);
      }
    }
  }

  indexAt(ts) { let i = 0; while (i < this.snaps.length - 1 && this.snaps[i + 1] <= ts) i++; return i; }

  async loadDay(iso, pick) {
    const T = this.T;
    this.day = iso;
    this.el.dayBtn.textContent = T.dayLabel(iso);
    // local midnight to midnight: 23 or 25 hours on DST days
    let d;
    try {
      d = await this.o.snapshots(T.midnight(iso), T.midnight(T.shiftDay(iso, 1)) - 1);
    } catch (e) {
      this.o.onError?.(/** @type {Error} */ (e));
      d = { ts: [] };
    }
    if (this.day !== iso) return undefined;  // another day was picked meanwhile
    this.snaps = d.ts || [];
    if (d.first) this.dayMin = T.isoDay(d.first);
    this.el.slider.max = String(Math.max(this.snaps.length - 1, 0));
    const i = pick != null ? this.indexAt(pick) : this.snaps.length - 1;
    this.el.slider.value = String(Math.max(i, 0));
    this.renderState();
    return this.snaps[i];
  }

  sliderTo(i) {
    i = Math.max(0, Math.min(this.snaps.length - 1, i));
    this.el.slider.value = String(i);
    if (!this.snaps.length) return;
    const latest = i === this.snaps.length - 1 && this.day === this.T.today();
    if (latest && this.mode === "live") return;
    this.mode = "history";
    this.updateHash(this.snaps[i]);
    this.show(this.snaps[i]);
  }

  async changeDay(iso) {
    this.stopPlay();
    if (!iso) return;
    const ts = await this.loadDay(iso);
    if (!ts) { this.mode = "history"; await this.show(this.T.midnight(iso) - 1); this.ts = null; this.renderState(); return; }
    this.sliderTo(+this.el.slider.value);
  }

  stepDay(dir) {
    const T = this.T;
    const next = T.shiftDay(this.day || T.today(), dir);
    if (next > T.today() || (this.dayMin && next < this.dayMin)) return;
    this.changeDay(next);
  }

  // play: step through the snapshots of the day
  stopPlay() { clearInterval(this.playTimer); this.playTimer = null; this.el.play.textContent = "▶"; }
  startTimer() {
    clearInterval(this.playTimer);
    this.playTimer = setInterval(() => {
      const i = +this.el.slider.value + 1;
      if (i >= this.snaps.length) return this.stopPlay();
      this.sliderTo(i);
    }, this.o.playMs / this.playSpeed);
  }
  setSpeed(x) { this.playSpeed = x; if (this.playTimer) this.startTimer(); }
  togglePlay() {
    if (this.playTimer) return this.stopPlay();
    if (!this.snaps.length) return;
    if (this.mode === "live" || +this.el.slider.value >= this.snaps.length - 1) this.sliderTo(0);
    this.el.play.textContent = "⏸";
    this.startTimer();
  }

  updateHash(ts) { this.setHashParam("t", this.mode !== "live" ? (ts || this.ts) : null); }
  /** Write t= again (e.g. after the back button restored an older address). */
  syncHash() { this.updateHash(); }

  renderState() {
    const e = this.el, T = this.T;
    e.live.classList.toggle("on", this.mode === "live");
    e.when.textContent = this.ts ? T.dayHm(this.ts) : "no data";
    e.dayNext.toggleAttribute("disabled", !this.day || this.day >= T.today());
    e.dayPrev.toggleAttribute("disabled", !!(this.dayMin && this.day && this.day <= this.dayMin));
    this.o.onChange?.(this);
  }

  bindKeys() {
    let spaceTimer = null, spaceHeld = false, spaceStartedPlay = false;
    const typing = isTyping;
    // Esc: an open calendar first, then whatever the app closes (detail panel ...)
    onEsc(() => {
      if (!this.el.cal.classList.contains("open")) return false;
      this.el.cal.classList.remove("open");
      return true;
    }, 30);
    if (this.o.onEscape) onEsc(() => this.o.onEscape(), 10);
    addEventListener("keydown", e => {
      if (this.keysOff || typing(e)) return;
      if ((e.key === "l" || e.key === "L") && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) { this.goLive(); return; }
      if (e.code === "Space") {
        e.preventDefault();  // no page scroll, no "click" on a focused button
        if (e.repeat || spaceTimer || spaceHeld) return;
        spaceTimer = setTimeout(() => {  // still down after HOLD_MS: fast forward
          spaceTimer = null; spaceHeld = true;
          spaceStartedPlay = !this.playTimer;
          if (!this.playTimer) this.togglePlay();
          this.setSpeed(4);
        }, HOLD_MS);
        return;
      }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        e.preventDefault();  // also on the slider itself, so every press is exactly one snapshot
        const dir = e.key === "ArrowLeft" ? -1 : 1;
        if (e.ctrlKey || e.metaKey) this.stepDay(dir);
        else { this.stopPlay(); this.sliderTo(+this.el.slider.value + dir); }
      }
    });
    addEventListener("keyup", e => {
      if (this.keysOff || e.code !== "Space" || typing(e)) return;
      e.preventDefault();
      if (spaceTimer) { clearTimeout(spaceTimer); spaceTimer = null; this.togglePlay(); return; }  // short press
      if (spaceHeld) {
        spaceHeld = false; this.setSpeed(1);
        if (spaceStartedPlay) this.stopPlay();
      }
    });
  }

  // ------------------------------------------------------------ live heartbeat
  // While the page is visible, in live mode and used (pointer / keys within idleMs), it pings the server
  // every everyMs. The server polls its upstream more often while there are live viewers.
  bindHeartbeat() {
    const hb = { everyMs: 60000, ...this.o.heartbeat };
    this.hb = hb;
    const key = (this.o.clientKey || "railmap") + ".c";
    try { this.clientId = sessionStorage.getItem(key); } catch { /* storage blocked */ }
    this.clientId ||= Math.random().toString(36).slice(2, 12);
    try { sessionStorage.setItem(key, this.clientId); } catch { /* storage blocked */ }
    this.lastBeat = 0;
    setInterval(() => this.beat(), hb.everyMs);
  }

  async beat() {
    const hb = this.hb;
    if (!hb || this.mode !== "live" || document.hidden || this.idle()) return;
    if (Date.now() - this.lastBeat < 10000) return;
    this.lastBeat = Date.now();
    try {
      const r = await fetch(`${hb.url}?c=${this.clientId}`, { cache: "no-store" });
      if (r.ok) hb.onPoll?.(await r.json());
    } catch { /* offline: try again next time */ }
  }
}
