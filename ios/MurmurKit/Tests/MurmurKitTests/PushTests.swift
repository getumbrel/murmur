import CryptoKit
import Darwin
import XCTest
@testable import MurmurKit

final class PushTests: XCTestCase {
  // RFC 8291, Appendix A: the user agent's keys, and the message the application server sent it.
  private let rfc = (
    privateKey: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
    publicKey: "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
    auth: "BTBZMqHH6r4Tts7J_aSIgg",
    body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"
  )

  // Made by Murmur's own server code, from the repository's root, with Node 22:
  //
  //   node --input-type=module -e "
  //     import { createECDH, createHash } from 'node:crypto'
  //     import { encrypt } from './server/web-push.ts'
  //     const bytes = (label, n = 32) => createHash('sha256').update(label).digest().subarray(0, n)
  //     const receiver = createECDH('prime256v1'); receiver.setPrivateKey(bytes('murmur test receiver'))
  //     const keys = { p256dh: receiver.getPublicKey().toString('base64url'), auth: bytes('murmur test auth', 16).toString('base64url') }
  //     const body = encrypt({ endpoint: 'https://push.example/apns/00/k', keys }, Buffer.from(PAYLOAD),
  //       { salt: bytes('murmur test salt', 16), privateKey: bytes('murmur test sender') })
  //     console.log(bytes('murmur test receiver').toString('base64url'), keys.p256dh, keys.auth, body.toString('base64url'))"
  //
  // where PAYLOAD is `served.payload` below, as payloadFor in server/notifications.ts writes one.
  private let served = (
    privateKey: "t6592OIXwiF_Me2Q4Qih2Y_IsPHC5na5LTdHWV3Bu6U",
    p256dh: "BGz6gOPZ6MFOyh-ZunieaLT6nu4B6NC_nuQS5_lm8LluAWySviaLs6hNCeEe-uF09GvElf0DgopqPUWR569Z4_Y",
    auth: "PmnF1hqqJ0tl_3TP-x51rQ",
    body:
      "A1s6KJtcU-kAgRZVvt2twQAAEABBBDw-wa9wu4ZD5bsnrjUadeLBpYfkaK5071m0xINtyGgWFGwVSXfCNI3roDD4rft0kXQHe-FvXwJqsccVMnZ4Bmt0BWU-IsqSOa76SV5NGIEtG2y_TLVHMYykLpKDMeDNZodkl_5plN7QaXdc3Pxv1puOKi5b-LCImZ9_SYBaYiLZH8HfHRdOD2HPzchZRvHk2G0YBeTUtu0nr433jWE1kOJPaDg5nUKeM_lAvFfcpEh5PPt1Bj4BLzgz5SHur0EPxb5oDFyOGFHvcgYG-2tq9MLkReqpjR2YnVXrlM1MiMzytihNuXAtOJwQW2eZA_7IxPdG1wjZ65k--NDrARWm8FNARnelOQ6v0-ik7qnTub2aZzGEEJz47hJgWL6ZsmDAYWzalC_mBikcHZHHlH4DNotTERpZ0kpAE5G1OmwU5ukStX4cKb57Tba6Z4ZoiIjbnwoOlHg1cb0C_n9yBUVlnt02dL3aSk8cgS86djmr_JPiCul4GSHz9-6JZiw-06rNIgdB9_s6WUTMemv9Uo6KzjxT5NGze3gAM_eF6d3_w0ypMx5IP_co2yFM0-iB9WIvwkoz4ko09m1_6g_sDV2Xu9lZVng543Uc9OihUBFqpSQXw_dLHwB7RAwg63jXRyj31nc0DUdG1-S6oH5kXTLpkK1wz2LSSdoBLKJUcR3SqW6okscMkrD_hqwrYHdF2hI",
    payload:
      #"{"notification":{"title":"Basil","body":"Chickpea and spinach stew with lemon: 25 minutes, one pot.","tag":"murmur:chat:20261208_101500_ab12cd","renotify":true,"timestamp":1765190100000,"navigate":"https://murmur.example/chat/basil/20261208_101500_ab12cd?hermes=h1","icon":"https://murmur.example/icon-192.png","badge":"https://murmur.example/badge-96.png","data":{"id":"n0tE1d000000","href":"/chat/basil/20261208_101500_ab12cd","hermes":"h1"}}}"#
  )

