"use strict";

const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const { runInNewContext } = require("node:vm");

const app = readFileSync(require.resolve("../static/app.js"), "utf8");
const sorting = readFileSync(require.resolve("../static/table-sort.js"), "utf8");

// Only the DOM operations reached by startup, the log and the point-detail dialog.
class Element {
  children = [];
  dataset = {};
  style = {};
  classList = { toggle() {}, add() {} };
  addEventListener() {}
  focus() {}
  setAttribute() {}
  removeAttribute() {}
  querySelectorAll() { return []; }
  after() {}
  showModal() { this.open = true; }
  close() { this.open = false; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
}

async function openSurvey(showPointDialog = true, logPoints) {
  const elements = new Map();
  const get = (id) => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const point = (name, x) => ({
    name, x, y: 0.5, rssi: -53, source: "manual", ssid: null, bssid: null,
    time: "2026-01-01T10:00:00Z",
  });
  let stored = {
    id: "survey", name: "Survey", revision: 1, plan: null, demo: false,
    points: logPoints || [point("Keep", 0.1), point("Remove", 0.3)], radioScans: [],
  };
  let saveScan;
  let resume;
  let started;
  const releaseFirst = new Promise((resolve) => { resume = resolve; });
  const firstSaving = new Promise((resolve) => { started = resolve; });
  let first = true;
  const context = {
    document: {
      getElementById: get,
      createElement(tag) {
        if (tag === "canvas") {
          return { toDataURL() {
            assert.equal(this.width, 1500);
            assert.equal(this.height, 800);
            return "data:image/png;base64,";
          } };
        }
        return new Element();
      },
      createTextNode: String,
      createDocumentFragment: () => new Element(),
      querySelector: () => get("map-card"),
      querySelectorAll: () => [], addEventListener() {}, body: new Element(),
    },
    window: { addEventListener() {}, scrollTo() {} }, location: { hash: "" },
    ResizeObserver: class { observe() {} }, Option: Element, Image: Element,
    setTimeout() {}, clearTimeout() {}, icon: () => "", SurveyMap: { colorForRssi() {} },
    AtlasMetrics: { populateDemo() {} },
    AtlasMapCamera: { create: () => ({
      scale: 1, clear() {}, enabled: () => false, canPan: () => false,
    }) },
    AtlasMapGestures: { bind: () => () => {} },
    AtlasMapView: { create: () => ({update() {},options: () => ({mapMetric:{ rows:[], scale:{type:"numeric"},unit:"dBm",label:"信号レベル" }}),label: () => "信号レベル",describePoint: () => "−53 dBm"}) },
    AtlasRadioPanel: {
      demoScans: () => [],
      create(options) {
        saveScan = options.saveScan;
        return { setVisible() {}, update() {}, forgetProject() {} };
      },
    },
    AtlasStore: {
      listProjects: async () => [structuredClone(stored)],
      getActive: async () => stored.id,
      scanPlaceKey: (place) => place?.name || "",
      async saveProject(next) {
        if (first) {
          first = false;
          started();
          await releaseFirst;
        }
        if (stored.revision !== next.revision) throw new Error("stale revision");
        next.revision++;
        stored = structuredClone(next);
      },
      async deleteProject(current) {
        if (stored.revision !== current.revision) throw new Error("stale revision");
        stored = null;
      },
    },
  };
  runInNewContext(sorting, context);
  runInNewContext(app, context);
  await new Promise((resolve) => setImmediate(resolve));
  if (showPointDialog) {
    get("point-list").children[0].onclick();
    get("detail-actions").children[0].onclick();
  }
  const scan = { scannedAt: "2026-01-01T10:01:00Z", place: null, networks: [] };
  return {
    firstSaving, resume, scan,
    scanNow: () => saveScan(stored.id, scan),
    deletePoint: () => get("remove").onclick(),
    deleteSurvey: () => {
      get("delete-survey").onclick();
      return get("confirm-survey-delete").onclick();
    },
    empty: () => !get("empty-survey").hidden && get("map-view").hidden,
    stored: () => stored,
    get,
  };
}

test("log headings sort measurements without changing which saved point a row opens", async () => {
  const points = [
    { name: "地点2", rssi: -60, source: "manual", ssid: "WiFi2", time: "2026-01-01T10:00:00+09:00" },
    { name: "地点10", rssi: -40, source: "scan", ssid: "WiFi10", time: "2026-01-01T05:00:00Z" },
    { name: "入口", rssi: null, source: "site", ssid: null, time: "2026-01-02T07:00:00Z" },
  ].map((point, index) => ({ ...point, bssid: null, x: index / 3, y: 0.5 }));
  const { get } = await openSurvey(false, points);
  get("tab-log").onclick();
  const headers = get("log-headings").children.map((th) => th.children[0]);
  const click = (column) => headers.find((button) => button.dataset.sortKey === column).onclick();
  const rowButtons = () => get("log-body").children[0].children.map((row) => row.children[0].children[0]);
  const indices = () => rowButtons().map((button) => Number(button.textContent.slice(0, 2)));
  assert.equal(headers.length, 5);
  assert.deepEqual(indices(), [3, 2, 1]);

  click("time");
  assert.deepEqual(indices(), [1, 2, 3]);
  click("time");
  assert.deepEqual(indices(), [3, 2, 1]);
  click("ssid");
  assert.deepEqual(indices(), [1, 2, 3]);
  click("ssid");
  assert.deepEqual(indices(), [2, 1, 3]);
  click("rssi");
  assert.deepEqual(indices(), [1, 2, 3]);
  click("rssi");
  assert.deepEqual(indices(), [2, 1, 3]);
  click("name");
  assert.ok(indices().indexOf(1) < indices().indexOf(2));
  click("source");
  const labels = { manual: "手入力", scan: "周辺スキャン（最強AP）", site: "地点の記録（RSSIなし）" };
  const ordered = [1, 2, 3].sort((a, b) =>
    labels[points[a - 1].source].localeCompare(labels[points[b - 1].source], "ja"));
  assert.deepEqual(indices(), ordered);
  get("tab-map").onclick();
  get("tab-log").onclick();
  assert.deepEqual(indices(), ordered);
  rowButtons()[0].onclick();
  assert.equal(get("dialog-title").textContent, points[ordered[0] - 1].name);
});

test("deletes a survey after its in-flight scan save and enters the empty state", async () => {
  const survey = await openSurvey(false);
  const scan = survey.scanNow();
  await survey.firstSaving;
  const deletion = survey.deleteSurvey();
  survey.resume();
  await Promise.all([scan, deletion]);
  assert.equal(survey.stored(), null);
  assert.equal(survey.empty(), true);
});

for (const first of ["scan", "point"]) {
  test(`retains the point deletion and radio scan when the ${first} save starts first`, async () => {
    const survey = await openSurvey();
    const [beginFirst, beginSecond] = first === "scan"
      ? [survey.scanNow, survey.deletePoint]
      : [survey.deletePoint, survey.scanNow];
    const one = beginFirst();
    await survey.firstSaving;
    const two = beginSecond();
    survey.resume();
    await Promise.all([one, two]);
    const project = survey.stored();
    assert.deepEqual(project.points.map((p) => p.name), ["Keep"]);
    assert.deepEqual(project.radioScans, [survey.scan]);
    assert.equal(project.revision, 3);
  });
}
