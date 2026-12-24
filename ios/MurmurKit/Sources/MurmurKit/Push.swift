// Notifications with the app closed.
//
// Murmur's server encrypts each note for one device and posts it to that
// device's push address, as it does for a browser (server/web-push.ts). A web
// view has no push of its own, so the app signs up the way a browser does: a
// key pair and a secret for each Murmur, and an address at a small forwarder
// that hands the ciphertext to Apple. On the phone, the app's notification
// extension finds the keys by the id in the address and opens the note here.
// The forwarder and Apple only ever carry ciphertext.

import CryptoKit
import Darwin
import Foundation

public enum Push {
  public enum Failure: Error, Equatable {
    /// Not a body Murmur's server would send.
    case malformed
    /// More than one record, or a record that says more follow: Murmur sends one, and a guess here would show the wrong thing.
    case unsupported
    /// Not for these keys, or changed on the way.
    case unreadable
  }

  /// RFC 8291 (`aes128gcm`, RFC 8188): the inverse of `encrypt` in server/web-push.ts. A body is a header (the salt, the record
  /// size, and the sender's one-time public key as the key id), then one record sealed with a key both sides can work out.
  public static func decrypt(_ body: Data, privateKey: P256.KeyAgreement.PrivateKey, auth: Data) throws -> Data {
    let body = Data(body)
    guard body.count >= 21 else { throw Failure.malformed }
    let salt = body.subdata(in: 0..<16)
    let recordSize = body[16..<20].reduce(0) { $0 << 8 | Int($1) }
    let idLength = Int(body[20])
    // The key id is the sender's key, uncompressed: anything else isn't Web Push.
    guard idLength == 65, body.count >= 21 + idLength + 16 + 1, recordSize >= 18 else { throw Failure.malformed }
    let record = body.subdata(in: (21 + idLength)..<body.count)
    guard record.count <= recordSize else { throw Failure.unsupported }
    guard let sender = try? P256.KeyAgreement.PublicKey(x963Representation: body.subdata(in: 21..<(21 + idLength))) else { throw Failure.malformed }

    let receiver = privateKey.publicKey.x963Representation
    let shared: Data
    do {
      shared = try privateKey.sharedSecretFromKeyAgreement(with: sender).withUnsafeBytes { Data($0) }
    } catch {
      throw Failure.malformed
    }
    let ikm = hkdf(shared, salt: auth, info: Data("WebPush: info\0".utf8) + receiver + sender.x963Representation, length: 32)
    let key = hkdf(ikm, salt: salt, info: Data("Content-Encoding: aes128gcm\0".utf8), length: 16)
    let nonce = hkdf(ikm, salt: salt, info: Data("Content-Encoding: nonce\0".utf8), length: 12)

    let opened: Data
    do {
      let box = try AES.GCM.SealedBox(nonce: AES.GCM.Nonce(data: nonce), ciphertext: record.dropLast(16), tag: record.suffix(16))
      opened = try AES.GCM.open(box, using: SymmetricKey(data: key))
    } catch {
      throw Failure.unreadable
    }
    // The padding: zeros after a delimiter, which is 2 for the last record.
    guard let end = opened.lastIndex(where: { $0 != 0 }) else { throw Failure.malformed }
    guard opened[end] == 2 else { throw opened[end] == 1 ? Failure.unsupported : Failure.malformed }
    return opened.subdata(in: opened.startIndex..<end)
  }

