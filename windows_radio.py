"""Read Windows Wi-Fi through wlanapi.dll without localized command output."""

import ctypes as c
import struct
import threading
import time
from contextlib import contextmanager

from wifi_radio import RadioError, _band_channel, _valid_rssi, _vht_occupied


# These types are Windows ABI sizes, including when parser tests run elsewhere.
DWORD = c.c_uint32
LONG = c.c_int32
USHORT = c.c_uint16
BYTE = c.c_ubyte
HANDLE = c.c_void_p
PVOID = c.c_void_p

CONNECTED = 1
NOTIF_ACM = 8
SCAN_COMPLETE = 7
SCAN_FAILED = 8
BSS_TYPE_ANY = 3
RSSI_OPCODE = 0x10000102
CURRENT_CONNECTION_OPCODE = 7
ACCESS_DENIED = 5
SCAN_TIMEOUT_SECONDS = 5
FILETIME_UNIX_OFFSET = 116444736000000000


class _Guid(c.Structure):
    _fields_ = [("first", DWORD), ("second", USHORT), ("third", USHORT), ("tail", BYTE * 8)]


class _Ssid(c.Structure):
    _fields_ = [("length", DWORD), ("data", BYTE * 32)]


class _Interface(c.Structure):
    _fields_ = [("guid", _Guid), ("description", USHORT * 256), ("state", DWORD)]


class _Association(c.Structure):
    _fields_ = [
        ("ssid", _Ssid), ("bss_type", DWORD), ("bssid", BYTE * 6),
        ("phy", DWORD), ("phy_index", DWORD), ("quality", DWORD),
        ("rx_kbps", DWORD), ("tx_kbps", DWORD),
    ]


class _Connection(c.Structure):
    _fields_ = [
        ("state", DWORD), ("mode", DWORD), ("profile", USHORT * 256),
        ("association", _Association), ("security", DWORD * 4),
    ]


class _RateSet(c.Structure):
    _fields_ = [("length", DWORD), ("rates", USHORT * 126)]


class _Bss(c.Structure):
    _fields_ = [
        ("ssid", _Ssid), ("phy_id", DWORD), ("bssid", BYTE * 6),
        ("bss_type", DWORD), ("phy", DWORD), ("rssi", LONG),
        ("quality", DWORD), ("in_reg_domain", BYTE), ("beacon_tu", USHORT),
        ("timestamp", c.c_uint64), ("host_timestamp", c.c_uint64),
        ("capability", USHORT), ("center_khz", DWORD), ("rates", _RateSet),
        ("ie_offset", DWORD), ("ie_size", DWORD),
    ]


class _Notification(c.Structure):
    _fields_ = [
        ("source", DWORD), ("code", DWORD), ("guid", _Guid),
        ("data_size", DWORD), ("data", PVOID),
    ]


PHY_MODES = {2: "b", 4: "a", 5: "b", 6: "g", 7: "n", 8: "ac", 10: "ax", 11: "be"}


class _WlanError(RadioError):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


def _check(code):
    if code == 0:
        return
    if code == ACCESS_DENIED:
        message = (
            "Wi-Fi情報へのアクセスが許可されていません。Windowsの「設定 → プライバシーとセキュリティ → 位置情報」で"
            "位置情報サービスとデスクトップアプリのアクセスを許可して、もう一度試してください。"
        )
    elif code in (1062, 1722):
        message = "WindowsのWLAN AutoConfigサービスを起動し、Wi-Fiをオンにして再計測してください。"
    elif code == 0x80342002:
        message = "Wi-Fiがオフになっています。Wi-Fiをオンにして再計測してください。"
    else:
        message = f"Windowsの無線情報を取得できません。Wi-Fiの接続を確認してください（Windowsエラー {code}）。"
    raise _WlanError(message, code)


def _ssid(value):
    raw = bytes(value.data[:value.length])
    return raw.decode("utf-8", errors="replace") if raw.strip(b"\0") else None


def _bssid(value):
    raw = bytes(value)
    return None if raw in (b"\0" * 6, b"\xff" * 6, b"\x02" + b"\0" * 5) else raw.hex(":")


def _information_elements(raw):
    offset = 0
    while offset + 2 <= len(raw):
        element, length = raw[offset:offset + 2]
        offset += 2
        if offset + length > len(raw):
            break
        yield element, raw[offset:offset + length]
        offset += length


