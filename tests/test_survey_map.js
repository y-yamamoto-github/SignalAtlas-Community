"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");

global.window = { devicePixelRatio: 2 };
require("../static/survey-map.js");
const { draw, defaultScale, fitAccessPoints, findObstructionCandidates } = window.SurveyMap;

function canvas() {
  const calls = [];
  const ctx = {
    calls,
    save() {},
    restore() {},
    setTransform() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    measureText(text) {
      return { width: text.length * 9 };
    },
    fillText(text) {
      (this.labels ??= []).push(text);
    },
    beginPath() {},
    closePath() {},
    arc() {},
    stroke() {},
    fill() {},
    moveTo(x, y) {
      this.pathStart = [x, y];
    },
    lineTo(x, y) {
      (this.segments ??= []).push([this.pathStart, [x, y]]);
    },
    createImageData(w, h) {
      return { data: new Uint8ClampedArray(w * h * 4) };
    },
    putImageData(image) {
      this.pixels = image.data;
    },
    drawImage(layer) {
      calls.push(layer);
    },
  };
  return {
    getBoundingClientRect: () => ({ width: 720, height: 360 }),
    getContext: () => ctx,
  };
}
global.document = { createElement: () => canvas() };

function pixel(layer, x, y) {
  const start =
    4 *
    (Math.floor(y * layer.height) * layer.width + Math.floor(x * layer.width));
  return Array.from(layer.getContext().pixels.slice(start, start + 4));
}

test("zoomed screen bitmaps fit the pixel budget while PNG uses its requested size", () => {
  const main = canvas();
  for (const [width, height] of [[8000, 2000], [5000, 5000], [2000, 8000]]) {
    draw(main, null, [], { width, height, pixelRatio: 3 });
    assert.ok(Math.max(main.width, main.height) <= 4096);
    assert.ok(main.width * main.height <= 8 * 1024 * 1024);
    assert.ok(Math.abs(main.width / main.height - width / height) < 0.002);
  }
  draw(main, null, [], { width: 2500, height: 1200, pixelRatio: 2, print: true });
  assert.deepEqual([main.width, main.height], [5000, 2400]);
});

test("a missing observation masks neighboring predictions at that location", () => {
  const main = canvas();
  const rows = [
    { x: 0.45, y: 0.5, value: -40 },
    { x: 0.55, y: 0.5, value: null },
  ];
  draw(main, null, [], {
    mapMetric: { rows, scale: defaultScale },
    markers: false,
  });
  const layer = main.getContext().calls[0];
  assert.deepEqual(pixel(layer, 0.45, 0.5), [57, 167, 155, 255]);
  assert.equal(pixel(layer, 0.55, 0.5)[3], 0);
  assert.equal(main.width, 1440);
  draw(main, null, [], {
    mapMetric: { rows, scale: defaultScale },
    heat: false,
    markers: false,
  });
  assert.equal(main.getContext().calls.length, 1);
});

test("pass, fail, and missing observations stay distinct without interpolating class codes", () => {
  const main = canvas();
  const scale = {
    type: "issue",
    categories: [
      { value: 0, color: "#107722" },
      { value: 1, color: "#ee1133" },
    ],
  };
  const rows = [
    { x: 0.4, y: 0.5, value: 0 },
    { x: 0.5, y: 0.5, value: 1 },
    { x: 0.6, y: 0.5, value: null },
  ];
  draw(main, null, [], { mapMetric: { rows, scale }, markers: false });
  const layer = main.getContext().calls[0];
  assert.deepEqual(pixel(layer, 0.4, 0.5), [16, 119, 34, 255]);
  assert.deepEqual(pixel(layer, 0.5, 0.5), [238, 17, 51, 255]);
  assert.equal(pixel(layer, 0.6, 0.5)[3], 0);
  assert.deepEqual(pixel(layer, 0.46, 0.5).slice(0, 3), [238, 17, 51]);
  const categories = {
    type: "category",
    categories: [
      { value: "6", color: "#9038a0" },
      { value: "absent", color: "#cccecf" },
    ],
  };
  draw(main, null, [], {
    mapMetric: {
      scale: categories,
      rows: [{ x: 0.5, y: 0.5, value: "absent" }],
    },
    markers: false,
  });
  assert.deepEqual(
    pixel(main.getContext().calls.at(-1), 0.5, 0.5),
    [204, 206, 207, 255],
  );
});

const accessPoint = {
  id: "a", name: "Office", bssid: "02:00:00:00:00:11", x: 0.2, y: 0.5,
};
const observation = (x, y, rssi, bssid = accessPoint.bssid) => ({
  x, y, rssi, bssid,
});

