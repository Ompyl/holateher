"""HTTP handler base for the train maps.

- JSON helpers, no caching of API answers
- static files only from web/dist (never data/ or the code); index.html is served for "/"
- ./ormstyle.json (OpenRailwayMap style proxy) and an optional hidden stats page
- routes: subclass and fill ROUTES = {"/api/state": method_name, ...}; methods get the parsed query dict
- JSON answers over 2 kB are gzipped when the browser accepts it (the Pi's upload through Funnel is the
  bottleneck; train lists compress about 8:1)
"""
import gzip
import json
import mimetypes
import os
import traceback
import urllib.parse
from http.server import BaseHTTPRequestHandler

from . import log

mimetypes.add_type("text/javascript", ".js")
mimetypes.add_type("image/svg+xml", ".svg")


class BaseHandler(BaseHTTPRequestHandler):
    DIST = None          # path of web/dist
    ROUTES = {}          # path -> method name
    orm = None           # OrmStyle
    visits = None        # Visits
    stats_path = None    # "/stats-<token>"

    # ------------------------------------------------------------ helpers
    def send_body(self, body, ctype="application/json; charset=utf-8", status=200, headers=None):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (headers or {"Cache-Control": "no-store"}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def send_json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        if len(body) > 2048 and "gzip" in (self.headers.get("Accept-Encoding") or ""):
            return self.send_body(gzip.compress(body, 5), status=status,
                                  headers={"Cache-Control": "no-store", "Content-Encoding": "gzip", "Vary": "Accept-Encoding"})
        self.send_body(body, status=status)

    @staticmethod
    def int_param(qs, name, default=None):
        try:
            return int(qs[name][0])
        except (KeyError, ValueError, IndexError):
            return default

    # ------------------------------------------------------------ dispatch
    def do_HEAD(self):
        self.do_GET()

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        path, qs = url.path, urllib.parse.parse_qs(url.query)
        try:
            if path in self.ROUTES:
                res = getattr(self, self.ROUTES[path])(qs)
                if isinstance(res, tuple):
                    return self.send_json(*res)
                return self.send_json(res)
            if path == "/ormstyle.json" and self.orm:
                body = self.orm.gz()
                if body is None:
                    return self.send_json({"error": "style not available"}, 502)
                return self.send_body(body, "application/json", headers={"Content-Encoding": "gzip", "Cache-Control": "public, max-age=3600"})
            if self.stats_path and path == self.stats_path and self.visits:
                host = self.headers.get("X-Forwarded-Host") or self.headers.get("Host") or ""
                return self.send_body(self.visits.stats_html(host), "text/html; charset=utf-8",
                                      headers={"Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow"})
        except Exception as e:
            traceback.print_exc()
            return self.send_json({"error": str(e)}, 500)
        return self.static(path)

    def static(self, path):
        if not self.DIST:
            return self.send_error(404)
        rel = "index.html" if path in ("/", "/index.html") else urllib.parse.unquote(path.lstrip("/"))
        full = os.path.realpath(os.path.join(self.DIST, rel))
        if not full.startswith(os.path.realpath(self.DIST) + os.sep) or not os.path.isfile(full):
            return self.send_error(404)
        if rel == "index.html" and self.visits:
            try:
                self.visits.log(self.headers, self.client_address[0], self.path)
            except Exception as e:
                log(f"visit log failed: {e}")
        with open(full, "rb") as f:
            body = f.read()
        ctype = mimetypes.guess_type(full)[0] or "application/octet-stream"
        # hashed asset names (Vite) can be cached for long, index.html never
        cache = "no-cache" if rel == "index.html" else ("public, max-age=31536000, immutable" if "/assets/" in "/" + rel else "public, max-age=3600")
        self.send_body(body, ctype, headers={"Cache-Control": cache})

    def log_message(self, fmt, *args):
        pass  # keep the console for the poller
