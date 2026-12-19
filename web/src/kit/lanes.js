// Ways that run over each other are laid side by side in two lanes. No map in here, used by track.js.
//
// The newest pass keeps its own geometry and is the centre line; older passes along it take over that geometry. Every pass
// takes the other lane than the next newer one, so the two newest lie side by side and older ones exactly below them. The
// place of a way does not depend on the time slider: only which ways are visible does (track.js).
const NEAR_M = 120;              // same railway line: two passes have their points at different places, which cuts curves differently
const MAX_TURN = Math.cos(40 * Math.PI / 180);
const CELL_M = 500, MAX_STEPS = 80;
const ALONE_M = 2000;            // a shorter stretch alone between two shared ones keeps its lane
const TAPER_M = 500, TAPER = 6;  // from the centre line into a lane: over this length, in so many steps

/**
 * @typedef {{ax: number, ay: number, bx: number, by: number, dx: number, dy: number, len: number, prev: number, next: number,
 *   paired: boolean, used: Array<[number, number, number, number]>}} Seg   part of a centre line; prev / next in time, -1 = end;
 *   used: [from, to, lane, piece] of the passes laid so far, lane 1 = right of the direction of the centre line
 */

/**
 * @param {{coords: Array<[number, number]>, pieces: Array<{i: number, j: number, gap: boolean}>}} t  from analyseTrack
 * @returns {Array<{k: number, side: number, order: number, by: number, coords: Array<[number, number]>}>}  in time order;
 *   k = index of the piece; side: 1 = right of its direction, -1 = left, 0 = alone, between = on the way into a lane;
 *   order: higher = newer, the same within one run; by: the next newer piece that lies on it, -1 = none
 */
