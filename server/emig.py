"""Upstream: the emig feed of holavonat.is (https://cdn.holavonat.is/emig_data_v1.json).

One JSON file on a Cloudflare R2 bucket, rewritten about every 27-28 s:
  {"timestamp": "...Z", "lastUpdated": <unix s>, "trains": [
     {"trainNumber", "uic", "uicRaw", "lat", "lon", "heading", "moving", "type" ("S" passenger, "T" freight, ""),
      "from", "to", "delayMin", "trainId"}, ...]}
Every vehicle with GPS is listed (~850), most without a train (trainNumber / type / trainId empty).
Some vehicles are listed twice: once with the train, once as a bare GPS position a few hundred metres apart.
parse() keeps one entry per vehicle (the one with the train).

SyncPoller follows the upstream rhythm instead of polling blindly: after each new file it sleeps until shortly
before the next one is due (Last-Modified + PERIOD - LEAD), then asks with If-None-Match every STEP seconds
(304 = nothing new, 0 bytes) until the new file is there. Measured 2026-12-14: every update caught, ~4 s after
it appeared, ~4 requests per update of which 3 are empty 304s.
"""
import email.utils
import gzip
import json
import random
import threading
import time
import traceback
import urllib.error
import urllib.request

from railkit import log

URL = "https://cdn.holavonat.is/emig_data_v1.json"
PERIOD = 27.5     # typical seconds between two files
LEAD = 2.0        # start asking this long before the next file is due
STEP = 1.5        # seconds between conditional requests while waiting for the new file
MAX_WAIT = 120    # no new file this long after it was due: wait longer between requests (upstream stalled)
KINDS = ("freight", "passenger", "loco")   # T, S, no train
KIND_OF_TYPE = {"T": "freight", "S": "passenger"}


class NotModified(Exception):
    pass


class Upstream:
    """Conditional downloads with ETag."""

    def __init__(self, user_agent, url=URL):
        self.url, self.ua = url, user_agent
        self.etag = None
        self.requests = 0
        self.bytes = 0

    def get(self):
        """-> (raw bytes, Last-Modified unix s or None); raises NotModified on 304."""
        h = {"User-Agent": self.ua, "Accept-Encoding": "gzip"}
        if self.etag:
            h["If-None-Match"] = self.etag
        self.requests += 1
        try:
            with urllib.request.urlopen(urllib.request.Request(self.url, headers=h), timeout=20) as r:
                body = r.read()
                self.bytes += len(body)
                if r.headers.get("Content-Encoding") == "gzip":
                    body = gzip.decompress(body)
                lm = r.headers.get("Last-Modified")
                self.etag = r.headers.get("ETag")
                return body, (email.utils.parsedate_to_datetime(lm).timestamp() if lm else None)
        except urllib.error.HTTPError as e:
            if e.code == 304:
                raise NotModified() from None
            raise


def parse(raw):
    """-> (ts = upstream lastUpdated, [vehicle dicts]). Raises ValueError on an unexpected shape."""
    data = json.loads(raw.decode("utf-8"))
    if not isinstance(data, dict) or not isinstance(data.get("trains"), list) or not isinstance(data.get("lastUpdated"), int):
        raise ValueError(f"unexpected emig answer: {str(data)[:200]}")
    ts = data["lastUpdated"]
    out = {}
    for x in data["trains"]:
        uic = str(x.get("uicRaw") or "").strip()
        lat, lon = x.get("lat"), x.get("lon")
        if not uic or not isinstance(lat, (int, float)) or not isinstance(lon, (int, float)):
            continue
        tid = (x.get("trainId") or "").strip() or None
        v = {
            "uic": uic,
            "lat": round(lat, 5), "lon": round(lon, 5),
            "heading": x["heading"] if isinstance(x.get("heading"), (int, float)) else None,
            "moving": bool(x.get("moving")),
            "trainId": tid,
            "number": (x.get("trainNumber") or "").strip() or None,
            "type": (x.get("type") or "").strip() or None,
            "origin": (x.get("from") or "").strip() or None,
            "dest": (x.get("to") or "").strip() or None,
            "delay": x["delayMin"] if isinstance(x.get("delayMin"), int) else None,
        }
        old = out.get(uic)
        if old is None or (not old["trainId"] and tid):   # duplicates: the entry with the train wins
            out[uic] = v
    if data["trains"] and not out:
        raise ValueError("emig answer without usable vehicles")
    return ts, list(out.values())


