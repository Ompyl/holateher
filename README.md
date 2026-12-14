# holateher

**Hol a teher?** – where is the freight train? A live map of freight trains and freight locos in Hungary,
with every position recorded since 2026-12-15 (time travel over all of it).

Site: https://ompyl.github.io/holateher/ (also https://spi.tail1bef37.ts.net/holateher/ straight from the Pi)

- **Map**: freight trains (type T), freight locos without a freight train (every loco that ran a freight train
  since the recording started, plus the own list), optionally passenger trains and every other vehicle with GPS.
- **Time bar**: any moment since the recording started, play / step, calendar.
- **Vehicle**: click → track of the last 24 h / 3 / 7 / 14 days coloured by speed, the trains it ran (click a row to
  jump there), last freight train, links to Google Maps / OpenRailwayMap / photos. Link: `?loco=<EVN>[&days=3]`.
- **Loco table** ("Locos"): every freight loco with last freight train, number of freight runs, state now;
  export as CSV for Excel.

Data: the emig feed of [holavonat.is](https://holavonat.is/) (`https://cdn.holavonat.is/emig_data_v1.json`),
used with permission of its maintainer. Map: © OpenStreetMap contributors, OpenFreeMap, OpenRailwayMap.

## How it works

```
cdn.holavonat.is ──(every ~28 s, ETag)──> Pi: server/server.py ──> data/emig.sqlite
                                              │  API + web/dist on 127.0.0.1:8772, Tailscale Funnel /holateher
GitHub Pages (web/dist, built by Actions) ──> API through the Funnel (CORS for ompyl.github.io)
```

- `server/emig.py` – download and parse. The poller follows the feed's rhythm: after each new file it waits until
  shortly before the next one is due, then asks with `If-None-Match` every 1.5 s (304 = nothing new, 0 bytes).
  Every update is caught, ~2 s after it appeared, ~2.5 small requests per update.
- `server/store.py` – change-only SQLite log: a row per vehicle only when it appears, moves (≥ 5 m while moving,
  ≥ 30 m standing: GPS jitter of parked locos is not stored), changes train, moving flag or delay, or leaves the
  feed. ~32 bytes per row; about 15–40 MB a day, 10–15 GB a year.
- `server/server.py` – API (`api/state`, `api/snapshots`, `api/vehicle`, `api/days`, `api/locos`), raw answers of
  the last 2 days in `data/raw/`.
- `web/src/main.js` – the page (railmap kit: `web/src/kit/`, `server/railkit/` are kit-owned, see `kit.version`).

## Maintaining the loco list

`web/public/data/loks.csv` – own notes on locos, editable directly on GitHub (Pages rebuilds by itself).
Columns: `evn, beschreibung, loktyp, bildkategorie, letzter_gueterzug, letzte_strecke, zuletzt_gueterzug, notiz`.
Locos that run a freight train are found automatically; the list adds type, description and notes.

## Run

```
python server/server.py --demo        # replays server/tests/samples (no upstream), http://localhost:8772
python server/server.py --replay DIR  # stores saved answers (*.json / *.json.gz) into data/replay.sqlite
cd web && npm run dev                 # frontend with hot reload: http://localhost:5173
cd web && npm run build && npm run check -- --steps check/steps.mjs   # browser check (demo server running)
cd web && npm run typecheck && npm test
deploy\deploy.ps1                     # to the Pi (service holateher, /opt/holateher)
```

Never run a second real poller against the feed while the Pi records it: use `--demo` or `--replay`.

The first version (static site reading realtimenext.hu in the browser) is tag `v1`.
