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
    var offset = 0
    return parse(data, scanningFrom: &offset)
  }

  /// Parses a head incrementally, resuming the search for `\r\n\r\n` from `offset` so large heads never scan O(N²).
  static func parse(_ data: Data, scanningFrom offset: inout Int) -> Parsed {
    let start = data.startIndex
    let searchStart = start + max(0, min(offset, data.count))
    let searchEnd = min(data.endIndex, start + limit + end.count)
    guard searchStart <= searchEnd, let range = data.range(of: end, in: searchStart..<searchEnd) else {
      if data.count > limit { return .malformed }
      offset = max(0, data.count - (end.count - 1))
      return .incomplete
    }
    let headLength = range.lowerBound - start
    guard headLength <= limit, let text = String(data: data[start..<range.lowerBound], encoding: .isoLatin1) else {
      return .malformed
    }
    offset = 0
    var lines = text.components(separatedBy: "\r\n")
    guard !lines.isEmpty else { return .malformed }
    let startLine = lines.removeFirst()
    // Bare CR, bare LF, or NUL anywhere in the head is malformed (request/response smuggling).
    guard !startLine.contains("\r"), !startLine.contains("\n"), !startLine.contains("\0") else { return .malformed }

    let isResponse = startLine.hasPrefix("HTTP/")
    if isResponse {
      guard Self.isValidStatusLine(startLine) else { return .malformed }
    } else {
      guard Self.isValidRequestLine(startLine) else { return .malformed }
    }

    var headers: [Header] = []
    headers.reserveCapacity(lines.count)
    var hostCount = 0
    var contentLength: Int?
    var contentLengthCount = 0

    for line in lines {
      guard !line.contains("\r"), !line.contains("\n"), !line.contains("\0") else { return .malformed }
      guard let colon = line.firstIndex(of: ":"), colon != line.startIndex else { return .malformed }
      let name = String(line[..<colon])
      // RFC 9110 §5.6.2 token characters only: rejects spaces before colon, CTLs, and obs-fold.
      guard name.unicodeScalars.allSatisfy(Self.isTchar) else { return .malformed }
      let rawValue = line[line.index(after: colon)...]
      // Reject disallowed control characters in header values (allow HTAB 0x09, VCHAR/SP 0x20...0x7E, obs-text 0x80...0xFF).
      guard rawValue.unicodeScalars.allSatisfy({ s in
        let v = s.value
        return v == 0x09 || (0x20...0x7E).contains(v) || (0x80...0xFF).contains(v)
      }) else { return .malformed }
      let value = Self.trimOWS(rawValue)

      if Self.same(name, "Host") {
        hostCount += 1
        guard hostCount <= 1 else { return .malformed }
      } else if Self.same(name, "Content-Length") {
        let parts = value.split(separator: ",", omittingEmptySubsequences: false)
        guard !parts.isEmpty else { return .malformed }
        for part in parts {
          guard let parsed = Self.parseContentLength(Self.trimOWS(part)) else { return .malformed }
          if let existing = contentLength, existing != parsed { return .malformed }
          contentLength = parsed
          contentLengthCount += 1
        }
        // Requests must never carry duplicate Content-Length values.
        if !isResponse, contentLengthCount > 1 { return .malformed }
      }

      headers.append(Header(name, value))
    }
    return .head(HTTPHead(startLine: startLine, headers: headers), rest: Data(data[range.upperBound...]))
  }

  /// RFC 9110 §5.6.2 token character (`tchar`).
  static func isTchar(_ scalar: Unicode.Scalar) -> Bool {
    let v = scalar.value
    if (0x30...0x39).contains(v) || (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v) { return true }
    switch v {
    case 0x21, 0x23, 0x24, 0x25, 0x26, 0x27, 0x2A, 0x2B, 0x2D, 0x2E, 0x5E, 0x5F, 0x60, 0x7C, 0x7E: return true
    default: return false
    }
  }

  /// Trims RFC 9110 optional whitespace (SP and HTAB only).
  static func trimOWS<S: StringProtocol>(_ text: S) -> String {
    var view = text[...]
    while let first = view.first, first == " " || first == "\t" { view = view.dropFirst() }
    while let last = view.last, last == " " || last == "\t" { view = view.dropLast() }
    return String(view)
  }

  /// Strict non-negative base-10 integer (ASCII digits only, no `+`/`-`).
  static func parseContentLength(_ text: String) -> Int? {
    let trimmed = trimOWS(text)
    guard !trimmed.isEmpty, trimmed.unicodeScalars.allSatisfy({ (0x30...0x39).contains($0.value) }) else { return nil }
    guard let value = Int(trimmed), value >= 0 else { return nil }
    return value
  }

  private static func isHTTP1Version(_ text: Substring) -> Bool {
    guard text.count == 8, text.hasPrefix("HTTP/1.") else { return false }
    let minor = text.unicodeScalars.last!.value
    return (0x30...0x39).contains(minor)
  }

  private static func isValidRequestLine(_ line: String) -> Bool {
    let parts = line.split(separator: " ", omittingEmptySubsequences: false)
    guard parts.count == 3 else { return false }
    let (method, target, version) = (parts[0], parts[1], parts[2])
    guard !method.isEmpty, method.unicodeScalars.allSatisfy(isTchar) else { return false }
    guard !target.isEmpty, target.unicodeScalars.allSatisfy({ s in
      let v = s.value
      return (0x21...0x7E).contains(v) || (0x80...0xFF).contains(v)
    }) else { return false }
    return isHTTP1Version(version)
  }

  private static func isValidStatusLine(_ line: String) -> Bool {
    // RFC 9112 §4: HTTP-version SP status-code [ SP [ reason-phrase ] ]
    let parts = line.split(separator: " ", maxSplits: 2, omittingEmptySubsequences: false)
    guard parts.count >= 2, isHTTP1Version(parts[0]) else { return false }
    let code = parts[1]
    guard code.count == 3, code.unicodeScalars.allSatisfy({ (0x30...0x39).contains($0.value) }),
      let status = Int(code), (100...599).contains(status)
    else { return false }
    if parts.count == 3 {
      guard parts[2].unicodeScalars.allSatisfy({ s in
        let v = s.value
        return v == 0x09 || (0x20...0x7E).contains(v) || (0x80...0xFF).contains(v)
      }) else { return false }
    }
    return true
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

  public var method: String { startLine.split(separator: " ").first.map(String.init) ?? "" }

  /// What a request asks for: its path and query, as sent.
  public var target: String {
    let parts = startLine.split(separator: " ")
    return parts.count > 1 ? String(parts[1]) : "/"
  }

  /// The target's path, without its query.
  public var path: String {
    String(target.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false).first ?? "")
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
    // RFC 9112 §6.3: Transfer-Encoding always overrides Content-Length; chunked must be the final coding.
    let teHeaders = head.all("Transfer-Encoding")
    if !teHeaders.isEmpty {
      let codings = teHeaders.flatMap {
        $0.split(separator: ",").map { HTTPHead.trimOWS($0).lowercased() }.filter { !$0.isEmpty }
      }
      return codings.last == "chunked" ? .chunked : .untilClose
    }
    if let cl = head["Content-Length"], let length = HTTPHead.parseContentLength(cl) {
      return length == 0 ? .none : .length(length)
    }
    return .untilClose
  }
}

