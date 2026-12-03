import http.client
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "desktop" / "linux"))
from local_server import DesktopServer


class DesktopServerTest(unittest.TestCase):
    def request(self, server, path, headers=None):
        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=3)
        try:
            connection.request("GET", path, headers=headers or {})
            response = connection.getresponse()
            return response.status, dict(response.headers), response.read()
        finally:
            connection.close()

    def test_authenticated_survey_origin_survives_restart(self):
        with TemporaryDirectory() as tmp:
            profile = Path(tmp)
            server = DesktopServer(profile)
            try:
                original = server.origin
                self.assertEqual(self.request(server, "/api/reading")[0], 403)
                self.assertEqual(self.request(server, "/", {"Host": "elsewhere.invalid"})[0], 403)
                status, headers, _ = self.request(server, server.bootstrap_path)
                self.assertEqual(status, 302)
                self.assertEqual(headers["Location"], "/")
                cookie = headers["Set-Cookie"].split(";", 1)[0]
                self.assertEqual(self.request(server, "/", {"Cookie": cookie})[0], 200)
                self.assertEqual(self.request(server, "/api/scan", {"Cookie": cookie, "Origin": "https://example.org"})[0], 403)
                with patch("wifi_radio.scan_networks", return_value=[]):
                    self.assertEqual(self.request(server, "/api/scan", {"Cookie": cookie})[0], 200)
            finally:
                server.stop()
            server = DesktopServer(profile)
            try:
                self.assertEqual(server.origin, original)
                self.assertEqual(self.request(server, "/api/reading", {"Cookie": cookie})[0], 403)
            finally:
                server.stop()
