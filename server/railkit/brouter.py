"""Rail routing along OSM tracks with BRouter (profile "rail") - for feeds whose geometry is only straight lines.

- Results are cached in a JSON file per segment ("A>B"); each segment is requested once.
- brouter.de throttles bursts with HTTP 403 "Please, retry later!": we back off (60/180/600 s) and keep
  failed segments marked, so the next run retries them.
- BRouter gives up on very long legs (HTTP 400) and cannot cross water without rails (e.g. Messina):
  such legs are split at the midpoint and routed piecewise; pieces that still fail stay straight.
- Better: run BRouter locally (no throttling, seconds instead of hours), see tools/brouter-local.md in the kit,
  and pass base_url="http://127.0.0.1:17777/brouter".
"""
import json
import math
import os
import time
import urllib.error
import urllib.parse
import urllib.request

from . import log

PUBLIC = "https://brouter.de/brouter"


class Throttled(Exception):
    pass


def haversine(a, b):
    """Distance in km between (lat, lon) points."""
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 12742 * math.asin(math.sqrt(h))


def simplify(pts, tol):
    """Douglas-Peucker on [lat, lon] lists (tolerance in degrees)."""
    if len(pts) < 3:
        return pts
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (y1, x1), (y2, x2) = pts[a], pts[b]
        dx, dy = x2 - x1, y2 - y1
        length2 = dx * dx + dy * dy
        best, idx = -1, None
        for i in range(a + 1, b):
            y, x = pts[i]
            t = 0 if length2 == 0 else max(0, min(1, ((x - x1) * dx + (y - y1) * dy) / length2))
            d = (x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2
            if d > best:
                best, idx = d, i
        if idx is not None and best > tol * tol:
            keep[idx] = True
            stack += [(a, idx), (idx, b)]
    return [p for p, k in zip(pts, keep) if k]


class Router:
    def __init__(self, cache_path, base_url=PUBLIC, profile="rail", delay=None, tol=0.0004, app_name="railmap"):
        self.cache_path, self.base_url, self.profile, self.tol = cache_path, base_url, profile, tol
        self.delay = delay if delay is not None else (3.0 if base_url == PUBLIC else 0.0)
        self.ua = f"{app_name}/1.0 (rail routing, cached)"
        self.cache = self._load()
        self._last = 0.0

    def _load(self):
        try:
            with open(self.cache_path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            return {}

    def save(self):
        os.makedirs(os.path.dirname(os.path.abspath(self.cache_path)), exist_ok=True)
        with open(self.cache_path + ".tmp", "w", encoding="utf-8") as f:
            json.dump(self.cache, f, separators=(",", ":"))
        os.replace(self.cache_path + ".tmp", self.cache_path)

    def _request(self, a, b):
        q = urllib.parse.urlencode({"lonlats": f"{a[1]},{a[0]}|{b[1]},{b[0]}", "profile": self.profile,
                                    "alternativeidx": 0, "format": "geojson"})
        req = urllib.request.Request(f"{self.base_url}?{q}", headers={"User-Agent": self.ua})
        for backoff in (60, 180, 600, None):
            wait = self._last + self.delay - time.time()
            if wait > 0:
                time.sleep(wait)
            self._last = time.time()
            try:
                with urllib.request.urlopen(req, timeout=120) as r:
                    gj = json.loads(r.read().decode("utf-8"))
                coords = gj["features"][0]["geometry"]["coordinates"]
                return simplify([[round(c[1], 5), round(c[0], 5)] for c in coords], self.tol)
            except urllib.error.HTTPError as e:
                if e.code not in (403, 429, 503):
                    raise
                if backoff is None:
                    raise Throttled(str(e))
                log(f"BRouter throttled ({e.code}), waiting {backoff} s")
                time.sleep(backoff)

    def _split(self, a, b, depth=0):
        try:
            return self._request(a, b), 0
        except Throttled:
            raise
        except Exception:
            if depth >= 3 or haversine(a, b) < 120:
                return [[a[0], a[1]], [b[0], b[1]]], 1
            m = ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2)
            p1, s1 = self._split(a, m, depth + 1)
            p2, s2 = self._split(m, b, depth + 1)
            return p1 + p2[1:], s1 + s2

    def route(self, key, a, b):
        """Points [[lat, lon], ...] from a to b (both (lat, lon)); cached under key "A>B" (reverse also used)."""
        for k, rev in ((key, False), (">".join(reversed(key.split(">"))), True)):
            hit = self.cache.get(k)
            if hit and not hit.get("failed"):
                return list(reversed(hit["pts"])) if rev else hit["pts"]
        try:
            pts, straight = self._split(a, b)
            km = sum(haversine(p, q) for p, q in zip(pts, pts[1:]))
            self.cache[key] = {"pts": pts, "km": round(km), "ok": km < 3 * haversine(a, b) + 30,
                               **({"straight": straight} if straight else {})}
        except Exception as e:
            log(f"routing {key} failed: {e}")
            self.cache[key] = {"pts": [[a[0], a[1]], [b[0], b[1]]], "failed": True}
        return self.cache[key]["pts"]
