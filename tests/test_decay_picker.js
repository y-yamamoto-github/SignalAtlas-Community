"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");

class Element {
  children = [];
  dataset = {};
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  addEventListener(name, callback) { this["on" + name] = callback; }
  setAttribute() {}
  select(checked) {
    this.checked = checked;
    this.onchange();
  }
}

function find(node, predicate) {
  if (!(node instanceof Element)) return;
  if (predicate(node)) return node;
  for (const child of node.children) {
    const found = find(child, predicate);
    if (found) return found;
  }
}

test("checkboxes keep endpoints scoped to their device and reflect partial selection", () => {
  const list = new Element(), count = new Element();
  globalThis.document = {
    createElement: () => new Element(),
    getElementById: (id) => id === "decay-picker-list" ? list : count,
  };
  globalThis.window = {};
  require("../static/decay-picker.js");
  const devices = [
    { id: "ap", name: "入口", bssid: "aa:00:00:00:00:01" },
    { id: "relay", kind: "repeater", name: "廊下", bssid: "aa:00:00:00:00:02", antennas: [{ id: "a" }, { id: "b" }] },
    { id: "other", name: "廊下", bssid: "aa:00:00:00:00:03", antennas: [{ id: "a" }] },
  ];
  const hidden = new Set();
  const estimatedDeviceIds = new Set(["ap", "relay"]);
  const key = (device, end) => JSON.stringify([device, end]);
  function render() {
    window.AtlasDecayPicker.render({
      devices, estimatedDeviceIds,
      isVisible: (device, end) => !hidden.has(key(device, end)),
      onChange(device, ends, checked) {
        for (const end of ends) {
          if (checked) hidden.delete(key(device, end));
          else hidden.add(key(device, end));
        }
        render();
      },
    });
  }
  const box = (device, end) => find(list, (el) => el.dataset.apId === device && el.dataset.antennaId === end);
  render();
  assert.equal(count.textContent, "4 / 4 件");
  const relay = box("relay"), arm = box("relay", "a");
  arm.select(false);
  assert.equal(count.textContent, "3 / 4 件");
  assert.equal(relay.indeterminate, true);
  assert.equal(box("other", "a").checked, true);
  assert.equal(box("relay", "a"), arm); // Preserve the focused control.
  relay.select(true);
  assert.equal(relay.indeterminate, false);
  assert.equal(arm.checked, true);
  relay.select(false);
  assert.equal(count.textContent, "2 / 4 件");
  assert.equal(box("relay", "b").checked, false);
  box("ap").select(false);
  assert.ok(hidden.has(key("ap", null)));
  const unavailable = find(list.children[2], (el) => el.className === "decay-unavailable");
  assert.equal(unavailable.hidden, false);
  box("other", "a").select(false);
  assert.equal(count.textContent, "0 / 4 件");
  estimatedDeviceIds.add("other");
  render();
  assert.equal(unavailable.hidden, true);
});
