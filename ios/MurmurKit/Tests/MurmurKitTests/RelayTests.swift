import XCTest
@testable import MurmurKit

final class RelayTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 0.05
    Keeper.pause = 0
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
    let wrongCookie = await page.get("/murmur/session", [.init("Cookie", "\(Relay.cookie)=guess")], cookie: false)
    XCTAssertEqual(wrongCookie?.status, 403)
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
    // Looking is no harm from anywhere: a picture asked for by another page gets its answer.
    let looked = await page.get("/murmur/session", [.init("Sec-Fetch-Site", "same-site")])
    XCTAssertEqual(looked?.status, 200)
  }

  func testTheWayInGivesTheWebViewItsCookie() async throws {
    let relay = try relay()
    let page = Page(relay: relay)
    let entry = relay.entry(to: "/chat/1?find=a b#top")
    XCTAssertEqual(entry.host, "127.0.0.1")
    let target = entry.path + "?" + entry.query!
    let way = await page.get(target, cookie: false)
    XCTAssertEqual(way?.status, 302)
    XCTAssertEqual(way?.head["Location"], "/chat/1?find=a%20b#top")
    XCTAssertEqual(way?.head["Set-Cookie"], "\(Relay.cookie)=\(relay.secret); Path=/; HttpOnly; SameSite=Lax")
    // Nothing in the path can add a line to the answer.
    let split = await page.get("/__app/enter?key=\(relay.secret)&to=/x%0D%0ASet-Cookie:%20a=b", cookie: false)
    XCTAssertEqual(split?.head["Location"], "/x%0D%0ASet-Cookie:%20a=b")
    XCTAssertEqual(split?.head.all("Set-Cookie").count, 1)
    for bad in ["/__app/enter?key=guess&to=/", "/__app/enter?to=/", "/__app/enter?key=\(relay.secret)&to=//evil.example", "/__app/enter?key=\(relay.secret)&to=https://evil.example"] {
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
    let lookalike = await page.get("/near")
    XCTAssertEqual(lookalike?.head["Location"], "\(origin)0/x")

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
        wire.read { data, ended in
          body.append(data)
          if !early, String(decoding: body, as: UTF8.self).contains("first"), !String(decoding: body, as: UTF8.self).contains("last") {
            early = true
            first.fulfill()
          }
          ended ? whole.fulfill() : next()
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
    let answer = await page.send(page.head("POST", "/hermes/api/upload", [.init("Content-Type", "application/octet-stream")]), body: photo, timeout: 15)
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
        wire.read { data, ended in
          if ended { return wire.cancel() }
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
        wire.read { data, ended in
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
          if !ended { next() }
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
    XCTAssertTrue(Version.older("0.18", than: "0.18.1"))
    XCTAssertFalse(Version.older("0.18.0", than: "0.18.0"))
    XCTAssertFalse(Version.older("0.18", than: "0.18.0"))
    XCTAssertFalse(Version.older("1.10.0", than: "1.9.0"))
    // One that isn't numbers, or isn't said at all, is never old, and never makes another old.
    XCTAssertFalse(Version.older("dev", than: "0.18.0"))
    XCTAssertFalse(Version.older(nil, than: "0.18.0"))
    XCTAssertFalse(Version.older("0.1.0", than: "dev"))
    XCTAssertFalse(Version.older("0.1.0", than: nil))
  }
}

final class KeptTests: XCTestCase {
  override func setUp() {
    Relay.patience = 0.4
    Relay.keepAfter = 0.05
    Keeper.pause = 0
  }

  private func murmur(_ upstairs: Upstairs, version: String = "v1", away: @escaping () -> Int? = { nil }) {
    upstairs.answer { request in
      if let status = away() { return (status, [], "the proxy says no") }
      switch request.path {
      case "/sw.js": return (200, [.init("Content-Type", "text/javascript")], "// worker\nconst SHELL = {\"version\":\"\(version)\",\"files\":[\"/assets/app-1.js\",\"/icon.svg\"]}\nrest()\n")
      case "/assets/app-1.js": return (200, [.init("Content-Type", "text/javascript; charset=utf-8")], "app(\(version))")
      case "/icon.svg": return (200, [.init("Content-Type", "image/svg+xml")], "<svg/>")
      case "/murmur/session": return (200, [.init("Content-Type", "application/json")], "{\"required\":false,\"signedIn\":true}")
      default: return (200, [.init("Content-Type", "text/html; charset=utf-8")], "<!doctype html>\(version)")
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

  func testASignInPageInAFilesPlaceIsNotKept() async throws {
    let upstairs = try Upstairs()
    upstairs.answer { request in
      switch request.path {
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
}

final class ShellTests: XCTestCase {
  func testTheAppsOwnPageAndItsFiles() async throws {
    let relay = try relay(shell: try ownPage())
    let page = Page(relay: relay)
    let first = await page.open("/")
    XCTAssertEqual(first?.head["Location"], "/__app/")
    let own = await page.open("/__app/")
    XCTAssertEqual(own.map { String(decoding: $0.body, as: UTF8.self) }, "<!doctype html>own")
    let file = await page.get("/__app/assets/own-1.js")
    XCTAssertEqual(file?.head["Content-Type"], "text/javascript; charset=utf-8")
    XCTAssertEqual(file?.head["Cache-Control"], "public, max-age=31536000, immutable")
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
