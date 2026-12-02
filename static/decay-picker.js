(() => {
  "use strict";

  let structure;
  let groups = [];
  let onSelectionChange;

  function addCheckbox(label, deviceId, ids) {
    const input = document.createElement("input");
    input.type = "checkbox";
    input.dataset.apId = deviceId;
    input.addEventListener("change", () => onSelectionChange(deviceId, ids, input.checked));
    label.append(input);
    return input;
  }

  function deviceGroup(ap) {
    const element = document.createElement("div");
    const masterLabel = document.createElement("label");
    const antennas = ap.antennas || [];
    const ids = antennas.length ? antennas.map((antenna) => antenna.id) : [null];
    const master = addCheckbox(masterLabel, ap.id, ids);
    const kind = ap.kind === "repeater" ? "中継器" : "AP";
    const title = document.createElement("span");
    title.className = "decay-device-name";
    title.textContent = ap.name === ap.bssid ? kind : kind + "　" + ap.name;
    const address = document.createElement("span");
    address.className = "decay-device-address";
    address.textContent = ap.bssid;
    const unavailable = document.createElement("span");
    unavailable.className = "decay-unavailable";
    unavailable.textContent = "推定なし";
    address.append(unavailable);
    title.append(address);
    masterLabel.append(title);
    element.append(masterLabel);

    const children = [];
    if (antennas.length) {
      const owner = [kind, ap.name === ap.bssid ? "" : ap.name, ap.bssid].filter(Boolean).join(" ");
      const action = document.createElement("span");
      action.className = "visually-hidden";
      action.textContent = "の延長アンテナをすべて表示";
      masterLabel.append(action);
      const ends = document.createElement("div");
      ends.className = "decay-antennas";
      ends.setAttribute("role", "group");
      ends.setAttribute("aria-label", owner + " の延長アンテナ");
      for (const [index, antenna] of antennas.entries()) {
        const label = document.createElement("label");
        const input = addCheckbox(label, ap.id, [antenna.id]);
        input.dataset.antennaId = antenna.id;
        label.append("延長アンテナ A" + (index + 1));
        ends.append(label);
        children.push(input);
      }
      element.append(ends);
    }
    return { element, deviceId: ap.id, ids, master, children, unavailable };
  }

  function render({ devices, isVisible, onChange, estimatedDeviceIds }) {
    onSelectionChange = onChange;
    // Keep the same controls when a checkbox changes so keyboard focus and
    // the scroll position in long lists stay where the user left them.
    const next = JSON.stringify(devices.map((ap) =>
      [ap.id, ap.kind, ap.name, ap.bssid, ap.antennas?.map((antenna) => antenna.id)]));
    if (structure !== next) {
      groups = devices.map(deviceGroup);
      document.getElementById("decay-picker-list").replaceChildren(...groups.map((group) => group.element));
      structure = next;
    }
    let visible = 0;
    let total = 0;
    for (const { deviceId, ids, master, children, unavailable } of groups) {
      unavailable.hidden = !estimatedDeviceIds || estimatedDeviceIds.has(deviceId);
      let selected = 0;
      for (const [index, id] of ids.entries()) {
        const checked = isVisible(deviceId, id);
        if (children[index]) children[index].checked = checked;
        if (checked) selected++;
      }
      master.checked = selected === ids.length;
      master.indeterminate = selected > 0 && selected < ids.length;
      visible += selected;
      total += ids.length;
    }
    document.getElementById("decay-picker-count").textContent = visible + " / " + total + " 件";
  }

  window.AtlasDecayPicker = Object.freeze({ render });
})();
