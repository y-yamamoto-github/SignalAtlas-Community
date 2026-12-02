(() => {
  "use strict";

  const maxImageBytes = 8 * 1024 * 1024;
  const maxBackupLength = 32 * 1024 * 1024;
  const imageTypes = ["image/png", "image/jpeg", "image/webp"];
  const sources = ["manual", "CoreWLAN", "WLAN", "iw", "scan", "site", "demo"];
  const missingBssids = new Set([
    "00:00:00:00:00:00",
    "ff:ff:ff:ff:ff:ff",
    "02:00:00:00:00:00",
  ]);
  const measureFields = new Set([
    "downloadMbps",
    "uploadMbps",
    "txRateMbps",
    "iperfTcpDownMbps",
    "iperfTcpUpMbps",
    "iperfUdpDownMbps",
    "iperfUdpUpMbps",
    "iperfJitterMs",
  ]);
  let connection;
  let lastValidatedPlan;

  function storageError(error) {
    if (error && error.name === "QuotaExceededError") {
      return new Error(
        "保存容量が足りません。端末の空き容量を確認してください。",
      );
    }
    return new Error(
      "調査の保存領域にアクセスできません。端末の空き容量とデータの保存設定を確認してください。",
    );
  }

  function database() {
    if (!connection) {
      connection = new Promise((resolve, reject) => {
        const request = indexedDB.open("wifi-signal-atlas", 1);
        request.onupgradeneeded = () => {
          const db = request.result;
          db.createObjectStore("projects", { keyPath: "id" });
          db.createObjectStore("settings");
        };
        request.onerror = () => reject(storageError(request.error));
        request.onsuccess = () => {
          const db = request.result;
          db.onversionchange = () => {
            db.close();
            connection = undefined;
          };
          resolve(db);
        };
      }).catch((error) => {
        connection = undefined;
        throw storageError(error);
      });
    }
    return connection;
  }

  // Resolve only when IndexedDB confirms that the whole transaction committed.
  async function transaction(storeNames, mode, run) {
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(storeNames, mode);
      let result;
      let failure;
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(failure || storageError(tx.error));
      const finish = (value) => {
        result = value;
      };
      const abort = (error) => {
        failure = error;
        tx.abort();
      };
      try {
        run(tx, finish, abort);
      } catch (error) {
        abort(error);
      }
    });
  }

  function read(storeName, requestFor) {
    return transaction(storeName, "readonly", (tx, finish) => {
      const request = requestFor(tx.objectStore(storeName));
      request.onsuccess = () => finish(request.result);
    });
  }

  function boundedText(value, length) {
    return typeof value === "string" && value.length <= length;
  }

  function validCoordinate(value) {
    return Number.isFinite(value) && value >= 0 && value <= 1;
  }

  function normalizeBSSID(value) {
    if (!boundedText(value, 128)) return null;
    const mac = value.trim().toLowerCase().replaceAll("-", ":");
    return /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/.test(mac) && !missingBssids.has(mac)
      ? mac
      : null;
  }

  function validTimestamp(value) {
    if (!boundedText(value, 40)) return false;
    const parts =
      /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(
        value,
      );
    if (!parts || !Number.isFinite(Date.parse(value))) return false;
    // Date.parse() accepts some impossible dates such as February 30.
    return (
      new Date(
        parts[1] + "-" + parts[2] + "-" + parts[3] + "T00:00:00Z",
      ).getUTCDate() === Number(parts[3])
    );
  }

  function validatedPoint(point, index) {
    const networkName = (value) => value === null || boundedText(value, 64);
    const validSignal = point?.source === "site"
      ? point.rssi === null && point.ssid === null && point.bssid === null
      : Number.isInteger(point?.rssi) && point.rssi >= -127 && point.rssi <= -1;
    if (
      !point ||
      !validCoordinate(point.x) ||
      !validCoordinate(point.y) ||
      !validSignal ||
      !boundedText(point.name, 160) ||
      !validTimestamp(point.time) ||
      !sources.includes(point.source) ||
      !networkName(point.ssid) ||
      !networkName(point.bssid)
    ) {
      throw new Error(
        "測定点 " +
          (index + 1) +
          " の座標・電波強度・日時・取得情報の形式を確認してください。",
      );
    }
    const { x, y, rssi, name, time, source, ssid, bssid } = point;
    const result = { x, y, rssi, name, time, source, ssid, bssid };
    if (point.measures != null) {
      if (typeof point.measures !== "object" || Array.isArray(point.measures))
        throw new Error("速度測定値の形式を確認してください。");
      result.measures = {};
      for (const [field, value] of Object.entries(point.measures)) {
        if (!measureFields.has(field) || !Number.isFinite(value) || value < 0)
          throw new Error("速度またはジッターの値を確認してください。");
        result.measures[field] = value;
      }
    }
    if (point.measureMeta != null) {
      if (
        typeof point.measureMeta !== "object" ||
        Array.isArray(point.measureMeta)
      )
        throw new Error("通信テストの測定条件を確認してください。");
      result.measureMeta = {};
      for (const [field, meta] of Object.entries(point.measureMeta)) {
        if (
          !Object.hasOwn(result.measures || {}, field) ||
          !meta ||
          !validTimestamp(meta.time) ||
          !boundedText(meta.source, 64) ||
          ![meta.ssid, meta.bssid].every(networkName) ||
          (meta.endpoint != null && !boundedText(meta.endpoint, 300))
        )
          throw new Error(
            "通信テストの日時・取得元・接続先を確認してください。",
          );
        result.measureMeta[field] = {
          time: meta.time,
          source: meta.source,
          ssid: meta.ssid,
          bssid: meta.bssid,
        };
        if (meta.endpoint) result.measureMeta[field].endpoint = meta.endpoint;
      }
    }
    return result;
  }

  function scanPlaceKey(place) {
    return place ? place.x + "," + place.y : "current";
  }

  function validatedScan(scan) {
    if (
      !scan ||
      !validTimestamp(scan.scannedAt) ||
      !Array.isArray(scan.networks) ||
      scan.networks.length > 4096
    ) {
      throw new Error("スキャンの日時またはネットワーク一覧を読み取れません。");
    }
    let place = null;
    if (scan.place != null) {
      const { name, x, y } = scan.place;
      if (
        !boundedText(name, 160) ||
        ![x, y].every(validCoordinate)
      )
        throw new Error("スキャン地点の名前または座標を読み取れません。");
      place = { name, x, y };
    }
    const networks = scan.networks.map((n) => {
      if (
        !n ||
        !["2.4", "5", "6"].includes(n.band) ||
        !Number.isInteger(n.channel) ||
        n.channel < 1 ||
        n.channel > (n.band === "2.4" ? 14 : n.band === "5" ? 196 : 233) ||
        !Number.isInteger(n.rssi) ||
        n.rssi < -127 ||
        n.rssi > -1 ||
        ![null, 5, 10, 20, 22, 40, 80, 160, 320].includes(n.widthMHz) ||
        ![n.ssid, n.bssid].every((s) => s === null || boundedText(s, 128)) ||
        (n.centerMHz != null &&
          (!Number.isInteger(n.centerMHz) ||
            n.centerMHz < 2300 ||
            n.centerMHz > 7200))
      ) {
        throw new Error(
          "検出した電波のチャンネルまたは電波強度を読み取れません。",
        );
      }
      const { ssid, bssid, band, channel, rssi, widthMHz } = n;
      const observation = {
        ssid,
        bssid,
        band,
        channel,
        rssi,
        widthMHz,
        centerMHz: n.centerMHz ?? null,
      };
      if (n.phyModes != null) {
        if (
          !Array.isArray(n.phyModes) ||
          n.phyModes.length > 7 ||
          !n.phyModes.every((mode) =>
            ["a", "b", "g", "n", "ac", "ax", "be"].includes(mode),
          )
        )
          throw new Error("PHYモードの形式を確認してください。");
        observation.phyModes = [...new Set(n.phyModes)];
      }
      // Older scan files contain only the radio/channel fields above.
      for (const [field, valid] of [
        [
          "ssidStatus",
          (v) => ["visible", "permission", "unavailable"].includes(v),
        ],
        ["noiseDbm", (v) => Number.isInteger(v) && v >= -127 && v < 0],
        ["security", (v) => boundedText(v, 256)],
        ["countryCode", (v) => typeof v === "string" && /^[A-Z]{2}$/.test(v)],
        ["beaconIntervalMs", (v) => Number.isFinite(v) && v > 0 && v <= 100000],
      ]) {
        if (n[field] == null) continue;
        if (!valid(n[field]))
          throw new Error("スキャンの付加情報を読み取れません。");
        observation[field] = n[field];
      }
      return observation;
    });
    return { scannedAt: scan.scannedAt, place, networks };
  }

  function validatedAntennas(records) {
    const ids = new Set();
    return records.map((antenna) => {
      if (
        !boundedText(antenna?.id, 160) || !antenna.id.trim() ||
        ![antenna.x, antenna.y].every(validCoordinate)
      )
        throw new Error("延長アンテナの識別子と図面上の座標を確認してください。");
      if (ids.has(antenna.id))
        throw new Error("同じ機器に同じ識別子の延長アンテナが複数あります。");
      ids.add(antenna.id);
      const { id, x, y } = antenna;
      return { id, x, y };
    });
  }

  function validatedAccessPoints(records = []) {
    if (!Array.isArray(records))
      throw new Error("AP位置の一覧を読み取れません。");
    if (records.length > 1000)
      throw new Error("1調査に登録できるAP位置は1,000件までです。");
    const ids = new Set();
    const addresses = new Set();
    let antennaCount = 0;
    return records.map((record) => {
      const bssid = normalizeBSSID(record?.bssid);
      if (
        !record ||
        !boundedText(record.id, 160) ||
        !record.id.trim() ||
        !boundedText(record.name, 160) ||
        !record.name.trim() ||
        !bssid ||
        ![record.x, record.y].every(validCoordinate)
      )
        throw new Error("APの名前・BSSID・図面上の座標を確認してください。");
      if (ids.has(record.id))
        throw new Error("同じ識別子のAP位置が複数あります。");
      if (addresses.has(bssid))
        throw new Error("同じBSSIDのAPがすでに登録されています。");
      if (record.kind !== undefined && !["ap", "repeater"].includes(record.kind))
        throw new Error("機器の種類はAPまたは中継器を指定してください。");
      ids.add(record.id);
      addresses.add(bssid);
      const { id, name, x, y } = record;
      const device = { id, name, bssid, x, y };
      if (record.kind === "repeater") device.kind = record.kind;
      if (record.antennas !== undefined) {
        if (!Array.isArray(record.antennas))
          throw new Error("延長アンテナの一覧を読み取れません。");
        antennaCount += record.antennas.length;
        if (antennaCount > 1000)
          throw new Error("1調査に登録できる延長アンテナは合計1,000件までです。");
        const antennas = validatedAntennas(record.antennas);
        if (antennas.length) device.antennas = antennas;
      }
      return device;
    });
  }

  function validatedProject(input) {
    if (
      !input ||
      !boundedText(input.id, 160) ||
      !input.id.trim() ||
      !boundedText(input.name, 160) ||
      !input.name.trim() ||
      typeof input.demo !== "boolean" ||
      (input.plan !== null && typeof input.plan !== "string") ||
      !Array.isArray(input.points)
    ) {
      throw new Error(
        "プロジェクト名・図面・測定点の形式を確認してください。名前は160文字以内です。",
      );
    }
    if (input.points.length > 10000)
      throw new Error("1プロジェクトに保存できる測定点は10,000件までです。");
    const { id, name, plan, demo } = input;
    const points = input.points.map(validatedPoint);
    if (points.some((point) => (point.source === "demo") !== demo)) {
      throw new Error(
        "サンプルと実測の取得情報が一致しません。元の調査データを確認してください。",
      );
    }
    const scans = input.radioScans === undefined ? [] : input.radioScans;
    if (
      !Array.isArray(scans) ||
      scans.length > 10001 ||
      scans.reduce((total, scan) => total + (scan?.networks?.length || 0), 0) >
        20000
    )
      throw new Error(
        "1調査で保持できる周辺Wi-Fiの観測は合計20,000件までです。調査を分けてください。",
      );
    const radioScans = scans.map(validatedScan);
    if (
      new Set(radioScans.map((s) => scanPlaceKey(s.place))).size !==
      radioScans.length
    )
      throw new Error("同じ場所に複数の最新スキャンが含まれています。");
    const result = { id, name, plan, demo, points, radioScans };
    const accessPoints = validatedAccessPoints(input.accessPoints);
    if (accessPoints.length) result.accessPoints = accessPoints;
    return result;
  }

  function imageType(bytes) {
    if ([137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => bytes[i] === v))
      return "image/png";
    if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255)
      return "image/jpeg";
    const tag = (i, s) =>
      [...s].every((c, j) => bytes[i + j] === c.charCodeAt(0));
    if (tag(0, "RIFF") && tag(8, "WEBP")) return "image/webp";
    return null;
  }

  async function verifyPlan(plan) {
    if (plan === null || plan === lastValidatedPlan) return;
    const comma = plan.indexOf(",");
    const mime = imageTypes.find(
      (type) => plan.slice(0, comma) === "data:" + type + ";base64",
    );
    if (!mime) throw new Error("図面はPNG・JPEG・WebP画像を選んでください。");
    const encoded = plan.slice(comma + 1);
    if (!encoded.length || encoded.length > 4 * Math.ceil(maxImageBytes / 3)) {
      throw new Error("図面には8 MiB以下の画像を使用してください。");
    }
    const padding = encoded.endsWith("==") ? 2 : Number(encoded.endsWith("="));
    if (
      encoded.length % 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) ||
      (encoded.length / 4) * 3 - padding > maxImageBytes
    ) {
      throw new Error(
        "図面の画像データを読み取れません。8 MiB以下の画像を選んでください。",
      );
    }
    const header = Uint8Array.from(atob(encoded.slice(0, 24)), (c) =>
      c.charCodeAt(0),
    );
    if (imageType(header) !== mime)
      throw new Error("図面の画像形式と内容が一致しません。");
    const image = new Image();
    image.src = plan;
    try {
      await image.decode();
    } catch {
      throw new Error(
        "図面を画像として読み取れません。元の画像を確認してください。",
      );
    }
    const { naturalWidth: w, naturalHeight: h } = image;
    if (!w || !h || w > 4096 || h > 4096 || w * h > 12000000) {
      throw new Error(
        "図面は縦横それぞれ4096 px以下、合計1200万画素以下に縮小してください。",
      );
    }
    lastValidatedPlan = plan;
  }

  async function readPlan(file) {
    if (!(file instanceof Blob) || !file.size || file.size > maxImageBytes) {
      throw new Error(
        "図面には8 MiB以下のPNG・JPEG・WebP画像を選んでください。",
      );
    }
    const mime = imageType(
      new Uint8Array(await file.slice(0, 18).arrayBuffer()),
    );
    if (!mime) throw new Error("図面はPNG・JPEG・WebP画像を選んでください。");
    const plan = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () =>
        reject(new Error("図面ファイルを読み取れませんでした。"));
      reader.readAsDataURL(file.slice(0, file.size, mime));
    });
    await verifyPlan(plan);
    return plan;
  }

  function hasExtendedDevices(project) {
    return project.accessPoints?.some((ap) => ap.kind === "repeater" || ap.antennas?.length);
  }

  function makeBackup(project) {
    const snapshot = validatedProject(project);
    const hasMapMetrics =
      snapshot.points.some(
        (point) => point.source === "scan" || point.source === "site" || point.measures,
      ) ||
      snapshot.radioScans.some((scan) => scan.networks.some((n) => n.phyModes));
    let version = 1;
    if (snapshot.radioScans.length) version = 2;
    if (hasMapMetrics) version = 3;
    if (snapshot.accessPoints) version = 4;
    if (hasExtendedDevices(snapshot)) version = 5;
    return JSON.stringify({ version, project: snapshot });
  }

  async function parseBackup(text) {
    if (typeof text !== "string" || text.length > maxBackupLength) {
      throw new Error(
        "バックアップは32 Mi文字以内のJSONファイルを選んでください。",
      );
    }
    let backup;
    try {
      backup = JSON.parse(text);
    } catch {
      throw new Error(
        "JSONを読み取れません。書き出したバックアップファイルを選んでください。",
      );
    }
    if (!backup || ![1, 2, 3, 4, 5].includes(backup.version))
      throw new Error("このバックアップのバージョンに対応していません。");
    const project = validatedProject(backup.project);
    if (backup.version < 5 && hasExtendedDevices(project))
      throw new Error("中継器と延長アンテナの復元にはバージョン5の調査データが必要です。");
    if (backup.version < 4 && project.accessPoints)
      throw new Error("AP位置の復元にはバージョン4の調査データが必要です。");
    if (backup.version < 3 && project.points.some(p => p.source === "site"))
      throw new Error("RSSIのない地点の記録にはバージョン3の調査データが必要です。");
    await verifyPlan(project.plan);
    project.id = crypto.randomUUID();
    return project;
  }

  function conflictError() {
    const error = new Error(
      "別の画面で調査が変更または削除されました。画面を再読み込みして最新の調査を確認してください。",
    );
    error.code = "conflict";
    return error;
  }

  async function saveProject(project) {
    const snapshot = validatedProject(project);
    if (snapshot.id === "demo")
      throw new Error("組み込みのサンプルは読み取り専用です。");
    const expected = project.revision ?? 0;
    if (!Number.isSafeInteger(expected) || expected < 0)
      throw new Error(
        "保存履歴を確認できません。画面を再読み込みしてください。",
      );
    await verifyPlan(snapshot.plan);
    await transaction("projects", "readwrite", (tx, finish, abort) => {
      const store = tx.objectStore("projects");
      const request = store.get(snapshot.id);
      request.onsuccess = () => {
        if (
          (!request.result && project.revision != null) ||
          (request.result?.revision ?? 0) !== expected
        ) {
          abort(conflictError());
          return;
        }
        snapshot.revision = expected + 1;
        store.put(snapshot);
      };
    });
    project.revision = snapshot.revision;
    return project;
  }

  async function listProjects() {
    return (await read("projects", (store) => store.getAll()))
      .filter((project) => project.id !== "demo")
      .map((project) => ({ ...project, revision: project.revision ?? 0 }));
  }

  async function getActive() {
    return (await read("settings", (store) => store.get("active"))) ?? null;
  }

  function setActive(id) {
    return transaction(["projects", "settings"], "readwrite", (tx, finish, abort) => {
      const settings = tx.objectStore("settings");
      if (id === null) {
        settings.delete("active");
      } else if (boundedText(id, 160) && id.trim()) {
        const request = tx.objectStore("projects").getKey(id);
        request.onsuccess = () => {
          if (!request.result) abort(conflictError());
          else settings.put(id, "active");
        };
      } else {
        throw new Error("プロジェクトの識別子が正しくありません。");
      }
    });
  }

  async function deleteProject(project, nextActiveId = null) {
    const id = project?.id;
    const expected = project?.revision ?? 0;
    if (!boundedText(id, 160) || !id.trim() || id === "demo" ||
        !Number.isSafeInteger(expected) || expected < 0)
      throw new Error("削除する調査を確認できません。画面を再読み込みしてください。");
    await transaction(["projects", "settings"], "readwrite", (tx, finish, abort) => {
      const projects = tx.objectStore("projects");
      const settings = tx.objectStore("settings");
      const target = projects.get(id);
      target.onsuccess = () => {
        if (!target.result || (target.result.revision ?? 0) !== expected) {
          abort(conflictError());
          return;
        }
        projects.delete(id);
        const active = settings.get("active");
        active.onsuccess = () => {
          if (active.result !== id) return;
          if (boundedText(nextActiveId, 160) && nextActiveId.trim() &&
              nextActiveId !== id && nextActiveId !== "demo") {
            const next = projects.getKey(nextActiveId);
            next.onsuccess = () => {
              if (next.result) settings.put(nextActiveId, "active");
              else settings.delete("active");
            };
          } else {
            settings.delete("active");
          }
        };
      };
    });
  }

  window.AtlasStore = Object.freeze({
    listProjects,
    saveProject,
    deleteProject,
    getActive,
    setActive,
    parseBackup,
    makeBackup,
    readPlan,
    validatedScan,
    scanPlaceKey,
    normalizeBSSID,
  });
})();
