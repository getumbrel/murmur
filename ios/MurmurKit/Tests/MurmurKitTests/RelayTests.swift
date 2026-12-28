import Network
import XCTest
@testable import MurmurKit

final class RelayTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 0.05
    Keeper.pause = 0
  }

  func testGettingThroughOnceLetsThePageTryAgainAtOnce() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    let path = "/murmur/session"
    let id = XCTestCase.murmurID
    upstairs.answer { _ in (200, [], "ok") }
    let before = relay.queue.sync { relay.lastAnswer }
    relay.direct.place(id, at: nil)
    let failed = await page.get(path)
    XCTAssertNil(failed)
    relay.direct.place(id, at: upstairs.upstream)
    let refused = await page.get(path)
    XCTAssertNil(refused)
    XCTAssertTrue(upstairs.requests.isEmpty)

    _ = await relay.passwordless(id)
    XCTAssertEqual(upstairs.requests.first?["Accept-Encoding"], "identity")
    relay.queue.sync {
      relay.noteFailed(for: id, since: before)
      XCTAssertFalse(relay.justFailed)
    }
    upstairs.answer { _ in
      relay.queue.sync { relay.noteFailed(for: id) }
      return (500, [], "")
    }
    let answer = await page.get(path)
    XCTAssertEqual(answer?.status, 500)
    relay.queue.sync {
      XCTAssertFalse(relay.justFailed)
      relay.noteFailed(for: id)
      relay.answered("another")
      XCTAssertTrue(relay.justFailed)
    }
    let beforeHandshake = relay.queue.sync { relay.lastAnswer }
    relay.connected(id)
    relay.queue.sync {
      relay.noteFailed(for: id, since: beforeHandshake)
      XCTAssertFalse(relay.justFailed)
    }
  }

  func testMurmurSeesWhatABrowserAtItsOwnAddressWouldSend() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { _ in (200, [], "ok") }
    let page = Page(relay: try relay(to: upstairs))

    let answer = await page.send(page.head("POST", "/murmur/login?x=1", [
      .init("Origin", "http://\(page.host)"), .init("Referer", "http://\(page.host)/settings"),
      .init("Cookie", "murmur_session=1.x"), .init("Connection", "keep-alive"), .init("X-Murmur-Hermes", "env"),
    ]), body: Data("{}".utf8))
    XCTAssertEqual(answer?.status, 200)

    let seen = try XCTUnwrap(upstairs.requests.last)
    XCTAssertEqual(seen.startLine, "POST /murmur/login?x=1 HTTP/1.1")
    // Named as Murmur knows itself: its own port on its own machine.
    XCTAssertEqual(seen["Host"], "localhost:\(upstairs.port)")
    XCTAssertEqual(seen["Origin"], "http://localhost:\(upstairs.port)")
    XCTAssertEqual(seen["Referer"], "http://localhost:\(upstairs.port)/settings")
    // The page's own cookies, and nothing more. Never the app's own.
    XCTAssertEqual(seen["Cookie"], "murmur_session=1.x")
    XCTAssertEqual(seen["Connection"], "close")
    XCTAssertEqual(seen["X-Murmur-Hermes"], "env")
    XCTAssertEqual(upstairs.bodies.last, Data("{}".utf8))
  }

  func testAnotherSitesOriginIsLeftAsItIs() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { _ in (200, [], "ok") }
    let page = Page(relay: try relay(to: upstairs))
    _ = await page.get("/murmur/session", [.init("Origin", "https://evil.example")])
    // Murmur's own check refuses it (server/http.ts): the relay doesn't vouch for anyone.
    XCTAssertEqual(upstairs.requests.last?["Origin"], "https://evil.example")
  }

  func testOnlyTheAppsOwnWebViewIsAnswered() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { _ in (200, [], "ok") }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)

    let noCookie = await page.get("/murmur/session", cookie: false)
    XCTAssertEqual(noCookie?.status, 403)
    // A guess, and the real one with something added, cut short, or left out.
    for key in ["guess", relay.secret + "x", String(relay.secret.dropLast()), ""] {
      let wrongCookie = await page.get("/murmur/session", [.init("Cookie", "\(Relay.cookie)=\(key)")], cookie: false)
      XCTAssertEqual(wrongCookie?.status, 403, key)
    }
    // A name some other site pointed at this device.
    let rebound = await page.send(page.head("GET", "/murmur/session", host: "evil.example:\(relay.port)"))
    XCTAssertEqual(rebound?.status, 403)
    let api = await page.get("/__app/api/state", cookie: false)
    XCTAssertEqual(api?.status, 403)
    XCTAssertTrue(upstairs.requests.isEmpty)

    // Where an app's sign-in comes back, in another browser: let through, as Murmur's own server lets it.
    let back = await page.get("/hermes/api/mcp/oauth/callback/notion?code=1&state=2", cookie: false)
    XCTAssertEqual(back?.status, 200)
    XCTAssertEqual(upstairs.requests.last?.path, "/hermes/api/mcp/oauth/callback/notion")
    let asked = upstairs.requests.count
    let other = await page.send(page.head("POST", "/hermes/api/mcp/oauth/callback/notion", cookie: false))
    XCTAssertEqual(other?.status, 403)
    // Nothing deeper than the one return, however it's spelled: the app's cookie isn't lent to anything else.
    for path in ["/hermes/api/mcp/oauth/callback/", "/hermes/api/mcp/oauth/callback/a/b", "/hermes/api/mcp/oauth/callback/../../sessions",
      "/hermes/api/mcp/oauth/callback/..%2F..%2Fsessions", "/hermes/api/mcp/oauth/callback/.hidden", "/hermes/api/mcp/oauth/callback/n\u{00F6}tion"]
    {
      let refused = await page.get(path, cookie: false)
      XCTAssertEqual(refused?.status, 403, path)
    }
    let smuggled = await page.send(page.head("GET", "/hermes/api/mcp/oauth/callback/notion", cookie: false), body: Data("GET /hermes/api/sessions HTTP/1.1\r\n\r\n".utf8))
    XCTAssertEqual(smuggled?.status, 403)
    XCTAssertEqual(upstairs.requests.count, asked)
  }

  func testOnlyMurmursOwnPageMayChangeAnything() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { _ in (200, [], "ok") }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    let other = "http://127.0.0.1:\(relay.port &+ 1)"

    // A page from another port of this device carries the cookie too, and says where it's from.
    let posted = await page.send(page.head("POST", "/murmur/login", [.init("Origin", other), .init("Sec-Fetch-Site", "same-site")]), body: Data("{}".utf8))
    XCTAssertEqual(posted?.status, 403)
    let older = await page.send(page.head("POST", "/murmur/login", [.init("Origin", other)]), body: Data("{}".utf8))
    XCTAssertEqual(older?.status, 403)
    let mixed = await page.send(page.head("POST", "/murmur/login", [.init("Origin", other), .init("Sec-Fetch-Site", "same-origin")]), body: Data("{}".utf8))
    XCTAssertEqual(mixed?.status, 403)
    let call = await page.get("/__app/api/state", [.init("Sec-Fetch-Site", "same-site")])
    XCTAssertEqual(call?.status, 403)
    let forget = await page.send(page.head("POST", "/__app/api/forget", [.init("Origin", other)]))
    XCTAssertEqual(forget?.status, 403)
    XCTAssertTrue(upstairs.requests.isEmpty)
    XCTAssertNotNil(relay.server)

    // Murmur's own page, as a web view sends it, and as one too old to say.
    let own = await page.send(page.head("POST", "/murmur/login", [.init("Origin", "http://\(page.host)"), .init("Sec-Fetch-Site", "same-origin")]), body: Data("{}".utf8))
    XCTAssertEqual(own?.status, 200)
    let plain = await page.send(page.head("POST", "/murmur/login", [.init("Origin", "http://\(page.host)")]), body: Data("{}".utf8))
    XCTAssertEqual(plain?.status, 200)
    let state = await page.get("/__app/api/state", [.init("Sec-Fetch-Site", "same-origin")])
    XCTAssertEqual(state?.status, 200)
    // One that doesn't say how long it is isn't read.
    let endless = await page.send(page.head("POST", "/__app/api/forget", [.init("Origin", "http://\(page.host)"), .init("Transfer-Encoding", "chunked")]))
    XCTAssertEqual(endless?.status, 400)
    XCTAssertNotNil(relay.server)
    // Looking is no harm from anywhere: a picture asked for by another page gets its answer.
    let looked = await page.get("/murmur/session", [.init("Sec-Fetch-Site", "same-site")])
    XCTAssertEqual(looked?.status, 200)
  }

  func testTheWayInGivesTheWebViewItsCookie() async throws {
    let relay = try relay()
    let page = Page(relay: relay)
    let entry = relay.entry(to: "/chat/1?find=a b#top")
    XCTAssertEqual(entry.host, "127.0.0.1")
    // Long-lived secret is never exposed in the entry URL.
    XCTAssertFalse((entry.query ?? "").contains(relay.secret))
    let target = entry.path + "?" + entry.query!
    let way = await page.get(target, cookie: false)
    XCTAssertEqual(way?.status, 302)
    XCTAssertEqual(way?.head["Location"], "/chat/1?find=a%20b#top")
    XCTAssertEqual(way?.head["Set-Cookie"], "\(Relay.cookie)=\(relay.secret); Path=/; HttpOnly; SameSite=Lax")
    XCTAssertEqual(way?.head["Referrer-Policy"], "no-referrer")
    // Single-use nonce: replaying the same entry URL is refused.
    let replay = await page.get(target, cookie: false)
    XCTAssertEqual(replay?.status, 403)
    XCTAssertNil(replay?.head["Set-Cookie"])
    // Passing the cookie secret directly as the URL key is refused.
    let rawSecret = await page.get("/__app/enter?key=\(relay.secret)&to=/", cookie: false)
    XCTAssertEqual(rawSecret?.status, 403)
    // Nothing in the path can add a line to the answer.
    let splitEntry = relay.entry(to: "/x\r\nSet-Cookie: a=b")
    let split = await page.get(splitEntry.path + "?" + splitEntry.query!, cookie: false)
    XCTAssertEqual(split?.status, 302)
    XCTAssertEqual(split?.head["Location"], "/x%0D%0ASet-Cookie:%20a=b")
    XCTAssertEqual(split?.head.all("Set-Cookie").count, 1)
    let evil1 = relay.entry(to: "//evil.example")
    let evil2 = relay.entry(to: "https://evil.example")
    for bad in ["/__app/enter?key=guess&to=/", "/__app/enter?to=/", evil1.path + "?" + evil1.query!, evil2.path + "?" + evil2.query!] {
      let refused = await page.get(bad, cookie: false)
      XCTAssertEqual(refused?.status, 403, bad)
      XCTAssertNil(refused?.head["Set-Cookie"])
    }
  }

  func testTheAnswerIsThePagesAtItsLocalAddress() async throws {
    let upstairs = try Upstairs()
    let origin = "http://localhost:\(upstairs.port)"
    upstairs.answer { request in
      switch request.path {
      case "/in": (302, [.init("Location", "\(origin)/chat/1?a=b")], "")
      case "/out": (302, [.init("Location", "http://umbrel.local:2000/app-auth?app=murmur")], "")
      case "/near": (302, [.init("Location", "\(origin)0/x")], "")
      default:
        (200, [
          .init("Set-Cookie", "murmur_session=1.x; Path=/; Max-Age=60; Domain=umbrel.local; HttpOnly; Secure; SameSite=Lax"),
          .init("Set-Cookie", "murmur_servers=env; Path=/"),
          .init("Set-Cookie", "__Host-UMBREL_APP_SESSION_HTTPS=gate; Path=/; Secure; HttpOnly"),
          .init("Set-Cookie", "__Secure-token=t; Path=/; Secure"),
          .init("Strict-Transport-Security", "max-age=1"), .init("Connection", "keep-alive"), .init("Keep-Alive", "timeout=5"),
        ], "ok")
      }
    }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)

    let stays = await page.get("/in")
    XCTAssertEqual(stays?.head["Location"], "http://\(page.host)/chat/1?a=b")
    let leaves = await page.get("/out")
    XCTAssertEqual(leaves?.head["Location"], "http://umbrel.local:2000/app-auth?app=murmur")
    // Lookalike localhost URL on another port is NOT rewritten to local AND is stripped as a loopback redirect.
    let lookalike = await page.get("/near")
    XCTAssertNil(lookalike?.head["Location"])

    let answer = await page.get("/")
    XCTAssertEqual(answer?.head.all("Set-Cookie"), ["murmur_session=1.x; Path=/; Max-Age=60; HttpOnly; SameSite=Lax", "murmur_servers=env; Path=/"])
    XCTAssertNil(answer?.head["Strict-Transport-Security"])
    XCTAssertNil(answer?.head["Keep-Alive"])
    XCTAssertEqual(answer?.head["Connection"], "close")
  }

  func testNoCookieGoesToMurmurButThePagesOwn() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { _ in (200, [.init("Set-Cookie", "__Host-UMBREL_APP_SESSION_HTTPS=gate; Path=/; Secure; HttpOnly")], "ok") }
    let page = Page(relay: try relay(to: upstairs))
    // A cookie only a secure page may hold never reaches the page, and the relay holds none of its own to send instead.
    let first = await page.open("/")
    XCTAssertEqual(first?.head.all("Set-Cookie"), [])
    _ = await page.get("/murmur/session")
    let bare = try XCTUnwrap(upstairs.requests.last { $0.path == "/murmur/session" })
    XCTAssertNil(bare["Cookie"])
    _ = await page.get("/murmur/status", [.init("Cookie", "murmur_session=1.x")])
    XCTAssertEqual(upstairs.requests.last { $0.path == "/murmur/status" }?["Cookie"], "murmur_session=1.x")
  }

  func testAnAnswerArrivesAsItIsWritten() async throws {
    let upstairs = try Upstairs()
    let sent = expectation(description: "the last piece is held back")
    upstairs.answer { _, _, wire in
      var head = HTTPHead.response(200, "OK", [.init("Content-Type", "text/event-stream"), .init("Transfer-Encoding", "chunked")])
      head.set("Connection", "close")
      wire.write(head.serialized + Data("5\r\nfirst\r\n".utf8))
      upstairs.queue.asyncAfter(deadline: .now() + 0.6) {
        sent.fulfill()
        wire.write(Data("4\r\nlast\r\n0\r\n\r\n".utf8))
        // Murmur keeps the connection open here: the relay knows the answer is over from the answer itself.
      }
    }
    let relay = try relay(to: upstairs)
    let local = Upstream(secure: false, host: "127.0.0.1", port: relay.port)
    let first = expectation(description: "the first piece arrives before the last is written")
    let whole = expectation(description: "the relay hangs up when the answer ends")
    var early = false
    var body = Data()
    Dial.open(local, queue: Page.queue) { result in
      guard case .success(let wire) = result else { return }
      wire.write(Page(relay: relay).head("GET", "/hermes/api/stream").serialized)
      func next() {
        wire.read { data, end in
          body.append(data)
          if !early, String(decoding: body, as: UTF8.self).contains("first"), !String(decoding: body, as: UTF8.self).contains("last") {
            early = true
            first.fulfill()
          }
          end != .none ? whole.fulfill() : next()
        }
      }
      next()
    }
    await fulfillment(of: [first, sent, whole], timeout: 5, enforceOrder: true)
    XCTAssertTrue(String(decoding: body, as: UTF8.self).hasSuffix("5\r\nfirst\r\n4\r\nlast\r\n0\r\n\r\n"))
  }

  func testAnUploadArrivesWhole() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { _, body, wire in
      wire.write(Upstairs.response(200, [], Data(String(body.count).utf8))) { _ in wire.finish() }
    }
    let page = Page(relay: try relay(to: upstairs))
    let photo = Data((0..<3_000_000).map { UInt8(truncatingIfNeeded: $0 &* 31) })
    let answer = await page.send(
      page.head("POST", "/hermes/api/upload", [.init("Content-Type", "application/octet-stream"), .init("Origin", "http://\(page.host)")]),
      body: photo, timeout: 15)
    XCTAssertEqual(answer.map { String(decoding: $0.body, as: UTF8.self) }, "3000000")
    XCTAssertEqual(upstairs.bodies.last, photo)
  }

  func testTheLiveConnectionRunsBothWays() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { request, _, wire in
      XCTAssertEqual(request["Upgrade"], "websocket")
      XCTAssertTrue(request.lists("Connection", "upgrade"))
      wire.write(Data("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n".utf8))
      func echo() {
        wire.read { data, end in
          if end != .none { return wire.cancel() }
          wire.write(Data("echo:".utf8) + data) { _ in echo() }
        }
      }
      echo()
    }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    let said = expectation(description: "what's said after the upgrade comes back")
    Dial.open(Upstream(secure: false, host: "127.0.0.1", port: relay.port), queue: Page.queue) { result in
      guard case .success(let wire) = result else { return }
      wire.write(page.head("GET", "/hermes/api/ws?hermes=env", [.init("Upgrade", "websocket"), .init("Connection", "Upgrade"), .init("Origin", "http://\(page.host)")]).serialized)
      var buffer = Data()
      var upgraded = false
      func next() {
        wire.read { data, end in
          buffer.append(data)
          let text = String(decoding: buffer, as: UTF8.self)
          if !upgraded, text.contains("\r\n\r\n") {
            upgraded = true
            XCTAssertTrue(text.hasPrefix("HTTP/1.1 101"))
            XCTAssertTrue(text.contains("Connection: Upgrade"))
            wire.write(Data("hello".utf8))
          }
          if text.hasSuffix("echo:hello") {
            said.fulfill()
            return wire.cancel()
          }
          if end == .none { next() }
        }
      }
      next()
    }
    await fulfillment(of: [said], timeout: 5)
    XCTAssertEqual(upstairs.requests.last?["Origin"], "http://localhost:\(upstairs.port)")
  }

  func testAMurmurThatIsAwayIsNoAnswerAtAll() async throws {
    let upstairs = try Upstairs()
    let relay = try relay(to: upstairs)
    upstairs.stop()
    let page = Page(relay: relay)
    // As a browser sees a server that's down, so the page's own "out of reach" takes over (src/state/reach.ts).
    let call = await page.get("/murmur/session")
    XCTAssertNil(call)
    // With nothing kept, a screen is the app's own page, and it knows why it's there.
    let screen = await page.open("/chat/1")
    XCTAssertEqual(screen?.status, 503)
    let state = await page.get("/__app/api/state")
    XCTAssertEqual(state?.json?["reach"] as? String, "unreachable")
  }

  func testAMurmurTheCarrierCantReachIsNoAnswerAtAllUntilItCanAgain() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { _ in (200, [], "ok") }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    relay.direct.place(XCTestCase.murmurID, at: nil)
    let screen = await page.open("/chat/1")
    XCTAssertEqual(screen?.status, 503)
    XCTAssertTrue(upstairs.requests.isEmpty)

    relay.direct.place(XCTestCase.murmurID, at: upstairs.upstream)
    let back = await page.open("/chat/1")
    XCTAssertEqual(back?.text, "ok")
    let state = await page.get("/__app/api/state")
    XCTAssertTrue(state?.json?["reach"] is NSNull)
  }

  // ── Grown apart ───────────────────────────────────────────────────────────

  /// A screen from a Murmur that says the given versions, and what the app's own page then says about it.
  private func screen(saying headers: [HTTPHead.Header]) async throws -> (answer: Answer?, reach: Any?, call: Answer?) {
    let upstairs = try Upstairs()
    // (Held until the test is over: the app may be looked at for keeping after this returns.)
    addTeardownBlock { upstairs.stop() }
    upstairs.answer { _ in (200, [.init("Content-Type", "text/html")] + headers, "<!doctype html>murmur") }
    let page = Page(relay: try relay(to: upstairs, shell: try ownPage()))
    let answer = await page.open("/chat/1")
    let state = await page.get("/__app/api/state")
    let call = await page.get("/murmur/session")
    return (answer, state?.json?["reach"], call)
  }

  func testAMurmurNewerThanTheAppTakesIsShownAsTheAppsOwnPage() async throws {
    let (answer, reach, call) = try await screen(saying: [.init("Murmur-App-Floor", "1.0.1"), .init("Murmur-Version", "0.19.0")])
    XCTAssertEqual(answer?.text, "<!doctype html>own")
    XCTAssertEqual(reach as? String, "app-too-old")
    // Only a screen is stood in for: a call is Murmur's own answer.
    XCTAssertEqual(call?.text, "<!doctype html>murmur")
  }

  func testAMurmurOlderThanTheAppNeedsIsShownAsTheAppsOwnPage() async throws {
    let (answer, reach, _) = try await screen(saying: [.init("Murmur-App-Floor", "0.9.0"), .init("Murmur-Version", "0.17.9")])
    XCTAssertEqual(answer?.text, "<!doctype html>own")
    XCTAssertEqual(reach as? String, "murmur-too-old")
  }

  func testAMurmurAndAnAppThatStillGoTogetherAreShownAsTheyAre() async throws {
    let (answer, reach, _) = try await screen(saying: [.init("Murmur-App-Floor", "1.0.0"), .init("Murmur-Version", Relay.murmurFloor)])
    XCTAssertEqual(answer?.text, "<!doctype html>murmur")
    XCTAssertTrue(reach is NSNull)
  }

  func testAMurmurThatSaysNeitherIsTakenAsItIs() async throws {
    let (answer, reach, _) = try await screen(saying: [])
    XCTAssertEqual(answer?.text, "<!doctype html>murmur")
    XCTAssertTrue(reach is NSNull)
  }

  func testVersionsAreComparedPartByPart() {
    XCTAssertTrue(Version.older("0.17.9", than: "0.18.0"))
    XCTAssertTrue(Version.older("0.18.1-beta.2", than: "0.18.2"))
    XCTAssertTrue(Version.older("0.18.1+build.42", than: "0.18.2"))
    XCTAssertTrue(Version.older("0.18", than: "0.18.1"))
    XCTAssertFalse(Version.older("0.18.0", than: "0.18.0"))
    XCTAssertFalse(Version.older("0.18", than: "0.18.0"))
    XCTAssertFalse(Version.older("1.10.0", than: "1.9.0"))
    // One that isn't numbers, or isn't said at all, or is empty/hyphenated, is never old and never crashes.
    for bad in ["", "-", "---", "+build", "-0.1.0", "0..1", "dev", "0.-1.0"] {
      XCTAssertNil(Version.parts(bad), bad)
      XCTAssertFalse(Version.older(bad, than: "0.18.0"), bad)
      XCTAssertFalse(Version.older("0.1.0", than: bad), bad)
    }
    XCTAssertFalse(Version.older(nil, than: "0.18.0"))
    XCTAssertFalse(Version.older("0.1.0", than: nil))
  }

  func testWebSocketUpgradeAndFailClosedOwnPageChecksAndHostRestriction() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    upstairs.answer { _ in (200, [], "ok") }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    let otherOrigin = "http://127.0.0.1:\(relay.port &+ 1)"

    // WebSocket upgrade from another localhost port or without Sec-Fetch-Site/Origin/Referer is refused.
    let wsSameSite = await page.send(page.head("GET", "/hermes/api/ws", [
      .init("Upgrade", "websocket"), .init("Connection", "Upgrade"), .init("Sec-Fetch-Site", "same-site"),
    ]))
    XCTAssertEqual(wsSameSite?.status, 403)
    let wsOtherOrigin = await page.send(page.head("GET", "/hermes/api/ws", [
      .init("Upgrade", "websocket"), .init("Connection", "Upgrade"), .init("Origin", otherOrigin),
    ]))
    XCTAssertEqual(wsOtherOrigin?.status, 403)
    let wsNoHeaders = await page.send(page.head("GET", "/hermes/api/ws", [
      .init("Upgrade", "websocket"), .init("Connection", "Upgrade"),
    ]))
    XCTAssertEqual(wsNoHeaders?.status, 403)
    let upgradeHeaderOnly = await page.send(page.head("GET", "/hermes/api/ws", [.init("Upgrade", "websocket")]))
    XCTAssertEqual(upgradeHeaderOnly?.status, 403)

    // Fail-closed isOwnPages on mutating POST and /__app/api/* when both Sec-Fetch-Site and Origin/Referer are absent.
    let barePost = await page.send(page.head("POST", "/murmur/login"), body: Data("{}".utf8))
    XCTAssertEqual(barePost?.status, 403)
    let bareAPI = await page.send(page.head("GET", "/__app/api/state"))
    XCTAssertEqual(bareAPI?.status, 403)

    // Guarded relay restricts Host to 127.0.0.1:<port> only (rejects localhost:<port>).
    let localhostHost = await page.send(page.head("GET", "/murmur/session", host: "localhost:\(relay.port)"))
    XCTAssertEqual(localhostHost?.status, 403)
    XCTAssertTrue(upstairs.requests.isEmpty)

    // Same-origin Referer is accepted when Sec-Fetch-Site and Origin are absent; lookalike prefix is rejected.
    let badReferer = await page.send(page.head("POST", "/murmur/login", [.init("Referer", "http://\(page.host)0/page")]), body: Data("{}".utf8))
    XCTAssertEqual(badReferer?.status, 403)
    let goodReferer = await page.send(page.head("POST", "/murmur/login", [.init("Referer", "http://\(page.host)/settings")]), body: Data("{}".utf8))
    XCTAssertEqual(goodReferer?.status, 200)
    XCTAssertEqual(upstairs.requests.last?["Referer"], "http://localhost:\(upstairs.port)/settings")
  }

  func testUnauthenticatedReturnRejectsUpgradeAndStripsHeadersAndSetCookies() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    upstairs.answer { _ in
      (200, [.init("Set-Cookie", "murmur_session=hijack; Path=/")], "returned")
    }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)

    // Upgrade on unauthenticated return is refused.
    let wsReturn = await page.send(page.head("GET", "/murmur/sign-in/return?code=1", [
      .init("Upgrade", "websocket"), .init("Connection", "Upgrade"), .init("Origin", "http://\(page.host)"),
    ], cookie: false))
    XCTAssertEqual(wsReturn?.status, 403)
    let connUpgrade = await page.send(page.head("GET", "/hermes/api/mcp/oauth/callback/notion?code=1", [
      .init("Connection", "keep-alive, upgrade"),
    ], cookie: false))
    XCTAssertEqual(connUpgrade?.status, 403)
    XCTAssertTrue(upstairs.requests.isEmpty)

    // Legitimate unauthenticated return strips ambient Cookie, Origin, Referer, X-Murmur-Hermes AND strips all outgoing Set-Cookie.
    let ok = await page.send(page.head("GET", "/murmur/sign-in/return?code=1", [
      .init("Cookie", "murmur_session=ambient"),
      .init("Origin", "https://idp.example"),
      .init("Referer", "https://idp.example/auth"),
      .init("X-Murmur-Hermes", "h1"),
    ], cookie: false))
    XCTAssertEqual(ok?.status, 200)
    XCTAssertEqual(ok?.head.all("Set-Cookie"), [])
    let seen = try XCTUnwrap(upstairs.requests.last)
    XCTAssertNil(seen["Cookie"])
    XCTAssertNil(seen["Origin"])
    XCTAssertNil(seen["Referer"])
    XCTAssertNil(seen["X-Murmur-Hermes"])
  }

  func testCookieSanitizationServerTimingAndLoopbackLocationBlocking() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    upstairs.answer { request in
      switch request.path {
      case "/cookies":
        return (200, [
          .init("Server-Timing", "murmur-kept"),
          .init("Set-Cookie", "murmur_app=stolen; Path=/"),
          .init("Set-Cookie", "MURMUR_APP = stolen2; Path=/"),
          .init("Set-Cookie", "__host-lower=1; Path=/; Secure"),
          .init("Set-Cookie", "__SECURE-upper=1; Path=/; Secure"),
          .init("Set-Cookie", "sess=ok; Domain = evil.com; Secure=1; Partitioned; HttpOnly; Path=/"),
        ], "ok")
      default:
        let target = URLComponents(string: request.target)?.queryItems?.first { $0.name == "loc" }?.value ?? ""
        return (302, [.init("Location", target)], "")
      }
    }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)

    let cookies = await page.get("/cookies")
    XCTAssertEqual(cookies?.status, 200)
    XCTAssertNil(cookies?.head["Server-Timing"])
    XCTAssertEqual(cookies?.head.all("Set-Cookie"), ["sess=ok; HttpOnly; Path=/"])

    // Every loopback / unspecified redirect targeting anything other than the relay's own origin is stripped.
    let blockedLocations = [
      "http://127.0.0.1:9999/secret",
      "http://127.1.2.3:8080/",
      "http://localhost:8080/admin",
      "http://sub.localhost/admin",
      "http://0.0.0.0:8000/",
      "http://[::1]:8080/",
      "http://[::]:8080/",
      "http://[::ffff:127.0.0.1]:8080/",
      "http://[::ffff:7f00:1]:8080/",
      "//127.0.0.1:9999/x",
      "\\\\localhost:8080/x",
      "/\\127.0.0.1:9999/x",
      "http://%31%32%37.0.0.1:9999/",
      "http://127.0.0.1%09:9999/",
      "http://\t127.0.0.1:9999/",
      "http://2130706433:9999/",
      "http://0x7f000001:9999/",
      "http://0177.0.0.1:9999/",
      "http://127.1:9999/",
      "https://127.0.0.1:\(relay.port)/x",
      "http://user@127.0.0.1:\(relay.port)/x",
    ]
    for loc in blockedLocations {
      let q = loc.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!
      let res = await page.get("/redir?loc=\(q)")
      XCTAssertEqual(res?.status, 302, loc)
      XCTAssertNil(res?.head["Location"], "should strip loopback Location: \(loc)")
    }

    // Relative path and relay's own origin remain allowed.
    let rel = await page.get("/redir?loc=%2Fchat%2F1")
    XCTAssertEqual(rel?.head["Location"], "/chat/1")
    let ownLoc = "http://127.0.0.1:\(relay.port)/chat/2".addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed)!
    let ownRes = await page.get("/redir?loc=\(ownLoc)")
    XCTAssertEqual(ownRes?.head["Location"], "http://127.0.0.1:\(relay.port)/chat/2")
  }

  func testPrematureEOFInAskSendAndCoalesced1xxResponses() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    let relay = try relay(to: upstairs)
    let dial = try XCTUnwrap(relay.queue.sync { relay.saved.flatMap { relay.dial($0) } })

    // 1. Premature EOF on Content-Length MUST fail (never poison cache with truncated body).
    upstairs.answer { _, _, wire in
      wire.write(Data("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nshort".utf8)) { _ in wire.finish() }
    }
    let truncatedLength = await Ask.send(via: dial, "GET", "/a", queue: relay.queue)
    XCTAssertEqual(try? truncatedLength.get().status, nil)

    // 2. Premature EOF on Transfer-Encoding: chunked MUST fail.
    upstairs.answer { _, _, wire in
      wire.write(Data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n".utf8)) { _ in wire.finish() }
    }
    let truncatedChunk = await Ask.send(via: dial, "GET", "/b", queue: relay.queue)
    XCTAssertEqual(try? truncatedChunk.get().status, nil)

    // 3. Unframed close-delimited (.untilClose) succeeds on clean EOF.
    upstairs.answer { _, _, wire in
      wire.write(Data("HTTP/1.1 200 OK\r\n\r\nwhole-until-close".utf8)) { _ in wire.finish() }
    }
    let untilClose = await Ask.send(via: dial, "GET", "/c", queue: relay.queue)
    XCTAssertEqual(try? untilClose.get().text, "whole-until-close")

    // 4. The same answer MUST fail when the connection breaks instead of ending.
    let brokenOff = await Ask.send(via: { queue, _, done in
      done(.success((wire: Wire(BrokenOff(after: "HTTP/1.1 200 OK\r\n\r\npartial"), queue: queue), as: upstairs.upstream)))
    }, "GET", "/c", queue: relay.queue)
    XCTAssertEqual(try? brokenOff.get().status, nil)

    // 5. More than eight 1xx responses in a row MUST fail.
    upstairs.answer { _, _, wire in
      let hints = String(repeating: "HTTP/1.1 103 Early Hints\r\n\r\n", count: 9)
      wire.write(Data((hints + "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").utf8)) { _ in wire.finish() }
    }
    let onlyHints = await Ask.send(via: dial, "GET", "/d", queue: relay.queue)
    XCTAssertEqual(try? onlyHints.get().status, nil)

    // 6. Coalesced 103 Early Hints + 200 OK in a single write completes without waiting for the connection to close,
    //    and without what's past its Content-Length (both Ask and Exchange).
    upstairs.answer { _, _, wire in
      let coalesced = "HTTP/1.1 103 Early Hints\r\nLink: </a.js>; rel=preload\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\ndoneTRAILING"
      wire.write(Data(coalesced.utf8)) { _ in upstairs.queue.asyncAfter(deadline: .now() + 10) { wire.finish() } }
    }
    let began = Date()
    let askCoalesced = await Ask.send(via: dial, "GET", "/e", queue: relay.queue)
    XCTAssertEqual(try? askCoalesced.get().status, 200)
    XCTAssertEqual(try? askCoalesced.get().text, "done")

    let page = Page(relay: relay)
    let local = Upstream(secure: false, host: "127.0.0.1", port: relay.port)
    let exchangeText: String? = await withCheckedContinuation { continuation in
      Dial.open(local, queue: Page.queue) { result in
        guard case .success(let wire) = result else { return continuation.resume(returning: nil) }
        wire.write(page.head("GET", "/f").serialized)
        var raw = Data()
        func more() {
          wire.read { data, end in
            raw.append(data)
            if end != .none {
              continuation.resume(returning: String(decoding: raw, as: UTF8.self))
            } else {
              more()
            }
          }
        }
        more()
      }
    }
    XCTAssertTrue(exchangeText?.contains("HTTP/1.1 103 Early Hints") == true)
    XCTAssertTrue(exchangeText?.contains("HTTP/1.1 200 OK") == true)
    XCTAssertTrue(exchangeText?.hasSuffix("\r\n\r\ndone") == true)
    XCTAssertLessThan(Date().timeIntervalSince(began), 10)
  }

  func testTCPHalfCloseAllowsInFlightResponseToComplete() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    upstairs.answer { _, body, wire in
      // Delay response after receiving full request + client FIN.
      upstairs.queue.asyncAfter(deadline: .now() + 0.15) {
        wire.write(Upstairs.response(200, [], Data("got:\(String(decoding: body, as: UTF8.self))".utf8))) { _ in
          wire.finish()
        }
      }
    }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    let local = Upstream(secure: false, host: "127.0.0.1", port: relay.port)

    let response: Answer? = await withCheckedContinuation { continuation in
      Dial.open(local, queue: Page.queue) { result in
        guard case .success(let wire) = result else { return continuation.resume(returning: nil) }
        var head = page.head("POST", "/hermes/api/echo", [.init("Origin", "http://\(page.host)")])
        let payload = Data("half-closed".utf8)
        head.set("Content-Length", String(payload.count))
        wire.write(head.serialized + payload) { _ in
          // Client cleanly half-closes its write side (TCP FIN) immediately after sending request!
          wire.finishWriting()
        }
        var buffer = Data()
        func more() {
          wire.read { data, end in
            buffer.append(data)
            guard end != .none else { return more() }
            guard case .head(let h, let rest) = HTTPHead.parse(buffer) else { return continuation.resume(returning: nil) }
            var tracker = BodyTracker(BodyFraming.response(h, to: "POST"))
            continuation.resume(returning: Answer(head: h, body: tracker.consume(rest)))
          }
        }
        more()
      }
    }
    XCTAssertEqual(response?.status, 200)
    XCTAssertEqual(response?.text, "got:half-closed")
  }

  /// A request and its end can also arrive in one piece, as they do when this device is busy.
  func testTheEndOfARequestCanComeAlongWithIt() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    upstairs.answer { _, body, wire in
      upstairs.queue.asyncAfter(deadline: .now() + 0.15) {
        wire.write(Upstairs.response(200, [], Data("got:\(String(decoding: body, as: UTF8.self))".utf8))) { _ in wire.finish() }
      }
    }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    var head = page.head("POST", "/hermes/api/echo", [.init("Origin", "http://\(page.host)")])
    head.set("Content-Length", "8")
    let connection = NWConnection(host: "127.0.0.1", port: .init(rawValue: relay.port)!, using: .tcp)
    connection.start(queue: Page.queue)
    connection.send(content: head.serialized + Data("together".utf8), contentContext: .finalMessage, isComplete: true, completion: .idempotent)

    let said: String = await withCheckedContinuation { continuation in
      let wire = Wire(connection)
      var buffer = Data()
      func more() {
        wire.read { data, end in
          buffer.append(data)
          end == .none ? more() : continuation.resume(returning: String(decoding: buffer, as: UTF8.self))
        }
      }
      more()
    }
    XCTAssertTrue(said.hasPrefix("HTTP/1.1 200"), said)
    XCTAssertTrue(said.hasSuffix("got:together"), said)
  }

  func testCrossServerCallbacksAreIgnoredAfterSwitchingServers() async throws {
    let a = try Upstairs()
    let b = try Upstairs()
    addTeardownBlock { a.stop(); b.stop() }
    a.answer { _ in (200, [], "a") }
    b.answer { _ in (200, [], "b") }
    let idA = String(repeating: "a1", count: 32)
    let idB = String(repeating: "b2", count: 32)
    let relay = try relay()
    relay.direct.place(idA, at: a.upstream)
    relay.direct.place(idB, at: b.upstream)
    relay.queue.sync {
      relay.open(Server(remote: Remote(id: idA, port: a.port)))
      relay.open(Server(remote: Remote(id: idB, port: b.port)))
    }
    // Current server is B; stale callbacks for A must be ignored so A's cookies/reach never bleed into B.
    relay.queue.sync {
      relay.noteAsked(of: idA, cookies: "murmur_session=from-a")
      relay.answered(idA)
      relay.noteFailed(for: idA)
      XCTAssertFalse(relay.justFailed)
      relay.noteReach(.unreachable, for: idA)
      XCTAssertNil(relay.reach)
    }
    // An activity call to current server B must NOT carry A's cookie.
    _ = await relay.activity("POST", address: "https://push.example/apns-live/11", tag: "murmur:chat:1")
    XCTAssertNil(b.requests.last?["Cookie"])
  }

  func testCorruptMurmursJSONIsNotWipedAndStartAsyncWorks() async throws {
    let dir = folder()
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let file = dir.appendingPathComponent("murmurs.json")
    let corrupt = Data("{corrupt".utf8)
    try corrupt.write(to: file)

    let r = Relay(app: .init(platform: "ios", device: "iPhone", version: "1.0"), shell: nil, storage: dir)
    XCTAssertNil(r.server)
    r.queue.sync { r.forget() }
    // Corrupt murmurs.json must NOT be wiped.
    XCTAssertEqual(try Data(contentsOf: file), corrupt)

    try await r.startAsync()
    defer { r.stop() }
    XCTAssertGreaterThan(r.port, 0)
  }
}

