// A small animated exhaust cloud for diesel locos (icons.js, item.smoke). Few frames per second on purpose: every new
// frame makes the map repaint. It stands still while the tab is hidden, when paused and with "reduced motion".
const SIZE = 96, PUFFS = 7, FPS = 8, PERIOD = 3.4;   // canvas px (= 48 px at pixel ratio 2), puffs at once, s per puff
export const SMOKE_VARIANTS = 3;                     // out of step, else all locos would puff at the same moment

const smooth = (/** @type {number} */ x) => Math.min(1, Math.max(0, x));
/** @param {CanvasRenderingContext2D} g @param {number} t seconds @param {number} variant */
function draw(g, t, variant) {
  g.clearRect(0, 0, SIZE, SIZE);
  for (let i = 0; i < PUFFS; i++) {
    const a = (t / PERIOD + i / PUFFS + variant * 0.37) % 1;         // age 0-1
    const x = SIZE * (0.44 + 0.3 * a * a + 0.03 * Math.sin(i * 2.4 + a * 5)), y = SIZE * (0.92 - 0.66 * a), r = SIZE * (0.07 + 0.17 * a);
    const alpha = 0.8 * smooth(a / 0.12) * smooth((1 - a) / 0.6);
    const f = g.createRadialGradient(x, y, 0, x, y, r);
    f.addColorStop(0, `rgba(38,38,40,${alpha})`); f.addColorStop(0.6, `rgba(52,52,55,${alpha * 0.75})`); f.addColorStop(1, "rgba(70,70,74,0)");
    g.fillStyle = f;
    g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();
  }
  return g.getImageData(0, 0, SIZE, SIZE);
}

/**
 * Register the images "rm-smoke-0…" and keep them moving.
 * @param {import("maplibre-gl").Map} map @param {() => boolean} needed  false: nothing to animate at the moment
 */
export function smokeImages(map, needed) {
  const c = document.createElement("canvas");
  c.width = c.height = SIZE;
  const g = /** @type {CanvasRenderingContext2D} */ (c.getContext("2d", { willReadFrequently: true }));
  for (let v = 0; v < SMOKE_VARIANTS; v++) map.addImage(`rm-smoke-${v}`, draw(g, 1, v), { pixelRatio: 2 });
  const still = matchMedia("(prefers-reduced-motion: reduce)");
  let on = true;
  setInterval(() => {
    if (!on || document.hidden || still.matches || !needed()) return;
    for (let v = 0; v < SMOKE_VARIANTS; v++) map.updateImage(`rm-smoke-${v}`, draw(g, performance.now() / 1000, v));
    map.triggerRepaint();                            // updateImage alone does not draw a new frame
  }, 1000 / FPS);
  return { /** @param {boolean} x */ animate(x) { on = x; } };
}
