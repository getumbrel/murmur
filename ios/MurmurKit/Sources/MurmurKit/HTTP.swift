// HTTP/1.1 as the relay needs it: the head of a message, read and rewritten,
// and just enough of a body's framing to know where it ends. Bodies themselves
// are never parsed, only passed along.

import Foundation

/// The head of a request or a response: its first line and its headers, in order, repeats kept.
public struct HTTPHead: Equatable, Sendable {
  public var startLine: String
  public var headers: [Header]

  public struct Header: Equatable, Sendable {
    public var name: String
    public var value: String
    public init(_ name: String, _ value: String) {
      self.name = name
      self.value = value
    }
  }

  public init(startLine: String, headers: [Header] = []) {
    self.startLine = startLine
    self.headers = headers
  }

  /// The longest head read before giving up on it.
  public static let limit = 64 * 1024

  private static let end = Data("\r\n\r\n".utf8)

  public enum Parsed: Equatable {
    /// A whole head, and whatever came after it.
    case head(HTTPHead, rest: Data)
    /// Not all here yet.
    case incomplete
    /// Not HTTP, or longer than `limit`.
    case malformed
  }

  public static func parse(_ data: Data) -> Parsed {
    guard let range = data.range(of: end) else { return data.count > limit ? .malformed : .incomplete }
    guard range.lowerBound <= limit, let text = String(data: data[data.startIndex..<range.lowerBound], encoding: .isoLatin1) else {
      return .malformed
    }
    var lines = text.components(separatedBy: "\r\n")
    let startLine = lines.removeFirst()
    guard startLine.split(separator: " ").count >= 2 else { return .malformed }
    var headers: [Header] = []
    for line in lines {
      guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { return .malformed }
      let name = String(line[..<colon])
      // A space before the colon is how request smuggling starts; nothing honest sends one.
      guard !name.contains(where: \.isWhitespace) else { return .malformed }
      headers.append(Header(name, line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)))
    }
    return .head(HTTPHead(startLine: startLine, headers: headers), rest: Data(data[range.upperBound...]))
  }

  public var serialized: Data {
    var text = startLine + "\r\n"
    for header in headers { text += "\(header.name): \(header.value)\r\n" }
    text += "\r\n"
    // As it was read, a byte to a character, so a name or a cookie that isn't plain ASCII goes on exactly as it came.
    return text.data(using: .isoLatin1) ?? Data(text.utf8)
  }

  // ── Headers ───────────────────────────────────────────────────────────────

  private static func same(_ a: String, _ b: String) -> Bool { a.caseInsensitiveCompare(b) == .orderedSame }

  /// The first header of that name.
  public subscript(name: String) -> String? {
    headers.first { Self.same($0.name, name) }?.value
  }

  public func all(_ name: String) -> [String] {
    headers.filter { Self.same($0.name, name) }.map(\.value)
  }

  /// Replaces every header of that name with one, where the first stood (or at the end).
  public mutating func set(_ name: String, _ value: String) {
    if let first = headers.firstIndex(where: { Self.same($0.name, name) }) {
      headers[first].value = value
      headers = headers.enumerated().filter { $0.offset == first || !Self.same($0.element.name, name) }.map(\.element)
    } else {
      headers.append(Header(name, value))
    }
  }

  public mutating func remove(_ name: String) {
    headers.removeAll { Self.same($0.name, name) }
  }

  /// Whether a comma-separated header (Connection, Transfer-Encoding) lists a word.
  public func lists(_ name: String, _ word: String) -> Bool {
    all(name).contains { $0.split(separator: ",").contains { Self.same($0.trimmingCharacters(in: .whitespaces), word) } }
  }

  // ── A request's first line ────────────────────────────────────────────────

  public var method: String { String(startLine.split(separator: " ")[0]) }

  /// What a request asks for: its path and query, as sent.
  public var target: String {
    let parts = startLine.split(separator: " ")
    return parts.count > 1 ? String(parts[1]) : "/"
  }

  /// The target's path, without its query.
  public var path: String {
    String(target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0])
  }

  // ── A response's first line ───────────────────────────────────────────────

  public var status: Int {
    let parts = startLine.split(separator: " ")
    return parts.count > 1 ? Int(parts[1]) ?? 0 : 0
  }

  public static func response(_ status: Int, _ reason: String, _ headers: [Header] = []) -> HTTPHead {
    HTTPHead(startLine: "HTTP/1.1 \(status) \(reason)", headers: headers)
  }
}

