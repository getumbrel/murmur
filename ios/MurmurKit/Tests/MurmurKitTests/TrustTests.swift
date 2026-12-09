import Network
import Security
import XCTest
@testable import MurmurKit

/// An authority made for the test, and a server certificate it issued, the way each Umbrel makes its own.
struct Authority {
  let certificate: Data
  let pem: String
  let identity: SecIdentity

  /// Nil where openssl isn't to hand, or the system won't take an identity into memory alone (nothing here may touch a keychain).
  static func make(in folder: URL, name: String = "umbrel.local") -> Authority? {
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    func run(_ arguments: String...) -> Bool {
      let process = Process()
      process.executableURL = URL(fileURLWithPath: "/usr/bin/openssl")
      process.arguments = arguments
      process.currentDirectoryURL = folder
      process.standardOutput = FileHandle.nullDevice
      process.standardError = FileHandle.nullDevice
      guard (try? process.run()) != nil else { return false }
      process.waitUntilExit()
      return process.terminationStatus == 0
    }
    try? Data("subjectAltName=DNS:\(name),IP:127.0.0.1\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\n".utf8).write(to: folder.appendingPathComponent("leaf.ext"))
    guard
      run("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/O=Umbrel/CN=Test Local HTTPS CA"),
      run("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "leaf.key", "-out", "leaf.csr", "-subj", "/O=Umbrel/CN=\(name)"),
      run("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "leaf.pem", "-days", "2", "-extfile", "leaf.ext"),
      run("pkcs12", "-export", "-inkey", "leaf.key", "-in", "leaf.pem", "-out", "leaf.p12", "-passout", "pass:test"),
      let pem = try? String(contentsOf: folder.appendingPathComponent("ca.pem"), encoding: .utf8), let certificate = Trust.certificate(pem: pem),
      let p12 = try? Data(contentsOf: folder.appendingPathComponent("leaf.p12"))
    else { return nil }
    guard #available(macOS 15.0, iOS 18.0, *) else { return nil }
    var items: CFArray?
    let options: [CFString: Any] = [kSecImportExportPassphrase: "test", kSecImportToMemoryOnly: true]
    guard SecPKCS12Import(p12 as CFData, options as CFDictionary, &items) == errSecSuccess,
      let first = (items as? [[String: Any]])?.first, let identity = first[kSecImportItemIdentity as String]
    else { return nil }
    return Authority(certificate: certificate, pem: pem, identity: identity as! SecIdentity)
  }
}

final class TrustTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 0.05
    Keeper.pause = 0
  }

  override func tearDown() {
    Trust.port = 80
  }

  func testReadsACertificateOutOfItsPEM() throws {
    XCTAssertNil(Trust.certificate(pem: "nonsense"))
    XCTAssertNil(Trust.certificate(pem: "-----BEGIN CERTIFICATE-----\naGVsbG8=\n-----END CERTIFICATE-----"))
  }

  func testAnUmbrelIsReachedOverItsOwnHTTPSAndNothingElseIsTakenForIt() async throws {
    guard let theirs = Authority.make(in: folder()), let another = Authority.make(in: folder()) else { throw XCTSkip("No test authority could be made here") }
    let umbrel = try Upstairs(identity: theirs.identity)
    umbrel.answer { request in
      request.path == "/manifest.webmanifest"
        ? (200, [.init("Content-Type", "application/manifest+json")], "{\"name\":\"Murmur\"}")
        : (302, [.init("Location", "https://umbrel.local:2000/app-auth?origin=host&app=murmur&path=%2F")], "")
    }
    // Its own page, where it says what its authority is.
    let itself = try Upstairs()
    itself.answer { request in
      request.path == "/trpc/system.localHttpsIdentity"
        ? (200, [.init("Content-Type", "application/json")], String(decoding: try! JSONSerialization.data(withJSONObject: ["result": ["data": ["id": "x", "caCertificate": theirs.pem]]]), as: UTF8.self))
        : (404, [], "")
    }
    Trust.port = itself.port
    let secure = Upstream(secure: true, host: "127.0.0.1", port: umbrel.port)

    // The device's own trust knows nothing of it, so the authority is asked for, and holds.
    let found = await Probe.look(secure, timeout: 3)
    XCTAssertEqual(found, .murmur(Found(upstream: secure, where: .umbrel, signIn: true, anchor: theirs.certificate)))

    // Through the relay, trusting that authority alone.
    let relay = try relay()
    relay.queue.sync { relay.connect(Found(upstream: secure, where: .umbrel, signIn: true, anchor: theirs.certificate)) }
    let page = Page(relay: relay)
    let answer = await page.get("/murmur/session", [.init("Origin", "http://\(page.host)")])
    XCTAssertEqual(answer?.status, 302)
    XCTAssertEqual(umbrel.requests.last?["Origin"], secure.origin)
    XCTAssertEqual(relay.server?.anchor, theirs.certificate)

    // Something else answering at its address, with a certificate from any other authority, is not their Umbrel.
    let asked = umbrel.requests.count
    relay.queue.sync { relay.connect(Found(upstream: secure, where: .umbrel, signIn: true, anchor: another.certificate)) }
    let refused = await page.get("/murmur/session")
    XCTAssertNil(refused)
    XCTAssertEqual(umbrel.requests.count, asked)
    // The app's own page stands in, and knows it's not that nothing answered.
    let screen = await page.open("/")
    XCTAssertEqual(screen?.status, 503)
    let state = await page.get("/__app/api/state")
    XCTAssertEqual(state?.json?["reach"] as? String, "identity-changed")
    // Choosing it again is how the person says the new certificate is theirs: the authority is asked for afresh.
    let again = await page.post("/__app/api/connect", json: ["origin": secure.origin])
    XCTAssertEqual(again?.json?["ok"] as? Bool, true)
    XCTAssertEqual(relay.server?.anchor, theirs.certificate)
    let back = await page.get("/murmur/session")
    XCTAssertEqual(back?.status, 302)
    let mended = await page.get("/__app/api/state")
    XCTAssertTrue(mended?.json?["reach"] is NSNull)

    // And without an authority at all, it's a certificate the device doesn't trust.
    Trust.port = 9
    let untrusted = await Probe.look(secure, timeout: 2)
    XCTAssertEqual(untrusted, .unreachable)
  }

  /// Against an Umbrel on this network, when one is named: `MURMUR_LIVE_UMBREL=umbrel.local swift test --filter Live`.
  /// It signs in to nothing: it only asks what a signed-out phone would.
  func testLiveAnUmbrelOnThisNetworkIsFoundAtItsHTTPS() async throws {
    guard let host = ProcessInfo.processInfo.environment["MURMUR_LIVE_UMBREL"] else { throw XCTSkip("No Umbrel named") }
    let result = await Probe.look(Upstream(secure: false, host: host, port: Address.umbrelPort))
    guard case .murmur(let found) = result else { return XCTFail("\(result)") }
    XCTAssertEqual(found.upstream, Upstream(secure: true, host: host, port: Address.umbrelPort))
    XCTAssertEqual(found.where, .umbrel)
    XCTAssertTrue(found.signIn)
    XCTAssertNotNil(found.anchor)
    // Its sign-in is where umbrelOS sends a signed-out phone, over HTTPS now.
    let relay = try relay()
    relay.queue.sync { relay.connect(found) }
    let screen = await Page(relay: relay).open("/")
    XCTAssertEqual(screen?.status, 302)
    XCTAssertEqual(screen?.head["Location"]?.hasPrefix("https://\(host):2000/app-auth?"), true, screen?.head["Location"] ?? "")
  }
}
