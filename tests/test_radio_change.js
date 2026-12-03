"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
globalThis.window = {};
require("../static/storage.js");
require("../static/radio-change.js");

const { compare, format } = window.AtlasRadioChange;
const site = { name: "受付", x: 0.2, y: 0.3 };
function scan(second, networks, place = site) {
  return { scannedAt: new Date(second * 1000).toISOString(), networks, place };
}
const ap = (suffix, rssi) => ({
  bssid: "02:00:00:00:01:" + suffix,
  ssid: "Office",
  channel: 36,
  band: "5",
  rssi,
});

test("uses canonical BSSID, regardless of row order, SSID visibility or channel within a band", () => {
  const before = scan(10, [ap("aa", -62), ap("bb", -50), ap("cc", -71)]);
  const current = scan(15, [
    ap("bb", -56),
    ap("cc", -71),
    { ...ap("aa", -54), bssid: " 02-00-00-00-01-AA ", ssid: null, channel: 40 },
  ], { ...site, name: "入口" });
  const changes = compare(before, current);
  assert.deepEqual(changes, [-6, 0, 8]);
  assert.deepEqual(changes.map(format), ["−6 dB", "0 dB", "+8 dB"]);
});

test("requires a previous scan from the same place with an earlier timestamp", () => {
  const current = scan(15, [ap("aa", -54)]);
  for (const prior of [
    null, scan(15, [ap("aa", -54)]), scan(16, [ap("aa", -65)]),
    scan(10, [ap("aa", -65)], null), scan(10, [ap("aa", -65)], { ...site, y: 0.9 }),
  ]) assert.deepEqual(compare(prior, current), [null]);
  assert.deepEqual(compare(scan(10, [ap("aa", -65)], null), scan(15, [ap("aa", -54)], null)), [11]);
});

test("rejects ambiguous BSSIDs across all bands in either scan", () => {
  const single = ap("aa", -60);
  const duplicate = { ...single, bssid: "02-00-00-00-01-AA", band: "6", rssi: null };
  const before = scan(10, [single, duplicate, ap("bb", -62)]);
  const current = scan(15, [single, ap("bb", -42), ap("bb", -90)]);
  assert.deepEqual(compare(before, current), [null, null, null]);
});

test("requires a usable unicast address, matching band and valid measurements", () => {
  const unusable = [null, "", "redacted", "00:00:00:00:00:00", "ff:ff:ff:ff:ff:ff",
    "02:00:00:00:00:00", "01:00:5e:00:00:01"];
  const rows = unusable.map(bssid => ({ ...ap("aa", -50), bssid }));
  assert.deepEqual(compare(scan(1, rows), scan(2, rows)), rows.map(() => null));
  const prior = scan(1, [ap("aa", -60), ap("bb", -128), ap("cc", -25)]);
  assert.deepEqual(compare(prior, scan(2, [{ ...ap("aa", -50), band: "6" }, ap("bb", -60), ap("cc", 0)])),
    [null, null, null]);
});

test("newly seen, absent and reappearing rows never acquire artificial RSSI changes", () => {
  const first = scan(1, [ap("aa", -50)]);
  const next = scan(2, [ap("bb", -55)]);
  assert.deepEqual(compare(first, next), [null]);
  assert.deepEqual(compare(next, scan(3, [ap("aa", -45), { ...ap("bb", -55), absent: true }])), [null, null]);
  assert.deepEqual(compare(scan(2, [{ ...ap("aa", -50), absent: true }]), scan(3, [ap("aa", -45)])), [null]);
  assert.deepEqual(compare(first, scan(2, [])), []);
  assert.equal(format(null), "比較不可");
  assert.equal(format(undefined), "比較不可");
});
