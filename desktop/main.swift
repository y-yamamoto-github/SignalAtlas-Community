import AppKit
import CoreWLAN
import CoreLocation
import UniformTypeIdentifiers
import WebKit

private let appURL = URL(string: "signalatlas://app/")!

private func isAppOrigin(_ url: URL?) -> Bool {
    guard let url else { return false }
    return url.scheme == appURL.scheme && url.host == appURL.host &&
        url.user == nil && url.password == nil && url.port == nil
}

private enum LocationAccess: String {
    case authorized, notDetermined, denied, restricted, servicesDisabled, unknown

    init(servicesEnabled: Bool, authorization: CLAuthorizationStatus) {
        guard servicesEnabled else { self = .servicesDisabled; return }
        switch authorization {
        case .authorizedAlways: self = .authorized
        case .denied: self = .denied
        case .restricted: self = .restricted
        case .notDetermined: self = .notDetermined
        @unknown default: self = .unknown
        }
    }

    var notice: String? {
        switch self {
        case .authorized: return nil
        case .notDetermined:
            return "SSIDの取得には位置情報の許可が必要です。Signal Atlasを開いた状態で許可し、もう一度スキャンしてください。"
        case .denied:
            return "Signal Atlasの位置情報が許可されていません。システム設定の「プライバシーとセキュリティ」→「位置情報サービス」でSignal Atlasをオンにし、再スキャンしてください。"
        case .servicesDisabled:
            return "Macの位置情報サービスがオフです。システム設定の「プライバシーとセキュリティ」→「位置情報サービス」でサービスとSignal Atlasをオンにし、再スキャンしてください。"
        case .restricted:
            return "このMacでは位置情報の利用が制限されています。スクリーンタイムや管理者の設定を確認してください。"
        case .unknown:
            return "位置情報の許可状態を確認できません。システム設定でSignal Atlasの位置情報を確認してから再スキャンしてください。"
        }
    }
}

private func usableSSID(_ value: String) -> Bool {
    let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
    return !trimmed.isEmpty && trimmed.lowercased() != "<redacted>" &&
        !value.unicodeScalars.contains { $0.properties.generalCategory == .control }
}

private func publicSSID(_ name: @autoclosure () -> String?, bytes: @autoclosure () -> Data?,
                        access: LocationAccess) -> String? {
    guard access == .authorized else { return nil }
    if let name = name() { return usableSSID(name) ? name : nil }
    // Only consult CoreWLAN's public bytes when it could not supply text.
    // Never substitute bytes for a privacy marker or a blank/hidden SSID.
    guard let data = bytes(), (1...32).contains(data.count) else { return nil }
    for encoding in [String.Encoding.utf8, .shiftJIS] {
        if let text = String(data: data, encoding: encoding), usableSSID(text),
           text.data(using: encoding) == data { return text }
    }
    return nil
}

private func publicBSSID(_ name: @autoclosure () -> String?, access: LocationAccess) -> String? {
    guard access == .authorized, let name = name()?.lowercased(),
          !["00:00:00:00:00:00", "02:00:00:00:00:00", "ff:ff:ff:ff:ff:ff"].contains(name) else { return nil }
    let bytes = Array(name.utf8)
    guard bytes.count == 17, bytes.enumerated().allSatisfy({ index, byte in
        index % 3 == 2 ? byte == 58 : (48...57).contains(byte) || (97...102).contains(byte)
    }) else { return nil }
    return name
}

private func readRadio(access: LocationAccess) -> [String: Any] {
    let unavailable: [String: Any] = [
        "ok": false, "error": "RSSIを取得できません。Macを測定対象のWi-Fiに接続して再測定してください。"
    ]
    guard let interface = CWWiFiClient.shared().interface(), interface.powerOn() else {
        return unavailable
    }
    let rssi = interface.rssiValue()
    guard (-127 ..< 0).contains(rssi) else { return unavailable }
    // macOS may withhold the identifiers while still returning a valid RSSI.
    let txRate = interface.transmitRate()
    let reading: [String: Any] = [
        "rssi": rssi, "ssid": publicSSID(interface.ssid(), bytes: interface.ssidData(), access: access) as Any? ?? NSNull(),
        "txRateMbps": txRate.isFinite && txRate > 0 ? txRate as Any : NSNull(),
        "bssid": publicBSSID(interface.bssid(), access: access) as Any? ?? NSNull(), "source": "CoreWLAN"
    ]
    return ["ok": true, "reading": reading]
}

