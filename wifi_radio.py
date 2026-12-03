"""Read local Wi-Fi signal strength and scan nearby networks on demand."""

import base64
import json
import math
import os
import re
import shutil
import subprocess
import sys
import time


class RadioError(Exception):
    """A radio measurement could not be obtained."""


# CoreWLAN returns zero on a failed RSSI read or an unassociated interface.
# Network names can be withheld even when RSSI is available.
_MAC_READING = """
ObjC.import('CoreWLAN');
const iface = $.CWWiFiClient.sharedWiFiClient.interface;
let sample = {};
if (iface && !iface.isNil() && iface.powerOn) {
    sample.rssi = Number(iface.rssiValue);
    sample.txRateMbps = Number(iface.transmitRate);
    sample.ssid = ObjC.unwrap(iface.ssid) || null;
    sample.bssid = ObjC.unwrap(iface.bssid) || null;
}
JSON.stringify(sample);
"""


def _run(command, timeout=8):
    try:
        return subprocess.run(
            command, stdin=subprocess.DEVNULL, capture_output=True,
            encoding="utf-8", errors="replace", timeout=timeout, check=True,
            env={**os.environ, "LC_ALL": "C"},
        ).stdout
    except subprocess.TimeoutExpired as exc:
        raise RadioError("計測がタイムアウトしました。Wi-Fiの接続を確認して再計測してください。") from exc
    except (OSError, subprocess.CalledProcessError) as exc:
        raise RadioError("無線情報を読み取れません。Wi-Fiの接続と計測コマンドの実行権限を確認してください。") from exc


def _valid_rssi(value):
    return type(value) is int and -127 <= value < 0


def _mac_reading():
    output = _run(["/usr/bin/osascript", "-l", "JavaScript", "-e", _MAC_READING])
    try:
        sample = json.loads(output)
    except ValueError as exc:
        raise RadioError("macOSの無線情報を読み取れません。再計測してください。") from exc
    if not isinstance(sample, dict) or not _valid_rssi(sample.get("rssi")):
        raise RadioError("RSSIを取得できません。Macを測定対象のWi-Fiに接続して再計測してください。")
    reading = dict(rssi=sample["rssi"], ssid=sample.get("ssid"),
                   bssid=sample.get("bssid"), source="CoreWLAN")
    rate = sample.get("txRateMbps")
    if type(rate) in (float, int) and math.isfinite(rate) and rate > 0:
        reading["txRateMbps"] = rate
    return reading


def _iw_command():
    # Debian installs iw in /usr/sbin, which some desktop launchers omit from PATH.
    return shutil.which("iw") or shutil.which("iw", path="/usr/sbin:/sbin")


def _linux_reading():
    iw = _iw_command()
    if not iw:
        raise RadioError("自動計測には iw が必要です。iw をインストールするか、手入力で記録してください。")
    interfaces = re.findall(r"^\s*Interface (.+)$", _run([iw, "dev"]), re.MULTILINE)
    failure = None
    for interface in interfaces:
        try:
            link = _run([iw, "dev", interface, "link"])
        except RadioError as exc:
            failure = exc
            continue
        peer = re.search(r"^Connected to ((?:[\da-fA-F]{2}:){5}[\da-fA-F]{2})\b", link, re.MULTILINE)
        if not peer:
            continue
        signal = re.search(r"^\s*signal:\s*(-?\d+) dBm\s*$", link, re.MULTILINE)
        if not signal or not _valid_rssi(int(signal[1])):
            failure = RadioError("接続先のRSSIを取得できません。無線アダプターの状態を確認するか、手入力してください。")
            continue
        # For multi-link associations 'Connected to' is the MLD address.
        bssid = None if re.search(r"^\s*Link \d+ BSSID ", link, re.MULTILINE) else peer[1].lower()
        reading = dict(rssi=int(signal[1]), ssid=_iw_ssid(link), bssid=bssid, source="iw")
        rate = re.search(r"^[ \t]*tx bitrate: (\d+(?:\.\d+)?) MBit/s\b", link, re.MULTILINE)
        if rate and float(rate[1]) > 0:
            reading["txRateMbps"] = float(rate[1])
        return reading
    if failure:
        raise failure
    raise RadioError("接続中のWi-Fiが見つかりません。対象のWi-Fiに接続して再計測してください。")