  private static func hkdf(_ ikm: Data, salt: Data, info: Data, length: Int) -> Data {
    HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt, info: info, outputByteCount: length).withUnsafeBytes { Data($0) }
  }

  // ── What a note says ──────────────────────────────────────────────────────

  /// A note as Murmur's server sends it (`payloadFor` in server/notifications.ts): what's shown, and where a tap goes.
  public struct Note: Equatable, Sendable {
    public var title: String
    public var body: String
    /// One per chat or group, so one chat's notes go together.
    public var tag: String?
    /// Where a tap goes, as its own Hermes writes it.
    public var href: String?
    /// The Hermes it's from.
    public var hermes: String?

    public init?(payload: Data) {
      guard let json = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any], let note = json["notification"] as? [String: Any],
        let title = note["title"] as? String, !title.isEmpty
      else { return nil }
      let data = note["data"] as? [String: Any]
      self.title = title
      self.body = note["body"] as? String ?? ""
      tag = note["tag"] as? String
      href = data?["href"] as? String
      hermes = data?["hermes"] as? String
    }
  }

  /// What a notification carries once opened: the note, the subscription key id it arrived under, and which Murmur sent it.
  public struct Opened: Equatable, Sendable {
    public let note: Note
    public let key: String
    public let murmur: String

    public init(note: Note, key: String, murmur: String) {
      self.note = note
      self.key = key
      self.murmur = murmur
    }
  }

  /// Opens a notification payload from the forwarder (`m`: base64url ciphertext, `k`: subscription key id) with that subscription.
  /// Nil when it isn't one, or can't be opened.
  public static func open(_ payload: [AnyHashable: Any], in subscriptions: Subscriptions) -> Opened? {
    guard let sealed = payload["m"] as? String, let id = payload["k"] as? String, let body = Data(base64url: sealed),
      let subscription = subscriptions.subscription(id), let opened = try? subscription.decrypt(body),
      let note = Note(payload: opened)
    else { return nil }
    return Opened(note: note, key: id, murmur: subscription.murmur)
  }

  /// What a notification from the forwarder carries (push/: `m`, the body as Murmur's server sent it, base64url; `k`, the key id in
  /// the address it was sent to), opened with that subscription. Nil when it isn't one, or can't be opened.
  public static func note(_ payload: [AnyHashable: Any], in subscriptions: Subscriptions) -> Note? {
    open(payload, in: subscriptions)?.note
  }

  // ── Notes still on the phone ──────────────────────────────────────────────

  /// Who a note is from, as far as this phone can tell.
  public enum Sender: Equatable, Sendable {
    /// A Murmur this phone knows.
    case murmur(String)
    /// Keys this phone no longer has: a Murmur it has forgotten, or one added again since. Nothing sent to them can be opened.
    case stranger(key: String)
    /// It doesn't say.
    case unknown
  }

  /// A note still on the Lock Screen or in Notification Center: iOS's own id for it, and the id of the keys it was sent to
  /// (`k`, which the forwarder puts there and the extension leaves).
  public struct Shown: Equatable, Sendable {
    public let id: String
    public let key: String?

    public init(id: String, payload: [AnyHashable: Any]) {
      self.id = id
      key = payload["k"] as? String
    }
  }

  public static func sender(of note: Shown, among known: [String: Subscription]) -> Sender {
    // (Sixteen bytes, as Subscriptions makes them: anything else was never one of this phone's.)
    guard let key = note.key, Data(base64url: key)?.count == 16 else { return .unknown }
    return known[key].map { .murmur($0.murmur) } ?? .stranger(key: key)
  }

  /// What goes once a Murmur is open. Its own notes are done with, as a messenger's are: what they say is there to be read.
  /// Another Murmur's stay, since it isn't what's open. A stranger's go too, and so should the addresses they came to
  /// (`strangers`, by key id), or its next one would only take their place.
  public static func opening(_ murmur: String?, shown: [Shown], known: [String: Subscription]) -> (done: [String], strangers: [String]) {
    var done: [String] = []
    var strangers: [String] = []
    for note in shown {
      switch sender(of: note, among: known) {
      case .murmur(let id): if id != murmur { continue }
      case .stranger(let key): if !strangers.contains(key) { strangers.append(key) }
      case .unknown: break
      }
      done.append(note.id)
    }
    return (done, strangers)
  }

  // ── Where a tap goes ──────────────────────────────────────────────────────

  /// Where a tap may open: a safe path of Murmur's own UI (never `//`, `\`, control chars, or `/__app`, `/murmur/`, `/hermes/`),
  /// with `?hermes=<id>` / `&hermes=<id>` appended when a valid `hermes` id is given. Nil when invalid or rejected.
  public static func place(_ href: String?, hermes: String? = nil) -> String? {
    guard let href, href.hasPrefix("/"), !href.hasPrefix("//"), !href.contains("\\"), href.count <= 2048 else { return nil }
    guard !href.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) else { return nil }
    let pathEnd = href.firstIndex(where: { $0 == "?" || $0 == "#" }) ?? href.endIndex
    let rawPath = String(href[..<pathEnd])
    var candidates = [rawPath.lowercased()]
    if let decoded = rawPath.removingPercentEncoding {
      guard !decoded.contains("\\"), !decoded.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F }) else { return nil }
      candidates.append(decoded.lowercased())
    } else if rawPath.contains("%") {
      return nil
    }
    for candidate in candidates {
      if candidate.hasPrefix("//") { return nil }
      if candidate.split(separator: "/").contains("..") { return nil }
      for forbidden in ["/__app", "/murmur", "/hermes"] {
        if candidate == forbidden || candidate.hasPrefix(forbidden + "/") { return nil }
      }
    }
    guard let hermes, !hermes.isEmpty, hermes.count <= 64,
      hermes.unicodeScalars.allSatisfy({ s in
        let v = s.value
        return (0x30...0x39).contains(v) || (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v) || v == 0x2D || v == 0x5F
      })
    else { return href }
    let hashIndex = href.firstIndex(of: "#") ?? href.endIndex
    let before = href[..<hashIndex]
    let after = href[hashIndex...]
    let separator = before.contains("?") ? "&" : "?"
    return "\(before)\(separator)hermes=\(hermes)\(after)"
  }
}

