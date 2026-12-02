(() => {
  "use strict";

  function filename(name, suffix) {
    const safe = String(name || "")
      .normalize("NFC")
      .replace(/[<>:"/\\|?*\p{Cc}\p{Cf}]/gu, "_")
      .trim()
      .replace(/^[. ]+|[. ]+$/g, "");
    // Keep multibyte names below common 255-byte filesystem limits.
    const stem = Array.from(safe).slice(0, 48).join("") || "Wi-Fi調査";
    return stem + "_" + suffix;
  }

  async function download(blob, name) {
    const windowsHost = location.origin === "https://signalatlas.local" && window.chrome?.webview;
    if (location.protocol === "signalatlas:" || windowsHost) {
      const base64 = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error("書き出すデータを準備できませんでした。"));
        reader.onload = () => resolve(reader.result.slice(reader.result.indexOf(",") + 1));
        reader.readAsDataURL(blob);
      });
      if (!windowsHost) return window.webkit.messageHandlers.saveExport.postMessage({ name, base64 });
      const id = crypto.randomUUID();
      return new Promise((resolve, reject) => {
        function receive({ data }) {
          if (data?.type !== "exportResult" || data.id !== id) return;
          windowsHost.removeEventListener("message", receive);
          if (data.error) reject(new Error(data.error));
          else resolve(data.result);
        }
        windowsHost.addEventListener("message", receive);
        try {
          windowsHost.postMessage({ type: "saveExport", id, name, base64 });
        } catch (error) {
          windowsHost.removeEventListener("message", receive);
          reject(error);
        }
      });
    }

    const link = document.createElement("a");
    const url = URL.createObjectURL(blob);
    link.href = url;
    link.download = name;
    document.body.append(link);
    try {
      link.click();
    } finally {
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }

  function csvText(value) {
    let text = String(value ?? "");
    // Spreadsheet applications may skip leading blanks and format characters.
    if (
      /^[\s\p{Cc}\p{Cf}]*[=+\-@＝＋－＠]/u.test(text) ||
      /^[\t\r\n]/.test(text)
    ) {
      text = "'" + text;
    }
    return '"' + text.replace(/"/g, '""') + '"';
  }

  function downloadCsv(project) {
    const rows = [
      [
        "測定番号",
        "地点名",
        "X座標（0～1）",
        "Y座標（0～1）",
        "RSSI（dBm）",
        "取得方法",
        "SSID",
        "BSSID",
        "測定日時（ISO 8601）",
      ],
    ];
    project.points.forEach((point, index) => {
      rows.push([
        index + 1,
        csvText(point.name),
        point.x,
        point.y,
        point.rssi,
        csvText(point.source),
        csvText(point.ssid),
        csvText(point.bssid),
        csvText(point.time),
      ]);
    });
    const csv =
      "\ufeff" + rows.map((row) => row.join(",")).join("\r\n") + "\r\n";
    return download(
      new Blob([csv], { type: "text/csv;charset=utf-8" }),
      filename(project.name, "測定ログ.csv"),
    );
  }

  function downloadBackup(project) {
    const json = window.AtlasStore.makeBackup(project);
    return download(
      new Blob([json], { type: "application/json;charset=utf-8" }),
      filename(project.name, "調査データ.json"),
    );
  }

  const font = '"Hiragino Sans", "Yu Gothic", sans-serif';

  function fitTitle(ctx, text, maxWidth) {
    const chars = Array.from(text);
    if (ctx.measureText(text).width <= maxWidth) return text;
    while (
      chars.length &&
      ctx.measureText(chars.join("") + "…").width > maxWidth
    )
      chars.pop();
    return chars.join("") + "…";
  }

  function wrapText(ctx, text, width) {
    const lines = [];
    let line = "";
    for (const char of Array.from(String(text).replace(/[\r\n\t]/g, " "))) {
      if (line && ctx.measureText(line + char).width > width) {
        lines.push(line);
        line = "";
      }
      line += char;
    }
    if (line) lines.push(line);
    return lines;
  }

  function fallbackLegend(project) {
    const scale = SurveyMap.defaultScale;
    return { title: "電波強度（dBm）", context: "", scale,
      status: "測定記録 " + project.points.length + " 件",
      legend: [-90, -80, -70, -60, -50, -40].map(value => ({
        value, label: String(value).replace("-", "−"), color: SurveyMap.colorForValue(value, scale)
      }))
    };
  }

  function legend(ctx, x, y, width, descriptor) {
    ctx.font = "600 16px " + font;
    ctx.fillStyle = "#263d3f";
    ctx.fillText(descriptor.title, x, y);
    ctx.font = "13px " + font;
    y += 20;
    if (descriptor.scale.type === "numeric") {
      const gradient = ctx.createLinearGradient(x, y, x + width, y);
      descriptor.scale.colors.forEach((color, i, colors) => gradient.addColorStop(i / (colors.length - 1), color));
      ctx.fillStyle = gradient;
      ctx.fillRect(x, y, width, 9);
      ctx.fillStyle = "#405457";
      const entries = descriptor.legend;
      entries.forEach((entry, i) => {
        ctx.textAlign = i === 0 ? "left" : i === entries.length - 1 ? "right" : "center";
        ctx.fillText(entry.label, x + i * width / (entries.length - 1), y + 27);
      });
      ctx.textAlign = "left";
      y += 52;
    } else {
      let left = x;
      for (const entry of descriptor.legend) {
        const itemWidth = ctx.measureText(entry.label).width + 39;
        if (left !== x && left + itemWidth > x + width) {
          y += 23;
          left = x;
        }
        ctx.fillStyle = entry.color;
        ctx.fillRect(left, y - 9, 11, 11);
        ctx.fillStyle = "#405457";
        ctx.fillText(entry.label, left + 17, y + 1);
        left += itemWidth;
      }
      y += 28;
    }
    ctx.beginPath();
    ctx.arc(x + 6, y - 4, 6, 0, 2 * Math.PI);
    ctx.fillStyle = "#fff";
    ctx.fill();
    ctx.strokeStyle = "#5d6968";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x + 3, y - 4); ctx.lineTo(x + 9, y - 4); ctx.stroke();
    ctx.fillStyle = "#405457";
    ctx.fillText("未測定", x + 17, y);
    return y;
  }

  async function downloadPng(project, image, options = {}) {
    if (image && (!image.complete || !image.naturalWidth)) await image.decode();
    if (project.plan && !image)
      throw new Error("図面の読み込み後に書き出してください。");

    const aspect = image ? image.naturalWidth / image.naturalHeight : 15 / 8;
    const width = Math.max(1, Math.min(1080, Math.round(820 * aspect)));
    const height = Math.max(1, Math.min(820, Math.round(1080 / aspect)));
    const density = 2;
    const margin = 34;
    const pageWidth = Math.max(700, width + margin * 2);
    const top = 100;
    const metric = options.mapMetric || fallbackLegend(project);
    const apMode = Array.isArray(options.apPropagation);
    const selection = apMode ? options.decaySelection : null;
    const showObstructions = apMode && Array.isArray(options.obstructionCandidates);
    const mapLegend = apMode
      ? { ...metric, title: "APからの減衰（推定RSSI・dBm）" }
      : metric;
    const measure = document.createElement("canvas").getContext("2d");
    measure.font = "13px " + font;
    const textWidth = pageWidth - margin * 2;
    const context = [metric.context];
    if (selection) {
      context.push("減衰の表示対象 " + selection.shown + " / " + selection.total + " 件");
      if (selection.shown > 0 && selection.shown < selection.total) {
        const names = selection.labels.slice(0, 3);
        for (const name of names)
          context.push(fitTitle(measure, "・" + name.replace(/[\r\n\t]/g, " "), textWidth));
        if (selection.shown > names.length)
          context.push("ほか " + (selection.shown - names.length) + " 件");
      }
    }
    if (selection?.total === 0) {
      context.push("対象SSIDと表示設定に該当する送信元がありません。");
    } else if (selection?.shown === 0) {
      context.push("すべてのチェックが外れているため、減衰色は非表示です。");
    } else if (apMode) {
      context.push(
        options.apPropagation.length
          ? "同じBSSIDの実測RSSIと図面上の距離から推定。壁や床材の影響は未反映です。"
          : "登録位置と測定値から減衰を推定できる機器がありません。",
      );
    }
    if (options.apMarkers !== false && options.accessPoints?.length) {
      const devices = options.accessPoints;
      const repeaters = devices.filter((ap) => ap.kind === "repeater").length;
      const antennas = devices.reduce((count, ap) => count + (ap.antennas?.length || 0), 0);
      const equipment = ["AP " + (devices.length - repeaters) + " 台"];
      if (repeaters) equipment.push("中継器 " + repeaters + " 台");
      if (antennas) equipment.push("延長アンテナ " + antennas + " 本");
      context.push((apMode ? "図面の設置ピン　" : "") + equipment.join(" ・ "));
    }
    if (showObstructions && selection?.shown !== 0) {
      const candidates = options.obstructionCandidates.length;
      context.push(
        "障害候補（AP・測定地点の組み合わせ） " + candidates + " 件 / 比較 " + options.obstructionChecks + " 件",
        candidates
          ? "オレンジのピンは、同じBSSIDの実測RSSIが距離からの推定値より10 dB以上低かった測定地点です。"
          : options.obstructionChecks
            ? "実測RSSIが距離からの推定値より10 dB以上低い地点は、比較した範囲では0件でした。"
            : "比較には、対象地点と同じBSSIDを観測した別の3地点以上が必要です。",
      );
    }
    const contextLines = context.flatMap((line) => wrapText(measure, line, textWidth));
    const footer = 157 + contextLines.length * 21;

    const map = document.createElement("canvas");
    window.SurveyMap.draw(map, image, project.points, {
      ...options,
      print: true,
      width,
      height,
      pixelRatio: density,
    });

    const page = document.createElement("canvas");
    page.width = pageWidth * density;
    page.height = (top + height + footer) * density;
    const ctx = page.getContext("2d");
    ctx.scale(density, density);
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, pageWidth, top + height + footer);
    ctx.fillStyle = "#496765";
    ctx.font = "600 15px " + font;
    ctx.fillText("Signal Atlas  /  Wi-Fi ヒートマップ", margin, 31);
    ctx.fillStyle = "#16373a";
    ctx.font = "600 28px " + font;
    const reserve = project.demo ? 110 : 0;
    const title = String(project.name || "Wi-Fi 調査").replace(
      /[\r\n\t]+/g,
      " ",
    );
    ctx.fillText(
      fitTitle(ctx, title, pageWidth - margin * 2 - reserve),
      margin,
      72,
    );
    if (project.demo) {
      ctx.font = "600 14px " + font;
      ctx.fillStyle = "#e6f2ec";
      ctx.fillRect(pageWidth - margin - 98, 49, 98, 29);
      ctx.fillStyle = "#30594f";
      ctx.textAlign = "center";
      ctx.fillText("デモデータ", pageWidth - margin - 49, 69);
      ctx.textAlign = "left";
    }
    const mapX = (pageWidth - width) / 2;
    ctx.drawImage(map, mapX, top, width, height);
    ctx.strokeStyle = "#d8e1dc";
    ctx.strokeRect(mapX, top, width, height);
    const bottom = top + height;
    const legendWidth = Math.min(pageWidth - margin * 2, metric.scale.type === "numeric" ? 580 : 940);
    let y = legend(ctx, margin, bottom + 32, legendWidth, mapLegend);
    ctx.font = "13px " + font;
    ctx.fillStyle = "#405457";
    for (const line of contextLines) {
      y += 21;
      ctx.fillText(line, margin, y);
    }
    const [status, heatLabel] = apMode
      ? ["推定した機器 " + new Set(options.apPropagation.map((model) => model.id)).size + " 台", "減衰色"]
      : [metric.status, "補間色"];
    const showHeat = options.heat !== false && (!selection || options.apPropagation.length > 0);
    ctx.fillText(
      [
        status,
        heatLabel + " " + (showHeat ? "ON" : "OFF"),
        "測定地点 " + (options.markers === false ? "OFF" : "ON"),
      ].join("　・　"),
      margin,
      y + 23,
    );

    const blob = await new Promise((resolve) =>
      page.toBlob(resolve, "image/png"),
    );
    if (!blob) throw new Error("PNG画像を生成できませんでした。");
    return download(blob, filename(project.name, "ヒートマップ.png"));
  }

  window.AtlasExports = Object.freeze({
    downloadCsv,
    downloadBackup,
    downloadPng,
  });
})();
