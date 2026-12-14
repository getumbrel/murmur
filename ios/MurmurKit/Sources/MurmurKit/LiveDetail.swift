// The private part of a Live Activity. The page can hand it straight to the app. From Apple it comes
// in a seal for just this Murmur and this phone. If it won't open, the state word still stands.

import CryptoKit
import Foundation

public struct LiveAsk: Codable, Hashable, Sendable {
  public let key: String
  public let words: String
  public let answers: [String]?

  public var withoutAnswers: Self { Self(key: key, words: words, answers: nil) }

  // A soft wrap at a slash or hyphen could leave a third line off screen.
  // Measure and draw the very same two lines. Prefer a space to splitting a token.
  public static func commandLines(_ words: String) -> [String] {
    let spaces = words.indices.filter { words[$0] == " " }
    let middle = words.count / 2
    if let split = spaces.min(by: {
      abs(words.distance(from: words.startIndex, to: $0) - middle) <
        abs(words.distance(from: words.startIndex, to: $1) - middle)
    }) {
      return [String(words[..<split]), String(words[words.index(after: split)...])]
    }
    guard middle > 0 else { return [words] }
    return [String(words.prefix(middle)), String(words.dropFirst(middle))]
  }

  /// The sender decides which requests can be answered. The phone can only narrow that set.
  /// The view must also have room for every word, and the screen must be showing private text.
  public var offersAnswers: Bool {
    guard answers == ["once", "deny"], question != nil,
      (1...90).contains(words.utf8.count), words.utf8.allSatisfy({ (32...126).contains($0) }),
      !words.hasPrefix(" "), !words.hasSuffix(" "), !words.contains("  "), !words.hasSuffix("?"),
      !words.contains("..."), !words.contains("[REDACTED]"), !words.hasPrefix("<"), !words.hasPrefix("MCP tool '"),
      words.range(of: #"^(?:(?:.* )?needs? your OK|OK|allow|approve|confirm|continue|proceed|approval required|run a command)[.!?]*$"#,
        options: [.caseInsensitive, .regularExpression]) == nil else { return false }
    return words.split(separator: " ").allSatisfy { $0.utf8.count <= 40 }
  }

  /// A short comparison tag. The decision key itself goes back unchanged.
  public var question: String? {
    guard key.utf8.count == 43, key.range(of: #"^[a-zA-Z0-9_-]{43}$"#, options: .regularExpression) != nil else { return nil }
    return Data(SHA256.hash(data: Data(("murmur-live-q-1 " + key).utf8)).prefix(16)).base64url
  }

  /// Bind the press to what was drawn without putting the words or the key in the intent.
  public var receipt: String {
    let bytes = try? JSONEncoder().encode([key, words])
    return Data(SHA256.hash(data: bytes ?? Data())).base64url
  }

  public static func read(_ value: Any?) -> Self? {
    guard let value, JSONSerialization.isValidJSONObject(value),
      let data = try? JSONSerialization.data(withJSONObject: value), data.count <= 2048,
      let ask = try? JSONDecoder().decode(Self.self, from: data), !ask.words.isEmpty
    else { return nil }
    return ask
  }
}

public struct LiveDetail: Codable, Hashable, Sendable {
  public struct Wait: Codable, Hashable, Sendable {
    public var id: String?
    public var now: Bool?

    public var identity: String? {
      guard let id, id.utf8.count == 22, let bytes = Data(base64url: id), bytes.count == 16,
        bytes.base64url == id, now != true else { return nil }
      return id
    }
  }

  public var v: Int
  public var ask: LiveAsk?
  public var doing: String?
  public var wait: Wait?

  public init(ask: LiveAsk? = nil, doing: String? = nil, wait: Wait? = nil) {
    v = 1
    self.ask = ask
    self.doing = doing
    self.wait = wait
  }

  static func open(_ sealed: String, state: WorkState.State, key: Data) -> Self? {
    guard key.count == 32, sealed.utf8.count <= 1024, let data = Data(base64url: sealed), data.base64url == sealed,
      let box = try? AES.GCM.SealedBox(combined: data),
      let plain = try? AES.GCM.open(box, using: SymmetricKey(data: key), authenticating: Data(("murmur-live-1 " + state.rawValue).utf8)),
      let detail = try? JSONDecoder().decode(Self.self, from: plain), detail.v == 1
    else { return nil }
    return detail
  }
}

/// Only the app makes a key, at registration. The widget reads it, even with the app asleep.
/// An unreadable key (for instance before the first unlock) must never be replaced.
public final class LiveKeys: @unchecked Sendable {
  public static let shared = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Subscriptions.group)
    .map { LiveKeys(folder: $0.appendingPathComponent("Live", isDirectory: true)) }

  private let folder: URL
  private let lock = NSLock()

  init(folder: URL) { self.folder = folder }

  private func file(_ id: String) -> URL {
    folder.appendingPathComponent(Data(SHA256.hash(data: Data(id.utf8))).base64url)
  }

  public func read(_ id: String) -> Data? {
    guard !id.isEmpty, let bytes = try? Data(contentsOf: file(id)), bytes.count == 32 else { return nil }
    return bytes
  }

  public func registration(_ id: String) -> String? {
    lock.lock()
    defer { lock.unlock() }
    guard !id.isEmpty else { return nil }
    do {
      let bytes = try Data(contentsOf: file(id))
      return bytes.count == 32 ? bytes.base64url : nil
    } catch {
      guard SecureFile.isNotFound(error) else { return nil }
    }
    do {
      var directory = folder
      try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try directory.setResourceValues(values)
      let bytes = SecureRandom.bytes(32)
      try SecureFile.write(bytes, to: file(id))
      return bytes.base64url
    } catch { return nil }
  }

  public func forget(_ id: String) {
    lock.lock()
    defer { lock.unlock() }
    try? FileManager.default.removeItem(at: file(id))
  }
}

// A phrase on the current call only. It has no place in a work update or a push.
public struct CallCaption: Codable, Hashable, Sendable {
  public enum Speaker: String, Codable, Sendable { case you, agent }
  public let by: Speaker
  public let text: String
  // Keep one identity while dictation appends to the same line.
  public let line: UUID

  public init?(_ value: Any?, following previous: Self? = nil) {
    guard let item = value as? [String: Any], let voice = item["by"] as? String,
      let by = Speaker(rawValue: voice), let text = item["text"] as? String,
      !text.isEmpty, text.utf8.count <= 512, text.count <= 44,
      text.rangeOfCharacter(from: .newlines) == nil,
      !text.unicodeScalars.contains(where: { $0.properties.generalCategory == .control }) else { return nil }
    self.by = by
    self.text = text
    if let previous, previous.by == by, previous.text == text || (by == .you && text.hasPrefix(previous.text)) {
      line = previous.line
    } else {
      line = UUID()
    }
  }

  public func fitting(_ fits: (String) -> Bool) -> String {
    if fits(text) { return text }
    var pieces = text.split(separator: " ").map(String.init)
    while pieces.count > 1 {
      if by == .you { pieces.removeFirst() } else { pieces.removeLast() }
      let part = pieces.joined(separator: " ")
      let line = by == .you ? "…" + part : part + "…"
      if fits(line) { return line }
    }
    let word = pieces.first ?? ""
    for length in (1..<max(1, word.count)).reversed() {
      let line = by == .you ? "…" + String(word.suffix(length)) : String(word.prefix(length)) + "…"
      if fits(line) { return line }
    }
    return "…"
  }
}
