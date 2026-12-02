"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
global.window = {};
require("../static/radio-charts.js");
require("../static/storage.js");
require("../static/map-metrics.js");
const { metrics, evaluate, ssids, populateDemo, accessPointReadings } = window.AtlasMetrics;

test("positive measurement ranges expand to readable bounds only above the default", () => {
  const domain = (id, ...values) =>
    window.AtlasMetrics.numericDomain(
      metrics.find((m) => m.id === id),
      values.map((value) => ({ value })),
    );
  assert.deepEqual(domain("downloadMbps", null, NaN, Infinity, 300), [0, 300]);
  assert.deepEqual(domain("iperfTcpDownMbps", 340, 940), [0, 1000]);
  assert.deepEqual(domain("txRateMbps", 1201), [0, 1250]);
  assert.deepEqual(domain("iperfUdpUpMbps", 480), [0, 500]);
  assert.deepEqual(domain("iperfJitterMs", 43), [0, 45]);
  assert.deepEqual(domain("apCount", 11), [0, 12]);
  assert.deepEqual(domain("uploadMbps"), [0, 300]);
  assert.deepEqual(domain("rssi", -4), [-90, -40]);
  assert.deepEqual(domain("iperfTcpUpMbps", Number.MAX_VALUE), [
    0,
    Number.MAX_VALUE,
  ]);
});

const t1 = "2026-01-01T00:00:00Z";
const t2 = "2026-01-01T01:00:00Z";
const location = { x: 0.25, y: 0.4, name: "入口" };
const network = (mac, rssi, overrides = {}) => ({
  ssid: "社内",
  bssid: "02:0a:00:00:00:" + mac,
  rssi,
  band: "2.4",
  channel: 1,
  widthMHz: 20,
  noiseDbm: -90,
  phyModes: ["b", "g", "n"],
  ...overrides,
});
const capture = (networks, place = location, scannedAt = t1) => ({
  place,
  scannedAt,
  networks,
});
const point = (overrides = {}) => ({
  ...location,
  time: t1,
  source: "manual",
  ssid: "社内",
  rssi: -74,
  ...overrides,
});
const read = (project, id, options = {}) =>
  evaluate(project, id, options).points[0].value;
const project = (...networks) => ({
  points: [],
  radioScans: [capture(networks)],
});

test("AP calibration uses the latest on-map RSSI for its own BSSID at each location", () => {
  const registered = network("01", -71);
  const alt = network("02", -42);
  const unlocated = network("03", -55);
  const otherPlace = { x: 0.7, y: 0.4, name: "会議室" };
  const { networks, measurements } = accessPointReadings({
    accessPoints: [{ id: "ap", bssid: registered.bssid, x: 0.1, y: 0.4 }],
    points: [
      point({ source: "CoreWLAN", bssid: registered.bssid.toUpperCase(), rssi: -60, time: t2 }),
      point({ ...otherPlace, rssi: -31 }),
    ],
    radioScans: [
      capture([registered, alt]),
      capture([{ ...registered, rssi: -76 }, alt], otherPlace),
      capture([unlocated, { ...registered, rssi: -19 }], null, t2),
    ],
  });
  assert.equal(networks.size, 3);
  assert.ok(networks.has(unlocated.bssid));
  assert.deepEqual(measurements.map(({ bssid, x, rssi }) => [bssid, x, rssi]), [
    [registered.bssid, location.x, -60],
    [registered.bssid, otherPlace.x, -76],
  ]);
});

test("catalog has the requested eight passive, eight active and seven issue maps", () => {
  assert.equal(metrics.length, 23);
  assert.equal(new Set(metrics.map((m) => m.id)).size, 23);
  for (const [group, count] of [
    ["passive", 8],
    ["active", 8],
    ["issues", 7],
  ])
    assert.equal(metrics.filter((m) => m.group === group).length, count);
  for (const m of metrics.filter((m) => m.type === "issue"))
    assert.ok(m.threshold && m.base);
});

