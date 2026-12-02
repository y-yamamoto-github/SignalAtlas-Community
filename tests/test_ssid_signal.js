"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
globalThis.window = {};
require("../static/radio-charts.js");
require("../static/ssid-signal.js");

const { seriesData, linePath, readingAt } = window.AtlasSSIDSignal;
const bssid1 = "02:00:00:00:00:01",
  bssid2 = "02:00:00:00:00:02";
const ap = (bssid, rssi) => ({
  ssid: "Office",
  bssid,
  rssi,
  band: "5",
  channel: 36,
  widthMHz: 20,
});
const scan = (second, ...networks) => ({
  scannedAt: new Date(Date.UTC(2026, 0, 5, 12, 0, second)).toISOString(),
  networks,
});
const key = (snapshot, i) =>
  window.AtlasCharts.networkKey(snapshot.networks[i], i, snapshot.scannedAt);

test("selected BSSID retains its history independently of another AP sharing its SSID", () => {
  const first = scan(0, ap(bssid1, -48), ap(bssid2, -54));
  const last = scan(2, ap(bssid2, -58), ap(bssid1, -45));
  const result = seriesData({
    scan: last,
    history: [last, first],
    selectedKeys: [key(last, 1)],
  });
  assert.equal(result.traces.length, 1);
  assert.deepEqual(
    result.traces[0].samples.map((p) => p.rssi),
    [-48, -45],
  );
  assert.equal(result.times.length, 2);
  assert.equal(result.snapshotOnly, false);
});

test("observations with a private BSSID are unique per scan even when SSID, band and row match", () => {
  const first = scan(0, ap(null, -70));
  const last = scan(2, ap(null, -71));
  const result = seriesData({
    scan: last,
    history: [first],
    selectedKeys: [key(last, 0)],
  });
  assert.equal(result.snapshotOnly, true);
  assert.equal(result.traces.length, 1);
  assert.deepEqual(
    result.traces[0].samples.map((p) => p.rssi),
    [-71],
  );
});

test("a scan in which an AP was absent leaves a visible break in its line", () => {
  const first = scan(0, ap(bssid1, -54));
  const missed = scan(2, ap(bssid2, -60));
  const third = scan(4, ap(bssid1, -48));
  const last = scan(6, ap(bssid1, -52));
  const result = seriesData({
    scan: last,
    history: [first, missed, third],
    selectedKeys: [key(last, 0)],
  });
  const path = linePath(
    result.traces[0].samples,
    (v) => v,
    (v) => v,
  );
  assert.deepEqual(path.match(/[ML]/g), ["M", "M", "L"]);
});

test("empty selection does not accidentally plot all of the networks", () => {
  assert.equal(
    seriesData({ scan: scan(0, ap(bssid1, -44)), selectedKeys: [] }).traces
      .length,
    0,
  );
});

test("the breakdown includes all identifiable history and each current anonymous observation", () => {
  const first = scan(0, ap(bssid1, -51), ap(null, -58));
  const last = scan(5, ap(bssid2, -43), ap(null, -65), ap(null, -68));
  const data = seriesData({ scan: last, history: [first] });
  assert.deepEqual(data.traces.map((trace) => trace.key), [
    key(first, 0),
    key(last, 0),
    key(last, 1),
    key(last, 2),
  ]);
  assert.equal(readingAt(data.traces[0], 1).detected, false);
});

test("a missing latest AP keeps its last observation on the timeline and has no current RSSI", () => {
  const first = scan(0, ap(bssid1, -56));
  const last = scan(10, ap(bssid2, -42));
  const data = seriesData({
    history: [first],
    scan: last,
    selectedKeys: [key(first, 0)],
  });
  assert.equal(data.snapshotOnly, false);
  const value = readingAt(data.traces[0], 1);
  assert.equal(value.detected, false);
  assert.equal(value.delta, null);
  assert.equal(value.sample.rssi, -56);
  assert.equal(value.sample.time, Date.parse(first.scannedAt));
});

test("comparison uses the metadata at that time and only reports changes between consecutive scans", () => {
  const first = scan(0, ap(bssid2, -71));
  const second = scan(5, ap(bssid1, -65));
  const third = scan(10, { ...ap(bssid1, -58), channel: 44 });
  const missed = scan(15);
  const last = scan(20, ap(bssid1, -60));
  const {
    traces: [trace],
  } = seriesData({
    history: [first, second, third, missed],
    scan: last,
    selectedKeys: [key(last, 0)],
  });
  assert.equal(readingAt(trace, 0).sample, undefined);
  assert.equal(readingAt(trace, 1).delta, null);
  assert.equal(readingAt(trace, 1).sample.network.channel, 36);
  assert.equal(readingAt(trace, 2).delta, 7);
  assert.equal(readingAt(trace, 2).sample.network.channel, 44);
  assert.equal(readingAt(trace, 3).detected, false);
  assert.equal(readingAt(trace, 4).delta, null);
});