// ── Subscriptions ───────────────────────────────────────────────────────────

/// What a browser's push subscription has: a P-256 key pair and a secret, for one Murmur and the push key it was made for.
public struct Subscription: Codable, Equatable, Sendable {
  /// Which Murmur it's for: the id the app knows it by (`Server.id`).
  public var murmur: String
  /// Murmur's push key (its VAPID public key) it was made for: a different one means a different subscription.
  public var key: String
  /// The private key's raw scalar, base64url.
  public var privateKey: String
  /// The secret, base64url.
  public var auth: String

  public static func make(murmur: String, key: String) -> Subscription {
    let secret = SecureRandom.bytes(16)
    return Subscription(murmur: murmur, key: key, privateKey: P256.KeyAgreement.PrivateKey().rawRepresentation.base64url, auth: secret.base64url)
  }

  public var keyPair: P256.KeyAgreement.PrivateKey? {
    Data(base64url: privateKey).flatMap { try? P256.KeyAgreement.PrivateKey(rawRepresentation: $0) }
  }

  /// The public key as a browser hands it over: 65 bytes, uncompressed, base64url.
  public var p256dh: String? { keyPair?.publicKey.x963Representation.base64url }

  public func decrypt(_ body: Data) throws -> Data {
    guard let keyPair, let auth = Data(base64url: auth), auth.count == 16 else { throw Push.Failure.unreadable }
    return try Push.decrypt(body, privateKey: keyPair, auth: auth)
  }
}

/// This device's subscriptions, by key id: one file, shared by the app (which makes them) and its notification extension
/// (which reads them). It's readable once the phone has been unlocked after starting up, so a note that comes while the phone
/// is locked is still opened.
public final class Subscriptions: @unchecked Sendable {
  /// The app group the app and its notification extension share (both targets' entitlements).
  public static let group = "group.com.umbrel.murmur"

