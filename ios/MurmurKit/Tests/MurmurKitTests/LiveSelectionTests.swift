import XCTest
@testable import MurmurKit

final class LiveSelectionTests: XCTestCase {
  let now = Date(timeIntervalSince1970: 4321)
  private func asking(_ rev: Int64, _ byte: UInt8 = 1) -> WorkState {
    var offer = WorkState(.asking)
    let ask = LiveAsk(key: Data(repeating: byte, count: 32).base64url, words: "ls -la", answers: ["once", "deny"])
    offer.rev = rev
    offer.q = ask.question
    offer.local = LiveDetail(ask: ask)
    return offer
  }

  func testOnlyTheNumberedSelectionCanAddButtons() throws {
    let a = asking(10)
    var card = LiveSelection(a)
    let receipt = try XCTUnwrap(a.local?.ask?.receipt)
    var refresh = asking(11)
    refresh.local = nil
    card.read(refresh)
    XCTAssertEqual(card.state.local, a.local)
    var replacement = asking(12, 2)
    replacement.local = nil
    card.read(replacement)
    card.read(a)
    XCTAssertNil(card.state.local)
    XCTAssertFalse(card.begin(.allow, receipt: receipt, at: now))
    card.read(asking(12, 2))
    XCTAssertNotNil(card.state.local)
    card.read(asking(12))
    XCTAssertNil(card.state.local)
    card.read(asking(12, 2))
    XCTAssertNil(card.state.local)
    card.read(asking(13))
    var old = a
    old.rev = nil
    card.read(old)
    XCTAssertFalse(card.begin(.deny, receipt: receipt, at: now))
    card.read(asking(14))
    var missing = asking(15)
    missing.q = nil
    card.read(missing)
    XCTAssertFalse(card.begin(.allow, receipt: receipt, at: now))
  }

  func testLatePressCannotUndoPushOrResurrectQuestion() throws {
    let page = asking(2)
    var card = LiveSelection(page)
    let receipt = try XCTUnwrap(page.local?.ask?.receipt)
    XCTAssertTrue(card.begin(.deny, receipt: receipt, at: now))
    XCTAssertNil(card.state.local)
    let decision = try XCTUnwrap(card.pending)
    XCTAssertFalse(card.begin(.allow, receipt: receipt, at: now))
    card.read(page)
    XCTAssertEqual(card.state.delivery, .telling)
    let push = asking(4, 2)
    card.read(push)
    card.finish(decision, reply: .init(result: .unreachable, live: asking(3)), at: now)
    XCTAssertEqual(card.state, push)
    card.read(asking(5))
    XCTAssertNil(card.state.local?.ask?.answers)
    XCTAssertFalse(card.begin(.allow, receipt: receipt, at: now))
    let adopted = LiveSelection(page, settled: card.settled)
    XCTAssertNil(adopted.state.local?.ask?.answers)
  }

  func testDeadlineAndPresentState() throws {
    var state = asking(1)
    state.since = now.addingTimeInterval(-123)
    var card = LiveSelection(state)
    XCTAssertTrue(card.begin(.allow, receipt: try XCTUnwrap(state.local?.ask?.receipt), at: now))
    XCTAssertFalse(card.state.expired(at: now.addingTimeInterval(7.99)))
    XCTAssertTrue(card.state.expired(at: now.addingTimeInterval(8)))
    let live = try XCTUnwrap(WorkState.answer(["state": "working", "rev": 2]))
    card.finish(try XCTUnwrap(card.pending), reply: .init(result: .stale, live: live), at: now)
    XCTAssertEqual(card.state.since, state.since)
    XCTAssertEqual(card.state.state, .working)
    XCTAssertNil(card.state.delivery)
    XCTAssertNil(WorkState.answer(["state": "working", "rev": true]))
  }

  func testOwnersAndEscapedRoutes() {
    let servers = ["abc", "def"]
    XCTAssertTrue(LiveRoute.owns("work", hermes: "abc", servers: servers))
    XCTAssertTrue(LiveRoute.owns("def~work", hermes: "def", servers: servers))
    XCTAssertFalse(LiveRoute.owns("work", hermes: "def", servers: servers))
    XCTAssertFalse(LiveRoute.owns("def~work", hermes: "abc", servers: servers))
    XCTAssertFalse(LiveRoute.owns("work", hermes: "other", servers: servers))
    let tag = "murmur:chat:a b"
    XCTAssertTrue(LiveRoute.matches("/chat/def~work/a%20b", tag: tag, agent: "def~work"))
    for path in ["/chat/work/a%20b", "/chat/def~work/a+b", "/chat/def~work/a%20b?x", "/chat/def~work/b"] {
      XCTAssertFalse(LiveRoute.matches(path, tag: tag, agent: "def~work"))
    }
  }

