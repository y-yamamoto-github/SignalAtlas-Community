(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const newNode = (tag, className, value) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value !== undefined) el.textContent = value;
    return el;
  };
  const sourceName = {
    scan: "周辺スキャン（最強AP）",
    site: "地点の記録（RSSIなし）",
    manual: "手入力",
    CoreWLAN: "自動（macOS）",
    WLAN: "自動（Windows）",
    iw: "自動（Linux）",
    demo: "デモ",
  };
  const dateFormat = new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  const formatDate = (p) => {
    const time = Date.parse(p.time);
    return Number.isFinite(time) ? dateFormat.format(time) : "—";
  };
  const dbm = (v) => (Number.isFinite(v) ? String(v).replace("-", "−") : "—");
  let projects = [],
    project = null,
    projectsLoaded = false,
    planImage = null,
    imageToken = 0;
  let view = "map",
    selected = null,
    keyboardPoint = null,
    busy = false,
    toastTimer;
  let apMode = false, apPlacement = null, fittedAPs = null;
  let showObstructionPins = true;
  const dialog = $("dialog");
  const map = $("map");
  const repeaterLayer = $("show-repeaters");
  const antennaLayer = $("show-antennas");
  const equipmentPreference = "signalAtlas.mapEquipment";
  try {
    const saved = JSON.parse(window.localStorage.getItem(equipmentPreference));
    if (typeof saved?.repeaters === "boolean") repeaterLayer.checked = saved.repeaters;
    if (typeof saved?.antennas === "boolean") antennaLayer.checked = saved.antennas;
  } catch { /* Display controls also work when browser storage is unavailable. */ }

  function visibleAccessPoints() {
    const devices = project?.accessPoints || [];
    const visible = repeaterLayer.checked ? devices : devices.filter((ap) => ap.kind !== "repeater");
    if (antennaLayer.checked) return visible;
    return visible.map((ap) => ap.antennas?.length ? { ...ap, antennas: [] } : ap);
  }

  // Visibility belongs to the viewer, not to the survey measurements.
  const decayPreferences = new Map();
  const preferenceKey = (projectId) => "signalAtlas.decaySources." + projectId;
  const sourceKey = (deviceId, antennaId) => JSON.stringify([deviceId, antennaId ?? null]);
  function hiddenSources(ssid) {
    if (!decayPreferences.has(project.id)) {
      let views = new Map();
      try {
        const stored = JSON.parse(window.localStorage.getItem(preferenceKey(project.id)) || "[]");
        views = new Map(stored.map(([name, keys]) => [name, new Set(keys)]));
      } catch { /* Start with every source visible if there are no readable preferences. */ }
      decayPreferences.set(project.id, views);
    }
    const views = decayPreferences.get(project.id);
    if (!views.has(ssid)) views.set(ssid, new Set());
    return views.get(ssid);
  }
  function changeDecaySelection(deviceId, antennaIds, checked) {
    const hidden = hiddenSources(mapView.selectedSsid());
    for (const id of antennaIds) {
      const key = sourceKey(deviceId, id);
      if (checked) hidden.delete(key);
      else hidden.add(key);
    }
    const entries = [...decayPreferences.get(project.id)]
      .filter(([, keys]) => keys.size)
      .map(([name, keys]) => [name, [...keys]]);
    try {
      if (entries.length) window.localStorage.setItem(preferenceKey(project.id), JSON.stringify(entries));
      else window.localStorage.removeItem(preferenceKey(project.id));
    } catch { /* The selection still applies for this session. */ }
    fittedAPs.display = null;
    renderAPMode();
    draw();
  }

  function apEstimate() {
    const ssid = mapView.selectedSsid();
    const width = planImage?.naturalWidth ?? 0, height = planImage?.naturalHeight ?? 0;
    if (fittedAPs?.project !== project || fittedAPs.ssid !== ssid ||
        fittedAPs.width !== width || fittedAPs.height !== height) {
      const aps = visibleAccessPoints();
      const { networks, measurements } = AtlasMetrics.accessPointReadings(project);
      const devices = ssid === null ? aps : aps.filter((ap) => networks.get(ap.bssid)?.names.has(ssid));
      const samples = ssid === null ? measurements : measurements.filter((sample) => sample.ssid === ssid);
      const models = SurveyMap.fitAccessPoints(devices, samples, width, height);
      const estimatedDeviceIds = new Set(models.map((model) => model.id));
      fittedAPs = { project, ssid, width, height, devices, samples, models, estimatedDeviceIds, display: null };
    }
    if (fittedAPs.display) return fittedAPs.display;
    const { devices, samples, models } = fittedAPs;
    const hidden = hiddenSources(ssid);
    const isVisible = (id, antennaId) => !hidden.has(sourceKey(id, antennaId));
    const labels = [];
    let totalSources = 0, selectedDevices = 0;
    for (const ap of devices) {
      const name = [deviceKindName(ap), ap.name !== ap.bssid && ap.name, ap.bssid].filter(Boolean).join(" ");
      const countBefore = labels.length;
      if (ap.antennas?.length) {
        totalSources += ap.antennas.length;
        ap.antennas.forEach((antenna, index) => {
          if (isVisible(ap.id, antenna.id)) labels.push(name + " · 延長アンテナ A" + (index + 1));
        });
      } else {
        totalSources++;
        if (isVisible(ap.id, null)) labels.push(name);
      }
      if (labels.length > countBefore) selectedDevices++;
    }
    const obstruction = labels.length
      ? SurveyMap.findObstructionCandidates(devices, samples, width, height, isVisible)
      : { candidates: [], checks: 0 };
    fittedAPs.display = {
      devices, isVisible, selectedDevices, estimatedDeviceIds: fittedAPs.estimatedDeviceIds,
      selection: { shown: labels.length, total: totalSources, labels },
      models: models.filter((m) => isVisible(m.id, m.antennaId)),
      ...obstruction,
    };
    return fittedAPs.display;
  }

  const options = () => {
    const estimate = apMode ? apEstimate() : null;
    return {
      ...mapView.options(),
      heat: $("show-heat").checked,
      markers: $("show-pins").checked,
      opacity: Number($("opacity").value) / 100,
      selected,
      accessPoints: visibleAccessPoints(),
      apPropagation: estimate?.models ?? null,
      decaySelection: estimate?.selection,
      obstructionCandidates: showObstructionPins ? estimate?.candidates ?? null : null,
      obstructionChecks: showObstructionPins ? estimate?.checks ?? null : null,
    };
  };
  const draw = () => {
    if (view !== "map" || !planImage) return;
    SurveyMap.draw(map, planImage, project.points, options());
  };
  const stage = $("stage"), frame = $("frame");
  const zoomSteps = [0.5, 0.75, 1, 1.25, 1.5, 2, 3, 4];
  let redrawPending = false;
  function scheduleMapDraw() {
    if (redrawPending || !planImage || view !== "map") return;
    redrawPending = true;
    requestAnimationFrame(() => {
      redrawPending = false;
      draw();
    });
  }
  let lastFrameWidth, lastFrameHeight;
  function cameraChanged() {
    const enabled = camera.enabled();
    $("map-zoom-in").disabled = !enabled || camera.scale >= camera.maxScale;
    $("map-zoom-out").disabled = !enabled || camera.scale <= camera.minScale;
    $("map-zoom-reset").disabled = !enabled || camera.scale === 1;
    $("map-zoom-level").textContent = Math.round(camera.scale * 100) + "%";
    stage.classList.toggle("can-pan", camera.canPan());
    // During a pan, the same bitmap and its overlay pins move together.
    if (frame.style.width !== lastFrameWidth || frame.style.height !== lastFrameHeight) {
      lastFrameWidth = frame.style.width;
      lastFrameHeight = frame.style.height;
      scheduleMapDraw();
    }
  }
  const camera = AtlasMapCamera.create(stage, frame, cameraChanged);
  const cancelMapGesture = AtlasMapGestures.bind(stage, camera);
  cameraChanged();
  function stepZoom(enlarge) {
    const target = enlarge
      ? zoomSteps.find((value) => value > camera.scale + 1e-6) ?? camera.maxScale
      : [...zoomSteps].reverse().find((value) => value < camera.scale - 1e-6) ?? camera.minScale;
    camera.zoomBy(target / camera.scale);
  }
  $("map-zoom-in").onclick = () => stepZoom(true);
  $("map-zoom-out").onclick = () => stepZoom(false);
  $("map-zoom-reset").onclick = () => camera.reset();
  function resize() {
    if (!planImage || view !== "map") return;
    camera.fit(planImage.naturalWidth, planImage.naturalHeight);
    scheduleMapDraw();
  }
  new ResizeObserver(resize).observe(stage);
  function loadPlan() {
    const seq = ++imageToken;
    planImage = null;
    cancelMapGesture();
    camera.clear();
    map.style.visibility = "hidden";
    $("ap-pins").style.visibility = "hidden";
    if (!project) {
      map.width = map.height = 0;
      return;
    }
    const img = new Image();
    img.onload = () => {
      if (seq !== imageToken) return;
      planImage = img;
      map.style.visibility = "";
      $("ap-pins").style.visibility = "";
      renderAPMode();
      resize();
    };
    img.onerror = () => {
      if (seq === imageToken)
        toast("図面画像を開けません。ページを再読み込みしてください。");
    };
    img.src = project.plan || blankPlan(1500, 800);
  }
  function toast(msg) {
    $("notice").textContent = msg;
    $("notice").hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      $("notice").hidden = true;
    }, 4500);
  }
  function closeMenus() {
    for (const name of ["export", "layers"]) {
      $(name + "-menu").hidden = true;
      $(name).setAttribute("aria-expanded", "false");
    }
  }
  for (const name of ["export", "layers"]) {
    $(name).onclick = () => {
      const open = $(name + "-menu").hidden;
      closeMenus();
      $(name + "-menu").hidden = !open;
      $(name).setAttribute("aria-expanded", String(open));
    };
  }
  document.addEventListener("click", (e) => {
    if (!e.target.closest(".menu-wrap")) closeMenus();
  });
  document.querySelectorAll("[data-export]").forEach((button) => {
    button.onclick = async () => {
      const format = button.dataset.export;
      closeMenus();
      if (!project) return;
      try {
        let result;
        if (format === "png") {
          if (!planImage)
            throw new Error("図面の読み込み完了後に書き出してください。");
          result = await AtlasExports.downloadPng(
            project,
            planImage,
            options(),
          );
        }
        if (format === "csv") result = await AtlasExports.downloadCsv(project);
        if (format === "backup")
          result = await AtlasExports.downloadBackup(project);
        if (result === "saved") toast("ファイルを保存しました。");
      } catch (error) {
        toast(error.message || String(error));
      }
    };
  });
  $("show-heat").onchange = draw;
  $("show-pins").onchange = draw;
  repeaterLayer.onchange = antennaLayer.onchange = () => {
    try {
      window.localStorage.setItem(equipmentPreference, JSON.stringify({
        repeaters: repeaterLayer.checked,
        antennas: antennaLayer.checked,
      }));
    } catch { /* Keep the preferences for this session. */ }
    fittedAPs = null;
    if (!project) return;
    setAPPlacement(null);
    renderAPMarkers();
    renderAPMode();
    draw();
  };
  $("opacity").oninput = () => {
    $("opacity-value").textContent = $("opacity").value + "%";
    draw();
  };
  function expand(on) {
    document.querySelector(".map-card").classList.toggle("expanded", on);
    document.body.classList.toggle("no-scroll", on);
    const label = on ? "通常の表示に戻す" : "マップの表示領域を広げる";
    $("expand").title = label;
    $("expand").setAttribute("aria-label", label);
    $("expand").setAttribute("aria-pressed", String(on));
    resize();
  }
  $("expand").onclick = () =>
    expand(!document.body.classList.contains("no-scroll"));
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && !dialog.open) {
      if (apPlacement) {
        setAPPlacement(null);
        $("ap-add").focus();
        return;
      }
      closeMenus();
      expand(false);
    }
  });
  function showView(which) {
    const changed = view !== which;
    view = which;
    const activeTab = project ? which : "map";
    const isMap = activeTab === "map";
    const isRadio = activeTab === "radio";
    if (!project || !isMap) {
      cancelMapGesture();
      setAPPlacement(null);
      expand(false);
    }
    $("empty-survey").hidden = !projectsLoaded || Boolean(project);
    $("map-view").hidden = !project || !isMap;
    $("log-view").hidden = !project || activeTab !== "log";
    $("radio-view").hidden = !project || !isRadio;
    $("tab-log").disabled = $("tab-radio").disabled = $("export").disabled = !project;
    radioPanel.setVisible(isRadio);
    $("heading").textContent = isMap
      ? "Wi-Fi ヒートマップ"
      : isRadio
        ? "SSID一覧"
        : "測定ログ";
    $("tab-map").removeAttribute("aria-current");
    $("tab-radio").removeAttribute("aria-current");
    $("tab-log").removeAttribute("aria-current");
    $("tab-" + activeTab).setAttribute("aria-current", "page");
    if (isMap) resize();
    else if (which === "log") renderLog();
    if (changed) window.scrollTo(0, 0);
  }
  const route = () =>
    showView(
      ["#radio", "#log"].includes(location.hash)
        ? location.hash.slice(1)
        : "map",
    );
  function navigate(which) {
    location.hash = which;
    showView(which);
  }
  window.addEventListener("hashchange", route);
  $("tab-map").onclick = () => navigate("map");
  $("tab-radio").onclick = () => navigate("radio");
  $("tab-log").onclick = $("all-points").onclick = () => navigate("log");
  function readingsBadge(value) {
    const el = newNode("span", "point-value");
    if (!Number.isFinite(value)) {
      el.textContent = "未測定";
      return el;
    }
    const dot = newNode("b");
    dot.style.background = SurveyMap.colorForRssi(value);
    el.append(
      dot,
      newNode("span", "", dbm(value)),
      newNode("small", "", "dBm"),
    );
    return el;
  }
  function renderMetricSummary() {
    const m = mapView.options().mapMetric;
    const values = m.rows.map((row) => row.value).filter((v) => v != null);
    const number = (n) =>
      n == null
        ? "—"
        : new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 })
            .format(n)
            .replace("-", "−");
    const numeric = m.scale.type === "numeric",
      issue = m.scale.type === "issue";
    const unit = numeric ? m.unit : "地点";
    let main = "—",
      upper = null,
      lower = null;
    if (numeric && values.length) {
      main = number(
        values.reduce((sum, value) => sum + value, 0) / values.length,
      );
      upper = Math.max(...values);
      lower = Math.min(...values);
    } else if (!numeric) {
      upper = values.length;
      lower = m.rows.length - values.length;
      if (issue)
        main = values.length
          ? number(values.filter((v) => v === 1).length)
          : "—";
      else if (values.length) {
        const counts = new Map();
        for (const v of values) counts.set(v, (counts.get(v) || 0) + 1);
        const top = [...counts].sort((a, b) => b[1] - a[1])[0][0];
        main = m.legend.find((entry) => entry.value === top)?.label || top;
      }
    }
    $("summary-label").textContent =
      (numeric ? "平均 · " : issue ? "問題のある地点 · " : "最多の区分 · ") +
      m.label;
    $("avg").textContent = main;
    $("avg").classList.toggle("category-reading", !numeric && !issue);
    $("summary-unit").textContent = numeric || issue ? unit : "";
    $("summary-high").textContent = numeric ? "最大" : "値のある地点";
    $("summary-low").textContent = numeric ? "最小" : "未測定";
    $("summary-high-unit").textContent = $("summary-low-unit").textContent =
      unit;
    $("best").textContent = number(upper);
    $("worst").textContent = number(lower);
  }
  function render() {
    const select = $("project-select");
    select.replaceChildren(...projects.map((p) => new Option(p.name, p.id)));
    select.value = project?.id ?? "";
    $("radio-project").replaceChildren(
      ...projects.map((p) => new Option(p.name, p.id)),
    );
    $("radio-project").value = select.value;
    mapView.update(project);
    renderAPMarkers();
    if (!project) {
      renderObstructionPins(null);
      $("point-list").replaceChildren();
      $("log-body").replaceChildren();
      $("log-title").textContent = $("log-meta").textContent = "";
      radioPanel.update(null);
      return;
    }
    renderAPMode();
    $("demo-badge").hidden = !project.demo;
    $("map-hint").textContent = project.demo
      ? "測定地点を選ぶと詳細が開きます。"
      : "図面上の現在地を選んで測定。記録済みの地点から通信テストを開始できます。";
    renderMetricSummary();
    const seen = new Set(),
      recent = [];
    for (let i = project.points.length - 1; i >= 0; i--) {
      const p = project.points[i],
        key = p.x + "," + p.y;
      if (!seen.has(key)) recent.push(i);
      seen.add(key);
    }
    $("point-count").textContent = String(seen.size);
    const list = $("point-list");
    list.replaceChildren();
    recent.slice(0, 5).forEach((i) => {
      const p = project.points[i];
      const row = newNode("button", "point-row");
      row.append(
        newNode("span", "point-number", String(i + 1).padStart(2, "0")),
        newNode("span", "point-name", p.name),
        readingsBadge(p.rssi),
      );
      row.onclick = () => details(i);
      list.append(row);
    });
    if (!recent.length)
      list.append(
        newNode("p", "empty", "図面上で最初の地点を選んでください。"),
      );
    radioPanel.update(project);
    if (view === "log") renderLog();
    draw();
  }
  let logSort;
  function renderLog() {
    if (!project) return;
    if (!logSort) {
      logSort = window.AtlasTableSort.create([
        { key: "name", label: "地点", value: ({ point }) => point.name },
        { key: "rssi", label: "電波強度", value: ({ point }) => point.rssi },
        { key: "source", label: "取得方法", value: ({ point }) => sourceName[point.source] },
        { key: "ssid", label: "SSID", value: ({ point }) => point.ssid },
        { key: "time", label: "測定日時", value: ({ point }) => Date.parse(point.time) },
      ]);
      logSort.header($("log-headings"), renderLog);
    }
    $("log-title").textContent = project.name;
    $("log-meta").textContent =
      (project.demo ? "デモデータ ・ " : "") +
      project.points.length +
      " 件の測定記録";
    const frag = document.createDocumentFragment();
    const latestFirst = project.points.map((point, index) => ({ point, index })).reverse();
    for (const { point, index } of logSort.order(latestFirst)) {
      const tr = newNode("tr");
      const btn = newNode(
        "button",
        "",
        String(index + 1).padStart(2, "0") + "　" + point.name,
      );
      btn.onclick = () => details(index);
      for (const value of [
        btn,
        readingsBadge(point.rssi),
        sourceName[point.source],
        point.ssid || "—",
        formatDate(point),
      ]) {
        const td = newNode("td");
        td.append(value);
        tr.append(td);
      }
      frag.append(tr);
    }
    $("log-body").replaceChildren(frag);
    $("empty-log").hidden = project.points.length > 0;
  }
  function useProject(next, writeActive = true) {
    setAPPlacement(null);
    project = next;
    if (!next) apMode = false;
    fittedAPs = null;
    selected = null;
    keyboardPoint = null;
    $("crosshair").hidden = true;
    loadPlan();
    render();
    showView(view);
    if (writeActive)
      AtlasStore.setActive(next?.id ?? null).catch((e) => toast(e.message));
  }
  $("project-select").onchange = $("radio-project").onchange = (e) => {
    const wanted = projects.find((p) => p.id === e.target.value);
    if (wanted) useProject(wanted);
  };
  async function addProject(next) {
    await AtlasStore.saveProject(next);
    projects.push(next);
    useProject(next);
    navigate("map");
  }
  let lastEdit = Promise.resolve();
  function queueProjectChange(change) {
    const write = lastEdit.then(change);
    // The caller receives the error. Subsequent changes can still be saved.
    lastEdit = write.catch(() => {});
    return write;
  }
  function editProject(id, changes) {
    // Build the edit after previous saves have published their new revision.
    return queueProjectChange(async () => {
      const index = projects.findIndex((p) => p.id === id);
      const current = projects[index];
      if (!current) throw new Error("この調査は削除されています。");
      const next = { ...current, ...changes(current) };
      await AtlasStore.saveProject(next);
      projects[index] = next;
      if (project?.id !== next.id) return;
      project = next;
      selected = null;
      render();
    });
  }
  $("delete-survey").onclick = () => {
    if (!project) return;
    const { id, name } = project;
    displayDialog(
      "この調査を削除しますか",
      "alert",
      '<p id="delete-survey-name"></p><p>図面、測定ログ、周辺スキャン、AP位置も削除されます。</p>' +
        '<div class="dialog-btns"><button class="btn" id="cancel-survey-delete">キャンセル</button>' +
        '<button class="btn danger" id="confirm-survey-delete">削除する</button></div>',
    );
    $("delete-survey-name").textContent = "対象の調査「" + name + "」";
    $("cancel-survey-delete").onclick = () => dialog.close();
    $("cancel-survey-delete").focus();
    $("confirm-survey-delete").onclick = () => runDialog(async () => {
      await queueProjectChange(async () => {
        const index = projects.findIndex((p) => p.id === id);
        if (index < 0) throw new Error("この調査は削除されています。");
        const next = projects[index + 1] ?? projects[index - 1] ?? null;
        await AtlasStore.deleteProject(projects[index], next?.id ?? null);
        decayPreferences.delete(id);
        try { window.localStorage.removeItem(preferenceKey(id)); } catch { /* Optional view preferences. */ }
        projects.splice(index, 1);
        radioPanel.forgetProject(id);
        if (project?.id === id) useProject(next, false);
        else render();
      });
      dialog.close();
      $(project ? "project-select" : "empty-new").focus();
      toast("調査を削除しました。");
    });
  };
  function displayDialog(title, glyph, markup) {
    const content = $("dialog-content");
    content.innerHTML =
      '<div class="dialog-icon">' +
      icon(glyph) +
      '</div><h2 id="dialog-title"></h2>' +
      markup +
      '<div class="error" id="dialog-error" role="alert" hidden></div>';
    $("dialog-title").textContent = title;
    dialog.setAttribute("aria-labelledby", "dialog-title");
    if (!dialog.open) dialog.showModal();
  }
  $("close").onclick = () => {
    if (!busy) dialog.close();
  };
  dialog.addEventListener("cancel", (e) => {
    if (busy) e.preventDefault();
  });
  dialog.addEventListener("close", () => {
    selected = null;
    if (!apPlacement) {
      keyboardPoint = null;
      $("crosshair").hidden = true;
    }
    draw();
  });
  async function runDialog(task) {
    if (busy) return;
    busy = true;
    $("dialog-error").hidden = true;
    const buttons = [...dialog.querySelectorAll("button,input,select")].filter(
      (el) => !el.disabled,
    );
    buttons.forEach((el) => {
      el.disabled = true;
    });
    try {
      await task();
    } catch (error) {
      $("dialog-error").textContent =
        error.message || "処理に失敗しました。再度お試しください。";
      $("dialog-error").hidden = false;
    } finally {
      buttons.forEach((el) => {
        el.disabled = false;
      });
      busy = false;
    }
  }
  function blankPlan(width = 960, height = 540) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas.toDataURL("image/png");
  }
  function newSurvey(placeAP = false) {
    displayDialog(
      placeAP ? "APを登録する調査を作成" : "新規調査",
      "floor",
      '<p>フロアごとに調査を作成し、図面に測定点を記録します。</p><form id="new-form"><label class="field">調査名<input id="new-name" required maxlength="160" placeholder="例：本社 2F" autocomplete="off"></label><label class="field">フロア図面<input id="plan-file" type="file" accept="image/png,image/jpeg,image/webp"><small>PNG・JPEG・WebP、8 MiBまで。省略すると白紙のマップで始められます。</small></label><div class="dialog-btns"><button class="btn primary" type="submit">調査を作成</button></div></form><div class="divider"></div><input type="file" id="backup-file" accept=".json,application/json" hidden><button id="restore" class="text-btn">' +
        icon("restore") +
        "調査データ（JSON）を読み込む</button>",
    );
    $("new-name").focus();
    $("new-form").onsubmit = (e) => {
      e.preventDefault();
      runDialog(async () => {
        const file = $("plan-file").files[0];
        const next = {
          id: crypto.randomUUID(),
          name: $("new-name").value.trim(),
          plan: file ? await AtlasStore.readPlan(file) : blankPlan(),
          demo: false,
          points: [],
        };
        await addProject(next);
        dialog.close();
        if (placeAP) setAPPlacement({ ap: null });
        else toast("調査を作成しました。図面で現在地を選んでください。");
      });
    };
    $("restore").onclick = () => $("backup-file").click();
    $("backup-file").onchange = (e) => {
      const file = e.target.files[0];
      if (file)
        runDialog(async () => {
          e.target.value = "";
          if (file.size > 48 * 1024 * 1024)
            throw new Error("調査データが大きすぎます。");
          const next = await AtlasStore.parseBackup(await file.text());
          if (projects.some((p) => p.name === next.name)) {
            const original = next.name;
            let number = 1;
            do {
              const suffix =
                number === 1 ? "（復元）" : "（復元 " + number + "）";
              next.name = original.slice(0, 160 - suffix.length) + suffix;
              number++;
            } while (projects.some((p) => p.name === next.name));
          }
          await addProject(next);
          dialog.close();
          toast("調査データを読み込みました。");
        });
    };
  }
  $("new").onclick = $("empty-new").onclick = () => newSurvey();

  function renderAPMode() {
    const button = $("ap-propagation");
    const metric = mapView.options().mapMetric;
    const canEstimate = metric.id === "rssi";
    if (!canEstimate) apMode = false;
    button.disabled = !canEstimate;
    button.title = canEstimate ? "" : "「信号レベル」で切り替えられます";
    button.setAttribute("aria-pressed", String(apMode));
    $("summary-heading").textContent = apMode ? "測定値の集計" : "マップの集計";
    $("metric-legend-title").textContent = apMode ? "推定信号レベル（dBm）" : metric.title;
    $("metric-availability").hidden = apMode;
    const status = $("ap-status");
    status.hidden = !apMode;
    const estimate = apMode ? apEstimate() : null;
    $("decay-picker").hidden = !estimate?.devices.length;
    if (estimate?.devices.length) {
      const { devices, isVisible, estimatedDeviceIds } = estimate;
      AtlasDecayPicker.render({ devices, isVisible, estimatedDeviceIds, onChange: changeDecaySelection });
    }
    renderObstructionPins(showObstructionPins && estimate?.selection.shown ? estimate : null);
    const pinToggle = $("obstruction-pins-toggle");
    pinToggle.hidden = !apMode;
    pinToggle.setAttribute("aria-pressed", String(showObstructionPins));
    if (!estimate) return;
    const { models, selection, selectedDevices } = estimate;
    if (selection.total && !selection.shown) {
      status.textContent = "減衰の表示対象が選択されていません。表示したい機器またはアンテナにチェックを入れてください。";
    } else if (models.length) {
      const deviceCount = new Set(models.map((model) => model.id)).size;
      const origins = models.some((model) => model.antennaId != null)
        ? "延長アンテナのある機器はアンテナの先端を中心に表示します。"
        : "";
      status.textContent = "減衰を推定できた機器 " + deviceCount + " / " + selectedDevices + " 台。" + origins + "最も遠い測定距離まで表示します。";
    } else if (!project.accessPoints?.length) {
      status.textContent = "「AP・中継器を追加」で、図面上に機器の位置を登録してください。";
    } else if (!visibleAccessPoints().length) {
      status.textContent = "表示対象の機器がありません。「表示設定」で中継器を含めると表示できます。";
    } else if (!selection.total) {
      status.textContent = "表示中の機器に対象SSIDの観測がありません。対象SSIDと表示設定を確認してください。";
    } else {
      status.textContent = "減衰を推定できません。電波を出す位置からの距離を変え、同じBSSIDを2か所以上で測定してください。";
    }
  }
  $("ap-propagation").onclick = () => {
    apMode = !apMode;
    renderAPMode();
    draw();
  };
  $("obstruction-pins-toggle").onclick = () => {
    showObstructionPins = !showObstructionPins;
    renderAPMode();
  };

  function setAPPlacement(next) {
    if (!next && !apPlacement) return;
    apPlacement = next ? { ...next, projectId: project.id } : null;
    const button = $("ap-add");
    button.setAttribute("aria-pressed", String(Boolean(next)));
    $("ap-pins").classList.toggle("placing", Boolean(next));
    $("obstruction-pins").classList.toggle("placing", Boolean(next));
    $("ap-placement-hint").hidden = !next;
    if (next) {
      const anchor = next.antenna || next.ap;
      keyboardPoint = anchor ? { x: anchor.x, y: anchor.y } : null;
      if (anchor) camera.reveal(anchor.x, anchor.y);
      let hint = "APまたは中継器を設置した位置を選択してください。";
      if (next.target === "antenna")
        hint = "「" + next.ap.name + "」から延びるケーブルの先端（アンテナの位置）を選択してください。";
      else if (next.ap)
        hint = "「" + next.ap.name + "」の移動先を選択してください。";
      $("ap-placement-hint").textContent = hint + " Escキーでキャンセル。";
      map.focus({ preventScroll: true });
    } else {
      keyboardPoint = null;
      $("crosshair").hidden = true;
    }
  }
  $("ap-add").onclick = () => {
    if (apPlacement) setAPPlacement(null);
    else if (project.demo) newSurvey(true);
    else setAPPlacement({ ap: null });
  };

  const deviceKindName = (ap) => ap.kind === "repeater" ? "中継器" : "AP";
  const antennaName = (index) => "延長アンテナ " + (index + 1);

  function renderAPMarkers() {
    const layer = $("ap-pins");
    const markers = [];
    function addPin(pos, className, symbol, title, edit) {
      const pin = newNode("button", className, symbol);
      pin.type = "button";
      pin.style.left = pos.x * 100 + "%";
      pin.style.top = pos.y * 100 + "%";
      pin.onfocus = () => {
        if (pin.matches(":focus-visible")) camera.reveal(pos.x, pos.y);
      };
      pin.title = title;
      pin.setAttribute("aria-label", title);
      pin.onclick = () => {
        if (apPlacement) return;
        if (project.demo) {
          displayDialog("設置位置", "wifi", '<p id="demo-ap-description"></p>');
          $("demo-ap-description").textContent = title;
        } else edit();
      };
      markers.push(pin);
    }
    // The view can omit antenna records. Always edit the complete stored device.
    const stored = new Map((project?.accessPoints || []).map((ap) => [ap.id, ap]));
    for (const device of visibleAccessPoints()) {
      const ap = stored.get(device.id);
      const repeater = ap.kind === "repeater";
      addPin(ap, repeater ? "ap-pin repeater-pin" : "ap-pin", repeater ? "中継" : "AP",
        deviceKindName(ap) + " " + ap.name + " · " + ap.bssid, () => editAP(ap, ap));
      for (const [index, antenna] of (device.antennas || []).entries())
        addPin(antenna, "ap-pin antenna-pin", "A" + (index + 1),
          ap.name + " · " + antennaName(index), () => editAntenna(ap, antenna, index));
    }
    layer.replaceChildren(...markers);
    layer.hidden = !markers.length;
  }

  function renderObstructionPins(estimate) {
    const layer = $("obstruction-pins");
    const status = $("obstruction-status");
    const groups = new Map();
    for (const candidate of estimate?.candidates || []) {
      const key = candidate.x + "," + candidate.y;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(candidate);
    }
    const pins = [...groups.values()].map((group) => {
      const { x, y, name } = group[0];
      const pin = newNode("button", "obstruction-pin");
      pin.type = "button";
      pin.innerHTML = icon("alert");
      pin.style.left = x * 100 + "%";
      pin.style.top = y * 100 + "%";
      pin.onfocus = () => {
        if (pin.matches(":focus-visible")) camera.reveal(x, y);
      };
      pin.classList.toggle("below", y < 0.13);
      pin.title = "障害候補 · " + (name || "測定地点");
      pin.setAttribute("aria-label", pin.title + "（" + group.length + " AP）");
      pin.onclick = () => {
        if (!apPlacement) obstructionDetails(group);
      };
      return pin;
    });
    layer.replaceChildren(...pins);
    layer.hidden = !pins.length;
    status.hidden = !estimate;
    if (!estimate) return;
    const threshold = SurveyMap.obstructionThresholdDb;
    status.textContent = estimate.checks
      ? "障害候補 " + pins.length + " 地点。比較した " + estimate.checks +
        " 件のうち、推定より " + threshold + " dB以上弱い測定地点を表示します。"
      : "障害候補の比較には、同じBSSIDをAPからの距離を変えて4地点以上で測定してください。";
  }

  function obstructionDetails(group) {
    displayDialog("電波の障害候補", "alert",
      '<p id="obstruction-location"></p><div class="obstruction-results" id="obstruction-results"></div>',
    );
    $("obstruction-location").textContent = (group[0].name || "この測定地点") +
      "で、同じAPの他の測定地点から推定した信号より弱い値が記録されました。";
    const values = new Map((project.accessPoints || []).map((ap) => [ap.id, ap.name]));
    const oneDecimal = (number) => Math.round(number * 10) / 10;
    for (const candidate of group) {
      const section = newNode("section");
      const title = newNode("h3", "", values.get(candidate.apId) || candidate.bssid);
      const list = newNode("dl", "detail-data");
      for (const [key, value] of [
        ["BSSID", candidate.bssid],
        ["実測RSSI", dbm(candidate.observed) + " dBm"],
        ["他地点からの推定RSSI", dbm(oneDecimal(candidate.expected)) + " dBm"],
        ["信号の差", oneDecimal(candidate.loss) + " dB弱い"],
      ]) list.append(newNode("dt", "", key), newNode("dd", "", value));
      section.append(title, list);
      $("obstruction-results").append(section);
    }
  }

  function editAP(pos, previous = null) {
    const projectId = project.id;
    const { networks } = AtlasMetrics.accessPointReadings(project);
    displayDialog(previous ? deviceKindName(previous) + "の設定" : "AP・中継器を追加", "wifi",
      '<form id="ap-form">' +
        '<label class="field">機器の種類<select id="ap-kind"><option value="ap">アクセスポイント（AP）</option><option value="repeater">中継器</option></select></label>' +
        '<label class="field" id="ap-observed-field">観測したAP<select id="ap-observed"></select></label>' +
        '<label class="field">BSSID<input id="ap-bssid" required maxlength="17" placeholder="例：a0:b1:c2:d3:e4:f5" aria-describedby="ap-bssid-hint" autocomplete="off" spellcheck="false"><small id="ap-bssid-hint" hidden>中継器から送信される電波のBSSIDを指定してください。</small></label>' +
        '<label class="field">表示名<input id="ap-name" maxlength="160" placeholder="省略するとSSIDまたはBSSIDを使用"></label>' +
        '<div id="ap-antennas" class="ap-antenna-list" hidden></div>' +
        '<label class="ap-cable-choice"><input type="checkbox" id="ap-add-antenna">保存後に延長アンテナを配置</label>' +
        '<div class="dialog-btns ap-editor-actions"><button id="ap-delete" class="btn danger" type="button" hidden>削除</button>' +
        '<button id="ap-move" class="btn" type="button" hidden>位置を変更</button>' +
        '<button class="btn primary" type="submit">保存</button></div></form>',
    );
    const observed = $("ap-observed"), bssid = $("ap-bssid"), name = $("ap-name");
    const kind = $("ap-kind");
    kind.value = previous?.kind || "ap";
    kind.onchange = () => { $("ap-bssid-hint").hidden = kind.value !== "repeater"; };
    kind.onchange();
    const used = new Set((project.accessPoints || []).filter((ap) => ap.id !== previous?.id).map((ap) => ap.bssid));
    const candidates = [...networks.values()]
      .filter((network) => !used.has(network.bssid))
      .sort((a, b) => (a.ssid || a.bssid).localeCompare(b.ssid || b.bssid, "ja"));
    $("ap-observed-field").hidden = !candidates.length;
    observed.append(
      new Option("APを選ぶか、BSSIDを入力", ""),
      ...candidates.map((network) => new Option(
        [network.ssid, network.band && network.band + " GHz", network.bssid].filter(Boolean).join(" · "),
        network.bssid,
      )),
    );
    bssid.value = previous?.bssid || "";
    name.value = previous?.name || "";
    observed.value = previous?.bssid || "";
    if (!observed.value) observed.value = "";
    observed.onchange = () => {
      if (observed.value) bssid.value = observed.value;
    };
    bssid.oninput = () => {
      observed.value = AtlasStore.normalizeBSSID(bssid.value) || "";
      if (!observed.value) observed.selectedIndex = 0;
    };
    $("ap-form").onsubmit = (event) => {
      event.preventDefault();
      runDialog(async () => {
        const address = AtlasStore.normalizeBSSID(bssid.value);
        if (!address) throw new Error("機器のBSSIDを半角のMACアドレスで入力してください。");
        const label = name.value.trim() || networks.get(address)?.ssid?.slice(0, 160).trim() || address;
        const id = previous?.id ?? crypto.randomUUID();
        const extend = $("ap-add-antenna").checked;
        const repeater = kind.value === "repeater";
        await editProject(projectId, (current) => {
          const aps = current.accessPoints || [];
          if (aps.some((item) => item.bssid === address && item.id !== id))
            throw new Error("このBSSIDの機器は登録済みです。図面上の機器を選んで編集してください。");
          const stored = previous && aps.find((item) => item.id === id);
          if (previous && !stored) throw new Error("この機器は削除されています。");
          const ap = { ...(stored || { id, x: pos.x, y: pos.y }), bssid: address, name: label };
          if (repeater) ap.kind = "repeater";
          else delete ap.kind;
          return { accessPoints: previous ? aps.map((item) => item.id === id ? ap : item) : [...aps, ap] };
        });
        dialog.close();
        if (project?.id !== projectId) return;
        const ap = project.accessPoints.find((item) => item.id === id);
        if (extend) setAPPlacement({ ap, target: "antenna" });
        const hidden = repeater && !$("show-repeaters").checked;
        toast(deviceKindName(ap) + "を保存しました。" + (hidden ? "中継器は表示設定で非表示になっています。" : ""));
      });
    };
    if (!previous) return;
    const list = $("ap-antennas");
    for (const [index, antenna] of (previous.antennas || []).entries()) {
      const link = newNode("button", "btn small", antennaName(index));
      link.type = "button";
      link.onclick = () => editAntenna(previous, antenna, index);
      list.append(link);
      list.hidden = false;
    }
    $("ap-move").hidden = $("ap-delete").hidden = false;
    $("ap-move").onclick = () => {
      dialog.close();
      setAPPlacement({ ap: previous });
    };
    $("ap-delete").onclick = () => {
      displayDialog("この" + deviceKindName(previous) + "を削除しますか", "wifi",
        (previous.antennas?.length ? '<p>この機器に接続した延長アンテナとケーブルも削除されます。</p>' : '') +
        '<div class="dialog-btns"><button class="btn" id="ap-back">戻る</button><button class="btn danger" id="ap-delete-confirm">削除する</button></div>');
      $("ap-back").onclick = () => editAP(previous, previous);
      $("ap-delete-confirm").onclick = () => runDialog(async () => {
        await editProject(projectId, (current) => ({
          accessPoints: (current.accessPoints || []).filter((ap) => ap.id !== previous.id),
        }));
        dialog.close();
        toast(deviceKindName(previous) + "を削除しました。");
      });
    };
  }

  function changePlacedDevice(projectId, id, update) {
    return editProject(projectId, (current) => {
      const devices = current.accessPoints || [];
      const stored = devices.find((item) => item.id === id);
      if (!stored) throw new Error("この機器は削除されています。");
      const next = update(stored);
      return { accessPoints: devices.map((item) => item.id === id ? next : item) };
    });
  }

  function editAntenna(ap, antenna, index) {
    const projectId = project.id;
    displayDialog(antennaName(index), "wifi",
      '<p id="antenna-parent"></p><div class="dialog-btns ap-editor-actions">' +
      '<button id="antenna-delete" class="btn danger">削除</button><button id="antenna-device" class="btn">機器の設定</button>' +
      '<button id="antenna-move" class="btn primary">位置を変更</button></div>');
    $("antenna-parent").textContent = "ケーブルの接続元は「" + ap.name + "」（" + deviceKindName(ap) + "）です。";
    $("antenna-device").onclick = () => editAP(ap, ap);
    $("antenna-move").onclick = () => {
      dialog.close();
      setAPPlacement({ ap, target: "antenna", antenna });
    };
    $("antenna-delete").onclick = () => {
      displayDialog("この延長アンテナを削除しますか", "wifi",
        '<p id="antenna-delete-name"></p><div class="dialog-btns"><button id="antenna-back" class="btn">戻る</button>' +
        '<button id="antenna-delete-confirm" class="btn danger">削除する</button></div>');
      $("antenna-delete-name").textContent = ap.name + " の" + antennaName(index) + "とケーブルを削除します。";
      $("antenna-back").onclick = () => editAntenna(ap, antenna, index);
      $("antenna-delete-confirm").onclick = () => runDialog(async () => {
        await changePlacedDevice(projectId, ap.id, (stored) => {
          const updated = { ...stored, antennas: (stored.antennas || []).filter((item) => item.id !== antenna.id) };
          if (!updated.antennas.length) delete updated.antennas;
          return updated;
        });
        dialog.close();
        toast("延長アンテナを削除しました。");
      });
    };
  }
  async function readRadio() {
    let payload;
    try {
      const response = await fetch("/api/reading", { cache: "no-store" });
      payload = await response.json();
    } catch {
      throw new Error(
        "計測機能に接続できません。Signal Atlasを起動し直してください。",
      );
    }
    if (!payload.ok) throw new Error(payload.error || "計測に失敗しました。");
    return payload.reading;
  }
  function checkNetwork(readings) {
    for (const key of ["ssid", "bssid"]) {
      if (new Set(readings.map((r) => r[key]).filter(Boolean)).size > 1)
        throw new Error(
          "接続先が途中で変わりました。同じアクセスポイントに接続するか、新規調査を作成してください。",
        );
    }
  }
  async function measure() {
    const samples = [];
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((resolve) => setTimeout(resolve, 350));
      $("submit-reading").textContent = "測定中 " + (i + 1) + " / 3";
      samples.push(await readRadio());
    }
    const prior = project.points.filter((p) =>
      ["iw", "CoreWLAN", "WLAN"].includes(p.source),
    );
    checkNetwork([...prior, ...samples]);
    samples.sort((a, b) => a.rssi - b.rssi);
    return {
      ...samples[1],
      ssid: samples.find((r) => r.ssid)?.ssid || null,
      bssid: samples.find((r) => r.bssid)?.bssid || null,
    };
  }
  function replaceScan(scans, scan) {
    const key = AtlasStore.scanPlaceKey(scan.place);
    return [
      ...(scans || []).filter((s) => AtlasStore.scanPlaceKey(s.place) !== key),
      scan,
    ];
  }
  function recordPoint(pos, defaultName = "") {
    if (project.demo) {
      displayDialog(
        "この図面で調査を始める",
        "pin",
        '<p>表示中の地点はサンプルです。同じ図面で空の調査を作り、選んだ位置に最初の測定を記録できます。</p><form id="copy-form"><label class="field">調査名<input id="copy-name" required maxlength="160"></label><button class="btn primary" type="submit">新しい調査で測定</button></form>',
      );
      $("copy-name").value = project.name + " の調査";
      $("copy-form").onsubmit = (e) => {
        e.preventDefault();
        runDialog(async () => {
          const next = {
            id: crypto.randomUUID(),
            name: $("copy-name").value.trim(),
            plan: project.plan,
            points: [],
            demo: false,
          };
          await addProject(next);
          recordPoint(pos);
        });
      };
      return;
    }
    const projectId = project.id;
    const metric = AtlasMetrics.metrics.find(
      (m) => m.id === mapView.metricId(),
    );
    const runPerformance =
      metric &&
      (metric.group === "active" ||
        ["slowDownload", "slowUpload"].includes(metric.id));
    let mode = "scan";
    displayDialog(
      "測定地点を記録",
      "pin",
      '<p>選んだ地点に移動してから、電波強度を記録してください。</p><form id="record-form"><label class="field">地点名<input id="point-name" required maxlength="160"></label><div class="mode-tabs"><button id="scan-mode" type="button" aria-pressed="true">周辺スキャン</button><button id="auto-mode" type="button" aria-pressed="false">接続中Wi-Fi</button><button id="manual-mode" type="button" aria-pressed="false">手入力</button></div><p id="auto-note">この端末の接続中のWi-Fiを3回測定し、中央値を記録します。</p><label class="field" id="manual-field" hidden>電波強度（dBm）<input id="manual-value" type="number" step="1" min="-127" max="-1" placeholder="例：-65"></label><button type="submit" id="submit-reading" class="btn primary"></button></form>',
    );
    $("point-name").value =
      defaultName ||
      "測定地点 " + String(project.points.length + 1).padStart(2, "0");
    const submitLabel = () => {
      if (!$("submit-reading")) return;
      $("submit-reading").textContent = runPerformance
        ? "地点を記録して通信テストへ"
        : mode === "manual"
          ? "記録する"
          : "この地点で測定して記録";
    };
    const changeMode = (next) => {
      mode = next;
      const manual = next === "manual";
      $("scan-mode").setAttribute("aria-pressed", String(mode === "scan"));
      $("auto-mode").setAttribute("aria-pressed", String(mode === "auto"));
      $("auto-note").textContent =
        mode === "scan"
          ? "現在地で周辺のアクセスポイントをスキャンし、電波強度・ノイズ・周波数帯・PHYモードなどをこの地点に記録します。"
          : "接続中Wi-Fiの電波強度を3回測定し、取得できた送信リンク速度を記録します。";
      $("manual-mode").setAttribute("aria-pressed", String(manual));
      $("manual-field").hidden = !manual;
      $("manual-value").disabled = !manual;
      $("manual-value").required = manual;
      $("auto-note").hidden = manual;
      $("dialog-error").hidden = true;
      submitLabel();
      if (manual) $("manual-value").focus();
    };
    $("scan-mode").onclick = () => changeMode("scan");
    $("auto-mode").onclick = () => changeMode("auto");
    $("manual-mode").onclick = () => changeMode("manual");
    changeMode("scan");
    $("record-form").onsubmit = (e) => {
      e.preventDefault();
      runDialog(async () => {
        const name = $("point-name").value.trim();
        if (!name) throw new Error("地点名を入力してください。");
        if (mode === "scan") {
          $("submit-reading").textContent = "周辺をスキャン中…";
          try {
            const { scan, notice } = await radioPanel.capturePoint({
              ...pos,
              name,
            });
            const strongest = scan.networks.reduce(
              (best, n) => (!best || n.rssi > best.rssi ? n : best),
              null,
            );
            const point = {
              ...pos,
              name,
              source: strongest ? "scan" : "site",
              time: scan.scannedAt,
              ssid: strongest?.ssid ?? null,
              bssid: strongest?.bssid ?? null,
              rssi: strongest?.rssi ?? null,
            };
            if (strongest) {
              const link = await readRadio().catch(() => null);
              if (Number.isFinite(link?.txRateMbps) && link.txRateMbps > 0) {
                point.measures = { txRateMbps: link.txRateMbps };
                point.measureMeta = {
                  txRateMbps: {
                    time: new Date().toISOString(),
                    source: link.source,
                    ssid: link.ssid,
                    bssid: link.bssid,
                  },
                };
              }
            }
            await editProject(projectId, (current) => ({
              radioScans: replaceScan(current.radioScans, scan),
              points: [...current.points, point],
            }));
            radioPanel.selectPoint(pos);
            if (runPerformance) pointTests(point, projectId);
            else dialog.close();
            toast(
              name +
                " に周辺スキャン " +
                scan.networks.length +
                " 件を記録しました。" +
                notice,
            );
          } finally {
            submitLabel();
          }
          return;
        }
        let reading;
        try {
          reading =
            mode === "auto"
              ? await measure()
              : {
                  rssi: Number($("manual-value").value),
                  source: "manual",
                  ssid: null,
                  bssid: null,
                };
        } finally {
          submitLabel();
        }
        const point = {
          ...pos,
          ...reading,
          name,
          time: new Date().toISOString(),
        };
        if (
          mode === "auto" &&
          Number.isFinite(reading.txRateMbps) &&
          reading.txRateMbps > 0
        ) {
          point.measures = { txRateMbps: reading.txRateMbps };
          point.measureMeta = {
            txRateMbps: {
              source: reading.source,
              time: point.time,
              ssid: point.ssid,
              bssid: point.bssid,
            },
          };
        }
        delete point.txRateMbps;
        await editProject(projectId, (current) => ({
          points: [...current.points, point],
        }));
        if (runPerformance) pointTests(point, projectId);
        else dialog.close();
        toast(name + " に " + dbm(reading.rssi) + " dBm を記録しました。");
      });
    };
  }
  function pointTests(p, projectId, importedScan = null) {
    let target = p;
    AtlasPointTests.show({
      point: p,
      metricId: mapView.metricId(),
      displayDialog,
      runDialog,
      readRadio,
      async save(values, meta) {
        let updated;
        await editProject(projectId, (current) => {
          // A scan-only backup acquires its first point when the first test
          // result is actually saved. Closing the dialog leaves it untouched.
          const createPoint = importedScan && current.radioScans?.includes(importedScan);
          if (!createPoint && !current.points.includes(target))
            throw new Error(
              "この記録が変更されました。地点を選び直してください。",
            );
          const measureMeta = { ...target.measureMeta };
          for (const field of Object.keys(values)) measureMeta[field] = meta;
          updated = {
            ...target,
            measures: { ...target.measures, ...values },
            measureMeta,
          };
          return {
            points: createPoint ? [...current.points, updated] :
              current.points.map((row) => row === target ? updated : row),
          };
        });
        target = updated;
        importedScan = null;
        toast("通信テストの結果を " + target.name + " に保存しました。");
      },
      back() {
        const index = project.points.indexOf(target);
        if (index >= 0) details(index);
        else dialog.close();
      },
    });
  }
  function details(i) {
    const p = project?.points[i];
    if (!p) return;
    const projectId = project.id;
    selected = i;
    draw();
    displayDialog(
      p.name,
      "pin",
      '<div class="dialog-reading" id="detail-value"></div><dl class="detail-data" id="detail-data"></dl><div class="dialog-btns" id="detail-actions"></div>',
    );
    const mapDetail = view === "map";
    if (mapDetail) {
      $("detail-value").classList.add("metric-reading");
      $("detail-value").append(
        newNode("small", "", mapView.label()),
        newNode("strong", "", mapView.describePoint(p)),
      );
    } else if (Number.isFinite(p.rssi)) {
      $("detail-value").append(
        document.createTextNode(dbm(p.rssi)),
        newNode("small", "", "dBm"),
      );
    } else {
      $("detail-value").textContent = "未測定";
    }
    const fields = [
      ["記録番号", String(i + 1).padStart(2, "0")],
      ["測定日時", formatDate(p)],
      ["取得方法", sourceName[p.source]],
      ["この記録の電波強度", Number.isFinite(p.rssi) ? dbm(p.rssi) + " dBm" : "未測定"],
      ["SSID", p.ssid || "取得情報なし"],
      ["BSSID", p.bssid || "取得情報なし"],
    ];
    fields.forEach(([k, v]) =>
      $("detail-data").append(newNode("dt", "", k), newNode("dd", "", v)),
    );
    if (
      !project.demo ||
      project.radioScans?.some(
        (s) => AtlasStore.scanPlaceKey(s.place) === AtlasStore.scanPlaceKey(p),
      )
    ) {
      const graphs = newNode("button", "text-btn", "この地点のSSID一覧を見る");
      graphs.onclick = () => {
        dialog.close();
        navigate("radio");
        radioPanel.selectPoint(p);
        window.scrollTo(0, 0);
      };
      $("detail-data").after(graphs);
    }
    if (!project.demo) {
      const remove = newNode("button", "btn danger", "記録を削除");
      remove.onclick = () => {
        displayDialog(
          "この記録を削除しますか",
          "pin",
          '<p id="remove-text"></p><div class="dialog-btns"><button id="keep" class="btn">戻る</button><button id="remove" class="btn danger">削除する</button></div>',
        );
        $("remove-text").textContent = p.name + " の測定記録を削除します。";
        $("keep").onclick = () => details(i);
        $("remove").onclick = () =>
          runDialog(async () => {
            await editProject(projectId, (current) => ({
              points: current.points.filter((point) => point !== p),
            }));
            dialog.close();
            toast("記録を削除しました。");
          });
      };
      const retry = newNode("button", "btn primary", "同じ地点で再測定");
      retry.onclick = () => recordPoint({ x: p.x, y: p.y }, p.name);
      const test = newNode("button", "btn", "この地点で通信テスト");
      test.onclick = () => pointTests(p, projectId);
      $("detail-actions").append(remove, retry, test);
    } else {
      const use = newNode("button", "btn", "この地点で調査を始める");
      use.onclick = () => recordPoint({ x: p.x, y: p.y });
      $("detail-actions").append(use);
    }
  }
  function choose(pos) {
    if (!planImage) return;
    if (apPlacement) {
      const { ap, target, antenna, projectId } = apPlacement;
      setAPPlacement(null);
      if (project?.id !== projectId) return;
      if (!ap) {
        editAP(pos);
        return;
      }
      changePlacedDevice(projectId, ap.id, (stored) => {
        if (target !== "antenna") return { ...stored, ...pos };
        const ends = stored.antennas || [];
        if (!antenna) return { ...stored, antennas: [...ends, { id: crypto.randomUUID(), ...pos }] };
        if (!ends.some((item) => item.id === antenna.id)) throw new Error("この延長アンテナは削除されています。");
        return { ...stored, antennas: ends.map((item) => item.id === antenna.id ? { ...item, ...pos } : item) };
      }).then(() => {
        if (project?.id !== projectId) return;
        if (target !== "antenna") return toast(deviceKindName(ap) + "の位置を変更しました。");
        const hidden = !$("show-antennas").checked || (ap.kind === "repeater" && !$("show-repeaters").checked);
        toast("延長アンテナの位置を保存しました。" + (hidden ? "表示設定でケーブルと接続元の機器を表示できます。" : ""));
      }, (error) => toast(error.message));
      return;
    }
    const rect = map.getBoundingClientRect();
    let nearest = null,
      distance = 11;
    if ($("show-pins").checked)
      project.points.forEach((p, i) => {
        const d = Math.hypot(
          (p.x - pos.x) * rect.width,
          (p.y - pos.y) * rect.height,
        );
        if (d <= distance) {
          nearest = i;
          distance = d;
        }
      });
    if (nearest !== null) {
      details(nearest);
      return;
    }
    const site =
      $("show-pins").checked && mapView.pointAt(pos, rect.width, rect.height);
    if (site) {
      displayDialog(
        site.name || "スキャン地点",
        "pin",
        '<p id="scan-site-value"></p><div class="dialog-btns"><button class="btn" id="site-networks">この地点のSSID一覧</button><button class="btn primary" id="site-retry">この地点で測定</button></div>',
      );
      $("scan-site-value").textContent =
        mapView.label() + "　" + mapView.describePoint(site);
      $("site-networks").onclick = () => {
        dialog.close();
        navigate("radio");
        radioPanel.selectPoint(site);
      };
      $("site-retry").onclick = () =>
        recordPoint({ x: site.x, y: site.y }, site.name);
      const scan = project.radioScans?.find(s => s.place?.x === site.x && s.place?.y === site.y);
      if (!project.demo && scan) {
        const test = newNode("button", "btn", "この地点で通信テスト");
        $("site-retry").after(test);
        test.onclick = () => pointTests({
          x: site.x, y: site.y, name: scan.place.name, time: scan.scannedAt,
          source: "site", rssi: null, ssid: null, bssid: null,
        }, project.id, scan);
      }
    } else recordPoint(pos);
  }
  map.onclick = (e) => {
    const r = map.getBoundingClientRect();
    choose({
      x: Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)),
      y: Math.max(0, Math.min(1, (e.clientY - r.top) / r.height)),
    });
  };
  map.onkeydown = (e) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (["+", "=", "-", "0"].includes(e.key)) {
      e.preventDefault();
      if (e.key === "0") camera.reset();
      else stepZoom(e.key !== "-");
      return;
    }
    if (
      ![
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Enter",
        " ",
      ].includes(e.key)
    )
      return;
    e.preventDefault();
    keyboardPoint ??= camera.centerPoint();
    if (["Enter", " "].includes(e.key)) {
      choose({ ...keyboardPoint });
      return;
    }
    const axis = ["ArrowUp", "ArrowDown"].includes(e.key) ? "y" : "x";
    keyboardPoint[axis] = Math.max(
      0,
      Math.min(
        1,
        keyboardPoint[axis] +
          (["ArrowLeft", "ArrowUp"].includes(e.key) ? -0.02 : 0.02) / camera.scale,
      ),
    );
    const cursor = $("crosshair");
    camera.reveal(keyboardPoint.x, keyboardPoint.y);
    cursor.hidden = false;
    cursor.style.left = keyboardPoint.x * 100 + "%";
    cursor.style.top = keyboardPoint.y * 100 + "%";
  };
  $("help").onclick = () =>
    displayDialog(
      "使い方",
      "wifi",
      "<ol><li>「新規調査」で調査名と間取り図を指定します。</li><li>調べたい場所に移動し、図面上の現在地をクリックします。</li><li>「周辺スキャン」でその地点の周辺電波を記録します。マップ上部で23の表示項目を選べます。速度は地点の詳細から「この地点で通信テスト」で測定します。他の端末で測った値は「手入力」で記録できます。</li></ol><p>周辺のWi-Fiを比べるには、「SSID一覧」で「周辺をスキャン」を押してグラフを開きます。各グラフの「内訳」で電波ごとの表示を切り替えられます。「リアルタイム計測を開始」で一覧とグラフを自動更新します。</p><p>RSSIは0に近いほど強い値です。丸印は測定地点です。信号レベルや速度の色は周辺の測定値から推定します。周波数帯・PHYモード・問題判定の色は最寄りの地点の結果を示します。横線入りの白い丸は未測定です。壁や遮蔽物は計算に含めていません。</p><p>調査はこの端末内に保存されます。「書き出し」の調査データ（JSON）で図面と全記録をバックアップできます。</p>",
    );
  const radioPanel = AtlasRadioPanel.create({
    readRadio,
    onPoint: details,
    focusInventory() {
      navigate("radio");
      window.scrollTo(0, 0);
      $("tab-radio").focus();
    },
    notify: toast,
    async saveScan(projectId, scan) {
      if (project?.id !== projectId || project.demo) return;
      await editProject(projectId, (current) => ({
        radioScans: replaceScan(current.radioScans, scan),
      }));
    },
  });
  const mapView = AtlasMapView.create({
    onChange() {
      if (!project) return;
      renderAPMode();
      renderMetricSummary();
      draw();
    },
  });
  async function start() {
    route();
    let id;
    try {
      [projects, id] = await Promise.all([
        AtlasStore.listProjects(),
        AtlasStore.getActive(),
      ]);
    } catch (error) {
      toast(error.message);
    }
    projectsLoaded = true;
    $("new").disabled = false;
    const initial = projects.find((p) => p.id === id) || projects[0] || null;
    useProject(initial, Boolean(initial && initial.id !== id));
  }
  start();
})();