/// Follows a body as it goes by and says when it has ended. Optionally hands back the body itself, unchunked.
public struct BodyTracker: Sendable {
  /// Maximum bytes in a single chunk trailer line.
  public static let maxTrailerLine = 8 * 1024
  /// Maximum total bytes across all chunk trailers.
  public static let maxTrailerTotal = 64 * 1024

  private enum Chunk: Sendable {
    case size(String)
    case data(Int)
    /// The CR LF after a chunk's data: expecting CR then LF.
    case dataEndCR
    case dataEndLF
    /// After the last chunk: trailers, up to an empty line. Holds the current line.
    case trailer(String)
  }

  private var remaining: Int?
  private var chunk: Chunk?
  private var trailerTotal = 0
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
    consumeCounting(data).body
  }

  /// Takes the next bytes of the body, returning both the unchunked body bytes and how many input wire bytes belonged to the message.
  mutating func consumeCounting(_ data: Data) -> (body: Data, consumed: Int) {
    guard !finished else { return (Data(), 0) }
    if let left = remaining {
      let taken = data.prefix(left)
      remaining = left - taken.count
      finished = remaining == 0
      return (Data(taken), taken.count)
    }
    guard chunk != nil else { return (data, data.count) }
    var body = Data()
    var index = data.startIndex
    while index < data.endIndex, !finished {
      switch chunk! {
      case .size(var line):
        let byte = data[index]
        index += 1
        if byte == 0x0A {
          // Strict CRLF termination: must end with CR and contain no earlier CR.
          guard line.last == "\r" else {
            malformed = true
            finished = true
            return (body, index - data.startIndex)
          }
          let withoutCR = line.dropLast()
          guard !withoutCR.contains("\r") else {
            malformed = true
            finished = true
            return (body, index - data.startIndex)
          }
          // "1a;ext=1": strict ASCII hex digits only up to any extension (no leading space, no + or -).
          let sizeParts = withoutCR.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)
          var hex = sizeParts[0]
          if sizeParts.count > 1 {
            // RFC 9112 §7.1.1: optional BWS (SP/HTAB) before semicolon.
            while let last = hex.last, last == " " || last == "\t" { hex = hex.dropLast() }
          }
          guard !hex.isEmpty, hex.count <= 16,
            hex.unicodeScalars.allSatisfy({ s in
              let v = s.value
              return (0x30...0x39).contains(v) || (0x41...0x46).contains(v) || (0x61...0x66).contains(v)
            }),
            let size = Int(hex, radix: 16), size >= 0
          else {
            malformed = true
            finished = true
            return (body, index - data.startIndex)
          }
          chunk = size == 0 ? .trailer("") : .data(size)
        } else {
          line.unicodeScalars.append(UnicodeScalar(byte))
          guard line.count <= 1024 else {
            malformed = true
            finished = true
            return (body, index - data.startIndex)
          }
          chunk = .size(line)
        }
      case .data(let left):
        let take = min(left, data.endIndex - index)
        body.append(data[index..<index + take])
        index += take
        chunk = left == take ? .dataEndCR : .data(left - take)
      case .dataEndCR:
        let byte = data[index]
        index += 1
        guard byte == 0x0D else {
          malformed = true
          finished = true
          return (body, index - data.startIndex)
        }
        chunk = .dataEndLF
      case .dataEndLF:
        let byte = data[index]
        index += 1
        guard byte == 0x0A else {
          malformed = true
          finished = true
          return (body, index - data.startIndex)
        }
        chunk = .size("")
      case .trailer(var line):
        let byte = data[index]
        index += 1
        trailerTotal += 1
        guard trailerTotal <= Self.maxTrailerTotal else {
          malformed = true
          finished = true
          return (body, index - data.startIndex)
        }
        if byte == 0x0A {
          guard line.last == "\r" else {
            malformed = true
            finished = true
            return (body, index - data.startIndex)
          }
          let withoutCR = line.dropLast()
          guard !withoutCR.contains("\r") else {
            malformed = true
            finished = true
            return (body, index - data.startIndex)
          }
          if withoutCR.isEmpty { finished = true } else { chunk = .trailer("") }
        } else {
          line.unicodeScalars.append(UnicodeScalar(byte))
          guard line.count <= Self.maxTrailerLine else {
            malformed = true
            finished = true
            return (body, index - data.startIndex)
          }
          chunk = .trailer(line)
        }
      }
    }
    return (body, index - data.startIndex)
  }
}

