// Reaching a Murmur.
//
// A Murmur has no address a phone can count on: at home it's on one network,
// away it's on none the phone can see. So Murmur's server and this device
// each hold a key, and a library that connects two keys carries the bytes
// between them: straight across the home network when both are on it,
// directly across the internet where the networks allow, through a relay
// server where they don't, encrypted end to end every way (docs/ANYWHERE.md).
// Murmur's server only lets in the devices it knows, and a device comes to be
// one by showing it a code (Settings › Devices › Add a device).
//
// The library isn't part of this package, which has no dependencies and
// builds for the Mac's tests as it is. The app brings it, as a `Carrier`
// (ios/Murmur/Away.swift), and the relay asks nothing more of it than a
// stream of bytes each way.

import CryptoKit
import Darwin
import Foundation

/// Where a Murmur is: what its code carried, and what it said when it took the code.
public struct Remote: Codable, Hashable, Sendable {
  /// The server's own id, 64 hex characters. It never changes.
  public var id: String
  /// The relay server it's usually reached through, as a hint. Found again without it.
  public var relay: String?
  /// Murmur's own port on its machine, for the address a request names (`Host: localhost:<port>`).
  public var port: UInt16

  public init(id: String, relay: String? = nil, port: UInt16) {
    self.id = id.lowercased()
    self.relay = relay
    self.port = port
  }

  /// The address every request sent this way names: the server's own, as it sees itself.
  var upstream: Upstream { Upstream(secure: false, host: "localhost", port: port) }

  static func isID(_ text: String) -> Bool {
    text.count == 64 && text.allSatisfy { $0.isHexDigit }
  }
}

/// One stream of bytes each way, to a Murmur's server.
public protocol Carried: AnyObject, Sendable {
  /// The next bytes. Empty once the other side has said all it will.
  func read() async throws -> Data
  func write(_ data: Data) async throws
  /// Says there's no more to come from this side.
  func finish() async
  /// Lets go of it at once, both ways.
  func cancel()
}

/// The way to a Murmur, which the app brings.
public protocol Carrier: Sendable {
  /// This device's own id, which a Murmur's server knows it by.
  var id: String { get }
  /// Opens a stream to that Murmur: one request and its answer, or a connection that stays open.
  func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried
}

/// Murmur's own relays, and the gate they ask who to let in.
///
/// Umbrel runs the relay servers Murmur's app and server meet through when they can't reach each other directly. They're
/// for Murmur, so each asks a gate about whoever connects, and the gate knows only who a Murmur has vouched for
/// (server/vouch.ts, gate/README.md). A device its Murmur knows is vouched for by that Murmur. One with only a code
/// isn't known yet, so it shows the gate a scramble of the code, which its Murmur left there when it made it, and is
/// let in for the few minutes it takes to be known. The gate can't turn the scramble back into the code.
public enum Gate {
  /// The relays, nearest first by the library's own measure.
  public static let relays = ["https://murmur-relay-fra.umbrel.com/", "https://murmur-relay-nyc.umbrel.com/", "https://murmur-relay-sgp.umbrel.com/"]
  /// Where a device with a new code says so.
  public static let address = URL(string: "https://murmur-gate.umbrel.com")!
  /// The relays by the short names a code calls them (`MURMUR://ANYWHERE/…/FRA`), lowercase.
  public static let named: [String: String] = ["fra": relays[0], "nyc": relays[1], "sgp": relays[2]]

  /// Whether a relay a code names is one of Murmur's own: nobody else's has a gate to tell.
  static func runs(_ relay: String?) -> Bool {
    guard let relay else { return true }
    func normalizedHost(_ text: String) -> String? {
      guard let host = URLComponents(string: text)?.host?.lowercased(), !host.isEmpty else { return nil }
      return host.hasSuffix(".") ? String(host.dropLast()) : host
    }
    guard let host = normalizedHost(relay) else { return false }
    return relays.contains { normalizedHost($0) == host }
  }

  /// What a device shows for a code: its letters, scrambled.
  static func proof(of code: Code) -> String {
    SHA256.hash(data: Data("murmur-gate-proof:\(code.text)".utf8)).map { String(format: "%02x", $0) }.joined()
  }
}

/// The code a Murmur shows to let a phone in (Settings › Devices › Add a device):
/// `murmur://anywhere/<base32>` with the server's id and a secret that works once, for ten minutes, then maybe
/// where to start looking: one of Murmur's own relays by name (`MURMUR://ANYWHERE/<BASE32>/FRA`, the compact form,
/// all in capitals) or anyone else's (`?r=<URL>`). Read in any case.
public struct Code: Equatable, Sendable {
  /// The server it leads to. Its port isn't known until the server has answered.
  public var remote: Remote
  /// What the server is handed back: the 69 letters, lowercase.
  public var text: String