/// An answer whose connection breaks partway, which a stand-in Murmur's own can't be made to do.
private final class BrokenOff: Carried, @unchecked Sendable {
  private var said: Data?
  init(after said: String) { self.said = Data(said.utf8) }

  func read() async throws -> Data {
    guard let next = said else { throw DialError.unreachable }
    said = nil
    return next
  }
  func write(_ data: Data) async throws {}
  func finish() async {}
  func cancel() {}
}

final class KeptTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 0.05
    Keeper.pause = 0
  }

  private func murmur(
    _ upstairs: Upstairs, version: String = "v1", pageTakes: TimeInterval = 0, saying: [HTTPHead.Header] = [], away: @escaping () -> Int? = { nil }
  ) {
    let respond = { (request: HTTPHead) -> (status: Int, headers: [HTTPHead.Header], body: String) in
      if let status = away() { return (status, [], "the proxy says no") }
      switch request.path {
      case "/murmur/shell.json": return (404, [], "")
      case "/sw.js": return (200, [.init("Content-Type", "text/javascript")], "// worker\nconst SHELL = {\"version\":\"\(version)\",\"files\":[\"/assets/app-1.js\",\"/assets/only-\(version).js\",\"/icon.svg\"]}\nrest()\n")
      case "/assets/app-1.js", "/assets/only-\(version).js": return (200, [.init("Content-Type", "text/javascript; charset=utf-8")], "app(\(version))")
      case let path where path.hasPrefix("/assets/"): return (404, [], "")
      case "/icon.svg": return (200, [.init("Content-Type", "image/svg+xml")], "<svg/>")
      case "/murmur/session": return (200, [.init("Content-Type", "application/json")], "{\"required\":false,\"signedIn\":true}")
      default: return (200, [.init("Content-Type", "text/html; charset=utf-8")] + saying, "<!doctype html>\(version)")
      }
    }
    upstairs.answer { [queue = upstairs.queue] request, _, wire in
      let reply = respond(request)
      queue.asyncAfter(deadline: .now() + (request.path == "/" ? pageTakes : 0)) {
        wire.write(Upstairs.response(reply.status, reply.headers, Data(reply.body.utf8))) { _ in wire.finish() }
      }
    }
  }

  func testTheAppIsKeptAndOpensWhenMurmurIsAway() async throws {
    let upstairs = try Upstairs()
    murmur(upstairs)
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)

    let fresh = await page.open("/", [.init("Cookie", "murmur_session=1.x")])
    XCTAssertEqual(fresh.map { String(decoding: $0.body, as: UTF8.self) }, "<!doctype html>v1")
    XCTAssertNil(fresh?.head["Server-Timing"])
    await eventually("the build is kept") { relay.queue.sync { relay.kept?.version } == "v1" }
    // Fetched with the cookies the page had, signed in as the page is.
    XCTAssertEqual(upstairs.requests.first { $0.path == "/assets/app-1.js" }?["Cookie"], "murmur_session=1.x")

    let asked = upstairs.requests.count
    let file = await page.get("/assets/app-1.js")
    XCTAssertEqual(file.map { String(decoding: $0.body, as: UTF8.self) }, "app(v1)")
    XCTAssertEqual(file?.head["Content-Type"], "text/javascript; charset=utf-8")
    XCTAssertEqual(file?.head["Cache-Control"], "public, max-age=31536000, immutable")
    XCTAssertEqual(upstairs.requests.count, asked, "a kept file isn't asked of Murmur again")

    upstairs.stop()
    let kept = await page.open("/chat/1")
    XCTAssertEqual(kept.map { String(decoding: $0.body, as: UTF8.self) }, "<!doctype html>v1")
    XCTAssertEqual(kept?.head["Server-Timing"], "murmur-kept")
    let icon = await page.get("/icon.svg")
    XCTAssertEqual(icon?.status, 200)
    // Hermes and Murmur's own server are never answered from the device.
    let call = await page.get("/murmur/session")
    XCTAssertNil(call)
    let state = await page.get("/__app/api/state")
    XCTAssertTrue(state?.json?["reach"] is NSNull)
  }

  func testTheKeptPageOpensWhenMurmurIsSlowOrSomethingInFrontSaysItsAway() async throws {
    let upstairs = try Upstairs()
    var status: Int?
    murmur(upstairs) { status }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    _ = await page.open("/")
    await eventually("the build is kept") { relay.queue.sync { relay.kept?.version } == "v1" }

    status = 502
    let proxied = await page.open("/")
    XCTAssertEqual(proxied?.head["Server-Timing"], "murmur-kept")
    // A file that isn't the app's is Murmur's to answer, whatever it says.
    let call = await page.get("/murmur/session")
    XCTAssertEqual(call?.status, 502)

    upstairs.answer { _, _, _ in }  // Picks up, and says nothing.
    let started = Date()
    let slow = await page.open("/")
    XCTAssertEqual(slow?.head["Server-Timing"], "murmur-kept")
    XCTAssertLessThan(Date().timeIntervalSince(started), 2)
  }

  func testANewBuildTakesTheOldOnesPlaceOnceItIsWhole() async throws {
    let upstairs = try Upstairs()
    murmur(upstairs)
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    _ = await page.open("/")
    await eventually("v1 is kept") { relay.queue.sync { relay.kept?.version } == "v1" }

    murmur(upstairs, version: "v2")
    _ = await page.open("/")
    await eventually("v2 is kept") { relay.queue.sync { relay.kept?.version } == "v2" }
    let file = await page.get("/assets/app-1.js")
    XCTAssertEqual(file.map { String(decoding: $0.body, as: UTF8.self) }, "app(v2)")
  }

  /// The page on screen can be from the build that was just replaced, and ask for a part of it only now.
  func testTheOldBuildStaysUntilThePageItMayHaveOpenedIsGone() async throws {
    let upstairs = try Upstairs()
    murmur(upstairs)
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    _ = await page.open("/")
    await eventually("v1 is kept") { relay.queue.sync { relay.kept?.version } == "v1" }

    murmur(upstairs, version: "v2")
    _ = await page.open("/")
    await eventually("v2 is kept") { relay.queue.sync { relay.kept?.version } == "v2" }
    let old = await page.get("/assets/only-v1.js")
    XCTAssertEqual(old?.text, "app(v1)")
    let new = await page.get("/assets/only-v2.js")
    XCTAssertEqual(new?.text, "app(v2)")

    _ = await page.open("/")
    await eventually("v1 is gone") { await page.get("/assets/only-v1.js")?.status == 404 }
    let kept = await page.get("/assets/only-v2.js")
    XCTAssertEqual(kept?.text, "app(v2)")
  }

  /// A Murmur whose page always comes too late, as over a slow connection: what's kept of it is one opening behind at most.
  func testTheNewBuildIsKeptThoughMurmursOwnPageNeverOpens() async throws {
    let upstairs = try Upstairs()
    murmur(upstairs)
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    _ = await page.open("/")
    await eventually("v1 is kept") { relay.queue.sync { relay.kept?.version } == "v1" }

    for (version, before) in [("v2", "v1"), ("v3", "v2")] {
      murmur(upstairs, version: version, pageTakes: 1)
      let opened = await page.open("/")
      XCTAssertEqual(opened?.text, "<!doctype html>\(before)")
      XCTAssertEqual(opened?.head["Server-Timing"], "murmur-kept")
      try await Task.sleep(nanoseconds: 200_000_000)
      XCTAssertEqual(relay.queue.sync { relay.kept?.version }, before, "nothing is fetched until Murmur answers")
      // The page goes on to ask for what it shows, and gets it once the connection is there.
      relay.connected(Self.murmurID)
      let session = await page.get("/murmur/session")
      XCTAssertEqual(session?.status, 200)
      await eventually("\(version) is kept") { relay.queue.sync { relay.kept?.version } == version }
      // Waiting longer for the page wouldn't have brought it.
      XCTAssertEqual(relay.server?.away, true)
    }
  }

  func testAMurmurThatWouldHaveAnsweredInTimeIsGivenTheUsualWaitAgain() async throws {
    Relay.patience = 3
    let upstairs = try Upstairs()
    murmur(upstairs)
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    _ = await page.open("/")
    await eventually("v1 is kept") { relay.queue.sync { relay.kept?.version } == "v1" }
    // Out of reach once, as on the way through a tunnel.
    relay.direct.place(Self.murmurID, at: nil)
    let missed = await page.open("/")
    XCTAssertEqual(missed?.head["Server-Timing"], "murmur-kept")
    XCTAssertEqual(relay.server?.away, true)

    relay.direct.place(Self.murmurID, at: upstairs.upstream)
    murmur(upstairs, version: "v2", pageTakes: 1.5)
    let started = Date()
    let opened = await page.open("/")
    XCTAssertEqual(opened?.text, "<!doctype html>v1")
    XCTAssertLessThan(Date().timeIntervalSince(started), 1.5, "it was away the last time, so it isn't waited for as long")
    relay.connected(Self.murmurID)
    let session = await page.get("/murmur/session")
    XCTAssertEqual(session?.status, 200)
    XCTAssertNil(relay.server?.away)
    let next = await page.open("/")
    XCTAssertEqual(next?.text, "<!doctype html>v2")
  }

  func testABuildThisAppIsTooOldForIsNotKept() async throws {
    let upstairs = try Upstairs()
    murmur(upstairs)
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    _ = await page.open("/")
    await eventually("v1 is kept") { relay.queue.sync { relay.kept?.version } == "v1" }

    murmur(upstairs, version: "v2", saying: [.init("Murmur-App-Floor", "1.1")])
    let asked = upstairs.requests.count
    _ = await page.open("/")
    await eventually("v2's page is looked at") { upstairs.requests.dropFirst(asked).contains { $0.path == KeptStore.page } }
    try await Task.sleep(nanoseconds: 200_000_000)
    XCTAssertEqual(relay.queue.sync { relay.kept?.version }, "v1")
  }

  func testASignInPageInAFilesPlaceIsNotKept() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { request in
      switch request.path {
      case "/murmur/shell.json": (404, [], "")
      case "/sw.js": (200, [], "const SHELL = {\"version\":\"v1\",\"files\":[\"/assets/app-1.js\"]}\n")
      case "/assets/app-1.js": (302, [.init("Location", "http://umbrel.local/app-auth")], "")
      default: (200, [.init("Content-Type", "text/html")], "page")
      }
    }
    let relay = try relay(to: upstairs)
    _ = await Page(relay: relay).open("/")
    await eventually("the file was asked for") { upstairs.requests.contains { $0.path == "/assets/app-1.js" } }
    try await Task.sleep(nanoseconds: 200_000_000)
    XCTAssertNil(relay.queue.sync { relay.kept?.version })
  }

  func testUnpackingChecksTheEndAndBoundsWhatComesOut() throws {
    var packed = try XCTUnwrap(Data(base64Encoded: "H4sIAAAAAAAAA8vPSwUA8YZsegMAAAA="))
    XCTAssertEqual(Keeper.unpack(packed, limit: 3), Data("one".utf8))
    XCTAssertNil(Keeper.unpack(packed, limit: 2))
    XCTAssertNil(Keeper.unpack(packed.dropLast()))
    packed[packed.count - 8] ^= 1
    XCTAssertNil(Keeper.unpack(packed))
  }

  func testKeepingAnUpdateRechecksOldAndInterruptedFiles() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    let js = "/app.js", icon = "/icon.png"
    func serve(_ version: String, _ script: String, interrupt: Bool = false) {
      let files = [js: script, icon: "picture", KeptStore.page: "<html>\(version)"]
      let entries = files.map { path, body in
        #"{"path":"\#(path)","sha256":"\#(Build.sha256Hex(Data(body.utf8)))"}"#
      }
      let manifest = #"{"version":"\#(version)","files":[\#(entries.joined(separator: ","))]}"#
      upstairs.answer { request, _, wire in
        let path = request.path
        let data: Data
        let headers: [HTTPHead.Header]
        switch path {
        case js:
          data = Data(base64Encoded: script == "one" ? "H4sIAAAAAAAAA8vPSwUA8YZsegMAAAA=" : "H4sIAAAAAAAAAyspzwcAZorKEQMAAAA=")!
          headers = [.init("Content-Type", "text/javascript"), .init("Content-Encoding", "gzip")]
        case icon:
          data = Data("picture".utf8)
          headers = [.init("Content-Type", "image/png")]
        case "/murmur/shell.json":
          data = Data(manifest.utf8)
          headers = [.init("Content-Type", "application/json")]
        default:
          data = Data("<html>\(version)".utf8)
          headers = [.init("Content-Type", "text/html")]
        }
        let status = interrupt && path == KeptStore.page ? 503 : 200
        wire.write(Upstairs.response(status, headers, data)) { _ in wire.finish() }
      }
    }
    func open(_ version: String) async {
      _ = await page.open("/")
      await eventually("kept \(version)") { relay.queue.sync { relay.kept?.version == version } }
    }
    serve("a", "one")
    await open("a")
    XCTAssertEqual(upstairs.requests.first { $0.path == js }?["Accept-Encoding"], "gzip")
    XCTAssertEqual(upstairs.requests.first { $0.path == KeptStore.page }?["Accept-Encoding"], "gzip")
    XCTAssertEqual(upstairs.requests.first { $0.path == icon }?["Accept-Encoding"], "identity")
    serve("b", "one")
    await open("b")
    XCTAssertEqual(upstairs.requests.filter { $0.path == js || $0.path == icon }.count, 2)
    XCTAssertEqual(relay.queue.sync { relay.kept?.file(js)?.type }, "text/javascript")
    serve("c", "two", interrupt: true)
    _ = await page.open("/")
    await eventually("page was requested last") { upstairs.requests.filter { $0.path == KeptStore.page }.count == 3 }
    try relay.queue.sync {
      XCTAssertEqual(relay.kept?.version, "b")
      XCTAssertEqual(relay.kept?.page?.data, Data("<html>b".utf8))
      try relay.kept?.store(js, Data("wrong".utf8), in: "c")
    }
    serve("c", "two")
    await open("c")
    XCTAssertEqual(relay.queue.sync { relay.kept?.file(js)?.data }, Data("two".utf8))
    XCTAssertEqual(upstairs.requests.filter { $0.path == js }.count, 3)
    try relay.queue.sync { try relay.kept?.store(icon, Data("wrong".utf8), in: "c") }
    serve("d", "two")
    await open("d")
    XCTAssertEqual(upstairs.requests.filter { $0.path == icon }.count, 2)
    XCTAssertEqual(relay.queue.sync { relay.kept?.file(icon)?.data }, Data("picture".utf8))
  }

  func testShellManifestVerifiesSHA256AndRejectsMismatch() async throws {
    let jsBody = Data("console.log('verified')".utf8)
    let pageBody = Data("<!doctype html>verified".utf8)
    let goodJS = Build.sha256Hex(jsBody)
    let goodPage = Build.sha256Hex(pageBody)
    let badHash = String(repeating: "0", count: 64)

    // 1. Matching SHA-256 digests keep the build and serve offline without ever requesting /sw.js.
    let goodUpstairs = try Upstairs()
    addTeardownBlock { goodUpstairs.stop() }
    goodUpstairs.answer { request in
      switch request.path {
      case "/murmur/shell.json":
        let json = #"{"version":"m1","files":[{"path":"/assets/app.js","sha256":"\#(goodJS)"},{"path":"/index.html","sha256":"\#(goodPage)"}]}"#
        return (200, [.init("Content-Type", "application/json")], json)
      case "/assets/app.js":
        return (200, [.init("Content-Type", "text/javascript")], String(decoding: jsBody, as: UTF8.self))
      default:
        return (200, [.init("Content-Type", "text/html; charset=utf-8")], String(decoding: pageBody, as: UTF8.self))
      }
    }
    let goodRelay = try relay(to: goodUpstairs)
    let goodPageClient = Page(relay: goodRelay)
    _ = await goodPageClient.open("/")
    await eventually("manifest build is kept") { goodRelay.queue.sync { goodRelay.kept?.version } == "m1" }
    XCTAssertFalse(goodUpstairs.requests.contains { $0.path == "/sw.js" })
    goodUpstairs.stop()
    let offline = await goodPageClient.open("/chat/1")
    XCTAssertEqual(offline?.text, "<!doctype html>verified")
    XCTAssertEqual(offline?.head["Server-Timing"], "murmur-kept")

    // 2. Mismatched SHA-256 digest rejects the asset and does NOT finish keeping the build.
    let badUpstairs = try Upstairs()
    addTeardownBlock { badUpstairs.stop() }
    badUpstairs.answer { request in
      switch request.path {
      case "/murmur/shell.json":
        let json = #"{"version":"m2","files":[{"path":"/assets/app.js","sha256":"\#(badHash)"}]}"#
        return (200, [.init("Content-Type", "application/json")], json)
      case "/assets/app.js":
        return (200, [.init("Content-Type", "text/javascript")], "tampered()")
      default:
        return (200, [.init("Content-Type", "text/html; charset=utf-8")], "<!doctype html>ok")
      }
    }
    let badRelay = try relay(to: badUpstairs)
    _ = await Page(relay: badRelay).open("/")
    await eventually("tampered asset was requested") { badUpstairs.requests.contains { $0.path == "/assets/app.js" } }
    try await Task.sleep(nanoseconds: 200_000_000)
    XCTAssertNil(badRelay.queue.sync { badRelay.kept?.version })
  }

  func testMissingChecksBothDiskFileAndNotedTypesAndForgetCancelsKeeper() throws {
    let root = folder()
    let store = KeptStore(root: root)
    let build = Build(version: "v1", files: ["/assets/a.js", "/assets/b.js"])
    // Simulate mid-batch crash: a.js written to disk BEFORE types.json noted it.
    try store.store("/assets/a.js", Data("a".utf8), in: "v1")
    // Both a.js (missing from types.json) and b.js (missing from disk) MUST still be reported missing!
    XCTAssertEqual(store.missing(build), ["/assets/a.js", "/assets/b.js"])
    store.note(types: ["/assets/a.js": "text/javascript"], in: "v1")
    XCTAssertEqual(store.missing(build), ["/assets/b.js"])

    // Once forgotten, further writes are rejected and cannot resurrect deleted directory.
    store.forget()
    XCTAssertTrue(store.forgotten)
    XCTAssertThrowsError(try store.store("/assets/b.js", Data("b".utf8), in: "v1"))
    XCTAssertThrowsError(try store.finish(build, types: ["/assets/a.js": "text/javascript"]))
    store.note(types: ["/assets/b.js": "text/javascript"], in: "v1")
    XCTAssertFalse(FileManager.default.fileExists(atPath: root.path))
  }

  func testForgettingAMurmurLetsItsAppGo() async throws {
    let upstairs = try Upstairs()
    murmur(upstairs)
    let relay = try relay(to: upstairs)
    let page = Page(relay: relay)
    _ = await page.open("/")
    await eventually("the build is kept") { relay.queue.sync { relay.kept?.version } == "v1" }

    let forgot = await page.post("/__app/api/forget", json: [:])
    XCTAssertEqual(forgot?.status, 200)
    XCTAssertNil(relay.server)
    let screen = await page.open("/chat/1")
    XCTAssertEqual(screen?.status, 302)
    XCTAssertEqual(screen?.head["Location"], "/__app/")
  }

  func testForgettingAMurmurWhileItsAppIsStillArrivingKeepsNoneOfIt() async throws {
    let upstairs = try Upstairs()
    addTeardownBlock { upstairs.stop() }
    let asked = expectation(description: "the app's file is asked for")
    var arrive = {}
    upstairs.answer { request, _, wire in
      let reply = { (type: String, body: String) in
        wire.write(Upstairs.response(200, [.init("Content-Type", type)], Data(body.utf8))) { _ in wire.finish() }
      }
      switch request.path {
      case "/murmur/shell.json":
        let hash = Build.sha256Hex(Data("app()".utf8))
        reply("application/json", #"{"version":"v1","files":[{"path":"/assets/app-1.js","sha256":"\#(hash)"}]}"#)
      case "/assets/app-1.js":
        arrive = { reply("text/javascript", "app()") }
        asked.fulfill()
      default:
        reply("text/html", "<!doctype html>v1")
      }
    }
    let storage = folder()
    let relay = try relay(to: upstairs, storage: storage)
    _ = await Page(relay: relay).open("/")
    await fulfillment(of: [asked], timeout: 5)

    // Another Murmur is open by the time this one is forgotten.
    relay.queue.sync {
      relay.open(Server(remote: Remote(id: String(repeating: "d4", count: 32), port: upstairs.port)))
      relay.forget(Self.murmurID)
    }
    upstairs.queue.sync { arrive() }
    try await Task.sleep(nanoseconds: 300_000_000)
    XCTAssertFalse(FileManager.default.fileExists(atPath: storage.appendingPathComponent("kept/\(Self.murmurID)").path))
  }
}