private func frequencyMHz(channel: Int, band: CWChannelBand) -> Int? {
    switch band {
    case .band2GHz where (1...13).contains(channel): return 2407 + channel * 5
    case .band2GHz where channel == 14: return 2484
    case .band5GHz where (182...196).contains(channel): return 4000 + channel * 5
    case .band5GHz where (1...181).contains(channel): return 5000 + channel * 5
    case .band6GHz where channel == 2: return 5935
    case .band6GHz where (1...233).contains(channel): return 5950 + channel * 5
    default: return nil
    }
}

// IEEE 802.11 global operating classes 83/84, 116–128, 132/133.
// Use only allocations with one possible bonded block for this primary.
private func standardCenter(primary: Int, band: CWChannelBand, width: Int) -> Int? {
    guard width == 40 || width == 80 else { return nil }
    var centerChannel: Int
    switch band {
    case .band2GHz where width == 40:
        if (1...4).contains(primary) { centerChannel = primary + 2 }
        else if (10...13).contains(primary) { centerChannel = primary - 2 }
        else { return nil }
    case .band5GHz:
        let centers80 = [42, 58, 106, 122, 138, 155, 171]
        guard let block = centers80.first(where: { [2, 6].contains(abs($0 - primary)) }) else { return nil }
        centerChannel = width == 80 ? block : block + (primary < block ? -4 : 4)
    case .band6GHz:
        guard (1...233).contains(primary), primary % 4 == 1 else { return nil }
        let spacing = width / 5
        let first = 1 + ((primary - 1) / spacing) * spacing
        guard first + spacing - 4 <= 233 else { return nil }
        centerChannel = first + spacing / 2 - 2
    default: return nil
    }
    return frequencyMHz(channel: centerChannel, band: band)
}

// CoreWLAN supplies the primary channel and width. The bonded center, when
// available, is advertised separately in the HT, VHT or HE Operation element.
private func bondedCenter(primary: Int, band: CWChannelBand, width: Int, elements: Data?) -> Int? {
    guard let primaryMHz = frequencyMHz(channel: primary, band: band) else { return nil }
    if width == 20 { return primaryMHz }
    let bytes = Array(elements ?? Data())
    var foundOperation = false
    var cursor = 0
    while cursor + 2 <= bytes.count {
        let kind = bytes[cursor], length = Int(bytes[cursor + 1])
        let start = cursor + 2
        cursor = start + length
        guard cursor <= bytes.count else { return nil }

        var center: Int?
        if kind == 61, length >= 2, band != .band6GHz, width == 40, bytes[start] == primary {
            foundOperation = true
            let secondary = bytes[start + 1] & 3
            if secondary == 1 { center = primary + 2 }
            if secondary == 3 { center = primary - 2 }
        } else if kind == 192, length >= 3, band == .band5GHz, width >= 80 {
            foundOperation = true
            let mode = bytes[start], seg0 = Int(bytes[start + 1]), seg1 = Int(bytes[start + 2])
            if mode == 1, width == 80, seg1 == 0 { center = seg0 }
            if mode == 1, width == 160, abs(seg0 - seg1) == 8, seg1 > 0 { center = seg1 }
            if mode == 2, width == 160 { center = seg0 }
        } else if kind == 255, length >= 12, band == .band6GHz,
                  bytes[start] == 36, bytes[start + 3] & 2 != 0 {
            foundOperation = true
            // HE Operation has a six-byte header after the extension ID. Optional
            // VHT operation / co-hosted BSS fields precede 6 GHz operation info.
            let flags = bytes[start + 2]
            let offset = start + 7 + (flags & 0x40 == 0 ? 0 : 3) + (flags & 0x80 == 0 ? 0 : 1)
            guard offset + 5 <= cursor, bytes[offset] == primary else { continue }
            let mode = bytes[offset + 1] & 3
            let seg0 = Int(bytes[offset + 2]), seg1 = Int(bytes[offset + 3])
            if (mode == 1 && width == 40) || (mode == 2 && width == 80) { center = seg0 }
            if mode == 3, width == 160, abs(seg0 - seg1) == 8, seg1 > 0 { center = seg1 }
        }
        if let center, let mhz = frequencyMHz(channel: center, band: band) {
            let offset = abs(mhz - primaryMHz)
            if offset < width / 2 && offset % 20 == 10 { return mhz }
        }
    }
    if foundOperation { return nil }
    return standardCenter(primary: primary, band: band, width: width)
}

