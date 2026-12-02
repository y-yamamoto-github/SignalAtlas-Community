using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace SignalAtlas
{
    // All WLAN work is synchronous; the desktop host invokes these entry points on worker threads.
    public static class WindowsRadio
    {
        private const uint Connected = 1;
        private const uint Acm = 8;
        private const int ScanComplete = 7;
        private const int ScanFailed = 8;
        private const uint RssiOpcode = 0x10000102;
        private const uint CurrentConnectionOpcode = 7;
        private const int MaxBssBytes = 16 * 1024 * 1024;
        private static int scanInProgress;

        public static string ReadJson()
        {
            return Reply(() => new { ok = true, reading = ReadConnected() });
        }

        public static string ScanJson()
        {
            return Reply(() =>
            {
                if (Interlocked.CompareExchange(ref scanInProgress, 1, 0) != 0)
                    throw new RadioException("周辺Wi-Fiをスキャン中です。完了後に再試行してください。");
                try
                {
                    var networks = Scan();
                    var time = DateTime.UtcNow.ToString("yyyy-MM-ddTHH:mm:ss.fffZ", CultureInfo.InvariantCulture);
                    return new { ok = true, scannedAt = time, networks };
                }
                finally { Interlocked.Exchange(ref scanInProgress, 0); }
            });
        }

        private static string Reply(Func<object> measure)
        {
            object response;
            try { response = measure(); }
            catch (RadioException e) { response = new { ok = false, error = e.Message }; }
            catch (DllNotFoundException) { response = NoService(); }
            catch (EntryPointNotFoundException) { response = NoService(); }
            return JsonSerializer.Serialize(response);
        }

        private static object NoService()
        {
            return new { ok = false, error = "Windowsの無線LAN機能を使用できません。Wi-FiアダプターとWLAN AutoConfigサービスを確認してください。" };
        }

        private sealed class RadioException : Exception
        {
            internal readonly uint Code;
            internal RadioException(string message, uint code = 0) : base(message) { Code = code; }
        }

        private static void Check(uint error)
        {
            if (error == 0) return;
            string message;
            switch (error)
            {
                case 5:
                    message = "Windowsの「設定 → プライバシーとセキュリティ → 位置情報」で位置情報サービスとデスクトップアプリのアクセスを許可して、再計測してください。";
                    break;
                case 1062:
                case 1722:
                    message = "WindowsのWLAN AutoConfigサービスを起動し、Wi-Fiをオンにして再計測してください。";
                    break;
                case 0x80342002:
                    message = "Wi-Fiがオフになっています。Wi-Fiをオンにして再計測してください。";
                    break;
                default:
                    message = "Windowsの無線情報を取得できません。Wi-Fiの接続を確認してください（Windowsエラー " + error + "）。";
                    break;
            }
            throw new RadioException(message, error);
        }

        private sealed class Client : SafeHandleZeroOrMinusOneIsInvalid
        {
            public Client() : base(true) {}
            protected override bool ReleaseHandle() { return WlanCloseHandle(handle, IntPtr.Zero) == 0; }
            internal static Client Open()
            {
                uint version;
                Client client;
                Check(WlanOpenHandle(2, IntPtr.Zero, out version, out client));
                return client;
            }
        }

        // wlanapi.h uses fixed-width DWORD, ULONG and BOOL, including on 64-bit Windows.
        // Skip the fixed-size profile/description/rate fields which are not consumed here.
        [StructLayout(LayoutKind.Explicit, Size = 532)]
        private struct WifiInterface
        {
            [FieldOffset(0)] public Guid Id;
            [FieldOffset(528)] public uint State;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct Notification
        {
            public uint Source;
            public int Code;
            public Guid InterfaceId;
            public uint DataSize;
            public IntPtr Data;
        }

        [UnmanagedFunctionPointer(CallingConvention.Winapi)]
        private delegate void NotificationHandler(ref Notification notice, IntPtr context);

        [DllImport("wlanapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        private static extern uint WlanOpenHandle(uint version, IntPtr reserved, out uint negotiated, out Client handle);
        [DllImport("wlanapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        private static extern uint WlanCloseHandle(IntPtr handle, IntPtr reserved);
        [DllImport("wlanapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        private static extern uint WlanEnumInterfaces(Client handle, IntPtr reserved, out IntPtr interfaces);
        [DllImport("wlanapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        private static extern uint WlanQueryInterface(Client handle, ref Guid id, uint opcode, IntPtr reserved,
            out uint size, out IntPtr data, IntPtr opcodeType);
        [DllImport("wlanapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        private static extern uint WlanRegisterNotification(Client handle, uint sources, int ignoreDuplicate,
            NotificationHandler callback, IntPtr context, IntPtr reserved, IntPtr previousSources);
        [DllImport("wlanapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        private static extern uint WlanScan(Client handle, ref Guid id, IntPtr ssid, IntPtr ieData, IntPtr reserved);
        [DllImport("wlanapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        private static extern uint WlanGetNetworkBssList(Client handle, ref Guid id, IntPtr ssid, uint bssType,
            int security, IntPtr reserved, out IntPtr list);
        [DllImport("wlanapi.dll"), DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
        private static extern void WlanFreeMemory(IntPtr data);

        private static WifiInterface[] Interfaces(Client client)
        {
            IntPtr buffer;
            Check(WlanEnumInterfaces(client, IntPtr.Zero, out buffer));
            try
            {
                int count = buffer == IntPtr.Zero ? -1 : Marshal.ReadInt32(buffer);
                if (count < 0 || count > 1024) throw new RadioException("無線アダプター一覧を読み取れません。");
                var interfaces = new WifiInterface[count];
                int stride = Marshal.SizeOf(typeof(WifiInterface));
                for (int i = 0; i < count; i++)
                    interfaces[i] = Marshal.PtrToStructure<WifiInterface>(IntPtr.Add(buffer, 8 + i * stride));
                return interfaces;
            }
            finally { if (buffer != IntPtr.Zero) WlanFreeMemory(buffer); }
        }

        private static byte[] Query(Client client, Guid id, uint opcode, int requiredSize)
        {
            IntPtr buffer;
            uint size;
            Check(WlanQueryInterface(client, ref id, opcode, IntPtr.Zero, out size, out buffer, IntPtr.Zero));
            try
            {
                if (buffer == IntPtr.Zero || size < requiredSize) throw new RadioException("Wi-Fi接続情報を読み取れません。");
                byte[] bytes = new byte[requiredSize];
                Marshal.Copy(buffer, bytes, 0, bytes.Length);
                return bytes;
            }
            finally { if (buffer != IntPtr.Zero) WlanFreeMemory(buffer); }
        }

        private static bool ValidRssi(int rssi) { return rssi >= -127 && rssi < 0; }

        private static string Ssid(byte[] bytes, int start)
        {
            uint length = BitConverter.ToUInt32(bytes, start);
            if (length > 32 || length == 0) return null;
            for (int i = 0; i < length; i++)
                if (bytes[start + 4 + i] != 0) return Encoding.UTF8.GetString(bytes, start + 4, (int)length);
            return null;
        }

        private static string Bssid(byte[] bytes, int start)
        {
            var address = BitConverter.ToString(bytes, start, 6).Replace('-', ':').ToLowerInvariant();
            return address == "00:00:00:00:00:00" || address == "ff:ff:ff:ff:ff:ff" ||
                address == "02:00:00:00:00:00" ? null : address;
        }

        private static object ReadConnected()
        {
            RadioException failure = null;
            using (Client client = Client.Open())
            {
                foreach (var wifi in Interfaces(client).Where(item => item.State == Connected))
                {
                    try
                    {
                        int rssi = BitConverter.ToInt32(Query(client, wifi.Id, RssiOpcode, 4), 0);
                        if (!ValidRssi(rssi)) throw new RadioException("接続先のRSSIを取得できません。再計測するか手入力で記録してください。");
                        var reading = new Dictionary<string, object>
                            { { "rssi", rssi }, { "source", "WLAN" }, { "ssid", null }, { "bssid", null } };
                        // WLAN_CONNECTION_ATTRIBUTES: profile name (WCHAR[256]) precedes association.
                        byte[] connection;
                        try { connection = Query(client, wifi.Id, CurrentConnectionOpcode, 604); }
                        catch (RadioException) { return reading; } // Some drivers disclose RSSI alone.
                        if (BitConverter.ToUInt32(connection, 0) != Connected) continue;
                        const int association = 520;
                        reading["ssid"] = Ssid(connection, association);
                        reading["bssid"] = Bssid(connection, association + 40);
                        uint rate = BitConverter.ToUInt32(connection, association + 64);
                        if (rate > 0) reading["txRateMbps"] = rate / 1000.0;
                        return reading;
                    }
                    catch (RadioException e) { failure = e; }
                }
            }
            throw failure ?? new RadioException("接続中のWi-Fiが見つかりません。対象のWi-Fiに接続して再計測してください。");
        }

        private static List<object> Scan()
        {
            WifiInterface[] interfaces;
            using (Client client = Client.Open()) interfaces = Interfaces(client);
            RadioException failure = null;
            foreach (var wifi in interfaces.OrderByDescending(item => item.State == Connected))
            {
                try { return ScanInterface(wifi.Id); }
                catch (RadioException e)
                {
                    if (e.Code == 5) throw;
                    failure = e;
                }
            }
            throw failure ?? new RadioException("無線アダプターが見つかりません。Wi-Fiをオンにして、もう一度スキャンしてください。");
        }

        private static List<object> ScanInterface(Guid id)
        {
            using (var completed = new ManualResetEvent(false))
            {
                int requested = 0;
                int outcome = 0;
                NotificationHandler callback = delegate(ref Notification notice, IntPtr context)
                {
                    if (Volatile.Read(ref requested) != 0 && notice.Source == Acm && notice.InterfaceId == id &&
                        (notice.Code == ScanComplete || notice.Code == ScanFailed) &&
                        Interlocked.CompareExchange(ref outcome, notice.Code, 0) == 0)
                        completed.Set();
                };
                try
                {
                    using (Client client = Client.Open())
                    {
                        Check(WlanRegisterNotification(client, Acm, 0, callback, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero));
                        long earliest = DateTime.UtcNow.AddMilliseconds(-250).ToFileTimeUtc();
                        Volatile.Write(ref requested, 1);
                        Check(WlanScan(client, ref id, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero));
                        if (!completed.WaitOne(5000)) throw new RadioException("Wi-Fiスキャンがタイムアウトしました。再度スキャンしてください。");
                        if (outcome != ScanComplete) throw new RadioException("Wi-Fiスキャンに失敗しました。Wi-Fiの状態を確認してください。");
                        IntPtr buffer;
                        Check(WlanGetNetworkBssList(client, ref id, IntPtr.Zero, 3, 0, IntPtr.Zero, out buffer));
                        try
                        {
                            int size = buffer == IntPtr.Zero ? 0 : Marshal.ReadInt32(buffer);
                            if (size < 8 || size > MaxBssBytes) throw InvalidScan();
                            var bytes = new byte[size];
                            Marshal.Copy(buffer, bytes, 0, size);
                            return ParseBssList(bytes, earliest);
                        }
                        finally { if (buffer != IntPtr.Zero) WlanFreeMemory(buffer); }
                    }
                }
                // WlanCloseHandle drains callbacks before the delegate/event can be collected.
                finally { GC.KeepAlive(callback); }
            }
        }

        private static RadioException InvalidScan() { return new RadioException("WindowsのWi-Fiスキャン結果を読み取れません。"); }

        private static int Channel(int frequency, out string band)
        {
            band = "2.4";
            if (frequency == 2484) return 14;
            if (frequency >= 2412 && frequency <= 2472 && (frequency - 2407) % 5 == 0) return (frequency - 2407) / 5;
            band = "6";
            if (frequency == 5935) return 2;
            if (frequency % 5 != 0) return 0;
            if (frequency >= 5955 && frequency <= 7115) return (frequency - 5950) / 5;
            band = "5";
            if (frequency >= 4910 && frequency <= 4980) return (frequency - 4000) / 5;
            return frequency >= 5005 && frequency < 5925 ? (frequency - 5000) / 5 : 0;
        }

        private static string Phy(int value)
        {
            switch (value)
            {
                case 2: case 5: return "b";
                case 4: return "a";
                case 6: return "g";
                case 7: return "n";
                case 8: return "ac";
                case 10: return "ax";
                case 11: return "be";
                default: return null;
            }
        }

        private static void Vht(int frequency, byte mode, byte first, byte second, out int? width, out int? center)
        {
            width = center = null;
            int channel = first;
            int mhz;
            if ((mode == 1 || mode == 2) && second == 0)
            {
                mhz = mode == 1 ? 80 : 160;
            }
            else if (mode == 1 && first != 0 && second != 0 && Math.Abs(first - second) == 8)
            {
                mhz = 160;
                channel = second;
            }
            else return; // Unknown or disjoint 80+80 MHz.
            int middle = (channel >= 182 && channel <= 196 ? 4000 : 5000) + 5 * channel;
            int distance = Math.Abs(frequency - middle);
            if (channel > 0 && distance < mhz / 2 && distance % 20 == 10)
            {
                width = mhz;
                center = middle;
            }
        }

        private static bool AsciiLetter(byte value) { return (value >= 'A' && value <= 'Z') || (value >= 'a' && value <= 'z'); }

        internal static List<object> ParseBssList(byte[] bytes, long earliest)
        {
            // WLAN_BSS_LIST contains an 8-byte header followed by WLAN_BSS_ENTRY[360 bytes].
            // These structures contain only fixed-width in-line fields; no pointer-sized members.
            const int headerSize = 8, entrySize = 360;
            if (bytes.Length < headerSize) throw InvalidScan();
            uint size = BitConverter.ToUInt32(bytes, 0), count = BitConverter.ToUInt32(bytes, 4);
            long entriesEnd = headerSize + (long)count * entrySize;
            if (size > bytes.Length || entriesEnd > size) throw InvalidScan();
            var networks = new List<object>();
            // Like /api/scan, return the strongest networks first.
            var positions = Enumerable.Range(0, (int)count)
                .Select(index => headerSize + index * entrySize)
                .OrderByDescending(offset => BitConverter.ToInt32(bytes, offset + 56));
            foreach (int pos in positions)
            {
                long timestamp = BitConverter.ToInt64(bytes, pos + 80);
                if (timestamp != 0 && timestamp < earliest) continue;
                uint khz = BitConverter.ToUInt32(bytes, pos + 92);
                int frequency = (int)(khz / 1000);
                string band;
                int channel = Channel(frequency, out band), rssi = BitConverter.ToInt32(bytes, pos + 56);
                if (khz % 1000 != 0 || channel == 0 || !ValidRssi(rssi)) continue;
                string mode = Phy(BitConverter.ToInt32(bytes, pos + 52));
                int? width = null, center = null;
                string country = null;
                long start = pos + (long)BitConverter.ToUInt32(bytes, pos + 352);
                long end = start + BitConverter.ToUInt32(bytes, pos + 356);
                int ht = -1, vht = -1;
                if (start >= entriesEnd && end <= size)
                {
                    for (int offset = (int)start; offset + 2 <= end;)
                    {
                        byte element = bytes[offset++], length = bytes[offset++];
                        if (offset + length > end) break;
                        if (element == 7 && length >= 3 && AsciiLetter(bytes[offset]) && AsciiLetter(bytes[offset + 1]))
                            country = Encoding.ASCII.GetString(bytes, offset, 2).ToUpperInvariant();
                        if (element == 61 && length >= 2 && bytes[offset] == channel) ht = offset;
                        if (element == 192 && length >= 3 && bytes[offset] != 0) vht = offset;
                        offset += length;
                    }
                }
                if (band != "6" && ht >= 0)
                {
                    int side = bytes[ht + 1] & 3;
                    if (side != 2)
                    {
                        width = side == 0 ? 20 : 40;
                        center = frequency;
                        if (side == 1) center += 10;
                        if (side == 3) center -= 10;
                    }
                }
                if (band == "5" && vht >= 0)
                    Vht(frequency, bytes[vht], bytes[vht + 1], bytes[vht + 2], out width, out center);
                if (!width.HasValue && band != "6" && (mode == "a" || mode == "b" || mode == "g"))
                {
                    width = mode == "b" ? 22 : 20;
                    center = frequency;
                }
                ushort beacon = BitConverter.ToUInt16(bytes, pos + 66);
                ushort flags = BitConverter.ToUInt16(bytes, pos + 88);
                networks.Add(new {
                    ssid = Ssid(bytes, pos), bssid = Bssid(bytes, pos + 40), band, channel, rssi,
                    widthMHz = width, centerMHz = center, phyModes = mode == null ? new string[0] : new[] { mode },
                    countryCode = country, beaconIntervalMs = beacon == 0 ? (int?)null : (int)Math.Round(beacon * 1.024),
                    security = (flags & 0x10) == 0 ? "Open" : "Protected"
                });
            }
            return networks;
        }
    }
}
