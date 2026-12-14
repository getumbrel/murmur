import XCTest
@testable import MurmurKit

final class LiveDetailTests: XCTestCase {
  private let ask = LiveAsk(key: "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480", words: "ls -a", answers: ["once", "deny"])
  private let now = Date(timeIntervalSince1970: 1_800_000_000)

  func testServerVectorsThroughThePushDecoder() throws {
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<5 { root.deleteLastPathComponent() }
    let data = try Data(contentsOf: root.appendingPathComponent("shared/live-seal-vectors.json"))
    let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    let key = try XCTUnwrap(Data(base64url: try XCTUnwrap(json["key"] as? String)))
    for group in ["vectors", "mustFail"] {
      let rows = try XCTUnwrap(json[group] as? [[String: Any]])
      XCTAssertEqual(rows.count, group == "vectors" ? 4 : 2)
      for row in rows {
        let aps: [String: Any] = ["event": "update", "content-state": row]
        let state = try XCTUnwrap(LiveUpdate(payload: JSONSerialization.data(withJSONObject: ["aps": aps]))).content
        XCTAssertNil(state.detail(key: nil))
        XCTAssertNil(state.detail(key: Data(repeating: 0, count: 32)))
        if group == "mustFail" {
          XCTAssertNil(state.detail(key: key))
        } else {
          let detail = try JSONDecoder().decode(LiveDetail.self, from: JSONSerialization.data(withJSONObject: try XCTUnwrap(row["detail"])))
          XCTAssertEqual(state.detail(key: key), detail)
        }
      }
    }
  }

