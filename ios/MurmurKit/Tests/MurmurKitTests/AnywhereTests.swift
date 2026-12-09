import Network
import XCTest
@testable import MurmurKit

/// The app's carrier, stood in for by a plain connection to a stand-in Murmur: what the relay does with a way from
/// anywhere is the same whatever carries the bytes.
final class Road: Carrier, @unchecked Sendable {
  let id = String(repeating: "5a", count: 32)
  private let port: UInt16
  private let lock = NSLock()
  private var isShut = false
  private var count = 0

  init(to far: Upstairs) {
    port = far.port
  }

  var shut: Bool {
    get { lock.withLock { isShut } }
    set { lock.withLock { isShut = newValue } }
  }
  var opened: Int { lock.withLock { count } }

  func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried {
    if shut { throw DialError.unreachable }
    lock.withLock { count += 1 }
    let connection = NWConnection(host: "127.0.0.1", port: NWEndpoint.Port(rawValue: port)!, using: .tcp)
    return try await withCheckedThrowingContinuation { continuation in
      var settled = false
      connection.stateUpdateHandler = { state in
        guard !settled else { return }
        switch state {
        case .ready:
          settled = true
          continuation.resume(returning: Lane(connection))
        case .failed, .waiting, .cancelled:
          settled = true
          connection.cancel()
          continuation.resume(throwing: DialError.unreachable)
        default: break
        }
      }
      connection.start(queue: DispatchQueue(label: "test.road"))
    }
  }
}

final class Lane: Carried, @unchecked Sendable {
  private let connection: NWConnection

  init(_ connection: NWConnection) {
    self.connection = connection
  }

  func read() async throws -> Data {
    await withCheckedContinuation { continuation in
      connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { data, _, _, _ in continuation.resume(returning: data ?? Data()) }
    }
  }

  func write(_ data: Data) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      connection.send(content: data, completion: .contentProcessed { error in
        if let error { continuation.resume(throwing: error) } else { continuation.resume() }
      })
    }
  }

  func finish() async {
    connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .idempotent)
  }

  func cancel() {
    connection.cancel()
  }
}

