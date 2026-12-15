"""holateher server: records the emig feed of holavonat.is, serves the map and the API.

Run:
  python server/server.py                 # real upstream (the Pi service; never a second one locally)
  python server/server.py --demo          # replays tests/samples/*.json.gz in a loop with shifted times, no upstream
  python server/server.py --replay DIR    # stores the files of DIR (*.json / *.json.gz) once into data/replay.sqlite
  python server/server.py --db FILE       # serves a copy of the Pi's emig.sqlite as it is, no upstream
Then open http://localhost:8772 (or `npm run dev` in web/ for hot reload).

The frontend also runs on GitHub Pages (ompyl.github.io/holateher) and calls this server through the Tailscale
Funnel: CORS is allowed for the origins in ALLOWED_ORIGINS.

API:
  api/state[?ts=][&kinds=freight,passenger,loco]   vehicles at the latest snapshot at or before ts + poller status
  api/snapshots?from=&to=                          snapshot times in a range, first and last snapshot
  api/vehicle?id=<UIC>[&from=&to=]                 one vehicle: info, positions in the range (default last 24 h)
  api/days?id=<UIC>                                6-hour buckets with data of one vehicle (calendar)
  api/locos                                        every vehicle that ever ran a freight train
  api/heartbeat?c=<client>                         live viewer (only counted, the poller follows the upstream)
"""
import argparse
import glob
import json
import os
import random
import secrets
import sys
import threading
import time
from http.server import ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from railkit import log                       # noqa: E402
from railkit.ormstyle import OrmStyle         # noqa: E402
from railkit.rawlog import RawLog, read_replay  # noqa: E402
from railkit.visits import Visits             # noqa: E402
from railkit.web import BaseHandler           # noqa: E402
import emig                                   # noqa: E402
from store import Store                       # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CFG = json.load(open(os.path.join(ROOT, "app.config.json"), encoding="utf-8"))
DATA = os.path.join(ROOT, "data")
SAMPLES = os.path.join(os.path.dirname(os.path.abspath(__file__)), "tests", "samples")
ALLOWED_ORIGINS = {"https://ompyl.github.io", "http://localhost:5173", "http://127.0.0.1:5173"}
MAX_RANGE = 15 * 86400

try:
    sys.stdout.reconfigure(errors="replace")
except Exception:
    pass


class Handler(BaseHandler):
    ROUTES = {"/api/state": "api_state", "/api/snapshots": "api_snapshots", "/api/vehicle": "api_vehicle",
              "/api/days": "api_days", "/api/locos": "api_locos", "/api/heartbeat": "api_heartbeat"}

    def end_headers(self):
        origin = self.headers.get("Origin")
        if origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        super().end_headers()

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD")
        self.send_header("Access-Control-Max-Age", "86400")
        self.send_header("Content-Length", "0")
        self.end_headers()

    def api_state(self, qs):
        snap = store.snapshot_at(self.int_param(qs, "ts"))
        items = store.items_at(snap) if snap else []
        kinds = [k for k in (qs.get("kinds") or [""])[0].split(",") if k]
        if kinds:
            items = [it for it in items if it["kind"] in kinds]
        return {"ts": snap, "trains": items, "poll": poller.status()}

    def api_snapshots(self, qs):
        now = int(time.time())
        start = self.int_param(qs, "from", now - 86400)
        stop = self.int_param(qs, "to", now)
        if stop - start > MAX_RANGE:
            return {"error": "range too long"}, 400
        return {"ts": store.snapshots(start, stop), "first": store.first_ts(), "last": store.snapshot_at()}

    def api_vehicle(self, qs):
        uic = (qs.get("id") or [""])[0]
        if not uic.isdigit():
            return {"error": "bad id"}, 400
        info = store.vehicle(uic)   # None: never seen since the recording started (e.g. only in loks.csv)
        stop = self.int_param(qs, "to") or (store.snapshot_at() or int(time.time()))
        start = self.int_param(qs, "from", stop - 86400)
        if stop - start > MAX_RANGE or stop < start:
            return {"error": "bad range"}, 400
        hist = store.history(uic, start, stop) if info else None
        return {"info": info, **(hist or {"points": [], "runs": {}}), "from": start, "to": stop}

    def api_days(self, qs):
        return {"buckets": store.days((qs.get("id") or [""])[0])}

    def api_locos(self, qs):
        return {"locos": store.locos()}

    def api_heartbeat(self, qs):
        poller.heartbeat((qs.get("c") or ["?"])[0])
        return poller.status()


