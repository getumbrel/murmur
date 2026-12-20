import XCTest
@testable import MurmurKit

final class WristTests: XCTestCase {
  func testOpeningAndRaisingTheWristWaitForTheLink() {
    var reading = WristReading()
    let start = ContinuousClock.now
    reading.visible(true)
    XCTAssertEqual(reading.check(reachable: false, now: start), .wait)
    XCTAssertEqual(reading.check(reachable: true, now: start + .milliseconds(150)), .read)
    reading.answered()
    XCTAssertEqual(reading.check(reachable: false, now: start + .seconds(30)), .wait)
    reading.visible(false)
    XCTAssertEqual(reading.check(reachable: false, now: start + .seconds(90)), .ignore)
    XCTAssertEqual(reading.check(reachable: true, now: start + .seconds(90)), .ignore)
    reading.visible(true)
    XCTAssertEqual(reading.check(reachable: false, now: start + .seconds(91)), .wait)
    XCTAssertEqual(reading.check(reachable: true, now: start + .seconds(92)), .read)
  }

  func testFlappingAndFailedReadsCannotHideARealDisconnect() {
    var reading = WristReading()
    let start = ContinuousClock.now
    reading.visible(true)
    XCTAssertEqual(reading.check(reachable: false, now: start), .wait)
    XCTAssertEqual(reading.check(reachable: true, now: start + .seconds(2)), .read)
    XCTAssertEqual(reading.check(reachable: false, now: start + .seconds(4)), .wait)
    XCTAssertEqual(reading.check(reachable: false, now: start + .seconds(5)), .offline)
    XCTAssertEqual(reading.check(reachable: true, now: start + .seconds(6)), .read)
    reading.answered()
    XCTAssertEqual(reading.check(reachable: false, now: start + .seconds(7)), .wait)
  }

  func testOnlyAFinishedAnswerOffersReplyAndOnlyANewOneEndsTheWait() {
    func home(_ state: WristAgent.State, _ row: String?, id: String = "walk") -> WristAgent {
      let chat = WristAgent.Chat(id: id, title: "Walk", reply: "At noon.", replyTo: row, state: state)
      return WristAgent(destination: "first", name: "Scout", seed: "default", hue: 278, state: .working, canCall: nil, chats: [chat])
    }
    let sent = WristSent(chat: "walk", after: "2")
    for state in [WristAgent.State.working, .waiting, .unknown] {
      XCTAssertFalse(home(state, "2").chats[0].canReply)
      XCTAssertFalse(sent.answered(in: home(state, "2")))
    }
    XCTAssertFalse(home(.idle, nil).chats[0].canReply)
    XCTAssertTrue(home(.idle, "2").chats[0].canReply)
    XCTAssertFalse(sent.answered(in: home(.idle, nil)))
    XCTAssertFalse(sent.answered(in: home(.idle, "2")))
    XCTAssertFalse(sent.answered(in: home(.idle, "4", id: "other")))
    XCTAssertTrue(sent.answered(in: home(.idle, "4")))
    XCTAssertTrue(WristSent(chat: "walk", after: nil).answered(in: home(.idle, nil)))
  }

  func testWords() {
    XCTAssertNil(WristRequest.message("  \n"))
    XCTAssertEqual(WristRequest.message(" Café ☕️ \n"), "Café ☕️")
    XCTAssertNotNil(WristRequest.message(String(repeating: "🙂", count: 1024)))
    XCTAssertNil(WristRequest.message(String(repeating: "🙂", count: 1025)))
  }

