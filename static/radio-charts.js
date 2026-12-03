(() => {
  "use strict";

  const bandNames = ["2.4", "5", "6"];
  function publicBSSID(bssid) {
    const mac = (bssid || "").trim().toLowerCase().replaceAll("-", ":");
    const isMac = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac);
    const hidden = [
      "00:00:00:00:00:00",
      "ff:ff:ff:ff:ff:ff",
      "02:00:00:00:00:00",
    ];
    return isMac && !hidden.includes(mac) ? mac : null;
  }

  function networkKey(network, index, scannedAt) {
    const mac = publicBSSID(network.bssid);
    if (mac) return "bssid:" + network.band + ":" + mac;
    // Without a BSSID, observations in two separate scans have no reliable identity.
    return "observation:" + scannedAt + ":" + index;
  }

  function ssidLabel(network) {
    if (typeof network.ssid === "string" && network.ssid.trim())
      return network.ssid;
    if (network.ssidStatus === "permission")
      return "SSID未取得（位置情報の許可が必要）";
    return publicBSSID(network.bssid) ? "SSID未取得" : "SSID・BSSID未取得";
  }

  const colors = [
    "#78f5d3",
    "#ffc76d",
    "#78aaff",
    "#fa90b0",
    "#8ee3f9",
    "#c29eff",
    "#ff967d",
    "#b7dc7c",
    "#e9b2f6",
    "#a3c7f0",
    "#f1ec8e",
    "#64c4af",
  ];
  function networkColor(key) {
    let hash = 2166136261;
    for (const char of key)
      hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
    return colors[(hash >>> 0) % colors.length];
  }

  const hours = new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const plot = {
    width: 596,
    height: 257,
    left: 43,
    right: 575,
    top: 29,
    bottom: 211,
  };
  const validRssi = (value) =>
    Number.isInteger(value) && value >= -127 && value < 0;
  const fmt = (value) => String(value).replace("-", "−");

  function node(tag, className, text) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function svg(tag, attrs, text) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs))
      el.setAttribute(key, value);
    if (text !== undefined) el.textContent = text;
    return el;
  }

  function channelMHz(band, channel) {
    if (!Number.isInteger(channel) || channel < 1) return null;
    if (band === "2.4" && channel <= 14)
      return channel === 14 ? 2484 : 2407 + 5 * channel;
    if (band === "5" && channel <= 196)
      return (channel >= 182 ? 4000 : 5000) + 5 * channel;
    if (band === "6" && channel <= 233)
      return channel === 2 ? 5935 : 5950 + 5 * channel;
    return null;
  }

  // A bonded channel's primary frequency does not specify which side is occupied.
  function footprint(network) {
    const primary = channelMHz(network.band, network.channel);
    if (primary === null) return null;
    const width = network.widthMHz;
    if ([5, 10, 20, 22].includes(width)) {
      return {
        primary,
        left: primary - width / 2,
        right: primary + width / 2,
        complete: true,
      };
    }
    if ([40, 80, 160, 320].includes(width)) {
      const center = network.centerMHz;
      const offset = Math.abs(primary - center);
      // For contiguous bonded blocks, the primary 20 MHz segment is offset
      // 10, 30, 50... MHz from the center. Reject an inconsistent center.
      if (
        Number.isFinite(center) &&
        offset >= 10 &&
        offset <= (width - 20) / 2 &&
        (offset - 10) % 20 === 0
      ) {
        return {
          primary,
          left: center - width / 2,
          right: center + width / 2,
          complete: true,
        };
      }
      return {
        primary,
        left: primary - 10,
        right: primary + 10,
        complete: false,
      };
    }
    return { primary, left: primary, right: primary, complete: false };
  }

  function classify(network, band, channel) {
    const ref = channelMHz(band, channel);
    const span = footprint(network);
    if (!span || network.band !== band || ref === null) return "outside";
    if (network.channel === channel) return "same";
    if (span.right > ref - 10 && span.left < ref + 10) return "overlap";
    if (span.complete) return "outside";
    // Even the furthest legal secondary segment of a contiguous block cannot
    // overlap the reference if the distance is >= the full reported width.
    // An unlocated 160 MHz report may represent disjoint 80+80 MHz segments.
    const possibleWidth = band === "2.4" && network.widthMHz == null ? 40 : network.widthMHz;
    if ([40, 80, 320].includes(possibleWidth) && Math.abs(span.primary - ref) >= possibleWidth)
      return "outside";
    return "unknown";
  }

  function recommendationChannels(band) {
    if (band === "2.4") return [1, 6, 11];
    if (band === "5") return defaultChannels(band); // W52 precedes DFS channels.
    if (band !== "6") return [];
    // Japan's lower 6 GHz band has 24 normal 20 MHz primaries. Prefer PSC on ties.
    const channels = Array.from({ length: 24 }, (_, i) => 1 + 4 * i);
    return [...channels.filter((c) => c % 16 === 5), ...channels.filter((c) => c % 16 !== 5)];
  }

  function recommendChannel(scan, band, excludeKey = null) {
    const channels = recommendationChannels(band);
    const radios = new Map();
    let omittedCount = 0;
    let target = null;
    for (const [i, network] of (scan?.networks || []).entries()) {
      if (network.band !== band) continue;
      const key = networkKey(network, i, scan.scannedAt);
      const span = footprint(network);
      if (key === excludeKey && key.startsWith("bssid:")) {
        if (span && validRssi(network.rssi) && (!target || network.rssi > target.rssi))
          target = network;
        continue;
      }
      if (!span || !validRssi(network.rssi)) {
        omittedCount++;
        continue;
      }
      if (!radios.has(key)) radios.set(key, []);
      radios.get(key).push({ network, span, power: 10 ** (network.rssi / 10) });
    }
    const result = {
      best: null, tiedChannels: [], evaluatedCount: channels.length,
      observedCount: radios.size, omittedCount,
    };
    if (!radios.size || !channels.length) return result;

    const candidates = channels.map((channel) => {
      const center = channelMHz(band, channel);
      const candidate = { channel, score: 0, same: 0, overlap: 0, uncertain: 0 };
      for (const observations of radios.values()) {
        // Multiple reports of one BSSID contribute at most once on each candidate.
        let strongest = 0, category = "outside";
        for (const { network, span, power } of observations) {
          const relation = classify(network, band, channel);
          if (relation === "outside") continue;
          const intersection = Math.max(0,
            Math.min(center + 10, span.right) - Math.max(center - 10, span.left));
          let fraction = intersection / 20;
          if (relation === "unknown") {
            // A planning allowance for possible secondary-channel interference.
            fraction = 0.5;
          } else if (!span.complete && span.left === span.right) {
            // No width was supplied; estimate the primary as a 20 MHz segment.
            fraction = 1 - Math.abs(center - span.primary) / 20;
          }
          const contribution = power * fraction;
          if (contribution > strongest) {
            strongest = contribution;
            category = relation;
          }
        }
        candidate.score += strongest;
        if (category !== "outside") candidate[category === "unknown" ? "uncertain" : category]++;
      }
      return candidate;
    });
    const lowest = Math.min(...candidates.map((candidate) => candidate.score));
    // Ignore only floating-point summation noise when comparing linear powers.
    const tied = candidates.filter((candidate) => candidate.score - lowest <= lowest * 1e-12);
    // Keep the current primary on a tie, including when the target uses a wider channel.
    const best = tied.find((candidate) => candidate.channel === target?.channel) || tied[0];
    result.best = best;
    result.tiedChannels = [best.channel, ...tied.filter((candidate) => candidate !== best).map((c) => c.channel)];
    return result;
  }

  function button(text, action, cls) {
    const el = node("button", cls, text);
    el.type = "button";
    el.addEventListener("click", action);
    return el;
  }

  function switches(label, items, selected, change) {
    const group = node("div", "rc-switches");
    group.setAttribute("role", "group");
    group.setAttribute("aria-label", label);
    for (const [value, title] of items) {
      const el = button(title, () => {
        if (value !== selected) change?.(value);
      });
      el.setAttribute("aria-pressed", String(value === selected));
      group.append(el);
    }
    return group;
  }

  function surface(title) {
    const el = node("section", "rc-card card");
    const heading = node("div", "rc-head");
    heading.append(node("h3", "", title));
    el.append(heading);
    return { el, heading };
  }

  function frame(values, title, xLabel, area = plot) {
    const low = Math.min(
      -100,
      ...values.filter(validRssi).map((v) => Math.floor(v / 20) * 20),
    );
    const high = Math.max(
      -20,
      ...values.filter(validRssi).map((v) => Math.ceil(v / 20) * 20),
    );
    const y = (rssi) =>
      area.bottom - ((rssi - low) / (high - low)) * (area.bottom - area.top);
    const graph = svg("svg", {
      viewBox: "0 0 " + area.width + " " + area.height,
      class: "rc-svg",
      role: "img",
      "aria-label": title,
    });
    graph.append(svg("title", {}, title));
    graph.append(
      svg("rect", {
        x: area.left,
        y: area.top,
        width: area.right - area.left,
        height: area.bottom - area.top,
        class: "rc-plot-bg",
      }),
    );
    for (let value = low; value <= high; value += 10) {
      const gridClass =
        value === -70
          ? "rc-guide"
          : value % 20 === 0
            ? "rc-grid"
            : "rc-minor-grid";
      graph.append(
        svg("line", {
          x1: area.left,
          y1: y(value),
          x2: area.right,
          y2: y(value),
          class: gridClass,
        }),
      );
      if (value % 20 === 0 || value === -70)
        graph.append(
          svg(
            "text",
            {
              x: area.left - 8,
              y: y(value) + 4,
              "text-anchor": "end",
              class: value === -70 ? "rc-guide-label" : "rc-tick",
            },
            fmt(value),
          ),
        );
    }
    graph.append(
      svg("text", { x: area.left, y: 15, class: "rc-unit" }, "受信強度 (dBm)"),
      svg(
        "text",
        {
          x: area.right,
          y: area.height - 3,
          "text-anchor": "end",
          class: "rc-unit",
        },
        xLabel,
      ),
    );
    const ticks = (x, text, anchor = "middle") =>
      graph.append(
        svg(
          "text",
          { x, y: area.bottom + 20, "text-anchor": anchor, class: "rc-tick" },
          text,
        ),
      );
    return { graph, y, ticks };
  }

  function makeLine(coords) {
    let path = "",
      start = true;
    for (const p of coords) {
      if (!p) {
        start = true;
        continue;
      }
      path +=
        (start || p.breakBefore ? "M" : "L") +
        p.x.toFixed(2) +
        "," +
        p.y.toFixed(2);
      start = false;
    }
    return svg("path", { d: path, class: "rc-line" });
  }

  function dot(x, y, size, className, title) {
    const circle = svg("circle", { cx: x, cy: y, r: size, class: className });
    if (title) circle.append(svg("title", {}, title));
    return circle;
  }

  function markReading(graph, point, reading) {
    const nearRight = point.x > (plot.left + plot.right) / 2;
    const label = svg(
      "text",
      {
        x: point.x + (nearRight ? -9 : 9),
        y: Math.max(plot.top + 14, point.y - 9),
        class: "rc-direct-reading",
        "text-anchor": nearRight ? "end" : "start",
      },
      units(reading, "dBm"),
    );
    graph.append(label);
    return label;
  }

  function pointChart(holder, points, onPoint) {
    if (!points.length) {
      holder.append(
        node(
          "p",
          "rc-empty",
          "地点を記録すると、測定順に電波強度が表示されます。",
        ),
      );
      return;
    }
    const { graph, y, ticks } = frame(
      points.map((p) => p.rssi),
      "各地点の受信強度（測定順）",
      "測定番号",
    );
    const x = (i) =>
      points.length === 1
        ? (plot.left + plot.right) / 2
        : plot.left + (i / (points.length - 1)) * (plot.right - plot.left);
    const coords = points.map((p, i) => ({ x: x(i), y: y(p.rssi) }));
    const stems = coords.map(
      (p) => `M ${p.x.toFixed(2)} ${plot.bottom} V ${p.y.toFixed(2)}`,
    );
    graph.append(
      svg("path", {
        d: stems.join(" "),
        class: "rc-survey-stems",
        "stroke-width": Math.max(
          1,
          Math.min(9, (plot.right - plot.left) / (points.length * 2)),
        ),
      }),
    );
    if (points.length <= 80) {
      points.forEach((p, i) =>
        graph.append(
          dot(
            x(i),
            y(p.rssi),
            3.6,
            "rc-sample",
            "#" + (p.index + 1) + " " + p.name + "　" + fmt(p.rssi) + " dBm",
          ),
        ),
      );
    }
    const n = Math.min(5, points.length);
    for (let t = 0; t < n; t++) {
      const i = Math.round((t / Math.max(1, n - 1)) * (points.length - 1));
      ticks(x(i), String(points[i].index + 1));
    }
    let selected = points.length - 1;
    const active = dot(
      x(selected),
      y(points[selected].rssi),
      5.5,
      "rc-current",
    );
    const guide = svg("line", {
      y1: plot.top,
      y2: plot.bottom,
      class: "rc-pick-guide",
    });
    graph.append(guide, active);
    let annotation;
    const control = node("div", "rc-point");
    const label = node("label", "rc-point-selector");
    const range = node("input");
    range.type = "range";
    range.min = 1;
    range.max = points.length;
    range.step = 1;
    range.disabled = points.length === 1;
    range.setAttribute("aria-label", "詳細を表示する測定番号");
    const value = node("span", "rc-picked");
    label.append(value, range);
    const open = button(
      "地点の詳細",
      () => onPoint?.(points[selected].index),
      "rc-detail-btn",
    );
    function select(index) {
      selected = Math.max(0, Math.min(points.length - 1, index));
      const p = points[selected];
      range.value = selected + 1;
      value.textContent =
        "#" + (p.index + 1) + "　" + p.name + "　" + fmt(p.rssi) + " dBm";
      range.setAttribute("aria-valuetext", value.textContent);
      active.setAttribute("cx", x(selected));
      active.setAttribute("cy", y(p.rssi));
      guide.setAttribute("x1", x(selected));
      guide.setAttribute("x2", x(selected));
      annotation?.remove();
      annotation = markReading(graph, coords[selected], p.rssi);
    }
    range.addEventListener("input", () => select(Number(range.value) - 1));
    graph.classList.add("rc-pick-graph");
    graph.addEventListener("click", (e) => {
      const matrix = graph.getScreenCTM();
      if (!matrix) return;
      const cursor = new DOMPoint(e.clientX, e.clientY).matrixTransform(
        matrix.inverse(),
      );
      select(
        Math.round(
          ((cursor.x - plot.left) / (plot.right - plot.left)) *
            (points.length - 1),
        ),
      );
    });
    select(selected);
    control.append(label, open);
    holder.append(graph, control);
  }

  function liveChart(data) {
    const samples = (data.samples || [])
      .map((p) => ({ ...p, ms: Date.parse(p.time) }))
      .filter((p) => Number.isFinite(p.ms));
    if (!samples.some((p) => validRssi(p.rssi)))
      return node(
        "p",
        "rc-empty",
        data.running
          ? "この端末の電波強度を取得中です。"
          : "計測を開始すると、このMacの接続先の電波強度が表示されます。",
      );
    const start = samples[0].ms;
    const end = samples.at(-1).ms;
    const x = (ms) =>
      end <= start
        ? (plot.left + plot.right) / 2
        : plot.left + ((ms - start) / (end - start)) * (plot.right - plot.left);
    const { graph, y, ticks } = frame(
      samples.map((p) => p.rssi),
      "接続中Wi-Fiの受信強度（実測時刻）",
      "計測時刻",
    );
    const coords = samples.map((sample, i) => {
      if (!validRssi(sample.rssi)) return null;
      const previous = samples[i - 1];
      const roam =
        previous &&
        ["ssid", "bssid"].some(
          (key) =>
            previous[key] && sample[key] && previous[key] !== sample[key],
        );
      return {
        x: x(sample.ms),
        y: y(sample.rssi),
        breakBefore:
          !previous ||
          roam ||
          sample.ms - previous.ms > 6000 ||
          sample.ms < previous.ms,
      };
    });
    graph.append(makeLine(coords));
    coords.forEach((p, i) => {
      if (
        p &&
        (samples.length <= 80 ||
          !coords[i - 1] ||
          !coords[i + 1] ||
          p.breakBefore ||
          coords[i + 1]?.breakBefore)
      )
        graph.append(
          dot(
            p.x,
            p.y,
            3,
            "rc-sample",
            hours.format(samples[i].ms) + "　" + fmt(samples[i].rssi) + " dBm",
          ),
        );
    });
    if (end > start) {
      ticks(plot.left, hours.format(start), "start");
      if (end - start >= 4000)
        ticks((plot.left + plot.right) / 2, hours.format((start + end) / 2));
      ticks(plot.right, hours.format(end), "end");
    } else ticks(x(start), hours.format(start));
    const last = coords.at(-1);
    if (last) {
      graph.append(dot(last.x, last.y, 5.2, "rc-current"));
      markReading(graph, last, samples.at(-1).rssi);
    }
    return graph;
  }

  function updateLive(root, live) {
    const block = root.querySelector(".rc-live");
    if (!block) return;
    const data = live || { running: false, samples: [] };
    block.querySelector(".rc-live-plot").replaceChildren(liveChart(data));
    const latest = (data.samples || []).at(-1);
    const level = block.querySelector(".rc-live-value");
    level.textContent =
      latest && validRssi(latest.rssi) ? units(latest.rssi, "dBm") : "未取得";
    const identity = block.querySelector(".rc-link-name");
    const stamp = block.querySelector(".rc-link-time");
    identity.textContent = latest ? ssidLabel(latest) : "接続先のSSID";
    const time = Date.parse(latest?.time);
    stamp.textContent = Number.isFinite(time)
      ? hours.format(time) + " 時点"
      : "";
    const control = block.querySelector(".rc-live-control");
    control.textContent = data.running ? "計測を停止" : "計測を開始";
    control.dataset.running = String(data.running);
    const error = block.querySelector(".rc-error");
    error.hidden = !data.error;
    error.textContent = data.error || "";
  }

  function surveyPanel(project, options) {
    const { el } = surface("測定地点の電波強度");
    const measured = project.points.flatMap((point, index) =>
      validRssi(point.rssi) ? [{ ...point, index }] : [],
    );
    el.append(
      node(
        "p",
        "rc-sub",
        (project.demo ? "サンプルの測定記録" : "測定記録") +
          "　" +
          project.points.length +
          " 件（RSSIあり " + measured.length + " 件）",
      ),
    );
    pointChart(el, measured, options.onPoint);
    return el;
  }

  function linkPanel(live, options) {
    const { el } = surface("接続中Wi-Fiの電波強度");
    const block = node("div", "rc-live");
    block.append(node("p", "rc-sub", "接続中のWi-Fiを約2秒ごとに実測します。"));
    const actions = node("div", "rc-live-row");
    const identity = node("div", "rc-link-identity");
    identity.append(
      node("strong", "rc-link-name"),
      node("span", "rc-link-time"),
    );
    actions.append(
      identity,
      node("strong", "rc-live-value"),
      button("計測を開始", () => options.onToggleLive?.(), "rc-live-control"),
    );
    const error = node("p", "rc-error");
    error.setAttribute("role", "status");
    block.append(actions, node("div", "rc-live-plot"), error);
    el.append(block);
    updateLive(el, live);
    return el;
  }

  function defaultChannels(band) {
    if (band === "2.4") return Array.from({ length: 14 }, (_, i) => i + 1);
    if (band === "6")
      return [2, ...Array.from({ length: 59 }, (_, i) => i * 4 + 1)];
    return [
      36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128,
      132, 136, 140, 144,
    ];
  }

  function indexedNetworks(scan) {
    const networks = scan?.networks || [];
    return networks.map((n, i) => ({
      ...n,
      key: networkKey(n, i, scan.scannedAt),
      bssid: publicBSSID(n.bssid),
      label: ssidLabel(n),
      observation: i + 1,
    }));
  }

  const relation = {
    same: "同じ主ch",
    overlap: "別主chで重複",
    unknown: "範囲不明",
    outside: "重なりなし",
  };
  function networkPlot(rows, observed, band, channel, channels, width, recommendedChannel = null) {
    // Keep the measured frequency gaps: channel numbers alone are not a linear
    // axis (especially 2.4 GHz channel 14 and 6 GHz channel 2).
    const primary = channelMHz(band, channel);
    const recommendedMHz = channelMHz(band, recommendedChannel);
    const spans = rows.map(footprint);
    const fullBand = band !== "6";
    const centers = fullBand
      ? channels.map((c) => channelMHz(band, c))
      : recommendedMHz === null ? [primary] : [primary, recommendedMHz];
    const halfWidth = band === "2.4" ? 11 : fullBand ? 10 : 20;
    const observedSpans = observed.map(footprint);
    const low = Math.min(
      Math.min(...centers) - halfWidth,
      ...observedSpans.map((s) => s.left),
    ) - 2;
    const high = Math.max(
      Math.max(...centers) + halfWidth,
      ...observedSpans.map((s) => s.right),
    ) + 2;
    // Keep the recommendation label above the curves and below the RSSI unit.
    const labelSpace = recommendedMHz === null ? 0 : 22;
    const area = {
      ...plot, width, right: width - 18,
      top: plot.top + labelSpace,
      bottom: Math.min(320, Math.max(176, Math.round(width * 0.34))) + labelSpace,
    };
    const x = (mhz) =>
      area.left + ((mhz - low) / (high - low)) * (area.right - area.left);
    const frequencies = channels.filter(
      (c) => channelMHz(band, c) >= low && channelMHz(band, c) <= high,
    );
    const tickRows = new Map(), rowEnds = [];
    // Stagger all 2.4/5 GHz labels at their actual frequencies as the window narrows.
    // In the 6 GHz detail view, keep both the comparison and recommendation ticks.
    const labels = fullBand ? frequencies : [channel];
    if (!fullBand) {
      if (recommendedMHz !== null && recommendedChannel !== channel)
        labels.push(recommendedChannel);
      for (const c of frequencies) {
        const cx = x(channelMHz(band, c));
        if (labels.every((v) => Math.abs(cx - x(channelMHz(band, v))) > 26))
          labels.push(c);
      }
      labels.sort((a, b) => channelMHz(band, a) - channelMHz(band, b));
    }
    for (const c of labels) {
      const center = x(channelMHz(band, c)), half = String(c).length * 3.6 + 2;
      let row = rowEnds.findIndex((end) => end <= center - half);
      if (row === -1) row = rowEnds.length;
      rowEnds[row] = center + half;
      tickRows.set(c, row);
    }
    area.height = area.bottom + 42 + Math.max(0, rowEnds.length - 1) * 14;
    const { graph, y } = frame(
      observed.map((n) => n.rssi),
      band + " GHzで検出したネットワークの受信強度とチャンネル" +
        (recommendedMHz === null ? "" : "。20 MHz幅の推奨設定は " + recommendedChannel + " ch"),
      "主チャンネル",
      area,
    );
    const reference = svg("rect", {
      x: x(primary - 10),
      y: area.top,
      width: x(primary + 10) - x(primary - 10),
      height: area.bottom - area.top,
      class: "rc-reference-range",
    });
    graph.querySelector(".rc-plot-bg").after(reference);
    if (recommendedMHz !== null) {
      const center = x(recommendedMHz);
      const start = x(recommendedMHz - 10);
      const end = x(recommendedMHz + 10);
      const labelX = Math.max(area.left + 34, Math.min(area.right - 34, center));
      const recommendation = svg("g", {
        class: "rc-recommended-channel", "data-channel": recommendedChannel,
        "aria-hidden": "true",
      });
      recommendation.append(
        svg("rect", {
          class: "rc-recommended-range", x: start, y: area.top, width: end - start,
          height: area.bottom - area.top,
        }),
        svg("line", { x1: start, x2: end, y1: area.top, y2: area.top }),
        svg("path", { d: `M ${center - 4} ${area.top - 7} h 8 l -4 6 Z` }),
        svg("text", { x: labelX, y: area.top - 12, "text-anchor": "middle" },
          "推奨 " + recommendedChannel + " ch"),
      );
      reference.after(recommendation);
    }
    for (const c of fullBand ? frequencies : labels) {
      const cx = x(channelMHz(band, c));
      graph.append(
        svg("line", {
          x1: cx,
          x2: cx,
          y1: fullBand ? area.top : area.bottom,
          y2: area.bottom + 4,
          class: fullBand ? "rc-channel-guide" : "rc-grid",
        }),
      );
      if (tickRows.has(c)) graph.append(svg("text", {
        x: cx, y: area.bottom + 17 + 14 * tickRows.get(c),
        "text-anchor": "middle", class: "rc-tick",
      }, String(c)));
    }
    // Fill hit areas sit below every curve so a stronger AP cannot cover a weaker outline.
    const fills = svg("g", { class: "rc-trace-fills" });
    const outlines = svg("g", { class: "rc-trace-hits" });
    graph.append(fills, outlines);
    for (let i = rows.length - 1; i >= 0; i--) {
      const n = rows[i],
        span = spans[i],
        top = y(n.rssi);
      const left = x(span.left),
        right = x(span.right),
        peak = x(span.primary);
      const color = networkColor(n.key);
      const group = svg("g", { class: "rc-trace", "data-network-key": n.key });
      // This outline encodes nominal bandwidth, not a measured power spectrum.
      let outline;
      if (left !== right) {
        const shoulder = Math.min(18, (right - left) / 4);
        const d = `M ${left} ${area.bottom} C ${left + shoulder / 3} ${area.bottom}, ${left} ${top}, ${left + shoulder} ${top}
                H ${right - shoulder} C ${right} ${top}, ${right - shoulder / 3} ${area.bottom}, ${right} ${area.bottom}`;
        fills.append(svg("path", { d, "data-network-key": n.key }));
        outline = svg("path", {
          d, fill: color, "fill-opacity": ".08", stroke: color,
          "stroke-width": "2.2", "stroke-dasharray": span.complete ? "none" : "4 3",
        });
      } else {
        outline = svg("line", {
          x1: peak, x2: peak, y1: area.bottom, y2: top, stroke: color,
          "stroke-width": 2, "stroke-dasharray": "3 3",
        });
      }
      const hit = outline.cloneNode(false);
      hit.setAttribute("data-network-key", n.key);
      outlines.append(hit);
      group.append(
        outline,
        svg("circle", {
          cx: peak,
          cy: top,
          r: 3.6,
          fill: color,
          stroke: "var(--surface-inset)",
          "stroke-width": 1.2,
        }),
        svg(
          "title",
          {},
          n.label +
            "　" +
            (n.bssid || "観測 " + n.observation) +
            "　ch " +
            n.channel +
            "　" +
            fmt(n.rssi) +
            " dBm",
        ),
      );
      graph.append(group);
    }
    // Keep full names in the legend; put a direct label on the strongest curves only
    // when the full string fits beside its peak without covering another marker or label.
    const context = document.createElement("canvas").getContext("2d");
    context.font = "600 13px system-ui";
    const peaks = rows.map((n, i) => ({
      x: x(spans[i].primary),
      y: y(n.rssi),
    }));
    const occupied = [];
    for (const [i, n] of rows.slice(0, 32).entries()) {
      if (occupied.length === 6) break;
      const width = context.measureText(n.label).width + 8;
      if (width > (area.right - area.left) / 2) continue;
      const peak = peaks[i];
      const left = Math.max(
        area.left + 2,
        Math.min(peak.x - width / 2, area.right - width - 2),
      );
      const box = {
        left,
        right: left + width,
        top: peak.y - 22,
        bottom: peak.y - 5,
      };
      if (
        box.top < area.top ||
        occupied.some(
          (b) =>
            b.left < box.right + 3 &&
            b.right > box.left - 3 &&
            b.top < box.bottom + 2 &&
            b.bottom > box.top - 2,
        ) ||
        peaks.some(
          (p) =>
            p.x > box.left - 3 &&
            p.x < box.right + 3 &&
            p.y > box.top - 3 &&
            p.y < box.bottom + 3,
        )
      )
        continue;
      occupied.push(box);
      graph.append(
        svg(
          "text",
          {
            x: left + width / 2,
            y: box.bottom - 1,
            fill: networkColor(n.key),
            "text-anchor": "middle",
            class: "rc-curve-label",
            "data-network-key": n.key,
          },
          n.label,
        ),
      );
    }
    return graph;
  }

  const judgmentSorts = new WeakMap();

  function networkTable(rows, band, channel, root) {
    let sort = judgmentSorts.get(root);
    if (!sort) {
      sort = window.AtlasTableSort.create([
        { key: "ssid", label: "SSID", value: n => n.ssid },
        { key: "bssid", label: "BSSID", value: bssidNumber },
        { key: "channel", label: "主ch", value: n => n.channel },
        { key: "widthMHz", label: "幅", value: n => n.widthMHz },
        { key: "rssi", label: "RSSI", value: n => n.rssi },
        { key: "judgment", label: "判定", value: n => n.judgment },
      ], "rssi", "descending");
      judgmentSorts.set(root, sort);
    }
    const details = node("details", "rc-networks");
    details.append(
      node(
        "summary",
        "",
        "APごとの判定（" + rows.length + " 件）",
      ),
    );
    const wrap = node("div", "rc-table-scroll");
    const table = node("table");
    const headings = node("tr");
    const thead = node("thead");
    thead.append(headings);
    const tbody = node("tbody");
    table.append(thead, tbody);
    wrap.append(table);
    details.append(wrap);
    let judgments;
    function renderRows() {
      const body = document.createDocumentFragment();
      for (const n of sort.order(judgments)) {
        const tr = node("tr"),
          name = node("td");
        const swatch = node("i", "rc-swatch");
        swatch.style.backgroundColor = networkColor(n.key);
        const id = node("span", "", n.label);
        name.append(swatch, id);
        const width = n.widthMHz ? n.widthMHz + " MHz" : "不明";
        tr.append(
          name,
          node("td", "", n.bssid || "BSSID非公開"),
          node("td", "", String(n.channel)),
          node("td", "", width),
          node("td", "", fmt(n.rssi) + " dBm"),
          node("td", "", n.judgment),
        );
        body.append(tr);
      }
      tbody.replaceChildren(body);
    }
    sort.header(headings, () => { if (judgments) renderRows(); });
    details.addEventListener("toggle", () => {
      if (!details.open || judgments) return;
      judgments = rows.map(n => ({ ...n, judgment: relation[classify(n, band, channel)] }));
      renderRows();
    });
    return details;
  }

  function recommendationPanel(scan, band, observed, reference, analysis, options) {
    const panel = node("section", "rc-recommendation");
    panel.setAttribute("aria-label", "推奨設定チャンネル");
    const head = node("div", "rc-recommendation-head");
    const title = node("h4", "", "推奨チャンネル");
    head.append(title);
    if (analysis.best) {
      head.append(node("strong", "rc-rec-value", "ch " + analysis.best.channel));
    }
    head.append(node("span", "rc-rec-scope", "日本・屋内向け / 20 MHz幅"));
    panel.append(head);

    const radios = new Map();
    for (const n of observed) {
      if (n.bssid && !radios.has(n.key)) radios.set(n.key, n);
    }
    if (radios.size || options.targetRadio) {
      const target = node("label", "rc-rec-target", "設定対象");
      const select = node("select");
      select.add(new Option("新設AP（周辺の全APを評価）", ""));
      for (const n of radios.values()) {
        select.add(new Option(n.label + " · " + n.bssid, n.key));
      }
      if (options.targetRadio && !radios.has(options.targetRadio)) {
        select.add(new Option("今回未検出 · " + options.targetRadio.slice(-17), options.targetRadio));
      }
      select.value = options.targetRadio || "";
      select.onchange = () => options.onTargetRadio?.(select.value || null);
      target.append(select);
      panel.append(target);
    }
    const best = analysis.best;
    if (!best) {
      const text = !scan ? "周辺をスキャンすると、この帯域の候補を比較できます。"
        : analysis.omittedCount ? "主chと受信強度を確認できる周辺APがなく、推奨は保留です。"
        : options.targetRadio ? "設定対象以外のAPがこの帯域で観測されていないため、推奨は保留です。"
        : "この帯域のAPが観測されていないため、推奨は保留です。";
      panel.append(node("p", "rc-rec-reason", text));
      return panel;
    }
    const currentPrimary = radios.get(options.targetRadio)?.channel;
    if (currentPrimary === best.channel) {
      head.append(node("span", "rc-rec-scope", "現在と同じ主ch"));
    }
    const assessment = node("p", "rc-rec-reason",
      "同じ主ch " + best.same + " 台 · 別の主chからの重なり " + best.overlap + " 台" +
      (best.uncertain ? " · 重なりの範囲不明 " + best.uncertain + " 台" : "") +
      (band === "5" && best.channel >= 52 ? " · DFS対象" : ""));
    panel.append(assessment);
    const details = node("details", "rc-rec-details");
    details.append(node("summary", "", "判定の根拠"));
    const plan = band === "2.4" ? "1・6・11ch" : band === "5" ? "W52・W53・W56" : "6 GHz下位帯の1〜93ch";
    details.append(node("p", "", "最新スキャンの周辺AP " + analysis.observedCount + " 台を使い、" +
      plan + "の" + analysis.evaluatedCount + "候補を比較しました。受信電力と周波数の重なり幅から、影響が最も小さいと推定した候補です。" +
      (options.targetRadio ? "設定対象のBSSIDを除いて判定しています。" : "")));
    const otherChannels = analysis.tiedChannels.filter((c) => c !== best.channel);
    if (otherChannels.length) {
      const preference = currentPrimary === best.channel ? "同評価のため、現在と同じ主chを選びました。"
        : band === "5" ? "同評価ではDFS不要の候補を優先します。"
        : band === "6" ? "同評価では端末が優先的に探索するチャンネル（PSC）を優先します。" : "";
      details.append(node("p", "", "同評価の別候補：ch " + otherChannels.join("、") + "。" + preference));
    }
    details.append(node("p", "", "幅や中心周波数が不明な電波も、重なり得る範囲を評価に含めます。" +
      (analysis.omittedCount ? "主chまたは受信強度を取得できなかった " + analysis.omittedCount + " 件は評価対象外です。" : "") +
      "実際の通信占有率は測定していません。"));
    panel.append(details);
    if (reference !== best.channel) {
      const compare = button("推奨chで比較", () => options.onChannel?.(best.channel), "rc-list-action");
      compare.dataset.channelAction = "compare-recommendation";
      head.append(compare);
    }
    return panel;
  }

  function channelsPanel(scan, options, root) {
    const band = bandNames.includes(options.band) ? options.band : "2.4";
    const { el, heading } = surface("チャンネルの重なり");
    heading.append(
      switches(
        "周波数帯",
        bandNames.map((b) => [b, b + " GHz"]),
        band,
        options.onBand,
      ),
    );
    const bandNetworks = indexedNetworks(scan).filter((n) => n.band === band);
    const observed = bandNetworks
      .filter((n) => channelMHz(band, n.channel) !== null && validRssi(n.rssi))
      .sort((a, b) => b.rssi - a.rssi);
    const rows = observed.filter((n) => !options.hiddenKeys?.has(n.key));
    const analysis = recommendChannel(scan, band, options.targetRadio);
    const standard = defaultChannels(band);
    const channels = [
      ...new Set([...standard, ...observed.map((n) => n.channel)]),
    ].sort((a, b) => channelMHz(band, a) - channelMHz(band, b));
    const ref = channels.includes(options.selectedChannel)
      ? options.selectedChannel
      : observed[0]?.channel ?? standard[0];
    const toolbar = node("div", "rc-channel-toolbar");
    const label = node("label", "rc-ref", "比較する主ch");
    const select = node("select");
    for (const c of channels)
      select.add(
        new Option(
          "ch " + c + " · " + channelMHz(band, c) + " MHz",
          c,
          c === ref,
          c === ref,
        ),
      );
    select.addEventListener("change", () =>
      options.onChannel?.(Number(select.value)),
    );
    label.append(select);
    toolbar.append(label);
    const viewport = node("div", "rc-channel-plot");
    viewport.dataset.band = band;
    viewport.tabIndex = -1;
    viewport.setAttribute("role", "region");
    viewport.setAttribute("aria-label", band + " GHz チャンネルグラフ");
    el.append(toolbar, viewport);
    const status = !scan
      ? "スキャンすると観測したAPが表示されます。"
      : rows.length + " / " + observed.length + " APを表示（最新スキャン）";
    const unplotted = bandNetworks.length - observed.length;
    const missing = unplotted ? " · 主chまたはRSSIが未取得 " + unplotted + " 件" : "";
    const hint = rows.length ? "。曲線をクリックすると、そのAPを強調します。" : "";
    el.append(node("p", "rc-channel-status", status + missing + hint));
    el.append(recommendationPanel(scan, band, observed, ref, analysis, options));
    const key = node("ul", "rc-network-key");
    key.setAttribute("aria-label", "チャンネルの内訳（電波の強い順）");
    let pinned = rows.some((n) => n.key === options.pinnedKey)
      ? options.pinnedKey
      : null;
    const pinnedStatus = node("span", "rc-pin-status");
    pinnedStatus.setAttribute("role", "status");
    const clear = button("強調を解除", () => pin(null), "rc-list-action");
    clear.dataset.channelAction = "clear-pin";
    toolbar.append(pinnedStatus, clear);
    function highlight() {
      for (const trace of viewport.querySelectorAll(".rc-trace, .rc-curve-label")) {
        const active = trace.dataset.networkKey === pinned;
        trace.classList.toggle(
          "rc-muted-trace",
          !!pinned && !active,
        );
        trace.classList.toggle("rc-highlight", active);
      }
    }
    function pin(next) {
      pinned = next && next !== pinned ? next : null;
      options.onPin?.(pinned);
      syncPin();
    }
    function syncPin() {
      highlight();
      const network = pinned && rows.find((n) => n.key === pinned);
      pinnedStatus.textContent = network
        ? "強調中　" + network.label + " · " + (network.bssid || "観測 " + network.observation)
        : "";
      clear.hidden = !pinned;
      for (const control of key.querySelectorAll(".rc-focus-trace"))
        control.setAttribute("aria-pressed", String(control.value === pinned));
    }
    viewport.addEventListener("click", (event) => {
      viewport.focus({ preventScroll: true });
      pin(event.target.closest("[data-network-key]")?.dataset.networkKey);
    });
    el.addEventListener("keydown", (event) => {
      if (event.key === "Escape" && pinned) pin(null);
    });
    let lastWidth = 0;
    function sizePlot() {
      const width = viewport.clientWidth;
      if (width <= 0 || width === lastWidth) return;
      lastWidth = width;
      viewport.replaceChildren(networkPlot(rows, observed, band, ref, channels, width, analysis.best?.channel));
      highlight();
    }
    observed.forEach((n) => {
      const entry = node("li"),
        swatch = node("i", "rc-swatch");
      swatch.style.backgroundColor = networkColor(n.key);
      const toggle = node("label", "rc-trace-key");
      const check = node("input");
      check.type = "checkbox";
      check.value = n.key;
      check.checked = !options.hiddenKeys?.has(n.key);
      const name = n.label + "（" + (n.bssid || "観測 " + n.observation) + "）";
      check.setAttribute("aria-label", name + "を表示");
      check.addEventListener("change", () => {
        if (!check.checked && n.key === pinned) pin(null);
        options.onToggleSeries?.(n.key, check.checked);
      });
      const inspect = button("強調", () => pin(n.key), "rc-focus-trace");
      inspect.value = n.key;
      inspect.setAttribute("aria-label", name + "を強調");
      inspect.disabled = !check.checked;
      const copy = node("span", "rc-key-copy");
      copy.append(
        node("strong", "", n.label),
        node(
          "small",
          "",
          [
            "ch " + n.channel,
            n.widthMHz ? n.widthMHz + " MHz" : "幅不明",
            n.bssid || "観測 " + n.observation,
          ].join(" · "),
        ),
      );
      toggle.append(
        check,
        swatch,
        copy,
        node("b", "rc-key-reading", units(n.rssi, "dBm")),
      );
      entry.append(toggle, inspect);
      key.append(entry);
    });
    syncPin();
    const counts = { same: 0, overlap: 0, unknown: 0, outside: 0 };
    observed.forEach((n) => counts[classify(n, band, ref)]++);
    const summary = node("div", "rc-counts");
    for (const key of ["same", "overlap", "unknown"]) {
      const metric = node("div");
      metric.append(
        node("span", "", relation[key]),
        node("strong", "", scan ? String(counts[key]) : "—"),
        node("small", "", " 件"),
      );
      summary.append(metric);
    }
    const note = node("p", "rc-note");
    const plan = band === "2.4"
      ? "日本の主ch 1〜14（14は802.11b用）。"
      : band === "5"
        ? "日本の主ch W52（36〜48）、W53（52〜64）、W56（100〜144）。W53・W56はDFS対象です。"
        : "";
    note.textContent =
      plan + "破線枠は比較する主chの20 MHz幅です。曲線の高さはRSSI、横幅は公称帯域です。" +
      (observed.some((n) => !footprint(n).complete)
        ? "破線は主chだけを表示し、全幅を特定できない組み合わせは「範囲不明」に含めます。"
        : "") +
      "チャンネルを選ぶ際は、周辺での重なりに加え、機器の対応と利用条件も確認してください。";
    if (observed.length) {
      const keyHead = node("div", "rc-breakdown-head");
      keyHead.append(node("h4", "", "表示するAPの内訳"));
      if (observed.length > 1) {
        for (const visible of [true, false]) {
          const action = button(visible ? "すべて表示" : "すべて隠す", () => {
            if (!visible && pinned) pin(null);
            options.onSetSeriesVisibility?.(observed.map((n) => n.key), visible);
          }, "rc-list-action");
          action.dataset.channelAction = visible ? "show-all" : "hide-all";
          keyHead.append(action);
        }
      }
      el.append(keyHead, key);
    }
    el.append(node("h4", "rc-counts-heading", "観測したAPの判定"), summary, note);
    if (observed.length) el.append(networkTable(observed, band, ref, root));
    return { el, viewport, sizePlot };
  }

  function bssidNumber(network) {
    // Canonical BSSIDs contain six octets, within JavaScript's integer precision.
    const mac = publicBSSID(network.bssid);
    return mac ? parseInt(mac.replaceAll(":", ""), 16) : null;
  }

  const inventoryColumns = [
    { key: "ssid", label: "SSID", value: n => n.ssid?.trim() ? n.ssid : null },
    { key: "bssid", label: "BSSID", value: bssidNumber },
    { key: "rssi", label: "電波強度", value: n => n.rssi },
    { key: "rssiChange", label: "前回比", value: n => n.rssiChange },
    { key: "channel", label: "主ch", value: n => n.channel },
    { key: "band", label: "周波数帯", value: n => n.band ? Number(n.band) : null },
    { key: "widthMHz", label: "幅", value: n => n.widthMHz },
    { key: "phyModes", label: "PHYモード", value: n => n.phyModes?.join(" / ") },
    { key: "security", label: "セキュリティ", value: n => n.security },
    { key: "primaryMHz", label: "主周波数", value: n => channelMHz(n.band, n.channel) },
    { key: "centerMHz", label: "中心周波数", value: n => n.centerMHz },
    { key: "noiseDbm", label: "ノイズ", value: n => n.noiseDbm },
    { key: "countryCode", label: "国コード", value: n => n.countryCode },
    { key: "beaconIntervalMs", label: "ビーコン間隔", value: n => n.beaconIntervalMs },
  ];
  const inventoryState = new WeakMap();

  function inventoryRow(n) {
    const tr = node("tr");
    if (n.absent) tr.className = "rc-absent";
    const name = node("th", "rc-network-name");
    name.scope = "row";
    const swatch = node("i", "rc-swatch");
    swatch.style.backgroundColor = networkColor(n.key);
    name.append(swatch, node("span", "", n.label));
    const address = node("td", "rc-cell-bssid", n.bssid || "未取得 · 観測 " + n.observation);
    const strength = node("td", "rc-cell-rssi", units(n.rssi, "dBm"));
    const delta = node("td", "rc-cell-delta", window.AtlasRadioChange.format(n.rssiChange));
    delta.title = "同じ計測位置の直前のスキャンと比較した電波強度の差";
    if (n.rssiChange > 0) delta.dataset.change = "increase";
    if (n.rssiChange < 0) delta.dataset.change = "decrease";
    if (validRssi(n.rssi)) {
      const meter = node("span", "rc-signal-meter");
      meter.setAttribute("aria-hidden", "true");
      const percent = Math.max(0, Math.min(100, ((n.rssi + 100) / 70) * 100));
      meter.style.setProperty("--strength", percent + "%");
      strength.append(meter);
    }
    if (n.absent) {
      const when = Date.parse(n.lastSeenAt);
      strength.append(
        node(
          "small",
          "",
          "今回未検出" +
            (Number.isFinite(when) ? " · 最終 " + hours.format(when) : ""),
        ),
      );
    }
    const values = [
      n.channel ?? "—",
      n.band ? n.band + " GHz" : "—",
      units(n.widthMHz, "MHz"),
      n.phyModes?.length ? "802.11 " + n.phyModes.join(" / ") : "—",
      n.security || "—",
      units(channelMHz(n.band, n.channel), "MHz"),
      units(n.centerMHz, "MHz"),
      units(n.noiseDbm, "dBm"),
      n.countryCode || "—",
      units(n.beaconIntervalMs, "ms"),
    ];
    tr.append(
      name,
      address,
      strength,
      delta,
      ...values.map((v) => node("td", "", v)),
    );
    return tr;
  }

  function createInventory() {
    const el = node("section", "card rc-inventory");
    el.tabIndex = -1;
    const header = node("div", "rc-inventory-head");
    const heading = node("div", "rc-inventory-title");
    const count = node("span", "rc-inventory-count");
    count.setAttribute("role", "status");
    heading.append(node("h3", "", "検出ネットワーク"), count);
    header.append(heading);

    const filters = node("div", "rc-inventory-filters");
    filters.setAttribute("role", "group");
    filters.setAttribute("aria-label", "検出ネットワークの絞り込み");
    function field(title, control) {
      const label = node("label");
      label.append(node("span", "", title), control);
      filters.append(label);
    }
    const search = node("input", "rc-inventory-search");
    search.type = "search";
    search.placeholder = "名前またはアドレス";
    search.autocomplete = "off";
    search.spellcheck = false;
    field("SSID / BSSID", search);

    function selectFilter(title, className, options) {
      const select = node("select", className);
      for (const [value, text] of options) {
        const option = node("option", "", text);
        option.value = value;
        select.append(option);
      }
      field(title, select);
      return select;
    }
    const band = selectFilter("周波数帯", "rc-inventory-band", [
      ["all", "すべて"], ...bandNames.map(value => [value, value + " GHz"]),
    ]);
    const status = selectFilter("検出状態", "rc-inventory-status", [
      ["all", "すべて"], ["current", "今回検出"], ["previous", "履歴のみ"],
    ]);

    const clear = button("絞り込みを解除", () => {
      resetFilters();
      applyFilters();
      search.focus();
    }, "rc-list-action rc-inventory-clear");
    filters.append(clear);
    const empty = node("p", "rc-empty");
    const wrap = node("div", "rc-inventory-scroll");
    wrap.tabIndex = 0;
    wrap.setAttribute("role", "region");
    wrap.setAttribute("aria-label", "SSID一覧のスクロール領域");
    const table = node("table");
    table.setAttribute("aria-label", "観測したWi-Fiネットワーク");
    const headings = node("tr");
    const thead = node("thead");
    thead.append(headings);
    const body = node("tbody");
    table.append(thead, body);
    wrap.append(table);
    el.append(header, filters, empty, wrap);

    let scan, context, rows = [], currentCount = 0;
    const rowElements = new Map();
    const sort = window.AtlasTableSort.create(inventoryColumns);
    sort.header(headings, showRows);
    function resetFilters() {
      search.value = "";
      band.value = "all";
      status.value = "all";
    }
    function applyFilters() {
      wrap.scrollTop = 0;
      showRows();
    }
    search.addEventListener("input", applyFilters);
    band.addEventListener("change", applyFilters);
    status.addEventListener("change", applyFilters);

    function showRows() {
      const query = search.value.trim().toLowerCase();
      const macQuery = /^[a-f0-9:.-]+$/.test(query) ? query.replace(/[:.-]/g, "") : "";
      const filtered = rows.filter(n => {
        if (band.value !== "all" && band.value !== n.band) return false;
        if (status.value === "current" && n.absent) return false;
        if (status.value === "previous" && !n.absent) return false;
        return n.label.toLowerCase().includes(query)
          || (macQuery && n.bssid?.replaceAll(":", "").includes(macQuery));
      });
      clear.disabled = !search.value && band.value === "all" && status.value === "all";
      const summary = "今回検出 " + currentCount + " 件 · 履歴のみ " + (rows.length - currentCount)
        + " 件 · 表示 " + filtered.length + " / " + rows.length + " 件";
      if (count.textContent !== summary) count.textContent = summary;
      if (!filtered.length) {
        empty.textContent = rows.length
          ? "絞り込み条件に一致するネットワークはありません。"
          : scan
            ? "このスキャンで周辺のWi-Fiは検出されませんでした。"
            : "「周辺をスキャン」で、現在地のWi-Fiを取得できます。";
        if (wrap.contains(document.activeElement)) search.focus({ preventScroll: true });
      }
      empty.hidden = filtered.length > 0;
      wrap.hidden = !filtered.length;
      body.replaceChildren(...sort.order(filtered).map(n => {
        if (!rowElements.has(n)) rowElements.set(n, inventoryRow(n));
        return rowElements.get(n);
      }));
    }

    function update(nextScan, nextContext) {
      if (context === nextContext && scan === nextScan) return;
      if (context !== nextContext) {
        resetFilters();
        wrap.scrollTop = 0;
        wrap.scrollLeft = 0;
      }
      context = nextContext;
      scan = nextScan;
      rows = indexedNetworks(scan).sort(
        (a, b) => Number(!!a.absent) - Number(!!b.absent) || b.rssi - a.rssi,
      );
      rowElements.clear();
      currentCount = rows.filter(n => !n.absent).length;
      showRows();
    }
    return { el, update };
  }

  function renderInventory(root, scan, { contextId = null } = {}) {
    let view = inventoryState.get(root);
    if (!view) {
      view = createInventory();
      inventoryState.set(root, view);
    }
    if (!root.contains(view.el)) root.replaceChildren(view.el);
    view.update(scan, contextId);
  }

  function units(value, unit) {
    return Number.isFinite(value) ? fmt(value) + " " + unit : "—";
  }

  const channelObservers = new WeakMap();

  function renderWindow(root, kind, model, options = {}) {
    channelObservers.get(root)?.disconnect();
    if (kind === "signal") {
      window.AtlasSSIDSignal.render(root, model, options);
      return;
    }
    const focused = document.activeElement;
    const previousPlot = root.querySelector(".rc-channel-plot");
    const previousKey = root.querySelector(".rc-network-key");
    const scroll = previousKey?.scrollTop || 0;
    const detailsOpen = root.querySelector(".rc-networks")?.open;
    const recommendationOpen = root.querySelector(".rc-rec-details")?.open;
    let restoreFocus;
    if (root.contains(focused)) {
      if (focused.closest(".rc-ref select")) restoreFocus = ".rc-ref select";
      if (focused.matches(".rc-rec-target select")) restoreFocus = ".rc-rec-target select";
      if (focused.matches(".rc-rec-details summary")) restoreFocus = ".rc-rec-details summary";
      if (focused.matches(".rc-channel-plot")) restoreFocus = ".rc-channel-plot";
      if (focused.matches(".rc-trace-key input, .rc-focus-trace")) {
        const selector = focused.matches("input") ? ".rc-trace-key input" : ".rc-focus-trace";
        restoreFocus = selector + '[value="' + CSS.escape(focused.value) + '"]';
      }
      if (focused.dataset.channelAction)
        restoreFocus = '[data-channel-action="' + focused.dataset.channelAction + '"]';
      if (focused.dataset.channelAction === "compare-recommendation") restoreFocus = ".rc-ref select";
      if (focused.matches(".rc-networks summary")) restoreFocus = ".rc-networks summary";
      if (focused.matches(".rc-networks [data-sort-key]"))
        restoreFocus = '.rc-networks [data-sort-key="' + CSS.escape(focused.dataset.sortKey) + '"]';
      if (focused.closest(".rc-switches"))
        restoreFocus = '.rc-switches [aria-pressed="true"]';
      if (focused.closest(".rc-live-control"))
        restoreFocus = ".rc-live-control";
    }
    let graph, channelPanel;
    if (kind === "channel") {
      channelPanel = channelsPanel(model.scan, options, root);
      graph = channelPanel.el;
    }
    if (kind === "survey")
      graph = surveyPanel(
        model.project || { points: [], demo: false },
        options,
      );
    if (kind === "link") graph = linkPanel(model.live, options);
    root.replaceChildren(
      graph || node("p", "rc-empty", "グラフの種類を確認してください。"),
    );
    if (channelPanel) {
      channelPanel.sizePlot();
      const observer = new ResizeObserver(channelPanel.sizePlot);
      observer.observe(channelPanel.viewport);
      channelObservers.set(root, observer);
      if (channelPanel.viewport.dataset.band === previousPlot?.dataset.band) {
        const list = graph.querySelector(".rc-network-key");
        if (list) list.scrollTop = scroll;
        const details = graph.querySelector(".rc-networks");
        if (details) details.open = Boolean(detailsOpen);
        const explanation = graph.querySelector(".rc-rec-details");
        if (explanation) explanation.open = Boolean(recommendationOpen);
      }
    }
    if (restoreFocus)
      root.querySelector(restoreFocus)?.focus({ preventScroll: true });
  }

  window.AtlasCharts = Object.freeze({
    renderInventory,
    renderWindow,
    updateLive,
    networkKey,
    networkColor,
    bssidNumber,
    ssidLabel,
    channelMHz,
    classify,
    footprint,
    recommendChannel,
  });
})();