class DemoPoller:
    """Replays the sample files one after another (every ~28 s) with times shifted to now. No upstream."""

    def __init__(self, files):
        self.files = files
        self.i = 0
        self.inner = emig.SyncPoller(None, None)

    def tick(self):
        raw = read_replay(self.files[self.i % len(self.files)])
        self.i += 1
        _, vehicles = emig.parse(raw)
        ts = int(time.time())
        store.add(ts, vehicles)
        self.inner.last_poll, self.inner.last_modified = ts, ts
        self.inner.polls += 1
        self.inner.last_info = f"{len(vehicles)} vehicles (demo)"

    def run(self):
        while True:
            time.sleep(27 + random.random())
            try:
                self.tick()
            except Exception as e:
                log(f"demo tick failed: {e}")

    def start(self):
        threading.Thread(target=self.run, daemon=True).start()
        return self

    def heartbeat(self, c):
        self.inner.heartbeat(c)

    def status(self):
        s = self.inner.status()
        s["nextPoll"] = int(self.inner.last_poll + 28)
        return s


def seed_demo(files):
    """Fresh demo log: the samples as the last hours (one file every 28 s back from now, repeated for 30 h)."""
    now = int(time.time())
    n = int(30 * 3600 / 28)
    parsed = [emig.parse(read_replay(f))[1] for f in files]
    for k in range(n):
        store.add(now - (n - k) * 28, parsed[k % len(parsed)] if (k // len(parsed)) % 2 == 0 else
                  parsed[len(parsed) - 1 - k % len(parsed)])


def stats_path():
    f = os.path.join(DATA, "stats_token.txt")
    os.makedirs(DATA, exist_ok=True)
    if not os.path.exists(f):
        with open(f, "w") as fh:
            fh.write(secrets.token_urlsafe(18))
    with open(f) as fh:
        return "/stats-" + fh.read().strip()


def main():
    global store, poller
    ap = argparse.ArgumentParser(description=CFG["title"])
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=CFG["port"])
    ap.add_argument("--demo", action="store_true", help="replay tests/samples in a loop, no upstream")
    ap.add_argument("--replay", help="folder (or file) of saved emig answers, stored once, no upstream")
    ap.add_argument("--db", help="serve this database copy as it is, no upstream")
    ap.add_argument("--no-web", action="store_true", help="poll and store only (no HTTP server)")
    args = ap.parse_args()

    if args.demo:
        files = sorted(glob.glob(os.path.join(SAMPLES, "*.json.gz")))
        path = os.path.join(DATA, "demo.sqlite")
        if os.path.exists(path):
            for suffix in ("", "-wal", "-shm"):
                try:
                    os.remove(path + suffix)
                except OSError:
                    pass
        store = Store(path)
        seed_demo(files)
        poller = DemoPoller(files).start()
    elif args.replay:
        files = sorted(glob.glob(os.path.join(args.replay, "*.json*"))) if os.path.isdir(args.replay) else [args.replay]
        store = Store(os.path.join(DATA, "replay.sqlite"))
        for f in files:
            ts, vehicles = emig.parse(read_replay(f))
            store.add(ts, vehicles)
        log(f"replayed {len(files)} files")
        poller = DemoPoller(files)   # status only, no ticking
    elif args.db:
        store = Store(args.db)
        poller = DemoPoller([])      # status only, no ticking
    else:
        store = Store(os.path.join(DATA, "emig.sqlite"))
        raw_log = RawLog(DATA, keep_days=2)

        def on_new(raw, lm):
            ts, vehicles = emig.parse(raw)
            raw_log.save(ts, raw)
            if not store.add(ts, vehicles):
                return f"same file again ({ts})"
            return f"{len(vehicles)} vehicles at {time.strftime('%H:%M:%S', time.localtime(ts))}"
        up = emig.Upstream(f"{CFG['name']}/2.0 (freight train map, one poller)")
        poller = emig.SyncPoller(up, on_new)
        poller.last_modified = store.snapshot_at()
        poller.start()

    if args.no_web:
        while True:
            time.sleep(3600)
    Handler.DIST = os.path.join(ROOT, "web", "dist")
    Handler.orm = OrmStyle(DATA, CFG["name"])
    Handler.visits = Visits(DATA, CFG["name"])
    Handler.stats_path = stats_path()
    if not os.path.isdir(Handler.DIST):
        log("web/dist missing: run `npm run build` in web/")
    log(f"stats page: <base url>{Handler.stats_path}")
    log(f"{CFG['title']}: http://localhost:{args.port}" + ("  (demo)" if args.demo else f"  (replay)" if args.replay else ""))
    ThreadingHTTPServer((args.host, args.port), Handler).serve_forever()


store = poller = None

if __name__ == "__main__":
    main()
