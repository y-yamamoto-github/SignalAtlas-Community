"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const { runInNewContext } = require("node:vm");

globalThis.window = {};
require("../static/storage.js");
require("../static/radio-charts.js");
const panelSource = readFileSync(
  require.resolve("../static/radio-panel.js"),
  "utf8",
);
const station = (suffix) => ({
  ssid: "調査室 / ゲスト",
  bssid: "02:24:13:45:00:" + suffix,
  band: "5",
  rssi: -55,
  channel: 36,
  widthMHz: 20,
  centerMHz: 5180,
});
const frame = (index, networks) => ({
  ok: true,
  scannedAt: "2026-05-15T00:00:0" + index + ".000Z",
  networks,
});

function monitor() {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id))
      elements.set(id, {
        dataset: {},
        querySelector() {
          return element(id + "-span");
        },
        replaceChildren() {},
        setAttribute(name, value) {
          this[name] = value;
        },
      });
    return elements.get(id);
  }
  let commands, inventory;
  const timers = new Map(),
    requests = [],
    storage = new Map();
  let nextTimer = 0;
  const env = {
    window: { addEventListener() {} },
    document: { getElementById: element, querySelectorAll: () => [] },
    location: { protocol: "signalatlas:" },
    Option: class {},
    AbortController,
    Intl,
    Date,
    AtlasStore: window.AtlasStore,
    AtlasCharts: {
      networkKey: window.AtlasCharts.networkKey,
      renderInventory(root, scan, options) {
        inventory = { scan, ...options };
      },
    },
    AtlasGraphHost: {
      create(host) {
        commands = host;
        return { open() {}, sync() {} };
      },
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    setTimeout(fn, ms) {
      const id = ++nextTimer;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    fetch(url, { signal }) {
      return new Promise((resolve) =>
        requests.push({
          url,
          signal,
          finish: (value) => resolve({ json: async () => value }),
        }),
      );
    },
  };
  runInNewContext(panelSource, env);
  const panel = env.window.AtlasRadioPanel.create({});
  panel.update({
    id: "fixture",
    name: "検証",
    demo: true,
    points: [],
    radioScans: [],
  });
  async function complete(value) {
    requests.at(-1).finish(value);
    await new Promise((resolve) => setImmediate(resolve));
  }
  function tick() {
    assert.equal(timers.size, 1);
    const [id, { fn }] = timers.entries().next().value;
    timers.delete(id);
    fn();
  }
  return {
    commands,
    panel,
    element,
    requests,
    timers,
    tick,
    complete,
    inventory: () => inventory,
  };
}

test("one real-time session drives the list and both graphs, without overlapping scans", async () => {
  const m = monitor();
  const button = m.element("radio-tracking");
  button.onclick();
  assert.equal(m.requests[0].url, "/api/scan?identify=1");
  assert.equal(m.timers.size, 0);
  m.commands.command("channel", "rescan");
  assert.equal(m.requests.length, 1);
  await m.complete(frame(1, [station("01"), station("02")]));
  assert.equal(m.commands.model("signal").scan.networks.length, 2);
  assert.equal(m.commands.model("channel").scan.networks.length, 2);
  assert.equal(m.inventory().onSelection, undefined);
  // Closing graph windows does not shut down the inventory's live monitor.
  m.commands.closed("signal");
  m.commands.closed("channel");
  m.element("scan-interval").onchange({ target: { value: "2" } });
  assert.equal(m.timers.size, 1);
  assert.ok(Array.from(m.timers.values())[0].ms <= 2000);
  m.tick();
  assert.equal(m.requests.at(-1).url, "/api/scan");
  await m.complete(frame(2, [station("03")]));
  assert.equal(m.commands.model("channel").scan.networks.length, 1);
  assert.equal(m.commands.model("signal").history.length, 2);
  assert.equal(m.inventory().scan.networks.filter((n) => n.absent).length, 2);
  m.tick();
  await m.complete(frame(3, [station("04")]));
  assert.equal(m.commands.model("channel").scan.networks[0].bssid, station("04").bssid);
  assert.equal(m.commands.model("signal").history.length, 3);
  assert.equal(m.inventory().scan.networks.length, 4);
  m.commands.command("channel", "toggleTracking");
  assert.equal(m.timers.size, 0);
  assert.equal(button["aria-pressed"], "false");
});

test("stopping during a scan prevents another and permission guidance keeps anonymous readings usable", async () => {
  const m = monitor();
  m.commands.command("signal", "toggleTracking");
  m.element("radio-tracking").onclick();
  await m.complete({
    ...frame(1, [{ ...station("01"), ssid: null, bssid: null }]),
    locationStatus: "denied",
    notice: "位置情報の利用を許可してください。",
  });
  assert.equal(m.timers.size, 0);
  assert.equal(m.element("location-settings").hidden, false);
  assert.equal(m.inventory().scan.networks[0].ssidStatus, "permission");
  assert.equal(m.inventory().scan.networks[0].ssid, null);
  m.element("scan-identify").onclick();
  await m.complete({
    ...frame(2, [station("02")]),
    locationStatus: "authorized",
  });
  assert.equal(m.element("ssid-access").hidden, true);
  assert.equal(m.inventory().scan.networks[0].ssid, "調査室 / ゲスト");
});

test("breakdowns migrate the old signal selection and remember separate choices for each graph and place", () => {
  const source = readFileSync(require.resolve("../static/graph-window.js"), "utf8");
  const storage = new Map();
  function openGraph(kind) {
    const elements = new Map();
    let controls;
    const env = {
      window: {},
      document: {
        getElementById(id) {
          if (!elements.has(id)) elements.set(id, { dataset: {}, setAttribute() {} });
          return elements.get(id);
        },
      },
      location: { protocol: "signalatlas:", hash: "#" + kind },
      localStorage: {
        getItem: (key) => storage.get(key) ?? null,
        setItem: (key, value) => storage.set(key, value),
      },
      AtlasCharts: {
        networkKey: window.AtlasCharts.networkKey,
        renderWindow(root, view, model, options) { controls = options; },
      },
    };
    runInNewContext(source, env);
    return { receive: env.window.AtlasGraphWindow.receive, controls: () => controls };
  }
  const first = frame(1, [station("01"), station("02")]);
  const keys = first.networks.map((n, i) => window.AtlasCharts.networkKey(n, i, first.scannedAt));
  const contextId = JSON.stringify(["fixture", "current"]);
  const model = { scan: first, contextId };
  storage.set("atlas-selection:" + contextId, JSON.stringify([keys[0]]));
  const signal = openGraph("signal");
  const channel = openGraph("channel");
  signal.receive({ ...model, scan: null });
  signal.receive(model);
  channel.receive(model);
  assert.deepEqual([...signal.controls().hiddenKeys], [keys[1]]);
  assert.equal(channel.controls().hiddenKeys.size, 0);

  channel.controls().onSetSeriesVisibility(keys, false);
  channel.controls().onToggleSeries(keys[1], true);
  assert.deepEqual([...channel.controls().hiddenKeys], [keys[0]]);
  assert.deepEqual([...signal.controls().hiddenKeys], [keys[1]]);

  const reopened = openGraph("channel");
  reopened.receive({ ...model, scan: frame(2, [station("03"), station("01")]) });
  assert.deepEqual([...reopened.controls().hiddenKeys], [keys[0]]);
  reopened.receive({ ...model, contextId: JSON.stringify(["fixture", "next"]) });
  assert.equal(reopened.controls().hiddenKeys.size, 0);
});
