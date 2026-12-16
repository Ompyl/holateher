"""Normalised SQLite log of the emig feed (data/emig.sqlite), made to keep every update for years.

~850 vehicles every ~28 s, most of them standing. Storing every vehicle in every snapshot would be ~70 M rows a
month, so only changes are written:
  snapshots  one row per upstream file (ts = the feed's lastUpdated, n = vehicles, moving)
  vehicles   one row per vehicle (UIC number): first / last seen, last freight train (number, route, time)
  runs       one row per train run (trainId): number, type, origin, destination, first / last seen
  obs        a vehicle's state from ts on: position (degrees * 1e5 as integers), heading, moving, run, delay.
             Written when the vehicle appears, moves (>= MOVE_M while moving, >= JITTER_M while standing - GPS
             jitter of parked locos is not stored), changes train, moving flag or delay. lat NULL = vehicle left
             the feed.
The state at time t: every vehicle with first_seen <= t <= last_seen, its last row at or before t (one primary key
lookup each, ~1000 lookups). No index on ts: it would double the file.

Store has the interface the server needs: add, snapshot_at, snapshots, first_ts, items_at, history, locos.
"""
import bisect
import math
import os
import sqlite3
import threading

from emig import kind_of
from railkit.snapstore import EmptyResponse

SCHEMA = """
CREATE TABLE IF NOT EXISTS snapshots (ts INTEGER PRIMARY KEY, n INTEGER, moving INTEGER);
CREATE TABLE IF NOT EXISTS vehicles (
  id INTEGER PRIMARY KEY, uic TEXT UNIQUE NOT NULL, first_seen INTEGER, last_seen INTEGER,
  freight_ts INTEGER, freight_number TEXT, freight_origin TEXT, freight_dest TEXT, freight_runs INTEGER DEFAULT 0
);
CREATE TABLE IF NOT EXISTS runs (
  id INTEGER PRIMARY KEY, train_id TEXT UNIQUE NOT NULL, number TEXT, type TEXT, origin TEXT, dest TEXT,
  first_seen INTEGER, last_seen INTEGER
);
CREATE TABLE IF NOT EXISTS obs (
  vehicle INTEGER, ts INTEGER, lat INTEGER, lon INTEGER, heading INTEGER, moving INTEGER, run INTEGER, delay INTEGER,
  PRIMARY KEY (vehicle, ts)
) WITHOUT ROWID;
"""
MOVE_M = 5
JITTER_M = 30
AWAY_M = 100            # a loco was really somewhere else (more than GPS jitter and the wrong "moving" flags it causes)
MOVED_WINDOW = 6 * 3600
E5 = 100000


def dist_m(a, b):
    """Distance of two (lat*1e5, lon*1e5) points in metres (flat, fine for a few km)."""
    dy = (a[0] - b[0]) * 1.1132
    dx = (a[1] - b[1]) * 1.1132 * math.cos(math.radians(a[0] / E5))
    return math.hypot(dx, dy)


def held(r, until, nxt):
    """Did the vehicle really stay at row r until the snapshot `until`, the last one before row nxt? False when it
    would then have jumped to nxt too fast: no new position came in for a while (GPS / radio), it was under way."""
    if nxt is None or nxt[1] is None:
        return True
    kmh = dist_m(r[1:3], nxt[1:3]) / max(1, nxt[0] - until) * 3.6
    return kmh <= (60 if r[4] and until - r[0] > 180 else 25 if r[4] else 160)