final class ShellTests: XCTestCase {
  func testTheAppsOwnPageAndItsFiles() async throws {
    let shellDir = try ownPage()
    // Add an SVG file, a subdirectory, and a symlink escaping the shell root.
    try Data("<svg xmlns=\"http://www.w3.org/2000/svg\"/>".utf8).write(to: shellDir.appendingPathComponent("assets/logo.svg"))
    try FileManager.default.createDirectory(at: shellDir.appendingPathComponent("assets/dir.d"), withIntermediateDirectories: true)
    let outsideSecret = folder().appendingPathComponent("secret.txt")
    try FileManager.default.createDirectory(at: outsideSecret.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("top-secret".utf8).write(to: outsideSecret)
    try FileManager.default.createSymbolicLink(at: shellDir.appendingPathComponent("assets/leak.js"), withDestinationURL: outsideSecret)

    let relay = try relay(shell: shellDir)
    let page = Page(relay: relay)
    let first = await page.open("/")
    XCTAssertEqual(first?.head["Location"], "/__app/")
    let own = await page.open("/__app/")
    XCTAssertEqual(own.map { String(decoding: $0.body, as: UTF8.self) }, "<!doctype html>own")
    XCTAssertEqual(own?.head["Content-Security-Policy"], "frame-ancestors 'none'")
    let file = await page.get("/__app/assets/own-1.js")
    XCTAssertEqual(file?.head["Content-Type"], "text/javascript; charset=utf-8")
    XCTAssertEqual(file?.head["Cache-Control"], "public, max-age=31536000, immutable")
    XCTAssertEqual(file?.head["Content-Security-Policy"], "frame-ancestors 'none'")
    let svg = await page.get("/__app/assets/logo.svg")
    XCTAssertEqual(svg?.status, 200)
    XCTAssertEqual(svg?.head["Content-Type"], "image/svg+xml")
    XCTAssertEqual(svg?.head["Content-Security-Policy"], "sandbox; frame-ancestors 'none'")
    // Symlink escaping shell root and directories are refused with 404.
    let symlink = await page.get("/__app/assets/leak.js")
    XCTAssertEqual(symlink?.status, 404)
    let dir = await page.get("/__app/assets/dir.d")
    XCTAssertEqual(dir?.status, 404)
    let missing = await page.get("/__app/assets/none.js")
    XCTAssertEqual(missing?.status, 404)
    let outside = await page.get("/__app/assets/..%2F..%2Findex.html")
    XCTAssertEqual(outside?.status, 404)
    let state = await page.get("/__app/api/state")
    XCTAssertTrue(state?.json?["murmur"] is NSNull)
    XCTAssertEqual((state?.json?["murmurs"] as? [Any])?.count, 0)
    XCTAssertTrue(state?.json?["reach"] is NSNull)
    XCTAssertEqual((state?.json?["app"] as? [String: String])?["device"], "iPhone")
  }
}
