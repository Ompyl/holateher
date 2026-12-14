// Unit checks of the kit's time helpers (no browser):  npm test
// DST days have 23 / 25 hours, midnight must stay midnight, days must never be skipped or doubled.
import assert from "node:assert/strict";
import { timeIn, fmtDelay } from "../src/kit/util.js";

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
console.log("unit checks OK");