private func securityLabel(_ network: CWNetwork) -> String? {
    var labels: [String] = []
    if network.supportsSecurity(.wpa3Transition) {
        labels.append("WPA2/WPA3 Personal")
    } else {
        if network.supportsSecurity(.wpaPersonalMixed) {
            labels.append("WPA/WPA2 Personal")
        } else {
            if network.supportsSecurity(.wpaPersonal) { labels.append("WPA Personal") }
            if network.supportsSecurity(.wpa2Personal) { labels.append("WPA2 Personal") }
        }
        if network.supportsSecurity(.wpa3Personal) { labels.append("WPA3 Personal") }
    }
    if network.supportsSecurity(.wpaEnterpriseMixed) {
        labels.append("WPA/WPA2 Enterprise")
    } else {
        if network.supportsSecurity(.wpaEnterprise) { labels.append("WPA Enterprise") }
        if network.supportsSecurity(.wpa2Enterprise) { labels.append("WPA2 Enterprise") }
    }
    if network.supportsSecurity(.wpa3Enterprise) { labels.append("WPA3 Enterprise") }
    if network.supportsSecurity(.oweTransition) { labels.append("OWE Transition") }
    else if network.supportsSecurity(.OWE) { labels.append("OWE") }
    if network.supportsSecurity(.dynamicWEP) { labels.append("Dynamic WEP") }
    else if network.supportsSecurity(.WEP) { labels.append("WEP") }
    if labels.isEmpty && network.supportsSecurity(.none) { labels.append("Open") }
    return labels.isEmpty ? nil : labels.joined(separator: " · ")
}

