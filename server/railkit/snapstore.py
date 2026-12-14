"""SQLite log of snapshots for time travel.

Generic schema (good up to a few hundred items per snapshot and a few hundred snapshots a day):
  snapshots  ts (unix time of the poll) PRIMARY KEY, n (items), meta (JSON, optional)
  items      (ts, key) -> data (JSON of the item as the page needs it)
For big feeds normalise like holavlak/store.py (static train info once, only positions per snapshot).
"""
import json
import os
import sqlite3
import threading


class EmptyResponse(ValueError):
    """The upstream answered with no items although the last snapshot had some (outage, maintenance page, changed
    format). Not stored, so the map and the history do not go blank; the poller counts it as an error (backoff).
    A second empty answer in a row is stored (maybe really nothing runs, e.g. at night)."""


class SnapStore:
    def __init__(self, path):
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        self.lock = threading.Lock()
        self.db = sqlite3.connect(path, check_same_thread=False, timeout=30)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS snapshots (ts INTEGER PRIMARY KEY, n INTEGER, meta TEXT);
            CREATE TABLE IF NOT EXISTS items (ts INTEGER, key TEXT, data TEXT, PRIMARY KEY (ts, key)) WITHOUT ROWID;
            CREATE INDEX IF NOT EXISTS items_key ON items (key, ts);
        """)
        self.db.commit()
        self.empty_in_row = 0

    def add(self, ts, items, key="id", meta=None, allow_empty=False, require_coords=True):
        """Store one snapshot: items = list of dicts, each with a unique item[key].
        Items without the key (or, with require_coords, without lat/lon) are dropped; an unexpected empty answer
        raises EmptyResponse."""
        items = [it for it in items if it.get(key) is not None and
                 (not require_coords or (it.get("lat") is not None and it.get("lon") is not None))]
        if not items and not allow_empty:
            last = self.q("SELECT n FROM snapshots ORDER BY ts DESC LIMIT 1")
            if last and last[0][0] and self.empty_in_row == 0:
                self.empty_in_row += 1
                raise EmptyResponse(f"empty upstream answer (last snapshot had {last[0][0]} items), not stored")
        self.empty_in_row = self.empty_in_row + 1 if not items else 0
        with self.lock, self.db:
            self.db.execute("INSERT OR REPLACE INTO snapshots VALUES (?, ?, ?)",
                            (ts, len(items), json.dumps(meta) if meta else None))
            self.db.executemany("INSERT OR REPLACE INTO items VALUES (?, ?, ?)",
                                [(ts, str(it[key]), json.dumps(it, ensure_ascii=False, separators=(",", ":"))) for it in items])

    def q(self, sql, *args):
        with self.lock:
            return self.db.execute(sql, args).fetchall()

    def snapshot_at(self, ts=None):
        """Latest snapshot at or before ts (None = latest of all)."""
        row = self.q("SELECT MAX(ts) FROM snapshots") if ts is None else self.q("SELECT MAX(ts) FROM snapshots WHERE ts <= ?", ts)
        return row[0][0] if row and row[0][0] is not None else None

    def snapshots(self, start, stop):
        return [r[0] for r in self.q("SELECT ts FROM snapshots WHERE ts BETWEEN ? AND ? ORDER BY ts", start, stop)]

    def first_ts(self):
        return self.q("SELECT MIN(ts) FROM snapshots")[0][0]

    def items_at(self, snap):
        return [json.loads(r[0]) for r in self.q("SELECT data FROM items WHERE ts = ?", snap)]

    def history(self, key, limit=2000):
        """All stored versions of one item: [{"ts": ..., **item}] oldest first."""
        rows = self.q("SELECT ts, data FROM items WHERE key = ? ORDER BY ts DESC LIMIT ?", str(key), limit)
        return [{"ts": ts, **json.loads(d)} for ts, d in reversed(rows)]