final class AnywhereTests: XCTestCase {
  private let id = String(repeating: "c3", count: 32)

  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 60
    Relay.homePatience = 0.4
    Relay.homeAgain = 0
  }

  override func tearDown() {
    Relay.keepAfter = 2
    Relay.homePatience = 1.5
    Relay.homeAgain = 20
  }

  /// A Murmur at home that also says how it's reached from anywhere, and the same Murmur as that way reaches it.
  private func murmur() throws -> (home: Upstairs, far: Upstairs, relay: Relay, road: Road) {
    let home = try Upstairs()
    let far = try Upstairs()
    home.answer { _ in (200, [], "home") }
    far.answer { _ in (200, [], "far") }
    let relay = try relay()
    let road = Road(to: far)
    relay.carrier = road
    relay.queue.sync {
      relay.connect(Found(upstream: home.upstream, where: .network, signIn: false, remote: Remote(id: id, relay: "https://relay.example", port: 3000)))
    }
    return (home, far, relay, road)
  }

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

  private func code(version: UInt8 = 1) -> String {
    base32([version] + [UInt8](repeating: 0xc3, count: 32) + (0..<10).map { UInt8($0) })
  }

  func testACodeIsReadAsWrittenOrNotAtAll() {
    let text = code()
    XCTAssertEqual(text.count, 69)
    for written in [text, "murmur://anywhere/\(text)", "  MURMUR://anywhere/\(text.uppercased())\n"] {
      let code = Code(written)
      XCTAssertEqual(code?.remote.id, id, written)
      XCTAssertEqual(code?.text, text)
      XCTAssertNil(code?.remote.relay)
    }
    XCTAssertEqual(Code("murmur://anywhere/\(text)?r=https%3A%2F%2Frelay.example%2F")?.remote.relay, "https://relay.example/")
    // A hint that isn't a relay's address is no hint.
    XCTAssertNil(Code("murmur://anywhere/\(text)?r=javascript%3Aalert(1)")?.remote.relay)

    XCTAssertNil(Code(code(version: 2)))
    XCTAssertNil(Code(String(text.dropLast())))
    XCTAssertNil(Code(text + "a"))
    XCTAssertNil(Code(text.replacingOccurrences(of: "a", with: "1")))
    XCTAssertNil(Code("umbrel.local"))
    XCTAssertNil(Code("192.168.1.20:3000"))
    XCTAssertNil(Code(""))
  }

  func testHomeIsTheWayWhileItAnswers() async throws {
    let (home, far, relay, road) = try murmur()
    let page = Page(relay: relay)
    let answer = await page.get("/murmur/session", [.init("Origin", "http://\(page.host)")])
    XCTAssertEqual(answer.map { String(decoding: $0.body, as: UTF8.self) }, "home")
    XCTAssertEqual(home.requests.last?["Host"], home.upstream.authority)
    XCTAssertEqual(road.opened, 0)
    XCTAssertTrue(far.requests.isEmpty)
  }

  func testAwayFromHomeTheOtherWayTakesOverAndHomeTakesItBack() async throws {
    let (home, far, relay, road) = try murmur()
    let page = Page(relay: relay)
    let port = home.port
    home.stop()

    let away = await page.send(page.head("POST", "/murmur/login", [.init("Origin", "http://\(page.host)"), .init("Cookie", "murmur_session=1.x")]), body: Data("{}".utf8))
    XCTAssertEqual(away.map { String(decoding: $0.body, as: UTF8.self) }, "far")
    // Reached this way, Murmur is named as it knows itself: its own port on its own machine.
    let seen = try XCTUnwrap(far.requests.last)
    XCTAssertEqual(seen["Host"], "localhost:3000")
    XCTAssertEqual(seen["Origin"], "http://localhost:3000")
    XCTAssertEqual(seen["Cookie"], "murmur_session=1.x")
    XCTAssertEqual(far.bodies.last, Data("{}".utf8))

    // It stays the way, with no more waiting on home.
    let before = Date()
    let again = await page.get("/murmur/session")
    XCTAssertEqual(again.map { String(decoding: $0.body, as: UTF8.self) }, "far")
    XCTAssertLessThan(Date().timeIntervalSince(before), 0.3)
    XCTAssertFalse(relay.hopeless)

    // Back in the door: home is asked quietly, and the next thing goes there.
    let back = try Upstairs(port: port)
    back.answer { _ in (200, [], "home") }
    await eventually("home takes it back") {
      let answer = await page.get("/murmur/session")
      return answer.map { String(decoding: $0.body, as: UTF8.self) } == "home"
    }
    let opened = road.opened
    _ = await page.get("/murmur/session")
    XCTAssertEqual(road.opened, opened)
  }

  func testTheSignInHeldForHomeStaysAtHome() async throws {
    let (home, far, relay, _) = try murmur()
    let page = Page(relay: relay)
    relay.adopt(cookies: ["UMBREL_APP_SESSION": "held"])
    await eventually("the sign-in is held") { relay.server?.cookies["UMBREL_APP_SESSION"] == "held" }

    _ = await page.get("/murmur/session", [.init("Cookie", "murmur_session=1.x")])
    XCTAssertEqual(home.requests.last?["Cookie"], "murmur_session=1.x; UMBREL_APP_SESSION=held")
    // From anywhere nothing sits in front of Murmur: what was held for that isn't handed to it.
    home.stop()
    _ = await page.get("/murmur/session", [.init("Cookie", "murmur_session=1.x")])
    XCTAssertEqual(far.requests.last?["Cookie"], "murmur_session=1.x")
  }

  func testSomethingElseAtHomesAddressIsHomeOutOfReach() async throws {
    let (home, far, relay, _) = try murmur()
    // Home is known by its own certificate, and what answers there now has none: a friend's network, not theirs.
    relay.queue.sync {
      relay.connect(Found(upstream: Upstream(secure: true, host: "127.0.0.1", port: home.port), where: .umbrel, signIn: false, anchor: Data([1, 2, 3]),
        remote: Remote(id: id, relay: nil, port: 3000)))
    }
    let answer = await Page(relay: relay).get("/murmur/session")
    XCTAssertEqual(answer.map { String(decoding: $0.body, as: UTF8.self) }, "far")
    XCTAssertEqual(far.requests.last?["Host"], "localhost:3000")
  }

  func testWithNoWayAtAllItIsAwayAsItAlwaysWas() async throws {
    let (home, _, relay, road) = try murmur()
    home.stop()
    road.shut = true
    let answer = await Page(relay: relay).get("/murmur/session")
    XCTAssertNil(answer)
  }

  func testAtHomeItLearnsTheWayFromAnywhereAndSaysItIsOneToLetIn() async throws {
    let home = try Upstairs()
    let far = try Upstairs()
    home.answer { request in
      guard request.target == "/murmur/anywhere/phones" else { return (200, [.init("Content-Type", "text/html")], "<html>") }
      return (200, [.init("Content-Type", "application/json")], #"{"available":true,"on":true,"id":"\#(String(repeating: "c3", count: 32))","relay":"https://relay.example/","port":18793,"phones":[]}"#)
    }
    let relay = try relay(to: home)
    let road = Road(to: far)
    relay.carrier = road
    relay.adopt(cookies: ["UMBREL_APP_SESSION": "gate"])

    _ = await Page(relay: relay).open("/", [.init("Cookie", "murmur_session=1.x")])
    await eventually("the way from anywhere is kept") { relay.server?.remote != nil }
    XCTAssertEqual(relay.server?.remote, Remote(id: id, relay: "https://relay.example/", port: 18793))

    let asked = try XCTUnwrap(home.requests.first { $0.target == "/murmur/anywhere/phones" })
    XCTAssertEqual(asked.method, "POST")
    XCTAssertEqual(asked["Origin"], home.upstream.origin)
    // Signed in as the page is: past what sits in front of Murmur, and past Murmur's own password.
    XCTAssertEqual(asked["Cookie"], "UMBREL_APP_SESSION=gate; murmur_session=1.x")
    let index = try XCTUnwrap(home.requests.firstIndex { $0.target == "/murmur/anywhere/phones" })
    let body = try XCTUnwrap(JSONSerialization.jsonObject(with: home.bodies[index]) as? [String: String])
    XCTAssertEqual(body, ["id": road.id, "name": "iPhone"])
  }

  func testAMurmurThatSaysNothingOfAnywhereIsLeftAsItIs() async throws {
    let home = try Upstairs()
    home.answer { request in
      request.target == "/murmur/anywhere/phones" ? (404, [], "Not found") : (200, [.init("Content-Type", "text/html")], "<html>")
    }
    let relay = try relay(to: home)
    relay.carrier = Road(to: home)
    _ = await Page(relay: relay).open("/")
    await eventually("it was asked") { home.requests.contains { $0.target == "/murmur/anywhere/phones" } }
    try await Task.sleep(nanoseconds: 100_000_000)
    XCTAssertNil(relay.server?.remote)
  }

  func testACodeLeadsToAMurmurWithNoAddressOnAnyNetwork() async throws {
    let far = try Upstairs()
    far.answer { request in
      request.target == "/murmur/anywhere/pair"
        ? (200, [.init("Content-Type", "application/json")], #"{"ok":true,"port":3000}"#)
        : (200, [], "far")
    }
    let relay = try relay(shell: nil)
    let road = Road(to: far)
    relay.carrier = road
    let page = Page(relay: relay)
    let text = code()

    let probed = await page.post("/__app/api/probe", json: ["address": "murmur://anywhere/\(text)"])
    XCTAssertEqual(probed?.status, 200)
    let found = try XCTUnwrap(probed?.json?["found"] as? [String: Any])
    XCTAssertEqual(found["where"] as? String, "anywhere")
    let origin = try XCTUnwrap(found["origin"] as? String)
    let pair = try XCTUnwrap(far.requests.first)
    XCTAssertEqual(pair.startLine, "POST /murmur/anywhere/pair HTTP/1.1")
    XCTAssertEqual(try JSONSerialization.jsonObject(with: far.bodies[0]) as? [String: String], ["code": text, "name": "iPhone"])
    // Nothing is this device's Murmur until the person opens it.
    XCTAssertNil(relay.server)

    let connected = await page.post("/__app/api/connect", json: ["origin": origin])
    XCTAssertEqual(connected?.status, 200)
    XCTAssertEqual(relay.server?.where, .anywhere)
    XCTAssertEqual(relay.server?.remote, Remote(id: id, port: 3000))

    let answer = await page.get("/murmur/session")
    XCTAssertEqual(answer.map { String(decoding: $0.body, as: UTF8.self) }, "far")
    XCTAssertEqual(far.requests.last?["Host"], "localhost:3000")
    let state = await page.get("/__app/api/state")
    XCTAssertEqual((state?.json?["server"] as? [String: Any])?["anywhere"] as? Bool, true)
  }

  func testACodeAMurmurWontTakeSaysSo() async throws {
    let far = try Upstairs()
    far.answer { _ in (403, [.init("Content-Type", "application/json")], #"{"error":"code"}"#) }
    let relay = try relay()
    let road = Road(to: far)
    relay.carrier = road
    let page = Page(relay: relay)

    let refused = await page.post("/__app/api/probe", json: ["address": code()])
    XCTAssertEqual(refused?.status, 422)
    XCTAssertEqual(refused?.json?["error"] as? String, "code")

    road.shut = true
    let silent = await page.post("/__app/api/probe", json: ["address": code()])
    XCTAssertEqual(silent?.json?["error"] as? String, "unreachable")
    XCTAssertNil(relay.server)
  }
}
