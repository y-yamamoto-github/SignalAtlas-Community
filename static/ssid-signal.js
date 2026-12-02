(() => {
  "use strict";

  const pageSize = 12;
  const views = new WeakMap();
  const clock = new Intl.DateTimeFormat("ja-JP", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
  const dateTime = new Intl.DateTimeFormat("ja-JP", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });

  function node(tag, cls, text) {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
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

  const numberLabel = (value) => String(value).replace("-", "−");
  const strength = (value) => numberLabel(value) + " dBm";

  function seriesData(model) {
    const selected = model.selectedKeys ? new Set(model.selectedKeys) : null;
    const byTime = new Map();
    for (const snapshot of [...(model.history || []), model.scan]) {
      if (!snapshot || !Array.isArray(snapshot.networks)) continue;
      const ms = Date.parse(snapshot.scannedAt);
      if (Number.isFinite(ms)) byTime.set(ms, snapshot);
    }
    const times = Array.from(byTime.keys()).sort((a, b) => a - b);
    const series = new Map();
    const occupied = new Set();
    let min = Infinity,
      max = -Infinity;

    for (let scanIndex = 0; scanIndex < times.length; scanIndex++) {
      const scan = byTime.get(times[scanIndex]);
      scan.networks.forEach((network, index) => {
        if (
          !Number.isInteger(network.rssi) ||
          network.rssi < -127 ||
          network.rssi >= 0
        )
          return;
        const key = window.AtlasCharts.networkKey(
          network,
          index,
          scan.scannedAt,
        );
        if (selected && !selected.has(key)) return;
        // A redacted BSSID can only be identified within its own scan.
        if (
          !selected &&
          scanIndex !== times.length - 1 &&
          key.startsWith("observation:")
        ) return;
        if (!series.has(key)) series.set(key, { key, samples: [] });
        const trace = series.get(key);
        const previous = trace.samples.at(-1);
        // Duplicate entries for the same BSSID in one scan occupy a single instant.
        if (
          previous &&
          previous.index === scanIndex &&
          previous.rssi >= network.rssi
        )
          return;
        if (previous && previous.index === scanIndex) trace.samples.pop();
        const sample = {
          index: scanIndex,
          rssi: network.rssi,
          time: times[scanIndex],
          network,
          row: index + 1,
        };
        trace.samples.push(sample);
        trace.network = network;
        trace.row = index + 1;
        min = Math.min(min, network.rssi);
        max = Math.max(max, network.rssi);
        occupied.add(scanIndex);
      });
    }
    const traces = selected
      ? Array.from(selected, (key) => series.get(key)).filter(Boolean)
      : Array.from(series.values());
    // An old observation followed by a miss belongs on the time axis.
    const snapshotOnly =
      occupied.size === 1 &&
      occupied.has(times.length - 1) &&
      (times.length === 1 ||
        traces.every((t) => t.key.startsWith("observation:")));
    return { times, traces, min, max, snapshotOnly };
  }

  function traceLabel(trace, sample = trace.samples.at(-1)) {
    const n = sample?.network || trace.network;
    const ssid = window.AtlasCharts.ssidLabel(n);
    const identity = trace.key.startsWith("observation:")
      ? "観測 #" + (sample?.row || trace.row) + "（BSSID取得不可）"
      : n.bssid;
    const radio = [sample && n.band && n.band + " GHz", sample && n.channel && "ch " + n.channel]
      .filter(Boolean).join(" · ");
    return {
      ssid, identity, radio,
      detail: [radio, identity].filter(Boolean).join(" · "),
    };
  }

  function nameBlock(trace, sample) {
    const label = traceLabel(trace, sample);
    const el = node("div", "ss-name");
    el.append(
      node("strong", "", label.ssid),
      node("span", "ss-detail", label.detail),
    );
    return el;
  }

  function reading(value) {
    const el = node("span", "ss-reading");
    el.append(node("strong", "", numberLabel(value)), node("small", "", "dBm"));
    return el;
  }

  function bounds(min, max, snapshot) {
    if (snapshot)
      return {
        low: Math.min(-100, Math.floor(min / 20) * 20),
        high: Math.max(-20, Math.ceil(max / 20) * 20),
        step: 20,
      };
    const center = Math.round((min + max) / 20) * 10;
    const low = Math.max(
      -130,
      Math.min(center - 20, Math.floor((min - 3) / 10) * 10),
    );
    const high = Math.min(
      0,
      Math.max(center + 20, Math.ceil((max + 3) / 10) * 10),
    );
    return { low, high, step: high - low > 80 ? 20 : 10 };
  }

  function ticks({ low, high, step }) {
    const values = [];
    for (let v = low; v < high; v += step) values.push(v);
    return [...values, high];
  }

  function snapshotPlot(traces, range) {
    const chart = node("div", "ss-bars");
    chart.setAttribute("role", "figure");
    chart.setAttribute("aria-label", "受信強度が強い順に並べたSSIDの比較");
    const scale = node("div", "ss-scale");
    const percent = (v) =>
      (100 * (v - range.low)) / (range.high - range.low) + "%";
    for (const value of ticks(range)) {
      const tick = node("span", "", numberLabel(value));
      tick.style.left = percent(value);
      scale.append(tick);
    }
    const head = node("div", "ss-bar-head");
    head.append(
      node("span", "ss-column-name", "SSID（強い順）"),
      scale,
      node("span", "ss-unit-head", "受信強度"),
    );
    chart.append(head);
    for (const trace of traces) {
      const value = trace.samples.at(-1).rssi;
      const row = node("div", "ss-bar-row");
      const track = node("div", "ss-track");
      track.setAttribute("aria-hidden", "true");
      const fill = node("div", "ss-bar");
      fill.style.width = percent(value);
      fill.style.backgroundColor = window.AtlasCharts.networkColor(trace.key);
      track.append(fill);
      row.append(nameBlock(trace), track, reading(value));
      chart.append(row);
    }
    return chart;
  }

  function linePath(samples, x, y) {
    let last = -2;
    let d = "";
    for (const sample of samples) {
      d +=
        (sample.index === last + 1 ? "L" : "M") +
        x(sample.time).toFixed(2) +
        "," +
        y(sample.rssi).toFixed(2) +
        " ";
      last = sample.index;
    }
    return d.trim();
  }

  const shapes = ["circle", "diamond", "square", "triangle"];
  const dashes = ["", "7 4", "2 4"];
  const day = new Intl.DateTimeFormat("ja-JP", {
    month: "numeric",
    day: "numeric",
  });
  const sameDay = (a, b) =>
    new Date(a).toDateString() === new Date(b).toDateString();

  function marker(shape, x, y, size) {
    if (shape === "circle") return svg("circle", { cx: x, cy: y, r: size });
    if (shape === "square")
      return svg("rect", {
        x: x - size,
        y: y - size,
        width: size * 2,
        height: size * 2,
        rx: 0.8,
      });
    const h = size * 1.25;
    const points =
      shape === "diamond"
        ? [
            [x, y - h],
            [x + h, y],
            [x, y + h],
            [x - h, y],
          ]
        : [
            [x, y - h],
            [x + h, y + size],
            [x - h, y + size],
          ];
    return svg("polygon", {
      points: points.map((pair) => pair.join(",")).join(" "),
    });
  }

  // Only consecutive observations at the comparison time support a trend.
  function readingAt(trace, index) {
    const samples = trace.samples;
    const i = samples.findLastIndex((sample) => sample.index <= index);
    const sample = samples[i];
    const detected = !!sample && sample.index === index;
    const previous = samples[i - 1];
    const delta =
      detected && previous?.index === index - 1
        ? sample.rssi - previous.rssi
        : null;
    return { sample, detected, delta };
  }

  function seriesSymbol(trace) {
    const symbol = node("span", "ss-symbol ss-pattern-" + trace.dashIndex);
    symbol.setAttribute("aria-hidden", "true");
    symbol.style.color = trace.color;
    symbol.append(node("i", "ss-shape-" + trace.shape));
    return symbol;
  }

  function breakdownList(entries, allTraces, view) {
    const list = node("ul", "ss-plot-key");
    list.setAttribute("aria-label", "グラフに表示する電波の内訳");
    if (entries.length > 8) {
      list.classList.add("ss-key-scroll");
      list.onscroll = () => {
        view.keyScroll = list.scrollTop;
      };
    }
    const counts = new Map();
    for (const trace of allTraces) {
      const name = window.AtlasCharts.ssidLabel(trace.network);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
    for (const trace of entries) {
      const { ssid, detail } = traceLabel(trace);
      const item = node("li");
      const label = node("label", "ss-key-toggle");
      label.title = ssid + "　" + detail;
      const checkbox = node("input");
      checkbox.type = "checkbox";
      checkbox.checked = !view.options.hiddenKeys.has(trace.key);
      checkbox.dataset.ssControl = trace.key;
      checkbox.setAttribute("aria-label", ssid + "、" + detail + " をグラフに表示");
      checkbox.onchange = () => view.options.onToggleSeries(trace.key, checkbox.checked);
      const name = node("span", "ss-key-name", ssid);
      if (counts.get(ssid) > 1) name.append(node("small", "", detail));
      label.append(checkbox, seriesSymbol(trace), name);
      item.append(label);
      list.append(item);
    }
    return list;
  }

  function setupTimeline(holder, traces, data, view, onFollowLatest) {
    const panel = node("div", "ss-plot-panel");
    const head = node("div", "ss-timeline-head");
    const follow = node("button", "ss-follow");
    follow.type = "button";
    follow.dataset.ssControl = "follow";
    follow.setAttribute("aria-label", "自動スクロール");
    head.append(node("span", "ss-axis-title", "受信強度（dBm） · 30秒間"), follow);
    const scroll = node("div", "ss-timeline-scroll");
    scroll.tabIndex = 0;
    scroll.dataset.ssControl = "timeline";
    scroll.setAttribute("role", "region");
    scroll.setAttribute("aria-label", "電波強度の時間軸。左右にスクロールして過去の測定を確認できます");
    const track = node("div", "ss-timeline-track");
    scroll.append(track);
    panel.append(head, scroll);
    holder.append(panel);

    const width = scroll.clientWidth;
    const height = width < 550 ? 210 : 232;
    const left = 38, right = width - 13, top = 13, bottom = height - 40;
    const axis = window.AtlasSignalTimeline.create(data.times, width, view.timelineStart);
    let start = axis.start;
    if (view.timelineStart !== null) view.timelineStart = start;
    const range = bounds(data.min, data.max, false);
    const x = (time) => left + (right - left) * ((time - start) / axis.span);
    const y = (rssi) =>
      bottom - (bottom - top) * (rssi - range.low) / (range.high - range.low);

    const graph = svg("svg", {
      viewBox: "0 0 " + width + " " + height,
      class: "ss-svg ss-timeline-svg", role: "img",
      "aria-label": "SSID別の受信強度の推移。下の一覧で各時刻の値と前回比を確認できます。",
    });
    graph.style.width = width + "px";
    track.style.width = axis.contentWidth + "px";
    track.append(graph);
    for (const level of ticks(range)) {
      graph.append(
        svg("line", { x1: left, x2: right, y1: y(level), y2: y(level), class: "ss-grid" }),
        svg("text", { x: left - 8, y: y(level) + 4, "text-anchor": "end" }, numberLabel(level)),
      );
    }
    const tickGroup = svg("g", {});
    const cursor = svg("line", { y1: top, y2: bottom, class: "ss-cursor" });
    const curves = svg("g", {});
    graph.append(tickGroup, cursor, curves);

    function updateButton() {
      const enabled = view.timelineStart === null;
      follow.textContent = "自動スクロール " + (enabled ? "ON" : "OFF");
      follow.setAttribute("aria-pressed", String(enabled));
    }
    function markTime() {
      const time = view.time ?? data.times.at(-1);
      cursor.style.display = time < start || time > start + axis.span ? "none" : "";
      cursor.setAttribute("x1", x(time));
      cursor.setAttribute("x2", x(time));
    }
    function paint() {
      const end = start + axis.span;
      graph.dataset.start = String(start);
      graph.dataset.end = String(end);
      const dateNeeded = !sameDay(start, end);
      const count = Math.max(2, Math.min(6, Math.floor((right - left) / (dateNeeded ? 155 : 90))));
      tickGroup.replaceChildren();
      for (let i = 0; i < count; i++) {
        const time = start + axis.span * i / (count - 1);
        const anchor = i === 0 ? "start" : i === count - 1 ? "end" : "middle";
        tickGroup.append(svg("text", { x: x(time), y: bottom + 23, "text-anchor": anchor },
          (dateNeeded ? day.format(time) + " " : "") + clock.format(time)));
      }
      const drawing = document.createDocumentFragment();
      for (const trace of traces) {
        const samples = window.AtlasSignalTimeline.visibleSamples(trace.samples, start, end);
        if (!samples.length) continue;
        const line = svg("path", {
          d: linePath(samples, x, y), stroke: trace.color, fill: "none",
          "stroke-width": 2.5, "stroke-linecap": "round", "stroke-linejoin": "round",
        });
        if (trace.dashIndex) line.setAttribute("stroke-dasharray", dashes[trace.dashIndex]);
        drawing.append(line);
        for (const sample of trace.samples) {
          if (sample.time < start || sample.time > end) continue;
          const label = traceLabel(trace, sample);
          const point = marker(trace.shape, x(sample.time), y(sample.rssi), 3.6);
          point.setAttribute("fill", trace.color);
          point.setAttribute("stroke", "var(--surface-inset)");
          point.setAttribute("stroke-width", 1.2);
          point.append(svg("title", {}, [label.ssid, label.detail, dateTime.format(sample.time),
            strength(sample.rssi)].join("　")));
          drawing.append(point);
        }
      }
      curves.replaceChildren(drawing);
      markTime();
    }
    let lastOffset;
    function position(target) {
      start = target === null ? axis.maxStart : Math.max(axis.minStart, Math.min(axis.maxStart, target));
      view.timelineStart = target === null ? null : start;
      scroll.scrollLeft = axis.toScroll(start);
      lastOffset = scroll.scrollLeft;
      updateButton();
      paint();
    }
    let frame;
    scroll.onscroll = () => {
      // On resize the browser may clamp the old scrollbar before ResizeObserver
      // rebuilds the plot. Only user movement at this geometry can change time.
      if (!scroll.isConnected || scroll.clientWidth !== width) return;
      const offset = Math.max(0, Math.min(axis.maxScroll, scroll.scrollLeft));
      if (offset === lastOffset) return;
      lastOffset = offset;
      start = axis.fromScroll(offset);
      view.timelineStart = start;
      updateButton();
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        if (scroll.isConnected) paint();
      });
    };
    follow.onclick = () => {
      if (view.timelineStart === null) position(start);
      else {
        position(null);
        onFollowLatest();
      }
    };
    position(view.timelineStart);
    return {
      markTime,
      reveal(time) {
        if (time === null) position(null);
        else position(time < start ? time : Math.max(start, time - axis.span));
      },
    };
  }

  function timePlot(card, traces, data, view) {
    const holder = node("div", "ss-time-plot");
    card.append(holder);
    const times = data.times;
    const formatTime = (time) =>
      (sameDay(times[0], times.at(-1)) ? "" : day.format(time) + " ") + clock.format(time);
    const timeline = setupTimeline(holder, traces, data, view, () => {
      view.time = null;
      compare();
    });
    const legend = node("div", "ss-legend");
    const toolbar = node("div", "ss-legend-head");
    const selector = node("select");
    selector.dataset.ssControl = "time";
    selector.setAttribute("aria-label", "受信強度を比較する観測時刻");
    const latest = node("option", "", "最新のスキャン");
    latest.value = "latest";
    selector.append(latest);
    for (let i = times.length - 1; i >= 0; i--) {
      const option = node("option", "", formatTime(times[i]));
      option.value = String(times[i]);
      selector.append(option);
    }
    const control = node("label", "ss-compare");
    control.append(node("span", "", "比較する時刻"), selector);
    toolbar.append(node("h4", "", "SSID別の受信強度"), control);
    legend.append(toolbar);
    const table = node("table", "ss-values");
    table.setAttribute(
      "aria-label",
      "比較時刻における各SSIDの受信強度と前回比",
    );
    const sort = view.comparisonSort ??= window.AtlasTableSort.create([
      { key: "ssid", label: "SSID", value: field => field.ssid },
      { key: "bssid", label: "BSSID", value: window.AtlasCharts.bssidNumber },
      { key: "rssi", label: "受信強度", value: field => field.rssi },
      { key: "delta", label: "前回比", value: field => field.delta },
    ], "ssid", "ascending");
    const headings = table.createTHead().insertRow();
    const body = table.createTBody();
    const fields = [];
    for (const trace of traces) {
      const row = body.insertRow();
      const identity = node("th");
      identity.scope = "row";
      const group = node("div", "ss-identity");
      const symbol = seriesSymbol(trace);
      const name = node("div", "ss-name");
      group.append(symbol, name);
      identity.append(group);
      row.append(identity);
      const address = row.insertCell(),
        value = row.insertCell(),
        change = row.insertCell();
      address.className = "ss-address";
      fields.push({ trace, row, name, address, value, change });
    }

    function orderRows() {
      body.replaceChildren(...sort.order(fields).map(field => field.row));
    }
    sort.header(headings, orderRows);
    function compare() {
      let index = view.time === null ? -1 : times.indexOf(view.time);
      if (index < 0) {
        view.time = null;
        index = times.length - 1;
      }
      selector.value = view.time === null ? "latest" : String(view.time);
      timeline.markTime();
      for (const field of fields) {
        const { trace, name, address, value, change } = field;
        const { sample, detected, delta } = readingAt(trace, index);
        const network = sample?.network || trace.network;
        const label = traceLabel(trace, sample || null);
        field.ssid = network.ssid;
        field.bssid = network.bssid;
        field.rssi = detected ? sample.rssi : null;
        field.delta = delta;
        name.replaceChildren(node("strong", "", label.ssid));
        if (label.radio) name.append(node("span", "ss-detail", label.radio));
        address.textContent = label.identity;
        value.replaceChildren();
        if (detected) value.append(reading(sample.rssi));
        else {
          value.append(node("strong", "ss-unseen", "未検出"));
          if (sample)
            value.append(
              node(
                "small",
                "ss-last-seen",
                "最終 " +
                  strength(sample.rssi) +
                  " · " +
                  formatTime(sample.time),
              ),
            );
        }
        change.className = "ss-delta";
        if (delta === null) {
          change.textContent = "—";
          change.title = "直前と今回の両方で検出された場合に表示します";
        } else {
          const sign = delta > 0 ? "+" : "";
          const arrow = delta > 0 ? "↑ " : delta < 0 ? "↓ " : "";
          change.textContent = arrow + sign + numberLabel(delta) + " dB";
          change.classList.add(
            delta > 0 ? "ss-up" : delta < 0 ? "ss-down" : "ss-flat",
          );
          change.title =
            delta === 0
              ? "前回と同じ強度"
              : "前回より " +
                Math.abs(delta) +
                " dB " +
                (delta > 0 ? "強い" : "弱い");
        }
      }
      orderRows();
    }
    selector.onchange = () => {
      view.time = selector.value === "latest" ? null : Number(selector.value);
      timeline.reveal(view.time);
      compare();
    };
    legend.append(table);
    compare();
    holder.append(legend);
  }

  function render(root, model, options) {
    let view = views.get(root);
    if (!view) {
      view = { width: root.clientWidth };
      views.set(root, view);
      // Recalculate tick density and type size when a native window is resized.
      new ResizeObserver(() => {
        if (
          root.firstElementChild === view.card &&
          Math.abs(root.clientWidth - view.width) > 1
        )
          render(root, view.model, view.options);
      }).observe(root);
    }
    if (!view.model || view.model.contextId !== model.contextId) {
      view.page = 0;
      view.time = null;
      view.timelineStart = null;
      view.all = true;
      view.keyScroll = 0;
      view.markers = new Map();
      view.nextMarker = 0;
    }
    view.model = model;
    view.options = options;
    view.width = root.clientWidth;
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset : {};
    const data = seriesData({ scan: model.scan, history: model.history });
    const card = node("section", "card ss-chart");
    view.card = card;
    root.replaceChildren(card);
    const snapshot = data.snapshotOnly && !model.tracking;
    const heading = node("header", "ss-header");
    const intro = node("div");
    intro.append(
      node("h2", "", snapshot ? "SSID別の電波強度" : "SSID別の電波強度の推移"),
    );
    heading.append(intro);
    card.append(heading);
    if (!data.traces.length) {
      const message =
        !model.scan && !model.history?.length
          ? "周辺Wi-Fiをスキャンすると、電波強度を表示できます。"
          : "受信強度を確認できた電波がありません。";
      card.append(node("p", "rc-empty", message));
      return;
    }
    const collator = new Intl.Collator("ja", { numeric: true });
    data.traces.sort(
      (a, b) =>
        (snapshot ? b.samples.at(-1).rssi - a.samples.at(-1).rssi : 0) ||
        collator.compare(a.network.ssid || "", b.network.ssid || "") ||
        a.key.localeCompare(b.key),
    );
    const markers = new Map();
    for (const trace of data.traces) {
      const i = view.markers.get(trace.key) ?? view.nextMarker++;
      markers.set(trace.key, i);
      trace.color = window.AtlasCharts.networkColor(trace.key);
      trace.shape = shapes[i % shapes.length];
      trace.dashIndex = Math.floor(i / shapes.length) % dashes.length;
    }
    view.markers = markers;
    const visible = data.traces.filter((trace) => !options.hiddenKeys.has(trace.key));
    intro.append(
      node(
        "p",
        "ss-context",
        "表示 " + visible.length + " / " + data.traces.length + " 件　·　スキャン " +
          data.times.length +
          " 回",
      ),
    );
    const timestamp = node("div", "ss-timestamp");
    const time = node("time", "", clock.format(data.times.at(-1)));
    time.dateTime = new Date(data.times.at(-1)).toISOString();
    timestamp.title = dateTime.format(data.times.at(-1));
    timestamp.append(node("span", "", "最終スキャン"), time);
    heading.append(timestamp);
    const breakdown = node("section", "ss-breakdown");
    const controls = node("div", "ss-breakdown-head");
    controls.append(node("h3", "", "内訳"));
    if (data.traces.length > 1) {
      for (const show of [true, false]) {
        const button = node("button", "btn small", show ? "すべて表示" : "すべて隠す");
        button.type = "button";
        button.dataset.ssControl = show ? "show-all" : "hide-all";
        button.disabled = show ? visible.length === data.traces.length : !visible.length;
        button.onclick = () => {
          const keys = data.traces
            .filter((trace) => options.hiddenKeys.has(trace.key) === show)
            .map((trace) => trace.key);
          options.onSetSeriesVisibility(keys, show);
        };
        controls.append(button);
      }
    }
    breakdown.append(controls);
    const pages = Math.ceil(data.traces.length / pageSize);
    view.page = Math.min(view.page, pages - 1);
    const offset = view.all ? 0 : view.page * pageSize;
    const pageEntries = view.all
      ? data.traces
      : data.traces.slice(offset, offset + pageSize);
    if (pages > 1) {
      const scope = node("div", "ss-range");
      scope.setAttribute("role", "group");
      scope.setAttribute("aria-label", "内訳の表示件数");
      for (const [all, label] of [
        [true, "内訳を全件"],
        [false, pageSize + "件ずつ"],
      ]) {
        const option = node("button", "", label);
        option.type = "button";
        option.dataset.ssControl = all ? "all" : "paged";
        option.setAttribute("aria-pressed", String(view.all === all));
        option.onclick = () => {
          view.all = all;
          view.page = 0;
          view.keyScroll = 0;
          render(root, model, options);
        };
        scope.append(option);
      }
      controls.append(scope);
    }
    breakdown.append(breakdownList(pageEntries, data.traces, view));
    card.append(breakdown);
    if (pages > 1 && !view.all) {
      const nav = node("nav", "ss-pager");
      nav.setAttribute("aria-label", "内訳のページ");
      const move = (label, step, disabled) => {
        const button = node("button", "btn small", label);
        button.dataset.ssControl = step < 0 ? "prev" : "next";
        button.disabled = disabled;
        button.type = "button";
        button.onclick = () => {
          view.page += step;
          view.keyScroll = 0;
          render(root, model, options);
        };
        return button;
      };
      nav.append(
        move("前へ", -1, !view.page),
        node(
          "span",
          "",
          offset +
            1 +
            "〜" +
            (offset + pageEntries.length) +
            " / " +
            data.traces.length +
            " 件",
        ),
        move("次へ", 1, view.page === pages - 1),
      );
      breakdown.append(nav);
    }
    const keyList = breakdown.querySelector(".ss-key-scroll");
    if (keyList) keyList.scrollTop = view.keyScroll;
    if (!visible.length) {
      card.append(node("p", "rc-empty", "内訳で表示したい電波にチェックを入れてください。"));
    } else if (snapshot) {
      card.append(snapshotPlot(visible, bounds(data.min, data.max, true)));
    } else {
      timePlot(card, visible, data, view);
    }
    card.append(
      node(
        "p",
        "ss-note",
        snapshot
          ? "0 dBmに近いほど強い電波です。同じ場所で再スキャンすると、BSSID別に変化を比較できます。"
          : "0 dBmに近いほど強い電波です。前回比は直前のスキャンとの差を示し、未検出の区間は線を切っています。",
      ),
    );
    if (visible.some((t) => t.key.startsWith("observation:")))
      card.append(
        node(
          "p",
          "ss-note",
          "BSSIDを取得できない電波は、観測時刻ごとに個別に表示しています。",
        ),
      );
    if (focused.ssControl)
      card
        .querySelector('[data-ss-control="' + CSS.escape(focused.ssControl) + '"]:not(:disabled)')
        ?.focus({ preventScroll: true });
    if (focused.sortKey)
      card.querySelector('[data-sort-key="' + CSS.escape(focused.sortKey) + '"]')
        ?.focus({ preventScroll: true });
  }

  window.AtlasSSIDSignal = Object.freeze({
    render,
    seriesData,
    linePath,
    readingAt,
  });
})();
