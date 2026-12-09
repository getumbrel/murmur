// The web views never ask this device's own addresses anything except the relay. The relay knows its own web view by a
// cookie, and a cookie isn't tied to a port: asked for an image at http://127.0.0.1:<some other port>, the web view would
// hand that cookie to whatever else listens there (another app), which could then use the relay as Murmur's own page.
// So every web view the app makes carries these content rules: block anything at a loopback address (127.0.0.0/8,
// localhost and its subdomains, [::1], [::], 0.0.0.0, IPv4 in IPv6), of any kind (pages, frames, images, fetches,
// WebSockets), except the relay's own origin. `allowed(_:relay:)` says the same for navigations, as a second net.

import Foundation
import WebKit

enum Loopback {
  /// WebKit's content rules can't say "or", so each kind of loopback host is a rule of its own. The URLs they see are
  /// already in canonical form (an IPv4 address in any spelling is dotted decimal, IPv6 is compressed and lowercase).
  static func rules(relay origin: String) -> String {
    let scheme = "^[a-z][a-z0-9+.-]*://([^/@]*@)?"
    let hosts = [
      #"127\.[0-9]+\.[0-9]+\.[0-9]+"#,
      #"([^/:?#]*\.)?localhost\.?"#,
      #"0\.0\.0\.0"#,
      #"\[::1\]"#,
      #"\[::\]"#,
      #"\[::ffff:127\.[^\]]*\]"#,
      #"\[::ffff:7f[0-9a-f]*:[0-9a-f]*\]"#,
      #"\[0:0:0:0:0:0:0:1\]"#,
    ]
    var rules: [[String: Any]] = hosts.map { host in
      // (A canonical URL always has a port or a path after its host.)
      ["trigger": ["url-filter": scheme + host + "[:/?#]"], "action": ["type": "block"]]
    }
    // The relay itself, exactly: its page, and its live connection.
    let escaped = NSRegularExpression.escapedPattern(for: origin.replacingOccurrences(of: "http://", with: ""))
    for scheme in ["http", "ws"] {
      rules.append(["trigger": ["url-filter": "^\(scheme)://\(escaped)/"], "action": ["type": "ignore-previous-rules"]])
    }
    // (Keys in a fixed order, so the same rules are always the same text, and are found compiled next time.)
    let data = try! JSONSerialization.data(withJSONObject: rules, options: [.sortedKeys])
    return String(decoding: data, as: UTF8.self)
  }

  /// The rules for the relay at `origin`, compiled (or found compiled from an earlier launch). Nil only if WebKit refused them.
  @MainActor
  static func prepare(relay origin: String) async -> WKContentRuleList? {
    let started = Date()
    let source = rules(relay: origin)
    // Named after what's in them, so a changed list or a different port is compiled afresh and an unchanged one is reused.
    let digest = source.utf8.reduce(UInt64(14_695_981_039_346_656_037)) { ($0 ^ UInt64($1)) &* 1_099_511_628_211 }
    let id = "loopback-\(String(digest, radix: 16))"
    guard let store = WKContentRuleListStore.default() else { return nil }
    if let found = try? await store.contentRuleList(forIdentifier: id) {
      log.debug("Loopback rules found in \(Int(Date().timeIntervalSince(started) * 1000), privacy: .public) ms")
      return found
    }
    do {
      let list = try await store.compileContentRuleList(forIdentifier: id, encodedContentRuleList: source)
      log.info("Loopback rules compiled in \(Int(Date().timeIntervalSince(started) * 1000), privacy: .public) ms")
      // Lists for an earlier port or an older set of rules go.
      for old in await store.availableIdentifiers() ?? [] where old.hasPrefix("loopback-") && old != id {
        try? await store.removeContentRuleList(forIdentifier: old)
      }
      return list
    } catch {
      log.error("Loopback rules refused by WebKit: \(error.localizedDescription, privacy: .public)")
      return nil
    }
  }

  /// Whether a navigation may go to `url`: anything but a loopback address, unless it's the relay's own origin.
  static func allowed(_ url: URL, relay origin: String) -> Bool {
    guard let host = url.host?.lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]")) else { return true }
    guard isLoopback(host) else { return true }
    let port = url.port.map { ":\($0)" } ?? ""
    return ["http", "ws"].contains(url.scheme?.lowercased() ?? "") && "http://\(host)\(port)" == origin
  }

  static func isLoopback(_ host: String) -> Bool {
    let host = host.hasSuffix(".") ? String(host.dropLast()) : host
    if host == "localhost" || host.hasSuffix(".localhost") { return true }
    if host == "::1" || host == "::" || host == "0:0:0:0:0:0:0:1" || host.hasPrefix("::ffff:127.") || host.hasPrefix("::ffff:7f") { return true }
    let parts = host.split(separator: ".", omittingEmptySubsequences: false)
    if parts.count == 4, parts.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) }) {
      return parts[0] == "127" || host == "0.0.0.0"
    }
    return false
  }
}
