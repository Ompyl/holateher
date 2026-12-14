"""railkit - shared server parts of the train maps (Python standard library only).

poller     one background poller: random intervals, faster while someone watches live, error backoff
snapstore  SQLite log of snapshots (one JSON row per item and snapshot) for time travel; guard against empty answers
details    detail requests on click: per-item dedupe and minimum age, global limit, stored for time travel
rawlog     raw upstream responses gzipped per day for a few days (format changes, replay files)
web        HTTP handler base: JSON helpers, static files from web/dist, OpenRailwayMap style proxy, stats page
ormstyle   openrailwaymap.app/style.json cached once a day (it has no CORS header)
visits     visitor log with country lookup (DB-IP lite) and a hidden stats page without IPs
hafas      HAFAS mgate client (many railways / operators use HAFAS)
brouter    rail routing along OSM tracks with BRouter (cache, throttling backoff, splitting of long legs)
timeutil   CET/CEST conversion without tzdata
"""
import time


def log(*a):
    print(time.strftime("%Y-%m-%d %H:%M:%S"), *a, flush=True)
