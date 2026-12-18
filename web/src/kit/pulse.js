// A soft glow that swells and fades, as a map image: around the selected vehicle (icons.js) and the marker of the opened one
// (track.js). One image per colour. It stands still while the tab is hidden, when paused and with "reduced motion".
const SIZE = 128, FPS = 20, PERIOD = 1.8;   // canvas px (= 64 px at pixel ratio 2), s per pulse

/** @param {CanvasRenderingContext2D} g @param {string} color "#rrggbb" @param {number} k 0 (small, faint) - 1 (large, bright) */
function draw(g, color, k) {
  const c = SIZE / 2, r = c * (0.78 + 0.22 * k), a = 0.6 + 0.4 * k;
  const hex = (/** @type {number} */ x) => color + Math.round(x * a * 255).toString(16).padStart(2, "0");
  g.clearRect(0, 0, SIZE, SIZE);
  const f = g.createRadialGradient(c, c, 0, c, c, r);
  f.addColorStop(0, hex(0.9)); f.addColorStop(0.5, hex(0.85)); f.addColorStop(0.75, hex(0.4)); f.addColorStop(1, hex(0));
  g.fillStyle = f;
  g.fillRect(0, 0, SIZE, SIZE);
  return g.getImageData(0, 0, SIZE, SIZE);
}

/** @type {WeakMap<object, Map<string, {name: string, users: Array<() => boolean>, on: boolean}>>} */
const known = new WeakMap();
/**
 * @param {import("maplibre-gl").Map} map @param {string} color "#rrggbb"
 * @param {() => boolean} needed  false: this user shows no glow at the moment
 * @returns {{name: string, animate: (on: boolean) => void}}  name of the image, 64 px wide at icon-size 1
 */
export function pulseImage(map, color, needed) {
  const all = known.get(map) || new Map();
  known.set(map, all);
  let p = all.get(color);
  if (!p) {
    const c = document.createElement("canvas");
    c.width = c.height = SIZE;
    const g = /** @type {CanvasRenderingContext2D} */ (c.getContext("2d", { willReadFrequently: true }));
    const still = matchMedia("(prefers-reduced-motion: reduce)"), me = p = { name: `rm-pulse-${color.slice(1)}`, users: [], on: true };
    all.set(color, p);
    map.addImage(p.name, draw(g, color, 1), { pixelRatio: 2 });
    setInterval(() => {
      if (!me.on || document.hidden || still.matches || !me.users.some(f => f())) return;
      map.updateImage(me.name, draw(g, color, 0.5 - 0.5 * Math.cos(performance.now() / 1000 / PERIOD * 2 * Math.PI)));
      map.triggerRepaint();                          // updateImage alone does not draw a new frame
    }, 1000 / FPS);
  }
  p.users.push(needed);
  const q = p;
  return { name: q.name, animate(on) { q.on = on; } };
}
