# holateher

**Hol a teher?** – where is the freight train? A live map of freight trains and freight locos in Hungary,
with every position recorded since 2026-12-15 (time travel over all of it).

Site: https://ompyl.github.io/holateher/ (also https://spi.tail1bef37.ts.net/holateher/ straight from the Pi)

- **Map**: OpenStreetMap darkened like the dark theme of OpenRailwayMap, pale railway lines, every vehicle as the front of its loco. Freight trains glow orange
  with their number, freight locos without a train are faint only when they have not moved for 6 hours (every loco that ran a freight train since the recording started, plus the
  own list); passenger trains and all other vehicles can be switched on.
- **Time bar**: any moment since the recording started, play / step, calendar.
- **Click a train**: its last 24 h (or 3 / 7 / 14 days) coloured by speed, with stops, direction arrows and the
  trains it ran; slider and playback (1x–100x) over its way, all
  other vehicles are shown at that moment too. Link: `?loco=<EVN>[&days=3][&day=2026-12-15]`.
  Keys: Space play, ← → step, A D day, Q E playback speed, L live, Esc close.
- **Settings**: other vehicles while going back with a loco on / off; own location on the map (also the button at the bottom
  right; it stays in the browser, nothing is sent).
- **List / Locos**: searchable list of what is on the map; table of every freight loco with last freight train, number of freight runs, state now;
  export as CSV for Excel.

Data: the emig feed of [holavonat.is](https://holavonat.is/) (`https://cdn.holavonat.is/emig_data_v1.json`),
used with permission of its maintainer. Loco pictures: [realtimenext.hu](https://realtimenext.hu/),
used with permission. Map: © OpenStreetMap contributors, OpenRailwayMap.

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
- `tools/fetch-icons.py`, `tools/build-icons.py` – one-time download of the loco pictures and which series has which picture
  (`web/public/icons/`, `web/public/data/vehicles.json`); the page never asks realtimenext.hu for anything.
- `web/src/main.js` – the page (railmap kit: `web/src/kit/`, `server/railkit/` are kit-owned, see `kit.version`).

## Maintaining the loco list

`web/public/data/loks.csv` – own notes on locos, editable directly on GitHub (Pages rebuilds by itself).
Columns: `evn, beschreibung, loktyp, bildkategorie, letzter_gueterzug, letzte_strecke, zuletzt_gueterzug, notiz`.
Locos that run a freight train are found automatically; the list adds type, description and notes.

## Run

```
python server/server.py --demo        # replays server/tests/samples (no upstream), http://localhost:8772
python server/server.py --replay DIR  # stores saved answers (*.json / *.json.gz) into data/replay.sqlite
python server/server.py --db FILE     # serves a copy of the Pi's emig.sqlite, no upstream
cd web && npm run dev                 # frontend with hot reload: http://localhost:5173
cd web && npm run build && npm run check -- --steps check/steps.mjs   # browser check (demo server running)
cd web && npm run typecheck && npm test
deploy\deploy.ps1                     # to the Pi (service holateher, /opt/holateher)
```

Never run a second real poller against the feed while the Pi records it: use `--demo` or `--replay`.

The first version (static site reading realtimenext.hu in the browser) is tag `v1`.
