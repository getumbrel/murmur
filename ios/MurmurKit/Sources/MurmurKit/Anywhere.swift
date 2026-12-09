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
    guard let relay, let host = URL(string: relay)?.host else { return true }
    return relays.contains { URL(string: $0)?.host == host }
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
    }
    text = text.lowercased()
    // One of Murmur's own relays, by name.
    if let slash = text.firstIndex(of: "/") {
      guard relay == nil, let named = Gate.named[String(text[text.index(after: slash)...])] else { return nil }
      relay = named
      text = String(text[..<slash])
    }
    guard let bytes = Code.base32(text), bytes.count == 43, bytes[0] == 1 else { return nil }
    if let given = relay, URL(string: given)?.scheme != "https" { relay = nil }
    remote = Remote(id: bytes[1..<33].map { String(format: "%02x", $0) }.joined(), relay: relay, port: 0)
    self.text = text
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
