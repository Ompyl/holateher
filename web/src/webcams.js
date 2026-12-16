// Live streams of stations: an icon on the map; hovering it shows the video right there, a click (or the header button) keeps
// it open with a small bar to go back in time (YouTube keeps the last 12 hours). Nothing is loaded from YouTube before that.
//
// Only the picture is wanted: the player gets no pointer events (no buttons on hover), and as YouTube shows its title and
// buttons for almost 4 s after every start or jump, a player stays invisible until they are gone. A jump therefore loads in a
// second player behind the first one, which goes on until the new picture is clean: no black, no buttons.
import { $, esc, onEsc } from "./kit/util.js";
import { maplibregl } from "./kit/basemap.js";

const CAMS = [
  { name: "Freilassing station", lat: 47.837859, lon: 12.970909, video: "0MlyBggb_Vo", timezone: "Europe/Berlin" },
];
// Owners that do not allow embedding without permission (DegNet says so in its FAQ): only a link to their own page.
const LINKS = [
  { name: "Plattling station", lat: 48.779482, lon: 12.864016, url: "https://webcam.deg.net/?a=showcam&w=showliveimage1&o=pla" },
];
const MIN_ZOOM = 7.5;                           // the icons on the map appear from here on
const YT = "https://www.youtube-nocookie.com";
const BUTTONS_GONE_MS = 4000;
const KEEP_MS = 60000;                          // hidden: goes on for a while, the next hover shows it at once
const LEAVE_MS = 250, LEAVE_WINDOW_MS = 5000;   // mouse left the video / left the whole page (other window, other tab)
const FAIL_MS = 20000;                          // a jump that shows nothing by then is given up
const WINDOW_S = 12 * 3600 - 300;               // how far back (a little less than YouTube keeps)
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
      cmd("seekTo", info.progressState.seekableEnd - ago, true);
      return;
    }
    if (clean || !jumped || d.playerState == null) return;
    clearTimeout(timer);
    if (d.playerState === 1) timer = window.setTimeout(() => { clean = true; f.classList.add("ready"); onClean(); }, BUTTONS_GONE_MS);
  };
  addEventListener("message", onMsg);
  f.addEventListener("load", () => post({ event: "listening", id: 1 }));     // asks for state messages
  f.src = `${YT}/embed/${cam.video}?autoplay=1&mute=1&controls=0&disablekb=1&fs=0&iv_load_policy=3&playsinline=1&rel=0&enablejsapi=1` +
    `&origin=${encodeURIComponent(location.origin)}`;
  box.prepend(f);       // behind the one that is shown
  return {
    ago, info,
    /** the browser may have stopped it in a background tab; the last picture stays until it goes on */
    resume() { if (info.playerState !== 1) cmd("playVideo"); },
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
    let pinned = false, shown = false, leave = 0, stop = 0, wait = 0, fail = 0;
    let ago = 0;                                                   // wanted position, seconds back
    let cur = /** @type {ReturnType<typeof player>|null} */ (null), next = /** @type {typeof cur} */ (null);
    const el = document.createElement("div");
    el.className = "cam-video";
    el.innerHTML = `<div class="pic" title="${esc(cam.name)}: open the stream on YouTube"><span>Live stream starts…</span></div>
      <div class="past"><input type="range" min="${-WINDOW_S}" max="0" step="30" value="0" aria-label="Go back in the stream">
        <div><button type="button" data-d="600" title="10 minutes back">−10 min</button><button type="button" data-d="60" title="1 minute back">−1 min</button>
          <b></b><button type="button" data-d="-60" title="1 minute forward">+1 min</button><button type="button" class="live" title="Back to live">Live</button></div></div>`;
    const pic = /** @type {HTMLElement} */ (el.querySelector(".pic")), past = /** @type {HTMLElement} */ (el.querySelector(".past"));
    const slider = /** @type {HTMLInputElement} */ (el.querySelector("input")), label = /** @type {HTMLElement} */ (el.querySelector("b"));
    const live = /** @type {HTMLElement} */ (el.querySelector(".live"));
    const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, offset: 16, maxWidth: "none", className: "cam-pop" })
      .setLngLat([cam.lon, cam.lat]).setDOMContent(el);

    const clock = (/** @type {number} */ ms) => new Date(ms).toLocaleTimeString("en-GB", { timeZone: cam.timezone, hour: "2-digit", minute: "2-digit" });
    function renderBar() {
      slider.value = String(-ago);
      live.classList.toggle("on", !ago);
      label.textContent = clock(Date.now() - ago * 1000) + (next && cur ? " …" : "");
    }
    /** load the wanted position behind the running picture */
    function load() {
      next?.remove();
      clearTimeout(fail);
      const p = next = player(pic, cam, ago, () => {
        if (next !== p) return;
        clearTimeout(fail);
        cur?.remove(); cur = p; next = null;
        el.classList.add("ready"); renderBar();
      });
      fail = window.setTimeout(() => {
        if (next !== p || !cur) return;       // the very first start may take as long as it needs
        p.remove(); next = null; ago = cur.ago; renderBar();
      }, FAIL_MS);
      renderBar();
    }
    /** @param {number} s seconds back */
    function go(s) {
      ago = Math.max(0, Math.min(WINDOW_S, Math.round(s)));
      if (ago < 30) ago = 0;
      renderBar();
      clearTimeout(wait);
      wait = window.setTimeout(load, 400);    // several clicks = one jump
    }
    function unload() {
      for (const t of [wait, fail, stop]) clearTimeout(t);
      cur?.remove(); next?.remove(); cur = next = null; ago = 0;
      el.classList.remove("ready"); pop.remove();
    }

    /** @param {boolean} on */
    function show(on) {
      clearTimeout(leave);
      if (on === shown) return;
      shown = on;
      clearTimeout(stop);
      if (on) {
        if (!cur && !next) { pop.addTo(map); load(); }   // moving an iframe in the page would reload it: the popup stays
      } else if (ago) unload();                          // the next hover starts live again
      else stop = window.setTimeout(unload, KEEP_MS);
      pop.getElement()?.classList.toggle("off", !on);
    }
    /** @param {boolean} on */
    function pin(on) {
      pinned = on;
      for (const x of [btn, b]) x.classList.toggle("on", on);
      el.classList.toggle("pinned", on);
      show(on);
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
    past.addEventListener("click", e => {
      const x = /** @type {HTMLElement} */ (e.target).closest("button");
      if (x) { if (x === live) { if (ago) go(0); } else go(ago + Number(x.dataset.d)); }
    });
    slider.addEventListener("input", () => { ago = -slider.value; label.textContent = clock(Date.now() - ago * 1000); live.classList.toggle("on", !ago); });
    slider.addEventListener("change", () => { go(-slider.value); slider.blur(); });     // the arrow keys belong to the time bar of the map
    document.addEventListener("visibilitychange", () => { if (!document.hidden) { cur?.resume(); next?.resume(); } });
    setInterval(() => { if (pinned && document.activeElement !== slider) renderBar(); }, 5000);
    new maplibregl.Marker({ element: b }).setLngLat([cam.lon, cam.lat]).addTo(map);
    map.on("click", () => { if (pinned) pin(false); });
    map.on("zoom", () => { if (shown && !pinned && map.getZoom() < MIN_ZOOM) show(false); });    // its icon is gone
    return { cam, pin, isPinned: () => pinned };
  });

  for (const l of LINKS) {
    const b = icon(`${l.name}: open the live picture (new tab)`);
    b.addEventListener("click", e => { e.stopPropagation(); window.open(l.url, "_blank", "noopener"); });
    new maplibregl.Marker({ element: b }).setLngLat([l.lon, l.lat]).addTo(map);
  }
  const zoomed = () => map.getContainer().classList.toggle("no-cams", map.getZoom() < MIN_ZOOM);
  map.on("zoom", zoomed); zoomed();

  btn.addEventListener("click", () => {
    const c = cams[0];
    if (!c.isPinned()) map.easeTo({ center: [c.cam.lon, c.cam.lat], zoom: Math.max(map.getZoom(), MIN_ZOOM + .5), duration: 600 });
    c.pin(!c.isPinned());
  });
  onEsc(() => { const c = cams.find(x => x.isPinned()); if (!c) return false; c.pin(false); return true; }, 24);
}