private func scanRadio(access: LocationAccess) -> [String: Any] {
    guard let interface = CWWiFiClient.shared().interface(), interface.powerOn() else {
        return ["ok": false, "error": "Wi-Fiがオフか、無線インターフェースが見つかりません。MacのWi-Fiをオンにして再スキャンしてください。"]
    }
    do {
        let networks = try interface.scanForNetworks(withSSID: nil)
        let bands: [CWChannelBand: String] = [.band2GHz: "2.4", .band5GHz: "5", .band6GHz: "6"]
        let widths: [CWChannelWidth: Int] = [.width20MHz: 20, .width40MHz: 40, .width80MHz: 80, .width160MHz: 160]
        let commonModes: [(CWPHYMode, String)] = [(.mode11a, "a"), (.mode11b, "b"), (.mode11g, "g"), (.mode11n, "n"),
                                                   (.mode11ac, "ac"), (.mode11ax, "ax")]
        #if SIGNAL_ATLAS_LEGACY_COREWLAN
        let modes = commonModes
        #else
        let modes = commonModes + [(.mode11be, "be")]
        #endif
        let rows: [[String: Any]] = networks.sorted { $0.rssiValue > $1.rssiValue }.compactMap { network in
            guard let channel = network.wlanChannel, let band = bands[channel.channelBand],
                  frequencyMHz(channel: channel.channelNumber, band: channel.channelBand) != nil,
                  (-127 ..< 0).contains(network.rssiValue) else { return nil }
            let width = widths[channel.channelWidth]
            let center = width.flatMap { bondedCenter(primary: channel.channelNumber, band: channel.channelBand,
                                                       width: $0, elements: network.informationElementData) }
            let ssid = publicSSID(network.ssid, bytes: network.ssidData, access: access)
            let bssid = publicBSSID(network.bssid, access: access)
            let missing = access == .authorized || access == .unknown ? "unavailable" : "permission"
            let noise = (-127 ..< 0).contains(network.noiseMeasurement) ? network.noiseMeasurement : nil
            let country = network.countryCode?.uppercased().trimmingCharacters(in: .whitespaces)
            let countryCode = country.flatMap { $0.count == 2 && $0.utf8.allSatisfy { (65...90).contains($0) } ? $0 : nil }
            let beacon = network.beaconInterval > 0 ? network.beaconInterval : nil
            return ["ssid": ssid as Any? ?? NSNull(), "ssidStatus": ssid == nil ? missing : "visible",
                    "bssid": bssid as Any? ?? NSNull(),
                    "phyModes": modes.compactMap { network.supportsPHYMode($0.0) ? $0.1 : nil },
                    "rssi": network.rssiValue, "band": band, "channel": channel.channelNumber,
                    "noiseDbm": noise as Any? ?? NSNull(), "security": securityLabel(network) as Any? ?? NSNull(),
                    "countryCode": countryCode as Any? ?? NSNull(), "beaconIntervalMs": beacon as Any? ?? NSNull(),
                    "widthMHz": width as Any? ?? NSNull(), "centerMHz": center as Any? ?? NSNull()]
        }
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        let now = formatter.string(from: Date())
        let count = rows.filter { $0["ssid"] is String }.count
        let status = rows.isEmpty ? "noNetworks" : count == 0 ? "unavailable" : count == rows.count ? "available" : "partial"
        var result: [String: Any] = ["ok": true, "scannedAt": now, "networks": rows, "ssidStatus": status, "ssidCount": count]
        if access == .authorized && count < rows.count {
            result["notice"] = "位置情報は許可されています。\(rows.count)件中\(count)件のSSIDを取得できました。一部のアクセスポイントはSSIDを通知しないか、macOSから名前が提供されません。"
        }
        return result
    } catch {
        return ["ok": false, "error": "周辺Wi-Fiをスキャンできませんでした。Wi-Fiと位置情報サービスの設定を確認して再試行してください。 " + error.localizedDescription]
    }
}

@MainActor
private final class AppResources: NSObject, WKURLSchemeHandler, CLLocationManagerDelegate {
    private enum ScanPhase { case checkingAccess, awaitingDecision, scanning }
    weak var measurementView: WKWebView?
    private let directory: URL
    private var pendingRequests = [UUID: WKURLSchemeTask]()
    private var scanID: UUID?
    private var scanPhase = ScanPhase.checkingAccess
    private var requestedPermission = false
    private var lastAccess = LocationAccess.unknown
    private lazy var location: CLLocationManager = {
        let manager = CLLocationManager()
        manager.delegate = self
        return manager
    }()
    private let mimeTypes = [
        "html": "text/html", "css": "text/css", "js": "text/javascript",
        "svg": "image/svg+xml", "png": "image/png"
    ]

    init(directory: URL) { self.directory = directory }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url, isAppOrigin(url), task.request.httpMethod == "GET" else {
            task.didFailWithError(URLError(.unsupportedURL))
            return
        }
        if (url.path == "/api/reading" || url.path == "/api/scan") && webView !== measurementView {
            task.didFailWithError(URLError(.noPermissionsToReadFile))
            return
        }
        if url.path == "/api/reading" {
            let id = UUID()
            pendingRequests[id] = task
            checkLocationAccess { access in
                guard self.pendingRequests[id] != nil else { return }
                self.runRadio(id: id) { readRadio(access: access) }
            }
            return
        }
        if url.path == "/api/scan" {
            guard scanID == nil else {
                replyJSON(task, result: ["ok": false, "locationStatus": lastAccess.rawValue,
                                         "error": "別のスキャンが進行中です。終了後に再試行してください。"])
                return
            }
            let id = UUID()
            scanID = id
            pendingRequests[id] = task
            let requestNames = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?
                .contains(URLQueryItem(name: "identify", value: "1")) ?? false
            prepareScan(id: id, requestNames: requestNames)
            return
        }

