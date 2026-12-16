// Live streams of stations: an icon on the map; hovering it (or a tap / the header button) shows the video right there.
// Nothing is loaded from YouTube before that.
//
// Only the picture is wanted: the player gets no pointer events (no buttons on hover), and as YouTube shows its title and
// buttons for almost 4 s after the start, the video stays covered until they are gone. After hiding it keeps running for a
// minute, so the next hover shows it at once.
import { $, esc, onEsc } from "./kit/util.js";
import { maplibregl } from "./kit/basemap.js";

const CAMS = [
  { name: "Freilassing station", lat: 47.837859, lon: 12.970909, video: "0MlyBggb_Vo" },
];
const YT = "https://www.youtube-nocookie.com";
const BUTTONS_GONE_MS = 4000, KEEP_MS = 60000, LEAVE_MS = 250;
const ICON = $("camBtn").querySelector("svg")?.outerHTML || "";

/** @param {import("maplibre-gl").Map} map */
export function initWebcams(map) {
  const btn = $("camBtn");
  const cams = CAMS.map(cam => {
    let pinned = false, shown = false, leave = 0, stop = 0, clean = 0;
    const el = document.createElement("div");
    el.className = "cam-video";
    el.title = `${cam.name}: open the stream on YouTube`;
    const pop = new maplibregl.Popup({ closeButton: false, closeOnClick: false, focusAfterOpen: false, offset: 16, maxWidth: "none", className: "cam-pop" })
      .setLngLat([cam.lon, cam.lat]).setDOMContent(el);

    const unload = () => { clearTimeout(clean); el.classList.remove("ready"); el.replaceChildren(); pop.remove(); };
    function load() {
      el.innerHTML = `<span>Live stream starts…</span><iframe title="Live stream: ${esc(cam.name)}" tabindex="-1" allow="autoplay; encrypted-media"
        referrerpolicy="strict-origin-when-cross-origin"></iframe>`;
      const f = /** @type {HTMLIFrameElement} */ (el.querySelector("iframe"));
      f.addEventListener("load", () => f.contentWindow?.postMessage(JSON.stringify({ event: "listening", id: 1 }), YT));   // asks for state messages
      f.src = `${YT}/embed/${cam.video}?autoplay=1&mute=1&controls=0&disablekb=1&fs=0&iv_load_policy=3&playsinline=1&rel=0&enablejsapi=1` +
        `&origin=${encodeURIComponent(location.origin)}`;
    }
    addEventListener("message", e => {
      const f = el.querySelector("iframe");
      if (!f || e.source !== f.contentWindow || e.origin !== YT) return;
      let state;
      try { state = JSON.parse(e.data).info?.playerState; } catch { return; }
      if (state == null) return;
      if (state === 1) { if (!clean) clean = window.setTimeout(() => el.classList.add("ready"), BUTTONS_GONE_MS); }
      else if (state !== 3) { clearTimeout(clean); clean = 0; el.classList.remove("ready"); }       // not playing: the buttons are back
    });

    /** @param {boolean} on */
    function show(on) {
      clearTimeout(leave);
      if (on === shown) return;
      shown = on;
      clearTimeout(stop);
      if (on) {
        if (!el.firstChild) { clean = 0; pop.addTo(map); load(); }   // moving an iframe in the page would reload it: the popup stays
      } else stop = window.setTimeout(unload, KEEP_MS);
      pop.getElement()?.classList.toggle("off", !on);
    }
    /** @param {boolean} on */
    function pin(on) { pinned = on; btn.classList.toggle("on", on); b.classList.toggle("on", on); show(on); }
    const enter = (/** @type {PointerEvent} */ e) => { if (e.pointerType === "mouse") show(true); };
    const out = () => { clearTimeout(leave); if (!pinned) leave = window.setTimeout(() => show(false), LEAVE_MS); };

    const b = document.createElement("button");
    b.type = "button"; b.className = "cam-marker"; b.setAttribute("aria-label", `Live stream: ${cam.name}`); b.innerHTML = ICON;
    b.addEventListener("click", e => { e.stopPropagation(); pin(!pinned); });
    for (const x of [b, el]) { x.addEventListener("pointerenter", enter); x.addEventListener("pointerleave", out); }
    el.addEventListener("click", e => { e.stopPropagation(); window.open(`https://www.youtube.com/watch?v=${cam.video}`, "_blank", "noopener"); });
    new maplibregl.Marker({ element: b }).setLngLat([cam.lon, cam.lat]).addTo(map);
    map.on("click", () => { if (pinned) pin(false); });
    return { cam, pin, isPinned: () => pinned };
  });

  btn.addEventListener("click", () => {
    const c = cams[0];
    if (!c.isPinned()) map.easeTo({ center: [c.cam.lon, c.cam.lat], duration: 600 });
    c.pin(!c.isPinned());
  });
  onEsc(() => { const c = cams.find(x => x.isPinned()); if (!c) return false; c.pin(false); return true; }, 24);
}
