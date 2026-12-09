// Reaching a Murmur from anywhere.
//
// At home the relay dials Murmur at its address on the home network. Away
// from home there is no such address, so Murmur's server and this device each
// hold a key, and a library that connects two keys carries the same bytes
// between them: directly where the networks allow, through a relay server of
// its makers' where they don't, encrypted end to end either way
// (docs/ANYWHERE.md). Murmur's server only lets in the devices it knows.
//
// The library isn't part of this package, which has no dependencies and
// builds for the Mac's tests as it is. The app brings it, as a `Carrier`
// (ios/Murmur/Away.swift), and the relay asks nothing more of it than a
// stream of bytes each way.

import Foundation

/// Where a Murmur is from anywhere: what its server says of itself at home (`GET /murmur/anywhere`), or what a code carried.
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

/// The way to a Murmur from anywhere, which the app brings.
public protocol Carrier: Sendable {
  /// This device's own id, which a Murmur's server knows it by.
  var id: String { get }
  /// Opens a stream to that Murmur: one request and its answer, or a connection that stays open.
  func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried
}

/// The code a Murmur shows for a phone that can't find it by itself (Settings › Anywhere › Add a phone):
/// `murmur://anywhere/<base32>` with the server's id and a secret that works once, for ten minutes.
public struct Code: Equatable, Sendable {
  /// The server it leads to. Its port isn't known until the server has answered.
  public var remote: Remote
  /// What the server is handed back, whole.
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
