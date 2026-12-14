"""Detail requests to the upstream (e.g. the passed stations of one train), only when somebody clicks a train.

The upstream sees at most:
  - one request per item and MIN_AGE seconds (the same train clicked again: answered from the stored copy),
  - one request at a time per item (two viewers clicking the same train together share one request),
  - LIMIT requests per WINDOW seconds overall (a crawler or many viewers cannot flood the upstream);
    over the limit the stored copy is returned with a note.
History (ts given): only stored copies, never a new request.
Every fetched detail is stored (SQLite, <data>/details.sqlite), so time travel can show it later.

    details = Details(os.path.join(DATA, "details.sqlite"), fetch=lambda key: get_json(f"{UPSTREAM}/{key}"))
    details.get("freight:123")            # live: maybe a new request
    details.get("freight:123", ts=...)    # history: stored copy at or before ts
"""
import json
import os
import sqlite3
import threading
import time
from collections import deque

from . import log


class Details:
    def __init__(self, path, fetch, min_age=60, limit=20, window=60, can_fetch=None):
        """fetch(key) -> JSON-able data (raises on errors). can_fetch(key) -> False when the upstream would not
        answer (e.g. the train is not in the current list): the stored copy is returned with a note instead."""
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        self.fetch, self.can_fetch = fetch, can_fetch
        self.min_age, self.limit, self.window = min_age, limit, window
        self.db = sqlite3.connect(path, check_same_thread=False, timeout=30)
        self.db.execute("PRAGMA journal_mode=WAL")
        self.db.execute("CREATE TABLE IF NOT EXISTS details (key TEXT, ts INTEGER, data TEXT, PRIMARY KEY (key, ts)) WITHOUT ROWID")
        self.db.commit()
        self.lock = threading.Lock()          # db + bookkeeping
        self.key_locks = {}                   # key -> Lock (one upstream request per key at a time)
        self.recent = deque()                 # times of the last upstream requests (global limit)
        self.requests = 0

    def stored(self, key, ts=None):
        """Latest stored copy at or before ts (None = latest): (fetch time, data) or None."""
        with self.lock:
            row = self.db.execute("SELECT ts, data FROM details WHERE key = ? AND ts <= ? ORDER BY ts DESC LIMIT 1",
                                  (str(key), ts if ts is not None else 2 ** 62)).fetchone()
        return (row[0], json.loads(row[1])) if row else None

    def _allowed(self, now):
        with self.lock:
            while self.recent and now - self.recent[0] > self.window:
                self.recent.popleft()
            if len(self.recent) >= self.limit:
                return False
            self.recent.append(now)
            self.requests += 1
            return True

    def get(self, key, ts=None):
        """{"fetched": unix time or None, "data": ... or None, "note"/"error": optional}."""
        key = str(key)
        if ts is not None:
            hit = self.stored(key, ts)
            return {"fetched": hit[0], "data": hit[1]} if hit else {"fetched": None, "data": None}
        with self.lock:
            klock = self.key_locks.setdefault(key, threading.Lock())
        with klock:  # a second viewer waits here and then gets the fresh copy below
            hit = self.stored(key)
            now = int(time.time())
            out = lambda **kw: {"fetched": hit[0] if hit else None, "data": hit[1] if hit else None, **kw}  # noqa: E731
            if hit and now - hit[0] < self.min_age:
                return out()
            if self.can_fetch and not self.can_fetch(key):
                return out(note="not running now")
            if not self._allowed(now):
                log(f"detail {key}: global limit ({self.limit}/{self.window} s) reached, stored copy only")
                return out(note="busy, try again in a minute")
            try:
                data = self.fetch(key)
            except Exception as e:
                log(f"detail {key} failed: {e}")
                return out(error=f"upstream: {e}")
            with self.lock, self.db:
                self.db.execute("INSERT OR REPLACE INTO details VALUES (?, ?, ?)",
                                (key, now, json.dumps(data, ensure_ascii=False, separators=(",", ":"))))
            return {"fetched": now, "data": data}

    def status(self):
        with self.lock:
            return {"requests": self.requests, "lastMinute": len(self.recent), "limit": self.limit}
