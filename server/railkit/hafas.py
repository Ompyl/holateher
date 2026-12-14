"""HAFAS mgate client ("gate" / "mgate.exe" JSON endpoint behind many timetable web apps).

Find the parameters in the browser dev tools of the operator's web app: the POST body of a request to
.../gate or .../mgate.exe contains "ver", "auth" (aid), "client" and often "ext".
Example (Kombiverkehr):
    h = Hafas("https://kombiverkehr.hafas.de/gate", aid="h67fxKV99HZte3K9", ext="KOMBI.2")
    res = h.call({"meth": "StationBoard", "req": {...}})
Useful methods: LocGeoPos (stops in a rectangle), LocMatch (search), StationBoard (departures),
JourneyDetails (stops, operating days sDaysB, remarks), TripSearch, JourneyGeoPos (live positions, if enabled).
"""
import datetime as dt
import gzip
import json
import time
import urllib.request

from . import log


class Hafas:
    def __init__(self, url, aid, ext=None, ver="1.54", lang="deu", client=None, delay=0.4,
                 ua="Mozilla/5.0 (train map; low request rate)"):
        self.url, self.delay, self.ua = url, delay, ua
        self.base = {"ver": ver, "lang": lang, "auth": {"type": "AID", "aid": aid},
                     "client": client or {"id": "HAFAS", "type": "WEB", "name": "webapp", "l": "vs_webapp", "v": ""},
                     "formatted": False}
        if ext:
            self.base["ext"] = ext
        self._last = 0.0

    def call_many(self, svc_list, retries=3):
        """Several service requests in one HTTP call (e.g. 7 StationBoards for 7 days). Returns svcResL."""
        body = json.dumps({**self.base, "id": "railmap", "svcReqL": svc_list}).encode()
        for attempt in range(retries):
            wait = self._last + self.delay - time.time()
            if wait > 0:
                time.sleep(wait)
            self._last = time.time()
            try:
                req = urllib.request.Request(self.url, data=body, headers={
                    "Content-Type": "application/json", "User-Agent": self.ua, "Accept-Encoding": "gzip"})
                with urllib.request.urlopen(req, timeout=40) as r:
                    raw = r.read()
                    if r.headers.get("Content-Encoding") == "gzip":
                        raw = gzip.decompress(raw)
                res = json.loads(raw.decode("utf-8"))
                if res.get("err", "OK") != "OK":
                    raise RuntimeError(f"HAFAS {res.get('err')}: {res.get('errTxt')}")
                return res["svcResL"]
            except Exception as e:
                log(f"HAFAS request failed ({e}), retry {attempt + 1}/{retries}")
                time.sleep(3 * (attempt + 1))
        raise RuntimeError("HAFAS not reachable")

    def call(self, svc):
        """One service request; returns its "res" (raises on a service error)."""
        r = self.call_many([svc])[0]
        if r.get("err", "OK") != "OK":
            raise RuntimeError(f"HAFAS {r.get('err')}: {r.get('errTxt')}")
        return r.get("res", {})


def hafas_time(s):
    """'01113000' -> minutes after midnight of the start day (day offset 1, 11:30); '112000' -> 680."""
    if not s:
        return None
    s = s.rjust(8, "0") if len(s) > 6 else s.rjust(6, "0")
    return int(s[:-6] or 0) * 1440 + int(s[-6:-4]) * 60 + int(s[-4:-2])


def coord(loc):
    """(lat, lon) of a HAFAS location (crd in micro degrees)."""
    c = loc.get("crd") or {}
    return round(c.get("y", 0) / 1e6, 6), round(c.get("x", 0) / 1e6, 6)


def ext_id(loc):
    return loc.get("extId") or loc["lid"]


def operating_days(bitmap_hex, period_start):
    """Decode sDaysB (hex bitmap, bit 0 = first day of the timetable period fpB, 'YYYYMMDD') into dates."""
    start = dt.datetime.strptime(period_start, "%Y%m%d").date()
    bits = "".join(format(int(c, 16), "04b") for c in bitmap_hex or "")
    return [start + dt.timedelta(days=i) for i, b in enumerate(bits) if b == "1"]
