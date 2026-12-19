import XCTest
@testable import MurmurKit

final class WristTests: XCTestCase {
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
    XCTAssertEqual(agent.state, .working)
    server.answer { _ in (200, [], #"{"sent":"new"}"#) }
    let request = WristRequest.send(owner: owner, destination: agent.destination, text: " Hello ")
    let sent = await relay.wrist(request, for: id, owner: "mine", cookies: "a=b", generation: generation)
    XCTAssertEqual(sent, .sent("new"))
    XCTAssertEqual(server.requests.map(\.method), ["GET", "POST"])
    XCTAssertEqual(server.requests.last?["Cookie"], "a=b")
    let body = try JSONDecoder().decode([String: String].self, from: XCTUnwrap(server.bodies.last))
    XCTAssertEqual(body, ["text": "Hello", "destination": "first"])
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