def _bss_networks(raw, earliest):
    if len(raw) < 8:
        raise RadioError("WindowsのWi-Fiスキャン結果を読み取れません。")
    size, count = struct.unpack_from("<II", raw)
    entry_size = c.sizeof(_Bss)
    entries_end = 8 + count * entry_size
    if not entries_end <= size <= len(raw):
        raise RadioError("WindowsのWi-Fiスキャン結果を読み取れません。")
    networks = []
    for offset in range(8, entries_end, entry_size):
        entry = _Bss.from_buffer_copy(raw, offset)
        if entry.host_timestamp and entry.host_timestamp < earliest:
            continue
        frequency, remainder = divmod(entry.center_khz, 1000)
        channel_info = _band_channel(frequency) if not remainder else None
        if channel_info is None or not _valid_rssi(entry.rssi):
            continue
        band, channel = channel_info
        width, center, country, mode = None, None, None, PHY_MODES.get(entry.phy)
        start = offset + entry.ie_offset
        end = start + entry.ie_size
        elements = dict(_information_elements(raw[start:end])) if entries_end <= start <= end <= size else {}
        region = elements.get(7, b"")
        if len(region) >= 3 and region[:2].isalpha():
            country = region[:2].upper().decode("ascii")
        ht = elements.get(61, b"")
        if band != "6" and len(ht) >= 2 and ht[0] == channel:
            shift = {0: 0, 1: 10, 3: -10}.get(ht[1] & 3)
            if shift is not None:
                width, center = (40 if shift else 20), frequency + shift
        vht = elements.get(192, b"")
        if band == "5" and len(vht) >= 3 and vht[0]:
            width, center = _vht_occupied(frequency, *vht[:3])
        if mode in ("a", "b", "g") and width is None and band != "6":
            width, center = (22 if mode == "b" else 20), frequency
        networks.append({
            "ssid": _ssid(entry.ssid),
            "bssid": _bssid(entry.bssid),
            "rssi": entry.rssi,
            "band": band,
            "channel": channel,
            "widthMHz": width,
            "centerMHz": center,
            "phyModes": [mode] if mode else [],
            "beaconIntervalMs": max(1, round(entry.beacon_tu * 1.024)) if entry.beacon_tu else None,
            "countryCode": country,
            "security": "Protected" if entry.capability & 0x10 else "Open",
        })
    return networks