  public init?(_ typed: String) {
    var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    var relay: String?
    if let query = text.range(of: "?") {
      let items = URLComponents(string: "x://x" + text[query.lowerBound...])?.queryItems
      relay = items?.first { $0.name == "r" }?.value
      text = String(text[..<query.lowerBound])
    }
    for prefix in ["murmur://anywhere/", "murmur:anywhere/"] where text.lowercased().hasPrefix(prefix) {
      text = String(text.dropFirst(prefix.count))
      break
    }
    text = text.lowercased()
    // One of Murmur's own relays, by name.
    if let slash = text.firstIndex(of: "/") {
      guard relay == nil, let named = Gate.named[String(text[text.index(after: slash)...])] else { return nil }
      relay = named
      text = String(text[..<slash])
    }
    guard let bytes = Code.base32(text), bytes.count == 43, bytes[0] == 1 else { return nil }
    if let given = relay, !Self.isValidRelayURL(given) { relay = nil }
    remote = Remote(id: bytes[1..<33].map { String(format: "%02x", $0) }.joined(), relay: relay, port: 0)
    self.text = text
  }

  /// Validates an explicit `?r=` relay hint: HTTPS only, non-empty public host, no userinfo/path/query/fragment.
  static func isValidRelayURL(_ raw: String) -> Bool {
    guard !raw.isEmpty, raw.count <= 512 else { return false }
    guard raw.unicodeScalars.allSatisfy({ (0x21...0x7E).contains($0.value) }),
      !raw.contains("?"), !raw.contains("#"), !raw.contains("@"), !raw.contains("\\"), !raw.contains("%")
    else { return false }
    guard let components = URLComponents(string: raw),
      components.scheme?.lowercased() == "https",
      let host = components.host, !host.isEmpty,
      components.user == nil, components.password == nil,
      components.query == nil, components.fragment == nil,
      components.path.isEmpty || components.path == "/"
    else { return false }
    if let port = components.port, !(1...65535).contains(port) { return false }
    return !IPAddress.isNonPublic(host: host)
  }

  /// RFC 4648 base32, lowercase, no padding.
  static func base32(_ text: String) -> [UInt8]? {
    let alphabet = Array("abcdefghijklmnopqrstuvwxyz234567")
    var bytes: [UInt8] = []
    var bits = 0
    var value = 0
    for character in text {
      guard let index = alphabet.firstIndex(of: character) else { return nil }
      value = value << 5 | index
      bits += 5
      if bits >= 8 {
        bits -= 8
        bytes.append(UInt8((value >> bits) & 0xff))
        value &= (1 << bits) - 1
      }
    }
    // What's left over must be padding bits, not half a byte of something.
    guard bits < 5, value == 0 else { return nil }
    return bytes
  }
}

/// Host / IP address classification shared by relay hint validation and loopback redirect blocking.
enum IPAddress {
  /// Parses IPv4 in standard dotted-quad as well as WHATWG/inet_aton decimal, hex (`0x`), octal, and shorthand forms.
  static func parseIPv4(_ host: String) -> UInt32? {
    let parts = host.split(separator: ".", omittingEmptySubsequences: false)
    guard (1...4).contains(parts.count) else { return nil }
    var values: [UInt64] = []
    values.reserveCapacity(parts.count)
    for part in parts {
      guard !part.isEmpty else { return nil }
      let parsed: UInt64?
      if part.hasPrefix("0x") || part.hasPrefix("0X") {
        let hex = part.dropFirst(2)
        guard !hex.isEmpty, hex.count <= 16,
          hex.unicodeScalars.allSatisfy({ s in
            let v = s.value
            return (0x30...0x39).contains(v) || (0x41...0x46).contains(v) || (0x61...0x66).contains(v)
          })
        else { return nil }
        parsed = UInt64(hex, radix: 16)
      } else if part.count > 1 && part.first == "0" {
        guard part.count <= 22, part.unicodeScalars.allSatisfy({ (0x30...0x37).contains($0.value) }) else { return nil }
        parsed = UInt64(part, radix: 8)
      } else {
        guard part.count <= 20, part.unicodeScalars.allSatisfy({ (0x30...0x39).contains($0.value) }) else { return nil }
        parsed = UInt64(part, radix: 10)
      }
      guard let value = parsed else { return nil }
      values.append(value)
    }
    for i in 0..<(values.count - 1) {
      guard values[i] <= 0xFF else { return nil }
    }
    let last = values[values.count - 1]
    let maxLast: UInt64 = 1 << (8 * (5 - values.count))
    guard last < maxLast else { return nil }
    var result: UInt64 = 0
    for i in 0..<(values.count - 1) {
      result |= values[i] << (8 * (3 - i))
    }
    result |= last
    return UInt32(truncatingIfNeeded: result)
  }

