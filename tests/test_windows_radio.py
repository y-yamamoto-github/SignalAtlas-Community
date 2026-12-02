import ctypes as c
import struct
import types
import unittest
from unittest.mock import patch

import wifi_radio
import windows_radio as radio


def network(frequency, signal, mac, name, timestamp=0):
    entry = radio._Bss()
    entry.center_khz = frequency * 1000
    entry.rssi = signal
    entry.bssid[:] = bytes.fromhex(mac)
    entry.ssid.length = len(name)
    entry.ssid.data[:len(name)] = name
    entry.host_timestamp = timestamp
    return entry


def bss_list(entries, ies=None):
    ies = ies or [b""] * len(entries)
    blob_offset = 8 + len(entries) * c.sizeof(radio._Bss)
    cursor = blob_offset
    for i, (entry, data) in enumerate(zip(entries, ies)):
        entry.ie_offset = cursor - (8 + i * c.sizeof(radio._Bss))
        entry.ie_size = len(data)
        cursor += len(data)
    return struct.pack("<II", cursor, len(entries)) + b"".join(map(bytes, entries)) + b"".join(ies)


class WindowsWlanTests(unittest.TestCase):
    def test_fixed_width_structs_match_windows_x64(self):
        self.assertEqual(c.sizeof(radio._Guid), 16)
        self.assertEqual(c.sizeof(radio._Interface), 532)
        self.assertEqual(c.sizeof(radio._Connection), 604)
        self.assertEqual(c.sizeof(radio._Bss), 360)
        self.assertEqual(radio._Bss.host_timestamp.offset, 80)
        self.assertEqual(radio._Bss.ie_offset.offset, 352)
        if c.sizeof(c.c_void_p) == 8:
            self.assertEqual(c.sizeof(radio._Notification), 40)
            self.assertEqual(radio._Notification.data.offset, 32)

    def test_bss_parser_preserves_real_rssi_and_rejects_old_observations(self):
        first = network(5180, -55, "001122334455", "会議室".encode(), 300)
        first.phy = 8
        first.capability = 16
        first.beacon_tu = 100
        old = network(5200, -40, "001122334466", b"Old", 100)
        unnamed = network(5955, -74, "000000000000", b"", 0)
        unnamed.phy = 10
        data = bss_list([first, old, unnamed], [bytes([192, 3, 1, 42, 0, 7, 3]) + b"JP ", b"", b""])
        scan = radio._bss_networks(data, earliest=200)
        self.assertEqual(len(scan), 2)
        self.assertEqual(scan[0], {
            "ssid": "会議室", "bssid": "00:11:22:33:44:55", "rssi": -55,
            "band": "5", "channel": 36, "widthMHz": 80, "centerMHz": 5210,
            "phyModes": ["ac"], "beaconIntervalMs": 102, "countryCode": "JP",
            "security": "Protected",
        })
        self.assertEqual(scan[1]["band"], "6")
        self.assertIsNone(scan[1]["ssid"])
        self.assertIsNone(scan[1]["bssid"])
        self.assertIsNone(scan[1]["widthMHz"])

    def test_untrusted_ie_offset_and_truncated_list(self):
        first = network(2437, -48, "001122334455", b"Lab")
        first.ie_offset = 2 ** 32 - 1
        first.ie_size = 10
        raw = struct.pack("<II", 8 + c.sizeof(first), 1) + bytes(first)
        self.assertIsNone(radio._bss_networks(raw, 0)[0]["widthMHz"])
        with self.assertRaises(wifi_radio.RadioError):
            radio._bss_networks(raw[:-1], 0)

    def test_windows_connected_rssi_with_and_without_identity(self):
        interface = radio._Interface()
        interface.state = radio.CONNECTED
        connection = radio._Connection()
        connection.state = radio.CONNECTED
        connection.association.bssid[:] = bytes.fromhex("aabbccddeeff")
        connection.association.ssid.length = 4
        connection.association.ssid.data[:4] = b"Lab1"
        connection.association.tx_kbps = 1201000
        for hidden in (False, True):
            def query(_interface, opcode, _value_type):
                if opcode == radio.RSSI_OPCODE:
                    return radio.LONG(-67)
                if hidden:
                    radio._check(radio.ACCESS_DENIED)
                return connection

            session = types.SimpleNamespace(interfaces=lambda: [interface], query=query)
            with patch.object(radio, "_Wlan") as factory, patch.object(wifi_radio.sys, "platform", "win32"):
                factory.return_value.__enter__.return_value = session
                reading = wifi_radio.get_reading()
            self.assertEqual(reading["rssi"], -67)
            self.assertEqual(reading["source"], "WLAN")
            self.assertEqual(reading["bssid"], None if hidden else "aa:bb:cc:dd:ee:ff")
            self.assertEqual(reading.get("txRateMbps"), None if hidden else 1201.0)

    def test_scan_callback_and_native_buffer_lifetime(self):
        interface = radio._Interface()
        interface.guid.first = 514
        raw = bss_list([
            network(2412, -61, "001122334455", b"Lobby"),
            network(2484, -47, "001122334466", b"Survey"),
        ])
        saved = c.create_string_buffer(raw)
        state = {}

        def open_handle(_version, _reserved, client_version, handle):
            c.cast(client_version, c.POINTER(radio.DWORD))[0] = 2
            c.cast(handle, c.POINTER(radio.HANDLE))[0] = 1
            return 0

        def register(_handle, notification_source, _ignore, callback, *_):
            self.assertEqual(notification_source, radio.NOTIF_ACM)
            state["callback"] = callback
            return 0

        def scan(_handle, guid, *_):
            notice = radio._Notification()
            notice.source = radio.NOTIF_ACM
            notice.code = radio.SCAN_FAILED
            fn_type = c.CFUNCTYPE(None, c.POINTER(radio._Notification), radio.PVOID)
            callback = c.cast(state["callback"], fn_type)
            callback(c.byref(notice), None)
            notice.guid = c.cast(guid, c.POINTER(radio._Guid)).contents
            notice.code = radio.SCAN_COMPLETE
            callback(c.byref(notice), None)
            return 0

        def get_bss(_handle, _guid, _ssid, _bss_type, _secure, _reserved, output):
            c.cast(output, c.POINTER(radio.PVOID))[0] = c.addressof(saved)
            return 0

        def free_memory(pointer):
            state["freed"] = pointer.value

        def close_handle(_handle, _reserved):
            state["closed"] = True
            return 0

        def unused(*_):
            raise AssertionError("Unexpected API invocation")

        dll = types.SimpleNamespace(
            WlanOpenHandle=open_handle, WlanCloseHandle=close_handle,
            WlanEnumInterfaces=unused, WlanQueryInterface=unused,
            WlanRegisterNotification=register, WlanScan=scan,
            WlanGetNetworkBssList=get_bss, WlanFreeMemory=free_memory,
        )
        with patch.object(c, "WinDLL", return_value=dll, create=True), patch.object(c, "WINFUNCTYPE", c.CFUNCTYPE, create=True):
            with radio._Wlan() as wlan:
                observations = wlan.scan(interface)
        self.assertEqual([row["channel"] for row in observations], [1, 14])
        self.assertEqual(state["freed"], c.addressof(saved))
        self.assertTrue(state["closed"])

    def test_access_denied_reports_windows_location_setting(self):
        with self.assertRaisesRegex(wifi_radio.RadioError, "位置情報"):
            radio._check(radio.ACCESS_DENIED)
