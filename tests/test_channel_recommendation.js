"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
globalThis.window = {};
require("../static/radio-charts.js");
const { recommendChannel, networkKey } = window.AtlasCharts;
const scan = (...networks) => ({ scannedAt: "2026-11-30T00:00:00Z", networks });
const ap = (band, channel, rssi, widthMHz = 20, extra = {}) =>
  ({ band, channel, rssi, widthMHz, bssid: null, ssid: "Office", ...extra });
const power = (rssi) => 10 ** (rssi / 10);

test("requires usable observations in the chosen band", () => {
  for (const data of [null, scan(), scan(ap("5", 36, -40))]) {
    assert.equal(recommendChannel(data, "2.4").best, null);
  }
  const invalid = recommendChannel(scan(ap("2.4", 0, -55), ap("2.4", 1, null)), "2.4");
  assert.equal(invalid.best, null);
  assert.equal(invalid.omittedCount, 2);
  assert.deepEqual(invalid.tiedChannels, []);
  assert.equal(recommendChannel(scan(ap("7", 1, -50)), "7").best, null);
});

test("weights partly overlapping channels by bandwidth and RSSI in linear power", () => {
  const data = scan(ap("2.4", 3, -60), ap("2.4", 6, -38), ap("2.4", 11, -49));
  const { best, tiedChannels } = recommendChannel(data, "2.4");
  assert.equal(best.channel, 1);
  assert.equal(best.score, 0.5 * power(-60));
  assert.deepEqual([best.same, best.overlap, best.uncertain], [0, 1, 0]);
  assert.deepEqual(tiedChannels, [1]);
  const weak = recommendChannel(scan(ap("2.4", 3, -40), ap("2.4", 11, -85), ap("2.4", 11, -85)), "2.4");
  assert.equal(weak.best.channel, 11);
  assert.equal(weak.best.same, 2);
  assert.equal(weak.best.score, 2 * power(-85));
});

test("includes wide APs and allows a DFS candidate when W52 is occupied", () => {
  const { best, tiedChannels } = recommendChannel(scan(ap("5", 36, -42, 80, { centerMHz: 5210 })), "5");
  assert.equal(best.channel, 52);
  assert.equal(best.score, 0);
  assert.equal(tiedChannels.length, 16);
  assert.ok(tiedChannels.every((ch) => ch >= 52));
});

test("unresolved widths and centers add risk without reporting known overlaps", () => {
  const unknown = recommendChannel(scan(ap("2.4", 6, -55, null)), "2.4");
  assert.equal(unknown.best.channel, 1);
  assert.deepEqual([unknown.best.same, unknown.best.overlap, unknown.best.uncertain], [0, 0, 1]);
  assert.equal(unknown.best.score, power(-55) / 2);
  // The far edge of the band is clear even with a 40 MHz extension on channel 1.
  const far = recommendChannel(scan(ap("2.4", 1, -45, null)), "2.4");
  assert.deepEqual(far.tiedChannels, [11]);
  assert.equal(far.best.score, 0);
  // An invalid 160 MHz center can include an unlocated second 80 MHz segment.
  const unresolved = recommendChannel(scan(ap("5", 36, -56, 160, { centerMHz: 5180 })), "5");
  assert.equal(unresolved.best.uncertain, 1);
  assert.ok(unresolved.best.score > 0);
});

test("limits suggested settings to JP candidates and ranks equal scores deterministically", () => {
  const noncandidate = recommendChannel(scan(ap("2.4", 14, -55)), "2.4");
  assert.deepEqual(noncandidate.tiedChannels, [1, 6, 11]);
  const five = recommendChannel(scan(ap("5", 165, -40)), "5");
  assert.equal(five.best.channel, 36);
  assert.equal(five.evaluatedCount, 20);
  assert.equal(five.tiedChannels.length, 20);
  assert.ok(!five.tiedChannels.includes(165));
  const six = recommendChannel(scan(ap("6", 233, -45)), "6");
  assert.equal(six.evaluatedCount, 24);
  assert.deepEqual(six.tiedChannels.slice(0, 6), [5, 21, 37, 53, 69, 85]);
  assert.ok(six.tiedChannels.every((ch) => ch <= 93 && ch % 4 === 1));
});

test("duplicate identified reports contribute once while anonymous and same-SSID peers remain distinct", () => {
  const data = scan(ap("2.4", 1, -40), ap("2.4", 6, -39),
    ap("2.4", 11, -82, 20, { bssid: "82-AB-00-00-00-01" }),
    ap("2.4", 11, -80, 20, { bssid: "82:ab:00:00:00:01" }),
    ap("2.4", 11, -90), ap("2.4", 11, -90), ap("5", 36, -40), ap("2.4", 0, -40));
  const { best, observedCount, omittedCount } = recommendChannel(data, "2.4");
  assert.equal(best.channel, 11);
  assert.equal(best.same, 3);
  assert.equal(observedCount, 5);
  assert.equal(omittedCount, 1);
  assert.ok(Math.abs(best.score - (power(-80) + 2 * power(-90))) < 1e-22);
});

test("excludes only an explicitly identified target BSSID when assessing a retune", () => {
  const target = ap("2.4", 1, -35, 20, { bssid: "82:ab:00:00:00:01" });
  const peer = ap("2.4", 6, -60, 20, { bssid: "82:ab:00:00:00:02" });
  const data = scan(target, peer, ap("2.4", 11, -45));
  const excludeKey = networkKey(target, 0, data.scannedAt);
  assert.equal(recommendChannel(data, "2.4").best.channel, 6);
  const retune = recommendChannel(data, "2.4", excludeKey);
  assert.equal(retune.best.channel, 1);
  assert.equal(retune.observedCount, 2);
  assert.equal(recommendChannel(scan(target), "2.4", excludeKey).best, null);
  const anonymous = networkKey(data.networks[2], 2, data.scannedAt);
  assert.deepEqual(recommendChannel(data, "2.4", anonymous), recommendChannel(data, "2.4"));
});

test("retains the strongest valid current primary when tied, even on a wide DFS channel", () => {
  const bssid = "82:ab:00:00:00:01";
  const target = ap("5", 100, -32, 80, { bssid, centerMHz: 5530 });
  const data = scan(ap("5", 36, -59, 20, { bssid }), target,
    ap("5", 0, -12, 20, { bssid }), ap("5", 40, 0, 20, { bssid }),
    ap("5", 165, -58));
  const key = networkKey(target, 1, data.scannedAt);
  const retained = recommendChannel(data, "5", key);
  assert.equal(retained.best.channel, 100);
  assert.deepEqual(retained.tiedChannels.slice(0, 3), [100, 36, 40]);
  const occupied = recommendChannel(scan(...data.networks, ap("5", 100, -39)), "5", key);
  assert.equal(occupied.best.channel, 36);
  assert.ok(!occupied.tiedChannels.includes(100));
});
