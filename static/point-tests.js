(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const types = [
    ["httpDown", "ダウンロード速度（HTTP）", "downloadMbps"],
    ["httpUp", "アップロード速度（HTTP）", "uploadMbps"],
    ["link", "無線通信速度（送信リンク速度）", "txRateMbps"],
    ["iperfTcpDown", "iPerf TCP ダウンロード速度", "iperfTcpDownMbps"],
    ["iperfTcpUp", "iPerf TCP アップロード速度", "iperfTcpUpMbps"],
    [
      "iperfUdpDown",
      "iPerf UDP ダウンロード速度・ジッター",
      "iperfUdpDownMbps",
    ],
    ["iperfUdpUp", "iPerf UDP アップロード速度・ジッター", "iperfUdpUpMbps"],
  ];
  const endpoints = { httpDown: "", httpUp: "", host: "", port: 5201 };
  const labels = Object.fromEntries(
    types.map(([, label, field]) => [field, label]),
  );
  labels.iperfUdpUpMbps = "iPerf UDP アップロード速度";
  labels.iperfUdpDownMbps = "iPerf UDP ダウンロード速度";
  labels.iperfJitterMs = "iPerf UDP ジッター";

  function format(field, value) {
    return (
      new Intl.NumberFormat("ja-JP", { maximumFractionDigits: 3 }).format(
        value,
      ) + (field === "iperfJitterMs" ? " ms" : " Mbps")
    );
  }
  function iperfResult(doc) {
    const setup = doc?.start?.test_start;
    const { protocol, reverse } = setup || {};
    if (
      doc?.error ||
      (doc?.start?.accepted_connection && !doc.start.connecting_to) ||
      !["TCP", "UDP"].includes(protocol) ||
      ![0, 1, false, true].includes(reverse) ||
      setup.bidir
    )
      throw new Error(
        "完了した単方向のiPerf3クライアント測定（-J）のJSONを選んでください。",
      );
    const end = doc.end;
    const sum =
      end?.sum_received || (end?.sum?.sender === false ? end.sum : null);
    if (
      !sum ||
      !Number.isFinite(sum.bits_per_second) ||
      sum.bits_per_second < 0
    )
      throw new Error("受信側の実効速度が記録されていないJSONです。");
    const field =
      "iperf" +
      (protocol === "TCP" ? "Tcp" : "Udp") +
      (reverse ? "Down" : "Up") +
      "Mbps";
    const values = { [field]: sum.bits_per_second / 1e6 };
    if (
      protocol === "UDP" &&
      (sum.bytes > 0 || sum.packets > (sum.lost_packets ?? 0)) &&
      Number.isFinite(sum.jitter_ms) &&
      sum.jitter_ms >= 0
    )
      values.iperfJitterMs = sum.jitter_ms;
    const stamp = doc.start.timestamp;
    const startTime = Number.isFinite(stamp?.timemillisecs)
      ? stamp.timemillisecs
      : Number.isFinite(stamp?.timesecs)
        ? stamp.timesecs * 1000
        : null;
    const endTime =
      startTime !== null && Number.isFinite(sum.seconds)
        ? new Date(startTime + sum.seconds * 1000)
        : null;
    return {
      values,
      measuredAt:
        endTime && Number.isFinite(endTime.getTime())
          ? endTime.toISOString()
          : null,
    };
  }
  function show({
    point,
    metricId,
    displayDialog,
    runDialog,
    readRadio,
    save,
    back,
  }) {
    displayDialog(
      "この地点の通信テスト",
      "activity",
      '<p id="pt-place"></p><form id="pt-form"><label class="field">測定項目<select id="pt-kind"></select></label>' +
        '<label class="field" id="pt-url-field">測定用URL<input id="pt-url" type="url" placeholder="https://…" autocomplete="off"></label>' +
        '<div id="pt-server-fields"><label class="field">iPerf3サーバー<input id="pt-host" placeholder="例 192.168.1.10" autocomplete="off"></label><label class="field">ポート<input id="pt-port" type="number" min="1" max="65535" step="1"></label></div>' +
        '<p id="pt-note"></p><button id="pt-run" class="btn primary" type="submit">この地点で測定</button></form>' +
        '<details id="pt-import"><summary>既存のiPerf3結果をこの地点に取り込む</summary><p>この地点で取得したクライアント側のJSON（-J）を選択します。</p><input type="file" id="pt-file" accept=".json,application/json"></details>' +
        '<dl class="detail-data" id="pt-values"></dl><div class="dialog-btns"><button class="btn" id="pt-back">地点の詳細に戻る</button></div>',
    );
    $("pt-place").textContent = point.name + " に移動して測定してください。";
    const kind = $("pt-kind");
    kind.replaceChildren(...types.map(([id, label]) => new Option(label, id)));
    const base =
      {
        slowUpload: "uploadMbps",
        slowDownload: "downloadMbps",
        iperfJitterMs: "iperfUdpDownMbps",
      }[metricId] || metricId;
    kind.value = types.find(([, , field]) => field === base)?.[0] || "httpDown";
    $("pt-host").value = endpoints.host;
    $("pt-port").value = endpoints.port;
    function update() {
      const id = kind.value;
      const http = id.startsWith("http"),
        iperf = id.startsWith("iperf");
      $("pt-url-field").hidden = !http;
      $("pt-server-fields").hidden = !iperf;
      $("pt-url").disabled = !http;
      $("pt-host").disabled = $("pt-port").disabled = !iperf;
      $("pt-url").required = http;
      $("pt-host").required = $("pt-port").required = iperf;
      if (http) $("pt-url").value = endpoints[id];
      $("pt-note").textContent =
        id === "link"
          ? "接続中Wi-Fiの送信リンク速度を読み取ります。"
          : http
            ? id === "httpDown"
              ? "測定用ファイルのURLを指定します。"
              : "4 MiBのテストデータを受け取れるHTTP POSTのURLを指定します。"
            : "測定先で iPerf3 サーバー（iperf3 -s）を起動してください。UDPでは受信側のジッターも記録します。";
      const supported =
        id === "link" || !!window.webkit?.messageHandlers?.measurePerformance;
      $("pt-run").disabled = !supported;
      if (!supported)
        $("pt-note").textContent += " この測定はMacアプリで利用できます。";
    }
    kind.onchange = update;
    let recorded = { ...point.measures },
      sources = { ...point.measureMeta };
    function renderResults() {
      const list = $("pt-values");
      list.replaceChildren();
      for (const [field, label] of Object.entries(labels)) {
        if (!Number.isFinite(recorded[field])) continue;
        const term = document.createElement("dt"),
          value = document.createElement("dd");
        term.textContent = label;
        const meta = sources[field];
        value.textContent =
          format(field, recorded[field]) +
          (meta
            ? " · " +
              meta.source +
              " · " +
              new Date(meta.time).toLocaleString("ja-JP") +
              (meta.endpoint ? " · " + meta.endpoint : "")
            : "");
        list.append(term, value);
      }
    }
    async function publish(values, meta) {
      await save(values, meta);
      Object.assign(recorded, values);
      for (const field of Object.keys(values)) sources[field] = meta;
      renderResults();
    }
    $("pt-form").onsubmit = (e) => {
      e.preventDefault();
      runDialog(async () => {
        const id = kind.value,
          http = id.startsWith("http");
        const req = { kind: id };
        let endpoint;
        if (http) {
          req.url = $("pt-url").value.trim();
          const u = new URL(req.url);
          if (
            !["http:", "https:"].includes(u.protocol) ||
            u.username ||
            u.password
          )
            throw new Error(
              "認証情報を含まないHTTPまたはHTTPSのURLを指定してください。",
            );
          endpoints[id] = req.url;
          endpoint = u.host;
        } else if (id !== "link") {
          req.host = endpoints.host = $("pt-host").value.trim();
          req.port = endpoints.port = Number($("pt-port").value);
          endpoint = req.host + ":" + req.port;
        }
        $("pt-run").textContent = "測定中…";
        try {
          const before = await readRadio();
          let result;
          let after = before;
          if (id === "link") {
            if (!Number.isFinite(before.txRateMbps) || before.txRateMbps <= 0)
              throw new Error(
                "接続中Wi-Fiのリンク速度を取得できません。この端末の接続状態を確認してください。",
              );
            result = { values: { txRateMbps: before.txRateMbps } };
          } else {
            result =
              await window.webkit.messageHandlers.measurePerformance.postMessage(
                req,
              );
            after = await readRadio();
            if (
              ["ssid", "bssid"].some(
                (k) => before[k] && after[k] && before[k] !== after[k],
              )
            )
              throw new Error(
                "測定中に接続先が変わりました。同じ地点で再測定してください。",
              );
          }
          await publish(result.values, {
            time: result.measuredAt || new Date().toISOString(),
            source:
              id === "link"
                ? before.source
                : http
                  ? "HTTP"
                  : id.endsWith("Down")
                    ? "iPerf3 ↓"
                    : "iPerf3 ↑",
            ssid:
              before.ssid && before.ssid === after.ssid ? before.ssid : null,
            bssid:
              before.bssid && before.bssid === after.bssid
                ? before.bssid
                : null,
            ...(endpoint ? { endpoint } : {}),
          });
        } finally {
          $("pt-run").textContent = "この地点で測定";
        }
      });
    };
    $("pt-file").onchange = () => {
      const file = $("pt-file").files[0];
      if (!file) return;
      runDialog(async () => {
        $("pt-file").value = "";
        if (file.size > 8 * 1024 * 1024)
          throw new Error("8 MiB以下のiPerf3 JSONを選んでください。");
        const result = iperfResult(JSON.parse(await file.text()));
        await publish(result.values, {
          time: result.measuredAt || new Date().toISOString(),
          source:
            (result.measuredAt ? "iPerf3 JSON" : "iPerf3 JSON（取込日時）") +
            (Object.keys(result.values)[0].includes("Down") ? " ↓" : " ↑"),
          ssid: null,
          bssid: null,
        });
      });
    };
    $("pt-back").onclick = back;
    update();
    renderResults();
  }
  window.AtlasPointTests = Object.freeze({ show, iperfResult });
})();