def get_reading():
    """Return RSSI in dBm, nullable SSID/BSSID and the acquisition source."""
    if sys.platform == "darwin":
        return _mac_reading()
    if sys.platform.startswith("linux"):
        return _linux_reading()
    if sys.platform == "win32":
        from windows_radio import get_reading as windows_reading

        return windows_reading()
    raise RadioError("このOSでは手入力を利用してください。自動計測はmacOS、Windows、Linuxに対応しています。")


# CoreWLAN reports the primary channel and operating width, without the center
# of a bonded channel. Do not place a wide network symmetrically on its primary.
_MAC_SCAN = """
ObjC.import('CoreWLAN');
ObjC.import('CoreLocation');
function scan() {
    const iface = $.CWWiFiClient.sharedWiFiClient.interface;
    if (!iface || iface.isNil() || !iface.powerOn) return {error: "off"};
    // In JXA, JavaScript null becomes NSNull. CoreWLAN expects Objective-C nil
    // for a broadcast scan. NSNull can select a nonexistent SSID or raise.
    const error = Ref();
    const found = iface.scanForNetworksWithSSIDError($(), error);
    const hasResults = found && !found.isNil();
    if (!hasResults) {
        const status = Number($.CLLocationManager.authorizationStatus);
        if (!$.CLLocationManager.locationServicesEnabled || (status !== 3 && status !== 4)) {
            return {error: "location"};
        }
        return {error: "failed"};
    }
    const objects = found.allObjects;
    const widths = [null, 20, 40, 80, 160];
    const bands = [null, "2.4", "5", "6"];
    const modes = ['a', 'b', 'g', 'n', 'ac', 'ax', 'be'];
    const securityModes = [
        [1,"WEP"],[6,"Dynamic WEP"],[2,"WPA Personal"],[3,"WPA/WPA2 Personal"],
        [4,"WPA2 Personal"],[11,"WPA3 Personal"],[7,"WPA Enterprise"],[8,"WPA/WPA2 Enterprise"],
        [9,"WPA2 Enterprise"],[12,"WPA3 Enterprise"],[13,"WPA2/WPA3 Personal"],
        [14,"OWE"],[15,"OWE Transition"]
    ];
    const networks = [];
    for (let i = 0; i < Number(objects.count); i++) {
        const ap = objects.objectAtIndex(i);
        const ch = ap.wlanChannel;
        if (!ch || ch.isNil()) continue;
        const band = bands[Number(ch.channelBand)];
        const channel = Number(ch.channelNumber);
        const rssi = Number(ap.rssiValue);
        if (!band || channel < 1 || rssi < -127 || rssi >= 0) continue;
        const ie = ap.informationElementData;
        const noise = Number(ap.noiseMeasurement);
        const beacon = Number(ap.beaconInterval);
        const rawCountry = ObjC.unwrap(ap.countryCode);
        const country = typeof rawCountry === 'string' ? rawCountry.trim().toUpperCase() : null;
        const security = securityModes.filter(entry => ap.supportsSecurity(entry[0])).map(entry => entry[1]);
        networks.push({
            ie: ie && !ie.isNil() ? ObjC.unwrap(ie.base64EncodedStringWithOptions(0)) : null,
            ssid: ObjC.unwrap(ap.ssid) || null, bssid: ObjC.unwrap(ap.bssid) || null,
            rssi, band, channel, widthMHz: widths[Number(ch.channelWidth)] || null,
            phyModes: modes.filter((mode, index) => ap.supportsPHYMode(index + 1)),
            noiseDbm: noise < 0 && noise >= -127 ? noise : null,
            beaconIntervalMs: beacon > 0 && beacon <= 100000 ? beacon : null,
            countryCode: typeof country === 'string' && /^[A-Z]{2}$/.test(country) ? country : null,
            security: security.join(' / ') || (ap.supportsSecurity(0) ? 'Open' : null)
        });
    }
    return {networks};
}
JSON.stringify(scan());
"""


