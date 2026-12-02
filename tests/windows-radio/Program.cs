using System;
using System.Linq;
using System.Text;
using System.Text.Json;
using SignalAtlas;

// A fixed-width wlanapi.h wire fixture also runs on build hosts without Wi-Fi hardware.
internal static class Program
{
    private static void Require(bool condition, string message)
    {
        if (!condition) throw new InvalidOperationException(message);
    }

    private static byte[] ListFixture()
    {
        byte[] elements = { 192, 3, 1, 42, 0, 7, 3, 74, 80, 32 };
        const int stride = 360, count = 3, first = 8, second = 8 + stride, third = 8 + 2 * stride;
        int ies = first + count * stride;
        byte[] list = new byte[ies + elements.Length];
        void Write(int offset, int value) => BitConverter.GetBytes(value).CopyTo(list, offset);
        void WriteTime(int offset, long value) => BitConverter.GetBytes(value).CopyTo(list, offset);
        byte[] name = Encoding.UTF8.GetBytes("会議室");
        Write(0, list.Length);
        Write(4, count);
        Write(first, name.Length);
        name.CopyTo(list, first + 4);
        new byte[] { 0, 17, 34, 51, 68, 85 }.CopyTo(list, first + 40);
        Write(first + 52, 8);
        Write(first + 56, -55);
        list[first + 66] = 100;
        WriteTime(first + 80, 300);
        list[first + 88] = 16;
        Write(first + 92, 5180000);
        Write(first + 352, ies - first);
        Write(first + 356, elements.Length);
        elements.CopyTo(list, ies);

        Write(second + 56, -41);
        WriteTime(second + 80, 100);
        Write(second + 92, 5200000);
        Write(third + 52, 10);
        Write(third + 56, -74);
        Write(third + 92, 5955000);
        Write(third + 352, -1);
        Write(third + 356, 16);
        return list;
    }

    public static void Main()
    {
        byte[] bytes = ListFixture();
        var all = JsonSerializer.SerializeToElement(WindowsRadio.ParseBssList(bytes, 0));
        Require(all[0].GetProperty("rssi").GetInt32() == -41 && all[2].GetProperty("rssi").GetInt32() == -74, "Strongest networks first");
        var parsed = JsonSerializer.SerializeToElement(WindowsRadio.ParseBssList(bytes, 200));
        Require(parsed.GetArrayLength() == 2, "Dropped stale host timestamp");
        var ap = parsed[0];
        Require(ap.GetProperty("ssid").GetString() == "会議室", "UTF-8 SSID");
        Require(ap.GetProperty("bssid").GetString() == "00:11:22:33:44:55", "BSSID");
        Require(ap.GetProperty("channel").GetInt32() == 36 && ap.GetProperty("rssi").GetInt32() == -55, "Primary and measured RSSI");
        Require(ap.GetProperty("widthMHz").GetInt32() == 80 && ap.GetProperty("centerMHz").GetInt32() == 5210, "VHT wide channel");
        Require(ap.GetProperty("countryCode").GetString() == "JP" && ap.GetProperty("beaconIntervalMs").GetInt32() == 102, "Beacon and country");
        Require(ap.GetProperty("security").GetString() == "Protected" && ap.GetProperty("phyModes")[0].GetString() == "ac", "Capability fields");
        var anonymous = parsed[1];
        Require(anonymous.GetProperty("bssid").ValueKind == JsonValueKind.Null && anonymous.GetProperty("ssid").ValueKind == JsonValueKind.Null, "Redacted identifiers");
        Require(anonymous.GetProperty("band").GetString() == "6" && anonymous.GetProperty("widthMHz").ValueKind == JsonValueKind.Null, "Invalid IE offset and 6 GHz");

        int elements = 8 + 360 * 3;
        // The same width byte can describe a contiguous 160 MHz span or two separate 80 MHz spans.
        bytes[elements + 4] = 50;
        var wide = JsonSerializer.SerializeToElement(WindowsRadio.ParseBssList(bytes, 200))[0];
        Require(wide.GetProperty("widthMHz").GetInt32() == 160 && wide.GetProperty("centerMHz").GetInt32() == 5250, "160 MHz segment");
        bytes[elements + 4] = 106;
        wide = JsonSerializer.SerializeToElement(WindowsRadio.ParseBssList(bytes, 200))[0];
        Require(wide.GetProperty("widthMHz").ValueKind == JsonValueKind.Null, "Disjoint 80+80 MHz");

        new byte[] { 61, 2, 6, 3, 0, 0, 0, 0, 0, 0 }.CopyTo(bytes, elements);
        BitConverter.GetBytes(2437000).CopyTo(bytes, 8 + 92);
        var ht = JsonSerializer.SerializeToElement(WindowsRadio.ParseBssList(bytes, 200))[0];
        Require(ht.GetProperty("band").GetString() == "2.4" && ht.GetProperty("channel").GetInt32() == 6, "2.4 GHz primary");
        Require(ht.GetProperty("widthMHz").GetInt32() == 40 && ht.GetProperty("centerMHz").GetInt32() == 2427, "HT secondary channel below");

        bool rejected = false;
        try { WindowsRadio.ParseBssList(bytes.Take(100).ToArray(), 0); }
        catch (Exception error) when (error.Message.Contains("スキャン結果")) { rejected = true; }
        Require(rejected, "Reject truncated WLAN list");
        Console.WriteLine("Windows WLAN structure and scan parsing checks passed.");
    }
}
