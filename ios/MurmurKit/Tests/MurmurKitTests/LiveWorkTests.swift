import XCTest
@testable import MurmurKit

final class LiveWorkTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    // (Keeping the app is another test's business: nothing dials a stand-in after its test is over.)
    Relay.keepAfter = 60
  }

  override func tearDown() {
    Relay.keepAfter = 2
  }

  private func standIn() throws -> Upstairs {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    return upstairs
  }

  // The forwarder's two payloads, exactly as push/README.md ("A Live Activity") and push/apns.test.ts have them. iOS decodes
  // `content-state` into the activity's ContentState itself, so if WorkState didn't decode these, nothing would move.
  private let update = #"{ "aps": { "timestamp": 1796734295, "event": "update", "content-state": { "state": "asking" }, "stale-date": 1796735195 } }"#
  private let end = #"{ "aps": { "timestamp": 1796734295, "event": "end", "content-state": { "state": "done" }, "dismissal-date": 1796735195 } }"#

  func testTheNewestQuestionComesFirstThenWaitingThenWorkingThenDone() {
    func card(_ state: WorkState.State, _ seconds: Double) -> WorkState {
      var next = WorkState(state)
      next.since = Date(timeIntervalSince1970: seconds)
      return next
    }
    let order = [card(.asking, 1_800_000_200), card(.asking, 1_800_000_100), card(.waiting, 1_800_000_300),
      card(.waiting, 1_800_000_000), card(.working, 1_800_000_400), card(.done, 1_800_000_500), card(.gone, 1_800_000_600)]
    XCTAssertEqual(order.map(\.relevance), order.map(\.relevance).sorted(by: >))
    XCTAssertGreaterThan(WorkState(.asking).relevance, card(.waiting, 1_800_000_900).relevance)
    let later = Date(timeIntervalSince1970: 1_800_000_700)
    XCTAssertGreaterThan(WorkState(.asking).relevance(since: later), card(.asking, 1_800_000_200).relevance)
  }

  func testDecodesTheForwardersTwoPayloadsAsIOSWould() throws {
    let asking = try XCTUnwrap(LiveUpdate(payload: Data(update.utf8)))
    XCTAssertEqual(asking.event, .update)
    XCTAssertEqual(asking.content, WorkState(.asking))
    XCTAssertEqual(asking.timestamp, Date(timeIntervalSince1970: 1_796_734_295))
    XCTAssertEqual(asking.staleDate, Date(timeIntervalSince1970: 1_796_735_195))
    XCTAssertNil(asking.dismissalDate)

    let done = try XCTUnwrap(LiveUpdate(payload: Data(end.utf8)))
    XCTAssertEqual(done.event, .end)
    XCTAssertEqual(done.content, WorkState(.done))
    XCTAssertEqual(done.dismissalDate, Date(timeIntervalSince1970: 1_796_735_195))
    XCTAssertNil(done.staleDate)

    // The content state alone, with the decoder iOS uses for an ActivityAttributes' ContentState (a plain JSONDecoder).
    let plain = JSONDecoder()
    for word in ["working", "asking", "done"] {
      XCTAssertEqual(try plain.decode(WorkState.self, from: Data(#"{"state":"\#(word)"}"#.utf8)).state.rawValue, word)
    }
  }

  func testEncodesAsTheForwarderWritesItAndRefusesAnythingElse() throws {
    // What the app starts an activity with is the same shape the pushes carry.
    let encoder = JSONEncoder()
    encoder.outputFormatting = .sortedKeys
    XCTAssertEqual(String(decoding: try encoder.encode(WorkState(.working)), as: UTF8.self), #"{"state":"working"}"#)
    for wrong in [#"{"state":"Scout is working"}"#, #"{"phase":"working"}"#, #""working""#, #"{}"#] {
      XCTAssertThrowsError(try JSONDecoder().decode(WorkState.self, from: Data(wrong.utf8)), wrong)
    }
    XCTAssertNil(LiveUpdate(payload: Data(#"{"aps":{"event":"start","content-state":{"state":"working"}}}"#.utf8)))
    XCTAssertNil(LiveUpdate(payload: Data(#"{"aps":{"event":"update","content-state":{"state":"sleeping"}}}"#.utf8)))
    XCTAssertNil(LiveUpdate(payload: Data(#"{"alert":"hi"}"#.utf8)))
  }

  func testAnActivitysAddressIsTheForwardersDoorWithItsToken() {
    XCTAssertEqual(LiveWork.address(forwarder: "https://push.example", token: Data([0x0a, 0xff, 0x10])), "https://push.example/apns-live/0aff10")
    XCTAssertEqual(LiveWork.address(forwarder: "https://push.example///", token: Data([0x0a, 0xff, 0x10])), "https://push.example/apns-live/0aff10")
  }

  func testRejectsJSONBooleansInDateFields() throws {
    let payload = #"{ "aps": { "timestamp": true, "stale-date": false, "dismissal-date": true, "event": "update", "content-state": { "state": "working" } } }"#
    let update = try XCTUnwrap(LiveUpdate(payload: Data(payload.utf8)))
    XCTAssertNil(update.timestamp)
    XCTAssertNil(update.staleDate)
    XCTAssertNil(update.dismissalDate)
  }

  func testActivityForSpecificServerTargetsOnlyThatServerAndIsolatesCookies() async throws {
    let a = try standIn()
    let b = try standIn()
    let ok: (HTTPHead) -> (Int, [HTTPHead.Header], String) = { _ in (200, [.init("Content-Type", "application/json")], #"{"ok":true}"#) }
    a.answer(ok)
    b.answer(ok)
    let idA = String(repeating: "a1", count: 32)
    let idB = String(repeating: "b2", count: 32)
    let relay = try relay()
    relay.direct.place(idA, at: a.upstream)
    relay.direct.place(idB, at: b.upstream)
    relay.queue.sync {
      relay.open(Server(remote: Remote(id: idA, port: a.port)))
      relay.open(Server(remote: Remote(id: idB, port: b.port)))
    }
    // Current server is B; open a page on B with B's session cookie.
    _ = await Page(relay: relay).open("/", [.init("Cookie", "murmur_session=secret-b")])

    let body = Data(#"{"address":"https://push.example/apns-live/aa"}"#.utf8)
    // Targeting A explicitly sends ONLY to A and MUST NOT send B's cookies.
    let statusA = await relay.activity(method: "DELETE", body: body, for: idA)
    XCTAssertEqual(statusA, 200)
    XCTAssertEqual(a.requests.count, 1)
    XCTAssertEqual(a.requests.first?.method, "DELETE")
    XCTAssertNil(a.requests.first?["Cookie"])
    XCTAssertFalse(b.requests.contains { $0.method == "DELETE" })

    // Targeting an unknown server returns 0 without dialing anything.
    let unknown = await relay.activity(method: "DELETE", body: body, for: String(repeating: "ff", count: 32))
    XCTAssertEqual(unknown, 0)
  }

  func testTellsMurmurWhereAnActivityIsSignedInAsThePageIs() async throws {
    let home = try standIn()
    home.answer { request in
      request.target == LiveWork.route ? (200, [.init("Content-Type", "application/json")], #"{"ok":true}"#) : (200, [.init("Content-Type", "text/html")], "<html>")
    }
    let relay = try relay(to: home)
    // The page opens a screen, signed in to Murmur itself: what the app asks next goes as the page did.
    _ = await Page(relay: relay).open("/", [.init("Cookie", "murmur_session=1.x")])

    let address = "https://push.example/apns-live/" + String(repeating: "ab", count: 32)
    let posted = await relay.activity("POST", address: address, tag: "murmur:chat:20261208_201500_9f1c2a", hermes: "k3f9")
    XCTAssertEqual(posted, 200)
    let asked = try XCTUnwrap(home.requests.last)
    XCTAssertEqual(asked.startLine, "POST /murmur/notifications/activities HTTP/1.1")
    // Named as Murmur knows itself, and signed in as the page is.
    XCTAssertEqual(asked["Host"], "localhost:\(home.port)")
    XCTAssertEqual(asked["Origin"], "http://localhost:\(home.port)")
    XCTAssertEqual(asked["Content-Type"], "application/json")
    XCTAssertEqual(asked["Cookie"], "murmur_session=1.x")
    XCTAssertEqual(
      try JSONSerialization.jsonObject(with: try XCTUnwrap(home.bodies.last)) as? [String: String],
      ["address": address, "tag": "murmur:chat:20261208_201500_9f1c2a", "hermes": "k3f9"])

    // Gone from the phone: only the address goes.
    let deleted = await relay.activity("DELETE", address: address, tag: "ignored")
    XCTAssertEqual(deleted, 200)
    XCTAssertEqual(home.requests.last?.startLine, "DELETE /murmur/notifications/activities HTTP/1.1")
    XCTAssertEqual(home.requests.last?["Cookie"], "murmur_session=1.x")
    XCTAssertEqual(try JSONSerialization.jsonObject(with: try XCTUnwrap(home.bodies.last)) as? [String: String], ["address": address])
    // A Murmur that's there but says no is told as it said; anything but the two methods isn't sent at all.
    home.answer { _ in (403, [], "Forbidden") }
    let refused = await relay.activity("POST", address: address, tag: "murmur:chat:x")
    XCTAssertEqual(refused, 403)
    let count = home.requests.count
    let other = await relay.activity("PUT", address: address)
    XCTAssertNil(other)
    XCTAssertEqual(home.requests.count, count)
  }

  func testWithNoMurmurThereIsNoOneToTell() async throws {
    let relay = try relay()
    let none = await relay.activity("POST", address: "https://push.example/apns-live/00", tag: "murmur:chat:c1")
    XCTAssertNil(none)
  }
}
