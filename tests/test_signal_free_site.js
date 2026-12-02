"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
global.window = {};
global.crypto ??= require("node:crypto").webcrypto;
require("../static/storage.js");
require("../static/radio-charts.js");
require("../static/map-metrics.js");

const place = { x: 0.7, y: 0.2, name: "地下" };
const time = "2026-01-02T03:04:05.000Z";
const site = { ...place, time, source: "site", rssi: null, ssid: null, bssid: null };
const survey = {
  id: "dead-spot", name: "圏外", demo: false, plan: null, points: [site],
  radioScans: [{ scannedAt: time, place, networks: [] }],
};
const { makeBackup, parseBackup } = window.AtlasStore;
const read = (project, id) => window.AtlasMetrics.evaluate(project, id).points[0].value;

test("a zero-AP site preserves unknown RSSI, measured AP count, and imported rate independently", async () => {
  assert.equal(JSON.parse(makeBackup(survey)).version, 3);
  const annotated = { ...site, measures: { iperfTcpDownMbps: 14.2 },
    measureMeta: { iperfTcpDownMbps: { time, source: "iPerf3 JSON", ssid: null, bssid: null } } };
  const restored = await parseBackup(makeBackup({ ...survey, points: [annotated] }));
  assert.deepEqual(restored.points, [annotated]);
  assert.deepEqual(restored.radioScans, survey.radioScans);
  assert.equal(read(restored, "rssi"), null);
  assert.equal(read(restored, "apCount"), 0);
  assert.equal(read(restored, "iperfTcpDownMbps"), 14.2);
  assert.equal(read(restored, "lowRssi"), null);
  assert.equal(read(restored, "downloadMbps"), null);
});

test("only a site record may omit RSSI and imported site records require version 3", async () => {
  for (const patch of [{ source:"manual" }, { source:"scan" }, { rssi:-127 }, { ssid:"invented" }]) {
    assert.throws(() => makeBackup({ ...survey, points: [{ ...site, ...patch }] }));
  }
  await assert.rejects(parseBackup(JSON.stringify({ version:2, project:survey })));
});