  func testKeysSurviveRestartAndStayApart() throws {
    let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: path) }
    let keys = LiveKeys(folder: path)
    XCTAssertNil(keys.read("a"))
    let key = try XCTUnwrap(keys.registration("a"))
    XCTAssertEqual(keys.read("a")?.count, 32)
    XCTAssertEqual(LiveKeys(folder: path).registration("a"), key)
    XCTAssertNotEqual(keys.registration("b"), key)
    keys.forget("a")
    XCTAssertNil(keys.read("a"))
    XCTAssertNotNil(keys.read("b"))
  }

  func testPageWordsAndMilliseconds() throws {
    let object = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ask))
    let question = try XCTUnwrap(WorkState(page: ["state": "asking", "ask": object]))
    XCTAssertEqual(question.detail(key: nil)?.ask, ask)
    let work = try XCTUnwrap(WorkState(page: ["state": "working", "doing": "Searching", "ask": object]))
    XCTAssertEqual(work.detail(key: nil), LiveDetail(doing: "Searching"))
    let ms: Int64 = 1_800_000_001_799
    let wait = try XCTUnwrap(WorkState(page: ["state": "waiting", "until": ms, "tryNow": false]))
    XCTAssertEqual(wait.deadline, Date(timeIntervalSince1970: 1_800_000_001.799))
    XCTAssertNil(wait.waitReceipt)
    XCTAssertEqual(wait.until, 1_800_000_001)
    XCTAssertNil(wait.detail(key: nil)?.wait)
    XCTAssertNil(WorkState(page: ["state": "waiting", "until": ms])?.waitReceipt)
    let withdrawn = try XCTUnwrap(WorkState(page: ["state": "gone", "until": ms, "ask": object]))
    XCTAssertEqual(withdrawn, WorkState(.gone))
    XCTAssertFalse(withdrawn.mayStart(at: now, since: now.addingTimeInterval(-60)))
    for word in ["waiting", "done", "unknown"] {
      XCTAssertNil(WorkState(page: ["state": word, "until": true]))
    }
  }

  func testWaitDatesAndDisappearance() throws {
    let data = Data(#"{"aps":{"event":"update","content-state":{"state":"waiting","until":1800028800}}}"#.utf8)
    var wait = try XCTUnwrap(LiveUpdate(payload: data)).content
    XCTAssertEqual(wait.deadline, now.addingTimeInterval(28800))
    XCTAssertTrue(wait.mayStart(at: now, since: now))
    XCTAssertFalse(wait.mayStart(at: now.addingTimeInterval(-1), since: now))
    XCTAssertFalse(wait.mayStart(at: now.addingTimeInterval(28800), since: now))
    XCTAssertFalse(WorkState(.working).mayStart(at: now, since: now))
    XCTAssertTrue(WorkState(.working).mayStart(at: now, since: now.addingTimeInterval(-8)))
    wait.rev = 1
    wait.local = LiveDetail(wait: .init(id: "QEFCQ0RFRkdISUpLTE1OTw", now: false))
    let receipt = try XCTUnwrap(wait.waitReceipt)
    XCTAssertFalse(LivePress.now.matches(wait, detail: wait.local, receipt: receipt, now: now))
    XCTAssertTrue(LivePress.cancel.matches(wait, detail: wait.local, receipt: receipt, now: now))
    wait.local = nil
    XCTAssertFalse(LivePress.cancel.matches(wait, detail: wait.local, receipt: receipt, now: now))
    let end = Data(#"{"aps":{"event":"end","content-state":{"state":"gone"}}}"#.utf8)
    XCTAssertEqual(LiveUpdate(payload: end)?.content, WorkState(.gone))
  }

  func testOnlyAnExactOfferedRequestStillOnScreen() throws {
    var state = WorkState(.asking)
    state.since = now.addingTimeInterval(-10)
    state.rev = 1
    state.q = ask.question
    state.local = LiveDetail(ask: ask)
    XCTAssertTrue(LivePress.allow.matches(state, detail: state.local, receipt: ask.receipt, now: now))
    XCTAssertFalse(LivePress.deny.matches(state, detail: state.local, receipt: "another", now: now))
    XCTAssertFalse(LivePress.now.matches(state, detail: state.local, receipt: ask.receipt, now: now))
    for words in ["", " ", "a\nb", "ls\u{202E}txt", "Needs your OK", "…", "ls...", String(repeating: "a", count: 91)] {
      XCTAssertFalse(LiveAsk(key: ask.key, words: words, answers: ask.answers).offersAnswers)
    }
    XCTAssertFalse(LiveAsk(key: ask.key, words: ask.words, answers: nil).offersAnswers)
    XCTAssertFalse(LiveAsk(key: ask.key, words: ask.words, answers: ["always", "deny"]).offersAnswers)
    state.delivery = .telling
    XCTAssertFalse(LivePress.allow.matches(state, detail: state.local, receipt: ask.receipt, now: now))
  }

  func testRelaySendsTheOpaqueKeyAndWaitIdentity() async throws {
    let home = try Upstairs()
    defer { home.stop() }
    let relay = try relay(to: home)
    home.answer { _ in (200, [], #"{"result":"accepted","live":{"state":"working","rev":2}}"#) }
    let tag = "murmur:chat:x"
    let key = Data(repeating: 0x7f, count: 32).base64url
    let posted = await relay.activity("POST", address: "https://push.example/apns-live/01", tag: tag, key: key, for: Self.murmurID)
    XCTAssertEqual(posted, 200)
    let registration = try JSONSerialization.jsonObject(with: try XCTUnwrap(home.bodies.last)) as? [String: Any]
    XCTAssertEqual(registration?["knows"] as? Int, 2)
    XCTAssertEqual(registration?["key"] as? String, key)
    var state = WorkState(.asking)
    state.rev = 1
    state.q = ask.question
    state.local = LiveDetail(ask: ask)
    for action in [LivePress.allow, .deny] {
      let outcome = await relay.press(action, for: Self.murmurID, tag: tag, hermes: "h", state: state, detail: state.local, receipt: ask.receipt, cookies: "")
      XCTAssertEqual(outcome.result, .accepted)
      XCTAssertEqual(outcome.live?.rev, 2)
      let body = try JSONSerialization.jsonObject(with: try XCTUnwrap(home.bodies.last)) as? [String: String]
      XCTAssertEqual(body, ["tag": tag, "hermes": "h", "key": ask.key, "choice": action == .allow ? "once" : "deny"])
    }
    let id = "QEFCQ0RFRkdISUpLTE1OTw"
    var wait = WorkState(.waiting)
    wait.until = Int64(Date().timeIntervalSince1970) + 120
    wait.rev = 1
    wait.local = LiveDetail(wait: .init(id: id))
    for (action, reply, expected) in [(LivePress.now, "accepted", LivePress.Outcome.accepted),
      (.cancel, "cancelled", .accepted), (.cancel, "tooLate", .tooLate), (.cancel, "stale", .stale)] {
      home.answer { _ in (200, [], #"{"result":"\#(reply)"}"#) }
      let count = home.requests.count
      let answer = await relay.press(action, for: Self.murmurID, tag: tag, hermes: "h", state: wait,
        detail: wait.local, receipt: id, cookies: "murmur_session=one")
      XCTAssertEqual(answer.result, expected)
      XCTAssertEqual(home.requests.count, count + 1)
      XCTAssertEqual(home.requests.last?.method, "POST")
      XCTAssertEqual(home.requests.last?.target, "/murmur/ask-again/" + action.rawValue)
      XCTAssertEqual(home.requests.last?["X-Murmur-Hermes"], "h")
      let body = try JSONSerialization.jsonObject(with: try XCTUnwrap(home.bodies.last)) as? [String: String]
      XCTAssertEqual(body, ["chat": "x", "id": id])
    }
    for (status, raw) in [(500, #"{"result":"accepted"}"#), (200, "bad")] {
      home.answer { _ in (status, [], raw) }
      let answer = await relay.press(.now, for: Self.murmurID, tag: tag, hermes: "h", state: wait,
        detail: wait.local, receipt: id, cookies: "")
      XCTAssertNil(answer.live)
      XCTAssertEqual(answer.result, .unreachable)
    }
    let count = home.requests.count
    wait.until = 1
    _ = await relay.press(.cancel, for: Self.murmurID, tag: tag, hermes: "h", state: wait,
      detail: wait.local, receipt: id, cookies: "")
    XCTAssertEqual(home.requests.count, count)
  }
}
