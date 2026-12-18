// The own position on the map: a button above the railway lines button. The position stays in the browser, nothing is sent.
// Once switched on it comes back with the next visit, but only if the browser does not have to ask for permission again.
import { maplibregl } from "./kit/basemap.js";

const ICON = `<svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.900" stroke-linecap="round">
  <circle cx="12" cy="12" r="6.500"/><circle class="dot" cx="12" cy="12" r="2.500" fill="currentColor" stroke="none"/><path d="M12 2v3.500M12 18.500V22M2 12h3.500M18.500 12H22"/></svg>`;

/**
 * @param {import("maplibre-gl").Map} map @param {{get: Function, set: Function}} st
 * @returns {{available: boolean, on: boolean, toggle: (on?: boolean) => void, onChange: (on: boolean) => void}}
 */
export function initLocation(map, st) {
  const box = document.createElement("div"), btn = document.createElement("button"), msg = document.createElement("span");
  box.id = "loc"; box.className = "maplibregl-ctrl";
  btn.type = "button"; btn.className = "railbtn"; btn.innerHTML = ICON;
  msg.setAttribute("role", "status"); msg.hidden = true;
  box.append(msg, btn);
  const api = { available: isSecureContext && "geolocation" in navigator, on: false, toggle, onChange: (/** @type {boolean} */ _on) => {} };
  if (!api.available) return api;                       // plain http: browsers give no position
  map.addControl({ onAdd: () => box, onRemove: () => box.remove() }, "bottom-right");

  const el = document.createElement("div");
  el.className = "loc-dot";
  const dot = new maplibregl.Marker({ element: el });
  /** @type {any} */
  const none = { type: "FeatureCollection", features: [] };
  map.addSource("loc", { type: "geojson", data: none });
  map.addLayer({ id: "loc-accuracy", type: "circle", source: "loc", paint: {
    // radius in metres: pixels double with every zoom
    "circle-radius": ["interpolate", ["exponential", 2], ["zoom"], 0, ["get", "r0"], 22, ["*", ["get", "r0"], 2 ** 22]],
    "circle-color": "#4aa3ff", "circle-opacity": 0.14, "circle-stroke-color": "#4aa3ff", "circle-stroke-width": 1, "circle-stroke-opacity": 0.5 } });

  let watch = 0, timer = 0, centre = false, seen = false;
  function render() {
    btn.classList.toggle("on", api.on);
    btn.classList.toggle("wait", api.on && !seen);
    btn.title = api.on ? "Hide my location" : "Show my location";
    btn.setAttribute("aria-label", "My location"); btn.setAttribute("aria-pressed", String(api.on));
    api.onChange(api.on);
  }
  function say(/** @type {string} */ text) {
    msg.textContent = text; msg.hidden = false;
    clearTimeout(timer); timer = setTimeout(() => { msg.hidden = true; }, 5000);
  }
  function stop() {
    navigator.geolocation.clearWatch(watch);
    api.on = seen = false;
    dot.remove(); /** @type {any} */ (map.getSource("loc")).setData(none);
    render();
  }
  function start(/** @type {boolean} */ go) {
    api.on = true; centre = go; msg.hidden = true;
    render();
    watch = navigator.geolocation.watchPosition(p => {
      if (!api.on) return;
      const { latitude: lat, longitude: lon, accuracy } = p.coords;
      dot.setLngLat([lon, lat]).addTo(map);
      /** @type {any} */ (map.getSource("loc")).setData({ type: "Feature", geometry: { type: "Point", coordinates: [lon, lat] },
        properties: { r0: accuracy / (78271.517 * Math.cos(lat * Math.PI / 180)) } });
      if (!seen) { seen = true; st.set("location", true); render(); }
      if (centre) { centre = false; map.flyTo({ center: [lon, lat], zoom: Math.max(map.getZoom(), 10) }); }
    }, e => {
      if (e.code === e.PERMISSION_DENIED) { stop(); st.set("location", false); say("Location is blocked in the browser"); }
      else if (!seen) { stop(); say("No location found"); }           // a lost signal later on: the last position stays
    }, { enableHighAccuracy: true, maximumAge: 10000, timeout: 30000 });
  }
  function toggle(on = !api.on) {
    if (on === api.on) return;
    if (on) start(true); else { stop(); st.set("location", false); }
  }
  btn.addEventListener("click", () => {
    // moved away from the dot: the first click goes back to it
    if (api.on && seen && !map.getBounds().contains(dot.getLngLat())) { map.flyTo({ center: dot.getLngLat() }); return; }
    toggle();
  });
  render();
  if (st.get("location", false)) navigator.permissions?.query({ name: "geolocation" }).then(p => { if (p.state === "granted" && !api.on) start(false); }, () => {});
  return api;
}
