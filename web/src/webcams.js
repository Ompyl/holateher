// Live streams of stations: icon in the header and on the map, opens a small player (muted). Nothing is loaded from YouTube
// before the click, and closing the player removes it again.
import { $, esc, onEsc } from "./kit/util.js";
import { maplibregl } from "./kit/basemap.js";

const CAMS = [
  { name: "Freilassing station", lat: 47.8368, lon: 12.9770, video: "0MlyBggb_Vo", by: "Stadtwerke Freilassing / RSM Connect" },
];
export const CAM_ICON = `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="6" width="13.5" height="12" rx="2.500" fill="#e6eef0"/>
  <path d="M17 10.500 22 7v10l-5-3.500z" fill="#e6eef0"/><circle cx="6" cy="10" r="1.800" fill="#ff3b3b"/></svg>`;

/** @param {import("maplibre-gl").Map} map */
export function initWebcams(map) {
  const el = $("cam"), btn = $("camBtn");
  let open = /** @type {typeof CAMS[0]|null} */ (null);
  const show = (/** @type {typeof CAMS[0]|null} */ cam) => {
    open = cam;
    el.hidden = !cam;
    btn.classList.toggle("on", !!cam);
    // YouTube needs the referrer to allow the embedding
    el.innerHTML = cam ? `<div class="bar"><b>${esc(cam.name)}</b>
        <a href="https://www.youtube.com/watch?v=${cam.video}" target="_blank" rel="noopener" title="Stream by ${esc(cam.by)}">YouTube ↗</a>
        <button class="close" type="button" title="Close (Esc)">×</button></div>
      <iframe src="https://www.youtube-nocookie.com/embed/${cam.video}?autoplay=1&mute=1&playsinline=1&rel=0" title="Live stream: ${esc(cam.name)}"
        allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>` : "";
  };
  el.addEventListener("click", e => { if (/** @type {HTMLElement} */ (e.target).closest(".close")) show(null); });
  btn.addEventListener("click", () => show(open ? null : CAMS[0]));
  onEsc(() => { if (!open) return false; show(null); return true; }, 24);
  for (const cam of CAMS) {
    const b = document.createElement("button");
    b.type = "button"; b.className = "cam-marker"; b.title = `Live stream: ${cam.name}`; b.innerHTML = CAM_ICON;
    b.addEventListener("click", e => { e.stopPropagation(); show(open === cam ? null : cam); });
    new maplibregl.Marker({ element: b }).setLngLat([cam.lon, cam.lat]).addTo(map);
  }
}
