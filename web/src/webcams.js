// Live streams of stations: an icon on the map; hovering it shows the video right there, a click keeps it open
// (the header button goes through all of them, then off). A slider goes back in time (YouTube keeps the last 12 hours). Nothing is loaded from YouTube before that.
//
// Only the picture is wanted: the player gets no pointer events (no buttons on hover), and as YouTube shows its title and
// buttons for almost 4 s after every start or jump, a player stays invisible until they are gone. A jump therefore loads in a
// second player behind the first one, which goes on until the new picture is clean: no black, no buttons.
// Only the very first start of a stream is shown at once, with the buttons: better than 4 more seconds of black.
//
// Page in the background (other tab, minimised, covered): YouTube stops a muted video at once and shows its buttons when it
// goes on. So the sound is off by volume 0 instead of mute (allowed after the first click on the page), which keeps it running;
// after a few seconds, or at once if still muted, we pause it ourselves: the last picture stays clean and is kept until a
// new player behind it is ready.
import { $, esc, onEsc } from "./kit/util.js";
import { maplibregl } from "./kit/basemap.js";

const CAMS = [
  { name: "Bratislava-Petržalka station", lat: 48.12218, lon: 17.0981, video: "SXt2_-luUr8", timezone: "Europe/Bratislava" },   // on the Vienna Gate tower
  { name: "Freilassing station", lat: 47.837859, lon: 12.970909, video: "0MlyBggb_Vo", timezone: "Europe/Berlin" },
];
// Owners that do not allow embedding without permission (DegNet says so in its FAQ): only a link to their own page.
const LINKS = [
  { name: "Plattling station", lat: 48.779482, lon: 12.864016, url: "https://webcam.deg.net/?a=showcam&w=showliveimage1&o=pla" },
  { name: "Straubing station", lat: 48.87688, lon: 12.574926, url: "https://webcam.deg.net/?a=showcam&w=showliveimage1&o=srb" },
];
const JUMP_ZOOM = 8;                            // the header button zooms in at least this far
const YT = "https://www.youtube-nocookie.com";
const BUTTONS_GONE_MS = 4000;
const KEEP_MS = 60000;                          // hidden: goes on for a while, the next hover shows it at once
const LEAVE_MS = 250, LEAVE_WINDOW_MS = 5000;   // mouse left the video / left the whole page (other window, other tab)
const BACKGROUND_MS = 5000;                     // page in the background: plays on for so long
const FAIL_MS = 20000;                          // a jump that shows nothing by then is given up
const WINDOW_S = 12 * 3600;                     // how far back, as on YouTube
const ICON = $("camBtn").querySelector("svg")?.outerHTML || "";

/**
 * One invisible player. @param {HTMLElement} box @param {typeof CAMS[0]} cam @param {number} ago  seconds back, 0 = live
 * @param {() => void} onClean  plays the wanted moment, without YouTube's buttons
 */
function player(box, cam, ago, onClean) {
  const f = document.createElement("iframe");
  f.title = `Live stream: ${cam.name}`; f.tabIndex = -1; f.allow = "autoplay; encrypted-media";
  f.referrerPolicy = "strict-origin-when-cross-origin";
  let jumped = !ago, clean = false, timer = 0;
  const info = /** @type {any} */ ({});
  const post = (/** @type {object} */ m) => f.contentWindow?.postMessage(JSON.stringify(m), YT);
  const cmd = (/** @type {string} */ func, /** @type {any[]} */ ...args) => post({ event: "command", func, args });
  const onMsg = (/** @type {MessageEvent} */ e) => {
    if (e.source !== f.contentWindow || e.origin !== YT) return;
    let d;
    try { d = JSON.parse(e.data).info; } catch { return; }
    if (!d || typeof d !== "object") return;
    Object.assign(info, d);
    if (!jumped && info.playerState === 1 && info.progressState?.seekableEnd) {
      jumped = true; info.playerState = null;
      // the oldest minute is about to be dropped: stay a little behind it
      cmd("seekTo", Math.max(info.progressState.seekableEnd - ago, (info.progressState.seekableStart || 0) + 60), true);
      return;
    }
    if (clean || !jumped || d.playerState == null) return;
    clearTimeout(timer);
    if (d.playerState === 1 && !box.querySelector("iframe.ready")) f.classList.add("early");
    if (d.playerState === 1) timer = window.setTimeout(() => { clean = true; f.classList.add("ready"); silent(); onClean(); }, BUTTONS_GONE_MS);
  };
  /** volume 0 instead of mute, see top; without a click on the page before, the browser would stop the video */
  function silent() {
    if (!clean || info.muted === false || !navigator.userActivation?.hasBeenActive) return;
    cmd("setVolume", 0); cmd("unMute"); cmd("setVolume", 0);
  }
  addEventListener("message", onMsg);
  f.addEventListener("load", () => post({ event: "listening", id: 1 }));     // asks for state messages
  f.src = `${YT}/embed/${cam.video}?autoplay=1&mute=1&controls=0&disablekb=1&fs=0&iv_load_policy=3&playsinline=1&rel=0&enablejsapi=1` +
    `&origin=${encodeURIComponent(location.origin)}`;
  box.prepend(f);       // behind the one that is shown
  return {
    ago, info,
    silent,
    pause() { cmd("pauseVideo"); },
    play() { cmd("playVideo"); },
    remove() { clearTimeout(timer); removeEventListener("message", onMsg); f.remove(); },
  };
}

