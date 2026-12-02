"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
globalThis.window = {};
globalThis.crypto ??= require("node:crypto").webcrypto;
require("../static/radio-charts.js");
require("../static/storage.js");

const { channelMHz, classify, footprint, networkKey, networkColor, ssidLabel } = window.AtlasCharts;
const { makeBackup, parseBackup } = window.AtlasStore;
const ap = (band, channel, widthMHz, centerMHz = null) => ({
  band, channel, widthMHz, centerMHz, rssi: -62, ssid: null, bssid: null,
});
const timestamp = "2026-01-15T01:00:00.000Z";
const place = { name: "窓側", x: 0.25, y: 0.75 };
const point = { ...place, time: timestamp, source: "manual", rssi: -55, ssid: null, bssid: null };
const project = { id: "original", name: "1F", demo: false, plan: null, points: [point] };
const scan = { place, scannedAt: timestamp, networks: [ap("5", 36, 80, 5210), ap("6", 2, null)] };

test("public BSSIDs retain their identity across scan order and MAC formatting", () => {
  const network = { ...ap("5", 36, 80, 5210), ssid: "Office", bssid: "00:00:5e:00:53:01" };
  const key = networkKey(network, 0, timestamp);
  const later = "2026-01-15T01:05:00.000Z";
  assert.equal(networkKey({ ...network, bssid: " 00-00-5E-00-53-01 " }, 8, later), key);
  assert.notEqual(networkKey({ ...network, bssid: "00:00:5e:00:53:02" }, 0, timestamp), key);
});

test("missing, malformed and placeholder BSSIDs distinguish rows and scans", () => {
  const later = "2026-01-15T01:05:00.000Z";
  for (const bssid of [null, "", "<redacted>", "00:00:00:00:00:00", "FF-FF-FF-FF-FF-FF", "02:00:00:00:00:00"]) {
    const network = { ...ap("5", 36, 20), ssid: "Office", bssid };
    const key = networkKey(network, 0, timestamp);
    assert.equal(key, networkKey(network, 0, timestamp));
    assert.notEqual(key, networkKey(network, 1, timestamp));
    assert.notEqual(key, networkKey(network, 0, later));
  }
});

test("BSSID sorting compares all six hex octets and puts undisclosed addresses aside", () => {
  const { bssidNumber } = window.AtlasCharts;
  assert.equal(bssidNumber({ bssid: "AB-00-00-00-00-0F" }), 0xab000000000f);
  assert.ok(bssidNumber({ bssid: "ab:00:00:00:00:09" }) < bssidNumber({ bssid: "ab:00:00:00:00:0f" }));
  assert.equal(bssidNumber({ bssid: "02:00:00:00:00:00" }), null);
  assert.equal(bssidNumber({ bssid: null }), null);
});

test("SSID labels preserve the exact observed name and distinguish permission and missing identifiers", () => {
  const named = { ssid: " 会議室・センサー#2　", bssid: null, ssidStatus: "permission" };
  assert.equal(ssidLabel(named), named.ssid);
  assert.match(ssidLabel({ ssid: "　", ssidStatus: "permission" }), /位置情報/);
  assert.equal(ssidLabel({ ssid: null, bssid: "00:00:5e:00:53:01" }), "SSID未取得");
  assert.equal(ssidLabel({ ssid: null, bssid: "00:00:00:00:00:00" }), "SSID・BSSID未取得");
});