export function layTracks(t) {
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

  /** @typedef {{k: number, coords: Array<number[]>, parts: Array<[number, number, number]>, same: boolean, own: number, ux: number, uy: number, len: number, side: number, by: number}} Laid */
  /** @type {Array<Laid|null>} */
  const res = new Array(t.pieces.length).fill(null);
  // 1. geometry, newest first: along a centre line that is there, else a new part of one
  for (let k = t.pieces.length - 1; k >= 0; k--) {
    const p = t.pieces[k];
    if (p.gap) continue;
    const [ax, ay] = xy[p.i], [bx, by] = xy[p.j], len = Math.hypot(bx - ax, by - ay) || 1, ux = (bx - ax) / len, uy = (by - ay) / len;
    const a = snap(ax, ay, ux, uy), b = a && snap(bx, by, ux, uy), m = b && snap((ax + bx) / 2, (ay + by) / 2, ux, uy);
    const base = { k, ux, uy, len, side: 0, by: -1 };
    if (a && b && m) {
      const w = walk(a, b, len * 1.6 + 2 * NEAR_M);
      const parts = w ? w.parts : /** @type {Array<[number, number, number]>} */ ([[m.s, 0, 1]]);
      for (const [s] of parts) segs[s].paired = true;
      res[k] = { ...base, own: -1, parts, same: w && a.s !== b.s ? w.fwd : segs[m.s].dx * ux + segs[m.s].dy * uy > 0, coords: w ? w.pts : [[a.x, a.y], [b.x, b.y]] };
      continue;
    }
    const s = segs.length, next = res[k + 1]?.own ?? -1;
    segs.push({ ax, ay, bx, by, dx: ux, dy: uy, len, prev: -1, next, paired: false, used: [] });
    if (next >= 0) segs[next].prev = s;
    for (const c of cells(ax, ay, bx, by)) { const l = grid.get(c); if (l) l.push(s); else grid.set(c, [s]); }
    res[k] = { ...base, own: s, parts: [[s, 0, 1]], same: true, coords: [[ax, ay], [bx, by]] };
  }

  // 2. runs: without a gap and without turning round
  /** @type {Laid[][]} */
  const runs = [];
  /** @type {Laid|null} */
  let last = null;
  for (const r of res) {
    if (r) { if (last && last.ux * r.ux + last.uy * r.uy > 0) runs[runs.length - 1].push(r); else runs.push([r]); }
    last = r;
  }

  // 3. lanes, newest first: one for a whole stretch, the other one than that of the next newer pass (on most of its length)
  const shared = (/** @type {Laid} */ r) => r.own < 0 || segs[r.own].paired;
  for (const run of [...runs].reverse()) {
    const on = run.map(shared);
    for (let i = 0; i < on.length; i++) {
      if (on[i] || !i) continue;
      let j = i, m = 0;
      while (j < on.length && !on[j]) m += run[j++].len;
      if (j < on.length && m < ALONE_M) on.fill(true, i, j);
      i = j;
    }
    for (let i = run.length - 1; i >= 0; i--) {
      if (!on[i]) continue;
      let h = i, right = 0;
      while (h > 0 && on[h - 1]) h--;
      const stretch = run.slice(h, i + 1);
      for (const r of stretch) for (const [s, f0, f1] of r.parts) {
        const u = segs[s].used.filter(x => x[0] <= (f0 + f1) / 2 && x[1] >= (f0 + f1) / 2).pop();
        if (u) right += u[2] * (r.same ? 1 : -1) * (f1 - f0) * segs[s].len;
      }
      for (const r of stretch) {
        r.side = right > 0 ? -1 : 1;
        const lane = r.side * (r.same ? 1 : -1);
        // only if all of it is covered; then from the moment the last part is
        const over = r.parts.map(([s, f0, f1]) => segs[s].used.filter(x => x[2] === lane && x[0] <= (f0 + f1) / 2 && x[1] >= (f0 + f1) / 2).pop()?.[3] ?? -1);
        r.by = over.includes(-1) ? -1 : Math.max(...over);
      }
      for (const r of stretch) for (const [s, f0, f1] of r.parts) segs[s].used.push([f0, f1, r.side * (r.same ? 1 : -1), r.k]);
      i = h;
    }
  }

  // 4. out: every piece starts where the one before ends; into a lane step by step
  const out = [], lonLat = (/** @type {number[]} */ q) => /** @type {[number, number]} */ ([q[0] / kx, q[1] / ky]);
  runs.forEach((run, order) => run.forEach((r, n) => {
    const before = run[n - 1] || (res[r.k - 1] ?? null), after = run[n + 1];
    if (before) {
      r.coords = [before.coords[before.coords.length - 1], ...r.coords.slice(1)];       // instead of its own start: no hook between two lines
    }
    const put = (/** @type {number} */ side, /** @type {Array<number[]>} */ c) => out.push({ k: r.k, side, order, by: r.by, coords: c.map(lonLat) });
    const s0 = run[n - 1]?.side || 0, s1 = after?.side || 0;
    if (r.side || (!s0 && !s1)) return void put(r.side, r.coords);
    // alone, next to a shared stretch: cut the ends into small steps
    const [a, b] = [r.coords[0], r.coords[r.coords.length - 1]], f = Math.min(TAPER_M / (Math.hypot(b[0] - a[0], b[1] - a[1]) || 1), 0.5);
    if (r.coords.length > 2) return void put(0, r.coords);
    const at = (/** @type {number} */ x) => [a[0] + (b[0] - a[0]) * x, a[1] + (b[1] - a[1]) * x];
    if (s0) for (let i = 0; i < TAPER; i++) put(s0 * (1 - (i + 1) / (TAPER + 1)), [at(f * i / TAPER), at(f * (i + 1) / TAPER)]);
    if ((s0 ? f : 0) < (s1 ? 1 - f : 1)) put(0, [at(s0 ? f : 0), at(s1 ? 1 - f : 1)]);
    if (s1) for (let i = 0; i < TAPER; i++) put(s1 * (i + 1) / (TAPER + 1), [at(1 - f + f * i / TAPER), at(1 - f + f * (i + 1) / TAPER)]);
  }));
  return out;
}
