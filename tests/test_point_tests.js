"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
global.window = {};
require("../static/storage.js");
require("../static/point-tests.js");
const { iperfResult } = window.AtlasPointTests;
const { makeBackup, parseBackup } = window.AtlasStore;

function report(protocol, reverse, receiver) {
  return {
    start: {
      connecting_to: { host: "test.lan", port: 5201 },
      timestamp: { timesecs: 1767225600 },
      test_start: { protocol, reverse },
    },
    end: { sum_received: { seconds: 3, ...receiver } },
  };
}

test("client JSON maps receiver rates, direction, UTC completion time and UDP jitter", () => {
  for (const [protocol, reverse, field] of [
    ["TCP", 1, "iperfTcpDownMbps"],
    ["TCP", 0, "iperfTcpUpMbps"],
    ["UDP", true, "iperfUdpDownMbps"],
    ["UDP", false, "iperfUdpUpMbps"],
  ]) {
    const result = iperfResult(
      report(protocol, reverse, {
        bytes: 9000,
        bits_per_second: 24000,
        jitter_ms: 0.45,
      }),
    );
    const expected = { [field]: 0.024 };
    if (protocol === "UDP") expected.iperfJitterMs = 0.45;
    assert.deepEqual(result.values, expected);
    assert.equal(result.measuredAt, "2026-01-01T00:00:03.000Z");
  }
});

test("complete packet loss retains the observed zero throughput and leaves jitter unknown", () => {
  const data = report("UDP", 0, {});
  data.end = {
    sum: {
      sender: false,
      packets: 30,
      lost_packets: 30,
      bytes: 0,
      bits_per_second: 0,
      jitter_ms: 0,
    },
  };
  assert.deepEqual(iperfResult(data).values, { iperfUdpUpMbps: 0 });
  assert.equal(iperfResult(data).measuredAt, null);
});

test("iPerf3 millisecond timestamps take precedence when available", () => {
  const data = report("TCP", 1, { bits_per_second: 1 });
  data.start.timestamp.timemillisecs = 1767225600416;
  assert.equal(iperfResult(data).measuredAt, "2026-01-01T00:00:03.416Z");
});

test("server-side, bidirectional, failed and sender-only results cannot be mislabeled as a client measurement", () => {
  const server = report("TCP", 0, { bits_per_second: 10 });
  delete server.start.connecting_to;
  server.start.accepted_connection = { host: "client.lan" };
  const bidi = report("TCP", 1, { bits_per_second: 20 });
  bidi.start.test_start.bidir = 1;
  const sender = report("UDP", 0, {});
  sender.end = { sum: { sender: true, bits_per_second: 50, jitter_ms: 0 } };
  for (const input of [
    server,
    bidi,
    sender,
    { ...report("TCP", 0, {}), error: "aborted" },
    report("TCP", 1, { bits_per_second: -1 }),
  ])
    assert.throws(() => iperfResult(input));
});

const when = "2026-01-01T00:00:03.000Z";
function survey() {
  const place = { name: "廊下", x: 0.7, y: 0.2 };
  const identity = { ssid: "調査用SSID", bssid: "00:00:5e:00:53:03" };
  const meta = {
    ...identity,
    time: when,
    endpoint: "test.lan:5201",
    source: "iPerf3 ↓",
  };
  return {
    id: "sample",
    name: "1階",
    demo: false,
    plan: null,
    points: [
      {
        ...place,
        ...identity,
        time: when,
        rssi: -48,
        source: "scan",
        measures: { iperfJitterMs: 0, iperfUdpDownMbps: 24.8 },
        measureMeta: { iperfJitterMs: meta, iperfUdpDownMbps: meta },
      },
    ],
    radioScans: [
      {
        place,
        scannedAt: when,
        networks: [
          {
            ...identity,
            band: "5",
            channel: 36,
            widthMHz: 20,
            centerMHz: 5180,
            rssi: -48,
            noiseDbm: -92,
            phyModes: ["n", "ac", "ax"],
          },
        ],
      },
    ],
  };
}

test("version 3 backup round-trips recorded zeros, test identity and AP PHY modes", async () => {
  const data = survey();
  assert.equal(JSON.parse(makeBackup(data)).version, 3);
  const restored = await parseBackup(makeBackup(data));
  assert.notEqual(restored.id, data.id);
  assert.deepEqual(restored.points[0], data.points[0]);
  assert.deepEqual(restored.radioScans[0].networks[0].phyModes, [
    "n",
    "ac",
    "ax",
  ]);
  assert.deepEqual(
    JSON.parse(makeBackup(restored)).project.points,
    data.points,
  );
});

test("invalid measurements, unpaired metadata and unknown PHY modes fail validation", () => {
  for (const corrupt of [
    (p) => {
      p.points[0].measures.iperfJitterMs = -1;
    },
    (p) => {
      p.points[0].measureMeta.unknown = p.points[0].measureMeta.iperfJitterMs;
    },
    (p) => {
      p.radioScans[0].networks[0].phyModes.push("missing");
    },
  ]) {
    const data = survey();
    corrupt(data);
    assert.throws(() => makeBackup(data));
  }
});
