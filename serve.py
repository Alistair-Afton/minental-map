"""Static server for the Minental map site.

`python -m http.server` 404s on `/index` (no extension), speaks
HTTP/1.0 (a fresh TCP connection per tile — brutal through tunnels),
and has no caching policy. This adds:
  - `/` and `/index` -> 301 to `/index.html`
  - HTTP/1.1 keep-alive (one connection for the whole tile burst)
  - Cache-Control: tiles immutable, app files no-cache
  - correct MIME for .js/.json/.png/.webp
  - directory listing disabled (index.html only)

Run:  python serve.py  (binds 0.0.0.0:8741)
"""
import http.server
import os
import posixpath
import re
import urllib.parse

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = 8741

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json",
    ".png": "image/png",
    ".webp": "image/webp",
    ".svg": "image/svg+xml",
    ".ico": "image/x-icon",
    ".txt": "text/plain; charset=utf-8",
    ".md": "text/markdown; charset=utf-8",
}

TILE_RE = re.compile(r"^/\d+/")


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def guess_type(self, path):  # noqa: D401 - override for our ext set
        ext = os.path.splitext(urllib.parse.urlparse(path).path)[1].lower()
        return MIME.get(ext, "application/octet-stream")

    def send_head(self):
        path = urllib.parse.urlparse(self.path).path
        # `/` and `/index` (and `/index/`) all land on index.html.
        clean = posixpath.normpath(path)
        self._cache_ctl = None
        if clean in ("/", "/index", "/index/"):
            self.send_response(301)
            self.send_header("Location", "/index.html")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return None
        # Pyramid tiles are content-versioned by ?v=TILE_V -> immutable.
        # Everything else (app.js, index.html, bounds.json) revalidates.
        self._cache_ctl = (
            "public, max-age=31536000, immutable" if TILE_RE.match(path)
            else "no-cache"
        )
        return super().send_head()

    def end_headers(self):
        ctl = getattr(self, "_cache_ctl", None)
        if ctl:
            self.send_header("Cache-Control", ctl)
        super().end_headers()

    def list_directory(self, path):  # no directory listing
        self.send_error(404, "File not found")
        return None

    def log_message(self, fmt, *args):  # quiet tile spam; errors still show
        if " 404 " not in (args[1] if len(args) > 1 else ""):
            super().log_message(fmt, *args)


if __name__ == "__main__":
    http.server.ThreadingHTTPServer.allow_reuse_address = True
    with http.server.ThreadingHTTPServer(("0.0.0.0", PORT), Handler) as srv:
        print(f"serving {ROOT} on 0.0.0.0:{PORT} (HTTP/1.1 keep-alive)")
        srv.serve_forever()
