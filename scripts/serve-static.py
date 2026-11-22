#!/usr/bin/env python3
"""Lightweight temporary static HTTP server with COOP/COEP headers (ARCH-006)."""

from __future__ import annotations

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys


class CrossOriginIsolatedStaticHandler(SimpleHTTPRequestHandler):
    """Serves static files with Cross-Origin Isolation headers for SharedArrayBuffer."""

    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        "": "application/octet-stream",
        ".html": "text/html; charset=utf-8",
        ".js": "text/javascript; charset=utf-8",
        ".mjs": "text/javascript; charset=utf-8",
        ".wasm": "application/wasm",
        ".json": "application/json; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".svg": "image/svg+xml",
    }

    def __init__(self, *args, fallback_entry: str | None = None, **kwargs) -> None:
        self._fallback_entry = fallback_entry
        super().__init__(*args, **kwargs)

    def do_GET(self) -> None:
        if self._fallback_entry and self.path in ("/", "/index.html"):
            self.path = self._fallback_entry
        super().do_GET()

    def do_HEAD(self) -> None:
        if self._fallback_entry and self.path in ("/", "/index.html"):
            self.path = self._fallback_entry
        super().do_HEAD()

    def end_headers(self) -> None:
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()


class ReusableThreadingHTTPServer(ThreadingHTTPServer):
    allow_reuse_address = True


def resolve_serve_root(repo_root: Path, explicit_dir: str | None) -> tuple[Path, str | None]:
    if explicit_dir is not None:
        target = Path(explicit_dir).resolve()
        fallback = (
            "/static-check.html"
            if not (target / "index.html").is_file() and (target / "static-check.html").is_file()
            else None
        )
        return target, fallback

    dist_dir = repo_root / "web" / "dist"
    if (dist_dir / "index.html").is_file():
        return dist_dir, None

    public_dir = repo_root / "web" / "public"
    return public_dir, "/static-check.html"


def main() -> int:
    repo_root = Path(__file__).resolve().parent.parent
    parser = argparse.ArgumentParser(
        description="Serve Circuits static web assets with COOP/COEP headers."
    )
    parser.add_argument("--host", default="127.0.0.1", help="Bind address (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8080, help="Bind port (default: 8080)")
    parser.add_argument(
        "--dir", default=None, help="Explicit directory to serve (defaults to web/dist or web/public)"
    )
    args = parser.parse_args()

    serve_dir, fallback_entry = resolve_serve_root(repo_root, args.dir)
    if not serve_dir.is_dir():
        print(f"ERROR: Serve directory does not exist: {serve_dir}", file=sys.stderr)
        return 1

    handler = partial(
        CrossOriginIsolatedStaticHandler,
        directory=str(serve_dir),
        fallback_entry=fallback_entry,
    )

    with ReusableThreadingHTTPServer((args.host, args.port), handler) as httpd:
        mode = f"{serve_dir} (entry -> {fallback_entry})" if fallback_entry else str(serve_dir)
        print(
            f"Serving Circuits static web server at http://{args.host}:{args.port}/ from {mode}",
            flush=True,
        )
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nShutting down static web server.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
