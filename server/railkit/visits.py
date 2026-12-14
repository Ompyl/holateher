"""Visitor log for the page: IP, country, device, browser, referrer (<data>/visits.sqlite).

- Only page loads are logged (not the api polls).
- Behind Tailscale Funnel the TCP peer is 127.0.0.1; the real client address comes from
  the X-Forwarded-For header that tailscaled adds.
- Country lookup uses the free DB-IP "IP to Country Lite" database (CC BY 4.0,
  https://db-ip.com), downloaded once a month into data/geoip.sqlite. No external
  service is asked per visit.
- IP addresses are stored, but never shown on the stats page.
"""
import datetime as dt
import gzip
import html
import ipaddress
import os
import re
import sqlite3
import threading
import time
import urllib.parse
import urllib.request

GEOIP_URL = "https://download.db-ip.com/free/dbip-country-lite-{:%Y-%m}.csv.gz"
GEOIP_MAX_AGE = 35 * 86400
GEOIP_DB = None  # set by Visits()

BOT_RE = re.compile(r"bot|crawl|spider|slurp|curl|wget|python|httpx|go-http|scan|preview|monitor|headless|"
                    r"facebookexternalhit|whatsapp|telegram|discord|embedly|okhttp|java/", re.I)


def parse_ua(ua):
    """(device, os, browser) from a User-Agent string - simple heuristics, good enough for stats."""
    u = ua or ""
    if not u or BOT_RE.search(u):
        device = "bot"
    elif re.search(r"iPad|Tablet|(Android(?!.*Mobile))", u):
        device = "tablet"
    elif re.search(r"Mobi|iPhone|Android", u):
        device = "phone"
    else:
        device = "desktop"
    os_name = next((name for pat, name in (
        (r"iPhone|iPad|iPod", "iOS"), (r"Android", "Android"), (r"Windows", "Windows"),
        (r"Mac OS X|Macintosh", "macOS"), (r"CrOS", "ChromeOS"), (r"Linux", "Linux")) if re.search(pat, u)), "other")
    browser = next((name for pat, name in (
        (r"Edg/", "Edge"), (r"OPR/|Opera", "Opera"), (r"SamsungBrowser", "Samsung Internet"),
        (r"Firefox/|FxiOS", "Firefox"), (r"Chrome/|CriOS", "Chrome"), (r"Safari/", "Safari")) if re.search(pat, u)),
        "other")
    return device, os_name, browser


def ip_key(ip):
    """Fixed-width hex of the IPv6 (or v4-mapped) address, so text comparison = numeric order."""
    a = ipaddress.ip_address(ip)
    if a.version == 4:
        a = ipaddress.IPv6Address("::ffff:" + str(a))
    return "%032x" % int(a)


