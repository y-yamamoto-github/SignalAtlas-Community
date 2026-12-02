(() => {
  "use strict";
  const titles = {
    signal: "SSID別の電波強度",
    channel: "チャンネルの重なり",
    survey: "測定地点の電波強度",
    link: "接続中Wi-Fiの電波強度",
  };
  const kind = location.hash.slice(1);
  const native = location.protocol === "signalatlas:";
  const $ = (id) => document.getElementById(id);
  document.title = (titles[kind] || "グラフ") + " · Signal Atlas";
  let state = null,
    band = "2.4",
    channel = null,
    targetRadio = null,
    hiddenKeys = new Set(),
    legacySelection = null,
    pinnedKey = null;
  const error = (msg) => {
    $("graph-error").textContent = msg;
    $("graph-error").hidden = !msg;
  };
  function send(action, value) {
    if (native) {
      const body = value === undefined ? { action } : { action, value };
      window.webkit.messageHandlers.graphCommand
        .postMessage(body)
        .catch((e) => error(e.message || String(e)));
    } else if (window.opener && !window.opener.closed) {
      if (location.origin === "https://signalatlas.local" &&
          (action === "focusInventory" || action === "selectPoint")) {
        window.chrome?.webview?.postMessage({ type: "focusMain" });
      }
      window.opener.postMessage(
        { type: "atlas-command", kind, action, value },
        location.origin,
      );
    } else error("メイン画面のSSID一覧から、グラフをもう一度開いてください。");
  }
  const usesBreakdown = kind === "signal" || kind === "channel";
  function preferenceKey() {
    return "atlas-selection:" + state.contextId;
  }
  function saveVisibility() {
    try {
      localStorage.setItem(preferenceKey() + ":" + kind, JSON.stringify([...hiddenKeys]));
    } catch {
      // Keep the window interactive when storage is unavailable.
    }
  }
  function visitObservations(visit) {
    for (const scan of [...(state.history || []), state.scan]) {
      scan?.networks.forEach((network, index) =>
        visit(AtlasCharts.networkKey(network, index, scan.scannedAt)),
      );
    }
  }
  function loadVisibility() {
    hiddenKeys = new Set();
    legacySelection = null;
    try {
      const stored = JSON.parse(localStorage.getItem(preferenceKey() + ":" + kind));
      if (Array.isArray(stored)) {
        hiddenKeys = new Set(stored.filter((key) => typeof key === "string"));
      } else if (kind === "signal") {
        // Earlier versions stored the signal graph's visible rows in the inventory.
        const prior = JSON.parse(localStorage.getItem(preferenceKey()));
        if (Array.isArray(prior)) legacySelection = new Set(prior);
      }
    } catch {
      // Default to showing observed networks when preferences cannot be read.
    }
  }
  function pruneObservations() {
    const stale = new Set([...hiddenKeys].filter((key) => key.startsWith("observation:")));
    if (!stale.size) return;
    visitObservations((key) => stale.delete(key));
    if (!stale.size) return;
    for (const key of stale) hiddenKeys.delete(key);
    saveVisibility();
  }
  function setSeriesVisibility(keys, visible) {
    for (const key of keys) {
      if (visible) hiddenKeys.delete(key);
      else hiddenKeys.add(key);
    }
    if (hiddenKeys.has(pinnedKey)) pinnedKey = null;
    saveVisibility();
    render();
  }
  function render() {
    if (!state) return;
    if (state.empty) {
      const empty = document.createElement("p");
      empty.className = "rc-empty";
      empty.textContent = "新規調査を作成するとグラフを表示できます。";
      $("single-graph").replaceChildren(empty);
      return;
    }
    AtlasCharts.renderWindow($("single-graph"), kind, state, {
      band,
      selectedChannel: channel,
      targetRadio,
      onTargetRadio(key) {
        targetRadio = key;
        render();
      },
      hiddenKeys,
      onToggleSeries: (key, visible) => setSeriesVisibility([key], visible),
      onSetSeriesVisibility: setSeriesVisibility,
      pinnedKey,
      onPin(key) {
        pinnedKey = key;
      },
      onBand(v) {
        pinnedKey = null;
        band = v;
        channel = null;
        targetRadio = null;
        render();
      },
      onChannel(v) {
        channel = v;
        render();
      },
      onPoint(i) {
        send("selectPoint", i);
      },
      onToggleLive() {
        send("toggleLive");
      },
    });
  }
  function receive(incoming) {
    if (!incoming || !titles[kind]) return;
    const first = !state || state.contextId !== incoming.contextId;
    const scan = incoming.scan;
    const changedData = first || state.scan?.scannedAt !== scan?.scannedAt;
    const redraw =
      changedData ||
      (kind === "signal" && state.tracking !== incoming.tracking);
    if (first) {
      pinnedKey = null;
      channel = null;
      targetRadio = null;
    }
    state = incoming;
    if (usesBreakdown && !state.empty) {
      if (first) loadVisibility();
      if (legacySelection && scan?.networks.length) {
        visitObservations((key) => {
          if (!legacySelection.has(key)) hiddenKeys.add(key);
        });
        legacySelection = null;
        saveVisibility();
      }
      if (changedData && scan) pruneObservations();
    }
    $("context").textContent = state.contextLabel;
    $("show-inventory").hidden =
      Boolean(state.empty) || kind === "survey" || kind === "link";
    error(state.error || "");
    $("capture-note").textContent = state.notice || "";
    $("capture-note").hidden = !state.notice;
    if (
      kind === "link" &&
      !state.empty &&
      !first &&
      $("single-graph").querySelector(".rc-live")
    )
      AtlasCharts.updateLive($("single-graph"), state.live);
    else if (kind === "survey" || kind === "link" || redraw) render();
    $("capture-tools").hidden =
      Boolean(state.empty) || (kind !== "signal" && kind !== "channel");

    $("once").textContent = state.scanDemo
      ? "現在地を実測する"
      : "周辺を再スキャン";
    $("tracking").textContent = state.tracking
      ? "リアルタイム計測を停止"
      : "リアルタイム計測を開始";
    $("tracking").setAttribute("aria-pressed", String(Boolean(state.tracking)));
    $("once").disabled = !!state.busy;
    const status = $("capture-status");
    status.dataset.mode = state.tracking
      ? "live"
      : state.busy
        ? "busy"
        : state.error
          ? "error"
          : "idle";
    status.textContent = state.tracking
      ? state.busy
        ? "リアルタイム · 取得中"
        : "リアルタイム · 約" + state.intervalSeconds + "秒間隔"
      : state.busy
        ? "スキャン中"
        : state.error
          ? "計測エラー"
          : "待機中";
  }
  $("show-inventory").onclick = () => {
    if (!native) window.opener?.focus();
    send("focusInventory");
  };
  $("once").onclick = () => send("rescan");
  $("tracking").onclick = () => send("toggleTracking");
  window.AtlasGraphWindow = Object.freeze({ receive });
  if (!native && window.opener) {
    window.addEventListener("message", (e) => {
      if (
        e.origin === location.origin &&
        e.source === window.opener &&
        e.data?.type === "atlas-state" &&
        e.data.kind === kind
      )
        receive(e.data.state);
    });
    window.opener.postMessage({ type: "atlas-ready", kind }, location.origin);
  } else if (!native) error("メイン画面のSSID一覧からグラフを開いてください。");
})();
