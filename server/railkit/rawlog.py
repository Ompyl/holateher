"""Raw upstream responses, gzipped per day (<data>/raw/YYYY-MM-DD/HHMMSS.json.gz), kept KEEP_DAYS days.

Why: when the upstream changes its format (fields renamed, units changed - it happens without notice), the raw
files show what really came, and a fixed parser can re-read them. They also make good replay files for tests:
    python server/server.py --replay data/raw/2026-11-27/101500.json.gz
Days are local days of the machine (the Pi runs in Europe/Vienna). Old days are deleted once a day.
"""
import datetime as dt
import gzip
import os
import shutil
import time


class RawLog:
    def __init__(self, data_dir, keep_days=7):
        self.dir = os.path.join(data_dir, "raw")
        self.keep_days = keep_days
        self.cleaned = None

    def save(self, ts, raw):
        """raw: bytes of the response (decompressed)."""
        day = time.strftime("%Y-%m-%d", time.localtime(ts))
        folder = os.path.join(self.dir, day)
        os.makedirs(folder, exist_ok=True)
        with gzip.open(os.path.join(folder, time.strftime("%H%M%S", time.localtime(ts)) + ".json.gz"), "wb") as f:
            f.write(raw)
        if self.cleaned != day:
            self.cleaned = day
            cutoff = (dt.date.today() - dt.timedelta(days=self.keep_days)).isoformat()
            for old in os.listdir(self.dir):
                if old < cutoff:
                    shutil.rmtree(os.path.join(self.dir, old), ignore_errors=True)


def read_replay(path):
    """Bytes of a saved response (.json or .json.gz) for --replay."""
    with open(path, "rb") as f:
        raw = f.read()
    return gzip.decompress(raw) if path.endswith(".gz") else raw
