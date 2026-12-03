"""Serve the desktop WebView on a stable, authenticated loopback origin."""

from http import HTTPStatus
from http.server import ThreadingHTTPServer
import hmac
import secrets
from threading import Thread

from app import SurveyHandler


class DesktopHandler(SurveyHandler):
    def log_message(self, format, *args):
        # The private WebView bootstrap URL contains a session credential.
        pass

    def end_headers(self):
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Security-Policy", "default-src 'self'; img-src 'self' data: blob:; "
                         "style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'")
        super().end_headers()

    def _serve(self, head):
        server = self.server
        if self.headers.get("Host") != server.authority:
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        if not head and self.path == server.bootstrap_path:
            self.send_response(HTTPStatus.FOUND)
            self.send_header("Set-Cookie", f"{server.session_cookie}; HttpOnly; SameSite=Strict; Path=/")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Location", "/")
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        cookies = self.headers.get("Cookie", "").split(";")
        if not any(hmac.compare_digest(cookie.strip().encode("latin-1"), server.session_cookie.encode("ascii"))
                   for cookie in cookies):
            self.send_error(HTTPStatus.FORBIDDEN)
            return
        super()._serve(head)


class DesktopServer(ThreadingHTTPServer):
    def __init__(self, profile):
        profile.mkdir(mode=0o700, parents=True, exist_ok=True)
        port_file = profile / "origin-port"
        if port_file.exists():
            port = int(port_file.read_text(encoding="ascii").strip())
            if not 1024 <= port <= 65535:
                raise ValueError("保存されたローカルポートの番号が無効です。")
            super().__init__(("127.0.0.1", port), DesktopHandler)
        else:
            # Keep the port (and therefore the IndexedDB origin) across launches.
            # Avoid assigning an ephemeral client port which can be busy after a restart.
            for attempt in range(32):
                try:
                    super().__init__(("127.0.0.1", 10000 + secrets.randbelow(18000)), DesktopHandler)
                    break
                except OSError:
                    if attempt == 31:
                        raise
            try:
                with port_file.open("x", encoding="ascii") as stream:
                    stream.write(str(self.server_port))
            except BaseException:
                self.server_close()
                raise
        self.authority = f"127.0.0.1:{self.server_port}"
        self.origin = "http://" + self.authority
        self.bootstrap_path = "/session/" + secrets.token_urlsafe(32)
        self.session_cookie = "signal_atlas_session=" + secrets.token_urlsafe(32)
        self.thread = Thread(target=self.serve_forever, name="SignalAtlasLocal", daemon=True)
        self.thread.start()

    def stop(self):
        self.shutdown()
        self.thread.join()
        self.server_close()