  private func key(_ text: String) throws -> P256.KeyAgreement.PrivateKey {
    try P256.KeyAgreement.PrivateKey(rawRepresentation: XCTUnwrap(Data(base64url: text)))
  }

  private func bytes(_ text: String) throws -> Data { try XCTUnwrap(Data(base64url: text)) }

  func testOpensTheRFCsOwnExample() throws {
    let privateKey = try key(rfc.privateKey)
    XCTAssertEqual(privateKey.publicKey.x963Representation.base64url, rfc.publicKey)
    let opened = try Push.decrypt(bytes(rfc.body), privateKey: privateKey, auth: bytes(rfc.auth))
    XCTAssertEqual(String(decoding: opened, as: UTF8.self), "When I grow up, I want to be a watermelon")
  }

  func testOpensWhatMurmursServerSends() throws {
    let subscription = Subscription(murmur: "http://umbrel.local:18793", key: "k", privateKey: served.privateKey, auth: served.auth)
    XCTAssertEqual(subscription.p256dh, served.p256dh)
    let opened = try subscription.decrypt(bytes(served.body))
    XCTAssertEqual(String(decoding: opened, as: UTF8.self), served.payload)

    let note = try XCTUnwrap(Push.Note(payload: opened))
    XCTAssertEqual(note.title, "Basil")
    XCTAssertEqual(note.body, "Chickpea and spinach stew with lemon: 25 minutes, one pot.")
    XCTAssertEqual(note.tag, "murmur:chat:20261208_101500_ab12cd")
    XCTAssertEqual(note.href, "/chat/basil/20261208_101500_ab12cd")
    XCTAssertEqual(note.hermes, "h1")
  }

  func testRefusesWhatWasChangedOrCutShort() throws {
    let privateKey = try key(served.privateKey)
    let auth = try bytes(served.auth)
    let body = try bytes(served.body)

    // Any byte of the record changed, the tag included.
    for at in [21 + 65, 21 + 65 + 40, body.count - 1] {
      var changed = body
      changed[at] ^= 0x01
      XCTAssertThrowsError(try Push.decrypt(changed, privateKey: privateKey, auth: auth)) { XCTAssertEqual($0 as? Push.Failure, .unreadable) }
    }
    // A different salt, or a different sender's key, is a different key altogether.
    var salted = body
    salted[3] ^= 0x01
    XCTAssertThrowsError(try Push.decrypt(salted, privateKey: privateKey, auth: auth))
    var otherSender = body
    otherSender.replaceSubrange(21..<86, with: P256.KeyAgreement.PrivateKey().publicKey.x963Representation)
    XCTAssertThrowsError(try Push.decrypt(otherSender, privateKey: privateKey, auth: auth)) { XCTAssertEqual($0 as? Push.Failure, .unreadable) }
    // Someone else's keys.
    XCTAssertThrowsError(try Push.decrypt(body, privateKey: P256.KeyAgreement.PrivateKey(), auth: auth))
    XCTAssertThrowsError(try Push.decrypt(body, privateKey: privateKey, auth: Data(repeating: 7, count: 16)))

    // Cut short anywhere: the header, the key, the record.
    for length in [0, 10, 20, 21, 60, 86, 100, body.count - 1] {
      XCTAssertThrowsError(try Push.decrypt(body.prefix(length), privateKey: privateKey, auth: auth), "cut to \(length)")
    }
    // A key id that isn't a P-256 key.
    var shortID = body
    shortID[20] = 64
    XCTAssertThrowsError(try Push.decrypt(shortID, privateKey: privateKey, auth: auth)) { XCTAssertEqual($0 as? Push.Failure, .malformed) }
  }

