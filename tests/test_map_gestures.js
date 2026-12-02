"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
globalThis.window = { addEventListener() {} };
require("../static/map-gestures.js");

function fixture() {
  const listeners = new Map(), classes = new Set(), zooms = [], pans = [];
  const stage = {
    clientHeight: 400,
    classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) },
    addEventListener: (type, fn) => listeners.set(type, fn),
    getBoundingClientRect: () => ({ left: 20, top: 40, right: 620, bottom: 440 }),
  };
  const target = { closest: () => null, setPointerCapture(id) { this.captured = id; } };
  const camera = {
    enabled: () => true, canPan: () => true,
    zoomBy: (...args) => zooms.push(args), panBy: (...args) => { pans.push(args); return true; },
  };
  const reset = window.AtlasMapGestures.bind(stage, camera);
  function send(type, props) {
    const event = {
      type, target, isTrusted: true, button: 0, detail: 1,
      deltaMode: 0, deltaX: 0, deltaY: 0, clientX: 100, clientY: 200,
      preventDefault() { this.prevented = true; },
      stopImmediatePropagation() { this.stopped = true; },
      ...props,
    };
    listeners.get(type)(event);
    return event;
  }
  const touch = (type, id, x, y) => send(type, { pointerType: "touch", pointerId: id, clientX: x, clientY: y });
  return { send, touch, zooms, pans, camera, classes, target, reset };
}

test("trackpad pinch uses wheel units and zooms around the pointer, while normal scrolling can pass through", () => {
  const { send, camera, zooms, pans } = fixture();
  const event = send("wheel", { ctrlKey: true, deltaY: -2, deltaMode: 1 });
  assert.ok(event.prevented);
  assert.deepEqual(zooms, [[Math.exp(0.32), 100, 200]]);
  assert.ok(send("wheel", { ctrlKey: true, deltaY: 1, deltaMode: 2 }).prevented);
  assert.ok(zooms[1][0] < 1);
  assert.ok(send("wheel", { deltaX: 4, deltaY: -8 }).prevented);
  assert.deepEqual(pans, [[-4, 8]]);
  camera.panBy = () => false;
  assert.ok(!send("wheel", { deltaY: 8 }).prevented);
  camera.canPan = () => false;
  assert.ok(!send("wheel", { deltaY: 8 }).prevented);
  assert.ok(!send("wheel", { ctrlKey: true, target: { closest: () => true } }).prevented);
  camera.enabled = () => false;
  assert.ok(!send("wheel", { ctrlKey: true }).prevented);
});

test("WebKit cumulative gesture scale does not compound or double count wheel events", () => {
  const { send, zooms } = fixture();
  assert.ok(send("gesturestart", { scale: 1 }).prevented);
  send("gesturechange", { scale: 1.25 });
  send("wheel", { deltaY: -4, ctrlKey: true });
  send("gesturechange", { scale: 1.5, clientX: 0, clientY: 0 });
  send("gestureend", { scale: 1.5 });
  assert.deepEqual(zooms, [[1.25, 100, 200], [1.5 / 1.25]]);
  send("gesturechange", { scale: 2 });
  assert.equal(zooms.length, 2);
  send("gesturestart", { scale: 1 });
  send("gesturechange", { scale: 0.9 });
  assert.equal(zooms.at(-1)[0], 0.9);
});

test("touch pinch translates a moving midpoint and consumes the click after release", () => {
  const { touch, send, zooms, pans, target } = fixture();
  touch("pointerdown", 1, 50, 100);
  touch("pointerdown", 2, 150, 100);
  send("gesturestart", { scale: 1 });
  send("gesturechange", { scale: 1.5 });
  touch("pointermove", 2, 200, 100);
  assert.deepEqual(zooms, [[1.5, 100, 100]]);
  assert.deepEqual(pans, [[25, 0]]);
  assert.equal(target.captured, 2);
  send("gestureend");
  touch("pointerup", 2, 200, 100);
  touch("pointermove", 1, 60, 110);
  assert.deepEqual(pans.at(-1), [10, 10]);
  touch("pointerup", 1, 60, 110);
  assert.ok(send("click").stopped);
  assert.ok(!send("click", { detail: 0 }).stopped);
  touch("pointerdown", 3, 70, 110);
  touch("pointerup", 3, 70, 110);
  assert.ok(!send("click").stopped);
});

test("drag preserves small taps, consumes drag clicks, and releases state on interruption", () => {
  const { send, pans, classes, reset } = fixture();
  const mouse = (type, x) => send(type, { pointerId: 1, pointerType: "mouse", clientX: x });
  mouse("pointerdown", 100);
  mouse("pointermove", 102);
  mouse("pointerup", 102);
  assert.ok(!send("click").stopped);
  assert.equal(pans.length, 0);
  mouse("pointerdown", 100);
  mouse("pointermove", 120);
  assert.deepEqual(pans, [[20, 0]]);
  assert.ok(classes.has("is-panning"));
  mouse("pointercancel", 120);
  assert.ok(!classes.has("is-panning"));
  assert.ok(send("click").stopped);
  mouse("pointermove", 130);
  assert.equal(pans.length, 1);
  mouse("pointerdown", 110);
  reset();
  mouse("pointermove", 117);
  assert.equal(pans.length, 1);
});