// ── Where a body ends ───────────────────────────────────────────────────────

/// How a message says where its body ends.
public enum BodyFraming: Equatable, Sendable {
  case none
  case length(Int)
  case chunked
  /// No length given: the body is everything until the connection closes.
  case untilClose

  /// A response's framing (RFC 9112 §6.3), given the method that asked for it.
  public static func response(_ head: HTTPHead, to method: String) -> BodyFraming {
    let status = head.status
    if method == "HEAD" || status / 100 == 1 || status == 204 || status == 304 { return .none }
    if head.lists("Transfer-Encoding", "chunked") { return .chunked }
    if let length = head["Content-Length"].flatMap({ Int($0.trimmingCharacters(in: .whitespaces)) }), length >= 0 {
      return length == 0 ? .none : .length(length)
    }
    return .untilClose
  }
}

/// Follows a body as it goes by and says when it has ended. Optionally hands back the body itself, unchunked.
public struct BodyTracker: Sendable {
  private enum Chunk: Sendable {
    case size(String)
    case data(Int)
    /// The CR LF after a chunk's data: how many of the two are still to come.
    case dataEnd(Int)
    /// After the last chunk: trailers, up to an empty line. Holds the current line.
    case trailer(String)
  }

  private var remaining: Int?
  private var chunk: Chunk?
  public private(set) var finished: Bool
  public private(set) var malformed = false

  public init(_ framing: BodyFraming) {
    switch framing {
    case .none:
      finished = true
    case .length(let length):
      remaining = length
      finished = false
    case .chunked:
      chunk = .size("")
      finished = false
    case .untilClose:
      finished = false
    }
  }

  /// Takes the next bytes of the body. Returns the body's own bytes among them (chunk framing removed).
  @discardableResult
  public mutating func consume(_ data: Data) -> Data {
    guard !finished else { return Data() }
    if let left = remaining {
      let taken = data.prefix(left)
      remaining = left - taken.count
      finished = remaining == 0
      return Data(taken)
    }
    guard chunk != nil else { return data }
    var body = Data()
    var index = data.startIndex
    while index < data.endIndex, !finished {
      switch chunk! {
      case .size(var line):
        let byte = data[index]
        index += 1
        if byte == 0x0A {
          // "1a;ext=1\r": the size, in hex, up to any extension.
          let hex = line.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)[0].trimmingCharacters(in: .whitespacesAndNewlines)
          guard let size = Int(hex, radix: 16), size >= 0 else {
            malformed = true
            finished = true
            return body
          }
          chunk = size == 0 ? .trailer("") : .data(size)
        } else {
          line.unicodeScalars.append(UnicodeScalar(byte))
          guard line.count <= 1024 else {
            malformed = true
            finished = true
            return body
          }
          chunk = .size(line)
        }
      case .data(let left):
        let take = min(left, data.endIndex - index)
        body.append(data[index..<index + take])
        index += take
        chunk = left == take ? .dataEnd(2) : .data(left - take)
      case .dataEnd(let left):
        index += 1
        chunk = left == 1 ? .size("") : .dataEnd(left - 1)
      case .trailer(var line):
        let byte = data[index]
        index += 1
        if byte == 0x0A {
          if line.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { finished = true } else { chunk = .trailer("") }
        } else {
          line.unicodeScalars.append(UnicodeScalar(byte))
          chunk = .trailer(line)
        }
      }
    }
    return body
  }
}

// ── Cookies ─────────────────────────────────────────────────────────────────

enum Cookies {
  /// The pairs of a Cookie header, in order.
  static func pairs(_ header: String?) -> [(name: String, value: String)] {
    (header ?? "").split(separator: ";").compactMap { part in
      let pair = part.trimmingCharacters(in: .whitespaces)
      guard let equals = pair.firstIndex(of: "=") else { return nil }
      return (String(pair[..<equals]), String(pair[pair.index(after: equals)...]))
    }
  }

  static func header(_ pairs: [(name: String, value: String)]) -> String {
    pairs.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
  }

  /// The name and value a Set-Cookie line sets, and its attributes after them.
  static func parse(setCookie line: String) -> (name: String, value: String, attributes: [String])? {
    var parts = line.split(separator: ";", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
    guard let first = parts.first, let equals = first.firstIndex(of: "="), equals != first.startIndex else { return nil }
    parts.removeFirst()
    return (String(first[..<equals]), String(first[first.index(after: equals)...]), parts.filter { !$0.isEmpty })
  }
}
