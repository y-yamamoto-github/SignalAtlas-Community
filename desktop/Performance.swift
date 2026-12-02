import Foundation
import Darwin

private struct MeasurementError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

private enum Probe: String {
    case httpDown, httpUp, iperfTcpDown, iperfTcpUp, iperfUdpDown, iperfUdpUp

    var isHTTP: Bool { self == .httpDown || self == .httpUp }
    var isUDP: Bool { self == .iperfUdpDown || self == .iperfUdpUp }
    var metric: String {
        switch self {
        case .httpDown: return "downloadMbps"
        case .httpUp: return "uploadMbps"
        default: return rawValue + "Mbps"
        }
    }
}

private func validHost(_ host: String) -> Bool {
    guard !host.isEmpty, host.utf8.count <= 253 else { return false }
    var ipv6 = in6_addr()
    if inet_pton(AF_INET6, host, &ipv6) == 1 { return true }
    var name = host
    if name.hasSuffix(".") { name.removeLast() }
    return !name.isEmpty && name.split(separator: ".", omittingEmptySubsequences: false).allSatisfy { label in
        !label.isEmpty && label.utf8.count <= 63 && label.first != "-" && label.last != "-" &&
        label.utf8.allSatisfy { (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || $0 == 45 }
    }
}

private func arguments(for probe: Probe, options: [String: Any], device: String) throws -> [String] {
    if probe.isHTTP {
        guard let raw = options["url"] as? String, raw.utf8.count <= 4096,
              let url = URLComponents(string: raw), ["https", "http"].contains(url.scheme?.lowercased() ?? ""),
              let host = url.host, !host.isEmpty, url.user == nil, url.password == nil, url.fragment == nil,
              url.port.map({ (1...65535).contains($0) }) ?? true,
              let address = url.url?.absoluteString else {
            throw MeasurementError("計測用のHTTPまたはHTTPS URLを入力してください。")
        }
        return [probe.rawValue, address, device]
    }
    guard var host = options["host"] as? String else { throw MeasurementError("iPerf3サーバーのホスト名またはIPアドレスを入力してください。") }
    if host.hasPrefix("["), host.hasSuffix("]") { host = String(host.dropFirst().dropLast()) }
    let port = options["port"] == nil ? 5201 : (options["port"] as? Int ?? 0)
    guard validHost(host), (1...65535).contains(port) else { throw MeasurementError("iPerf3のホスト名とポート（1〜65535）を確認してください。") }
    if device != "lo0", host.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: ".")) == "localhost" ||
        host == "::1" || host.hasPrefix("127.") {
        throw MeasurementError("Wi-Fiから接続できる別の端末のiPerf3サーバーを指定してください。")
    }
    var args = ["-c", host, "-p", String(port), "--bind-dev", device, "-J", "-t", "3", "-P", "1",
                "--connect-timeout", "5000", "-b", probe.isUDP ? "25M" : "2G"]
    if probe.isUDP { args.append("-u") }
    if probe == .iperfTcpDown || probe == .iperfUdpDown { args.append("-R") }
    return args
}

private func number(_ value: Any?, positive: Bool) -> Double? {
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
          n.doubleValue.isFinite, positive ? n.doubleValue > 0 : n.doubleValue >= 0 else { return nil }
    return n.doubleValue
}

private func measurement(_ probe: Probe, data: Data, device: String) throws -> [String: Any] {
    guard let result = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        throw MeasurementError("計測結果を読み取れませんでした。接続先の設定を確認してください。")
    }
    var values = [String: Double]()
    let duration: Double, bytes: Double
    if probe.isHTTP {
        guard let rate = number(result["mbps"], positive: true),
              let size = number(result["bytes"], positive: true),
              let seconds = number(result["durationSeconds"], positive: true) else {
            throw MeasurementError("HTTP転送の完了を確認できませんでした。")
        }
        values[probe.metric] = rate
        duration = seconds
        bytes = size
    } else {
        guard let start = result["start"] as? [String: Any],
              let connections = start["connected"] as? [[String: Any]], let connection = connections.first,
              let local = connection["local_host"] as? String, let remote = connection["remote_host"] as? String,
              device == "lo0" || (remote != local && remote != "::1" && !remote.hasPrefix("127.")),
              result["error"] == nil, let end = result["end"] as? [String: Any],
              let receiver = end["sum_received"] as? [String: Any],
              let rate = number(receiver["bits_per_second"], positive: false),
              let size = number(receiver["bytes"], positive: false),
              let seconds = number(receiver["seconds"], positive: true),
              rate > 0 || probe.isUDP else {
            throw MeasurementError("iPerf3の受信側の計測値を取得できませんでした。サーバーの接続とバージョンを確認してください。")
        }
        values[probe.metric] = rate / 1_000_000
        if probe.isUDP, size > 0, let jitter = number(receiver["jitter_ms"], positive: false) {
            values["iperfJitterMs"] = jitter
        }
        duration = seconds
        bytes = size
    }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return ["values": values, "measuredAt": formatter.string(from: Date()), "interfaceName": device,
            "bytes": bytes, "durationSeconds": duration, "kind": probe.rawValue]
}

@MainActor
final class PerformanceTests {
    private var active: Process?

    func cancel() {
        if let process = active, process.isRunning { process.terminate() }
    }

    func start(_ options: [String: Any], device: String, helpers: URL,
               reply: @escaping (Any?, String?) -> Void) {
        guard active == nil else { reply(nil, "通信計測が進行中です。完了後に再試行してください。"); return }
        guard let kind = options["kind"] as? String, let probe = Probe(rawValue: kind) else {
            reply(nil, "通信計測の種類を確認してください。"); return
        }
        let process = Process()
        process.executableURL = helpers.appendingPathComponent(probe.isHTTP ? "atlas-http" : "iperf3")
        process.environment = ["PATH": "/usr/bin:/bin", "LC_ALL": "C"]
        let output = Pipe()
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = output
        // iPerf can emit advisory warnings on stderr alongside a valid JSON result.
        process.standardError = probe.isHTTP ? output.fileHandleForWriting : FileHandle.nullDevice
        do {
            process.arguments = try arguments(for: probe, options: options, device: device)
            try process.run()
        } catch {
            reply(nil, error.localizedDescription); return
        }
        active = process
        let deadline = DispatchWorkItem {
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
        }
        DispatchQueue.global().asyncAfter(deadline: .now() + 22, execute: deadline)
        Task {
            let data = await Task.detached(priority: .userInitiated) { () -> Data in
                var data = Data()
                let input = output.fileHandleForReading
                defer { try? input.close() }
                while let chunk = try? input.read(upToCount: 8192), !chunk.isEmpty {
                    if data.count + chunk.count > 512 * 1024 {
                        if process.isRunning { kill(process.processIdentifier, SIGKILL) }
                        data.removeAll()
                        break
                    }
                    data.append(chunk)
                }
                process.waitUntilExit()
                return data
            }.value
            deadline.cancel()
            if active === process { active = nil }
            guard process.terminationStatus == 0 else {
                if probe.isHTTP {
                    let detail = String(data: data.prefix(180), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
                    reply(nil, "HTTP計測を完了できませんでした。URL・応答・サイズ上限・Wi-Fi経路を確認してください。" + (detail.isEmpty ? "" : " " + detail))
                } else {
                    reply(nil, "iPerf3計測を完了できませんでした。Wi-Fi経路、サーバーの待受ポートとTCP/UDPの接続を確認してください。")
                }
                return
            }
            do { reply(try measurement(probe, data: data, device: device), nil) }
            catch { reply(nil, error.localizedDescription) }
        }
    }
}
