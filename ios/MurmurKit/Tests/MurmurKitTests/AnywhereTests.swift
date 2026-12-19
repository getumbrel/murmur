import Network
import XCTest
@testable import MurmurKit

/// Writes bytes as a code is written: RFC 4648 base32, lowercase, no padding.
private func base32(_ bytes: [UInt8]) -> String {
  let alphabet = Array("abcdefghijklmnopqrstuvwxyz234567")
  var out = ""
  var value = 0
  var bits = 0
  for byte in bytes {
    value = value << 8 | Int(byte)
    bits += 8
    while bits >= 5 {
      bits -= 5
      out.append(alphabet[(value >> bits) & 31])
      value &= (1 << bits) - 1
    }
  }
  if bits > 0 { out.append(alphabet[(value << (5 - bits)) & 31]) }
  return out
}

/// The code a Murmur whose id is `byte` 32 times would show.
private func code(_ byte: UInt8 = 0xc3, version: UInt8 = 1) -> String {
  base32([version] + [UInt8](repeating: byte, count: 32) + (0..<10).map { UInt8($0) })
}

private func id(_ byte: UInt8) -> String { String(repeating: String(format: "%02x", byte), count: 32) }

/// A carrier that counts what it's asked to open: a code that isn't one is never dialed.
private final class Counted: Carrier, @unchecked Sendable {
  let inner = DirectCarrier()
  private let lock = NSLock()
  private var count = 0
  var id: String { inner.id }
  var opened: Int { lock.withLock { count } }

  func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried {
    lock.withLock { count += 1 }
    return try await inner.open(to: remote, timeout: timeout)
  }
}

extension XCTestCase {
  /// A Murmur that takes any code, saying its port and where it's opened, and answers everything else with its name.
  fileprivate func murmur(_ name: String, port: Int = 3000, address: String? = "http://umbrel.local:18793") throws -> Upstairs {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    let taken = try! JSONSerialization.data(withJSONObject: ["ok": true, "port": port, "address": address.map { $0 as Any } ?? NSNull()])
    upstairs.answer { request in
      request.target == "/murmur/anywhere/pair"
        ? (200, [.init("Content-Type", "application/json")], String(decoding: taken, as: UTF8.self))
        : (200, [], name)
    }
    return upstairs
  }
}

