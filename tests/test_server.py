import http.client
import json
from contextlib import ExitStack
from datetime import datetime
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch

import app


class QuietHandler(app.SurveyHandler):
    def log_message(self, format, *args):
        pass


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = app.SurveyServer(("127.0.0.1", 0), QuietHandler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.thread.join()
        cls.server.server_close()

    def request(self, path, headers=None, method="GET"):
        connection = http.client.HTTPConnection(*self.server.server_address, timeout=3)
        try:
            connection.request(method, path, headers=headers or {})
            response = connection.getresponse()
            return response.status, response.headers, response.read()
        finally:
            connection.close()

    def test_reading_and_hardware_unavailable(self):
        value = {"rssi": -61, "ssid": None, "bssid": None, "source": "test"}
        with patch.object(app.wifi_radio, "get_reading", return_value=value):
            status, headers, body = self.request("/api/reading")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertEqual(json.loads(body), {"ok": True, "reading": value})

        with patch.object(app.wifi_radio, "get_reading", side_effect=app.wifi_radio.RadioError("未接続")):
            status, _, body = self.request("/api/reading")
        self.assertEqual(status, 503)
        self.assertEqual(json.loads(body), {"ok": False, "error": "未接続"})

    def test_unrelated_origin_or_host_cannot_trigger_a_reading(self):
        with patch.object(app.wifi_radio, "get_reading") as read:
            for headers in (
                {"Origin": "https://example.org"},
                {"Sec-Fetch-Site": "cross-site"},
                {"Host": "example.org"},
            ):
                self.assertEqual(self.request("/api/reading", headers)[0], 403)
            self.assertEqual(self.request("/api/reading", method="HEAD")[0], 405)
            read.assert_not_called()

    def test_scan_requires_same_origin_get_and_has_a_completion_time(self):
        with patch.object(app.wifi_radio, "scan_networks", return_value=[]) as scan:
            for headers in ({"Origin": "https://example.org"}, {"Sec-Fetch-Site": "cross-site"},
                            {"Host": "other.local"}):
                self.assertEqual(self.request("/api/scan", headers)[0], 403)
            self.assertEqual(self.request("/api/scan", method="HEAD")[0], 405)
            scan.assert_not_called()
            status, headers, body = self.request("/api/scan")
            result = json.loads(body)
            self.assertEqual(status, 200)
            self.assertEqual(headers["Cache-Control"], "no-store")
            self.assertTrue(result["ok"])
            self.assertEqual(result["networks"], [])
            self.assertIsNotNone(datetime.fromisoformat(result["scannedAt"]).utcoffset())
            scan.assert_called_once_with()

    def test_scan_contention_and_recovery_after_failure(self):
        entered = threading.Event()
        release = threading.Event()
        def blocked():
            entered.set()
            release.wait(timeout=3)
            raise app.wifi_radio.RadioError("位置情報の利用を許可してください。")

        first = []
        with patch.object(app.wifi_radio, "scan_networks", side_effect=blocked) as scan:
            worker = threading.Thread(target=lambda: first.append(self.request("/api/scan")))
            worker.start()
            try:
                self.assertTrue(entered.wait(timeout=2))
                self.assertEqual(self.request("/api/scan")[0], 409)
                scan.assert_called_once()
            finally:
                release.set()
                worker.join(timeout=2)
            self.assertEqual(first[0][0], 503)
        with patch.object(app.wifi_radio, "scan_networks", return_value=[]):
            self.assertEqual(self.request("/api/scan")[0], 200)

    def test_cold_load_queues_parallel_ui_requests(self):
        # Delay accept until one browser's burst of asset requests is waiting.
        with app.SurveyServer(("127.0.0.1", 0), QuietHandler) as server, ExitStack() as stack:
            clients = []
            for _ in range(16):
                client = http.client.HTTPConnection(*server.server_address, timeout=3)
                stack.callback(client.close)
                client.request("HEAD", "/radio-change.js")
                clients.append(client)
            server.timeout = 3
            for client in clients:
                server.handle_request()
            for client in clients:
                with client.getresponse() as response:
                    self.assertEqual(response.status, 200)

    def test_only_assets_inside_static_directory_are_served(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            assets = root / "static"
            assets.mkdir()
            (root / "private.txt").write_text("private")
            (assets / "index.html").write_text("<title>Wi-Fi</title>")
            (assets / "map.js").write_text("let map;")
            restricted = ["/%2e%2e/private.txt", "/static/%2e%2e/private.txt"]
            try:
                (assets / "link").symlink_to(root / "private.txt")
            except OSError as exc:
                # Windows runners may lack the privilege required to make symlinks.
                if getattr(exc, "winerror", None) != 1314:
                    raise
            else:
                restricted.append("/link")
            with patch.object(app, "STATIC_DIR", assets):
                self.assertEqual(self.request("/")[2], b"<title>Wi-Fi</title>")
                self.assertEqual(self.request("/static/map.js?v=1")[2], b"let map;")
                self.assertEqual(self.request("/map.js")[2], b"let map;")
                for path in restricted:
                    self.assertEqual(self.request(path)[0], 404)


if __name__ == "__main__":
    unittest.main()