def _mac_scan():
    output = _run(["/usr/bin/osascript", "-l", "JavaScript", "-e", _MAC_SCAN], timeout=45)
    try:
        result = json.loads(output)
    except ValueError as exc:
        raise RadioError("macOSのスキャン結果を読み取れません。もう一度スキャンしてください。") from exc
    if isinstance(result, dict):
        if isinstance(result.get("networks"), list):
            for ap in result["networks"]:
                raw = ap.pop("ie", None)
                ap["centerMHz"] = _mac_center(ap, raw)
            return result["networks"]
        if result.get("error") == "off":
            raise RadioError("Wi-Fiをオンにして、もう一度スキャンしてください。")
        if result.get("error") == "location":
            raise RadioError("周辺Wi-Fiの取得には位置情報の利用許可が必要です。Mac版Signal Atlasを開き、スキャン時に位置情報の利用を許可してください。")
    raise RadioError("周辺Wi-Fiを取得できません。Wi-Fiの状態を確認し、再度スキャンしてください。")


def _primary_mhz(band, channel):
    if band == "2.4":
        return 2484 if channel == 14 else 2407 + 5 * channel
    if band == "6":
        return 5935 if channel == 2 else 5950 + 5 * channel
    return (4000 if 182 <= channel <= 196 else 5000) + 5 * channel