        // The application has only top-level static resources. Never expose an
        // arbitrary filesystem path through the embedded browser.
        let path = url.path
        let name = path == "/" || path.isEmpty ? "index.html" : String(path.dropFirst())
        guard !name.isEmpty, !name.hasPrefix("."), !name.contains("/"), !name.contains("\\"),
              let mime = mimeTypes[(name as NSString).pathExtension] else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        do {
            let data = try Data(contentsOf: directory.appendingPathComponent(name))
            reply(task, url: url, data: data, mime: mime)
        } catch {
            task.didFailWithError(error)
        }
    }

    private func checkLocationAccess(_ completion: @escaping (LocationAccess) -> Void) {
        Task {
            let enabled = await Task.detached(priority: .userInitiated) { CLLocationManager.locationServicesEnabled() }.value
            let authorization: CLAuthorizationStatus = enabled ? location.authorizationStatus : .notDetermined
            let access = LocationAccess(servicesEnabled: enabled, authorization: authorization)
            lastAccess = access
            completion(access)
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        guard manager.authorizationStatus != .notDetermined else { return }
        DispatchQueue.main.async {
            self.requestedPermission = false
            guard let id = self.scanID, self.scanPhase == .awaitingDecision else { return }
            self.prepareScan(id: id, requestNames: false)
        }
    }

    private func prepareScan(id: UUID, requestNames: Bool) {
        scanPhase = .checkingAccess
        checkLocationAccess { access in
            guard self.scanID == id else { return }
            if requestNames && access == .notDetermined && !self.requestedPermission && NSApp.isActive {
                self.scanPhase = .awaitingDecision
                self.requestedPermission = true
                self.location.requestWhenInUseAuthorization()
                // If the alert stays open, show the scan without identifiers. Future
                // scans reread permission without blocking on or repeating this alert.
                DispatchQueue.main.asyncAfter(deadline: .now() + 15) {
                    guard self.scanID == id, self.scanPhase == .awaitingDecision else { return }
                    self.prepareScan(id: id, requestNames: false)
                }
                return
            }
            self.scanPhase = .scanning
            self.runRadio(id: id) {
                var result = scanRadio(access: access)
                result["locationStatus"] = access.rawValue
                if let notice = access.notice { result["notice"] = notice }
                return result
            }
        }
    }

    private func runRadio(id: UUID, operation: @escaping () -> [String: Any]) {
        DispatchQueue.global(qos: .userInitiated).async {
            let result = operation()
            DispatchQueue.main.async {
                if self.scanID == id { self.scanID = nil }
                guard let task = self.pendingRequests.removeValue(forKey: id) else { return }
                self.replyJSON(task, result: result)
            }
        }
    }

    private func replyJSON(_ task: WKURLSchemeTask, result: [String: Any]) {
        guard let url = task.request.url, let data = try? JSONSerialization.data(withJSONObject: result) else {
            task.didFailWithError(URLError(.cannotDecodeContentData))
            return
        }
        reply(task, url: url, data: data, mime: "application/json")
    }

    private func reply(_ task: WKURLSchemeTask, url: URL, data: Data, mime: String) {
        let response = URLResponse(url: url, mimeType: mime, expectedContentLength: data.count,
                                   textEncodingName: mime.hasPrefix("image/") ? nil : "utf-8")
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        if let id = pendingRequests.first(where: { $0.value === task })?.key {
            pendingRequests.removeValue(forKey: id)
            if scanID == id && scanPhase != .scanning {
                scanID = nil
            }
        }
    }
}

private enum GraphKind: String {
    case signal, channel, survey, link

    var title: String {
        switch self {
        case .signal: return "SSID別の電波強度"
        case .channel: return "チャンネルの重なり"
        case .survey: return "測定地点の電波強度"
        case .link: return "接続中Wi-Fiの電波強度"
        }
    }
}