  func testRefusesMoreThanOneRecord() throws {
    let privateKey = try key(served.privateKey)
    var body = try bytes(served.body)
    // A record size smaller than what follows says another record comes after it.
    body.replaceSubrange(16..<20, with: [0, 0, 0, 100])
    XCTAssertThrowsError(try Push.decrypt(body, privateKey: privateKey, auth: bytes(served.auth))) { XCTAssertEqual($0 as? Push.Failure, .unsupported) }
  }

  func testATapOnlyOpensMurmursOwnPaths() {
    XCTAssertEqual(Push.place("/chat/basil/1"), "/chat/basil/1")
    XCTAssertEqual(Push.place("/group/g?x=1"), "/group/g?x=1")
    XCTAssertEqual(Push.place("/chat/basil/1", hermes: "h1"), "/chat/basil/1?hermes=h1")
    XCTAssertEqual(Push.place("/group/g?x=1", hermes: "h1"), "/group/g?x=1&hermes=h1")
    XCTAssertEqual(Push.place("/chat/basil/1#top", hermes: "h1"), "/chat/basil/1?hermes=h1#top")
    XCTAssertEqual(Push.place("/chat/basil/1?a=1#top", hermes: "h1"), "/chat/basil/1?a=1&hermes=h1#top")
    XCTAssertEqual(Push.place("/chat/basil/1", hermes: ""), "/chat/basil/1")
    XCTAssertEqual(Push.place("/chat/basil/1", hermes: "bad&x=1"), "/chat/basil/1")
    for elsewhere in [
      nil, "", "chat/basil", "//evil.example/x", "https://evil.example/", "javascript:alert(1)", "/\\evil.example",
      "/__app", "/__app/", "/__app/enter?key=x&to=/", "/%5f%5fapp/enter",
      "/murmur", "/murmur/logout", "/hermes", "/hermes/api/sessions",
      "/chat/../__app/enter", "/chat/a\nb", "/chat/a\rb", "/chat/a\u{00}b", "/chat/a\u{7f}b", "/chat/a%0ab",
    ] {
      XCTAssertNil(Push.place(elsewhere), String(describing: elsewhere))
      XCTAssertNil(Push.place(elsewhere, hermes: "h1"), String(describing: elsewhere))
    }
  }

  func testBase64URLRejectsEmbeddedEqualsAndBadPadding() {
    XCTAssertEqual(Data(base64url: "YQ=="), Data("a".utf8))
    XCTAssertEqual(Data(base64url: "YQ"), Data("a".utf8))
    XCTAssertNil(Data(base64url: "ab=cd"))
    XCTAssertNil(Data(base64url: "==="))
    XCTAssertNil(Data(base64url: "YQ="))
    XCTAssertNil(Data(base64url: "A"))
  }