test("signal, noise and SNR use the same strongest eligible observation and require its noise", () => {
  const p = project(
    network("01", -47, { ssid: "Guest", noiseDbm: -77 }),
    network("02", -59, { noiseDbm: -96 }),
  );
  assert.equal(read(p, "rssi"), -47);
  assert.equal(read(p, "snr"), 30);
  assert.equal(read(p, "noise", { ssid: "社内" }), -96);
  assert.equal(read(p, "snr", { ssid: "社内" }), 37);
  p.radioScans[0].networks[0].noiseDbm = null;
  assert.equal(read(p, "snr"), null);
  assert.equal(read(p, "noise"), null);
  assert.equal(read(p, "rssi", { ssid: "Elsewhere" }), null);
});

test("SIR sums overlapping interference powers including unselected SSIDs, counts duplicates once and weights overlap", () => {
  const p = project(
    network("01", -40),
    network("02", -50, { ssid: "Neighbor" }),
    network("02", -54, { ssid: "Neighbor" }),
    network("03", -50, { ssid: "Other", channel: 3 }), // 10 MHz of its 20 MHz intersects
    network("04", -15, { ssid: "Other", channel: 5 }), // touching edges, zero overlap
    network("05", -13, { ssid: "Other", band: "6" }),
  );
  assert.ok(
    Math.abs(read(p, "sir", { ssid: "社内" }) - (10 - 10 * Math.log10(1.5))) <
      1e-9,
  );
  assert.equal(read(project(network("01", -40)), "sir"), null);
  assert.equal(
    read(
      project(
        network("01", -40),
        network("02", -50, { widthMHz: 80, centerMHz: null }),
      ),
      "sir",
    ),
    null,
  );
});

test("secondary coverage requires two distinct BSSIDs; AP counts use an inclusive configurable RSSI floor", () => {
  const p = project(
    network("01", -60),
    network("01", -61),
    network("02", -70),
    network("03", -90),
  );
  assert.equal(read(p, "secondaryRssi"), -70);
  assert.equal(read(p, "apCount"), 2);
  assert.equal(read(p, "apCount", { thresholds: { apCount: -60 } }), 1);
  assert.equal(read(p, "apCount", { thresholds: { apCount: -30 } }), 0);
  p.radioScans[0].networks = [
    network("01", -55),
    network("01", -65, { band: "5" }),
  ];
  assert.equal(read(p, "secondaryRssi"), null);
  p.radioScans[0].networks.push(network("03", -60, { bssid: null }));
  assert.equal(read(p, "secondaryRssi"), null);
  assert.equal(read(p, "apCount"), 3);
});

test("coverage filters include earlier supported PHY modes, known absence, and genuinely unknown data", () => {
  const p = project(
    network("01", -73),
    network("02", -47, { band: "5", phyModes: ["n", "ac", "ax"] }),
  );
  assert.equal(read(p, "band"), "5");
  assert.equal(read(p, "band", { band: "2.4" }), "2.4");
  assert.equal(read(p, "band", { band: "6" }), "absent");
  assert.equal(read(p, "phy"), "ax");
  assert.equal(read(p, "phy", { phy: "n" }), "n");
  assert.equal(read(p, "phy", { phy: "be" }), "absent");
  delete p.radioScans[0].networks[1].phyModes;
  assert.equal(read(p, "phy"), null);
  assert.equal(read(p, "phy", { phy: "be" }), null);
  p.radioScans[0].networks[0].ssid = null;
  assert.equal(read(p, "band", { band: "2.4", ssid: "RedactedGroup" }), null);
  assert.equal(
    read(p, "apCount", { ssid: "RedactedGroup", thresholds: { apCount: -90 } }),
    null,
  );
  assert.equal(read(project(), "apCount"), 0);
  assert.equal(read(project(), "phy", { phy: "ax" }), "absent");
});

