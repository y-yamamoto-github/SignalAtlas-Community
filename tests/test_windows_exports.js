"use strict";
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { EventEmitter, once } = require("node:events");
const { readFileSync } = require("node:fs");
const test = require("node:test");
const vm = require("node:vm");

const source = readFileSync(require.resolve("../static/exports.js"), "utf8");
const appUrl = "https://signalatlas.local/index.html";
const project = { name: "調査/本館", points: [] };

class WebView extends EventEmitter {
  addEventListener(type, fn) { this.on(type, fn); }
  removeEventListener(type, fn) { this.off(type, fn); }
  postMessage(request) { this.emit("request", request); }
  reply(data) { this.emit("message", { data }); }
}

class FileReader {
  async readAsDataURL(blob) {
    const base64 = Buffer.from(await blob.arrayBuffer()).toString("base64");
    this.result = "data:" + blob.type + ";base64," + base64;
    this.onload();
  }
}

function load(url, window, globals = {}) {
  window.AtlasStore = { makeBackup: () => JSON.stringify(project) };
  vm.runInNewContext(source, {
    window, location: new URL(url), Blob, FileReader, crypto: { randomUUID }, ...globals,
  });
  return window.AtlasExports;
}

test("Windows matches native export replies by type and request ID even when they arrive out of order", async () => {
  const host = new WebView();
  const exports = load(appUrl, { chrome: { webview: host } });

  let request = once(host, "request");
  const csv = exports.downloadCsv(project);
  const [first] = await request;
  request = once(host, "request");
  const backup = exports.downloadBackup(project);
  const [second] = await request;

  assert.equal(first.type, "saveExport");
  assert.equal(second.type, "saveExport");
  assert.notEqual(second.id, first.id);
  assert.equal(first.name, "調査_本館_測定ログ.csv");
  assert.equal(second.name, "調査_本館_調査データ.json");
  assert.ok(Buffer.from(first.base64, "base64").toString("utf8").startsWith("\ufeff測定番号,"));
  assert.deepEqual(JSON.parse(Buffer.from(second.base64, "base64")), project);
  host.reply({ type: "graphClosed", id: first.id });
  host.reply({ type: "exportResult", id: "unrelated", result: "saved" });
  assert.equal(host.listenerCount("message"), 2);

  host.reply({ type: "exportResult", id: second.id, result: "cancelled" });
  assert.equal(await backup, "cancelled");
  assert.equal(host.listenerCount("message"), 1);
  host.reply({ type: "exportResult", id: first.id, result: "saved" });
  assert.equal(await csv, "saved");
  assert.equal(host.listenerCount("message"), 0);
});

test("a failed save or unavailable Windows host rejects and removes the export listener", async () => {
  const host = new WebView();
  const exports = load(appUrl, { chrome: { webview: host } });
  const request = once(host, "request");
  const backup = exports.downloadBackup(project);
  const [{ id }] = await request;
  host.reply({ type: "exportResult", id, error: "ディスクの空きがありません" });
  await assert.rejects(backup, /ディスクの空きがありません/);
  assert.equal(host.listenerCount("message"), 0);

  host.postMessage = () => { throw new Error("WebView closed"); };
  await assert.rejects(exports.downloadBackup(project), /WebView closed/);
  assert.equal(host.listenerCount("message"), 0);
});

test("browser exports use the download link outside the Windows app and without a host", async () => {
  for (const [url, webview] of [["http://127.0.0.1:8080", new WebView()], [appUrl, undefined]]) {
    const calls = [];
    const link = { click: () => calls.push("click"), remove: () => calls.push("remove") };
    const exports = load(url, {
      chrome: { webview },
      setTimeout: (cleanup) => cleanup(),
    }, {
      document: {
        createElement: (tag) => { assert.equal(tag, "a"); return link; },
        body: { append: (element) => assert.equal(element, link) },
      },
      URL: {
        createObjectURL: (blob) => { assert.match(blob.type, /text\/csv/); return "blob:test"; },
        revokeObjectURL: (value) => calls.push("revoke " + value),
      },
    });
    await exports.downloadCsv(project);
    assert.equal(link.download, "調査_本館_測定ログ.csv");
    assert.equal(link.href, "blob:test");
    assert.deepEqual(calls, ["click", "remove", "revoke blob:test"]);
  }
});

test("the macOS custom scheme keeps its existing save-panel reply", async () => {
  const saveExport = { postMessage: async ({ name, base64 }) => {
    assert.equal(name, "調査_本館_調査データ.json");
    assert.deepEqual(JSON.parse(Buffer.from(base64, "base64")), project);
    return "saved";
  } };
  const exports = load("signalatlas://app/index.html", { webkit: { messageHandlers: { saveExport } } });
  assert.equal(await exports.downloadBackup(project), "saved");
});
