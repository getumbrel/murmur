// An address a page is served from: the one a Murmur's server knows itself by, which every request sent to it names.

import Foundation

/// An origin: scheme, host and port, never a path (Murmur's app is always at the root).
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
}