def _vht_occupied(primary_mhz, mode, first, second):
    # Some APs encode 160 MHz as width=1 with primary-80 and full-160 segments.
    if mode == 1 and not second:
        width, channel = 80, first
    elif mode == 1 and abs(second - first) == 8 and first and second:
        width, channel = 160, second
    elif mode == 2 and not second:
        width, channel = 160, first
    else:
        # In particular, 80+80 must not be drawn as a contiguous 160 MHz span.
        return None, None
    center = _primary_mhz("5", channel)
    distance = abs(primary_mhz - center)
    if not channel or distance not in range(10, width // 2, 20):
        return None, None
    return width, center


def _mac_center(ap, encoded_ies):
    primary = _primary_mhz(ap["band"], ap["channel"])
    width = ap["widthMHz"]
    if width == 20:
        return primary
    if not encoded_ies or ap["band"] == "6":
        return None
    elements = base64.b64decode(encoded_ies)
    index = 0
    while index + 2 <= len(elements):
        element, length = elements[index:index + 2]
        index += 2
        if index + length > len(elements):
            break
        value = elements[index:index + length]
        index += length
        if element == 61 and width == 40 and length >= 2 and value[0] == ap["channel"]:
            shift = {1: 10, 3: -10}.get(value[1] & 3)
            if shift:
                return primary + shift
        if element == 192 and ap["band"] == "5" and length >= 3:
            reported_width, center = _vht_occupied(primary, *value[:3])
            if reported_width == width and center is not None:
                return center
    return None


def _band_channel(freq):
    # IEEE channel spacing, including the two exceptional center frequencies.
    if freq == 2484:
        return "2.4", 14
    if 2412 <= freq <= 2472 and (freq - 2407) % 5 == 0:
        return "2.4", (freq - 2407) // 5
    if freq == 5935:
        return "6", 2
    if freq % 5:
        return None
    if 4910 <= freq <= 4980:
        return "5", (freq - 4000) // 5
    if 5005 <= freq < 5925:
        return "5", (freq - 5000) // 5
    if 5955 <= freq <= 7115:
        return "6", (freq - 5950) // 5
    return None


def _iw_ssid(text):
    name = re.search(r"^[ \t]*SSID: ([^\r\n]*)", text, re.MULTILINE)
    if not name:
        return None
    # iw escapes non-ASCII and non-printable SSID bytes as hex.
    raw = re.sub(rb"\\x([\da-fA-F]{2})", lambda m: bytes.fromhex(m[1].decode()),
                 name[1].encode())
    return raw.decode("utf-8", errors="replace") if raw.strip(b"\0") else None


def _iw_scan_results(output, max_age_ms, *, require_age=False):
    networks = []
    for block in re.split(r"(?=^BSS )", output, flags=re.MULTILINE):
        peer = re.match(r"BSS ((?:[\da-fA-F]{2}:){5}[\da-fA-F]{2})\b", block)
        # Some iw releases print the negative C remainder as "-70.-25 dBm".
        signal = re.search(r"^[ \t]*signal: (-\d+(?:\.-?\d+)?) dBm[ \t]*$", block, re.MULTILINE)
        frequency = re.search(r"^[ \t]*freq: (\d+)(?:\.0+)?[ \t]*$", block, re.MULTILINE)
        last_seen = re.search(r"^[ \t]*last seen: (\d+) ms ago", block, re.MULTILINE)
        if not peer or not signal or not frequency:
            continue
        if (require_age and not last_seen) or (last_seen and int(last_seen[1]) > max_age_ms):
            continue
        freq = int(frequency[1])
        band_channel = _band_channel(freq)
        rssi = round(float(signal[1].replace(".-", ".")))
        if not band_channel or not _valid_rssi(rssi):
            continue
        band, channel = band_channel
        width, center = None, None
        if band == "2.4":
            offset = re.search(r"\* secondary channel offset: (above|below|no secondary)\b", block)
            if offset:
                shift = {"above": 10, "below": -10, "no secondary": 0}[offset[1]]
                width, center = (40 if shift else 20), freq + shift
        elif band == "5":
            vht = re.search(
                r"VHT operation:\n[ \t]*\* channel width: (\d+)[^\n]*\n"
                r"[ \t]*\* center freq segment 1: (\d+)\n[ \t]*\* center freq segment 2: (\d+)",
                block,
            )
            if vht:
                width, center = _vht_occupied(freq, *(int(part) for part in vht.groups()))
        networks.append(dict(ssid=_iw_ssid(block), bssid=peer[1].lower(), rssi=rssi,
                             band=band, channel=channel, widthMHz=width, centerMHz=center))
    return networks


def _networkmanager_scan(iw, interface):
    nmcli, busctl = shutil.which("nmcli"), shutil.which("busctl")
    if not nmcli or not busctl:
        raise RadioError("iw のスキャン権限がない場合は、NetworkManager、nmcli、busctl が必要です。")
    device = _run([nmcli, "-g", "GENERAL.DBUS-PATH", "device", "show", interface]).strip()
    if not re.fullmatch(r"/org/freedesktop/NetworkManager/Devices/\d+", device):
        raise RadioError("NetworkManagerの管理対象にWi-Fiアダプターが見つかりません。")

    def last_scan():
        result = _run([busctl, "--system", "get-property", "org.freedesktop.NetworkManager", device,
                       "org.freedesktop.NetworkManager.Device.Wireless", "LastScan"])
        match = re.fullmatch(r"x (-?\d+)", result.strip())
        if not match:
            raise RadioError("NetworkManagerのスキャン完了時刻を確認できません。")
        return int(match[1])

    previous = last_scan()
    start = time.monotonic()
    # nmcli normally waits for the scan but can return a cached list on failure.
    # LastScan advances only on completion. Read actual dBm from the kernel.
    _run([nmcli, "-g", "BSSID", "device", "wifi", "list", "ifname", interface,
          "--rescan", "yes"], timeout=45)
    if last_scan() <= previous:
        raise RadioError("新しいスキャンを確認できません。Wi-Fiの電源とNetworkManagerのスキャン権限を確認してください。")
    output = _run([iw, "dev", interface, "scan", "dump"])
    return _iw_scan_results(output, (time.monotonic() - start) * 1000 + 250, require_age=True)


def _linux_scan():
    iw = _iw_command()
    if not iw:
        raise RadioError("周辺Wi-Fiの取得には iw が必要です。測定用PCに iw をインストールしてください。")
    interfaces = re.findall(r"^[ \t]*Interface (.+)$", _run([iw, "dev"]), re.MULTILINE)
    if not interfaces:
        raise RadioError("無線アダプターが見つかりません。Wi-Fiの状態を確認してください。")
    failure = RadioError("周辺Wi-Fiを取得できません。Wi-Fiの電源とスキャン権限を確認してください。")
    for interface in interfaces:
        start = time.monotonic()
        try:
            output = _run([iw, "dev", interface, "scan", "passive"], timeout=45)
        except RadioError:
            try:
                return _networkmanager_scan(iw, interface)
            except RadioError as exc:
                failure = exc
                continue
        return _iw_scan_results(output, (time.monotonic() - start) * 1000 + 250)
    raise failure


def scan_networks():
    """Scan on demand and return the visible BSS observations, strongest first."""
    if sys.platform == "darwin":
        networks = _mac_scan()
    elif sys.platform.startswith("linux"):
        networks = _linux_scan()
    elif sys.platform == "win32":
        from windows_radio import scan_networks as windows_scan

        networks = windows_scan()
    else:
        raise RadioError("このOSでの周辺Wi-Fiスキャンには対応していません。")
    return sorted(networks, key=lambda ap: ap["rssi"], reverse=True)
