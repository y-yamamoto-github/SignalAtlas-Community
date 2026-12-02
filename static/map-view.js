(() => {
  "use strict";

  const groupNames = {
    passive: "パッシブスキャン",
    active: "アクティブスキャン",
    issues: "トラブルシューティング",
  };
  const neutralColors = ["#e7ebba", "#c0dba3", "#7fbdaa", "#479c9e", "#396684"];
  const issueCategories = [
    { value: 0, label: "基準内", color: "#58a693" },
    { value: 1, label: "問題あり", color: "#dc6354" },
  ];
  const number = new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 2 });
  const $ = (id) => document.getElementById(id);

  function labelNumber(value) {
    return number.format(value).replace("-", "−");
  }

  function scaleFor(metric, state, rows) {
    if (metric.type === "issue")
      return { type: "issue", categories: issueCategories };
    if (metric.type === "category") {
      const selected = state[metric.id];
      const categories = selected
        ? metric.categories.filter(
            (c) => c.value === selected || c.value === "absent",
          )
        : metric.categories;
      return { type: "category", categories };
    }
    const good = SurveyMap.defaultScale.colors;
    const colors =
      metric.id === "apCount" || metric.higherIsBetter == null
        ? neutralColors
        : metric.higherIsBetter
          ? good
          : good.slice().reverse();
    return {
      type: "numeric",
      domain: AtlasMetrics.numericDomain(metric, rows),
      colors,
    };
  }

  function legendEntries(scale, metric) {
    if (scale.type !== "numeric") return scale.categories;
    const [low, high] = scale.domain;
    const steps = metric.id === "apCount" ? 4 : 5;
    return Array.from({ length: steps + 1 }, (_, i) => {
      const value = i === steps ? high : low + (i / steps) * (high - low);
      const limit = i === steps ? "≥" : i === 0 && low !== 0 ? "≤" : "";
      return {
        value,
        label: limit + labelNumber(value),
        color: SurveyMap.colorForValue(value, scale),
      };
    });
  }

  function thresholdText(metric, value) {
    if (!metric.threshold) return "";
    const v = labelNumber(value) + " " + metric.threshold.unit;
    if (metric.id === "apCount") return v + " 以上を集計";
    return (
      (metric.id === "highNoise" ? v + " 超" : v + " 未満") + "を問題と判定"
    );
  }

  function collectionHint(metric) {
    const id = metric.id;
    if (id === "rssi" || id === "lowRssi")
      return "図面の現在地を選び、RSSIを記録してください。";
    if (id === "txRateMbps")
      return "地点の詳細から「この地点で通信テスト」を開き、リンク速度を取得してください。";
    if (
      metric.group === "active" ||
      id === "slowDownload" ||
      id === "slowUpload"
    )
      return "地点の詳細から「この地点で通信テスト」を開き、該当する測定を行ってください。";
    return "図面上の現在地で「周辺スキャン」を選ぶか、「SSID一覧」で測定地点を指定して周辺をスキャンしてください。必要な情報をAPやOSが返さない場合は未測定のままです。";
  }

  function describe(row, descriptor) {
    if (!row || row.value === null) return "未測定";
    const { scale, unit } = descriptor;
    if (scale.type === "numeric")
      return [labelNumber(row.value), unit].filter(Boolean).join(" ");
    const category = scale.categories.find((c) => c.value === row.value);
    const observed =
      Number.isFinite(row.observed) && scale.type === "issue"
        ? "（" +
          labelNumber(row.observed) +
          " " +
          descriptor.thresholdUnit +
          "）"
        : "";
    return (category?.label || "未測定") + observed;
  }

  function availability(rows) {
    const all = new Set(),
      known = new Set();
    for (const row of rows) {
      const key = row.x + "," + row.y;
      all.add(key);
      if (row.value !== null) known.add(key);
    }
    return { known: known.size, total: all.size };
  }

  function renderLegend(descriptor) {
    const host = $("metric-legend");
    const title = document.createElement("strong");
    title.id = "metric-legend-title";
    title.textContent = descriptor.title;
    let strip;
    if (descriptor.scale.type === "numeric") {
      strip = document.createElement("div");
      strip.className = "metric-scale";
      const bar = document.createElement("div");
      bar.className = "metric-gradient";
      bar.style.backgroundImage =
        "linear-gradient(90deg, " + descriptor.scale.colors.join(", ") + ")";
      const ticks = document.createElement("div");
      ticks.className = "metric-ticks";
      for (const item of descriptor.legend) {
        const tick = document.createElement("span");
        tick.textContent = item.label;
        ticks.append(tick);
      }
      strip.append(bar, ticks);
    } else {
      strip = document.createElement("div");
      strip.className = "metric-swatches";
      for (const item of descriptor.legend) {
        const label = document.createElement("span"),
          swatch = document.createElement("i");
        swatch.style.backgroundColor = item.color;
        label.append(swatch, document.createTextNode(item.label));
        strip.append(label);
      }
    }
    const missing = document.createElement("span");
    missing.className = "metric-missing";
    missing.textContent = "未測定";
    host.replaceChildren(title, strip, missing);
  }

  function create({ onChange } = {}) {
    const selector = $("map-metric"),
      ssids = $("metric-ssid"),
      category = $("metric-category"),
      input = $("metric-threshold");
    const thresholds = {};
    const filters = { ssid: null, band: null, phy: null, thresholds };
    let project, descriptor;
    for (const [key, title] of Object.entries(groupNames)) {
      const group = document.createElement("optgroup");
      group.label = title;
      for (const metric of AtlasMetrics.metrics.filter((m) => m.group === key))
        group.append(new Option(metric.label, metric.id));
      selector.append(group);
    }
    selector.value = "rssi";
    const current = () =>
      AtlasMetrics.metrics.find((m) => m.id === selector.value);

    function render() {
      if (!project) return;
      const metric = current();
      const state = {
        ssid: metric.supportsSsid ? filters.ssid : null,
        thresholds,
        band: metric.id === "band" ? filters.band : null,
        phy: metric.id === "phy" ? filters.phy : null,
      };
      const context = [];
      if (metric.supportsSsid)
        context.push(
          state.ssid === null ? "すべてのSSID" : "SSID " + state.ssid,
        );
      $("metric-ssid-wrap").hidden = !metric.supportsSsid;
      const categorical = metric.type === "category";
      $("metric-category-wrap").hidden = !categorical;
      if (categorical) {
        const label = metric.id === "band" ? "周波数帯" : "PHYモード";
        $("metric-category-label").textContent = label;
        category.replaceChildren(
          new Option("すべて", ""),
          ...metric.categories
            .filter((c) => c.value !== "absent")
            .map((c) => new Option(c.label, c.value)),
        );
        category.value = filters[metric.id] || "";
        if (category.value)
          context.push(label + " " + category.selectedOptions[0].text);
      }
      $("metric-threshold-wrap").hidden = !metric.threshold;
      if (metric.threshold) {
        const threshold = thresholds[metric.id] ?? metric.threshold.default;
        $("metric-threshold-label").textContent =
          metric.id === "apCount" ? "集計する信号の下限" : "問題と判定する境界";
        input.min = metric.threshold.min;
        input.max = metric.threshold.max;
        input.step = metric.threshold.step;
        input.value = threshold;
        $("metric-threshold-unit").textContent = metric.threshold.unit;
        context.push(thresholdText(metric, threshold));
      }
      const { points: rows } = AtlasMetrics.evaluate(project, metric.id, state);
      const scale = scaleFor(metric, state, rows);
      const counts = availability(rows);
      const title =
        metric.label +
        (metric.unit && metric.type === "numeric"
          ? "（" + metric.unit + "）"
          : "");
      const status = "表示できる地点 " + counts.known + " / " + counts.total;
      descriptor = {
        id: metric.id,
        label: metric.label,
        unit: metric.unit,
        thresholdUnit: metric.threshold?.unit,
        title,
        scale,
        rows,
        context: context.join(" ・ "),
        status,
        counts,
        legend: legendEntries(scale, metric),
      };
      $("metric-description").textContent = metric.description;
      $("metric-availability").textContent = counts.known
        ? status
        : status +
          "　" +
          (filters.ssid ? "対象SSIDを確認してください。" : "") +
          collectionHint(metric);
      renderLegend(descriptor);
    }

    function change() {
      render();
      if (onChange) onChange();
    }
    selector.addEventListener("change", change);
    ssids.addEventListener("change", () => {
      filters.ssid = ssids.value || null;
      change();
    });
    category.addEventListener("change", () => {
      filters[selector.value] = category.value || null;
      change();
    });
    input.addEventListener("change", () => {
      if (!input.reportValidity()) return;
      thresholds[selector.value] = input.valueAsNumber;
      change();
    });
    function update(next) {
      const changeProject = project?.id !== next?.id;
      if (changeProject) {
        filters.ssid = null;
        filters.band = null;
        filters.phy = null;
      }
      project = next;
      if (!next) {
        descriptor = undefined;
        ssids.replaceChildren();
        $("metric-legend").replaceChildren();
        $("metric-availability").textContent = "";
        return;
      }
      const names = AtlasMetrics.ssids(next);
      if (filters.ssid !== null && !names.includes(filters.ssid))
        filters.ssid = null;
      ssids.replaceChildren(
        new Option("すべてのSSID", ""),
        ...names.map((name) => new Option(name, name)),
      );
      ssids.value = filters.ssid || "";
      render();
    }

    function pointAt(pos, width, height, maxPx = 11) {
      let match = null,
        best = maxPx;
      for (const row of descriptor?.rows || []) {
        const distance = Math.hypot(
          (row.x - pos.x) * width,
          (row.y - pos.y) * height,
        );
        if (distance <= best) {
          match = row;
          best = distance;
        }
      }
      return match;
    }

    function describePoint(point) {
      if (!descriptor || !point) return "未測定";
      const index = project.points.indexOf(point);
      const rows = descriptor.rows;
      const row =
        (index >= 0 && rows.find((r) => r.index === index)) ||
        rows.find((r) => r.x === point.x && r.y === point.y);
      return describe(row, descriptor);
    }
    return Object.freeze({
      update,
      pointAt,
      describePoint,
      options: () => ({ mapMetric: descriptor }),
      label: () => current().label,
      metricId: () => current().id,
      selectedSsid: () => filters.ssid,
    });
  }

  window.AtlasMapView = Object.freeze({ create });
})();
