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
    let shared = try privateKey.sharedSecretFromKeyAgreement(with: sender).withUnsafeBytes { Data($0) }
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

  /// What a notification from the forwarder carries (push/: `m`, the body as Murmur's server sent it, base64url; `k`, the key id in
  /// the address it was sent to), opened with that subscription. Nil when it isn't one, or can't be opened.
  public static func note(_ payload: [AnyHashable: Any], in subscriptions: Subscriptions) -> Note? {
    guard let sealed = payload["m"] as? String, let id = payload["k"] as? String, let body = Data(base64url: sealed),
      let subscription = subscriptions.subscription(id), let opened = try? subscription.decrypt(body)
    else { return nil }
    return Note(payload: opened)
  }

  /// Where a tap may open: a path of Murmur's own (not `//`, which is another host). Anything else is Murmur's home.
  public static func place(_ href: String?) -> String {
    guard let href, href.hasPrefix("/"), !href.hasPrefix("//"), !href.contains("\\"), href.count <= 2048 else { return "/" }
    return href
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
    var secret = [UInt8](repeating: 0, count: 16)
    _ = SecRandomCopyBytes(kSecRandomDefault, secret.count, &secret)
    return Subscription(murmur: murmur, key: key, privateKey: P256.KeyAgreement.PrivateKey().rawRepresentation.base64url, auth: Data(secret).base64url)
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
  public static var shared: Subscriptions? {
    FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group).map {
      Subscriptions(file: $0.appendingPathComponent("Push", isDirectory: true).appendingPathComponent("subscriptions.json"))
    }
  }

  private let file: URL
  private let lock = NSLock()

  public init(file: URL) {
    self.file = file
  }

  private func read() -> [String: Subscription] {
    (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode([String: Subscription].self, from: $0) } ?? [:]
  }

  private func write(_ all: [String: Subscription]) {
    let folder = file.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    guard let data = try? JSONEncoder().encode(all) else { return }
    try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
  }

  public var all: [String: Subscription] {
    lock.withLock { read() }
  }

  public func subscription(_ id: String) -> Subscription? {
    lock.withLock { read()[id] }
  }

  /// This Murmur's subscription for that push key, made the first time it's asked for. One made for an older key goes:
  /// Murmur no longer sends with it.
  public func subscription(murmur: String, key: String) -> (id: String, subscription: Subscription) {
    lock.withLock {
      var all = read()
      if let found = all.first(where: { $0.value.murmur == murmur && $0.value.key == key }) { return (found.key, found.value) }
      all = all.filter { $0.value.murmur != murmur }
      var bytes = [UInt8](repeating: 0, count: 16)
      _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
      let id = Data(bytes).base64url
      let made = Subscription.make(murmur: murmur, key: key)
      all[id] = made
      write(all)
      return (id, made)
    }
  }

  /// A Murmur forgotten takes its subscriptions along: what it sends from then on can't be opened.
  public func forget(murmur: String) {
    lock.withLock {
      let all = read()
      let kept = all.filter { $0.value.murmur != murmur }
      if kept.count != all.count { write(kept) }
    }
  }
}

extension Data {
  var base64url: String {
    base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
  }

  /// Base64url, with or without its padding (as Murmur's server and a push payload write it). Nil when it isn't.
  public init?(base64url text: String) {
    guard text.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" || $0 == "=") }) else { return nil }
    var plain = text.replacingOccurrences(of: "=", with: "").replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
    plain += String(repeating: "=", count: (4 - plain.count % 4) % 4)
    self.init(base64Encoded: plain)
  }
}