@MainActor
private final class DesktopApp: NSObject, NSApplicationDelegate, NSWindowDelegate,
                                WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    private var window: NSWindow!
    private var webView: WKWebView!
    private struct Graph {
        let window: NSWindow
        let view: WKWebView
        var loaded = false
    }
    private var graphs = [GraphKind: Graph]()
    private let performanceTests = PerformanceTests()
    private var graphStates = [GraphKind: [String: Any]]()
    private lazy var resources = AppResources(directory: Bundle.main.resourceURL!.appendingPathComponent("static", isDirectory: true))
    private let windowNavy = NSColor(srgbRed: 10 / 255, green: 23 / 255, blue: 40 / 255, alpha: 1)

    private func styleWindow(_ window: NSWindow) {
        window.titlebarAppearsTransparent = true
        window.backgroundColor = windowNavy
    }

    private func makeWebView(handlers: [String]) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .default()
        configuration.setURLSchemeHandler(resources, forURLScheme: appURL.scheme!)
        for handler in handlers {
            configuration.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: handler)
        }
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.underPageBackgroundColor = windowNavy
        view.navigationDelegate = self
        view.uiDelegate = self
        return view
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.appearance = NSAppearance(named: .darkAqua)
        webView = makeWebView(handlers: ["saveExport", "openGraph", "graphState", "openLocationSettings", "measurePerformance"])
        resources.measurementView = webView
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1200, height: 790),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable],
                          backing: .buffered, defer: false)
        window.title = "Signal Atlas"
        styleWindow(window)
        window.delegate = self
        window.isReleasedWhenClosed = false
        window.contentMinSize = NSSize(width: 440, height: 360)
        window.contentView = webView
        window.center()
        window.setFrameAutosaveName("SignalAtlasWindow")
        installMenus()
        window.makeKeyAndOrderFront(nil)
        if #available(macOS 14.0, *) {
            NSApp.activate()
        } else {
            NSApp.activate(ignoringOtherApps: true)
        }
        webView.load(URLRequest(url: appURL))
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) { performanceTests.cancel() }

    private func openGraph(_ kind: GraphKind) {
        if let existing = graphs[kind] {
            existing.window.deminiaturize(nil)
            existing.window.makeKeyAndOrderFront(nil)
            return
        }
        let view = makeWebView(handlers: ["graphCommand"])
        let panel = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 940, height: 650),
                             styleMask: [.titled, .closable, .miniaturizable, .resizable],
                             backing: .buffered, defer: false)
        panel.title = kind.title + " — Signal Atlas"
        styleWindow(panel)
        panel.delegate = self
        panel.isReleasedWhenClosed = false
        panel.contentMinSize = NSSize(width: 410, height: 340)
        panel.contentView = view
        let anchor = (NSApp.keyWindow ?? window)!.frame
        panel.cascadeTopLeft(from: NSPoint(x: anchor.minX, y: anchor.maxY))
        panel.setFrameAutosaveName("SignalAtlas.Graph." + kind.rawValue)
        graphs[kind] = Graph(window: panel, view: view)
        panel.makeKeyAndOrderFront(nil)
        view.load(URLRequest(url: URL(string: "graph-window.html#" + kind.rawValue, relativeTo: appURL)!.absoluteURL))
    }

    private func deliverState(_ kind: GraphKind) {
        guard let graph = graphs[kind], graph.loaded, let state = graphStates[kind] else { return }
        graph.view.callAsyncJavaScript("window.AtlasGraphWindow.receive(state)",
                                       arguments: ["state": state], in: nil, in: .page, completionHandler: nil)
    }

    private func sendMainEvent(_ name: String, detail: [String: Any]) {
        webView.callAsyncJavaScript("window.dispatchEvent(new CustomEvent(name, {detail}));",
                                    arguments: ["name": name, "detail": detail], in: nil, in: .page, completionHandler: nil)
    }

    func windowWillClose(_ notification: Notification) {
        guard let closing = notification.object as? NSWindow else { return }
        if closing === window {
            performanceTests.cancel()
            closeGraphs()
        } else if let kind = graphs.first(where: { $0.value.window === closing })?.key {
            graphs.removeValue(forKey: kind)
            graphStates.removeValue(forKey: kind)
            sendMainEvent("atlas-graph-closed", detail: ["kind": kind.rawValue])
        }
    }

    private func closeGraphs() {
        for graph in Array(graphs.values) { graph.window.close() }
        graphStates.removeAll()
    }

    private func installMenus() {
        let bar = NSMenu()
        func submenu(_ title: String) -> NSMenu {
            let menu = NSMenu(title: title)
            let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
            item.submenu = menu
            bar.addItem(item)
            return menu
        }
        let appMenu = submenu("Signal Atlas")
        appMenu.addItem(withTitle: "Signal Atlas について", action: #selector(NSApplication.orderFrontStandardAboutPanel(_:)), keyEquivalent: "")
        appMenu.addItem(.separator())
        appMenu.addItem(withTitle: "Signal Atlas を隠す", action: #selector(NSApplication.hide(_:)), keyEquivalent: "h")
        appMenu.addItem(withTitle: "Signal Atlas を終了", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        let edit = submenu("編集")
        edit.addItem(withTitle: "取り消す", action: Selector(("undo:")), keyEquivalent: "z")
        edit.addItem(withTitle: "やり直す", action: Selector(("redo:")), keyEquivalent: "Z")
        edit.addItem(.separator())
        edit.addItem(withTitle: "カット", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "コピー", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "ペースト", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "すべてを選択", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        let view = submenu("表示")
        view.addItem(withTitle: "再読み込み", action: #selector(reloadPage), keyEquivalent: "r").target = self
        let win = submenu("ウィンドウ")
        win.addItem(withTitle: "しまう", action: #selector(NSWindow.performMiniaturize(_:)), keyEquivalent: "m")
        win.addItem(withTitle: "閉じる", action: #selector(NSWindow.performClose(_:)), keyEquivalent: "w")
        NSApp.windowsMenu = win
        NSApp.mainMenu = bar
    }

    @objc private func reloadPage() {
        if let target = NSApp.keyWindow?.contentView as? WKWebView { target.reload() }
    }

    func webView(_ view: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
        if view === webView { performanceTests.cancel(); closeGraphs() }
        else if let kind = graphs.first(where: { $0.value.view === view })?.key {
            graphs[kind]?.loaded = false
        }
    }

    func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
        if let kind = graphs.first(where: { $0.value.view === view })?.key {
            graphs[kind]?.loaded = true
            deliverState(kind)
        }
    }

    func webViewWebContentProcessDidTerminate(_ view: WKWebView) { view.reload() }

    func webView(_ webView: WKWebView, decidePolicyFor navigation: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigation.request.url
        let isPage: Bool
        if webView === self.webView {
            isPage = url?.path.isEmpty == true || url?.path == "/" || url?.path == "/index.html"
        } else if let kind = graphs.first(where: { $0.value.view === webView })?.key {
            isPage = url?.path == "/graph-window.html" && url?.fragment == kind.rawValue
        } else { isPage = false }
        decisionHandler(navigation.targetFrame?.isMainFrame == true && isAppOrigin(url) && isPage ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
                 initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        guard webView === self.webView, frame.isMainFrame, isAppOrigin(frame.request.url), window.attachedSheet == nil else {
            completionHandler(nil)
            return
        }
        let panel = NSOpenPanel()
        panel.prompt = "読み込む"
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = parameters.allowsMultipleSelection
        panel.allowedContentTypes = [.png, .jpeg, .webP, .json]
        panel.beginSheetModal(for: window) { response in
            completionHandler(response == .OK ? panel.urls : nil)
        }
    }

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler reply: @escaping (Any?, String?) -> Void) {
        guard let sender = message.webView, message.frameInfo.isMainFrame,
              let url = message.frameInfo.request.url, isAppOrigin(url) else {
            reply(nil, "アプリ内の画面から操作してください。")
            return
        }
        if message.name == "graphCommand" {
            guard let kind = graphs.first(where: { $0.value.view === sender })?.key,
                  url.path == "/graph-window.html",
                  let body = message.body as? [String: Any], let action = body["action"] as? String else {
                reply(nil, "グラフウィンドウから操作してください。")
                return
            }
            var detail: [String: Any] = ["kind": kind.rawValue, "action": action]
            switch (kind, action) {
            case (.survey, "selectPoint"):
                guard let index = body["value"] as? Int, (0..<10000).contains(index) else {
                    reply(nil, "測定番号を確認してください。")
                    return
                }
                detail["value"] = index
            case (_, "focusInventory"), (.link, "toggleLive"), (.signal, "toggleTracking"), (.channel, "toggleTracking"),
                 (.signal, "rescan"), (.channel, "rescan"): break
            default:
                reply(nil, "このグラフでは指定した操作を利用できません。")
                return
            }
            if action == "selectPoint" || action == "focusInventory" {
                window.deminiaturize(nil)
                window.makeKeyAndOrderFront(nil)
            }
            sendMainEvent("atlas-graph-command", detail: detail)
            reply("sent", nil)
            return
        }
        guard sender === webView, ["", "/", "/index.html"].contains(url.path) else {
            reply(nil, "メインウィンドウから操作してください。")
            return
        }
        if message.name == "measurePerformance" {
            guard let body = message.body as? [String: Any],
                  let wifi = CWWiFiClient.shared().interface(), wifi.powerOn(),
                  (-127 ..< 0).contains(wifi.rssiValue()), let name = wifi.interfaceName else {
                reply(nil, "測定対象のWi-Fiに接続してから通信計測を開始してください。")
                return
            }
            performanceTests.start(body, device: name, helpers: Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers"), reply: reply)
            return
        }
        if message.name == "openLocationSettings" {
            let workspace = NSWorkspace.shared
            let guide = "Appleメニューから「システム設定」→「プライバシーとセキュリティ」→「位置情報サービス」を開いてください。"
            guard let settings = workspace.urlForApplication(withBundleIdentifier: "com.apple.systempreferences") else {
                reply(nil, guide)
                return
            }
            let locationPane = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices")!
            Task { @MainActor in
                do {
                    _ = try await workspace.open([locationPane], withApplicationAt: settings, configuration: .init())
                    reply("opened", nil)
                } catch {
                    if workspace.open(settings) { reply("opened", nil) }
                    else { reply(nil, guide) }
                }
            }
            return
        }
        if message.name == "openGraph" || message.name == "graphState" {
            guard let body = message.body as? [String: Any], let name = body["kind"] as? String,
                  let kind = GraphKind(rawValue: name) else {
                reply(nil, "グラフの種類を確認してください。")
                return
            }
            if message.name == "openGraph" {
                openGraph(kind)
                reply("opened", nil)
            } else if let state = body["state"] as? [String: Any] {
                if graphs[kind] != nil {
                    graphStates[kind] = state
                    deliverState(kind)
                }
                reply("received", nil)
            } else {
                reply(nil, "グラフに表示するデータを読み取れませんでした。")
            }
            return
        }
        guard message.name == "saveExport", let body = message.body as? [String: String],
              let name = body["name"], !name.isEmpty, (name as NSString).lastPathComponent == name,
              !name.contains(":"), !name.hasPrefix("."), name.utf8.count <= 255,
              let encoded = body["base64"], encoded.utf8.count <= 96 * 1024 * 1024,
              let data = Data(base64Encoded: encoded) else {
            reply(nil, "書き出すデータを受け取れませんでした。")
            return
        }
        let types: [String: UTType] = ["png": .png, "csv": .commaSeparatedText, "json": .json]
        guard let type = types[(name as NSString).pathExtension.lowercased()], window.attachedSheet == nil else {
            reply(nil, "開いているダイアログと書き出し形式を確認してください。")
            return
        }
        let panel = NSSavePanel()
        panel.title = "調査の書き出し"
        panel.nameFieldStringValue = name
        panel.allowedContentTypes = [type]
        panel.canCreateDirectories = true
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let url = panel.url else {
                reply("cancelled", nil)
                return
            }
            do {
                try data.write(to: url, options: .atomic)
                reply("saved", nil)
            } catch {
                reply(nil, "ファイルを保存できませんでした。 " + error.localizedDescription)
            }
        }
    }
}

MainActor.assumeIsolated {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    let desktop = DesktopApp()
    app.delegate = desktop
    withExtendedLifetime(desktop) { app.run() }
}
