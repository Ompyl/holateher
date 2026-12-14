"""openrailwaymap.app/style.json, cached gzipped and refreshed at most once a day.

The style has no CORS header, so the page loads it from the app server (./ormstyle.json).
openrailwaymap.app allows public apps without registration, with clear attribution
(https://github.com/hiddewie/OpenRailwayMap-vector/blob/master/USAGE.md).
"""
import gzip
import json
import os
import threading
import time
import urllib.request

from . import log

URL = "https://openrailwaymap.app/style.json"
MAX_AGE = 86400


class OrmStyle:
    def __init__(self, data_dir, app_name):
        self.path = os.path.join(data_dir, "ormstyle.json.gz")
        self.ua = f"{app_name}/1.0 (train map, fetches the OpenRailwayMap style once a day)"
        self.lock = threading.Lock()

    def gz(self):
        """Gzipped style bytes, or None if it was never fetched successfully."""
        with self.lock:
            fresh = os.path.exists(self.path) and time.time() - os.path.getmtime(self.path) < MAX_AGE
            if not fresh:
                try:
                    req = urllib.request.Request(URL, headers={"User-Agent": self.ua, "Accept-Encoding": "gzip"})
                    with urllib.request.urlopen(req, timeout=30) as r:
                        raw = r.read()
                        if r.headers.get("Content-Encoding") == "gzip":
                            raw = gzip.decompress(raw)
                    json.loads(raw)  # only keep valid JSON
                    os.makedirs(os.path.dirname(self.path), exist_ok=True)
                    with open(self.path + ".tmp", "wb") as f:
                        f.write(gzip.compress(raw, 9))
                    os.replace(self.path + ".tmp", self.path)
                    log(f"OpenRailwayMap style refreshed ({len(raw) // 1024} kB)")
                except Exception as e:
                    log(f"OpenRailwayMap style refresh failed: {e}")
                    if not os.path.exists(self.path):
                        return None
            with open(self.path, "rb") as f:
                return f.read()
