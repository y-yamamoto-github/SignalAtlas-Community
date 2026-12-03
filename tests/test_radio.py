import base64
import json
import unittest
from unittest.mock import call, patch

import wifi_radio


@patch("wifi_radio.sys.platform", "darwin")
class MacRadioTest(unittest.TestCase):
    def test_reports_rssi_when_names_are_redacted(self):
        output = '{"rssi": -67, "ssid": null, "bssid": null}'
        with patch.object(wifi_radio, "_run", return_value=output):
            self.assertEqual(wifi_radio.get_reading(), {
                "rssi": -67, "ssid": None, "bssid": None, "source": "CoreWLAN",
            })

    def test_unavailable_rssi_never_becomes_a_measurement(self):
        for output in ("{}", '{"rssi": 0}', '{"rssi": null}'):
            with self.subTest(output=output), patch.object(wifi_radio, "_run", return_value=output):
                with self.assertRaises(wifi_radio.RadioError):
                    wifi_radio.get_reading()

    def test_positive_transmit_rate_is_preserved_when_identifiers_are_redacted(self):
        for rate in (721.5, 0, -1, None):
            with self.subTest(rate=rate), patch.object(wifi_radio, "_run", return_value=json.dumps({
                "rssi": -64, "ssid": None, "bssid": None, "txRateMbps": rate,
            })):
                result = wifi_radio.get_reading()
                self.assertEqual(result.get("txRateMbps"), 721.5 if rate == 721.5 else None)


    def test_scan_reports_permission_separately_from_an_empty_scan(self):
        with patch.object(wifi_radio, "_run", return_value='{"error":"location"}'):
            with self.assertRaisesRegex(wifi_radio.RadioError, "位置情報"):
                wifi_radio.scan_networks()
        with patch.object(wifi_radio, "_run", return_value='{"networks":[]}'):
            self.assertEqual(wifi_radio.scan_networks(), [])

    def test_scan_bounds_bonded_channels_using_advertised_segments(self):
        def observation(channel, width, tags):
            return dict(ssid=None, bssid=None, rssi=-64, band="5", channel=channel,
                        widthMHz=width, ie=base64.b64encode(bytes(tags)).decode())
        networks = [
            observation(36, 80, [192, 5, 1, 42, 0, 0, 0]),        # 80 MHz
            observation(36, 160, [192, 5, 1, 42, 50, 0, 0]),      # 160 MHz
            observation(36, 160, [192, 5, 1, 42, 155, 0, 0]),     # 80+80
            observation(36, 80, [192, 5, 1]),                     # truncated element
            observation(36, 40, [61, 2, 36, 1]),                  # secondary above
            observation(44, 20, []),
        ]
        with patch.object(wifi_radio, "_run", return_value=json.dumps({"networks": networks})):
            actual = wifi_radio.scan_networks()
        self.assertEqual([ap["centerMHz"] for ap in actual],
                         [5210, 5250, None, None, 5190, 5220])
        self.assertTrue(all("ie" not in ap and ap["ssid"] is None for ap in actual))


