"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
globalThis.window = {};
require("../static/signal-timeline.js");
const { create, visibleSamples } = window.AtlasSignalTimeline;

test("live tracking puts the latest scan at the right edge of a fixed time window", () => {
  assert.equal(create([], 600), null);
  const first = create([100_000], 600);
  assert.deepEqual([first.start, first.end], [70_000, 100_000]);
  assert.equal(first.maxScroll, 0);
  assert.equal(first.fromScroll(0), first.start);
  const next = create([100_000, 105_000], 600);
  assert.equal(next.span, first.span);
  assert.deepEqual([next.start, next.end], [75_000, 105_000]);
});

test("scrolling covers elapsed time including gaps and clamps to retained history", () => {
  const axis = create([100_000, 160_000, 160_750], 640);
  assert.deepEqual([axis.minStart, axis.maxStart], [100_000, 130_750]);
  assert.equal(axis.contentWidth, 1296);
  assert.equal(axis.maxScroll, axis.contentWidth - 640);
  assert.equal(axis.toScroll(115_375), axis.maxScroll / 2);
  assert.equal(axis.fromScroll(axis.maxScroll / 2), 115_375);
  assert.equal(axis.fromScroll(-10), axis.minStart);
  assert.equal(axis.fromScroll(axis.maxScroll + 10), axis.maxStart);
  assert.equal(axis.toScroll(axis.minStart - 10_000), 0);
  assert.equal(axis.toScroll(axis.maxStart + 10_000), axis.maxScroll);
});

test("pausing on the first scan holds the same interval until its observations expire", () => {
  const live = create([100_000], 750);
  const paused = create([100_000, 105_000], 750, live.start);
  assert.equal(paused.start, live.start);
  assert.equal(paused.end, live.end);
  assert.equal(paused.maxScroll, 125);
  const expired = create([105_000, 143_000], 750, paused.start);
  assert.equal(expired.start, 105_000);
  assert.equal(create([105_000, 143_000], 750).start, 113_000);
});

test("timestamp anchor survives window resizing and long gaps without huge layout widths", () => {
  const t0 = Date.UTC(2026, 0, 1);
  const month = 31 * 24 * 60 * 60 * 1000;
  const checkpoint = t0 + month / 2;
  for (const width of [320, 1200]) {
    const axis = create([t0, t0 + month], width, checkpoint);
    assert.equal(axis.start, checkpoint);
    assert.equal(axis.contentWidth, 1_000_000);
    assert.equal(axis.end - axis.start, 30_000);
    assert.ok(Math.abs(axis.fromScroll(axis.toScroll(checkpoint)) - checkpoint) < 1);
    assert.equal(axis.fromScroll(axis.maxScroll), t0 + month - 30_000);
  }
});

test("clip only crossing segments, keeping actual readings at either boundary", () => {
  const items = [
    { index: 0, time: 0, rssi: -60 },
    { index: 1, time: 50, rssi: -70 },
    { index: 2, time: 100, rssi: -90 },
  ];
  const clipped = visibleSamples(items, 25, 75);
  assert.deepEqual(clipped[0], { index: 0, time: 25, rssi: -65 });
  assert.equal(clipped[1], items[1]);
  assert.deepEqual(clipped[2], { index: 2, time: 75, rssi: -80 });
  const exact = visibleSamples(items, 50, 100);
  assert.equal(exact.length, 2);
  assert.equal(exact[0], items[1]);
  assert.equal(exact[1], items[2]);
});

test("a long consecutive segment crosses both boundaries, but missed scans leave a gap", () => {
  const year = 365 * 24 * 60 * 60 * 1000;
  const left = { index: 1, time: 0, rssi: -90 };
  const right = { index: 2, time: year, rssi: -50 };
  const clipped = visibleSamples([left, right], year / 4, year * 0.75);
  assert.deepEqual(clipped, [
    { index: 1, time: year / 4, rssi: -80 },
    { index: 2, time: year * 0.75, rssi: -60 },
  ]);
  const missed = [left, { ...right, index: 3 }];
  assert.deepEqual(visibleSamples(missed, 1, year - 1), []);
  assert.deepEqual(visibleSamples(missed, 1, year), [missed[1]]);
  assert.deepEqual(visibleSamples(missed, 0, year - 1), [left]);
  assert.deepEqual(visibleSamples(missed, year + 1, year + 10), []);
});
