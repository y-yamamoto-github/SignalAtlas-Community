"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const { runInNewContext } = require("node:vm");

globalThis.window = {};
require("../static/storage.js");
require("../static/radio-change.js");
require("../static/radio-charts.js");
require("../static/table-sort.js");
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

function monitor(inventoryRoot) {
  const elements = new Map(inventoryRoot ? [["ssid-inventory", inventoryRoot]] : []);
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
    window: { AtlasRadioChange: window.AtlasRadioChange, addEventListener() {} },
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
        if (inventoryRoot) window.AtlasCharts.renderInventory(root, scan, options);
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

// DOM operations used by the inventory and channel summaries. A zero-width
// viewport skips the SVG layout, as it would in a hidden graph window.
class InventoryElement {
  constructor(tag) {
    this.tag = tag;
  }
  children = [];
  clientWidth = 0;
  dataset = {};
  style = { setProperty() {} };
  textContent = "";
  value = "";
  append(...children) { this.children.push(...children); }
  add(option) { this.append(option); }
  replaceChildren(...children) { this.children = children; }
  setAttribute(name, value) { this[name] = value; }
  removeAttribute(name) { delete this[name]; }
  addEventListener(name, fn) { this["on" + name] = fn; }
  focus() { document.activeElement = this; }
  find(test) {
    if (test(this)) return this;
    for (const child of this.children) {
      const result = child.find(test);
      if (result) return result;
    }
  }
  contains(target) { return !!this.find(node => node === target); }
  matches(selector) {
    return selector.split(", ").some(part => part.startsWith(".")
      ? this.className?.split(" ").includes(part.slice(1))
      : this.tag === part);
  }
  querySelector(selector) { return this.find(node => node.matches(selector)); }
  querySelectorAll(selector) {
    return this.children.flatMap(child =>
      (child.matches(selector) ? [child] : []).concat(child.querySelectorAll(selector)));
  }
}

test("inventory filters compose across scans, preserve sorting, and leave both graphs complete", async (t) => {
  globalThis.document = { createElement: tag => new InventoryElement(tag) };
  t.after(() => { delete globalThis.document; });
  const root = new InventoryElement("div");
  const m = monitor(root);
  const weak = { ...station("a1"), ssid: "Lab 2", rssi: -75 };
  const strong = { ...station("b2"), ssid: "LAB 10", rssi: -40 };
  const otherBand = { ...station("c3"), ssid: "Lab guest", band: "2.4", channel: 1, centerMHz: 2412 };
  const previous = { ...station("d4"), ssid: "Lab old" };
  const anonymous = { ...station("e5"), ssid: "　", bssid: "02:00:00:00:00:00" };
  async function capture(index, networks) {
    m.element("radio-scan").onclick();
    await m.complete(frame(index, networks));
  }
  await capture(1, [weak, strong, previous, { ...anonymous, bssid: null }]);
  await capture(2, [{ ...strong, rssi: -45 }, { ...weak, rssi: -65 }, otherBand, anonymous]);

  const search = root.querySelector(".rc-inventory-search");
  const band = root.querySelector(".rc-inventory-band");
  const status = root.querySelector(".rc-inventory-status");
  const clear = root.querySelector(".rc-inventory-clear");
  const count = root.querySelector(".rc-inventory-count");
  const addresses = () => root.querySelector("tbody").children.map(row => row.querySelector(".rc-cell-bssid").textContent);
  function change(control, value) {
    control.value = value;
    const event = control === search ? "oninput" : "onchange";
    control[event]({ target: control });
  }
  assert.match(count.textContent, /今回検出 4 件.*履歴のみ 1 件.*表示 5 \/ 5 件/);
  change(search, "lAb");
  change(band, "5");
  change(status, "current");
  assert.deepEqual(addresses(), [strong.bssid, weak.bssid]);
  const changes = () => root.querySelector("tbody").children.map(row => row.querySelector(".rc-cell-delta").textContent);
  assert.deepEqual(changes(), ["−5 dB", "+10 dB"]);
  const changeHeading = root.find(node => node.dataset.sortKey === "rssiChange");
  changeHeading.onclick();
  assert.deepEqual(addresses(), [strong.bssid, weak.bssid]);
  changeHeading.onclick();
  assert.deepEqual(addresses(), [weak.bssid, strong.bssid]);
  change(status, "previous");
  assert.deepEqual(addresses(), [previous.bssid]);
  assert.deepEqual(changes(), ["比較不可"]);
  assert.match(count.textContent, /今回検出 4 件.*履歴のみ 1 件.*表示 1 \/ 5 件/);
  change(status, "current");
  assert.deepEqual(addresses(), [weak.bssid, strong.bssid]);
  change(search, "02-24-13-45-00-B2");
  assert.deepEqual(addresses(), [strong.bssid]);
  change(search, "0224134500A1");
  assert.deepEqual(addresses(), [weak.bssid]);
  change(search, "02:00:00:00:00:00");
  assert.deepEqual(addresses(), []);
  assert.equal(root.querySelector(".rc-empty").hidden, false);
  assert.match(count.textContent, /表示 0 \/ 5 件/);
  change(search, "未取得");
  assert.match(addresses()[0], /未取得/);
  assert.equal(addresses().length, 1);

  const graphBssids = kind => Array.from(m.commands.model(kind).scan.networks, n => n.bssid);
  const expected = [strong.bssid, weak.bssid, otherBand.bssid, anonymous.bssid];
  assert.deepEqual(graphBssids("channel"), expected);
  assert.deepEqual(graphBssids("signal"), expected);
  assert.equal(m.commands.model("signal").history.length, 2);

  search.focus();
  await capture(3, [weak]);
  assert.equal(root.querySelector(".rc-inventory-search"), search);
  assert.equal(document.activeElement, search);
  assert.equal(search.value, "未取得");
  assert.deepEqual(addresses(), []);
  assert.match(count.textContent, /今回検出 1 件.*履歴のみ 3 件.*表示 0 \/ 4 件/);
  clear.onclick();
  assert.equal(search.value, "");
  assert.equal(band.value, "all");
  assert.equal(status.value, "all");
  assert.deepEqual(addresses().sort(), [weak.bssid, strong.bssid, otherBand.bssid, previous.bssid]);
  change(search, "Lab old");
  change(status, "previous");
  m.panel.update({ id: "new-survey", name: "別調査", demo: true, points: [], radioScans: [] });
  assert.equal(search.value, "");
  assert.equal(status.value, "all");
  assert.deepEqual(addresses(), []);
  assert.match(root.querySelector(".rc-empty").textContent, /周辺をスキャン/);
  await capture(4, []);
  assert.match(count.textContent, /今回検出 0 件.*履歴のみ 0 件.*表示 0 \/ 0 件/);
  assert.match(root.querySelector(".rc-empty").textContent, /検出されませんでした/);
});

test("channel overlap counts and recommendation use current APs even when the inventory hides them", async (t) => {
  globalThis.document = { createElement: tag => new InventoryElement(tag) };
  globalThis.Option = class extends InventoryElement {
    constructor(text, value) { super("option"); this.textContent = text; this.value = value; }
  };
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  t.after(() => { delete globalThis.document; delete globalThis.Option; delete globalThis.ResizeObserver; });
  const root = new InventoryElement("div"), graph = new InventoryElement("div");
  const m = monitor(root);
  const office = (suffix, channel, rssi) => ({
    ...station(suffix), ssid: "Office", band: "2.4", channel, rssi, centerMHz: 2407 + 5 * channel,
  });
  const main = office("01", 1, -45), peer = office("02", 8, -50), missing = office("03", 11, -30);
  m.element("radio-scan").onclick();
  await m.complete(frame(1, [main, missing]));
  m.element("radio-scan").onclick();
  await m.complete(frame(2, [main, peer, station("04")]));
  const inventoryAddresses = () => root.querySelectorAll(".rc-cell-bssid").map(cell => cell.textContent);
  assert.ok(inventoryAddresses().includes(missing.bssid));

  function channelSummary() {
    window.AtlasCharts.renderWindow(graph, "channel", m.commands.model("channel"), { band: "2.4", selectedChannel: 9 });
    return {
      counts: Object.fromEntries(graph.querySelector(".rc-counts").children.map(metric =>
        [metric.querySelector("span").textContent, Number(metric.querySelector("strong").textContent)])),
      recommendation: graph.querySelector(".rc-rec-value").textContent,
      breakdown: graph.querySelector(".rc-network-key").querySelectorAll("input").map(input => input.value),
    };
  }
  // At ch 9 only the current peer on ch 8 overlaps. Among 1/6/11, ch 11
  // overlaps the peer least while avoiding the main AP. The cached ch 11 AP
  // would change the recommendation, as would ignoring the current peer.
  const expected = {
    counts: { "同じ主ch": 0, "別主chで重複": 1, "範囲不明": 0 },
    recommendation: "ch 11",
    breakdown: [main, peer].map(n => "bssid:2.4:" + n.bssid),
  };
  assert.deepEqual(channelSummary(), expected);
  const search = root.querySelector(".rc-inventory-search");
  search.value = main.bssid;
  search.oninput({ target: search });
  assert.deepEqual(inventoryAddresses(), [main.bssid]);
  assert.deepEqual(channelSummary(), expected);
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
