(() => {
  "use strict";

  const byId = (id) => document.getElementById(id);
  const current = "current";
  const selectionPrefix = "atlas-selection:";
  const placeKey = (place) => AtlasStore.scanPlaceKey(place);
  const timeFormat = new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

  // Published with the sample floor plan. Live captures are never stored in this sample.
  function demoScans(points) {
    function fixture(index, minute, strengths) {
      const { name, x, y } = points[index];
      const channels = [
        ["Atlas-Office", "2.4", 1, 20, 2412],
        ["Atlas-Guest", "2.4", 1, 20, 2412],
        ["Studio West", "2.4", 3, 20, 2422],
        ["Meeting", "2.4", 6, 20, 2437],
        ["Lab", "2.4", 11, 20, 2462],
        ["Atlas-Office", "5", 36, 80, 5210],
        ["Studio West", "5", 44, 40, 5230],
        ["Meeting", "5", 100, 80, 5530],
        ["Atlas-Office", "6", 5, 80, 5985],
        ["Lab", "6", 37, 20, 6135],
      ];
      return {
        place: { name, x, y },
        scannedAt: new Date(Date.UTC(2026, 0, 15, 1, minute)).toISOString(),
        networks: channels.map(
          ([ssid, band, channel, widthMHz, centerMHz], i) => ({
            ssid,
            bssid: "02:00:00:00:00:" + String(i + 1).padStart(2, "0"),
            band,
            channel,
            widthMHz,
            centerMHz,
            rssi: strengths[i],
            noiseDbm: -94 + (i % 3),
            security:
              i === 1 ? "OWE" : i > 7 ? "WPA3 Personal" : "WPA2 Personal",
            countryCode: "JP",
            beaconIntervalMs: 100,
          }),
        ),
      };
    }
    return [
      fixture(4, 3, [-48, -54, -64, -69, -77, -45, -63, -75, -51, -78]),
      fixture(18, 12, [-82, -85, -58, -60, -71, -83, -62, -50, -87, -66]),
    ];
  }

  let lastScan = null;
  function requestScan(identify, signal) {
    // Finish an active CoreWLAN call before starting another for a different floor position.
    const fetchScan = async () => {
      if (signal?.aborted) throw new Error("スキャンを中止しました。");
      const response = await fetch(
        identify ? "/api/scan?identify=1" : "/api/scan",
        { cache: "no-store" },
      );
      try {
        return await response.json();
      } catch {
        throw new Error(
          "周辺スキャンを利用できません。Signal Atlasを起動し直してください。",
        );
      }
    };
    const read = lastScan ? lastScan.then(fetchScan) : fetchScan();
    const settled = read.catch(() => {});
    lastScan = settled;
    settled.then(() => {
      if (lastScan === settled) lastScan = null;
    });
    return read;
  }
  function observationAt(data, place) {
    if (!data.ok) throw new Error(data.error || "周辺スキャンに失敗しました。");
    const permission = [
      "denied",
      "notDetermined",
      "restricted",
      "servicesDisabled",
    ].includes(data.locationStatus);
    return AtlasStore.validatedScan({
      scannedAt: data.scannedAt,
      place,
      networks: Array.isArray(data.networks)
        ? data.networks.map((n) =>
            n.ssidStatus || n.ssid || !data.locationStatus
              ? n
              : { ...n, ssidStatus: permission ? "permission" : "unavailable" },
          )
        : data.networks,
    });
  }
  function create({ saveScan, readRadio, onPoint, focusInventory, notify }) {
    const root = byId("ssid-inventory");
    const picker = byId("scan-place");
    let project = null,
      places = new Map(),
      key = current,
      request = null,
      temporaryScan = null;
    let scanError = "",
      scanNotice = "",
      visible = true;
    let live = { running: false, samples: [], error: null };
    let liveTimer,
      liveGeneration = 0;

    let inventory = null;
    let locationStatus = null;
    let lastStart = 0;
    let intervalSeconds = 5;
    let history = [],
      tracking = false,
      trackingTimer;
    function stopTracking() {
      tracking = false;
      clearTimeout(trackingTimer);
    }
    function stopLive() {
      liveGeneration++;
      clearTimeout(liveTimer);
      live.running = false;
    }
    function cancelScan() {
      if (request) request.abort();
      request = null;
      scanError = "";
      scanNotice = "";
      locationStatus = null;
    }
    function displayedScan() {
      if (project.demo && key === current) return temporaryScan;
      return (
        (project.radioScans || []).find((s) => placeKey(s.place) === key) ||
        null
      );
    }
    function contextId() {
      return JSON.stringify([project.id, key]);
    }
    function forgetProject(id) {
      const prefix = selectionPrefix + "[" + JSON.stringify(id) + ",";
      try {
        for (let i = localStorage.length - 1; i >= 0; i--) {
          const storedKey = localStorage.key(i);
          if (storedKey?.startsWith(prefix)) localStorage.removeItem(storedKey);
        }
      } catch {
        /* Remembered selections are optional when storage is unavailable. */
      }
    }
    function clearHistory() {
      history = [];
      inventory = null;
    }
    function remember(scan) {
      if (!scan || history.at(-1)?.scannedAt === scan.scannedAt) return;
      const changes = window.AtlasRadioChange.compare(history.at(-1), scan);
      history.push(scan);
      let rows = history.reduce((n, s) => n + s.networks.length, 0);
      while (history.length > 30 || rows > 8000)
        rows -= history.shift().networks.length;
      // Keep recently seen, identifiable APs available for selection across brief dropouts.
      // Only the inventory uses this composite; channel occupancy always uses the latest scan.
      const seen = new Set(
        scan.networks.map((n, i) =>
          AtlasCharts.networkKey(n, i, scan.scannedAt),
        ),
      );
      const missing = [];
      for (let i = history.length - 2; i >= 0; i--) {
        const previous = history[i];
        previous.networks.forEach((n, index) => {
          const id = AtlasCharts.networkKey(n, index, previous.scannedAt);
          if (!id.startsWith("bssid:") || seen.has(id)) return;
          seen.add(id);
          missing.push({ ...n, absent: true, lastSeenAt: previous.scannedAt });
        });
      }
      inventory = {
        ...scan,
        networks: [
          ...scan.networks.map((network, i) => ({ ...network, rssiChange: changes[i] })),
          ...missing,
        ],
      };
    }
    function model(kind) {
      if (!project)
        return { contextId: null, contextLabel: "調査がありません", empty: true };
      const scan = displayedScan();
      const isAP = kind === "channel" || kind === "signal";
      const demo =
        kind === "link"
          ? false
          : isAP
            ? project.demo && key !== current
            : project.demo;
      const place = places.get(key)?.name || "現在地";
      const label =
        kind === "link"
          ? "この端末の接続中Wi-Fi"
          : isAP
            ? project.name + "　/　" + place
            : project.name;
      const state = {
        contextId: contextId(),
        contextLabel: label + (demo ? "（デモ）" : ""),
        demo,
        scanDemo: demo,
      };
      if (isAP) {
        Object.assign(state, {
          scan,
          tracking,
          intervalSeconds,
          notice: scanNotice,
          busy: !!request,
          error: scanError,
        });
        if (kind === "signal") state.history = history;
      } else if (kind === "survey") {
        state.project = {
          name: project.name,
          demo: project.demo,
          points: project.points.map(({ rssi, name, time }) => ({
            rssi,
            name,
            time,
          })),
        };
      } else state.live = live;
      return state;
    }
    const host = AtlasGraphHost.create({
      model,
      error: notify,
      command(kind, action, value) {
        if (!project) return;
        if (action === "focusInventory") focusInventory();
        if (
          action === "selectPoint" &&
          kind === "survey" &&
          Number.isInteger(value) &&
          project.points[value]
        )
          onPoint(value);
        if (action === "toggleLive" && kind === "link") toggleLive();
        if (kind === "signal" || kind === "channel") {
          if (action === "rescan") scan(true);
          if (action === "toggleTracking") toggleTracking();
        }
      },
      closed(kind) {
        if (kind === "link") stopLive();
      },
    });
    document.querySelectorAll("[data-open-graph]").forEach((button) => {
      button.onclick = () => {
        if (project) host.open(button.dataset.openGraph);
      };
    });
    function draw() {
      if (project) {
        remember(displayedScan());
        if (visible)
          AtlasCharts.renderInventory(root, inventory, { contextId: contextId() });
      } else {
        root.replaceChildren();
      }
      host.sync("signal");
      host.sync("channel");
    }
    function drawLive() {
      host.sync("link");
    }
    function syncCapture() {
      feedback();
      host.sync("signal");
      host.sync("channel");
    }
    function scheduleScan() {
      clearTimeout(trackingTimer);
      if (!tracking || request) return;
      const delay = Math.max(
        0,
        intervalSeconds * 1000 - (Date.now() - lastStart),
      );
      trackingTimer = setTimeout(() => scan(false), delay);
    }
    function toggleTracking() {
      if (!project) return;
      if (tracking) {
        stopTracking();
        syncCapture();
        return;
      }
      if (project.demo && key !== current) selectPlace(current);
      tracking = true;
      if (!request) scan(true);
      else syncCapture();
    }
    function feedback() {
      const scan = project ? displayedScan() : null;
      const sample = project?.demo && key !== current;
      const label = sample ? "デモ" : project?.demo ? "実測・一時表示" : "実測";
      let status;
      if (!project) status = "新規調査を作成してください。";
      else if (request) status = "この端末の現在地で周辺Wi-Fiをスキャンしています…";
      else if (scan)
        status =
          label +
          "　" +
          timeFormat.format(new Date(scan.scannedAt)) +
          "　検出 " +
          scan.networks.length +
          " 件" +
          (sample
            ? "。スキャンすると、この端末の現在地の実測に切り替わります。"
            : "");
      else
        status = project.demo
          ? "現在地をスキャンして実測を一時表示できます。"
          : "選んだ場所に移動してスキャンしてください。各地点の最新結果を保存します。";
      byId("scan-status").textContent = status;
      const trackingButton = byId("radio-tracking");
      trackingButton.disabled = !project;
      byId("scan-interval").disabled = !project;
      trackingButton.querySelector("span").textContent = tracking
        ? "リアルタイム計測を停止"
        : "リアルタイム計測を開始";
      trackingButton.setAttribute("aria-pressed", String(tracking));
      const indicator = byId("monitor-state");
      indicator.dataset.mode = tracking
        ? "live"
        : request
          ? "busy"
          : scanError
            ? "error"
            : "idle";
      indicator.textContent = tracking
        ? request
          ? "リアルタイム · 取得中"
          : "リアルタイム · 約" + intervalSeconds + "秒間隔"
        : request
          ? "スキャン中"
          : scanError
            ? "計測エラー"
            : "待機中";
      byId("scan-error").textContent = scanError;
      byId("scan-error").hidden = !scanError;
      byId("radio-scan").disabled = !project || Boolean(request);
      byId("radio-scan").querySelector("span").textContent = request
        ? "スキャン中…"
        : "周辺をスキャン";
      const native = location.protocol === "signalatlas:";
      const hasMissing = !sample && scan?.networks.some((n) => !n.ssid);
      const hint =
        scanNotice ||
        (native && hasMissing
          ? "名前が取得できないSSIDがあります。「SSIDを再取得」で現在の状態を確認できます。"
          : "");
      byId("ssid-access").hidden = !hint;
      byId("ssid-access-note").textContent = hint;
      byId("scan-identify").hidden = !native || !hint;
      byId("scan-identify").disabled = !!request;
      byId("location-settings").hidden =
        !native ||
        !["denied", "servicesDisabled", "notDetermined", "unknown"].includes(
          locationStatus,
        );
    }
    function refreshPlaces() {
      picker.disabled = !project;
      if (!project) {
        places = new Map();
        picker.replaceChildren();
        return;
      }
      places = new Map([[current, null]]);
      // Sample location choices correspond to the published fixture captures.
      const points = project.demo ? [] : project.points;
      for (const { x, y, name } of points)
        places.set(placeKey({ x, y }), { x, y, name });
      for (const { place } of project.radioScans || []) {
        if (place && !places.has(placeKey(place)))
          places.set(placeKey(place), place);
      }
      if (!places.has(key)) {
        cancelScan();
        stopTracking();
        clearHistory();
        key = current;
      }
      picker.replaceChildren(
        ...Array.from(
          places,
          ([k, p]) =>
            new Option(
              p
                ? p.name + (project.demo ? "（デモ）" : "")
                : project.demo
                  ? "現在地（実測・一時表示）"
                  : "現在地（位置未指定）",
              k,
            ),
        ),
      );
      picker.value = key;
    }
    function update(next) {
      const changedProject = project?.id !== next?.id;
      const changedPoints = project?.points !== next?.points;
      project = next;
      if (changedProject) {
        stopLive();
        stopTracking();
        cancelScan();
        temporaryScan = null;
        live = { running: false, samples: [], error: null };
        clearHistory();
        key =
          next?.demo && next.radioScans?.length
            ? placeKey(next.radioScans[0].place)
            : current;
      }
      refreshPlaces();
      feedback();
      draw();
      if (changedProject || changedPoints) host.sync("survey");
      if (changedProject) drawLive();
    }
    function selectPlace(k) {
      if (!places.has(k) || k === key) return;
      cancelScan();
      stopTracking();
      clearHistory();
      key = k;
      picker.value = k;
      feedback();
      draw();
    }
    picker.onchange = () => selectPlace(picker.value);

    async function scan(identify) {
      if (!project || request) return;
      if (project.demo && key !== current) selectPlace(current);
      clearTimeout(trackingTimer);
      const id = project.id;
      const place = places.get(key);
      const controller = new AbortController();
      request = controller;
      lastStart = Date.now();
      scanError = "";
      syncCapture();
      try {
        const data = await requestScan(identify, controller.signal);
        if (request !== controller) return;
        locationStatus = data.locationStatus || null;
        scanNotice = typeof data.notice === "string" ? data.notice : "";
        const result = observationAt(data, place);
        if (project.demo) temporaryScan = result;
        else await saveScan(id, result);
        if (request === controller) draw();
      } catch (error) {
        if (request === controller) {
          scanError = error.message || "周辺スキャンに失敗しました。";
          stopTracking();
        }
      } finally {
        if (request === controller) {
          request = null;
          syncCapture();
          scheduleScan();
        }
      }
    }
    byId("radio-tracking").onclick = toggleTracking;
    byId("scan-interval").onchange = (event) => {
      const seconds = Number(event.target.value);
      if (![2, 5, 10].includes(seconds)) return;
      intervalSeconds = seconds;
      scheduleScan();
      syncCapture();
    };
    byId("location-settings").onclick = async () => {
      try {
        await window.webkit.messageHandlers.openLocationSettings.postMessage(
          {},
        );
      } catch {
        notify(
          "システム設定の「プライバシーとセキュリティ」→「位置情報サービス」でSignal Atlasを確認してください。",
        );
      }
    };
    byId("radio-scan").onclick = () => scan(true);
    byId("scan-identify").onclick = () => scan(true);

    async function toggleLive() {
      if (live.running) {
        stopLive();
        drawLive();
        return;
      }
      const generation = ++liveGeneration;
      live = { running: true, samples: [], error: null };
      drawLive();
      async function sample() {
        const start = Date.now();
        try {
          const r = await readRadio();
          if (generation !== liveGeneration) return;
          if (!Number.isInteger(r.rssi) || r.rssi < -127 || r.rssi >= 0)
            throw new Error("有効なRSSIを取得できませんでした。");
          live.samples.push({
            rssi: r.rssi,
            ssid: r.ssid,
            bssid: r.bssid,
            time: new Date().toISOString(),
          });
          if (live.samples.length > 150) live.samples.shift();
          drawLive();
          liveTimer = setTimeout(
            sample,
            Math.max(0, 2000 - (Date.now() - start)),
          );
        } catch (error) {
          if (generation !== liveGeneration) return;
          live.error = error.message || "計測に失敗しました。";
          stopLive();
          drawLive();
        }
      }
      await sample();
    }
    function setVisible(value) {
      if (visible === value) return;
      visible = value;
      if (visible) {
        feedback();
        draw();
      }
    }
    window.addEventListener("pagehide", () => {
      cancelScan();
      stopTracking();
      stopLive();
    });
    return {
      update,
      setVisible,
      forgetProject,
      async capturePoint(place) {
        if (!project) throw new Error("新規調査を作成してください。");
        stopTracking();
        cancelScan();
        syncCapture();
        const data = await requestScan(true);
        return { scan: observationAt(data, place), notice: data.notice || "" };
      },
      selectPoint(p) {
        selectPlace(placeKey(p));
      },
    };
  }
  window.AtlasRadioPanel = Object.freeze({ create, demoScans });
})();