  func testReadThenSendWhilePageSleeps() async throws {
    let server = try Upstairs()
    defer { server.stop() }
    let relay = try relay(to: server)
    relay.stop()
    let id = Self.murmurID
    let generation = relay.generation(id)
    let words = String(repeating: "👩🏽‍🚀", count: 900)
    server.answer { _ in
      (200, [], """
        {"home":{"destination":"first","name":"Scout","seed":"default","hue":278,"state":"working",
        "chats":[{"id":"1","title":"A walk","reply":"\(words)","state":"idle"}]}}
        """)
    }
    let reply = await relay.wrist(.read, for: id, owner: "mine", cookies: "a=b", generation: generation)
    let data = try JSONEncoder().encode(reply)
    XCTAssertEqual(try JSONDecoder().decode(WristReply.self, from: data), reply)
    XCTAssertFalse(String(decoding: data, as: UTF8.self).contains("a=b"))
    guard case let .home(owner, agent) = reply else { return XCTFail("Missing home") }
    XCTAssertEqual(agent.chats.first?.reply, words)
    XCTAssertFalse(agent.chats[0].canReply)
    XCTAssertEqual(agent.state, .working)
    server.answer { _ in (200, [], #"{"sent":"new"}"#) }
    let request = WristRequest.send(owner: owner, destination: agent.destination, text: " Hello ")
    let sent = await relay.wrist(request, for: id, owner: "mine", cookies: "a=b", generation: generation)
    XCTAssertEqual(sent, .sent("new"))
    XCTAssertEqual(server.requests.map(\.method), ["GET", "POST"])
    XCTAssertEqual(server.requests.last?["Cookie"], "a=b")
    let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(server.bodies.last))
    XCTAssertEqual(body, ["text": "Hello", "destination": "first", "wrist": generation.uuidString])
  }

  func testReplyCannotBecomeANewChatOrBeRetriedByThePhone() async throws {
    let server = try Upstairs()
    defer { server.stop() }
    let relay = try relay(to: server)
    relay.stop()
    let id = Self.murmurID
    let request = WristRequest.reply(owner: "mine", destination: "first", chat: "walk", after: "2", text: " When? ")
    let bytes = try JSONEncoder().encode(request)
    XCTAssertEqual(try JSONDecoder().decode(WristRequest.self, from: bytes), request)
    func send(owner: String = "mine") async -> WristReply {
      await relay.wrist(request, for: id, owner: owner, cookies: "a=b", generation: relay.generation(id))
    }
    let changed = await send(owner: "another")
    XCTAssertEqual(changed, .problem(.changed))
    XCTAssertTrue(server.requests.isEmpty)
    server.answer { _ in (200, [], #"{"sent":"walk"}"#) }
    let sent = await send()
    XCTAssertEqual(sent, .sent("walk"))
    XCTAssertEqual(server.requests.first?.startLine, "POST /murmur/wrist HTTP/1.1")
    XCTAssertEqual(server.requests.first?["Cookie"], "a=b")
    let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(server.bodies.first))
    XCTAssertEqual(body, ["destination": "first", "chat": "walk", "after": "2", "reply": "When?", "wrist": relay.generation(id).uuidString])
    server.answer { _ in (200, [], #"{"sent":"other"}"#) }
    let wrong = await send()
    XCTAssertEqual(wrong, .problem(.uncertain))
    server.answer { _, _, wire in wire.finish() }
    let lost = await send()
    XCTAssertEqual(lost, .problem(.uncertain))
    XCTAssertEqual(server.requests.count, 3)
  }

  func testNothingFollowsAChangeOfOwnerOrMurmur() async throws {
    let server = try Upstairs()
    defer { server.stop() }
    let relay = try relay(to: server)
    let id = Self.murmurID
    let generation = relay.generation(id)
    let send = WristRequest.send(owner: "one", destination: "first", text: "Hello")
    let other = await relay.wrist(send, for: id, owner: "two", cookies: "", generation: generation)
    XCTAssertEqual(other, .problem(.changed))
    relay.revoke(id)
    let stale = await relay.wrist(send, for: id, owner: "one", cookies: "", generation: generation)
    XCTAssertEqual(stale, .problem(.changed))
    relay.queue.sync { relay.open(Server(remote: Remote(id: String(repeating: "aa", count: 32), port: server.port))) }
    let moved = await relay.wrist(send, for: id, owner: "one", cookies: "", generation: relay.generation(id))
    XCTAssertEqual(moved, .problem(.changed))
    XCTAssertTrue(server.requests.isEmpty)
  }

  func testNoReplayAfterLostReceiptAndNoStaleRead() async throws {
    let server = try Upstairs()
    defer { server.stop() }
    let relay = try relay(to: server)
    let id = Self.murmurID
    func ask(_ request: WristRequest) async -> WristReply {
      await relay.wrist(request, for: id, owner: "one", cookies: "", generation: relay.generation(id))
    }
    server.answer { _, _, wire in wire.finish() }
    let missed = await ask(.send(owner: "one", destination: "first", text: "Hello"))
    XCTAssertEqual(missed, .problem(.uncertain))
    XCTAssertEqual(server.requests.count, 1)
    for (status, body, issue) in [(404, "{}", WristReply.Problem.update), (401, "{}", .openPhone),
      (409, #"{"problem":"noAgent"}"#, .noAgent), (200, #"{"sent":"older"}"#, .unavailable)] {
      server.answer { _ in (status, [], body) }
      let reading = await ask(.read)
      XCTAssertEqual(reading, .problem(issue))
    }
    server.answer { _ in (403, [.init("Murmur-Anywhere", "unknown")], "") }
    let removed = await ask(.read)
    XCTAssertEqual(removed, .problem(.connect))
    XCTAssertNil(relay.server)
  }
}

extension WristTests {
  func testPauseAndTap() throws {
    let quiet = [Float](repeating: 0, count: 320)
    let word = [Float](repeating: 0.25, count: 320)
    var speech = WristSpeech()
    for _ in 0..<100 { XCTAssertNil(speech.append(quiet)) }
    for _ in 0..<16 { XCTAssertNil(speech.append(word)) }
    for _ in 0..<37 { XCTAssertNil(speech.append(quiet)) }
    let turn = try XCTUnwrap(speech.append(quiet))
    XCTAssertEqual(turn.count, (20 + 16 + 38) * 320)
    XCTAssertEqual(turn.first, 255)
    XCTAssertEqual(turn[20 * 320], 159)
    XCTAssertNil(speech.finish())
    XCTAssertNil(speech.append(word))
    XCTAssertNil(speech.finish())
    for _ in 0..<15 { XCTAssertNil(speech.append(word)) }
    XCTAssertEqual(speech.finish()?.count, 15 * 320)
    XCTAssertNil(speech.finish())
  }

  func testBadSamplesAreSilent() throws {
    var speech = WristSpeech()
    let frame = [Float.nan, .infinity, -.infinity] + [Float](repeating: 0.25, count: 317)
    for _ in 0..<14 { XCTAssertNil(speech.append(frame)) }
    let turn = try XCTUnwrap(speech.finish())
    XCTAssertEqual(Array(turn.prefix(4)), [255, 255, 255, 159])
  }

  func testClickKeepsTheRoomLevel() {
    var speech = WristSpeech()
    XCTAssertNil(speech.append([Float](repeating: 0.01, count: 100 * 320)))
    XCTAssertNil(speech.append([Float](repeating: 0.25, count: 320)))
    XCTAssertNil(speech.append([Float](repeating: 0.01, count: 38 * 320)))
    XCTAssertNil(speech.append([Float](repeating: 0.02, count: 16 * 320)))
    XCTAssertNil(speech.finish())
  }

  func testSteadyRoomNoiseDoesntKeepATurnOpen() throws {
    var speech = WristSpeech()
    let room = [Float](repeating: 0.02, count: 320)
    for _ in 0..<100 { XCTAssertNil(speech.append(room)) }
    XCTAssertNil(speech.finish())
    XCTAssertNil(speech.append([Float](repeating: 0.25, count: 16 * 320)))
    for _ in 0..<37 { XCTAssertNil(speech.append(room)) }
    XCTAssertNotNil(speech.append(room))
  }

  func testLongTurnIsBounded() {
    var speech = WristSpeech()
    let second = [Float](repeating: -1, count: 16_000)
    for _ in 1..<60 { XCTAssertNil(speech.append(second)) }
    let bytes = speech.append(second)
    XCTAssertEqual(bytes?.count, 960_000)
    XCTAssertEqual(bytes?.first, 0)
    XCTAssertNil(speech.finish())
  }

  func testCallWhilePageSleeps() async throws {
    let server = try Upstairs()
    defer { server.stop() }
    let relay = try relay(to: server)
    relay.stop()
    let id = Self.murmurID
    let generation = relay.generation(id)
    let data = Data(repeating: 255, count: WristCall.partSize)
    var part = WristCall(action: .audio, destination: "first", id: "abc", turn: 1, part: 0, audio: data, last: true)
    func send(_ owner: String) async -> WristReply {
      await relay.wrist(.call(owner: owner, request: part), for: id, owner: "mine", cookies: "a=b", generation: generation)
    }
    let request = WristRequest.call(owner: "mine", request: part)
    let packet = try XCTUnwrap(WristCall.message(request))
    XCTAssertLessThan(packet.count, WristCall.limit)
    XCTAssertEqual(try PropertyListDecoder().decode(WristRequest.self, from: packet), request)
    let stale = await send("other")
    XCTAssertEqual(stale, .problem(.changed))
    XCTAssertTrue(server.requests.isEmpty)
    server.answer { _ in (200, [], """
      {"state":"speaking","audio":"\(data.base64EncodedString())","bye":true,"last":true}
      """) }
    let reply = await send("mine")
    guard case .call(let result) = reply else { return XCTFail("No voice") }
    XCTAssertEqual(result.audio, data)
    XCTAssertEqual(result.bye, true)
    XCTAssertLessThan(try XCTUnwrap(WristCall.message(reply)).count, WristCall.limit)
    XCTAssertEqual(server.requests.first?.startLine, "POST /murmur/wrist/call HTTP/1.1")
    XCTAssertEqual(server.requests.first?["Cookie"], "a=b")
    XCTAssertEqual(try JSONDecoder().decode(WristCall.self, from: XCTUnwrap(server.bodies.first)), part)
    part.audio = data + Data([0])
    let tooLarge = await send("mine")
    XCTAssertEqual(tooLarge, .problem(.changed))
    XCTAssertEqual(server.requests.count, 1)
    part.audio = data
    server.answer { _ in (404, [], "{}") }
    let older = await send("mine")
    XCTAssertEqual(older, .problem(.update))
    relay.revoke(id)
    let revoked = await send("mine")
    XCTAssertEqual(revoked, .problem(.changed))
    XCTAssertEqual(server.requests.count, 2)
  }
}

extension WristTests {
  func testLosingThePhoneWhileListeningKeepsTheFinishedTurn() {
    let now = ContinuousClock.now
    var link = WristCallLink()
    let check = WristCall(action: .read, destination: "one", id: "a")
    link.queue(check, during: .listening, after: .seconds(12), now: now)
    XCTAssertEqual(link.step(reachable: false, now: now), .wait(.seconds(2)))
    XCTAssertFalse(link.reconnecting)
    XCTAssertEqual(link.phase, .listening)
    var speech = WristSpeech()
    let samples = [Float](repeating: 0.2, count: 4800) + [Float](repeating: 0, count: 12800)
    guard let bytes = speech.append(samples) else { return XCTFail("Lost speech") }
    let audio = WristCall(action: .audio, destination: "one", id: "a", turn: 1, part: 0, audio: bytes, last: true)
    link.queue(audio, during: .thinking, now: now + .seconds(1))
    _ = link.step(reachable: false, now: now + .seconds(2))
    XCTAssertTrue(link.reconnecting)
    guard case let .send(request, key) = link.step(reachable: true, now: now + .seconds(3)) else { return XCTFail() }
    XCTAssertEqual(request, audio)
    XCTAssertEqual(link.answered(key, now: now + .seconds(4)), audio)
    XCTAssertFalse(link.reconnecting)
  }

  func testLosingThePhoneWhileThinkingRepeatsOnlyTheMissingPart() {
    let now = ContinuousClock.now
    var link = WristCallLink()
    let read = WristCall(action: .read, destination: "one", id: "a", turn: 2, part: 3)
    link.queue(read, during: .thinking, now: now)
    guard case .send(_, let old) = link.step(reachable: true, now: now) else { return XCTFail() }
    _ = link.step(reachable: false, now: now + .seconds(1))
    guard case let .send(request, key) = link.step(reachable: true, now: now + .seconds(2)) else { return XCTFail() }
    XCTAssertEqual(request, read)
    XCTAssertNil(link.answered(old, now: now + .seconds(3)))
    link.failed(key, now: now + .seconds(3))
    XCTAssertEqual(link.step(reachable: true, now: now + .seconds(3)), .wait(.milliseconds(500)))
    guard case .send(_, let retry) = link.step(reachable: true, now: now + .seconds(4)) else { return XCTFail() }
    link.failed(retry, now: now + .seconds(4))
    XCTAssertEqual(link.step(reachable: true, now: now + .seconds(4)), .wait(.seconds(1)))
    XCTAssertEqual(link.phase, .thinking)
    guard case .send(_, let last) = link.step(reachable: true, now: now + .seconds(5)) else { return XCTFail() }
    XCTAssertEqual(link.answered(last, now: now + .seconds(5)), read)
  }

  func testLosingThePhoneWhileSpeakingDoesNotInterruptPlayback() {
    let now = ContinuousClock.now
    var link = WristCallLink()
    let check = WristCall(action: .read, destination: "one", id: "a")
    link.queue(check, during: .speaking, after: .seconds(12), now: now)
    _ = link.step(reachable: false, now: now + .seconds(1))
    guard case .send(let request, let key) = link.step(reachable: true, now: now + .seconds(2)) else { return XCTFail() }
    XCTAssertEqual(request, check)
    XCTAssertFalse(link.reconnecting)
    XCTAssertEqual(link.phase, .speaking)
    link.queue(check, during: .listening, after: .seconds(12), now: now + .seconds(3))
    XCTAssertEqual(link.answered(key, now: now + .seconds(4)), check)
    XCTAssertEqual(link.phase, .listening)
  }

  func testNoAnswerEndsTheCallEvenWhenTheLinkKeepsComingBack() {
    let now = ContinuousClock.now
    var link = WristCallLink()
    link.queue(.init(action: .read, destination: "one", id: "a"), during: .listening, now: now)
    guard case .send = link.step(reachable: true, now: now) else { return XCTFail() }
    XCTAssertEqual(link.step(reachable: true, now: now + .seconds(14)), .wait(.milliseconds(500)))
    _ = link.step(reachable: false, now: now + .seconds(20))
    guard case .send = link.step(reachable: true, now: now + .seconds(44)) else { return XCTFail() }
    XCTAssertEqual(link.step(reachable: false, now: now + .seconds(45)), .end)
    XCTAssertEqual(link.step(reachable: true, now: now + .seconds(46)), .end)
  }

  func testLateReplyCannotRestartAnEndedCall() {
    var link = WristCallLink()
    let read = WristCall(action: .read, destination: "one", id: "a", turn: 1, part: 0)
    link.queue(read, during: .thinking)
    guard case .send(_, let key) = link.step(reachable: true) else { return XCTFail() }
    link.end()
    XCTAssertNil(link.answered(key))
    link.failed(key)
    link.queue(read, during: .speaking)
    XCTAssertEqual(link.step(reachable: true), .idle)
    XCTAssertEqual(link.phase, .ended)
  }

  func testTapChecksTheChatLinkAndItsThread() throws {
    let place = WristPlace(murmur: "home", hermes: "one", profile: "Mê", chat: "a+b")
    func tap(_ href: String, _ thread: String? = nil) -> WristPlace? {
      WristPlace(murmur: "home", hermes: "one", href: href, thread: thread)
    }
    XCTAssertEqual(tap("/chat/M%C3%AA/a%2Bb?hermes=one", "murmur:chat:a+b"), place)
    XCTAssertEqual(tap("/chat/M%C3%AA/a%2Bb", ""), place)
    XCTAssertNil(tap("/chat/M%C3%AA/a%2Bb", "murmur:chat:b"))
    for bad in ["/group/a", "/chat/p/a?hermes=other", "/chat/p/%2E%2E", "/chat/p/%2F", "/chat//a", "/chat/p/a/b", "/chat/p/%"] {
      XCTAssertNil(tap(bad))
    }
    let data = try JSONEncoder().encode(WristRequest.view(place))
    XCTAssertEqual(try JSONDecoder().decode(WristRequest.self, from: data), .view(place))
  }

  func testNamedReadNeedsTheRightMurmurConnectionAgentAndChat() async throws {
    let server = try Upstairs()
    defer { server.stop() }
    let relay = try relay(to: server)
    let id = Self.murmurID
    let generation = relay.generation(id)
    let place = WristPlace(murmur: id, hermes: "one", profile: "default", chat: "old")
    func ask(_ place: WristPlace) async -> WristReply {
      await relay.wrist(.view(place), for: id, owner: "mine", cookies: "a=b", generation: generation)
    }
    let other = await ask(.init(murmur: "other", hermes: "one", profile: "default", chat: "old"))
    XCTAssertEqual(other, .problem(.chatChanged))
    XCTAssertTrue(server.requests.isEmpty)
    func answer(_ connection: String, _ profile: String, _ chat: String) {
      server.answer { _ in (200, [], """
        {"home":{"destination":"first","hermes":"\(connection)","name":"Scout","seed":"\(profile)","hue":278,"state":"idle",
        "chats":[{"id":"\(chat)","title":"A walk","reply":"Here.","replyTo":"42","state":"idle"}]}}
        """) }
    }
    answer("one", "default", "old")
    guard case .home(_, let agent) = await ask(place) else { return XCTFail() }
    XCTAssertEqual(agent.place("old"), place)
    XCTAssertTrue(agent.chats[0].canReply)
    let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(server.bodies.first))
    XCTAssertEqual(body, ["only": "old", "profile": "default", "hermes": "one", "wrist": generation.uuidString])
    for (connection, profile, chat) in [("other", "default", "old"), ("one", "other", "old"), ("one", "default", "another")] {
      answer(connection, profile, chat)
      let wrong = await ask(place)
      XCTAssertEqual(wrong, .problem(.chatChanged))
    }
  }
}