final class AnywhereTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    // (Keeping the app is another test's business: nothing dials a stand-in after its test is over.)
    Relay.keepAfter = 60
  }

  override func tearDown() {
    Relay.keepAfter = 2
  }

  func testACodeIsReadAsWrittenOrNotAtAll() {
    let text = code()
    XCTAssertEqual(text.count, 69)
    for written in [text, "murmur://anywhere/\(text)", "  MURMUR://anywhere/\(text.uppercased())\n"] {
      let code = Code(written)
      XCTAssertEqual(code?.remote.id, id(0xc3), written)
      XCTAssertEqual(code?.text, text)
      XCTAssertNil(code?.remote.relay)
    }
    XCTAssertEqual(Code("murmur://anywhere/\(text)?r=https%3A%2F%2Frelay.example%2F")?.remote.relay, "https://relay.example/")
    // A hint that isn't a relay's address is no hint.
    XCTAssertNil(Code("murmur://anywhere/\(text)?r=javascript%3Aalert(1)")?.remote.relay)
    // The compact form: all in capitals, with one of Murmur's own relays by name.
    for (name, url) in [("FRA", Gate.relays[0]), ("NYC", Gate.relays[1]), ("SGP", Gate.relays[2])] {
      let compact = Code("MURMUR://ANYWHERE/\(text.uppercased())/\(name)")
      XCTAssertEqual(compact?.remote.id, id(0xc3))
      XCTAssertEqual(compact?.text, text)
      XCTAssertEqual(compact?.remote.relay, url)
      XCTAssertEqual(Code("murmur://anywhere/\(text)/\(name.lowercased())")?.remote.relay, url)
    }
    XCTAssertEqual(Code("MURMUR://ANYWHERE/\(text.uppercased())")?.text, text)
    XCTAssertNil(Code("MURMUR://ANYWHERE/\(text.uppercased())/XYZ"))
    XCTAssertNil(Code("MURMUR://ANYWHERE/\(text.uppercased())/FRA/"))

    XCTAssertNil(Code(code(version: 2)))
    XCTAssertNil(Code(String(text.dropLast())))
    XCTAssertNil(Code(text + "a"))
    XCTAssertNil(Code(text.replacingOccurrences(of: "a", with: "1")))
    XCTAssertNil(Code("umbrel.local"))
    XCTAssertNil(Code("192.168.1.20:3000"))
    XCTAssertNil(Code(""))
    // Prefix loop stops after stripping one scheme prefix (no double-prefix stripping).
    XCTAssertNil(Code("murmur://anywhere/murmur:anywhere/\(text)"))
  }

  func testRelayHintRejectsPrivateLoopbackAndMalformedURLsAndGateRunsNormalizesHosts() {
    let text = code()
    let rejected = [
      "http://relay.example/",
      "https://user:pass@relay.example/",
      "https://relay.example/path",
      "https://relay.example/?q=1",
      "https://relay.example/#frag",
      "https://127.0.0.1/",
      "https://127.0.0.1:443/",
      "https://127.1/",
      "https://2130706433/",
      "https://0x7f000001/",
      "https://localhost/",
      "https://sub.localhost/",
      "https://0.0.0.0/",
      "https://10.0.0.1/",
      "https://172.16.0.1/",
      "https://192.168.1.1/",
      "https://169.254.169.254/",
      "https://[::1]/",
      "https://[::]/",
      "https://[fe80::1]/",
      "https://[fd00::1]/",
      "https://[::ffff:127.0.0.1]/",
      "https://[::ffff:10.0.0.1]/",
    ]
    for bad in rejected {
      let encoded = bad.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!
      XCTAssertNil(Code("murmur://anywhere/\(text)?r=\(encoded)")?.remote.relay, "should reject relay hint: \(bad)")
    }
    XCTAssertEqual(Code("murmur://anywhere/\(text)?r=https%3A%2F%2Frelay.example%3A8443%2F")?.remote.relay, "https://relay.example:8443/")

    // Gate.runs normalizes case and trailing dot, and returns false for malformed non-nil relays.
    XCTAssertTrue(Gate.runs(nil))
    XCTAssertTrue(Gate.runs("HTTPS://MURMUR-RELAY-FRA.UMBREL.COM./"))
    XCTAssertTrue(Gate.runs("https://Murmur-Relay-NYC.Umbrel.com"))
    XCTAssertFalse(Gate.runs("https://relay.example/"))
    XCTAssertFalse(Gate.runs("not a valid url"))
    XCTAssertFalse(Gate.runs(""))
  }

  func testCustomAppNameIsSentWhenPairing() async throws {
    let far = try murmur("far")
    let custom = Relay(app: .init(platform: "ios", device: "iPhone", name: "Ada's iPhone", version: "1.0"), shell: nil, storage: folder())
    let carrier = DirectCarrier()
    carrier.place(id(0xc3), at: far.upstream)
    custom.carrier = carrier
    try custom.start()
    addTeardownBlock { custom.stop() }

    let paired = await Page(relay: custom).post("/__app/api/pair", json: ["code": code()])
    XCTAssertEqual(paired?.status, 200)
    XCTAssertEqual(try JSONSerialization.jsonObject(with: try XCTUnwrap(far.bodies.first)) as? [String: String], ["code": code(), "name": "Ada's iPhone"])
  }

  func testACodeItsMurmurTakesMakesItThisDevicesOwn() async throws {
    let far = try murmur("far")
    let storage = folder()
    let relay = try relay(storage: storage)
    relay.direct.place(id(0xc3), at: far.upstream)
    let changed = expectation(description: "the app hears of it")
    relay.onServerChange = { server in if server?.id == id(0xc3) { changed.fulfill() } }
    let page = Page(relay: relay)
    let text = code()

    let paired = await page.post("/__app/api/pair", json: ["code": "murmur://anywhere/\(text)?r=https%3A%2F%2Frelay.example"])
    XCTAssertEqual(paired?.status, 200)
    XCTAssertEqual(paired?.json?["ok"] as? Bool, true)
    XCTAssertEqual(paired?.json?["id"] as? String, id(0xc3))
    await fulfillment(of: [changed], timeout: 2)

    // The Murmur is shown the code whole, and told what this device is called.
    let pair = try XCTUnwrap(far.requests.first)
    XCTAssertEqual(pair.startLine, "POST /murmur/anywhere/pair HTTP/1.1")
    XCTAssertEqual(pair["Content-Type"], "application/json")
    XCTAssertEqual(try JSONSerialization.jsonObject(with: far.bodies[0]) as? [String: String], ["code": text, "name": "iPhone"])

    let server = try XCTUnwrap(relay.server)
    XCTAssertEqual(server.remote, Remote(id: id(0xc3), relay: "https://relay.example", port: 3000))
    XCTAssertEqual(server.address, "http://umbrel.local:18793")
    let state = await page.get("/__app/api/state")
    let murmur = try XCTUnwrap(state?.json?["murmur"] as? [String: Any])
    XCTAssertEqual(murmur["id"] as? String, id(0xc3))
    XCTAssertEqual(murmur["name"] as? String, "umbrel.local")
    XCTAssertEqual(murmur["added"] as? Int, Int(server.added.timeIntervalSince1970 * 1000))
    XCTAssertEqual((state?.json?["murmurs"] as? [[String: Any]])?.map { $0["id"] as? String }, [id(0xc3)])

    // Everything after goes there, named as Murmur knows itself.
    let answer = await page.get("/murmur/session")
    XCTAssertEqual(answer?.text, "far")
    XCTAssertEqual(far.requests.last?["Host"], "localhost:3000")

    // It's remembered: a relay started on the same storage opens the same Murmur.
    let again = Relay(app: relay.app, shell: nil, storage: storage)
    let remembered = try XCTUnwrap(again.server)
    XCTAssertEqual(remembered.remote, server.remote)
    XCTAssertEqual(remembered.address, server.address)
    XCTAssertEqual(remembered.added.timeIntervalSince1970, server.added.timeIntervalSince1970, accuracy: 0.001)
    XCTAssertEqual(again.servers.count, 1)
  }

  func testWhereAMurmurSaysItIsOpenedIsItsNameOnlyIfItIsAnAddress() async throws {
    for (said, name) in [("https://murmur.example.com", "murmur.example.com"), ("javascript:alert(1)", nil), ("my umbrel", nil)] as [(String, String?)] {
      let far = try murmur("far", address: said)
      let relay = try relay()
      defer { relay.stop() }
      relay.direct.place(id(0xc3), at: far.upstream)
      let page = Page(relay: relay)
      let paired = await page.post("/__app/api/pair", json: ["code": code()])
      XCTAssertEqual(paired?.status, 200, said)
      XCTAssertEqual(relay.server?.name, name, said)
      let state = await page.get("/__app/api/state")
      XCTAssertEqual((state?.json?["murmur"] as? [String: Any])?["name"] as? String, name, said)
    }
    // And one that says nothing is known all the same.
    let quiet = try murmur("far", address: nil)
    let relay = try relay()
    relay.direct.place(id(0xc3), at: quiet.upstream)
    let paired = await Page(relay: relay).post("/__app/api/pair", json: ["code": code()])
    XCTAssertEqual(paired?.status, 200)
    XCTAssertNil(relay.server?.address)
  }

  func testAGateIsShownTheCodesScrambleBeforeItsMurmurIsCalled() async throws {
    let far = try murmur("far")
    let gate = try Upstairs()
    addTeardownBlock { gate.stop() }
    // The gate's answer is made to wait on nothing of the Murmur's: by then the Murmur has heard nothing.
    var heardFirst = true
    gate.answer { _ in
      heardFirst = far.requests.isEmpty
      return (200, [], "{}")
    }
    let relay = try relay()
    relay.gate = URL(string: gate.upstream.origin)
    relay.direct.place(id(0xc3), at: far.upstream)

    // (In the compact form, all in capitals: it's scrambled from its letters in lowercase all the same.)
    let paired = await Page(relay: relay).post("/__app/api/pair", json: ["code": "MURMUR://ANYWHERE/\(code().uppercased())/FRA"])
    XCTAssertEqual(paired?.status, 200)
    XCTAssertEqual(gate.requests.map(\.startLine), ["POST /claim HTTP/1.1"])
    XCTAssertTrue(heardFirst)
    let shown = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(gate.bodies.first)) as? [String: String])
    // The same scramble Murmur's server leaves the gate's other half of (server/vouch.ts), and never the code.
    XCTAssertEqual(shown, ["murmur": id(0xc3), "phone": relay.direct.id, "proof": "3370fdf94318102a2127a103ff947ccffd52860f856dc575614b068412a0c944"])

    // A code that names somebody else's relay has no gate to tell.
    let other = try self.relay()
    other.gate = URL(string: gate.upstream.origin)
    other.direct.place(id(0xc3), at: far.upstream)
    _ = await Page(relay: other).post("/__app/api/pair", json: ["code": "murmur://anywhere/\(code())?r=https%3A%2F%2Frelay.example"])
    XCTAssertEqual(gate.requests.count, 1)
  }

  func testOnlyAnAbsentNetworkRulesOutPairing() {
    XCTAssertTrue(Relay.noNetwork(.unsatisfied, reason: .notAvailable, interfaces: []))
    XCTAssertTrue(Relay.noNetwork(.unsatisfied, reason: .notAvailable, interfaces: [.loopback]))
    for interface in [NWInterface.InterfaceType.wifi, .wiredEthernet, .cellular, .other] {
      XCTAssertFalse(Relay.noNetwork(.unsatisfied, reason: .notAvailable, interfaces: [interface]))
    }
    XCTAssertFalse(Relay.noNetwork(.unsatisfied, reason: .localNetworkDenied, interfaces: []))
    XCTAssertFalse(Relay.noNetwork(.requiresConnection, reason: .notAvailable, interfaces: []))
    XCTAssertFalse(Relay.noNetwork(.satisfied, reason: .notAvailable, interfaces: []))
  }

  func testAGateThatCantBeReachedHoldsNothingUp() async throws {
    let far = try murmur("far")
    let relay = try relay()
    relay.gate = URL(string: "http://127.0.0.1:1")
    relay.direct.place(id(0xc3), at: far.upstream)
    let paired = await Page(relay: relay).post("/__app/api/pair", json: ["code": code()])
    XCTAssertEqual(paired?.status, 200)
  }

  func testACodeAMurmurWontTakeSaysWhy() async throws {
    let far = try Upstairs()
    addTeardownBlock { far.stop() }
    let relay = try relay()
    relay.direct.place(id(0xc3), at: far.upstream)
    let page = Page(relay: relay)
    let pair = { await page.post("/__app/api/pair", json: ["code": code()]) }

    far.answer { _ in (403, [.init("Content-Type", "application/json")], #"{"error":"code"}"#) }
    let refused = await pair()
    XCTAssertEqual(refused?.status, 422)
    XCTAssertEqual(refused?.json?["error"] as? String, "code")

    // Anything but a code taken, with the port to name it by, is a code that wasn't.
    far.answer { _ in (200, [.init("Content-Type", "application/json")], #"{"ok":true}"#) }
    let portless = await pair()
    XCTAssertEqual(portless?.json?["error"] as? String, "code")

    far.answer { _ in (429, [.init("Content-Type", "application/json")], #"{"error":"busy"}"#) }
    let busy = await pair()
    XCTAssertEqual(busy?.status, 422)
    XCTAssertEqual(busy?.json?["error"] as? String, "busy")

    relay.direct.place(id(0xc3), at: nil)
    let silent = await pair()
    XCTAssertEqual(silent?.status, 422)
    XCTAssertEqual(silent?.json?["error"] as? String, "unreachable")
    XCTAssertNil(relay.server)
    XCTAssertTrue(relay.servers.isEmpty)
  }

  func testWhatIsntACodeIsNeverDialed() async throws {
    let relay = try relay()
    let carrier = Counted()
    relay.carrier = carrier
    let page = Page(relay: relay)
    for typed in ["umbrel.local", "192.168.1.20:3000", code(version: 2), String(code().dropLast()), ""] {
      let answer = await page.post("/__app/api/pair", json: ["code": typed])
      XCTAssertEqual(answer?.status, 422, typed)
      XCTAssertEqual(answer?.json?["error"] as? String, "invalid", typed)
    }
    let missing = await page.post("/__app/api/pair", json: [:])
    XCTAssertEqual(missing?.json?["error"] as? String, "invalid")
    XCTAssertEqual(carrier.opened, 0)
    XCTAssertNil(relay.server)
  }
}

final class MurmursTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 60
  }

  override func tearDown() {
    Relay.keepAfter = 2
  }

  /// A relay that knows two Murmurs, "a" then "b", by their codes. "b" is the one it opens.
  private func two(storage: URL? = nil) async throws -> (a: Upstairs, b: Upstairs, relay: Relay, page: Page) {
    let a = try murmur("a", port: 3001, address: "http://a.local:18793")
    let b = try murmur("b", port: 3002, address: "http://b.local:18793")
    let relay = try relay(storage: storage)
    relay.direct.place(id(0xa1), at: a.upstream)
    relay.direct.place(id(0xb2), at: b.upstream)
    let page = Page(relay: relay)
    let first = await page.post("/__app/api/pair", json: ["code": code(0xa1)])
    XCTAssertEqual(first?.status, 200)
    let second = await page.post("/__app/api/pair", json: ["code": code(0xb2)])
    XCTAssertEqual(second?.status, 200)
    return (a, b, relay, page)
  }

  func testASecondMurmurIsAddedBesideTheFirst() async throws {
    let (a, b, relay, page) = try await two()
    XCTAssertEqual(relay.servers.map(\.id), [id(0xa1), id(0xb2)])
    XCTAssertEqual(relay.server?.id, id(0xb2))
    let state = await page.get("/__app/api/state")
    XCTAssertEqual((state?.json?["murmur"] as? [String: Any])?["name"] as? String, "b.local")
    XCTAssertEqual((state?.json?["murmurs"] as? [[String: Any]])?.map { $0["name"] as? String }, ["a.local", "b.local"])

    let answer = await page.get("/murmur/session")
    XCTAssertEqual(answer?.text, "b")
    XCTAssertEqual(b.requests.last?["Host"], "localhost:3002")
    XCTAssertFalse(a.requests.contains { $0.path == "/murmur/session" })
  }

  func testOpeningAnotherMurmurSendsEverythingThere() async throws {
    let (a, _, relay, page) = try await two()
    let changed = expectation(description: "the app hears of it")
    relay.onServerChange = { server in if server?.id == id(0xa1) { changed.fulfill() } }

    let opened = await page.post("/__app/api/open", json: ["id": id(0xa1)])
    XCTAssertEqual(opened?.json?["ok"] as? Bool, true)
    await fulfillment(of: [changed], timeout: 2)
    XCTAssertEqual(relay.server?.id, id(0xa1))
    let answer = await page.get("/murmur/session")
    XCTAssertEqual(answer?.text, "a")
    XCTAssertEqual(a.requests.last?["Host"], "localhost:3001")

    // One it doesn't know is nothing to open.
    let unknown = await page.post("/__app/api/open", json: ["id": id(0xee)])
    XCTAssertEqual(unknown?.status, 404)
    let none = await page.post("/__app/api/open", json: [:])
    XCTAssertEqual(none?.status, 404)
    XCTAssertEqual(relay.server?.id, id(0xa1))
  }

  func testACodeForAMurmurItKnowsAlreadyIsTheSameMurmur() async throws {
    let (_, _, relay, page) = try await two()
    let added = try XCTUnwrap(relay.servers.first?.added)
    let again = await page.post("/__app/api/pair", json: ["code": code(0xa1)])
    XCTAssertEqual(again?.status, 200)
    XCTAssertEqual(relay.servers.map(\.id), [id(0xa1), id(0xb2)])
    XCTAssertEqual(relay.servers.first?.added, added)
    XCTAssertEqual(relay.server?.id, id(0xa1))
  }

  func testForgettingTheMurmurItOpensOpensAnotherItKnows() async throws {
    let storage = folder()
    let (a, b, relay, page) = try await two(storage: storage)
    // The page has been to "b", signed in to it.
    _ = await page.open("/", [.init("Cookie", "murmur_session=1.x")])
    let forgotten = expectation(description: "the app hears which was forgotten")
    relay.onForgotten = { gone in if gone == id(0xb2) { forgotten.fulfill() } }
    let changed = expectation(description: "the app hears which it opens now")
    relay.onServerChange = { server in if server?.id == id(0xa1) { changed.fulfill() } }

    let forgot = await page.post("/__app/api/forget", json: [:])
    XCTAssertEqual(forgot?.json?["ok"] as? Bool, true)
    await fulfillment(of: [forgotten, changed], timeout: 2)
    XCTAssertEqual(relay.servers.map(\.id), [id(0xa1)])
    XCTAssertEqual(relay.server?.id, id(0xa1))
    let answer = await page.get("/murmur/session")
    XCTAssertEqual(answer?.text, "a")

    // "b" is told this device is no longer one to let in, as the page was signed in to it.
    await eventually("b is told") { b.requests.contains { $0.method == "DELETE" } }
    let told = try XCTUnwrap(b.requests.first { $0.method == "DELETE" })
    XCTAssertEqual(told.startLine, "DELETE /murmur/anywhere/phones/\(relay.direct.id) HTTP/1.1")
    XCTAssertEqual(told["Host"], "localhost:3002")
    XCTAssertEqual(told["Origin"], "http://localhost:3002")
    XCTAssertEqual(told["Cookie"], "murmur_session=1.x")
    XCTAssertFalse(a.requests.contains { $0.method == "DELETE" })

    // It's remembered so.
    let again = Relay(app: relay.app, shell: nil, storage: storage)
    XCTAssertEqual(again.servers.map(\.id), [id(0xa1)])
    XCTAssertEqual(again.server?.id, id(0xa1))
  }

  func testForgettingAnotherMurmurLeavesTheOneItOpens() async throws {
    let (a, b, relay, page) = try await two()
    let forgot = await page.post("/__app/api/forget", json: ["id": id(0xa1)])
    XCTAssertEqual(forgot?.status, 200)
    XCTAssertEqual(relay.servers.map(\.id), [id(0xb2)])
    XCTAssertEqual(relay.server?.id, id(0xb2))
    await eventually("a is told") { a.requests.contains { $0.method == "DELETE" } }
    // (Not as the page is signed in: that was to another Murmur.)
    XCTAssertNil(a.requests.first { $0.method == "DELETE" }?["Cookie"])
    XCTAssertFalse(b.requests.contains { $0.method == "DELETE" })
  }

  func testForgettingAMurmurOutOfReachStillForgetsIt() async throws {
    let (_, _, relay, page) = try await two()
    relay.direct.place(id(0xb2), at: nil)
    let forgot = await page.post("/__app/api/forget", json: [:])
    XCTAssertEqual(forgot?.status, 200)
    XCTAssertEqual(relay.servers.map(\.id), [id(0xa1)])

    let changed = expectation(description: "the app hears there's none left")
    relay.onServerChange = { server in if server == nil { changed.fulfill() } }
    relay.direct.place(id(0xa1), at: nil)
    _ = await page.post("/__app/api/forget", json: [:])
    await fulfillment(of: [changed], timeout: 2)
    XCTAssertNil(relay.server)
    XCTAssertTrue(relay.servers.isEmpty)
    let screen = await page.open("/chat/1")
    XCTAssertEqual(screen?.head["Location"], "/__app/")
  }
}

final class KeptForEachTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 0.05
    Keeper.pause = 0
  }

  override func tearDown() {
    Relay.keepAfter = 2
  }

  /// A Murmur that takes any code and serves a build of the app named for it.
  private func builds(_ name: String, port: Int) throws -> Upstairs {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    upstairs.answer { request in
      switch request.path {
      case "/murmur/anywhere/pair": return (200, [.init("Content-Type", "application/json")], #"{"ok":true,"port":\#(port)}"#)
      case "/murmur/shell.json": return (404, [], "")
      case "/sw.js": return (200, [.init("Content-Type", "text/javascript")], "const SHELL = {\"version\":\"\(name)\",\"files\":[\"/assets/app-1.js\"]}\n")
      case "/assets/app-1.js": return (200, [.init("Content-Type", "text/javascript")], "app(\(name))")
      default: return (200, [.init("Content-Type", "text/html; charset=utf-8")], "<!doctype html>\(name)")
      }
    }
    return upstairs
  }

  func testForgettingAMurmurLetsOnlyItsOwnAppGo() async throws {
    let storage = folder()
    let a = try builds("a", port: 3001)
    let b = try builds("b", port: 3002)
    let relay = try relay(storage: storage)
    relay.direct.place(id(0xa1), at: a.upstream)
    relay.direct.place(id(0xb2), at: b.upstream)
    let page = Page(relay: relay)
    let kept = { (byte: UInt8) in storage.appendingPathComponent("kept/\(id(byte))").path }

    _ = await page.post("/__app/api/pair", json: ["code": code(0xa1)])
    await eventually("a's app is kept") {
      _ = await page.open("/")
      return relay.queue.sync { relay.kept?.version } == "a"
    }
    _ = await page.post("/__app/api/pair", json: ["code": code(0xb2)])
    await eventually("b's app is kept") {
      _ = await page.open("/")
      return relay.queue.sync { relay.kept?.version } == "b"
    }
    XCTAssertTrue(FileManager.default.fileExists(atPath: kept(0xa1)))
    XCTAssertTrue(FileManager.default.fileExists(atPath: kept(0xb2)))

    _ = await page.post("/__app/api/forget", json: ["id": id(0xb2)])
    XCTAssertFalse(FileManager.default.fileExists(atPath: kept(0xb2)))
    XCTAssertTrue(FileManager.default.fileExists(atPath: kept(0xa1)))

    // The one left opens its own kept app when it's away.
    relay.direct.place(id(0xa1), at: nil)
    let screen = await page.open("/chat/1")
    XCTAssertEqual(screen?.text, "<!doctype html>a")
    XCTAssertEqual(screen?.head["Server-Timing"], "murmur-kept")
  }
}

/// A Murmur's Settings › Devices removed this device: the Murmur says so on its next answer, and the app lets it go.
final class RemovedTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 60
  }

  override func tearDown() {
    Relay.keepAfter = 2
  }

  /// What Anywhere answers a device it doesn't know (server/anywhere.ts, `stranger`).
  private static let unknown: (Int, [HTTPHead.Header], String) = (403, [.init("murmur-anywhere", "unknown"), .init("Content-Type", "application/json; charset=utf-8")], #"{"error":"unknown"}"#)

  /// A Murmur that takes any code and answers with its name, until this device is removed from it (`removed`), or it
  /// answers with whatever `instead` says.
  private final class Door: @unchecked Sendable {
    var removed = false
    var instead: ((HTTPHead) -> (Int, [HTTPHead.Header], String)?)?
  }

  private func murmur(_ name: String, port: Int, door: Door) throws -> Upstairs {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    upstairs.answer { request in
      if let given = door.instead?(request) { return given }
      if door.removed { return RemovedTests.unknown }
      if request.target == "/murmur/anywhere/pair" {
        return (200, [.init("Content-Type", "application/json")], #"{"ok":true,"port":\#(port),"address":"http://\#(name).local:18793"}"#)
      }
      return (200, [.init("Content-Type", "text/html")], "<!doctype html>\(name)")
    }
    return upstairs
  }

  /// A relay with the app's own page that knows the Murmurs given, by name, in order: the last is the one it opens.
  private func knowing(_ names: [(String, UInt8)], storage: URL? = nil) async throws -> (relay: Relay, page: Page, doors: [Door], murmurs: [Upstairs]) {
    let relay = try relay(shell: try ownPage(), storage: storage)
    let page = Page(relay: relay)
    var doors: [Door] = []
    var murmurs: [Upstairs] = []
    for (index, (name, byte)) in names.enumerated() {
      let door = Door()
      let upstairs = try murmur(name, port: 3001 + index, door: door)
      relay.direct.place(id(byte), at: upstairs.upstream)
      let paired = await page.post("/__app/api/pair", json: ["code": code(byte)])
      XCTAssertEqual(paired?.status, 200)
      doors.append(door)
      murmurs.append(upstairs)
    }
    return (relay, page, doors, murmurs)
  }

  private func state(_ page: Page) async -> [String: Any] { await page.get("/__app/api/state")?.json ?? [:] }

  func testTheFirstScreenAfterBeingRemovedIsTheAppsOwnPageNeverWhatTheMurmurSaid() async throws {
    let storage = folder()
    let (relay, page, doors, murmurs) = try await knowing([("umbrel", 0xa1)], storage: storage)
    _ = await page.open("/")
    let forgotten = expectation(description: "the app hears it was let go of")
    relay.onForgotten = { gone in if gone == id(0xa1) { forgotten.fulfill() } }
    let changed = expectation(description: "the app hears there's none left")
    relay.onServerChange = { server in if server == nil { changed.fulfill() } }

    doors[0].removed = true
    let screen = await page.open("/")
    XCTAssertEqual(screen?.status, 200)
    XCTAssertEqual(screen?.text, "<!doctype html>own")
    await fulfillment(of: [forgotten, changed], timeout: 2)
    XCTAssertNil(relay.server)
    XCTAssertTrue(relay.servers.isEmpty)

    let said = await state(page)
    XCTAssertTrue(said["murmur"] is NSNull)
    XCTAssertEqual((said["removed"] as? [String: Any])?["name"] as? String, "umbrel.local")
    // Said again on a second look (a reload), until something is opened.
    let seen1 = await state(page)
    XCTAssertEqual((seen1["removed"] as? [String: Any])?["name"] as? String, "umbrel.local")
    // It knows already: it isn't told.
    try await Task.sleep(nanoseconds: 200_000_000)
    XCTAssertFalse(murmurs[0].requests.contains { $0.method == "DELETE" })
    // And it's remembered so.
    XCTAssertTrue(Relay(app: relay.app, shell: nil, storage: storage).servers.isEmpty)
    XCTAssertFalse(FileManager.default.fileExists(atPath: storage.appendingPathComponent("kept/\(id(0xa1))").path))
  }

  func testACallMidUseIsNoAnswerAndTheMurmurIsLetGo() async throws {
    let (relay, page, doors, _) = try await knowing([("umbrel", 0xa1)])
    doors[0].removed = true
    let call = await page.get("/murmur/session")
    XCTAssertNil(call)
    await eventually("it's let go of") { relay.servers.isEmpty }
    let seen2 = await state(page)
    XCTAssertEqual((seen2["removed"] as? [String: Any])?["name"] as? String, "umbrel.local")
    // From then on a screen is where a code goes.
    let seen3 = await page.open("/chat/1")
    XCTAssertEqual(seen3?.head["Location"], "/__app/")
  }

  func testWithAnotherMurmurThatOneOpensAndThePageSaysWhichWasRemovedUntilItIsOpened() async throws {
    let (relay, page, doors, murmurs) = try await knowing([("studio", 0xa1), ("umbrel", 0xb2)])
    XCTAssertEqual(relay.server?.id, id(0xb2))
    doors[1].removed = true
    let screen = await page.open("/")
    XCTAssertEqual(screen?.text, "<!doctype html>own")
    XCTAssertEqual(relay.servers.map(\.id), [id(0xa1)])
    XCTAssertEqual(relay.server?.id, id(0xa1))
    let said = await state(page)
    XCTAssertEqual((said["murmur"] as? [String: Any])?["name"] as? String, "studio.local")
    XCTAssertEqual((said["removed"] as? [String: Any])?["name"] as? String, "umbrel.local")

    let opened = await page.post("/__app/api/open", json: ["id": id(0xa1)])
    XCTAssertEqual(opened?.status, 200)
    let seen4 = await state(page)
    XCTAssertTrue(seen4["removed"] is NSNull)
    let seen5 = await page.open("/")
    XCTAssertEqual(seen5?.text, "<!doctype html>studio")
    XCTAssertFalse(murmurs[1].requests.contains { $0.method == "DELETE" })
  }

  func testAddedAgainWithANewCodeItOpensAsBefore() async throws {
    let (relay, page, doors, _) = try await knowing([("umbrel", 0xa1)])
    doors[0].removed = true
    _ = await page.open("/")
    XCTAssertTrue(relay.servers.isEmpty)
    doors[0].removed = false
    let again = await page.post("/__app/api/pair", json: ["code": code(0xa1)])
    XCTAssertEqual(again?.status, 200)
    let seen6 = await state(page)
    XCTAssertTrue(seen6["removed"] is NSNull)
    let seen7 = await page.open("/")
    XCTAssertEqual(seen7?.text, "<!doctype html>umbrel")
  }

  func testA403OfMurmursOwnIsShownAsItIsAndLetsNothingGo() async throws {
    let (relay, page, doors, _) = try await knowing([("umbrel", 0xa1)])
    // The very words Anywhere says, without its mark: Murmur's own page, or Hermes, saying no.
    doors[0].instead = { _ in (403, [.init("Content-Type", "application/json")], #"{"error":"unknown"}"#) }
    let call = await page.get("/hermes/api/thing")
    XCTAssertEqual(call?.status, 403)
    XCTAssertEqual(call?.text, #"{"error":"unknown"}"#)
    let screen = await page.open("/")
    XCTAssertEqual(screen?.status, 403)
    XCTAssertEqual(relay.servers.map(\.id), [id(0xa1)])
    let seen8 = await state(page)
    XCTAssertTrue(seen8["removed"] is NSNull)
  }

  func testADoorShutAfterWrongCodesIsOutOfReachForNowNeverAPageAndLetsNothingGo() async throws {
    let (relay, page, doors, _) = try await knowing([("umbrel", 0xa1)])
    doors[0].instead = { _ in (429, [.init("murmur-anywhere", "busy"), .init("Content-Type", "application/json")], #"{"error":"busy"}"#) }
    let call = await page.get("/murmur/session")
    XCTAssertNil(call)
    let screen = await page.open("/chat/1")
    XCTAssertEqual(screen?.text, "<!doctype html>own")
    let said = await state(page)
    XCTAssertEqual(said["reach"] as? String, "unreachable")
    XCTAssertTrue(said["removed"] is NSNull)
    XCTAssertEqual(relay.servers.map(\.id), [id(0xa1)])
  }

  func testOnlyAMarked403SaysItsBeenRemoved() {
    let head = { (status: Int, headers: [HTTPHead.Header]) in HTTPHead.response(status, "x", headers) }
    XCTAssertTrue(Relay.isRemoval(head(403, [.init("Murmur-Anywhere", "unknown")])))
    XCTAssertTrue(Relay.isRemoval(head(403, [.init("murmur-anywhere", " Unknown ")])))
    XCTAssertFalse(Relay.isRemoval(head(403, [])))
    XCTAssertFalse(Relay.isRemoval(head(403, [.init("Murmur-Anywhere", "code")])))
    XCTAssertFalse(Relay.isRemoval(head(429, [.init("Murmur-Anywhere", "unknown")])))
    XCTAssertFalse(Relay.isRemoval(head(200, [.init("Murmur-Anywhere", "unknown")])))
  }
}
