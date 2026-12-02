(() => {
  "use strict";

  const numeric = (
    id,
    label,
    unit,
    domain,
    higherIsBetter,
    description,
    group = "passive",
  ) => ({
    id,
    label,
    group,
    unit,
    type: "numeric",
    domain,
    higherIsBetter,
    description,
    supportsSsid: true,
  });
  const threshold = (value, min, max, step, unit) => ({
    default: value,
    min,
    max,
    step,
    unit,
  });
  const absent = { value: "absent", label: "検出なし", color: "#c9cecf" };
  const bands = [
    { value: "2.4", label: "2.4 GHz", color: "#b66b28" },
    { value: "5", label: "5 GHz", color: "#2465ad" },
    { value: "6", label: "6 GHz", color: "#7850ad" },
  ];
  const modes = [
    ["a", "#465886"],
    ["b", "#916836"],
    ["g", "#9c435a"],
    ["n", "#187464"],
    ["ac", "#216caa"],
    ["ax", "#713ea0"],
    ["be", "#bd5221"],
  ].map(([value, color]) => ({ value, label: "802.11" + value, color }));
  const category = (id, label, categories, description) => ({
    id,
    label,
    group: "passive",
    unit: "",
    type: "category",
    categories: [...categories, absent],
    domain: [],
    higherIsBetter: null,
    description,
    supportsSsid: true,
  });
  const metrics = [
    numeric(
      "rssi",
      "信号レベル",
      "dBm",
      [-90, -40],
      true,
      "地点スキャンの対象SSIDで最も強い受信電力。地点スキャンがない場合は、地点に保存した電波強度を表示します。",
    ),
    numeric(
      "snr",
      "信号対雑音比",
      "dB",
      [0, 50],
      true,
      "対象で最も強いAPの受信電力から、同じ観測のノイズを引いた値です。",
    ),
    numeric(
      "sir",
      "信号対干渉比（SIR）",
      "dB",
      [-10, 40],
      true,
      "対象で最も強いAPと、帯域が重なる全SSIDの受信電力合計の比を推定します。各電力は重なる帯域の割合で加重します。干渉源が未検出、または帯域が特定できない地点は算出対象外です。",
    ),
    numeric(
      "secondaryRssi",
      "二次信号レベル",
      "dBm",
      [-90, -40],
      true,
      "対象SSIDのうち、最も強いAPとは異なるBSSIDの2番目の受信電力です。2台を識別できた地点で表示します。",
    ),
    {
      ...numeric(
        "apCount",
        "アクセスポイントの数",
        "台",
        [0, 8],
        true,
        "指定した強度以上のスキャン検出台数。同じ帯域の同一BSSIDをまとめ、BSSID未取得の観測は1件ずつ数えます。",
      ),
      threshold: threshold(-70, -127, -1, 1, "dBm"),
    },
    numeric(
      "noise",
      "ノイズ（雑音）レベル",
      "dBm",
      [-100, -65],
      false,
      "対象で最も強いAPを検出したときのノイズです。値が大きいほど雑音が強くなります。",
    ),
    category(
      "band",
      "周波数帯 対応範囲",
      bands,
      "最も強いAPの周波数帯を表示します。帯域を指定すると、対象SSIDでその帯域を検出した範囲を表示します。",
    ),
    category(
      "phy",
      "PHYモード 対応範囲",
      modes,
      "最も強いAPが通知した最新の対応方式を表示します。方式を指定すると、いずれかの対象APがその方式に対応する地点を表示します。",
    ),
  ];

  const activeFields = [
    ["downloadMbps", "ダウンロード速度", "地点に記録した下り転送速度です。"],
    ["uploadMbps", "アップロード速度", "地点に記録した上り転送速度です。"],
    ["txRateMbps", "無線通信速度", "接続中の無線リンクの送信レートです。"],
    [
      "iperfTcpDownMbps",
      "iPerf TCP ダウンロード速度",
      "iPerfで測定したTCP下りの受信速度です。",
    ],
    [
      "iperfTcpUpMbps",
      "iPerf TCP アップロード速度",
      "iPerfで測定したTCP上りの受信速度です。",
    ],
    [
      "iperfUdpDownMbps",
      "iPerf UDP ダウンロード速度",
      "iPerfで測定したUDP下りの受信速度です。アプリのUDPテストは25 Mbpsを送信目標にします。",
    ],
    [
      "iperfUdpUpMbps",
      "iPerf UDP アップロード速度",
      "iPerfで測定したUDP上りの受信速度です。アプリのUDPテストは25 Mbpsを送信目標にします。",
    ],
    [
      "iperfJitterMs",
      "iPerf UDP ジッター",
      "iPerfのUDP受信側が報告したパケット到着間隔の揺らぎです。",
    ],
  ];
  for (const [id, label, description] of activeFields) {
    const jitter = id === "iperfJitterMs";
    const upper =
      {
        iperfJitterMs: 30,
        iperfUdpDownMbps: 25,
        iperfUdpUpMbps: 25,
        txRateMbps: 1000,
      }[id] ?? 300;
    metrics.push(
      numeric(
        id,
        label,
        jitter ? "ms" : "Mbps",
        [0, upper],
        !jitter,
        description + " 同じ地点では、SSID条件に合う最新の記録を使います。",
        "active",
      ),
    );
  }

  const issues = [
    ["lowSnr", "信号対雑音比（SNR）が低い", "snr", 20, -50, 120],
    ["lowRssi", "信号レベルが低い", "rssi", -67, -127, -1],
    ["highNoise", "ノイズレベルが高い", "noise", -85, -127, -1],
    ["lowSir", "信号対干渉比（SIR）が低い", "sir", 15, -100, 100],
    [
      "lowSecondaryRssi",
      "二次信号レベルが低い",
      "secondaryRssi",
      -70,
      -127,
      -1,
    ],
    ["slowDownload", "ダウンロード速度が遅い", "downloadMbps", 25, 0, 100000],
    ["slowUpload", "アップロード速度が遅い", "uploadMbps", 10, 0, 100000],
  ];
  for (const [id, label, base, value, min, max] of issues) {
    const field = metrics.find((m) => m.id === base);
    const direction = id === "highNoise" ? "above" : "below";
    metrics.push({
      id,
      label,
      base,
      direction,
      group: "issues",
      type: "issue",
      unit: field.unit,
      domain: [0, 1],
      higherIsBetter: false,
      supportsSsid: true,
      threshold: threshold(value, min, max, 1, field.unit),
      description:
        field.label +
        (direction === "above" ? "が設定値を上回る" : "が設定値を下回る") +
        "地点を表示します。",
    });
  }
  const byId = new Map(metrics.map((m) => [m.id, m]));
  const dbm = (value) => Number.isFinite(value) && value >= -127 && value < 0;
  const placeKey = (p) => p.x + "," + p.y;
  const onMap = (p) =>
    p && [p.x, p.y].every((v) => Number.isFinite(v) && v >= 0 && v <= 1);
  const timeOf = (value) => {
    const ms = Date.parse(value);
    return Number.isFinite(ms) ? ms : -Infinity;
  };

  function sites(project) {
    const result = new Map();
    function site(p) {
      const key = placeKey(p);
      if (!result.has(key))
        result.set(key, {
          x: p.x,
          y: p.y,
          name: p.name,
          records: [],
          scan: null,
        });
      return result.get(key);
    }
    (project.points || []).forEach((p, index) => {
      if (onMap(p)) site(p).records.push({ point: p, index });
    });
    for (const scan of project.radioScans || []) {
      if (!onMap(scan.place) || !Array.isArray(scan.networks)) continue;
      const s = site(scan.place);
      if (!s.scan || timeOf(scan.scannedAt) >= timeOf(s.scan.scannedAt))
        s.scan = scan;
    }
    return result.values();
  }

  function ssids(project) {
    const names = new Set();
    function add(name) {
      if (typeof name === "string" && name.trim()) names.add(name);
    }
    for (const site of sites(project)) {
      for (const { point } of site.records) {
        add(point.ssid);
        for (const meta of Object.values(point.measureMeta || {}))
          add(meta?.ssid);
      }
      for (const network of site.scan?.networks || []) add(network.ssid);
    }
    return [...names].sort((a, b) => a.localeCompare(b, "ja"));
  }

  function observations(scan) {
    const found = new Map();
    for (const [i, n] of scan.networks.entries()) {
      if (!dbm(n.rssi)) continue;
      const key = window.AtlasCharts.networkKey(n, i, scan.scannedAt);
      const old = found.get(key);
      if (!old || n.rssi > old.rssi) found.set(key, { ...n, key });
    }
    return [...found.values()].sort((a, b) => b.rssi - a.rssi);
  }

  const apReadings = new WeakMap();
  function accessPointReadings(project) {
    if (apReadings.has(project)) return apReadings.get(project);
    const registered = new Set((project.accessPoints || []).map((ap) => ap.bssid));
    const networks = new Map();
    const measurements = [];
    function remember(network, timestamp) {
      const bssid = window.AtlasStore.normalizeBSSID(network.bssid);
      if (!bssid) return null;
      const previous = networks.get(bssid);
      const ssid = network.ssid?.trim() ? network.ssid : null;
      const names = previous?.names ?? new Set();
      if (ssid) names.add(ssid);
      const time = timeOf(timestamp);
      if (!previous || time >= previous.time)
        networks.set(bssid, {
          bssid,
          ssid: ssid ?? previous?.ssid,
          band: network.band ?? previous?.band,
          time,
          names,
        });
      return bssid;
    }
    for (const site of sites(project)) {
      const latest = new Map();
      function collect(network, time) {
        const bssid = remember(network, time);
        if (!registered.has(bssid) || !dbm(network.rssi)) return;
        const timestamp = timeOf(time);
        const previous = latest.get(bssid);
        if (!previous || timestamp > previous.time ||
            (timestamp === previous.time && network.rssi > previous.rssi))
          latest.set(bssid, {
            x: site.x,
            y: site.y,
            name: site.name,
            bssid,
            ssid: network.ssid,
            rssi: network.rssi,
            time: timestamp,
          });
      }
      for (const { point } of site.records) collect(point, point.time);
      if (site.scan)
        for (const network of observations(site.scan)) collect(network, site.scan.scannedAt);
      measurements.push(...latest.values());
    }
    // Unlocated scans can identify an AP for registration but supply no distance.
    for (const scan of project.radioScans || [])
      if (!onMap(scan.place))
        for (const network of scan.networks) remember(network, scan.scannedAt);
    const result = { networks, measurements };
    apReadings.set(project, result);
    return result;
  }

  function sir(signal, rows) {
    const span = window.AtlasCharts.footprint(signal);
    if (!span?.complete) return null;
    let interference = 0;
    for (const n of rows) {
      if (n.key === signal.key || n.band !== signal.band) continue;
      const other = window.AtlasCharts.footprint(n);
      if (!other) return null;
      if (!other.complete) {
        // An unlocated, contiguous channel can reach at most (width - 10) MHz
        // either side of the primary. A 160 MHz report might instead be 80+80.
        if ([40, 80, 320].includes(n.widthMHz)) {
          const radius = n.widthMHz - 10;
          if (
            other.primary - radius >= span.right ||
            other.primary + radius <= span.left
          )
            continue;
        }
        return null;
      }
      const overlap =
        Math.min(span.right, other.right) - Math.max(span.left, other.left);
      if (overlap <= 0) continue;
      interference +=
        (10 ** (n.rssi / 10) * overlap) / (other.right - other.left);
    }
    return interference > 0
      ? signal.rssi - 10 * Math.log10(interference)
      : null;
  }

  function categoryValue(id, rows, filter, unnamed) {
    const strongest = rows[0];
    if (!filter) {
      if (!strongest) return unnamed.length ? null : "absent";
      if (id === "band")
        return bands.some((b) => b.value === strongest.band)
          ? strongest.band
          : null;
      return (
        modes.filter((m) => strongest.phyModes?.includes(m.value)).at(-1)
          ?.value ?? null
      );
    }
    const possible = id === "band" ? bands : modes;
    if (!possible.some((c) => c.value === filter)) return null;
    const matches = (n) =>
      id === "band" ? n.band === filter : n.phyModes?.includes(filter);
    if (rows.some(matches)) return filter;
    const unknown = (n) =>
      id === "band"
        ? !bands.some((b) => b.value === n.band)
        : !n.phyModes?.some((p) => modes.some((m) => m.value === p));
    return rows.some(unknown) || unnamed.some((n) => unknown(n) || matches(n))
      ? null
      : "absent";
  }

  function passive(id, scan, options, cutoff) {
    const all = observations(scan);
    const selected =
      options.ssid == null ? all : all.filter((n) => n.ssid === options.ssid);
    const unnamed =
      options.ssid == null ? [] : all.filter((n) => !n.ssid?.trim());
    if (id === "apCount") {
      if (unnamed.some((n) => n.rssi >= cutoff)) return null;
      return selected.filter((n) => n.rssi >= cutoff).length;
    }
    if (id === "band" || id === "phy")
      return categoryValue(id, selected, options[id], unnamed);
    const strongest = selected[0];
    if (!strongest) return null;
    if (id === "rssi") return strongest.rssi;
    if (id === "noise")
      return dbm(strongest.noiseDbm) ? strongest.noiseDbm : null;
    if (id === "snr")
      return dbm(strongest.noiseDbm)
        ? strongest.rssi - strongest.noiseDbm
        : null;
    if (id === "sir") return sir(strongest, all);
    if (id === "secondaryRssi") {
      if (!strongest.key.startsWith("bssid:")) return null;
      // Distinct radios on different bands can reuse a BSSID. Secondary coverage
      // requires a different known address, even across bands.
      const mac = strongest.key.slice(-17);
      const second = selected.slice(1).find((n) => !n.key.endsWith(mac));
      return second?.key.startsWith("bssid:") ? second.rssi : null;
    }
    return null;
  }

  function newestReading(records, id, ssid) {
    let chosen = null;
    for (const { point, index } of records) {
      const isSignal = id === "rssi";
      const value = isSignal ? point.rssi : point.measures?.[id];
      if (isSignal ? !dbm(value) : !Number.isFinite(value) || value < 0)
        continue;
      const meta = isSignal ? null : point.measureMeta?.[id];
      if (ssid != null && (meta ? meta.ssid : point.ssid) !== ssid) continue;
      const time = meta?.time || point.time;
      if (!chosen || timeOf(time) >= timeOf(chosen.time))
        chosen = { value, index, name: point.name, time };
    }
    return chosen;
  }

  function evaluate(project, id, options = {}) {
    const metric = byId.get(id);
    if (!metric) throw new Error("不明なヒートマップ指標です。");
    const source = byId.get(metric.base || id);
    const override = options.thresholds?.[id];
    const limits = metric.threshold;
    const cutoff =
      limits &&
      Number.isFinite(override) &&
      override >= limits.min &&
      override <= limits.max
        ? override
        : limits?.default;
    const points = [];
    for (const site of sites(project)) {
      const latest = site.records.reduce(
        (best, next) =>
          !best || timeOf(next.point.time) >= timeOf(best.point.time)
            ? next
            : best,
        null,
      );
      let reading = null;
      if (source.group === "active" || (source.id === "rssi" && !site.scan)) {
        reading = newestReading(site.records, source.id, options.ssid);
      } else if (site.scan) {
        reading = {
          value: passive(source.id, site.scan, options, cutoff),
          time: site.scan.scannedAt,
        };
      }
      const observed = reading?.value ?? null;
      const value =
        metric.type === "issue" && observed != null
          ? Number(
              metric.direction === "above"
                ? observed > cutoff
                : observed < cutoff,
            )
          : observed;
      points.push({
        x: site.x,
        y: site.y,
        name: reading?.name || latest?.point.name || site.name,
        index: reading?.index ?? latest?.index ?? null,
        value,
        observed,
        time: reading?.time ?? null,
      });
    }
    return { metric, points, threshold: cutoff ?? null };
  }
  const demoModes = {
    2.4: ["b", "g", "n"],
    5: ["a", "n", "ac"],
    6: ["ax", "be"],
  };
  function populateDemo(project) {
    if (!project.demo) return project;
    project.radioScans ||= [];
    const existing = new Map();
    for (const scan of project.radioScans) {
      if (!onMap(scan.place)) continue;
      existing.set(placeKey(scan.place), scan);
      for (const n of scan.networks) {
        if (!Object.hasOwn(n, "phyModes") && demoModes[n.band])
          n.phyModes = [...demoModes[n.band]];
      }
    }
    for (const p of project.points) {
      const quality = Math.max(0.02, Math.min(1, (p.rssi + 90) / 50));
      const down = Math.round(295 * quality ** 1.9);
      const up = Math.round(114 * quality ** 2.05);
      p.measures = {
        downloadMbps: down,
        uploadMbps: up,
        txRateMbps: Math.round(45 + 815 * quality),
        iperfTcpDownMbps: Math.round(7 + 320 * quality ** 1.5),
        iperfTcpUpMbps: Math.round(3 + 210 * quality ** 1.7),
        iperfUdpDownMbps: Math.round(10 * (2 + 23 * quality)) / 10,
        iperfUdpUpMbps: Math.round(10 * (1 + 24 * quality ** 1.3)) / 10,
        iperfJitterMs: Math.round((1 + (1 - quality) ** 2 * 34) * 10) / 10,
        ...p.measures,
      };
      if (existing.has(placeKey(p))) continue;
      const dominant = p.x < 0.38 ? 1 : p.x < 0.74 ? 0 : 2;
      const networks = [];
      bands.forEach(({ value: band }, i) => {
        const centerMHz = [2437, 5180, 5975][i];
        const channel = [6, 36, 5][i];
        const rssi =
          p.rssi -
          (i === dominant ? 0 : 8 + Math.round(8 * Math.abs(p.x - i / 2)));
        const row = {
          ssid: "Atlas-Office",
          bssid: "02:0a:00:00:00:0" + (i + 1),
          band,
          channel,
          centerMHz,
          widthMHz: 20,
          phyModes: [...demoModes[band]],
          rssi,
          noiseDbm: -100 + Math.round(14 * p.x + 9 * p.y),
          security: i === 2 ? "WPA3 Personal" : "WPA2 Personal",
          countryCode: "JP",
          beaconIntervalMs: 100,
        };
        networks.push(row, {
          ...row,
          ssid: "Atlas-Guest",
          bssid: "02:0a:00:00:01:0" + (i + 1),
          rssi: Math.max(-126, rssi - 2 - Math.round(26 * (1 - p.y))),
        });
      });
      const scan = {
        place: { x: p.x, y: p.y, name: p.name },
        scannedAt: p.time,
        networks,
      };
      project.radioScans.push(scan);
      existing.set(placeKey(p), scan);
    }
    return project;
  }

  function numericDomain(metric, rows) {
    if (metric.group !== "active" && metric.id !== "apCount")
      return metric.domain;
    const [low, high] = metric.domain;
    let maximum = high;
    for (const row of rows) {
      if (Number.isFinite(row.value)) maximum = Math.max(maximum, row.value);
    }
    if (maximum === high) return metric.domain;

    const divisions = metric.id === "apCount" ? 4 : 5;
    const step = maximum / divisions;
    const quantum = Math.max(1, 10 ** Math.floor(Math.log10(step)) / 2);
    const upper = divisions * (Math.ceil(step / quantum) * quantum);
    return [low, Number.isFinite(upper) ? Math.max(upper, maximum) : maximum];
  }

  window.AtlasMetrics = Object.freeze({
    metrics,
    evaluate,
    ssids,
    accessPointReadings,
    populateDemo,
    numericDomain,
  });
})();