// ── Cookies ─────────────────────────────────────────────────────────────────

enum Cookies {
  /// The pairs of a Cookie header, in order.
  static func pairs(_ header: String?) -> [(name: String, value: String)] {
    (header ?? "").split(separator: ";").compactMap { part in
      let pair = part.trimmingCharacters(in: .whitespaces)
      guard let equals = pair.firstIndex(of: "=") else { return nil }
      let name = String(pair[..<equals]).trimmingCharacters(in: .whitespaces)
      guard !name.isEmpty else { return nil }
      return (name, String(pair[pair.index(after: equals)...]).trimmingCharacters(in: .whitespaces))
    }
  }

  static func header(_ pairs: [(name: String, value: String)]) -> String {
    pairs.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
  }

  /// The name and value a Set-Cookie line sets, and its attributes after them.
  static func parse(setCookie line: String) -> (name: String, value: String, attributes: [String])? {
    var parts = line.split(separator: ";", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
    guard let first = parts.first, let equals = first.firstIndex(of: "=") else { return nil }
    let name = String(first[..<equals]).trimmingCharacters(in: .whitespaces)
    guard !name.isEmpty else { return nil }
    let value = String(first[first.index(after: equals)...]).trimmingCharacters(in: .whitespaces)
    parts.removeFirst()
    return (name, value, parts.filter { !$0.isEmpty })
  }
}