def kind_of(v):
    return KIND_OF_TYPE.get(v.get("type") or "", "loco" if not v.get("trainId") else "passenger")


class SyncPoller:
    """Same interface as railkit.poller.Poller (start, status, heartbeat), but follows the upstream rhythm.
    on_new(raw, last_modified) stores one new file and returns a short text for the log."""

    def __init__(self, upstream, on_new, backoff=(30, 600)):
        self.up, self.on_new, self.backoff = upstream, on_new, backoff
        self.last_poll = 0          # when the last new file arrived (our clock)
        self.last_modified = None   # Last-Modified of that file
        self.next_poll = time.time() + random.uniform(1, 4)
        self.errors = 0
        self.last_error = None
        self.polls = 0
        self.last_info = None
        self.viewers = {}
        self.lock = threading.Lock()
        self.delays = []            # seconds from Last-Modified to our download, last 100

    def heartbeat(self, client):   # the rhythm does not depend on viewers; kept for the time bar
        with self.lock:
            self.viewers[client[:40]] = time.time()

    def live(self):
        now = time.time()
        with self.lock:
            for c in [c for c, t in self.viewers.items() if now - t > 150]:
                del self.viewers[c]
            return len(self.viewers)

    def _due(self):
        """Time of the next request after a new file."""
        base = self.last_modified or self.last_poll
        return max(time.time() + STEP, base + PERIOD - LEAD)

    def run(self):
        while True:
            wait = self.next_poll - time.time()
            if wait > 0:
                time.sleep(min(wait, 30))
                continue
            try:
                raw, lm = self.up.get()
            except NotModified:
                behind = time.time() - ((self.last_modified or self.last_poll) + PERIOD)
                self.next_poll = time.time() + (STEP if behind < MAX_WAIT else min(30, STEP * 2 + behind / 20))
                continue
            except Exception as e:
                self._fail(e)
                continue
            try:
                now = time.time()
                info = self.on_new(raw, lm)
                if lm:
                    self.delays = (self.delays + [round(now - lm, 1)])[-100:]
                self.last_poll, self.last_modified = int(now), lm
                self.polls += 1
                self.last_info = info
                self.errors, self.last_error = 0, None
                self.next_poll = self._due()
                if self.polls % 120 == 1:   # about once an hour
                    log(f"poll ok: {info}; {self.up.requests} requests, {self.up.bytes // 1024} kB so far")
            except Exception as e:
                self._fail(e)

    def _fail(self, e):
        self.errors += 1
        self.last_error = f"{time.strftime('%H:%M')} {e}"
        if isinstance(e, OSError) and not isinstance(e, urllib.error.HTTPError):
            # no answer at all (our line or DNS is down): waiting longer would only lose updates, it spares nobody
            delay = min(5 * self.errors, 25)
        else:
            delay = min(self.backoff[0] * 2 ** (self.errors - 1), self.backoff[1])
        self.next_poll = time.time() + delay * random.uniform(0.8, 1.2)
        self.up.etag = None   # fetch the whole file next time
        log(f"poll failed ({self.errors}x): {e}; retry in {self.next_poll - time.time():.0f} s")
        if not isinstance(e, (OSError, ValueError)):
            traceback.print_exc()

    def start(self):
        threading.Thread(target=self.run, daemon=True, name="poller").start()
        return self

    def status(self):
        d = sorted(self.delays)
        return {"lastPoll": self.last_poll, "nextPoll": int(self.next_poll), "liveViewers": self.live(),
                "lastError": self.last_error, "errors": self.errors, "polls": self.polls, "lastInfo": self.last_info,
                "lastModified": self.last_modified, "requests": self.up.requests if self.up else 0,
                "delayMedian": d[len(d) // 2] if d else None}