  /// The ones in the app group's folder, which the extension reads. Nil where there's no such folder: a build that wasn't
  /// signed with the group.
  public static let shared: Subscriptions? = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group).map {
    Subscriptions(file: $0.appendingPathComponent("Push", isDirectory: true).appendingPathComponent("subscriptions.json"))
  }

  private let file: URL
  private let lock = NSLock()

  public init(file: URL) {
    self.file = file
  }

  private func ensureFolder() throws {
    var folder = file.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? folder.setResourceValues(values)
    #if os(iOS)
      try? FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
        ofItemAtPath: folder.path
      )
    #endif
  }

  private func readRaw(at url: URL) -> Result<[String: Subscription], Error> {
    do {
      let data = try Data(contentsOf: url)
      let decoded = try JSONDecoder().decode([String: Subscription].self, from: data)
      return .success(decoded)
    } catch where SecureFile.isNotFound(error) {
      return .success([:])
    } catch {
      return .failure(error)
    }
  }

  /// Coordinates cross-process access via `NSFileCoordinator`, falling back to `flock` only if `filecoordinationd` is unavailable.
  private func coordinateRead(_ body: (URL) -> Void) {
    var coordinatorError: NSError?
    var ran = false
    let coordinator = NSFileCoordinator(filePresenter: nil)
    coordinator.coordinate(readingItemAt: file, options: [], error: &coordinatorError) { url in
      ran = true
      body(url)
    }
    guard !ran else { return }
    withFlock(exclusive: false) { body(file) }
  }

  private func coordinateWrite(_ body: (URL) -> Void) {
    var coordinatorError: NSError?
    var ran = false
    let coordinator = NSFileCoordinator(filePresenter: nil)
    coordinator.coordinate(writingItemAt: file, options: [], error: &coordinatorError) { url in
      ran = true
      body(url)
    }
    guard !ran else { return }
    withFlock(exclusive: true) { body(file) }
  }

  private func withFlock(exclusive: Bool, _ body: () -> Void) {
    let lockURL = file.deletingLastPathComponent().appendingPathComponent(".\(file.lastPathComponent).lock")
    let fd = open(lockURL.path, O_CREAT | O_RDWR | O_NOFOLLOW, mode_t(0o600))
    if fd >= 0 {
      _ = flock(fd, exclusive ? LOCK_EX : LOCK_SH)
      defer {
        _ = flock(fd, LOCK_UN)
        _ = close(fd)
      }
      body()
    } else {
      body()
    }
  }

  /// Nil when the file can't be read (before the phone's first unlock, say), which isn't the same as there being none.
  private func coordinatedRead() -> [String: Subscription]? {
    var result: [String: Subscription]?
    coordinateRead { url in result = try? readRaw(at: url).get() }
    return result
  }

  /// Every one this phone has, or nil when they can't be read just now: whoever a note is from, it's no stranger's for that.
  public var all: [String: Subscription]? {
    lock.withLock { coordinatedRead() }
  }

  public func subscription(_ id: String) -> Subscription? {
    lock.withLock { coordinatedRead()?[id] }
  }

  /// This Murmur's subscription for that push key, made the first time it's asked for. One made for an older key goes:
  /// Murmur no longer sends with it. Returns `nil` if the store cannot be read or written safely.
  public func subscription(murmur: String, key: String) -> (id: String, subscription: Subscription)? {
    lock.withLock {
      do {
        try ensureFolder()
      } catch {
        return nil
      }
      var output: (id: String, subscription: Subscription)?
      coordinateWrite { url in
        // Distinguish ENOENT from read/decode errors: never wipe other Murmurs' subscriptions on transient read failure.
        guard case .success(var all) = readRaw(at: url) else { return }
        if let found = all.first(where: { $0.value.murmur == murmur && $0.value.key == key }) {
          output = (found.key, found.value)
          return
        }
        all = all.filter { $0.value.murmur != murmur }
        let id = SecureRandom.bytes(16).base64url
        let made = Subscription.make(murmur: murmur, key: key)
        all[id] = made
        guard let data = try? JSONEncoder().encode(all) else { return }
        do {
          try SecureFile.write(data, to: url)
          output = (id, made)
        } catch {
          output = nil
        }
      }
      return output
    }
  }

  /// A Murmur forgotten takes its subscriptions along: what it sends from then on can't be opened. Returns the ids of the
  /// keys that went, for the addresses they were in.
  @discardableResult
  public func forget(murmur: String) -> [String] {
    lock.withLock {
      var gone: [String] = []
      coordinateWrite { url in
        guard case .success(let all) = readRaw(at: url) else { return }
        let kept = all.filter { $0.value.murmur != murmur }
        guard kept.count != all.count, let data = try? JSONEncoder().encode(kept), (try? SecureFile.write(data, to: url)) != nil else { return }
        gone = all.keys.filter { kept[$0] == nil }
      }
      return gone
    }
  }
}

extension Data {
  var base64url: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }

  /// Base64url, with or without its trailing padding (as Murmur's server and a push payload write it). Nil when it isn't.
  public init?(base64url text: String) {
    var stripped = text[...]
    var padCount = 0
    while stripped.last == "=" {
      stripped = stripped.dropLast()
      padCount += 1
    }
    guard padCount <= 2 else { return nil }
    // Only base64url alphabet characters allowed; embedded '=' is rejected.
    guard stripped.unicodeScalars.allSatisfy({ s in
      let v = s.value
      return (0x30...0x39).contains(v) || (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v) || v == 0x2D || v == 0x5F
    }) else { return nil }
    if padCount > 0, (stripped.count + padCount) % 4 != 0 { return nil }
    if stripped.count % 4 == 1 { return nil }
    var plain = String(stripped).replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    plain += String(repeating: "=", count: (4 - plain.count % 4) % 4)
    self.init(base64Encoded: plain)
  }
}