  func testRevokedOwnerCannotWriteToEitherServer() async throws {
    let a = try Upstairs(), b = try Upstairs()
    defer { a.stop(); b.stop() }
    let relay = try relay(to: a)
    let id = String(repeating: "b2", count: 32)
    relay.direct.place(id, at: b.upstream)
    relay.queue.sync { relay.open(Server(remote: Remote(id: id, port: b.port))) }
    let first = relay.generation(Self.murmurID)
    let second = relay.generation(id)
    let state = asking(1)
    let receipt = try XCTUnwrap(state.local?.ask?.receipt)
    b.answer { _ in (200, [], #"{"result":"accepted"}"#) }
    relay.revoke(Self.murmurID)
    for (target, generation) in [(Self.murmurID, first), (id, first), (id, second)] {
      _ = await relay.press(.deny, for: target, tag: "murmur:chat:x", hermes: "h", state: state, detail: state.local,
        receipt: receipt, cookies: "murmur_session=test", generation: generation)
    }
    XCTAssertTrue(a.requests.isEmpty)
    XCTAssertEqual(b.requests.count, 1)
    XCTAssertEqual(b.requests.first?["Cookie"], "murmur_session=test")
  }

  func testCookieTimeoutInvalidatesEvenQueuedRegistrations() async throws {
    let home = try Upstairs()
    defer { home.stop() }
    let relay = try relay(to: home)
    let generation = relay.generation(Self.murmurID)
    relay.pauseCards(Self.murmurID)
    let result = await relay.activity("POST", address: "https://push.example/apns-live/01",
      tag: "murmur:chat:x", hermes: "h", cookies: "murmur_session=old", generation: generation, for: Self.murmurID)
    XCTAssertNil(result)
    XCTAssertTrue(home.requests.isEmpty)
  }

  func testResultsBelongToOneAttemptAndOneStart() {
    for action in ["end", "mute", "unmute", "allow", "deny"] {
      let attempt = LiveAttempt(action: action, key: action == "allow" ? "k" : nil, since: 1234567, deadline: now)
      let reply = attempt.detail
      let early = now.addingTimeInterval(-1)
      XCTAssertTrue(attempt.matches(reply, at: early))
      XCTAssertFalse(attempt.matches(reply, at: now))
      for field in ["action", "attempt", "since", "key"] {
        var other = reply
        other[field] = "different"
        XCTAssertFalse(attempt.matches(other, at: early))
      }
    }
  }

  // ActivityKit targets aren't built by SwiftPM. Check the declarations shared by the two iOS targets.
  func testIntentPolicies() throws {
    let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../Shared")
    let shortcut = try String(contentsOf: folder.appendingPathComponent("../Murmur/CallShortcut.swift"), encoding: .utf8)
    XCTAssertTrue(shortcut.contains("static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication"))
    XCTAssertTrue(shortcut.contains("static let openAppWhenRun = true"))
    XCTAssertTrue(shortcut.contains("static var supportedModes: IntentModes { .foreground }"))
    for (name, policy) in [("MuteCallIntent", "alwaysAllowed"), ("EndCallIntent", "alwaysAllowed"),
      ("UnmuteCallIntent", "requiresLocalDeviceAuthentication"), ("AnswerIntent", "requiresLocalDeviceAuthentication")] {
      let source = try String(contentsOf: folder.appendingPathComponent(name == "AnswerIntent" ? "AnswerIntent.swift" : "CallActivity.swift"), encoding: .utf8)
      let body = try XCTUnwrap(source.components(separatedBy: "struct \(name): LiveActivityIntent {").dropFirst().first)
      XCTAssertTrue(body.components(separatedBy: "\n}")[0].contains("static let authenticationPolicy: IntentAuthenticationPolicy = .\(policy)"))
    }
  }

  func testWholeCommandAtBothEdges() {
    let key = "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480"
    func ask(_ words: String, _ token: String = key) -> LiveAsk {
      LiveAsk(key: token, words: words, answers: ["once", "deny"])
    }
    let forty = String(repeating: "a", count: 40)
    let words = "command " + forty + " " + forty + "!"
    XCTAssertEqual(words.count, 90)
    XCTAssertFalse(ask(words).offersAnswers)
    let edge = "commands " + forty + " " + forty
    XCTAssertEqual(edge.count, 90)
    XCTAssertTrue(ask(edge).offersAnswers)
    XCTAssertEqual(ask(edge).question, "xgAqDuzF89gvhelM5ebOVw")
    XCTAssertFalse(ask("x" + edge).offersAnswers)
    for token in [String(key.dropFirst()), key + "=", String(key.dropFirst()) + "/", ""] {
      XCTAssertFalse(ask("ls", token).offersAnswers)
    }
    for words in ["<write>", "MCP tool 'x'", "Needs your OK", "approval required!", "Continue.", "ok", "echo\tz"] {
      XCTAssertFalse(ask(words).offersAnswers)
    }
  }

  func testAWaitExpiresAndCannotBeReplayed() throws {
    let id = "AAECAwQFBgcICQoLDA0ODw"
    let ms = Int64(now.timeIntervalSince1970 * 1000) + 1
    let page = try XCTUnwrap(WorkState(page: ["state": "waiting", "rev": 1, "until": ms, "wait": ["id": id]]))
    var card = LiveSelection(page)
    XCTAssertFalse(card.begin(.now, receipt: id, at: now.addingTimeInterval(0.002)))
    XCTAssertTrue(card.begin(.now, receipt: id, at: now))
    card.finish(try XCTUnwrap(card.pending), reply: .init(result: .unreachable), at: now.addingTimeInterval(9))
    XCTAssertEqual(card.state.delivery, .stale)
    card.read(page)
    XCTAssertFalse(card.begin(.cancel, receipt: id, at: now))
  }

  func testSignInBoundaryBeforeFurtherWrites() async throws {
    let home = try Upstairs()
    defer { home.stop() }
    let relay = try relay(to: home)
    let page = Page(relay: relay)
    let id = Self.murmurID
    for route in ["/murmur/logout", "/murmur/login"] {
      _ = await page.open("/", [.init("Cookie", "murmur_session=previous")])
      let old = relay.generation(id)
      _ = await page.post(route, json: [:])
      XCTAssertNotEqual(old, relay.generation(id))
      XCTAssertNil(relay.queue.sync { relay.cookiesForActivity(id) })
      let count = home.requests.count
      let status = await relay.activity("POST", address: "https://push.example/apns-live/01", tag: "murmur:chat:x",
        hermes: "h", cookies: "murmur_session=previous", generation: old, for: id)
      XCTAssertNil(status)
      XCTAssertEqual(home.requests.count, count)
    }
  }

  func testSameQuestionCanGainDetailButNeverASecondDecision() throws {
    let early = asking(21)
    var late = asking(23)
    late.local = nil
    var card = LiveSelection(late)
    XCTAssertTrue(card.needsRead)
    card.read(asking(22, 2))
    XCTAssertNil(card.state.local)
    card.read(early)
    XCTAssertEqual(card.state.rev, 23)
    XCTAssertEqual(card.state.local, early.local)
    let receipt = try XCTUnwrap(early.local?.ask?.receipt)
    XCTAssertTrue(card.begin(.deny, receipt: receipt, at: now))
    card.finish(try XCTUnwrap(card.pending), reply: .init(result: .stale, live: asking(24)), at: now)
    XCTAssertEqual(card.state.state, .asking)
    XCTAssertEqual(card.state.local?.ask?.words, early.local?.ask?.words)
    XCTAssertNil(card.state.delivery)
    XCTAssertNil(card.state.local?.ask?.answers)
    card.read(asking(25))
    XCTAssertFalse(card.begin(.deny, receipt: receipt, at: now))
  }

  func testWaitWithoutTimeStillAdvancesTheFloor() throws {
    let id = "AAECAwQFBgcICQoLDA0ODw"
    var body: [String: Any] = ["state": "waiting", "rev": 8, "detail": ["v": 1, "wait": ["id": id, "now": false]] as [String: Any]]
    var card = LiveSelection(asking(7))
    card.read(try XCTUnwrap(WorkState.answer(body)))
    XCTAssertEqual(card.state.rev, 8)
    XCTAssertTrue(card.needsRead)
    XCTAssertFalse(card.begin(.cancel, receipt: id, at: now))
    card.read(asking(7))
    XCTAssertEqual(card.state.state, .waiting)
    body["until"] = 4400
    card.read(try XCTUnwrap(WorkState.answer(body)), confirmed: true)
    XCTAssertFalse(card.needsRead)
    XCTAssertFalse(card.begin(.now, receipt: id, at: now))
    XCTAssertTrue(card.begin(.cancel, receipt: id, at: now))
  }

  func testOnlyANewerWithdrawalOnThisRoute() {
    let tag = "murmur:chat:x"
    let gone: [String: Any] = ["tag": tag, "hermes": "h", "state": "gone", "rev": 4]
    XCTAssertEqual(LiveRoute.withdrawal(gone, tag: tag, hermes: "h", after: 3), 4)
    XCTAssertNil(LiveRoute.withdrawal(gone, tag: tag, hermes: "h", after: 5))
    XCTAssertNil(LiveRoute.withdrawal(gone, tag: tag + "y", hermes: "h", after: 3))
    XCTAssertNil(LiveRoute.withdrawal(gone, tag: tag, hermes: "b", after: 3))
  }

  func testReadRequiresBothEchoesAndTheCurrentSignIn() async throws {
    let home = try Upstairs()
    defer { home.stop() }
    let relay = try relay(to: home)
    let id = Self.murmurID
    let generation = relay.generation(id)
    let tag = "murmur:chat:x"
    for (which, server) in [(tag, "h"), (tag + "1", "h"), (tag, "b")] {
      home.answer { _ in (200, [], #"{"tag":"\#(which)","hermes":"\#(server)","live":{"state":"gone","rev":7}}"#) }
      let result = await relay.live(for: id, tag: tag, hermes: "h", cookies: "murmur_session=fresh", generation: generation)
      XCTAssertEqual(result?.rev, which == tag && server == "h" ? 7 : nil)
      XCTAssertEqual(home.requests.last?.target, "/murmur/notifications/live")
      XCTAssertEqual(home.requests.last?.method, "POST")
      XCTAssertEqual(home.requests.last?["Cookie"], "murmur_session=fresh")
      let body = try JSONSerialization.jsonObject(with: try XCTUnwrap(home.bodies.last)) as? [String: String]
      XCTAssertEqual(body, ["tag": tag, "hermes": "h"])
    }
    relay.revoke(id)
    let late = await relay.live(for: id, tag: tag, hermes: "h", cookies: "murmur_session=old", generation: generation)
    XCTAssertNil(late)
    XCTAssertEqual(home.requests.count, 3)
  }

  func testExpiryStripsTheActionsAndDoesNotExpireAnotherTurn() throws {
    let a = asking(1)
    var card = LiveSelection(a)
    XCTAssertTrue(card.begin(.allow, receipt: try XCTUnwrap(a.local?.ask?.receipt), at: now))
    XCTAssertFalse(card.expire(at: now.addingTimeInterval(7.9)))
    XCTAssertTrue(card.expire(at: now.addingTimeInterval(8)))
    XCTAssertNil(card.pending)
    XCTAssertEqual(card.state.delivery, .stale)
    XCTAssertNil(card.state.local)
    let wait = try XCTUnwrap(WorkState(page: ["state": "waiting", "rev": 2, "until": 4322000,
      "wait": ["id": "AAECAwQFBgcICQoLDA0ODw"]]))
    card.read(wait)
    XCTAssertTrue(card.expire(at: now.addingTimeInterval(1)))
    XCTAssertNil(card.state.waitReceipt)
    XCTAssertEqual(card.state.delivery, .stale)
    card.read(asking(3, 2))
    XCTAssertFalse(card.expire(at: now.addingTimeInterval(2)))
    XCTAssertEqual(card.state, asking(3, 2))
  }

  func testPlainWaitKeepsItsClockButCannotAnswer() throws {
    let id = "AAECAwQFBgcICQoLDA0ODw"
    let wait = try XCTUnwrap(WorkState(page: ["state": "waiting", "rev": 7, "until": 4332123,
      "wait": ["id": id, "now": false] as [String: Any]]))
    var card = LiveSelection(wait)
    let plain = try XCTUnwrap(WorkState(page: ["state": "waiting", "until": 4332000]))
    card.read(plain)
    XCTAssertEqual(card.state.state, .waiting)
    XCTAssertEqual(card.state.rev, 7)
    XCTAssertEqual(card.state.deadline, wait.deadline)
    XCTAssertNil(card.state.waitReceipt)
    XCTAssertTrue(card.needsRead)
    XCTAssertFalse(card.begin(.cancel, receipt: id, at: now))
    card.read(WorkState(.working))
    XCTAssertEqual(card.state.state, .waiting)
    card.read(wait, confirmed: true)
    XCTAssertFalse(card.begin(.now, receipt: id, at: now))
    XCTAssertTrue(card.begin(.cancel, receipt: id, at: now))
  }

  func testPlainWaitAfterAQuestionCannotInheritItsNumberForAChoice() throws {
    let wait = try XCTUnwrap(WorkState(page: ["state": "waiting", "until": 4332000,
      "wait": ["id": "AAECAwQFBgcICQoLDA0ODw"]]))
    var card = LiveSelection(asking(5))
    card.read(wait)
    XCTAssertEqual(card.state.state, .waiting)
    XCTAssertEqual(card.state.deadline, wait.deadline)
    XCTAssertNil(card.state.waitReceipt)
    XCTAssertNil(card.state.q)
    XCTAssertTrue(card.needsRead)
  }

  func testPlainReportsCannotInterruptPendingFeedback() throws {
    let ask = asking(4)
    var card = LiveSelection(ask)
    XCTAssertTrue(card.begin(.allow, receipt: try XCTUnwrap(ask.local?.ask?.receipt), at: now))
    card.read(WorkState(.working))
    XCTAssertEqual(card.state.delivery, .telling)
    XCTAssertEqual(card.pending, ask.decision)
    XCTAssertTrue(card.expire(at: now.addingTimeInterval(8)))
    XCTAssertNil(card.state.local)
  }

  func testTwoLineCommandPreservesTheExactRequest() {
    for line in ["x", "rm -r ./sample-drafts", "one two three four", "long-name/with-a-slash", "a very long name"] {
      let parts = LiveAsk.commandLines(line)
      XCTAssertLessThanOrEqual(parts.count, 2)
      XCTAssertEqual(parts.joined(separator: line.contains(" ") ? " " : ""), line)
      for space in line.indices where line[space] == " " {
        let alternative = max(line[..<space].count, line[line.index(after: space)...].count)
        XCTAssertLessThanOrEqual(parts.map(\.count).max()!, alternative)
      }
    }
  }

  func testPlainProjectionOfANumberedWaitIsStillCurrent() throws {
    let id = UUID().uuidString
    defer { LiveHistory.forget(id) }
    let wait = try XCTUnwrap(WorkState(page: ["state": "waiting", "rev": 7, "until": 4332123,
      "wait": ["id": "AAECAwQFBgcICQoLDA0ODw"]]))
    LiveHistory.remember(id, state: wait)
    XCTAssertTrue(LiveHistory.permits(id, state: wait.withoutActions))
    XCTAssertNil(wait.withoutActions.waitReceipt)
    var earlier = wait
    earlier.rev = 6
    XCTAssertFalse(LiveHistory.permits(id, state: earlier.withoutActions))
    XCTAssertFalse(LiveHistory.permits(id, state: asking(7)))
  }

  func testOnlyAppendingMyWordsKeepsTheSameLine() throws {
    let start = try XCTUnwrap(CallCaption(["by": "you", "text": "What time"]))
    let longer = try XCTUnwrap(CallCaption(["by": "you", "text": "What time is it?"], following: start))
    XCTAssertEqual(start.line, longer.line)
    let changed = try XCTUnwrap(CallCaption(["by": "you", "text": "Which train?"], following: longer))
    XCTAssertNotEqual(longer.line, changed.line)
    let reply = try XCTUnwrap(CallCaption(["by": "agent", "text": changed.text], following: changed))
    XCTAssertNotEqual(changed.line, reply.line)
    XCTAssertEqual(reply.line, CallCaption(["by": "agent", "text": reply.text], following: reply)?.line)
  }

  func testCaptionKeepsWholeWordsFromTheRightSpeaker() throws {
    let phrase = "One two three 👩🏽‍🚀"
    let mine = try XCTUnwrap(CallCaption(["by": "you", "text": phrase]))
    let theirs = try XCTUnwrap(CallCaption(["by": "agent", "text": phrase]))
    XCTAssertEqual(mine.fitting { $0.count <= 8 }, "…three 👩🏽‍🚀")
    XCTAssertEqual(theirs.fitting { $0.count <= 8 }, "One two…")
    XCTAssertEqual(theirs.fitting { _ in true }, phrase)
    let one = try XCTUnwrap(CallCaption(["by": "you", "text": "昨日👩🏽‍🚀明日"]))
    XCTAssertEqual(one.fitting { $0.count <= 4 }, "…👩🏽‍🚀明日")
    for text in ["", "two\nlines", String(repeating: "x", count: 45)] {
      XCTAssertNil(CallCaption(["by": "agent", "text": text]))
    }
    XCTAssertNil(CallCaption(["by": "unknown", "text": phrase]))
    let body = ["state": "working", "rev": 1, "saying": ["by": "you", "text": phrase]] as [String: Any]
    let data = try JSONEncoder().encode(XCTUnwrap(WorkState.answer(body)))
    XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("saying"))
  }
}