@patch("wifi_radio.sys.platform", "linux")
class LinuxRadioTest(unittest.TestCase):
    def setUp(self):
        self.iw = "/test/sbin/iw"
        which = patch("wifi_radio.shutil.which", return_value=self.iw)
        self.which = which.start()
        self.addCleanup(which.stop)
        runner = patch.object(wifi_radio, "_run")
        self.run_command = runner.start()
        self.addCleanup(runner.stop)

    def test_reads_connected_interface_and_decodes_japanese_ssid(self):
        self.run_command.side_effect = [
            "phy#0\n\tInterface wlan0\nphy#1\n\tInterface wlan1\n",
            "Not connected.\n",
            "Connected to 02:AB:23:45:67:89 (on wlan1)\n"
            "\tSSID: \\xe8\\xaa\\xbf\\xe6\\x9f\\xbb lab\n"
            "\tfreq: 5180\n\tsignal: -73 dBm\n",
        ]
        self.assertEqual(wifi_radio.get_reading(), {
            "rssi": -73, "ssid": "調査 lab", "bssid": "02:ab:23:45:67:89", "source": "iw",
        })
        self.assertEqual(self.run_command.call_args_list, [
            call([self.iw, "dev"]), call([self.iw, "dev", "wlan0", "link"]),
            call([self.iw, "dev", "wlan1", "link"]),
        ])

    def test_missing_iw_offers_manual_input(self):
        self.which.return_value = None
        with self.assertRaisesRegex(wifi_radio.RadioError, "手入力"):
            wifi_radio.get_reading()
        self.run_command.assert_not_called()

    def test_unassociated_interface_has_no_measurement(self):
        self.run_command.side_effect = ["phy#0\n\tInterface wlan0\n", "Not connected.\n"]
        with self.assertRaises(wifi_radio.RadioError):
            wifi_radio.get_reading()

    def test_reads_iw_outside_desktop_path_and_reports_tx_link_rate(self):
        self.which.side_effect = [None, self.iw]
        self.run_command.side_effect = [
            "phy#0\n\tInterface wlan0\n",
            "Connected to 00:00:5e:00:53:01 (on wlan0)\n\tsignal: -43 dBm\n"
            "\trx bitrate: 866.7 MBit/s\n\ttx bitrate: 433.3 MBit/s 80MHz VHT-MCS 9\n",
        ]
        self.assertEqual(wifi_radio.get_reading()["txRateMbps"], 433.3)
        self.which.assert_called_with("iw", path="/usr/sbin:/sbin")

    def test_quality_percentage_is_not_a_dbm_measurement(self):
        self.run_command.side_effect = [
            "phy#0\n\tInterface wlan0\n",
            "Connected to 02:ab:23:45:67:89 (on wlan0)\n\tsignal: 70 %\n",
        ]
        with self.assertRaises(wifi_radio.RadioError):
            wifi_radio.get_reading()

    def test_passive_scan_primary_frequency_signal_and_width(self):
        fields = [
            ("2484", "-64.50 dBm", "SSID: "),
            ("5180", "-47.25 dBm", "SSID: test\n\tVHT operation:\n"
             "\t\t * channel width: 1 (80 MHz)\n\t\t * center freq segment 1: 42"
             "\n\t\t * center freq segment 2: 0"),
            ("5935", "-72.00 dBm", "SSID: six"),
            ("5975", "-54.-01 dBm", "SSID: six2"),
            ("2437", "-55.00 dBm", "SSID: office\n\tHT operation:\n"
             "\t\t * secondary channel offset: below"),
            ("2412", "91/100", "SSID: unspecified strength"),
            ("2462", "-36 dBm", "last seen: 130000 ms ago"),
        ]
        dump = "".join(
            f"BSS 02:00:00:00:00:{i:02x}(on wlan0)\n\tfreq: {freq}\n"
            f"\tsignal: {signal}\n\t{text}\n" for i, (freq, signal, text) in enumerate(fields)
        )
        self.run_command.side_effect = ["phy#0\n\tInterface wlan0\n", dump]
        actual = wifi_radio.scan_networks()
        self.assertEqual([(a["channel"], a["band"], a["rssi"], a["widthMHz"], a["centerMHz"])
                          for a in actual], [
            (36, "5", -47, 80, 5210), (5, "6", -54, None, None),
            (6, "2.4", -55, 40, 2427), (14, "2.4", -64, None, None),
            (2, "6", -72, None, None),
        ])
        self.assertIsNone(actual[3]["ssid"])
        self.run_command.assert_called_with([self.iw, "dev", "wlan0", "scan", "passive"], timeout=45)

    def test_scan_permission_error_and_unavailable_adapters(self):
        self.which.side_effect = lambda name: self.iw if name == "iw" else None
        self.run_command.side_effect = ["phy#0\n\tInterface wlan0\n", wifi_radio.RadioError("failed")]
        with self.assertRaisesRegex(wifi_radio.RadioError, "権限"):
            wifi_radio.scan_networks()
        self.run_command.side_effect = ["phy#0\n"]
        with self.assertRaisesRegex(wifi_radio.RadioError, "無線アダプター"):
            wifi_radio.scan_networks()

    def test_networkmanager_refresh_reads_fresh_dbm_observations_without_elevation(self):
        self.which.side_effect = lambda name: self.iw if name == "iw" else "/usr/bin/" + name
        device = "/org/freedesktop/NetworkManager/Devices/2"

        def observation(last_octet, signal, age):
            return (f"BSS 00:00:5e:00:53:{last_octet}(on wlan0)\n"
                    f"\tfreq: 5260.0\n\tsignal: {signal}\n\tSSID: lab\n{age}")

        dump = (observation("01", "-61.50 dBm", "\tlast seen: 12 ms ago\n") +
                observation("02", "-41 dBm", "\tlast seen: 5000 ms ago\n") +
                observation("03", "-31 dBm", "") +
                observation("04", "99/100", "\tlast seen: 5 ms ago\n"))
        self.run_command.side_effect = [
            "phy#0\n\tInterface wlan0\n", wifi_radio.RadioError("not permitted"),
            device + "\n", "x 100\n", "irrelevant list", "x 750\n", dump,
        ]
        with patch.object(wifi_radio.time, "monotonic", side_effect=[1.0, 1.1, 1.8]):
            found = wifi_radio.scan_networks()
        self.assertEqual([(ap["bssid"], ap["rssi"], ap["channel"]) for ap in found],
                         [("00:00:5e:00:53:01", -62, 52)])
        self.assertIn(call(["/usr/bin/nmcli", "-g", "BSSID", "device", "wifi", "list",
                            "ifname", "wlan0", "--rescan", "yes"], timeout=45),
                      self.run_command.call_args_list)
        self.run_command.assert_called_with([self.iw, "dev", "wlan0", "scan", "dump"])

    def test_networkmanager_cached_list_does_not_become_a_measurement(self):
        self.which.side_effect = lambda name: self.iw if name == "iw" else "/usr/bin/" + name
        self.run_command.side_effect = [
            "phy#0\n\tInterface wlan0\n", wifi_radio.RadioError("not permitted"),
            "/org/freedesktop/NetworkManager/Devices/2\n", "x 100\n", "cached list", "x 100\n",
        ]
        with self.assertRaisesRegex(wifi_radio.RadioError, "新しいスキャン"):
            wifi_radio.scan_networks()
        self.assertFalse(any("dump" in entry.args[0] for entry in self.run_command.call_args_list))
