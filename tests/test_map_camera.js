"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");

global.window = {};
require("../static/map-camera.js");

function fixture() {
  const stage = {
    clientWidth: 800, clientHeight: 400, clientLeft: 2, clientTop: 1,
    getBoundingClientRect: () => ({ left: 80, top: 50 }),
  };
  const frame = { style: {} };
  let changes = 0;
  const camera = window.AtlasMapCamera.create(stage, frame, () => { changes++; });
  const rect = () => Object.fromEntries(Object.entries(frame.style).map(
    ([key, value]) => [key, parseFloat(value)],
  ));
  return { camera, stage, rect, changes: () => changes };
}

const close = (actual, expected) => assert.ok(
  Math.abs(actual - expected) < 1e-8, actual + " differs from " + expected,
);

test("fits to the original stage margins and centers each letterboxed axis", () => {
  const { camera, rect, changes } = fixture();
  assert.equal(camera.enabled(), false);
  assert.equal(changes(), 0);
  camera.fit(1200, 600);
  assert.deepEqual(rect(), { width: 744, height: 372, left: 28, top: 14 });
  assert.equal(camera.scale, 1);
  assert.equal(camera.canPan(), false);
  assert.equal(camera.panBy(30, 0), false);
  camera.zoomBy(0.01);
  assert.equal(camera.scale, 0.5);
  assert.equal(rect().width, 372);
  assert.equal(camera.zoomBy(0.5), false);
  camera.fit(100, 300);
  camera.reset();
  assert.deepEqual(rect(), { width: 124, height: 372, left: 338, top: 14 });
});

test("zoom preserves the plan position under the pointer including the stage borders", () => {
  const { camera, rect } = fixture();
  camera.fit(1200, 600);
  const original = rect();
  const x = 500, y = 250;
  const mapX = (x - original.left) / original.width;
  const mapY = (y - original.top) / original.height;
  camera.zoomBy(2, x + 80 + 2, y + 50 + 1);
  const zoomed = rect();
  close((x - zoomed.left) / zoomed.width, mapX);
  close((y - zoomed.top) / zoomed.height, mapY);
  camera.zoomBy(99);
  assert.equal(camera.scale, 4);
  camera.reset();
  assert.deepEqual(rect(), original);
});

test("pan stops at the plan edges and reveal brings offscreen keyboard positions into view", () => {
  const { camera, rect, stage } = fixture();
  camera.fit(100, 300);
  camera.zoomBy(2);
  assert.equal(camera.panBy(80, 0), false);
  assert.equal(camera.panBy(90, -9999), true);
  assert.equal(rect().left, (stage.clientWidth - rect().width) / 2);
  assert.equal(rect().top, stage.clientHeight - rect().height);
  assert.equal(camera.panBy(0, -3), false);
  camera.reveal(0.3, 0.1);
  close(rect().top + 0.1 * rect().height, 12);
  camera.reveal(0.3, 1);
  assert.equal(rect().top + rect().height, stage.clientHeight);
});

test("resize retains the center of a zoomed view across a temporarily hidden stage", () => {
  const { camera, stage, rect } = fixture();
  camera.fit(1200, 600);
  camera.zoomBy(3);
  camera.panBy(-50, 70);
  const center = camera.centerPoint();
  const before = rect();
  stage.clientWidth = stage.clientHeight = 0;
  camera.fit(1200, 600);
  assert.equal(camera.enabled(), false);
  assert.equal(camera.zoomBy(2), false);
  assert.deepEqual(rect(), before);
  stage.clientWidth = 1000;
  stage.clientHeight = 590;
  camera.fit(1200, 600);
  close(camera.centerPoint().x, center.x);
  close(camera.centerPoint().y, center.y);
  assert.equal(camera.scale, 3);
  camera.clear();
  assert.equal(camera.enabled(), false);
  assert.deepEqual(camera.centerPoint(), { x: 0.5, y: 0.5 });
  assert.deepEqual(rect(), { width: 0, height: 0, left: 0, top: 0 });
  camera.fit(1000, 1000);
  assert.equal(camera.scale, 1);
  assert.equal(camera.canPan(), false);
});