  func testANoteThatIsntOneIsNothing() {
    XCTAssertNil(Push.Note(payload: Data("{}".utf8)))
    XCTAssertNil(Push.Note(payload: Data("not json".utf8)))
    XCTAssertNil(Push.Note(payload: Data(#"{"notification":{"body":"no title"}}"#.utf8)))
    XCTAssertEqual(Push.Note(payload: Data(#"{"notification":{"title":"Wren"}}"#.utf8))?.body, "")
  }

  func testSubscriptionsAreKeptAndFound() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("murmur-push-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let file = folder.appendingPathComponent("subscriptions.json")
    let store = Subscriptions(file: file)

    let (id, made) = try XCTUnwrap(store.subscription(murmur: "http://umbrel.local:18793", key: "push-key-1"))
    XCTAssertTrue(id.count >= 1 && id.count <= 32 && id.allSatisfy { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" })
    XCTAssertEqual(try bytes(XCTUnwrap(made.p256dh)).count, 65)
    XCTAssertEqual(try bytes(made.auth).count, 16)
    let excluded = (try? folder.resourceValues(forKeys: [.isExcludedFromBackupKey]))?.isExcludedFromBackup == true
      || getxattr(folder.path, "com.apple.metadata:com_apple_backup_excludeItem", nil, 0, 0, 0) > 0
    XCTAssertTrue(excluded)

    // The same each time it's asked for, and from another reader of the same file (the extension).
    XCTAssertEqual(store.subscription(murmur: "http://umbrel.local:18793", key: "push-key-1")?.id, id)
    let other = Subscriptions(file: file)
    XCTAssertEqual(other.subscription(id), made)

    // What it makes is what a browser's subscription is: Murmur's server encrypts for it, and it opens.
    let sender = P256.KeyAgreement.PrivateKey()
    let receiver = try XCTUnwrap(made.keyPair).publicKey
    let shared = try sender.sharedSecretFromKeyAgreement(with: receiver).withUnsafeBytes { Data($0) }
    let body = try Self.encrypt(Data("hello".utf8), shared: shared, sender: sender.publicKey, receiver: receiver, auth: bytes(made.auth))
    XCTAssertEqual(try made.decrypt(body), Data("hello".utf8))

    // A new push key: a new subscription, in place of the old.
    let (renewed, _) = try XCTUnwrap(store.subscription(murmur: "http://umbrel.local:18793", key: "push-key-2"))
    XCTAssertNotEqual(renewed, id)
    XCTAssertNil(other.subscription(id))

    // Another Murmur's are its own; forgetting one leaves the other, and says which keys went.
    let (elsewhere, _) = try XCTUnwrap(store.subscription(murmur: "http://studio.local:3000", key: "k"))
    XCTAssertEqual(store.forget(murmur: "http://umbrel.local:18793"), [renewed])
    XCTAssertEqual(store.forget(murmur: "http://umbrel.local:18793"), [])
    XCTAssertNil(other.subscription(renewed))
    XCTAssertNotNil(other.subscription(elsewhere))
    XCTAssertEqual(try XCTUnwrap(other.all).map(\.key), [elsewhere])

    // What the forwarder hands Apple is opened with the subscription its key id names; anything else is nothing.
    let mine = try XCTUnwrap(other.subscription(elsewhere))
    let note = try Self.encrypt(Data(served.payload.utf8), shared: sender.sharedSecretFromKeyAgreement(with: XCTUnwrap(mine.keyPair).publicKey).withUnsafeBytes { Data($0) },
      sender: sender.publicKey, receiver: XCTUnwrap(mine.keyPair).publicKey, auth: bytes(mine.auth))
    let opened = try XCTUnwrap(Push.open(["m": note.base64url, "k": elsewhere], in: store))
    XCTAssertEqual(opened.note.title, "Basil")
    XCTAssertEqual(opened.key, elsewhere)
    XCTAssertEqual(opened.murmur, "http://studio.local:3000")
    XCTAssertEqual(Push.note(["m": note.base64url, "k": elsewhere], in: store)?.title, "Basil")
    XCTAssertNil(Push.open(["m": note.base64url, "k": renewed], in: store))
    XCTAssertNil(Push.note(["m": note.base64url, "k": renewed], in: store))
    XCTAssertNil(Push.note(["m": "not base64!", "k": elsewhere], in: store))
    XCTAssertNil(Push.note(["k": elsewhere], in: store))

    let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
    XCTAssertEqual((attributes[.posixPermissions] as? NSNumber)?.intValue, 0o600)
  }

  func testOpeningAMurmurIsDoneWithItsOwnNotesAndAStrangers() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("murmur-push-shown-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    let store = Subscriptions(file: folder.appendingPathComponent("subscriptions.json"))
    let (forgotten, _) = try XCTUnwrap(store.subscription(murmur: "home", key: "k"))
    store.forget(murmur: "home")
    let (home, _) = try XCTUnwrap(store.subscription(murmur: "home", key: "k"))
    let (studio, _) = try XCTUnwrap(store.subscription(murmur: "studio", key: "k"))
    let known = try XCTUnwrap(store.all)

    // As the extension leaves them once opened, and as the forwarder sends them, for one it couldn't.
    let shown = [
      Push.Shown(id: "reply", payload: ["k": home, "murmur": "home", "href": "/chat/basil/1", "hermes": "h1"]),
      Push.Shown(id: "routine", payload: ["k": home, "m": "sealed"]),
      Push.Shown(id: "other", payload: ["k": studio, "murmur": "studio", "href": "/chat/wren/2"]),
      Push.Shown(id: "stray 1", payload: ["k": forgotten, "m": "sealed"]),
      Push.Shown(id: "stray 2", payload: ["k": forgotten, "m": "sealed"]),
      Push.Shown(id: "odd", payload: ["k": "not one of ours"]),
      Push.Shown(id: "bare", payload: [:]),
    ]
    XCTAssertEqual(shown.map { Push.sender(of: $0, among: known) }, [
      .murmur("home"), .murmur("home"), .murmur("studio"), .stranger(key: forgotten), .stranger(key: forgotten), .unknown, .unknown,
    ])

    let here = Push.opening("home", shown: shown, known: known)
    XCTAssertEqual(here.done, ["reply", "routine", "stray 1", "stray 2", "odd", "bare"])
    XCTAssertEqual(here.strangers, [forgotten])
    XCTAssertEqual(Push.opening("studio", shown: shown, known: known).done, ["other", "stray 1", "stray 2", "odd", "bare"])
    // With no Murmur left, there's nobody's news to keep.
    XCTAssertEqual(Push.opening(nil, shown: Array(shown.suffix(4)), known: [:]).done, ["stray 1", "stray 2", "odd", "bare"])
  }

  func testCorruptSubscriptionsFileIsNotWipedAndWriteFailureReturnsNil() throws {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("murmur-push-corrupt-\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: folder) }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let file = folder.appendingPathComponent("subscriptions.json")
    let corrupt = Data("{not valid json".utf8)
    try corrupt.write(to: file)

    let store = Subscriptions(file: file)
    XCTAssertNil(store.subscription(murmur: "m1", key: "k1"))
    XCTAssertEqual(store.forget(murmur: "m1"), [])
    // Not being able to read them isn't having none: no note is a stranger's for that.
    XCTAssertNil(store.all)
    XCTAssertEqual(Subscriptions(file: folder.appendingPathComponent("none.json")).all?.count, 0)
    // Corrupt file must remain intact on disk (never silently wiped).
    XCTAssertEqual(try Data(contentsOf: file), corrupt)

    // When destination path is a directory or in a read-only folder, write fails and subscription(murmur:key:) returns nil.
    let dirAsFile = folder.appendingPathComponent("dir-as-file", isDirectory: true)
    try FileManager.default.createDirectory(at: dirAsFile, withIntermediateDirectories: true)
    let failing = Subscriptions(file: dirAsFile)
    XCTAssertNil(failing.subscription(murmur: "m2", key: "k2"))

    let readOnlyDir = folder.appendingPathComponent("ro", isDirectory: true)
    try FileManager.default.createDirectory(at: readOnlyDir, withIntermediateDirectories: true)
    try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: readOnlyDir.path)
    defer { try? FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: readOnlyDir.path) }
    let readOnlyStore = Subscriptions(file: readOnlyDir.appendingPathComponent("subscriptions.json"))
    XCTAssertNil(readOnlyStore.subscription(murmur: "m3", key: "k3"))
  }

  /// RFC 8291's sending side, as server/web-push.ts does it, for keys made here.
  private static func encrypt(_ payload: Data, shared: Data, sender: P256.KeyAgreement.PublicKey, receiver: P256.KeyAgreement.PublicKey, auth: Data) throws -> Data {
    func hkdf(_ ikm: Data, _ salt: Data, _ info: String, _ extra: Data = Data(), length: Int) -> Data {
      HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: ikm), salt: salt, info: Data(info.utf8) + extra, outputByteCount: length).withUnsafeBytes { Data($0) }
    }
    let salt = Data((0..<16).map { _ in UInt8.random(in: 0...255) })
    let ikm = hkdf(shared, auth, "WebPush: info\0", receiver.x963Representation + sender.x963Representation, length: 32)
    let key = hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", length: 16)
    let nonce = hkdf(ikm, salt, "Content-Encoding: nonce\0", length: 12)
    let sealed = try AES.GCM.seal(payload + [2], using: SymmetricKey(data: key), nonce: AES.GCM.Nonce(data: nonce))
    return salt + [0, 0, 0x10, 0, 65] + sender.x963Representation + sealed.ciphertext + sealed.tag
  }
}
