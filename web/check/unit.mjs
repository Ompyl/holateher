// Unit checks of the kit's time helpers (no browser):  npm test
// DST days have 23 / 25 hours, midnight must stay midnight, days must never be skipped or doubled.
import assert from "node:assert/strict";
import { timeIn, fmtDelay } from "../src/kit/util.js";
import { analyseTrack } from "../src/kit/track.js";
import { layTracks } from "../src/kit/lanes.js";

const T = timeIn("Europe/Vienna");
const hours = iso => (T.midnight(T.shiftDay(iso, 1)) - T.midnight(iso)) / 3600;

assert.equal(hours("2026-03-29"), 23, "spring forward day has 23 hours");
assert.equal(hours("2026-10-25"), 25, "fall back day has 25 hours");
assert.equal(hours("2026-07-01"), 24);
assert.equal(T.isoDay(T.midnight("2026-03-29")), "2026-03-29");
assert.equal(T.isoDay(T.midnight("2026-10-25")), "2026-10-25");
assert.equal(T.isoDay(T.midnight("2026-10-26") - 1), "2026-10-25", "last second of the 25-hour day");
assert.equal(T.hm(T.midnight("2026-10-25")), "00:00");
assert.equal(T.hm(T.midnight("2026-03-30")), "00:00");
// stepping day by day over a year never skips or repeats a day
let d = "2026-01-01";
for (let i = 0; i < 400; i++) {
  const n = T.shiftDay(d, 1);
  assert.equal(T.isoDay(T.midnight(n)), n);
  assert.ok(n > d);
  d = n;
}
// month and year ends
assert.equal(T.shiftDay("2026-12-31", 1), "2027-01-01");
assert.equal(T.shiftDay("2028-03-01", -1), "2028-02-29");
// another zone (the label and day borders follow the app's zone, not the browser's)
const L = timeIn("Europe/Lisbon");
assert.equal((L.midnight("2026-03-30") - L.midnight("2026-03-29")) / 3600, 23);
assert.equal(fmtDelay(0), "on time");
assert.equal(fmtDelay(75), "+1 h 15 min");
assert.equal(fmtDelay(null), "");

// track.js: speed pieces, stand-still (stored as its first and last moment) and gaps
const lon = m => 19 + m / (111195 * Math.cos(47 * Math.PI / 180));   // metres to the east at 47 N
const P = (t, m) => [t, 47, lon(m)];
// 30 s steps of 500 m = 60 km/h, 1 h stand-still, on, 1 h without data while moving 20 km
const tr = analyseTrack([P(0, 0), P(30, 500), P(60, 1000), P(3660, 1000), P(3690, 1500), P(3720, 2000), P(7320, 22000), P(7350, 22500)]);
assert.equal(tr.stops.length, 1, "one stop");
assert.equal(tr.stops[0].s, 3600);
assert.equal(tr.pieces.filter(p => p.gap).length, 1, "only the hour without data is a gap, not the stand-still");
assert.ok(tr.pieces.filter(p => !p.gap).every(p => Math.abs(p.kmh - 60) <= 1), "60 km/h, also right after the stop");
assert.equal(tr.km.toFixed(1), "2.5", "the gap is not counted");
assert.equal(tr.speedAt[3], 0, "standing until the departure");
assert.deepEqual(analyseTrack([]).pieces, []);

// a position sent twice while moving lies on the way in between; a real stop stays one
const M = (t, m, mv = 1) => [t, 47, lon(m), 90, mv], at = pts => analyseTrack(pts).coords.map(c => Math.round((c[0] - 19) * 111195 * Math.cos(47 * Math.PI / 180)));
assert.deepEqual(at([M(0, 0), M(30, 900), M(60, 900), M(90, 2700), M(120, 3600)]), [0, 900, 1800, 2700, 3600], "repeat");
assert.ok(analyseTrack([M(0, 0), M(30, 900), M(60, 900), M(90, 2700), M(120, 3600)]).vmax <= 110, "no 216 km/h after a repeat");
assert.deepEqual(at([M(0, 0), M(30, 900), M(60, 900, 0), M(90, 1000), M(120, 1300)]), [0, 900, 900, 1000, 1300], "stop");
assert.deepEqual(at([M(0, 900), M(30, 900), M(60, 1000)]), [900, 900, 1000], "slow start");

// lanes.js: ways over each other lie side by side, at most two, the newest is never left out
const way = (...runs) => {                       // each run: metres to the east at every step, with its own offset to the north
  let ts = 0;
  return analyseTrack(runs.flatMap(([m0, m1, n = 0, step = 500]) => Array.from({ length: Math.round(Math.abs(m1 - m0) / step) + 1 }, (_, i) =>
    [ts += 30, 47 + n / 110540, lon(m0 + Math.sign(m1 - m0) * i * step)])));
};
const sides = (t, c) => { const n = { "-1": 0, 0: 0, 1: 0 }; for (const l of layTracks(t, c)) n[l.side]++; return n; };
assert.deepEqual(sides(way([0, 10000])), { "-1": 0, 0: 20, 1: 0 }, "alone: on the centre line");
assert.equal(sides(way([0, 10000], [10000, 0]))[1], 40, "out and back: both right of their direction");
const twice = way([0, 10000], [10000, 10000, 3000], [0, 0, 3000], [0, 10000, 20]);
assert.ok(sides(twice)[1] >= 19 && sides(twice)[-1] >= 19, "twice the same direction: newest right, older left");
assert.ok(layTracks(twice).filter(l => l.side === -1).every(l => Math.abs(l.coords[0][1] - (47 + 20 / 110540)) < 1e-6), "the older one follows the line of the newest");
const shunt = way(...Array.from({ length: 10 }, (_, i) => i % 2 ? [3000, 0] : [0, 3000]));
const kept = layTracks(shunt);
assert.ok(kept.length >= 12 && kept.length <= 14, `10 times back and forth: two ways are left (${kept.length} of ${shunt.pieces.length} pieces)`);
assert.equal(kept[kept.length - 1].k, shunt.pieces.length - 1, "the newest one is there");
assert.ok(layTracks(shunt, 20).some(l => l.k === 18 || l.k === 17), "slider in the past: the way right before it is there");
const cross = layTracks(analyseTrack([[0, 47, lon(0)], [30, 47, lon(1000)], [60, 47.005, lon(1000)], [90, 47.005, lon(500)], [120, 46.995, lon(500)]]));
assert.ok(cross.every(l => l.side === 0) && cross.length === 4, "crossing ways stay as they are");
console.log("unit checks OK");