class Store:
    def __init__(self, path):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False, timeout=30)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("PRAGMA synchronous=NORMAL")
        self.db.executescript(SCHEMA)
        self.db.commit()
        self.vid = dict(self.db.execute("SELECT uic, id FROM vehicles"))       # uic -> id
        self.uic = {v: k for k, v in self.vid.items()}
        self.rid = {}                                                            # trainId -> run id (recent)
        self.run_info = {}                                                       # run id -> dict (cache)
        self.moved_at = (None, {})                                               # snapshot, vid -> _moved() of the last answer
        self.empty_in_row = 0
        self.last_ts = self.snapshot_at()
        # last written row per vehicle (vid -> (lat, lon, heading, moving, run, delay)) and the current state
        self.prev = {}
        self.cur = {}
        self.changed = {}   # vid -> ts of the last real change (not a keyframe copy); live state only
        if self.last_ts:
            for r in self._rows_at(self.last_ts):
                self.prev[r[0]] = r[2:]
            self.cur = {v: p for v, p in self.prev.items() if p[0] is not None}

    def q(self, sql, *args):
        with self.lock:
            return self.db.execute(sql, args).fetchall()

    # ------------------------------------------------------------ writing
    def _run_id(self, v, ts):
        tid = v["trainId"]
        if not tid:
            return None
        rid = self.rid.get(tid)
        if rid is None:
            row = self.db.execute("SELECT id FROM runs WHERE train_id = ?", (tid,)).fetchone()
            rid = row[0] if row else self.db.execute(
                "INSERT INTO runs (train_id, number, type, origin, dest, first_seen, last_seen) VALUES (?,?,?,?,?,?,?)",
                (tid, v["number"], v["type"], v["origin"], v["dest"], ts, ts)).lastrowid
            if len(self.rid) > 5000:
                self.rid.clear()
            self.rid[tid] = rid
        return rid

    def add(self, ts, vehicles):
        """Store one upstream file. Returns False if this ts is already stored (same file again)."""
        if self.last_ts and ts <= self.last_ts:
            return False
        if not vehicles:
            if self.cur and self.empty_in_row == 0:
                self.empty_in_row += 1
                raise EmptyResponse(f"empty emig answer (last snapshot had {len(self.cur)} vehicles), not stored")
        self.empty_in_row = self.empty_in_row + 1 if not vehicles else 0
        with self.lock, self.db:
            db = self.db
            db.execute("INSERT INTO snapshots VALUES (?,?,?)", (ts, len(vehicles), sum(v["moving"] for v in vehicles)))
            seen = set()
            rows, run_seen, freight = [], {}, []
            for v in vehicles:
                vid = self.vid.get(v["uic"])
                if vid is None:
                    vid = db.execute("INSERT INTO vehicles (uic, first_seen, last_seen) VALUES (?,?,?)",
                                     (v["uic"], ts, ts)).lastrowid
                    self.vid[v["uic"]], self.uic[vid] = vid, v["uic"]
                seen.add(vid)
                rid = self._run_id(v, ts)
                if rid:
                    run_seen[rid] = v
                    if v["type"] == "T":
                        freight.append((ts, v["number"], v["origin"], v["dest"], rid, vid))
                st = (round(v["lat"] * E5), round(v["lon"] * E5),
                      None if v["heading"] is None else round(v["heading"]) % 360, int(v["moving"]), rid, v["delay"])
                p = self.prev.get(vid)
                write = p is None or p[0] is None or p[3:] != st[3:] or \
                    dist_m(p, st) >= (MOVE_M if st[3] or p[3] else JITTER_M)
                if write:
                    if p is None or p[0] is None or p[3:] != st[3:] or dist_m(p, st) >= MOVE_M:
                        self.changed[vid] = ts
                    rows.append((vid, ts) + st)
                    self.prev[vid] = st
                self.cur[vid] = st if write else self.cur.get(vid, st)
            for vid in [v for v in self.cur if v not in seen]:   # left the feed
                rows.append((vid, ts, None, None, None, None, None, None))
                self.prev[vid] = (None,) * 6
                del self.cur[vid]
                self.changed.pop(vid, None)
            db.executemany("INSERT OR REPLACE INTO obs VALUES (?,?,?,?,?,?,?,?)", rows)
            db.executemany("UPDATE vehicles SET last_seen = ? WHERE id = ?", [(ts, vid) for vid in seen])
            db.executemany("UPDATE runs SET last_seen = ?, number = ?, type = ?, origin = ?, dest = ? WHERE id = ?",
                           [(ts, v["number"], v["type"], v["origin"], v["dest"], rid) for rid, v in run_seen.items()])
            for f_ts, num, orig, dest, rid, vid in freight:
                # count a freight run once per vehicle: freight_number changes or a new run starts
                db.execute("""UPDATE vehicles SET freight_runs = freight_runs + (CASE WHEN freight_number IS ? AND
                                freight_ts >= (SELECT first_seen FROM runs WHERE id = ?) THEN 0 ELSE 1 END),
                              freight_ts = ?, freight_number = ?, freight_origin = COALESCE(?, freight_origin),
                              freight_dest = COALESCE(?, freight_dest) WHERE id = ?""",
                           (num, rid, f_ts, num, orig, dest, vid))
        self.last_ts = ts
        for rid in run_seen:
            self.run_info.pop(rid, None)
        return True

    # ------------------------------------------------------------ reading
    def snapshot_at(self, ts=None):
        row = self.q("SELECT MAX(ts) FROM snapshots") if ts is None else self.q("SELECT MAX(ts) FROM snapshots WHERE ts <= ?", ts)
        return row[0][0] if row and row[0][0] is not None else None

    def snapshots(self, start, stop):
        return [r[0] for r in self.q("SELECT ts FROM snapshots WHERE ts BETWEEN ? AND ? ORDER BY ts", start, stop)]

    def first_ts(self):
        return self.q("SELECT MIN(ts) FROM snapshots")[0][0]

    def _rows_at(self, snap):
        """Last obs row per vehicle at snap (incl. 'left' markers): [(vid, ts, lat, lon, heading, moving, run, delay)]"""
        out = []
        vids = [r[0] for r in self.db.execute("SELECT id FROM vehicles WHERE first_seen <= ? AND last_seen >= ?", (snap, snap))]
        for vid in vids:
            r = self.db.execute("SELECT vehicle, ts, lat, lon, heading, moving, run, delay FROM obs "
                                "WHERE vehicle = ? AND ts <= ? ORDER BY ts DESC LIMIT 1", (vid, snap)).fetchone()
            if r:
                out.append(r)
        return out

    def _runs(self, ids):
        need = [i for i in ids if i and i not in self.run_info]
        for k in range(0, len(need), 500):
            part = need[k:k + 500]
            for r in self.db.execute(f"SELECT id, train_id, number, type, origin, dest, first_seen, last_seen FROM runs "
                                     f"WHERE id IN ({','.join('?' * len(part))})", part):
                self.run_info[r[0]] = {"trainId": r[1], "number": r[2], "type": r[3], "origin": r[4], "dest": r[5],
                                       "runFirst": r[6], "runLast": r[7]}
        if len(self.run_info) > 20000:
            self.run_info.clear()
        return self.run_info

    def _moved(self, vid, snap, pos):
        """When did the vehicle arrive at its place `pos`? Time of the row after the last one more than AWAY_M away,
        None = it has been standing there for the whole MOVED_WINDOW before snap (or since it appeared)."""
        rows = self.db.execute("SELECT ts, lat, lon FROM obs WHERE vehicle = ? AND ts <= ? AND ts >= COALESCE((SELECT MAX(ts) "
                               "FROM obs WHERE vehicle = ? AND ts <= ?), 0) ORDER BY ts DESC",
                               (vid, snap, vid, snap - MOVED_WINDOW))
        arrived = None
        for ts, lat, lon in rows:
            if lat is None:
                continue
            if dist_m((lat, lon), pos) > AWAY_M:
                return arrived
            arrived = ts
        return None

    def items_at(self, snap):
        """All vehicles listed at snap: [{id (UIC), kind, lat, lon, bearing, moving, since, number, type, origin,
        dest, delay, moved}]. since = time of the vehicle's last stored change; moved (only without a train) = see _moved()."""
        with self.lock:
            if snap == self.last_ts:
                rows = [(v, self.changed.get(v)) + st for v, st in self.cur.items()]
            else:
                rows = [(r[0], None) + r[2:] for r in self._rows_at(snap) if r[2] is not None]
            runs = self._runs({r[6] for r in rows})
            if self.moved_at[0] != snap:
                self.moved_at = (snap, {r[0]: self._moved(r[0], snap, r[2:4]) for r in rows if not r[6]})
            moved = self.moved_at[1]
        out = []
        for vid, ts, lat, lon, hd, mv, run, delay in rows:
            it = {"id": self.uic.get(vid), "lat": lat / E5, "lon": lon / E5, "bearing": hd, "moving": bool(mv),
                  "since": ts, "delay": delay, "number": None, "type": None, "origin": None, "dest": None}
            if run and run in runs:
                ri = runs[run]
                it.update(number=ri["number"], type=ri["type"], origin=ri["origin"], dest=ri["dest"], trainId=ri["trainId"])
            else:
                it["moved"] = moved.get(vid)
            it["kind"] = kind_of({"type": it["type"], "trainId": it.get("trainId")})
            out.append(it)
        return out

    def history(self, uic, start, stop):
        """Positions of one vehicle in [start, stop]: rows [ts, lat, lon, bearing, moving, run, delay]
        (lat None = left the feed) plus the runs they belong to.

        Only changes are stored, so the moments in between are filled in here: the state at start, the last snapshot
        before the state changed (end of a stand-still, end of a run) and the last snapshot in the range."""
        vid = self.vid.get(uic)
        if vid is None:
            return None
        cols = "ts, lat, lon, heading, moving, run, delay"
        with self.lock:
            before = self.db.execute(f"SELECT {cols} FROM obs WHERE vehicle = ? AND ts < ? ORDER BY ts DESC LIMIT 1",
                                     (vid, start)).fetchone()
            rows = self.db.execute(f"SELECT {cols} FROM obs WHERE vehicle = ? AND ts BETWEEN ? AND ? ORDER BY ts",
                                   (vid, start, stop)).fetchall()
            snaps = [r[0] for r in self.db.execute("SELECT ts FROM snapshots WHERE ts BETWEEN ? AND ? ORDER BY ts", (start, stop))]
            runs = self._runs({r[5] for r in rows + ([before] if before else [])})
            runs = {rid: runs[rid] for rid in {r[5] for r in rows + ([before] if before else [])} if rid in runs}
        if before and before[1] is not None and snaps and (not rows or rows[0][0] > snaps[0]):
            rows = [(snaps[0],) + before[1:]] + rows
        out = []
        for k, r in enumerate(rows):
            out.append(r)
            if r[1] is None:
                continue
            nxt = rows[k + 1] if k + 1 < len(rows) else None
            i = bisect.bisect_left(snaps, nxt[0]) - 1 if nxt else len(snaps) - 1
            if i >= 0 and snaps[i] > r[0] and held(r, snaps[i], nxt):
                out.append((snaps[i],) + r[1:])
        pts = [[r[0], None if r[1] is None else r[1] / E5, None if r[2] is None else r[2] / E5] + list(r[3:]) for r in out]
        return {"points": pts, "runs": runs}

    def vehicle(self, uic):
        r = self.q("SELECT uic, first_seen, last_seen, freight_ts, freight_number, freight_origin, freight_dest, "
                   "freight_runs FROM vehicles WHERE uic = ?", uic)
        if not r:
            return None
        return dict(zip(("id", "firstSeen", "lastSeen", "freightTs", "freightNumber", "freightOrigin", "freightDest",
                         "freightRuns"), r[0]))

    def days(self, uic):
        """Local days are made in the frontend; here: unix times of the vehicle's rows bucketed per 6 h (small)."""
        vid = self.vid.get(uic)
        if vid is None:
            return []
        return [r[0] for r in self.q("SELECT DISTINCT ts / 21600 * 21600 FROM obs WHERE vehicle = ? AND lat IS NOT NULL "
                                     "ORDER BY 1", vid)]

    def locos(self):
        """Every vehicle that ever ran a freight train (T), newest first."""
        rows = self.q("SELECT uic, first_seen, last_seen, freight_ts, freight_number, freight_origin, freight_dest, "
                      "freight_runs FROM vehicles WHERE freight_ts IS NOT NULL ORDER BY freight_ts DESC")
        return [dict(zip(("id", "firstSeen", "lastSeen", "freightTs", "freightNumber", "freightOrigin", "freightDest",
                          "freightRuns"), r)) for r in rows]