  /// Parses an IPv6 literal (with or without surrounding `[...]`, ignoring any `%zone` suffix).
  static func parseIPv6(_ host: String) -> [UInt8]? {
    var text = host
    if text.hasPrefix("[") && text.hasSuffix("]") {
      text = String(text.dropFirst().dropLast())
    }
    if let zone = text.firstIndex(of: "%") {
      text = String(text[..<zone])
    }
    guard !text.isEmpty else { return nil }
    var addr = in6_addr()
    guard inet_pton(AF_INET6, text, &addr) == 1 else { return nil }
    return withUnsafeBytes(of: &addr) { Array($0) }
  }

  private static func embeddedIPv4(in v6: [UInt8]) -> UInt32? {
    guard v6.count == 16 else { return nil }
    let first8Zero = v6[0..<8].allSatisfy { $0 == 0 }
    guard first8Zero else { return nil }
    let ipv4Mapped = v6[8] == 0 && v6[9] == 0 && v6[10] == 0xFF && v6[11] == 0xFF
    let ipv4Compatible = v6[8] == 0 && v6[9] == 0 && v6[10] == 0 && v6[11] == 0
    let ipv4Translated = v6[8] == 0xFF && v6[9] == 0xFF && v6[10] == 0 && v6[11] == 0
    guard ipv4Mapped || ipv4Compatible || ipv4Translated else { return nil }
    return (UInt32(v6[12]) << 24) | (UInt32(v6[13]) << 16) | (UInt32(v6[14]) << 8) | UInt32(v6[15])
  }

  private static func isLoopbackOrUnspecifiedIPv4(_ ip: UInt32) -> Bool {
    let first = ip >> 24
    return first == 0 || first == 127
  }

  private static func isNonPublicIPv4(_ ip: UInt32) -> Bool {
    let first = (ip >> 24) & 0xFF
    let second = (ip >> 16) & 0xFF
    if first == 0 || first == 10 || first == 127 || first >= 224 { return true }
    if first == 100 && (second & 0xC0) == 64 { return true } // 100.64.0.0/10 CGNAT
    if first == 169 && second == 254 { return true } // 169.254.0.0/16 link-local
    if first == 172 && (second & 0xF0) == 16 { return true } // 172.16.0.0/12 RFC 1918
    if first == 192 && second == 168 { return true } // 192.168.0.0/16 RFC 1918
    return false
  }

  /// Whether a host resolves directly to loopback or the unspecified address (`127.0.0.0/8`, `0.0.0.0/8`, `localhost`, `*.localhost`, `::1`, `::`, IPv4-mapped loopback).
  static func isLoopbackOrUnspecified(host raw: String) -> Bool {
    var host = raw.lowercased()
    while host.hasSuffix(".") { host.removeLast() }
    guard !host.isEmpty else { return true }
    if host == "localhost" || host.hasSuffix(".localhost") || host == "ip6-localhost" || host == "ip6-loopback" {
      return true
    }
    if host.contains(":") || host.hasPrefix("[") {
      guard let v6 = parseIPv6(host) else { return true }
      if v6.allSatisfy({ $0 == 0 }) { return true } // ::
      if v6[0..<15].allSatisfy({ $0 == 0 }) && v6[15] == 1 { return true } // ::1
      if let v4 = embeddedIPv4(in: v6) { return isLoopbackOrUnspecifiedIPv4(v4) }
      return false
    }
    if let v4 = parseIPv4(host) {
      return isLoopbackOrUnspecifiedIPv4(v4)
    }
    return false
  }

  /// Whether a host is loopback, link-local, RFC 1918, ULA, multicast, or otherwise non-public.
  static func isNonPublic(host raw: String) -> Bool {
    var host = raw.lowercased()
    while host.hasSuffix(".") { host.removeLast() }
    guard !host.isEmpty else { return true }
    if host == "localhost" || host.hasSuffix(".localhost") || host == "ip6-localhost" || host == "ip6-loopback" {
      return true
    }
    if host.contains(":") || host.hasPrefix("[") {
      guard let v6 = parseIPv6(host) else { return true }
      if v6.allSatisfy({ $0 == 0 }) { return true } // ::
      if v6[0..<15].allSatisfy({ $0 == 0 }) && v6[15] == 1 { return true } // ::1
      if v6[0] == 0xFE && (v6[1] & 0xC0) == 0x80 { return true } // fe80::/10 link-local
      if (v6[0] & 0xFE) == 0xFC { return true } // fc00::/7 ULA
      if v6[0] == 0xFF { return true } // ff00::/8 multicast
      if let v4 = embeddedIPv4(in: v6) { return isNonPublicIPv4(v4) }
      return false
    }
    if let v4 = parseIPv4(host) {
      return isNonPublicIPv4(v4)
    }
    return false
  }
}