class Visits:
    def __init__(self, data_dir, app_name):
        global GEOIP_DB
        os.makedirs(data_dir, exist_ok=True)
        self.app = app_name
        GEOIP_DB = os.path.join(data_dir, "geoip.sqlite")
        self.lock = threading.Lock()
        self.db = sqlite3.connect(os.path.join(data_dir, "visits.sqlite"), check_same_thread=False, timeout=10)
        self.db.executescript("""
            CREATE TABLE IF NOT EXISTS visits (
              ts INTEGER, ip TEXT, country TEXT, device TEXT, os TEXT, browser TEXT,
              referrer TEXT, ref_domain TEXT, path TEXT, lang TEXT, user_agent TEXT
            );
            CREATE INDEX IF NOT EXISTS visits_ts ON visits (ts);
        """)
        self.db.commit()
        self.geo = None
        threading.Thread(target=self._prepare_geoip, daemon=True).start()

    # ------------------------------------------------------------ GeoIP

    def _prepare_geoip(self):
        try:
            fresh = os.path.exists(GEOIP_DB) and time.time() - os.path.getmtime(GEOIP_DB) < GEOIP_MAX_AGE
            if not fresh:
                self._download_geoip()
            self.geo = sqlite3.connect(GEOIP_DB, check_same_thread=False)
        except Exception as e:
            print(f"[visits] GeoIP not available: {e}", flush=True)
            if os.path.exists(GEOIP_DB):
                self.geo = sqlite3.connect(GEOIP_DB, check_same_thread=False)

    def _download_geoip(self):
        today = dt.date.today()
        last_month = (today.replace(day=1) - dt.timedelta(days=1))
        for month in (today, last_month):  # the new month's file appears a few days late
            try:
                req = urllib.request.Request(GEOIP_URL.format(month), headers={"User-Agent": "railmap visitor stats"})
                with urllib.request.urlopen(req, timeout=120) as resp:
                    raw = gzip.decompress(resp.read()).decode("utf-8")
                break
            except Exception as e:
                err = e
        else:
            raise err
        tmp = GEOIP_DB + ".tmp"
        if os.path.exists(tmp):
            os.remove(tmp)
        db = sqlite3.connect(tmp)
        db.execute("CREATE TABLE ranges (start TEXT PRIMARY KEY, stop TEXT, country TEXT)")
        rows = []
        for line in raw.splitlines():
            parts = line.split(",")
            if len(parts) == 3:
                try:
                    rows.append((ip_key(parts[0]), ip_key(parts[1]), parts[2]))
                except ValueError:
                    pass
        db.executemany("INSERT OR REPLACE INTO ranges VALUES (?,?,?)", rows)
        db.commit()
        db.close()
        os.replace(tmp, GEOIP_DB)
        print(f"[visits] GeoIP database ready ({len(rows)} ranges)", flush=True)

    def country(self, ip):
        if not ip:
            return None
        try:
            a = ipaddress.ip_address(ip)
            if a in ipaddress.ip_network("100.64.0.0/10") or a in ipaddress.ip_network("fd7a:115c:a1e0::/48"):
                return "tailnet"  # own devices via Tailscale, not via the public Funnel
            if a.is_loopback or a.is_private:
                return "local"
        except ValueError:
            return None
        if not self.geo:
            return None
        try:
            k = ip_key(ip)
            with self.lock:
                r = self.geo.execute("SELECT stop, country FROM ranges WHERE start <= ? ORDER BY start DESC LIMIT 1",
                                     (k,)).fetchone()
            return r[1] if r and k <= r[0] else None
        except (ValueError, sqlite3.Error):
            return None

    # ------------------------------------------------------------ logging

    def log(self, headers, peer, path):
        fwd = headers.get("X-Forwarded-For") or ""
        ip = fwd.split(",")[0].strip() or peer
        ua = headers.get("User-Agent") or ""
        ref = headers.get("Referer") or ""
        ref_domain = urllib.parse.urlsplit(ref).hostname or "" if ref else ""
        device, os_name, browser = parse_ua(ua)
        lang = (headers.get("Accept-Language") or "").split(",")[0][:16]
        row = (int(time.time()), ip, self.country(ip), device, os_name, browser,
               ref[:500], ref_domain, path[:200], lang, ua[:500])
        with self.lock:
            # same browser again within 15 s (e.g. the /<app> -> /<app>/ redirect): count once
            dup = self.db.execute("SELECT 1 FROM visits WHERE ip = ? AND user_agent = ? AND ts > ? LIMIT 1",
                                  (ip, ua[:500], row[0] - 15)).fetchone()
            if dup:
                return
            self.db.execute("INSERT INTO visits VALUES (?,?,?,?,?,?,?,?,?,?,?)", row)
            self.db.commit()

    # ------------------------------------------------------------ stats page (no IPs shown)

    def stats_html(self, own_host=""):
        now = int(time.time())
        with self.lock:
            q = lambda sql, *a: self.db.execute(sql, a).fetchall()  # noqa: E731
            humans = "device != 'bot'"
            # visitor = same IP + User-Agent on the same day
            days = q(f"""SELECT date(ts,'unixepoch','localtime') d, COUNT(*),
                                COUNT(DISTINCT ip || '|' || user_agent)
                         FROM visits WHERE {humans} AND ts > ? GROUP BY d ORDER BY d DESC""", now - 30 * 86400)
            totals = q(f"SELECT COUNT(*), COUNT(DISTINCT ip || '|' || user_agent) FROM visits WHERE {humans}")[0]
            bots = q("SELECT COUNT(*) FROM visits WHERE device = 'bot'")[0][0]
            top = lambda col, where="": q(  # noqa: E731
                f"""SELECT COALESCE(NULLIF({col}, ''), '–'), COUNT(DISTINCT ip || '|' || user_agent || '|' ||
                           date(ts,'unixepoch')) n FROM visits WHERE {humans} {where}
                    GROUP BY 1 ORDER BY n DESC LIMIT 15""")
            countries, devices, oss, browsers = top("country"), top("device"), top("os"), top("browser")
            refs = top("ref_domain", f"AND ref_domain NOT IN ('', '{own_host}')")
            langs = top("lang")
            recent = q(f"""SELECT datetime(ts,'unixepoch','localtime'), country, device, os, browser, ref_domain
                           FROM visits WHERE {humans} ORDER BY ts DESC LIMIT 40""")
        e = lambda v: html.escape(str(v if v is not None else "–"))  # noqa: E731

        def table(title, rows, heads):
            body = "".join("<tr>" + "".join(f"<td>{e(c)}</td>" for c in r) + "</tr>" for r in rows)
            return (f"<section><h2>{e(title)}</h2><table><tr>" + "".join(f"<th>{h}</th>" for h in heads)
                    + f"</tr>{body or '<tr><td>no data yet</td></tr>'}</table></section>")

        return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex, nofollow">
<title>{e(self.app)} stats</title><style>
body{{margin:0;padding:16px;background:#1b262b;color:#e6eef0;font:14px Roboto,"Segoe UI",sans-serif}}
h1{{font-size:20px;margin:0 0 4px}} h2{{font-size:15px;margin:0 0 6px;color:#9fb2b8;font-weight:500}}
.grid{{display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:14px;margin-top:14px}}
section{{background:rgba(27,38,43,.85);border:1px solid #34464f;border-radius:10px;padding:10px 12px;overflow-x:auto}}
table{{border-collapse:collapse;width:100%}} td,th{{padding:3px 6px;border-bottom:1px solid #34464f;text-align:left;
white-space:nowrap}} th{{color:#9fb2b8;font-weight:500}} .m{{color:#9fb2b8;font-size:12px}}
.wide{{grid-column:1/-1}}</style></head><body>
<h1>{e(self.app)} – visitors</h1>
<div class="m">{totals[1]} visitors · {totals[0]} page loads · {bots} bot requests (not counted) ·
visitor = same IP and browser on one day · times = server local time</div>
<div class="grid">
{table("Last 30 days", days, ["Day", "Page loads", "Visitors"])}
{table("Countries", countries, ["Country", "Visitors"])}
{table("Referrers", refs, ["Site", "Visitors"])}
{table("Devices", devices, ["Device", "Visitors"])}
{table("Operating systems", oss, ["OS", "Visitors"])}
{table("Browsers", browsers, ["Browser", "Visitors"])}
{table("Languages", langs, ["Language", "Visitors"])}
<div class="wide">{table("Latest page loads", recent, ["Time", "Country", "Device", "OS", "Browser", "From"])}</div>
</div>
<p class="m">IP to country: <a style="color:#4fc3f7" href="https://db-ip.com">IP Geolocation by DB-IP</a> (CC BY 4.0)</p>
</body></html>""".encode("utf-8")
