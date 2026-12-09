// Where a Murmur is: the origin its own page is served from, as the relay dials it.

import Foundation

/// A Murmur server's origin: scheme, host and port, never a path (Murmur's app is always at the root).
public struct Upstream: Codable, Hashable, Sendable {
  public let secure: Bool
  /// As it goes in a URL: a name, an IPv4 address, or an IPv6 address in brackets.
  public let host: String
  public let port: UInt16

  public init(secure: Bool, host: String, port: UInt16) {
    self.secure = secure
    self.host = host.lowercased()
    self.port = port
  }

  /// "http://umbrel.local:18793". Parses only what `origin` writes: a scheme, a host and maybe a port.
  public init?(origin: String) {
    guard let url = URLComponents(string: origin), let scheme = url.scheme?.lowercased(), scheme == "http" || scheme == "https",
      let host = url.host, !host.isEmpty, url.user == nil, url.password == nil, url.query == nil, url.fragment == nil,
      url.path.isEmpty || url.path == "/"
    else { return nil }
    let port = url.port ?? (scheme == "https" ? 443 : 80)
    guard (1...65535).contains(port) else { return nil }
    // URLComponents hands an IPv6 host back without its brackets.
    self.init(secure: scheme == "https", host: host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host, port: UInt16(port))
  }

  public var scheme: String { secure ? "https" : "http" }
  private var defaultPort: Bool { port == (secure ? 443 : 80) }

  /// What goes in a Host header: the port only when it isn't the scheme's own.
  public var authority: String { defaultPort ? host : "\(host):\(port)" }

  public var origin: String { "\(scheme)://\(authority)" }

  /// The host without IPv6 brackets, for dialing.
  var dialHost: String { host.hasPrefix("[") ? String(host.dropFirst().dropLast()) : host }

  /// A name that stays the same for this origin, safe as a folder's name.
  public var key: String {
    "\(scheme)-\(host.replacingOccurrences(of: ":", with: "_").replacingOccurrences(of: "[", with: "").replacingOccurrences(of: "]", with: ""))-\(port)"
  }
}

/// What someone typed for "Murmur's address", as the places to try, likeliest first.
public enum Address {
  /// Murmur's port on umbrelOS (umbrel/murmur/umbrel-app.yml).
  public static let umbrelPort: UInt16 = 18793
  /// Murmur's port everywhere else, unless it was changed (PORT).
  public static let standalonePort: UInt16 = 3000

  /// Empty when it isn't an address at all.
  public static func candidates(_ typed: String) -> [Upstream] {
    var text = typed.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !text.isEmpty, !text.contains(where: \.isWhitespace) else { return [] }
    var scheme: String?
    if let range = text.range(of: "://") {
      scheme = text[..<range.lowerBound].lowercased()
      guard scheme == "http" || scheme == "https" else { return [] }
      text = String(text[range.upperBound...])
    }
    // A pasted address often ends in a path ("umbrel.local:18793/chat/…"): Murmur is at the root of it.
    if let slash = text.firstIndex(where: { $0 == "/" || $0 == "?" || $0 == "#" }) { text = String(text[..<slash]) }
    guard let url = URLComponents(string: "http://\(text)"), let host = url.host, !host.isEmpty, url.user == nil else { return [] }
    let named = host.contains(":") && !host.hasPrefix("[") ? "[\(host)]" : host
    guard named.allSatisfy({ $0.isLetter || $0.isNumber || "-._[]:".contains($0) }) else { return [] }
    let at = { (secure: Bool, port: UInt16) in Upstream(secure: secure, host: named, port: port) }

    if let port = url.port {
      guard (1...65535).contains(port) else { return [] }
      // A port was given: that's where it is. Plain first, as on a home network, unless they said otherwise.
      switch scheme {
      case "https": return [at(true, UInt16(port))]
      case "http": return [at(false, UInt16(port))]
      default: return port == 443 ? [at(true, 443)] : [at(false, UInt16(port)), at(true, UInt16(port))]
      }
    }
    switch scheme {
    case "https": return [at(true, 443)]
    // "http://umbrel.local" is how people know their Umbrel; Murmur is on its own port there.
    case "http": return [at(false, umbrelPort), at(false, 80), at(false, standalonePort)]
    default: return [at(false, umbrelPort), at(true, 443), at(false, standalonePort), at(false, 80)]
    }
  }
}