test("unlocated observations are excluded; latest scan wins and older unsurveyed signal points still work", () => {
  const p = {
    points: [point(), point({ x: 0.6, name: "窓" })],
    radioScans: [
      capture([network("02", -50, { ssid: "新SSID" })], location, t2),
      capture([network("01", -60, { ssid: "旧SSID" })]),
      capture([network("04", -43, { ssid: "無位置" })], null, t2),
    ],
  };
  assert.deepEqual(
    evaluate(p, "rssi").points.map((p) => p.value),
    [-50, -74],
  );
  assert.deepEqual(
    evaluate(p, "snr").points.map((p) => p.value),
    [40, null],
  );
  assert.deepEqual(new Set(ssids(p)), new Set(["社内", "新SSID"]));
  assert.equal(evaluate(p, "rssi", { ssid: "新SSID" }).points[1].value, null);
});

test("active filters use per-field measurement SSID and capture date even on revisited locations", () => {
  const p = {
    points: [
      point({
        time: t1,
        measures: { downloadMbps: 0, uploadMbps: 8, iperfJitterMs: 0 },
        measureMeta: {
          downloadMbps: { ssid: "Guest", time: t2 },
          uploadMbps: { ssid: null, time: t2 },
        },
      }),
      point({
        time: t2,
        measures: { downloadMbps: 55 },
        measureMeta: { downloadMbps: { ssid: "社内", time: t1 } },
      }),
    ],
  };
  assert.equal(read(p, "downloadMbps"), 0);
  assert.equal(read(p, "downloadMbps", { ssid: "Guest" }), 0);
  assert.equal(read(p, "downloadMbps", { ssid: "社内" }), 55);
  assert.equal(read(p, "uploadMbps", { ssid: "社内" }), null);
  assert.equal(read(p, "iperfJitterMs", { ssid: "社内" }), 0);
  assert.equal(read(p, "iperfTcpUpMbps"), null);
  assert.equal(evaluate(p, "downloadMbps").points[0].index, 0);
  assert.ok(ssids(p).includes("Guest"));
});

test("issue classification preserves boundary equality, override and missing measurements", () => {
  const p = project(network("01", -67, { noiseDbm: -85 }));
  assert.equal(read(p, "lowRssi"), 0);
  assert.equal(read(p, "lowRssi", { thresholds: { lowRssi: -65 } }), 1);
  assert.equal(read(p, "highNoise"), 0);
  assert.equal(read(p, "highNoise", { thresholds: { highNoise: -90 } }), 1);
  assert.equal(read(p, "lowSecondaryRssi"), null);
  assert.equal(read(p, "slowUpload"), null);
  const e = evaluate(p, "highNoise", { thresholds: { highNoise: -90 } });
  assert.equal(e.points[0].observed, -85);
  assert.equal(e.threshold, -90);
});

test("sample data spans each metric, preserves earlier scan values and is idempotent and demo-only", () => {
  const points = [
    point({ x: 0.12, y: 0.22, rssi: -43 }),
    point({ x: 0.31, y: 0.8, rssi: -60 }),
    point({ x: 0.55, y: 0.23, rssi: -69 }),
    point({ x: 0.86, y: 0.85, rssi: -86 }),
    point({ x: 0.74, y: 0.35, rssi: -77, measures: { uploadMbps: 31 } }),
  ];
  const original = network("01", -59, { noiseDbm: -91, phyModes: ["ac"] });
  const p = {
    demo: true,
    points,
    radioScans: [
      capture([original], {
        x: points[4].x,
        y: points[4].y,
        name: points[4].name,
      }),
    ],
  };
  const retained = structuredClone(p.radioScans[0]);
  populateDemo(p);
  assert.deepEqual(p.radioScans[0], retained);
  assert.equal(p.points[4].measures.uploadMbps, 31);
  const enriched = structuredClone(p);
  populateDemo(p);
  assert.deepEqual(p, enriched);
  for (const m of metrics) {
    const known = new Set(
      evaluate(p, m.id)
        .points.map((r) => r.value)
        .filter((v) => v != null),
    );
    assert.ok(known.size >= 2, m.id);
  }
  const measured = { demo: false, points: [point()] };
  const copy = structuredClone(measured);
  populateDemo(measured);
  assert.deepEqual(measured, copy);
});