class _Wlan:
    def __init__(self):
        try:
            self.dll = c.WinDLL("wlanapi.dll", winmode=0x800)  # LOAD_LIBRARY_SEARCH_SYSTEM32
        except (OSError, AttributeError) as exc:
            raise RadioError("Windowsの無線LAN機能を起動できません。Wi-Fiをオンにして再試行してください。") from exc
        pguid = c.POINTER(_Guid)
        pdword = c.POINTER(DWORD)
        ppvoid = c.POINTER(PVOID)
        for name, argtypes, restype in [
            ("WlanOpenHandle", (DWORD, PVOID, pdword, c.POINTER(HANDLE)), DWORD),
            ("WlanCloseHandle", (HANDLE, PVOID), DWORD),
            ("WlanEnumInterfaces", (HANDLE, PVOID, ppvoid), DWORD),
            ("WlanQueryInterface", (HANDLE, pguid, DWORD, PVOID, pdword, ppvoid, pdword), DWORD),
            ("WlanRegisterNotification", (HANDLE, DWORD, LONG, PVOID, PVOID, PVOID, pdword), DWORD),
            ("WlanScan", (HANDLE, pguid, PVOID, PVOID, PVOID), DWORD),
            ("WlanGetNetworkBssList", (HANDLE, pguid, PVOID, DWORD, LONG, PVOID, ppvoid), DWORD),
            ("WlanFreeMemory", (PVOID,), None),
        ]:
            function = getattr(self.dll, name)
            function.argtypes = argtypes
            function.restype = restype
        self.handle = HANDLE()
        self._callback = None

    def __enter__(self):
        version = DWORD()
        _check(self.dll.WlanOpenHandle(2, None, c.byref(version), c.byref(self.handle)))
        return self

    def __exit__(self, *_):
        self.dll.WlanCloseHandle(self.handle, None)
        self._callback = None

    @contextmanager
    def _buffer(self, call, *args):
        data = PVOID()
        _check(call(*args, c.byref(data)))
        try:
            if not data:
                raise RadioError("Windowsの無線情報を読み取れません。")
            yield data.value
        finally:
            if data:
                self.dll.WlanFreeMemory(data)

    def interfaces(self):
        with self._buffer(self.dll.WlanEnumInterfaces, self.handle, None) as address:
            count = DWORD.from_address(address).value
            if count > 1024:
                raise RadioError("Windowsの無線アダプター一覧を読み取れません。")
            size = c.sizeof(_Interface)
            return [
                _Interface.from_buffer_copy(c.string_at(address + 8 + i * size, size))
                for i in range(count)
            ]

    def query(self, interface, opcode, value_type):
        data = PVOID()
        size = DWORD()
        _check(self.dll.WlanQueryInterface(
            self.handle, c.byref(interface.guid), opcode, None,
            c.byref(size), c.byref(data), None,
        ))
        try:
            if not data or size.value < c.sizeof(value_type):
                raise RadioError("Windowsの接続情報を読み取れません。")
            return value_type.from_buffer_copy(c.string_at(data, c.sizeof(value_type)))
        finally:
            if data:
                self.dll.WlanFreeMemory(data)

    def scan(self, interface):
        completed = threading.Event()
        result = None
        guid = bytes(interface.guid)
        callback_type = c.WINFUNCTYPE(None, c.POINTER(_Notification), PVOID)

        @callback_type
        def callback(pointer, _):
            nonlocal result
            if not pointer:
                return
            notice = pointer.contents
            if notice.source == NOTIF_ACM and bytes(notice.guid) == guid:
                if notice.code in (SCAN_COMPLETE, SCAN_FAILED) and result is None:
                    result = notice.code
                    completed.set()

        # This session handles one scan. WlanCloseHandle releases the registration.
        self._callback = callback
        _check(self.dll.WlanRegisterNotification(
            self.handle, NOTIF_ACM, 0, c.cast(callback, PVOID), None, None, None,
        ))
        # Driver tables may keep observations from the previous survey position.
        earliest = FILETIME_UNIX_OFFSET + time.time_ns() // 100 - 2_500_000
        _check(self.dll.WlanScan(self.handle, c.byref(interface.guid), None, None, None))
        if not completed.wait(SCAN_TIMEOUT_SECONDS):
            raise RadioError("WindowsのWi-Fiスキャンがタイムアウトしました。再度スキャンしてください。")
        if result != SCAN_COMPLETE:
            raise RadioError("WindowsのWi-Fiスキャンに失敗しました。Wi-Fiの状態を確認してください。")
        with self._buffer(
            self.dll.WlanGetNetworkBssList,
            self.handle, c.byref(interface.guid), None, BSS_TYPE_ANY, 0, None,
        ) as address:
            size = DWORD.from_address(address).value
            if not 8 <= size <= 16 * 1024 * 1024:
                raise RadioError("WindowsのWi-Fiスキャン結果を読み取れません。")
            return _bss_networks(c.string_at(address, size), earliest)


def get_reading():
    with _Wlan() as wlan:
        failure = None
        for interface in wlan.interfaces():
            if interface.state != CONNECTED:
                continue
            try:
                signal = wlan.query(interface, RSSI_OPCODE, LONG).value
                if not _valid_rssi(signal):
                    raise RadioError("接続先のRSSIを取得できません。再計測するか手入力で記録してください。")
                reading = {"rssi": signal, "ssid": None, "bssid": None, "source": "WLAN"}
                try:
                    connection = wlan.query(interface, CURRENT_CONNECTION_OPCODE, _Connection)
                except RadioError:
                    # A driver may provide RSSI while Windows withholds identity.
                    return reading
                if connection.state != CONNECTED:
                    continue
                peer = connection.association
                reading.update(ssid=_ssid(peer.ssid), bssid=_bssid(peer.bssid))
                if peer.tx_kbps:
                    reading["txRateMbps"] = peer.tx_kbps / 1000
                return reading
            except RadioError as exc:
                failure = exc
        if failure:
            raise failure
    raise RadioError("接続中のWi-Fiが見つかりません。対象のWi-Fiに接続して再計測してください。")


def scan_networks():
    with _Wlan() as wlan:
        interfaces = wlan.interfaces()
    if not interfaces:
        raise RadioError("無線アダプターが見つかりません。Wi-Fiをオンにして、もう一度スキャンしてください。")
    failure = None
    for interface in sorted(interfaces, key=lambda item: item.state != CONNECTED):
        try:
            with _Wlan() as wlan:
                return wlan.scan(interface)
        except RadioError as exc:
            if isinstance(exc, _WlanError) and exc.code == ACCESS_DENIED:
                raise
            failure = exc
    raise failure
