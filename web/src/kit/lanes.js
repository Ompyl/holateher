// Ways that run over each other are laid side by side: at most two, the newest passes; older ones of the same place are left
// out (shunting back and forth would fill the screen). No map in here, used by track.js.
//
// The newest pass keeps its own geometry and is the centre line. An older pass along it takes over that geometry, so both
// run parallel without touching: the newest to its right, the older one on the other side.
const NEAR_M = 120;              // same railway line: two passes have their points at different places, which cuts curves differently
const MAX_TURN = Math.cos(40 * Math.PI / 180);
const CELL_M = 500, MAX_STEPS = 80;

/**
 * @typedef {{ax: number, ay: number, bx: number, by: number, dx: number, dy: number, len: number, prev: number, next: number,
 *   paired: boolean, taken: Array<[number, number]>}} Seg   part of a centre line; prev / next in time, -1 = end
 */

/**
 * @param {{coords: Array<[number, number]>, pieces: Array<{i: number, j: number, gap: boolean}>}} t  from analyseTrack
 * @param {number} [cursor]  the pieces up to this point count as the newest, the later ones come after them
 * @returns {Array<{k: number, side: -1|0|1, order: number, coords: Array<[number, number]>}>}  in time order; k = index of
 *   the piece, side: 1 = right of its direction, -1 = left, 0 = alone; order: higher = newer, the same within one stretch
 */
export function layTracks(t, cursor = Infinity) {
  if (!t.coords.length) return [];
  const kx = 111320 * Math.cos(t.coords[0][1] * Math.PI / 180), ky = 110540;
  const xy = t.coords.map(c => [c[0] * kx, c[1] * ky]);
  /** @type {Seg[]} */
  const segs = [];
  /** @type {Map<string, number[]>} */
  const grid = new Map();
  const cells = (/** @type {number} */ ax, /** @type {number} */ ay, /** @type {number} */ bx, /** @type {number} */ by) => {
    const n = Math.ceil(Math.hypot(bx - ax, by - ay) / (CELL_M / 2)) || 1, out = new Set();
    for (let i = 0; i <= n; i++) out.add(`${Math.floor((ax + (bx - ax) * i / n) / CELL_M)} ${Math.floor((ay + (by - ay) * i / n) / CELL_M)}`);
    return out;
  };
  /** nearest place on a centre line that runs in about the direction (ux, uy) or against it */
  const snap = (/** @type {number} */ x, /** @type {number} */ y, /** @type {number} */ ux, /** @type {number} */ uy) => {
    const cx = Math.floor(x / CELL_M), cy = Math.floor(y / CELL_M);
    let best = null, d0 = NEAR_M;
    for (let gx = cx - 1; gx <= cx + 1; gx++) for (let gy = cy - 1; gy <= cy + 1; gy++) for (const s of grid.get(`${gx} ${gy}`) || []) {
      const g = segs[s];
      if (Math.abs(g.dx * ux + g.dy * uy) < MAX_TURN) continue;
      let f = ((x - g.ax) * g.dx + (y - g.ay) * g.dy) / g.len;
      if ((f < -1e-6 && g.prev < 0) || (f > 1 + 1e-6 && g.next < 0)) continue;          // beyond the end of the line
      f = Math.max(0, Math.min(1, f));
      const px = g.ax + (g.bx - g.ax) * f, py = g.ay + (g.by - g.ay) * f, d = Math.hypot(px - x, py - y);
      if (d < d0) { d0 = d; best = { s, f, x: px, y: py }; }
    }
    return best;
  };
  /** @typedef {NonNullable<ReturnType<typeof snap>>} Spot */
  /** along the centre line from a to b: corners and used parts, null = not connected or a detour */
  const walk = (/** @type {Spot} */ a, /** @type {Spot} */ b, /** @type {number} */ max) => {
    for (const fwd of a.s === b.s ? [b.f >= a.f] : [true, false]) {
      const pts = [[a.x, a.y]], parts = /** @type {Array<[number, number, number]>} */ ([]);
      let s = a.s, f = a.f, m = 0;
      for (let n = 0; n < MAX_STEPS && s >= 0; n++) {
        const g = segs[s], to = s === b.s ? b.f : fwd ? 1 : 0;
        m += Math.abs(to - f) * g.len;
        if (m > max) break;
        parts.push([s, Math.min(f, to), Math.max(f, to)]);
        if (s === b.s) { pts.push([b.x, b.y]); return { pts, parts, fwd }; }
        pts.push(fwd ? [g.bx, g.by] : [g.ax, g.ay]);
        s = fwd ? g.next : g.prev; f = fwd ? 0 : 1;
      }
    }
    return null;
  };

  /** @type {Array<{k: number, seg: number, side: -1|0|1, coords: Array<[number, number]>}|null>} */
  const res = new Array(t.pieces.length).fill(null);
  const own = new Array(t.pieces.length).fill(-1);           // piece -> its centre line segment
  const all = t.pieces.map((_, k) => k), done = all.filter(k => t.pieces[k].j <= cursor).reverse(), later = all.filter(k => t.pieces[k].j > cursor).reverse();
  for (const k of [...done, ...later]) {
    const p = t.pieces[k];
    if (p.gap) continue;
    const [ax, ay] = xy[p.i], [bx, by] = xy[p.j], len = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / len, uy = (by - ay) / len;
    const a = snap(ax, ay, ux, uy), b = a && snap(bx, by, ux, uy), m = b && snap((ax + bx) / 2, (ay + by) / 2, ux, uy);
    if (a && b && m) {
      if (segs[m.s].taken.some(([f0, f1]) => m.f >= f0 && m.f <= f1)) continue;           // already two ways here
      const w = walk(a, b, len * 1.6 + 2 * NEAR_M);
      for (const [s, f0, f1] of w ? w.parts : /** @type {Array<[number, number, number]>} */ ([[m.s, 0, 1]])) { segs[s].paired = true; segs[s].taken.push([f0, f1]); }
      const same = w && a.s !== b.s ? w.fwd : segs[m.s].dx * ux + segs[m.s].dy * uy > 0;
      res[k] = { k, seg: -1, side: same ? -1 : 1, coords: (w ? w.pts : [[a.x, a.y], [b.x, b.y]]).map(q => /** @type {[number, number]} */ ([q[0] / kx, q[1] / ky])) };
      continue;
    }
    const s = segs.length, next = own[k + 1] ?? -1, prev = own[k - 1] ?? -1;
    segs.push({ ax, ay, bx, by, dx: ux, dy: uy, len, prev, next, paired: false, taken: [] });
    if (next >= 0) segs[next].prev = s;
    if (prev >= 0) segs[prev].next = s;
    own[k] = s;
    for (const c of cells(ax, ay, bx, by)) { const l = grid.get(c); if (l) l.push(s); else grid.set(c, [s]); }
    res[k] = { k, seg: s, side: 0, coords: [t.coords[p.i], t.coords[p.j]] };
  }

  const out = [];
  let order = 0, last = null;
  for (const r of res) {
    if (!r) { last = null; continue; }
    if (r.seg >= 0 && segs[r.seg].paired) r.side = 1;
    if (!last || last.side !== r.side || (last.seg < 0) !== (r.seg < 0)) order++;
    out.push({ k: r.k, side: r.side, order, coords: r.coords });
    last = r;
  }
  return out;
}