test("an AP fit uses matched observations at different distances only", () => {
  const [model] = fitAccessPoints([accessPoint], [
    observation(0.3, 0.5, -40),
    observation(0.6, 0.5, -64),
    observation(0.75, 0.5, -90, "02:00:00:00:00:12"),
    observation(0.95, 0.5, 0),
  ], 720, 360);
  assert.equal(model.samples, 2);
  assert.ok(Math.abs(model.referenceRssi + 40) < 1e-9);
  assert.ok(Math.abs(model.far - 0.4) < 1e-9);
  assert.ok(Math.abs(model.lossPerDecade * Math.log10(4) - 24) < 1e-9);

  for (const readings of [
    [observation(0.3, 0.5, -40)],
    [observation(0.3, 0.5, -40), observation(0.2, 0.7, -58)],
    [observation(0.3, 0.5, -64), observation(0.6, 0.5, -40)],
  ]) {
    assert.deepEqual(fitAccessPoints([accessPoint], readings, 720, 360), []);
  }
});

test("AP heat is centered on the registered AP, respects floor aspect and ends at the measured radius", () => {
  const models = fitAccessPoints([accessPoint], [
    observation(0.3, 0.5, -40),
    observation(0.6, 0.5, -72),
  ], 720, 360);
  const main = canvas();
  const points = [{ x: 0.8, y: 0.5, rssi: -40 }];
  draw(main, null, points, { apPropagation: models, markers: false });
  const layer = main.getContext().calls[0];
  assert.deepEqual(pixel(layer, 0.2, 0.5), [57, 167, 155, 255]);
  assert.deepEqual(pixel(layer, 126.5 / 360, 0.5), pixel(layer, 0.2, 144.5 / 180));
  assert.notDeepEqual(pixel(layer, 0.4, 0.5), pixel(layer, 0.2, 0.5));
  assert.equal(pixel(layer, 0.7, 0.5)[3], 0);
  draw(main, null, points, { apPropagation: [], markers: false });
  assert.equal(main.getContext().calls.length, 1);
  draw(main, null, points, { apPropagation: null, markers: false });
  assert.deepEqual(pixel(main.getContext().calls[1], 0.8, 0.5), [57, 167, 155, 255]);
});

test("overlapping fitted APs use the strongest estimate", () => {
  const other = { ...accessPoint, id: "b", bssid: "02:00:00:00:00:12" };
  const models = fitAccessPoints([accessPoint, other], [
    observation(0.3, 0.5, -46),
    observation(0.6, 0.5, -80),
    observation(0.3, 0.5, -40, other.bssid),
    observation(0.6, 0.5, -65, other.bssid),
  ], 720, 360);
  assert.equal(models.length, 2);
  const main = canvas();
  draw(main, null, [], { apPropagation: models.reverse(), markers: false });
  assert.deepEqual(pixel(main.getContext().calls[0], 0.2, 0.5), [57, 167, 155, 255]);
});

test("printing includes AP labels independently of the heat and measurement markers", () => {
  const main = canvas();
  draw(main, null, [], { accessPoints: [accessPoint], markers: false });
  assert.equal(main.getContext().labels, undefined);
  draw(main, null, [], { accessPoints: [accessPoint], markers: false, print: true });
  assert.deepEqual(main.getContext().labels, ["AP", "Office"]);
  draw(main, null, [], { accessPoints: [accessPoint], apMarkers: false, print: true });
  assert.deepEqual(main.getContext().labels, ["AP", "Office"]);
});

test("an obstruction candidate is compared with the same AP's other measurements", () => {
  const readings = [
    observation(0.3, 0.5, -40),
    observation(0.4, 0.5, -60),
    observation(0.6, 0.5, -60),
    observation(1, 0.5, -70),
    observation(0.4, 0.5, -20, "02:00:00:00:00:12"),
  ];
  const result = findObstructionCandidates([accessPoint], readings, 720, 360);
  assert.equal(result.checks, 2);
  assert.equal(result.candidates.length, 1);
  const [candidate] = result.candidates;
  assert.equal(candidate.apId, accessPoint.id);
  assert.equal(candidate.bssid, accessPoint.bssid);
  assert.equal(candidate.x, 0.4);
  assert.equal(candidate.observed, -60);
  assert.ok(Math.abs(candidate.expected + 50) < 1e-9);
  assert.ok(Math.abs(candidate.loss - 10) < 1e-9);
  const bodyOnly = (id, antenna) => id === accessPoint.id && antenna === null;
  assert.deepEqual(findObstructionCandidates([accessPoint], readings, 720, 360, bodyOnly), result);
});