test("network colors are repeatable and maintain text contrast against the plot background", () => {
  function luminance(hex) {
    const rgb = hex.match(/[0-9a-f]{2}/gi).map(byte => parseInt(byte, 16) / 255);
    const [r,g,b] = rgb.map(value => value <= 0.04045 ? value/12.92 : ((value+0.055)/1.055)**2.4);
    return 0.2126*r + 0.7152*g + 0.0722*b;
  }
  const stylesheet = require("node:fs").readFileSync(require.resolve("../static/style.css"), "utf8");
  const [, plotColor] = stylesheet.match(/--surface-inset:\s*(#[\da-f]{6});/i);
  const background = luminance(plotColor);
  const keys = Array.from({length: 256}, (_, i) => "bssid:5:00:00:5e:00:53:" + i.toString(16).padStart(2, "0"));
  const assignments = keys.map(networkColor);
  const colors = new Set(assignments);
  assert.ok(colors.size > 5);
  assert.deepEqual([...keys].reverse().map(networkColor).reverse(), assignments);
  for (const color of colors) {
    const trace = luminance(color);
    assert.ok((Math.max(trace, background) + 0.05) / (Math.min(trace, background) + 0.05) >= 4.5);
  }
});

test("special channel frequencies and identically numbered channels in different bands", () => {
  assert.equal(channelMHz("2.4", 14), 2484);
  assert.equal(channelMHz("5", 184), 4920);
  assert.equal(channelMHz("6", 2), 5935);
  assert.equal(channelMHz("6", 1), 5955);
  assert.equal(channelMHz("2.4", 15), null);
  assert.equal(classify(ap("2.4", 1, 20), "6", 1), "outside");
});

test("20 MHz comparisons distinguish same primary, partial overlap and touching edges", () => {
  assert.equal(classify(ap("2.4", 1, 20), "2.4", 1), "same");
  assert.equal(classify(ap("2.4", 1, 20), "2.4", 3), "overlap");
  assert.equal(classify(ap("2.4", 1, 20), "2.4", 5), "outside");
  assert.equal(classify(ap("2.4", 13, 20), "2.4", 14), "overlap");
  assert.equal(classify(ap("6", 2, 20), "6", 1), "outside");
});

test("a known bonded center covers a different primary even when indices are distant", () => {
  const bonded = ap("5", 36, 80, 5210);
  assert.deepEqual(footprint(bonded), { primary: 5180, left: 5170, right: 5250, complete: true });
  assert.equal(classify(bonded, "5", 48), "overlap");
  assert.equal(classify(bonded, "5", 52), "outside");
});

test("missing and inconsistent bonded centers retain only the known primary segment", () => {
  for (const center of [null, 5180, 5250]) {
    const bonded = ap("5", 36, 40, center);
    assert.deepEqual(footprint(bonded), { primary: 5180, left: 5170, right: 5190, complete: false });
    assert.equal(classify(bonded, "5", 40), "unknown");
    assert.equal(classify(bonded, "5", 44), "outside");
  }
});

test("unknown width and possible disjoint 80+80 do not imply an available channel", () => {
  assert.equal(classify(ap("5", 36, 160), "5", 165), "unknown");
  assert.equal(classify(ap("5", 36, null), "5", 165), "unknown");
  assert.equal(classify(ap("5", 36, null), "5", 36), "same");
});

test("legacy v1 imports preserve readings, allocate a new ID and start with no scans", async () => {
  const restored = await parseBackup(JSON.stringify({ version: 1, project }));
  assert.notEqual(restored.id, project.id);
  assert.deepEqual(restored, { ...project, id: restored.id, radioScans: [] });
  assert.equal(JSON.parse(makeBackup(restored)).version, 1);
});

test("v2 roundtrip preserves named and unlocated scans, radio metadata and empty observations", async () => {
  const radioScans = [scan, { place: null, scannedAt: timestamp, networks: [] }];
  const backup = makeBackup({ ...project, radioScans });
  assert.equal(JSON.parse(backup).version, 2);
  const restored = await parseBackup(backup);
  assert.deepEqual(restored.points, project.points);
  assert.deepEqual(restored.radioScans, radioScans);
  assert.notEqual(restored.id, project.id);
});

test("JSON roundtrip preserves optional radio fields alongside legacy observations", async () => {
  const legacy = scan.networks[0];
  const observed = {
    ...scan.networks[1],
    noiseDbm: -93,
    security: "WPA3 Personal",
    countryCode: "JP",
    beaconIntervalMs: 100,
  };
  const unavailable = {
    ...legacy, noiseDbm: null, security: null, countryCode: null, beaconIntervalMs: null,
  };
  const radioScans = [{ ...scan, networks: [observed, legacy, unavailable] }];
  const imported = await parseBackup(JSON.stringify({ version: 2, project: { ...project, radioScans } }));
  const restored = await parseBackup(makeBackup(imported));
  assert.deepEqual(restored.radioScans[0].networks, [observed, legacy, legacy]);
});

test("duplicate survey positions are rejected instead of silently overwriting scans", async () => {
  const duplicate = { ...scan, place: { ...place, name: "別名" } };
  const backup = JSON.stringify({ version: 2, project: { ...project, radioScans: [scan, duplicate] } });
  await assert.rejects(parseBackup(backup), /同じ場所/);
});

test("invalid timestamps, coordinates and radio readings fail import", async () => {
  const invalid = [
    { ...scan, scannedAt: "2026-02-30T01:00:00Z" },
    { ...scan, place: { ...place, x: 1.2 } },
    { ...scan, networks: [{ ...scan.networks[0], rssi: 0 }] },
    { ...scan, networks: [ap("5", 36, 999)] },
    { ...scan, networks: [ap("5", 36, 80, 99999)] },
    { ...scan, networks: [ap("5", 0, 20)] },
  ];
  for (const entry of invalid) {
    const backup = JSON.stringify({ version: 2, project: { ...project, radioScans: [entry] } });
    await assert.rejects(parseBackup(backup), Error);
  }
  await assert.rejects(parseBackup(JSON.stringify({ version: 6, project })), /バージョン/);
});
