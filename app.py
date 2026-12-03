"""Wi-Fi 調査マップのローカルサーバー。python3 app.py で起動する。"""

import argparse
import json
import shutil
import sys
import threading
import webbrowser
from datetime import datetime, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlsplit

import wifi_radio


STATIC_DIR = Path(__file__).resolve().parent / "static"
STATIC_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".png": "image/png",
}
SCAN_LOCK = threading.Lock()


class SurveyServer(ThreadingHTTPServer):
    # A cold browser opens parallel connections for the UI scripts and styles.
    request_queue_size = max(64, ThreadingHTTPServer.request_queue_size)


class SurveyHandler(BaseHTTPRequestHandler):
    def do_GET(self):
        self._serve(head=False)

    def do_HEAD(self):
        self._serve(head=True)

    def _serve(self, head):
        port = self.server.server_port
        hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        if port == 80:
            hosts.update({"127.0.0.1", "localhost"})
        host = self.headers.get("Host", "").lower()
        if host not in hosts:
            self.send_error(HTTPStatus.FORBIDDEN)
            return

        try:
            path = unquote(urlsplit(self.path).path, errors="strict")
        except (UnicodeDecodeError, ValueError):
            self.send_error(HTTPStatus.BAD_REQUEST)
            return
        if path in ("/api/reading", "/api/scan"):
            origin = self.headers.get("Origin")
            fetch_site = self.headers.get("Sec-Fetch-Site")
            if (origin and origin != f"http://{host}") or fetch_site not in (
                None, "same-origin", "none"
            ):
                self._json(HTTPStatus.FORBIDDEN, {"ok": False, "error": "同じ画面から計測してください。"}, head)
                return
            if head:
                self.send_response(HTTPStatus.METHOD_NOT_ALLOWED)
                self.send_header("Allow", "GET")
                self.end_headers()
                return
            if path == "/api/scan":
                self._scan()
            else:
                self._reading()
            return
        self._asset(path, head)

    def _reading(self):
        try:
            reading = wifi_radio.get_reading()
        except wifi_radio.RadioError as exc:
            self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": str(exc)})
            return
        self._json(HTTPStatus.OK, {"ok": True, "reading": reading})

    def _scan(self):
        if not SCAN_LOCK.acquire(blocking=False):
            self._json(HTTPStatus.CONFLICT, {"ok": False, "error": "周辺Wi-Fiをスキャン中です。完了後に再試行してください。"})
            return
        try:
            networks = wifi_radio.scan_networks()
            scanned_at = datetime.now(timezone.utc).isoformat(timespec="milliseconds")
        except wifi_radio.RadioError as exc:
            self._json(HTTPStatus.SERVICE_UNAVAILABLE, {"ok": False, "error": str(exc)})
            return
        finally:
            SCAN_LOCK.release()
        self._json(HTTPStatus.OK, {"ok": True, "scannedAt": scanned_at, "networks": networks})

    def _json(self, status, payload, head=False):
        body = json.dumps(payload, ensure_ascii=False, allow_nan=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def _asset(self, path, head):
        relative_path = path.removeprefix("/static/").lstrip("/") if path != "/" else "index.html"
        try:
            target = (STATIC_DIR / relative_path).resolve()
            if not target.is_relative_to(STATIC_DIR) or not target.is_file():
                self.send_error(HTTPStatus.NOT_FOUND)
                return
            with target.open("rb") as stream:
                content_type = STATIC_TYPES.get(target.suffix.lower(), "application/octet-stream")
                self.send_response(HTTPStatus.OK)
                self.send_header("Content-Type", content_type)
                self.send_header("Content-Length", str(target.stat().st_size))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.end_headers()
                if not head:
                    shutil.copyfileobj(stream, self.wfile)
        except (FileNotFoundError, ValueError, RuntimeError):
            self.send_error(HTTPStatus.NOT_FOUND)


def main():
    if sys.platform == "win32":
        # Redirected consoles on Windows can default to a code page that
        # cannot represent the Japanese startup and diagnostic messages.
        for stream in (sys.stdout, sys.stderr):
            if stream is not None:
                stream.reconfigure(encoding="utf-8", errors="backslashreplace")
    parser = argparse.ArgumentParser(description="Wi-Fi 調査マップをこの端末で開きます。")
    parser.add_argument("--port", type=int, default=8765, help="待ち受けポート（既定 8765）")
    parser.add_argument("--no-browser", action="store_true", help="ブラウザーを自動で開かない")
    args = parser.parse_args()
    if not 0 <= args.port <= 65535:
        parser.error("--port は 0 から 65535 の整数で指定してください。")

    try:
        server = SurveyServer(("127.0.0.1", args.port), SurveyHandler)
    except OSError as exc:
        print(f"サーバーを起動できませんでした。{exc}", file=sys.stderr)
        return 1
    with server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"Wi-Fi 調査マップ  {url}  （終了は Ctrl+C）", flush=True)
        if not args.no_browser:
            threading.Thread(target=webbrowser.open, args=(url,), daemon=True).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