/** @param {string} label */
function icon(label) {
  const b = document.createElement("button");
  b.type = "button"; b.className = "cam-marker"; b.title = label; b.setAttribute("aria-label", label); b.innerHTML = ICON;
  return b;
}

/** @param {import("maplibre-gl").Map} map */
export function initWebcams(map) {
  const btn = $("camBtn");
  const cams = CAMS.map(cam => {
    let pinned = false, shown = false, leave = 0, stop = 0, wait = 0, fail = 0, background = 0;
    let frozen = false;                                            // cur only shows its last picture
    let ago = 0;                                                   // wanted position, seconds back
    let cur = /** @type {ReturnType<typeof player>|null} */ (null), next = /** @type {typeof cur} */ (null);
    const el = document.createElement("div");
    el.className = "cam-video";
    el.innerHTML = `<div class="pic" title="${esc(cam.name)}: open the stream on YouTube"><span>Live stream starts…</span></div>
      <div class="past"><input type="range" min="${-WINDOW_S}" max="0" step="60" value="0" aria-label="Go back in the stream, up to 12 hours"><b></b></div>`;
    const pic = /** @type {HTMLElement} */ (el.querySelector(".pic"));
    const slider = /** @type {HTMLInputElement} */ (el.querySelector("input")), label = /** @type {HTMLElement} */ (el.querySelector("b"));
    const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, offset: 16, maxWidth: "none", className: "cam-pop" })
      .setLngLat([cam.lon, cam.lat]).setDOMContent(el);

    const clock = (/** @type {number} */ ms) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: cam.timezone, hour: "2-digit", minute: "2-digit" });
    function renderBar() {
      slider.value = String(-ago);
      label.textContent = (ago ? clock(Date.now() - ago * 1000) : "Live") + (next && cur && cur.ago !== ago ? " …" : "");
      label.classList.toggle("on", !ago);
    }
    /** load the wanted position behind the running picture */
    function load() {
      next?.remove();
      clearTimeout(fail);
      const p = next = player(pic, cam, ago, () => {
        if (next !== p) return;
        clearTimeout(fail);
        cur?.remove(); cur = p; next = null; frozen = false;
        el.classList.add("ready"); renderBar();
      });
      fail = window.setTimeout(() => {
        if (next !== p || !cur) return;       // the very first start may take as long as it needs
        p.remove(); next = null; ago = cur.ago; renderBar();
        if (frozen) { frozen = false; cur.play(); }
      }, FAIL_MS);
      renderBar();
    }
    function onVisibility() {
      clearTimeout(background);
      if (document.hidden) {
        if (!cur || frozen) return;
        const freeze = () => { frozen = true; cur?.pause(); };
        if (cur.info.muted === false) background = window.setTimeout(freeze, BACKGROUND_MS); else freeze();
      } else if (cur && frozen) load();
    }
    /** @param {number} s seconds back */
    function go(s) {
      ago = Math.max(0, Math.min(WINDOW_S, Math.round(s)));
      renderBar();
      clearTimeout(wait);
      wait = window.setTimeout(load, 400);    // several clicks = one jump
    }
    function unload() {
      for (const t of [wait, fail, stop, background]) clearTimeout(t);
      cur?.remove(); next?.remove(); cur = next = null; ago = 0; frozen = false;
      el.classList.remove("ready"); pop.remove();
    }

    /** the part of the map between the bars */
    const free = () => ({ top: (document.querySelector("header")?.getBoundingClientRect().bottom || 0) + 4, bottom: $("timebar").getBoundingClientRect().top - 4 });
    /** low window: neither above nor below the icon is enough room, so move the map */
    function fit() {
      if (!pinned) return;
      const f = free(), b = el.getBoundingClientRect();
      const dy = b.bottom > f.bottom ? Math.min(b.bottom - f.bottom, b.top - f.top) : b.top < f.top ? b.top - f.top : 0;
      if (Math.abs(dy) > 1) map.panBy([0, dy], { duration: 250 });
    }

    /** @param {boolean} on */
    function show(on) {
      clearTimeout(leave);
      if (on === shown) return;
      shown = on;
      clearTimeout(stop);
      if (on) {
        if (!cur && !next) {
          const f = free();
          pop.setPadding({ top: f.top, bottom: map.getContainer().clientHeight - f.bottom, left: 4, right: 4 });
          pop.addTo(map); load();
        }   // moving an iframe in the page would reload it: the popup stays
      } else if (ago) unload();                          // the next hover starts live again
      else stop = window.setTimeout(unload, KEEP_MS);
      pop.getElement()?.classList.toggle("off", !on);
    }
    /** @param {boolean} on */
    function pin(on) {
      if (on) for (const c of cams) if (c.cam !== cam && c.isPinned()) c.pin(false);       // one at a time
      pinned = on;
      b.classList.toggle("on", on); btn.classList.toggle("on", on);
      show(on);
      if (on) setTimeout(() => map.isMoving() ? map.once("moveend", fit) : fit(), 0);
      cur?.silent();                                     // the click allows it now
      renderBar();
    }
    const enter = (/** @type {PointerEvent} */ e) => { if (e.pointerType === "mouse") show(true); };
    const out = (/** @type {PointerEvent} */ e) => {
      clearTimeout(leave);
      if (!pinned) leave = window.setTimeout(() => show(false), e.relatedTarget ? LEAVE_MS : LEAVE_WINDOW_MS);
    };

    const b = icon(`Live stream: ${cam.name}`);
    b.removeAttribute("title");               // the video itself comes up on hover
    b.addEventListener("click", e => { e.stopPropagation(); pin(!pinned); });
    for (const x of [b, el]) { x.addEventListener("pointerenter", enter); x.addEventListener("pointerleave", out); }
    pic.addEventListener("click", () => window.open(`https://www.youtube.com/watch?v=${cam.video}`, "_blank", "noopener"));
    el.addEventListener("click", e => e.stopPropagation());
    slider.addEventListener("pointerdown", () => { if (!pinned) pin(true); });      // whoever goes back wants it to stay open
    slider.addEventListener("input", () => { ago = -slider.value; renderBar(); });
    slider.addEventListener("change", () => { go(-slider.value); slider.blur(); });     // the arrow keys belong to the time bar of the map
    document.addEventListener("visibilitychange", onVisibility);
    setInterval(() => { if (pinned && document.activeElement !== slider) renderBar(); }, 5000);
    new maplibregl.Marker({ element: b }).setLngLat([cam.lon, cam.lat]).addTo(map);
    map.on("click", () => { if (pinned) pin(false); });
    return { cam, pin, isPinned: () => pinned };
  });

  for (const l of LINKS) {
    const b = icon(`${l.name}: open the live picture (new tab)`);
    b.addEventListener("click", e => { e.stopPropagation(); window.open(l.url, "_blank", "noopener"); });
    new maplibregl.Marker({ element: b }).setLngLat([l.lon, l.lat]).addTo(map);
  }

  btn.addEventListener("click", () => {
    const i = cams.findIndex(c => c.isPinned()), next = cams[i + 1];
    if (!next) return cams[i].pin(false);
    map.easeTo({ center: [next.cam.lon, next.cam.lat], zoom: Math.max(map.getZoom(), JUMP_ZOOM), duration: 600 });
    next.pin(true);
  });
  onEsc(() => { const c = cams.find(x => x.isPinned()); if (!c) return false; c.pin(false); return true; }, 24);
}
