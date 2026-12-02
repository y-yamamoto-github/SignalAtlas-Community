/* Floor coordinates range from 0 to 1. The caller preserves the plan's aspect ratio. */
(() => {
  "use strict";

  const defaultScale = Object.freeze({
    type: "numeric",
    domain: [-90, -40],
    colors: ["#e85c55", "#f08b43", "#f3bc48", "#c1cf62", "#75ba84", "#39a79b"],
  });
  const layerSize = 360;
  const maxScreenSide = 4096;
  const maxScreenPixels = 8 * 1024 * 1024;
  const heatCache = new WeakMap();
  const propagationCache = new WeakMap();
  const colorCache = new WeakMap();

  function unpack(color) {
    const number = parseInt(color.slice(1), 16);
    return [(number >> 16) & 255, (number >> 8) & 255, number & 255];
  }

  function colorTable(scale) {
    let table = colorCache.get(scale);
    if (table) return table;
    const anchors = scale.colors.map(unpack);
    table = new Uint8ClampedArray(256 * 3);
    for (let i = 0; i < 256; i++) {
      const position = (i / 255) * (anchors.length - 1);
      const first = Math.min(anchors.length - 2, Math.floor(position));
      const t = position - first;
      for (let channel = 0; channel < 3; channel++) {
        table[i * 3 + channel] =
          anchors[first][channel] * (1 - t) + anchors[first + 1][channel] * t;
      }
    }
    colorCache.set(scale, table);
    return table;
  }

  function numericIndex(value, domain) {
    return (
      Math.round(
        255 *
          Math.max(
            0,
            Math.min(1, (value - domain[0]) / (domain[1] - domain[0])),
          ),
      ) * 3
    );
  }

  function colorForValue(value, scale = defaultScale) {
    if (value === null || value === undefined) return "#ffffff";
    if (scale.type !== "numeric") {
      return (
        scale.categories.find((c) => c.value === value)?.color || "#a2abab"
      );
    }
    const i = numericIndex(value, scale.domain),
      colors = colorTable(scale);
    return (
      "rgb(" + colors[i] + ", " + colors[i + 1] + ", " + colors[i + 2] + ")"
    );
  }

  function uniqueSites(points, numeric) {
    const sites = new Map();
    for (const point of points) {
      const key = point.x + "," + point.y;
      const site = sites.get(key);
      if (!site) {
        sites.set(key, {
          x: point.x,
          y: point.y,
          value: point.value,
          sum: point.value ?? 0,
          count: Number(point.value !== null),
        });
      } else if (point.value !== null) {
        if (numeric) site.sum += point.value;
        site.count++;
        site.value = numeric ? site.sum / site.count : point.value;
      }
    }
    return sites.values();
  }

  function fade(d) {
    const t = Math.max(0, 1 - d);
    return t * t * (3 - 2 * t);
  }

  const onMap = (p) =>
    p &&
    Number.isFinite(p.x) &&
    p.x >= 0 &&
    p.x <= 1 &&
    Number.isFinite(p.y) &&
    p.y >= 0 &&
    p.y <= 1;

  const obstructionThresholdDb = 10;

  function groupAccessPointReadings(
    accessPoints,
    observations,
    floorWidth,
    floorHeight,
  ) {
    if (
      !Number.isFinite(floorWidth) ||
      !Number.isFinite(floorHeight) ||
      floorWidth <= 0 ||
      floorHeight <= 0
    )
      return [];
    // Relative distances are enough for the distance ratio in the log model.
    const longestSide = Math.max(floorWidth, floorHeight);
    const scaleX = floorWidth / longestSide;
    const scaleY = floorHeight / longestSide;
    const byAccessPoint = new Map();
    for (const ap of accessPoints) {
      if (onMap(ap) && ap.bssid)
        byAccessPoint.set(ap.bssid, { ap, sites: new Map() });
    }
    for (const reading of observations) {
      const group = byAccessPoint.get(reading?.bssid);
      if (
        group &&
        onMap(reading) &&
        Number.isFinite(reading.rssi) &&
        reading.rssi >= -127 &&
        reading.rssi < 0
      )
        group.sites.set(reading.x + "," + reading.y, reading);
    }

    return [...byAccessPoint.values()].map(({ ap, sites }) => {
      const antennas = (ap.antennas || []).filter(onMap);
      const sources = antennas.length ? antennas : [ap];
      const readings = [...sites.values()].map((reading) => {
        // A BSSID identifies the radio, not its individual cable endpoints.
        // Fit each measured site once using its nearest enabled radiator.
        let nearestSquared = Infinity;
        let antennaId = null;
        for (const source of sources) {
          const dx = (reading.x - source.x) * scaleX;
          const dy = (reading.y - source.y) * scaleY;
          const squared = dx * dx + dy * dy;
          // Equal distances use the first antenna in the registered order.
          if (squared < nearestSquared) {
            nearestSquared = squared;
            antennaId = source === ap ? null : source.id;
          }
        }
        const distance = Math.max(1 / layerSize, Math.sqrt(nearestSquared));
        return { ...reading, distance, logDistance: Math.log10(distance), antennaId };
      });
      return { ap, sources, readings, scaleX, scaleY };
    });
  }

  function readingStatistics(readings) {
    let near = Infinity;
    let far = 0;
    let sumRssi = 0;
    let sumLog = 0;
    let sumLogSquared = 0;
    let sumLogRssi = 0;
    for (const { distance, logDistance, rssi } of readings) {
      near = Math.min(near, distance);
      far = Math.max(far, distance);
      sumRssi += rssi;
      sumLog += logDistance;
      sumLogSquared += logDistance ** 2;
      sumLogRssi += logDistance * rssi;
    }
    return {
      count: readings.length,
      near,
      far,
      sumRssi,
      sumLog,
      sumLogSquared,
      sumLogRssi,
    };
  }

  function fitDistance(statistics, near, far, omitted) {
    // Nearly equal distances do not constrain a useful decay rate.
    if (far < near * 1.2) return null;
    const n = statistics.count - (omitted ? 1 : 0);
    const log = omitted?.logDistance ?? 0;
    const rssi = omitted?.rssi ?? 0;
    const meanLog = (statistics.sumLog - log) / n;
    const meanRssi = (statistics.sumRssi - rssi) / n;
    const variance = statistics.sumLogSquared - log ** 2 - n * meanLog ** 2;
    const covariance = statistics.sumLogRssi - log * rssi - n * meanLog * meanRssi;
    if (variance <= 0) return null;
    const lossPerDecade = -covariance / variance;
    if (!Number.isFinite(lossPerDecade) || lossPerDecade <= 1e-8) return null;
    return { meanLog, meanRssi, lossPerDecade };
  }

  function fitAccessPoints(accessPoints, observations, floorWidth, floorHeight) {
    const models = [];
    for (const { ap, sources, readings, scaleX, scaleY } of groupAccessPointReadings(
      accessPoints,
      observations,
      floorWidth,
      floorHeight,
    )) {
      if (readings.length < 2) continue;
      const stats = readingStatistics(readings);
      const { near, far } = stats;
      const fit = fitDistance(stats, near, far);
      if (!fit) continue;
      const { meanLog, meanRssi, lossPerDecade } = fit;
      const model = {
        id: ap.id,
        samples: readings.length,
        near,
        far,
        referenceRssi: meanRssi + lossPerDecade * (meanLog - Math.log10(near)),
        lossPerDecade,
        scaleX,
        scaleY,
      };
      for (const source of sources) {
        const centered = { ...model, x: source.x, y: source.y };
        if (source !== ap) centered.antennaId = source.id;
        models.push(centered);
      }
    }
    return models;
  }

  function findObstructionCandidates(
    accessPoints,
    observations,
    floorWidth,
    floorHeight,
    isVisible = () => true,
  ) {
    let checks = 0;
    const candidates = [];
    for (const { ap, readings } of groupAccessPointReadings(
      accessPoints,
      observations,
      floorWidth,
      floorHeight,
    )) {
      if (readings.length < 4) continue;
      readings.sort((a, b) => a.distance - b.distance);
      const stats = readingStatistics(readings);
      const last = readings.length - 1;
      for (const [index, reading] of readings.entries()) {
        // Hidden sources still provide reference measurements for visible sites.
        if (!isVisible(ap.id, reading.antennaId)) continue;
        const near = readings[index === 0 ? 1 : 0].distance;
        const far = readings[index === last ? last - 1 : last].distance;
        if (reading.distance < near || reading.distance > far) continue;
        // Compare a reading against the fit of the other sites so the tested
        // reading cannot influence its own baseline.
        const fit = fitDistance(stats, near, far, reading);
        if (!fit) continue;
        checks++;
        const { meanLog, meanRssi, lossPerDecade } = fit;
        const predicted =
          meanRssi - lossPerDecade * (reading.logDistance - meanLog);
        const expected = Math.max(-127, Math.min(0, predicted));
        const loss = expected - reading.rssi;
        if (loss < obstructionThresholdDb - 1e-9) continue;
        candidates.push({
          apId: ap.id,
          bssid: ap.bssid,
          apName: ap.name,
          name: reading.name,
          x: reading.x,
          y: reading.y,
          observed: reading.rssi,
          expected,
          loss,
        });
      }
    }
    candidates.sort((a, b) => b.loss - a.loss);
    return { checks, candidates };
  }

  function buildPropagationLayer(width, height, models, scale) {
    const layer = document.createElement("canvas");
    layer.width = width;
    layer.height = height;
    const ctx = layer.getContext("2d");
    const pixels = ctx.createImageData(width, height);
    const count = width * height;
    const strongest = new Float32Array(count).fill(-Infinity);
    const colors = colorTable(scale);
    for (const model of models) {
      const cx = model.x * width - 0.5;
      const cy = model.y * height - 0.5;
      const dx = model.scaleX / width;
      const dy = model.scaleY / height;
      const radiusSquared = model.far * model.far;
      const nearSquared = model.near * model.near;
      const edge = model.far * 0.12;
      const xMin = Math.max(0, Math.ceil(cx - model.far / dx));
      const xMax = Math.min(width - 1, Math.floor(cx + model.far / dx));
      const yMin = Math.max(0, Math.ceil(cy - model.far / dy));
      const yMax = Math.min(height - 1, Math.floor(cy + model.far / dy));
      for (let y = yMin; y <= yMax; y++) {
        const dySquared = ((y - cy) * dy) ** 2;
        for (let x = xMin; x <= xMax; x++) {
          const squared = ((x - cx) * dx) ** 2 + dySquared;
          if (squared >= radiusSquared) continue;
          const distance = Math.sqrt(squared);
          const i = y * width + x;
          const offset = i * 4;
          const alpha = Math.round(
            255 * fade(Math.max(0, 1 - (model.far - distance) / edge)),
          );
          pixels.data[offset + 3] = Math.max(pixels.data[offset + 3], alpha);
          // Cap the estimate inside the nearest measured radius, rather than
          // extrapolating the logarithm as distance approaches zero.
          const rssi =
            squared <= nearSquared
              ? model.referenceRssi
              : model.referenceRssi -
                model.lossPerDecade * Math.log10(distance / model.near);
          if (rssi <= strongest[i]) continue;
          strongest[i] = rssi;
          const c = numericIndex(rssi, scale.domain);
          pixels.data[offset] = colors[c];
          pixels.data[offset + 1] = colors[c + 1];
          pixels.data[offset + 2] = colors[c + 2];
        }
      }
    }
    ctx.putImageData(pixels, 0, 0);
    return layer;
  }

  function buildLayer(width, height, points, scale) {
    const layer = document.createElement("canvas");
    layer.width = width;
    layer.height = height;
    const ctx = layer.getContext("2d");
    const pixels = ctx.createImageData(width, height);
    const count = width * height;
    const numeric = scale.type === "numeric";
    const weights = numeric ? new Float64Array(count) : null;
    const sums = numeric ? new Float64Array(count) : null;
    const nearest = new Float32Array(count).fill(1);
    const second = numeric ? new Float32Array(count).fill(1) : null;
    const nearestClass = numeric ? null : new Int16Array(count).fill(-1);
    const unknownDist = new Float32Array(count).fill(1);
    const categories = scale.categories || [];
    const catColors = categories.map((c) => unpack(c.color));
    const colors = numeric ? colorTable(scale) : null;
    const radius = Math.max(1, Math.min(width, height) * 0.38);
    const radiusSquared = radius * radius;
    for (const site of uniqueSites(points, numeric)) {
      const cx = site.x * width - 0.5,
        cy = site.y * height - 0.5;
      const categoryIndex = numeric
        ? -1
        : categories.findIndex((c) => c.value === site.value);
      const xMin = Math.max(0, Math.ceil(cx - radius)),
        xMax = Math.min(width - 1, Math.floor(cx + radius));
      const yMin = Math.max(0, Math.ceil(cy - radius)),
        yMax = Math.min(height - 1, Math.floor(cy + radius));
      for (let y = yMin; y <= yMax; y++) {
        const dySquared = (y - cy) ** 2;
        for (let x = xMin; x <= xMax; x++) {
          const d = ((x - cx) ** 2 + dySquared) / radiusSquared;
          if (d >= 1) continue;
          const i = y * width + x;
          if (site.value === null) {
            unknownDist[i] = Math.min(unknownDist[i], d);
            continue;
          }
          if (numeric) {
            const weight = (1 - d) ** 2 / Math.max(1e-12, d);
            weights[i] += weight;
            sums[i] += site.value * weight;
          }
          if (d < nearest[i]) {
            if (numeric) second[i] = nearest[i];
            else nearestClass[i] = categoryIndex;
            nearest[i] = d;
          } else if (numeric && d < second[i]) {
            second[i] = d;
          }
        }
      }
    }
    for (let i = 0; i < count; i++) {
      if (nearest[i] >= unknownDist[i] || nearest[i] >= 1) continue;
      const local = fade(nearest[i] / 0.48 ** 2);
      let alpha = local;
      const offset = i * 4;
      if (numeric) {
        alpha = Math.max(local, Math.sqrt(fade(nearest[i]) * fade(second[i])));
        const c = numericIndex(sums[i] / weights[i], scale.domain);
        pixels.data[offset] = colors[c];
        pixels.data[offset + 1] = colors[c + 1];
        pixels.data[offset + 2] = colors[c + 2];
      } else {
        const rgb = catColors[nearestClass[i]];
        if (!rgb) continue;
        // Discrete categories and issues use only the nearest measured site's
        // local footprint. Blending category codes would invent a new class.
        pixels.data[offset] = rgb[0];
        pixels.data[offset + 1] = rgb[1];
        pixels.data[offset + 2] = rgb[2];
      }
      pixels.data[offset + 3] = Math.round(255 * alpha);
    }
    ctx.putImageData(pixels, 0, 0);
    return layer;
  }

  function heatLayer(canvas, width, height, points, scale, propagation) {
    const ratio = layerSize / Math.max(width, height);
    const w = Math.max(1, Math.round(width * ratio)),
      h = Math.max(1, Math.round(height * ratio));
    const cache = propagation ? propagationCache : heatCache;
    const key = JSON.stringify([
      w,
      h,
      scale,
      propagation ?? points.map((p) => [p.x, p.y, p.value]),
    ]);
    let cached = cache.get(canvas);
    if (!cached || cached.key !== key) {
      const layer = propagation
        ? buildPropagationLayer(w, h, propagation, scale)
        : buildLayer(w, h, points, scale);
      cached = { key, layer };
      cache.set(canvas, cached);
    }
    return cached.layer;
  }

  function circle(ctx, x, y, radius, fill, stroke, lineWidth) {
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }

  function marker(ctx, point, width, height, scale, selected, size) {
    const x = point.x * width,
      y = point.y * height;
    if (selected) circle(ctx, x, y, size + 4, "#ffffffdd", "#223b32", 2);
    if (point.value === null) {
      circle(ctx, x, y, size, "#ffffff", "#5d6968", 1.2);
      ctx.beginPath();
      ctx.moveTo(x - size / 2, y);
      ctx.lineTo(x + size / 2, y);
      ctx.stroke();
    } else {
      circle(ctx, x, y, size, "#ffffff", "#2e4439", 1.2);
      ctx.beginPath();
      ctx.arc(x, y, size - 1.9, 0, Math.PI * 2);
      ctx.fillStyle = colorForValue(point.value, scale);
      ctx.fill();
    }
  }

  function accessPointMarker(ctx, ap, width, height, size) {
    const x = ap.x * width;
    const y = ap.y * height;
    ctx.save();
    ctx.fillStyle = "#102036";
    const repeater = ap.kind === "repeater";
    ctx.strokeStyle = repeater ? "#c5b8ff" : "#9af9e5";
    ctx.lineWidth = 2;
    ctx.fillRect(x - size, y - size, size * 2, size * 2);
    ctx.strokeRect(x - size, y - size, size * 2, size * 2);
    ctx.font = "700 " + size + "px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = repeater ? "#e4dcff" : "#c6fff2";
    ctx.fillText(repeater ? "中継" : "AP", x, y);
    if (ap.name) {
      const right = width - x > x;
      const space = (right ? width - x : x) - size - 12;
      const nameWidth = ctx.measureText(ap.name).width;
      if (nameWidth < space) {
        const left = right ? x + size + 4 : x - size - nameWidth - 12;
        const middle = Math.max(size + 1, Math.min(height - size - 1, y));
        ctx.fillStyle = "#102036";
        ctx.fillRect(left, middle - size / 1.5, nameWidth + 8, size * 1.33);
        ctx.textAlign = "left";
        ctx.fillStyle = "#ffffff";
        ctx.fillText(ap.name, left + 4, middle);
      }
    }
    ctx.restore();
  }

  function drawAntennaCables(ctx, devices, width, height) {
    ctx.save();
    ctx.beginPath();
    for (const device of devices) {
      for (const antenna of device.antennas || []) {
        if (!onMap(antenna)) continue;
        ctx.moveTo(device.x * width, device.y * height);
        ctx.lineTo(antenna.x * width, antenna.y * height);
      }
    }
    // A dark outline keeps the cable visible on both floor plans and heat.
    ctx.lineCap = "round";
    ctx.strokeStyle = "#183647";
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.strokeStyle = "#8de8e4";
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }

  function antennaMarker(ctx, antenna, index, width, height, size) {
    const x = antenna.x * width, y = antenna.y * height;
    ctx.save();
    circle(ctx, x, y, size, "#123b44", "#98f4ef", 2);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 " + size + "px system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("A" + (index + 1), x, y, size * 1.8);
    ctx.restore();
  }

  function obstructionMarkers(ctx, candidates, width, height, offsetDots) {
    const size = Math.max(7, Math.min(11, Math.min(width, height) * 0.018));
    const visited = new Set();
    for (const point of candidates) {
      if (!onMap(point)) continue;
      const key = point.x + "," + point.y;
      if (visited.has(key)) continue;
      visited.add(key);
      const x = Math.max(size + 1, Math.min(width - size - 1, point.x * width));
      const anchor = point.y * height;
      const offset = offsetDots ? size + 7 : 0;
      const y = Math.max(size + 1, Math.min(
        height - size - 1,
        anchor >= size + offset + 1 ? anchor - offset : anchor + offset,
      ));
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(x, y - size);
      ctx.lineTo(x + size, y);
      ctx.lineTo(x, y + size);
      ctx.lineTo(x - size, y);
      ctx.closePath();
      ctx.fillStyle = "#ffad62";
      ctx.strokeStyle = "#302317";
      ctx.lineWidth = 1.6;
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = "#302317";
      ctx.font = "750 " + (size + 4) + "px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("!", x, y);
      ctx.restore();
    }
  }

  function draw(canvas, image, points = [], options = {}) {
    const bounds = canvas.getBoundingClientRect();
    const width = options.width ?? bounds.width,
      height = options.height ?? bounds.height;
    if (!(width > 0 && height > 0)) return;
    const requestedRatio = Math.min(
      3,
      Math.max(1, options.pixelRatio ?? (window.devicePixelRatio || 1)),
    );
    const requestedWidth = Math.max(1, Math.round(width * requestedRatio));
    const requestedHeight = Math.max(1, Math.round(height * requestedRatio));
    // Only the visible map is zoomable. Its CSS size can exceed the viewport
    // several times on a high-density screen.
    const bitmapScale = options.print ? 1 : Math.min(
      1,
      maxScreenSide / Math.max(requestedWidth, requestedHeight),
      Math.sqrt(maxScreenPixels / (requestedWidth * requestedHeight)),
    );
    const pixelWidth = Math.max(1, Math.floor(requestedWidth * bitmapScale)),
      pixelHeight = Math.max(1, Math.floor(requestedHeight * bitmapScale));
    // Shrink before growing the other dimension when switching floor plans.
    if (canvas.height > pixelHeight) canvas.height = pixelHeight;
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    const ctx = canvas.getContext("2d");
    const rows =
      options.mapMetric?.rows ??
      points.map((p, index) => ({ ...p, index, value: p.rssi }));
    const scale = options.mapMetric?.scale ?? defaultScale;
    const valid = rows.filter(onMap);
    const propagation = scale.type === "numeric" ? options.apPropagation : null;
    const hasHeat = propagation
      ? propagation.length > 0
      : valid.some((p) => p.value !== null);
    const floor = options.bundledPlan
      ? { left: 0.039, top: 0.057, right: 0.961, bottom: 0.943 }
      : null;
    const blueprint = floor && !options.print;
    const hasImage = image && image.complete && image.naturalWidth;
    function clipFloor() {
      ctx.beginPath();
      ctx.rect(
        floor.left * width,
        floor.top * height,
        (floor.right - floor.left) * width,
        (floor.bottom - floor.top) * height,
      );
      ctx.clip();
    }
    ctx.save();
    ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.save();
    if (floor) clipFloor();
    ctx.fillStyle = blueprint ? "#13273c" : "#ffffff";
    ctx.fillRect(0, 0, width, height);
    if (hasImage && !blueprint)
      ctx.drawImage(image, 0, 0, width, height);
    ctx.restore();
    if (options.heat !== false && hasHeat) {
      ctx.save();
      if (
        floor &&
        (propagation ?? valid).every(
          (p) =>
            p.x >= floor.left &&
            p.x <= floor.right &&
            p.y >= floor.top &&
            p.y <= floor.bottom,
        )
      )
        clipFloor();
      ctx.globalCompositeOperation = blueprint ? "source-over" : "multiply";
      ctx.globalAlpha = Math.max(
        0,
        Math.min(1, Number.isFinite(options.opacity) ? options.opacity : 0.64),
      );
      ctx.drawImage(
        heatLayer(canvas, width, height, valid, scale, propagation),
        0,
        0,
        width,
        height,
      );
      ctx.restore();
    }
    if (blueprint && hasImage) {
      // Keep walls and room labels above the heat field on the bundled blueprint.
      ctx.save();
      ctx.shadowColor = "#061320";
      ctx.shadowBlur = 2 * pixelWidth / width;
      ctx.drawImage(image, 0, 0, width, height);
      ctx.restore();
    }
    const devices = options.apMarkers === false
      ? []
      : (options.accessPoints ?? []).filter(onMap);
    if (devices.some((device) => device.antennas?.length))
      drawAntennaCables(ctx, devices, width, height);
    if (options.markers !== false) {
      const size = Math.max(
        4.5,
        Math.min(6.3, Math.min(width, height) * 0.016),
      );
      const selected =
        options.selected != null
          ? valid.find((p) => p.index === options.selected)
          : null;
      for (const p of valid)
        if (p !== selected) marker(ctx, p, width, height, scale, false, size);
      if (selected) marker(ctx, selected, width, height, scale, true, size);
    }
    if (options.print) {
      const size = Math.max(8, Math.min(14, Math.min(width, height) * 0.025));
      for (const device of devices) {
        accessPointMarker(ctx, device, width, height, size);
        (device.antennas || []).forEach((antenna, index) => {
          if (onMap(antenna)) antennaMarker(ctx, antenna, index, width, height, size);
        });
      }
    }
    if (options.print && options.obstructionCandidates?.length)
      obstructionMarkers(
        ctx,
        options.obstructionCandidates,
        width,
        height,
        options.markers !== false,
      );
    ctx.restore();
  }
  window.SurveyMap = Object.freeze({
    draw,
    fitAccessPoints,
    findObstructionCandidates,
    obstructionThresholdDb,
    colorForValue,
    colorForRssi: (value) => colorForValue(value),
    defaultScale,
  });
})();