test("obstruction candidates require enough reference measurements and exclude extrapolation", () => {
  const stations = (near, middle, far, edge) => [
    observation(0.3, 0.5, near),
    observation(0.4, 0.5, middle),
    observation(0.6, 0.5, far),
    observation(1, 0.5, edge),
  ];
  for (const readings of [
    stations(-40, -80, -60, -70).slice(0, 3),
    stations(-50, -77, -50, -50), // Flat reference RSSI does not fit distance decay.
    stations(-40, -50, -60, -97), // The edge site has no farther reference.
    stations(-40, -59.9, -60, -70), // The shortfall is less than 10 dB.
  ]) {
    assert.deepEqual(findObstructionCandidates([accessPoint], readings, 720, 360).candidates, []);
  }
});

test("printing draws one obstruction marker per site even across multiple APs", () => {
  const main = canvas();
  const obstructionCandidates = [
    { x: .3, y: .5, apId: "a" },
    { x: .3, y: .5, apId: "b" },
    { x: .7, y: .4, apId: "b" },
  ];
  draw(main, null, [], { obstructionCandidates, markers: false });
  assert.equal(main.getContext().labels, undefined);
  draw(main, null, [], { obstructionCandidates, markers: false, print: true });
  assert.deepEqual(main.getContext().labels, ["!", "!"]);
});

const repeater = {
  id: "relay", kind: "repeater", name: "北側中継器",
  bssid: "02:00:00:00:00:12", x: 0.5, y: 0.5,
  antennas: [
    { id: "west", x: 0.1, y: 0.5 },
    { id: "east", x: 0.85, y: 0.5 },
  ],
};

test("a repeater fits its own readings once against the nearest cable endpoint", () => {
  const readings = [
    observation(0.15, 0.5, -40, repeater.bssid),
    observation(0.95, 0.5, -50, repeater.bssid),
    observation(0.3, 0.5, -60, repeater.bssid),
    observation(0.3, 0.5, -47),
  ];
  const models = fitAccessPoints([accessPoint, repeater], readings, 720, 360);
  assert.deepEqual(models.map((m) => m.antennaId), ["west", "east"]);
  for (const model of models) {
    assert.equal(model.id, repeater.id);
    assert.equal(model.samples, 3);
    assert.ok(Math.abs(model.referenceRssi + 40) < 1e-9);
    assert.ok(Math.abs(model.far - 0.2) < 1e-9);
  }
  const main = canvas();
  draw(main, null, [], { apPropagation: models, markers: false });
  const layer = main.getContext().calls[0];
  assert.equal(pixel(layer, repeater.x, repeater.y)[3], 0);
  for (const antenna of repeater.antennas)
    assert.deepEqual(pixel(layer, antenna.x, antenna.y), [57, 167, 155, 255]);

  const standalone = { ...repeater, antennas: [] };
  const [model] = fitAccessPoints([standalone], [
    observation(0.55, 0.5, -40, repeater.bssid),
    observation(0.7, 0.5, -60, repeater.bssid),
  ], 720, 360);
  assert.deepEqual([model.x, model.y], [repeater.x, repeater.y]);
  assert.equal(model.antennaId, undefined);
});

test("obstruction comparisons use the enabled antenna positions and keep the radio ID", () => {
  const readings = [
    observation(0.125, 0.5, -40, repeater.bssid),
    observation(0.9, 0.5, -60, repeater.bssid),
    observation(0.2, 0.5, -60, repeater.bssid),
    observation(0.65, 0.5, -70, repeater.bssid),
  ];
  const result = findObstructionCandidates([repeater], readings, 720, 360);
  assert.equal(result.checks, 2);
  assert.equal(result.candidates.length, 1);
  const [candidate] = result.candidates;
  assert.equal(candidate.apId, repeater.id);
  assert.equal(candidate.x, 0.9);
  assert.ok(Math.abs(candidate.loss - 10) < 1e-9);

  const only = (antenna) => (id, end) => id === repeater.id && end === antenna;
  const compare = (visible) => findObstructionCandidates([repeater], readings, 720, 360, visible);
  // Each endpoint has only two readings. The east candidate depends on west's
  // data even when its circle is hidden; its estimate must stay identical.
  assert.deepEqual(compare(only("east")), { checks: 1, candidates: [candidate] });
  assert.deepEqual(compare(only("west")), { checks: 1, candidates: [] });
  assert.deepEqual(compare(() => false), { checks: 0, candidates: [] });
});

test("cables join the radio to its endpoints on screen and on exports", () => {
  const accessPoints = [repeater];
  for (const print of [false, true]) {
    const main = canvas();
    draw(main, null, [], { accessPoints, print, markers: false, heat: false });
    assert.deepEqual(main.getContext().segments, [
      [[360, 180], [72, 180]], [[360, 180], [612, 180]],
    ]);
    assert.deepEqual(main.getContext().labels, print ? ["中継", "北側中継器", "A1", "A2"] : undefined);

    const hidden = canvas();
    draw(hidden, null, [], { accessPoints, print, apMarkers: false });
    assert.equal(hidden.getContext().segments, undefined);
    assert.equal(hidden.getContext().labels, undefined);
  }
});
