"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
globalThis.window = {};
globalThis.crypto ??= require("node:crypto").webcrypto;
require("../static/storage.js");

const { makeBackup, parseBackup, normalizeBSSID } = window.AtlasStore;
const project = {
  id: "survey",
  name: "1F",
  demo: false,
  plan: null,
  points: [],
};
const ap = {
  id: "ap-south",
  name: "南側",
  bssid: " 00-00-5E-00-53-01 ",
  x: 0,
  y: 1,
};
const dataWith = (accessPoints, version = 4) =>
  JSON.stringify({ version, project: { ...project, accessPoints } });

test("v4 survey backups round-trip AP names, positions, and canonical BSSIDs", async () => {
  const backup = makeBackup({ ...project, accessPoints: [ap] });
  assert.equal(JSON.parse(backup).version, 4);
  const restored = await parseBackup(backup);
  assert.notEqual(restored.id, project.id);
  assert.deepEqual(restored.accessPoints, [
    { ...ap, bssid: "00:00:5e:00:53:01" },
  ]);
  assert.equal(normalizeBSSID(ap.bssid), restored.accessPoints[0].bssid);
});

test("a survey without AP positions retains its older backup format", async () => {
  const backup = JSON.parse(makeBackup({ ...project, accessPoints: [] }));
  assert.equal(backup.version, 1);
  assert.equal(Object.hasOwn(backup.project, "accessPoints"), false);
  await assert.rejects(parseBackup(dataWith([ap], 3)), /バージョン4/);
});

test("rejects duplicate locations for the same normalized BSSID or AP ID", async () => {
  const sameBssid = { ...ap, id: "ap-north", bssid: "00:00:5e:00:53:01" };
  await assert.rejects(parseBackup(dataWith([ap, sameBssid])), /BSSID/);
  const sameId = { ...ap, bssid: "00:00:5e:00:53:02" };
  await assert.rejects(parseBackup(dataWith([ap, sameId])), /識別子/);
});

test("AP registration requires usable BSSIDs, names and normalized coordinates", async () => {
  await assert.rejects(parseBackup(dataWith(null)), /一覧/);
  for (const invalid of [
    { bssid: "02:00:00:00:00:00" },
    { bssid: "SSID未取得" },
    { name: " " },
    { id: "" },
    { x: -0.1 },
    { y: 1.1 },
    { y: "0.8" },
  ]) {
    await assert.rejects(parseBackup(dataWith([{ ...ap, ...invalid }])), /APの名前/);
  }
});

test("v5 backups preserve repeater roles and ordered antenna endpoints on each device", async () => {
  const antennas = [
    { id: "north", x: 0.25, y: 0 },
    { id: "south", x: 0.75, y: 1 },
  ];
  const devices = [
    { ...ap, bssid: normalizeBSSID(ap.bssid), antennas },
    {
      id: "repeater-1", kind: "repeater", name: "廊下の中継器",
      bssid: "00:00:5e:00:53:02", x: 1, y: 0, antennas: [antennas[1]],
    },
  ];
  const backup = makeBackup({ ...project, accessPoints: devices });
  assert.equal(JSON.parse(backup).version, 5);
  assert.deepEqual((await parseBackup(backup)).accessPoints, devices);
});

test("only a repeater or at least one antenna requires a v5 backup", async () => {
  for (const extra of [
    { kind: "repeater" },
    { antennas: [{ id: "a1", x: 0, y: 1 }] },
  ]) {
    const device = { ...ap, ...extra };
    assert.equal(JSON.parse(makeBackup({ ...project, accessPoints: [device] })).version, 5);
    await assert.rejects(parseBackup(dataWith([device], 4)), /バージョン5/);
  }
  const ordinary = { ...ap, kind: "ap", antennas: [] };
  const backup = JSON.parse(makeBackup({ ...project, accessPoints: [ordinary] }));
  assert.equal(backup.version, 4);
  assert.deepEqual(backup.project.accessPoints, [{ ...ap, bssid: normalizeBSSID(ap.bssid) }]);
});

test("requires known device roles and valid, locally unique antenna IDs and coordinates", async () => {
  const antenna = { id: "a1", x: 0.5, y: 0.5 };
  for (const invalid of [
    { kind: "antenna" }, { kind: null }, { antennas: null }, { antennas: {} },
    { antennas: [null] }, { antennas: [{ ...antenna, id: " " }] },
    { antennas: [antenna, { ...antenna, x: 1 }] },
    { antennas: [{ ...antenna, x: "1" }] }, { antennas: [{ ...antenna, y: -0.1 }] },
    { antennas: [{ ...antenna, x: 1.1 }] },
  ]) {
    await assert.rejects(parseBackup(dataWith([{ ...ap, ...invalid }], 5)), /機器の種類|延長アンテナ/);
  }
});

test("a survey limits total antennas separately from its existing AP limit", async () => {
  const endpoint = { id: "one", x: 0.2, y: 0.6 };
  const devices = Array.from({ length: 1000 }, (_, index) => ({
    ...ap,
    id: "ap-" + index,
    bssid: "02:00:00:01:" + (index >> 8).toString(16).padStart(2, "0") +
      ":" + (index % 256).toString(16).padStart(2, "0"),
    antennas: [endpoint],
  }));
  const restored = await parseBackup(dataWith(devices, 5));
  assert.equal(restored.accessPoints.length, 1000);
  assert.ok(restored.accessPoints.every((device) => device.antennas.length === 1));
  await assert.rejects(parseBackup(dataWith([...devices, ap], 5)), /AP位置は1,000件/);

  devices[999].antennas.push({ ...endpoint, id: "two" });
  await assert.rejects(parseBackup(dataWith(devices, 5)), /延長アンテナは合計1,000件/);
});
