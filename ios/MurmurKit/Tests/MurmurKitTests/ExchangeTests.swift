import Foundation
import XCTest
@testable import MurmurKit

/// In-memory duplex stream implementing `Carried` so `Exchange`, `Ask`, `Keeper`, `Relay`, and `Shell`
/// can be exercised end-to-end deterministically without relying on TCP sockets.
private final class MemoryCarried: Carried, @unchecked Sendable {
  private let lock = NSLock()
  private var incoming: [Result<Data, Error>] = []
  private var waiters: [CheckedContinuation<Data, Error>] = []
  private var incomingClosed = false
  private var written = Data()
  private var writeFinished = false
  private var cancelled = false
  private var onWrite: ((Data) -> Void)?
  private var onFinish: (() -> Void)?
  private var onCancel: (() -> Void)?

  init(onWrite: ((Data) -> Void)? = nil, onFinish: (() -> Void)? = nil, onCancel: (() -> Void)? = nil) {
    self.onWrite = onWrite
    self.onFinish = onFinish
    self.onCancel = onCancel
  }

  /// Feeds bytes (or empty Data for clean EOF) from the simulated peer to `read()`.
  func feed(_ data: Data) {
    let waiter: CheckedContinuation<Data, Error>? = lock.withLock {
      if !waiters.isEmpty {
        return waiters.removeFirst()
      }
      incoming.append(.success(data))
      if data.isEmpty { incomingClosed = true }
      return nil
    }
    waiter?.resume(returning: data)
  }

  /// Feeds a clean EOF from the simulated peer.
  func feedEOF() {
    feed(Data())
  }

  /// Feeds a transport error from the simulated peer.
  func feedError(_ error: Error = DialError.unreachable) {
    let allWaiters: [CheckedContinuation<Data, Error>] = lock.withLock {
      incomingClosed = true
      if !waiters.isEmpty {
        let list = waiters
        waiters.removeAll()
        return list
      }
      incoming.append(.failure(error))
      return []
    }
    for waiter in allWaiters { waiter.resume(throwing: error) }
  }

  var capturedWrites: Data { lock.withLock { written } }
  var didFinishWriting: Bool { lock.withLock { writeFinished } }
  var didCancel: Bool { lock.withLock { cancelled } }

  func read() async throws -> Data {
    enum Action {
      case immediate(Result<Data, Error>)
      case wait
    }
    let action: Action = lock.withLock {
      if !incoming.isEmpty {
        return .immediate(incoming.removeFirst())
      }
      if cancelled {
        return .immediate(.failure(DialError.unreachable))
      }
      if incomingClosed {
        return .immediate(.success(Data()))
      }
      return .wait
    }
    switch action {
    case .immediate(let result):
      return try result.get()
    case .wait:
      return try await withCheckedThrowingContinuation { continuation in
        let immediate: Result<Data, Error>? = lock.withLock {
          if !incoming.isEmpty { return incoming.removeFirst() }
          if cancelled { return .failure(DialError.unreachable) }
          if incomingClosed { return .success(Data()) }
          waiters.append(continuation)
          return nil
        }
        if let immediate { continuation.resume(with: immediate) }
      }
    }
  }

  func write(_ data: Data) async throws {
    let (cb, isCancelled): (((Data) -> Void)?, Bool) = lock.withLock {
      if cancelled { return (nil, true) }
      written.append(data)
      return (onWrite, false)
    }
    if isCancelled { throw DialError.unreachable }
    cb?(data)
  }

  func finish() async {
    let cb: (() -> Void)? = lock.withLock {
      writeFinished = true
      return onFinish
    }
    cb?()
  }

  func cancel() {
    let (allWaiters, cb): ([CheckedContinuation<Data, Error>], (() -> Void)?) = lock.withLock {
      cancelled = true
      let list = waiters
      waiters.removeAll()
      return (list, onCancel)
    }
    for waiter in allWaiters { waiter.resume(throwing: DialError.unreachable) }
    cb?()
  }
}

/// In-memory `Carrier` whose server handler responds directly over `MemoryCarried`.
private final class MemoryCarrier: Carrier, @unchecked Sendable {
  let id: String = String(repeating: "d", count: 64)
  private let lock = NSLock()
  private var handler: (Remote, HTTPHead, Data, MemoryCarried) -> Void = { _, _, _, stream in stream.feedEOF() }
  private var recorded: [(Remote, HTTPHead, Data)] = []

  var requests: [(remote: Remote, head: HTTPHead, body: Data)] {
    lock.withLock { recorded }
  }

  func handle(_ block: @escaping (Remote, HTTPHead, Data, MemoryCarried) -> Void) {
    lock.withLock { handler = block }
  }

  func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried {
    var reqBuffer = Data()
    var dispatched = false
    let handlerBox = lock.withLock { self.handler }
    var streamRef: MemoryCarried!
    let stream = MemoryCarried(onWrite: { [weak self] chunk in
      guard let self else { return }
      reqBuffer.append(chunk)
      guard !dispatched, case .head(let head, let rest) = HTTPHead.parse(reqBuffer) else { return }
      let expected = head["Content-Length"].flatMap(Int.init) ?? 0
      guard rest.count >= expected else { return }
      dispatched = true
      let body = Data(rest.prefix(expected))
      self.lock.withLock { self.recorded.append((remote, head, body)) }
      handlerBox(remote, head, body, streamRef)
    })
    streamRef = stream
    return stream
  }
}

/// Deterministic in-memory end-to-end tests for production hardening fixes in `Exchange`, `Relay`, `Shell`, `Ask`, and `Kept`.
final class ExchangeTests: XCTestCase {
  private let serverA = String(repeating: "a1", count: 32)
  private let serverB = String(repeating: "b2", count: 32)

  private func makeRelay(shell: URL? = nil, guarded: Bool = true) -> (relay: Relay, carrier: MemoryCarrier, storage: URL) {
    let storage = folder()
    let relay = Relay(app: .init(platform: "ios", device: "iPhone", name: "Ada's iPhone", version: "1.0"), shell: shell, storage: storage, guarded: guarded)
    let carrier = MemoryCarrier()
    relay.carrier = carrier
    // Start isn't required for in-memory Exchange tests; bind port 0 or real listener port via start() if available.
    try? relay.start()
    addTeardownBlock { relay.stop() }
    relay.queue.sync {
      relay.open(Server(remote: Remote(id: serverA, port: 3001)))
    }
    return (relay, carrier, storage)
  }

  /// Sends one HTTP request through a real `Exchange` over an in-memory `Wire` and returns the raw response bytes.
  private func runExchange(
    on relay: Relay, rawRequest: Data, halfCloseAfterSend: Bool = false, timeout: TimeInterval = 5
  ) async -> Data {
    await withCheckedContinuation { continuation in
      let doneLock = NSLock()
      var finished = false
      let complete: (Data) -> Void = { data in
        let first = doneLock.withLock {
          guard !finished else { return false }
          finished = true
          return true
        }
        if first { continuation.resume(returning: data) }
      }
      var streamRef: MemoryCarried!
      let downStream = MemoryCarried(
        onFinish: { complete(streamRef.capturedWrites) },
        onCancel: { complete(streamRef.capturedWrites) }
      )
      streamRef = downStream
      relay.queue.async {
        let exchange = Exchange(relay: relay, down: Wire(downStream, queue: relay.queue))
        exchange.start()
        downStream.feed(rawRequest)
        if halfCloseAfterSend { downStream.feedEOF() }
      }
      relay.queue.asyncAfter(deadline: .now() + timeout) {
        complete(downStream.capturedWrites)
      }
    }
  }

  private func parsed(_ raw: Data) -> Answer? {
    guard case .head(let head, let rest) = HTTPHead.parse(raw) else { return nil }
    var tracker = BodyTracker(BodyFraming.response(head, to: "GET"))
    return Answer(head: head, body: tracker.consume(rest))
  }

  private func req(
    _ relay: Relay, _ method: String, _ target: String, _ headers: [HTTPHead.Header] = [], cookie: Bool = true, host: String? = nil, body: Data = Data()
  ) -> Data {
    var head = HTTPHead(startLine: "\(method) \(target) HTTP/1.1", headers: [.init("Host", host ?? "127.0.0.1:\(relay.port)")])
    var cookies = headers.filter { $0.name.lowercased() == "cookie" }.map(\.value)
    if cookie { cookies.append("\(Relay.cookie)=\(relay.secret)") }
    head.headers += headers.filter { $0.name.lowercased() != "cookie" }
    if !cookies.isEmpty { head.set("Cookie", cookies.joined(separator: "; ")) }
    if !body.isEmpty { head.set("Content-Length", String(body.count)) }
    return head.serialized + body
  }

  // ── 1. WebSocket Upgrade CSRF, fail-closed isOwnPages, Host restriction ──

  func testWebSocketUpgradeAndFailClosedOwnPageAndHostRestrictionInMemory() async {
    let (relay, carrier, _) = makeRelay()
    carrier.handle { _, _, _, stream in
      stream.feed(Upstairs.response(200, [], Data("ok".utf8)))
      stream.feedEOF()
    }
    let host = "127.0.0.1:\(relay.port)"
    let otherOrigin = "http://127.0.0.1:\(relay.port &+ 1)"

    // WebSocket Upgrade from same-site, wrong Origin, or missing Sec-Fetch-Site/Origin/Referer -> 403.
    for headers in [
      [HTTPHead.Header("Upgrade", "websocket"), .init("Connection", "Upgrade"), .init("Sec-Fetch-Site", "same-site")],
      [.init("Upgrade", "websocket"), .init("Connection", "Upgrade"), .init("Origin", otherOrigin)],
      [.init("Upgrade", "websocket"), .init("Connection", "Upgrade")],
      [.init("Upgrade", "websocket")],
    ] {
      let res = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/hermes/api/ws", headers)))
      XCTAssertEqual(res?.status, 403)
    }

    // Fail-closed isOwnPages on POST and /__app/api/state when Sec-Fetch-Site, Origin, and Referer are all absent.
    let barePost = parsed(await runExchange(on: relay, rawRequest: req(relay, "POST", "/murmur/login", [], body: Data("{}".utf8))))
    XCTAssertEqual(barePost?.status, 403)
    let bareAPI = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/__app/api/state")))
    XCTAssertEqual(bareAPI?.status, 403)

    // Guarded relay restricts Host to 127.0.0.1:<port> only (rejects localhost:<port>).
    let localhostReq = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/murmur/session", host: "localhost:\(relay.port)")))
    XCTAssertEqual(localhostReq?.status, 403)
    XCTAssertTrue(carrier.requests.isEmpty)

    // Referer boundary check: lookalike prefix rejected; genuine local Referer passes and rewrites cleanly.
    let badRef = parsed(await runExchange(on: relay, rawRequest: req(relay, "POST", "/murmur/login", [.init("Referer", "http://\(host)0/x")], body: Data("{}".utf8))))
    XCTAssertEqual(badRef?.status, 403)
    let ok = parsed(await runExchange(on: relay, rawRequest: req(relay, "POST", "/murmur/login", [.init("Referer", "http://\(host)/chat")], body: Data("{}".utf8))))
    XCTAssertEqual(ok?.status, 200)
    XCTAssertEqual(carrier.requests.last?.head["Referer"], "http://localhost:3001/chat")
  }

  // ── 2. Unauthenticated isReturn isolation ────────────────────────────────

  func testUnauthenticatedReturnRejectsUpgradeAndStripsHeadersAndSetCookieInMemory() async {
    let (relay, carrier, _) = makeRelay()
    carrier.handle { _, _, _, stream in
      stream.feed(Upstairs.response(200, [.init("Set-Cookie", "murmur_session=hijack; Path=/")], Data("back".utf8)))
      stream.feedEOF()
    }

    // Upgrade on unauthenticated return -> 403
    let ws = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/murmur/sign-in/return?code=1", [.init("Upgrade", "websocket"), .init("Connection", "Upgrade")], cookie: false)))
    XCTAssertEqual(ws?.status, 403)
    let connUp = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/hermes/api/mcp/oauth/callback/notion?code=1", [.init("Connection", "upgrade")], cookie: false)))
    XCTAssertEqual(connUp?.status, 403)
    XCTAssertTrue(carrier.requests.isEmpty)

    // Clean unauthenticated return strips incoming Cookie/Origin/Referer/X-Murmur-Hermes and ALL outgoing Set-Cookie.
    let res = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/murmur/sign-in/return?code=1", [
      .init("Cookie", "murmur_session=ambient"),
      .init("Origin", "https://idp.example"),
      .init("Referer", "https://idp.example/login"),
      .init("X-Murmur-Hermes", "h1"),
    ], cookie: false)))
    XCTAssertEqual(res?.status, 200)
    XCTAssertEqual(res?.head.all("Set-Cookie"), [])
    let seen = carrier.requests.last?.head
    XCTAssertNil(seen?["Cookie"])
    XCTAssertNil(seen?["Origin"])
    XCTAssertNil(seen?["Referer"])
    XCTAssertNil(seen?["X-Murmur-Hermes"])
  }

  // ── 3. Set-Cookie sanitization, Server-Timing stripping, loopback Location blocking ──

  func testCookieSanitizationServerTimingAndLoopbackRedirectsInMemory() async {
    let (relay, carrier, _) = makeRelay()
    carrier.handle { _, request, _, stream in
      if request.path == "/cookies" {
        stream.feed(Upstairs.response(200, [
          .init("Server-Timing", "murmur-kept"),
          .init("Set-Cookie", "murmur_app=evil; Path=/"),
          .init("Set-Cookie", "MURMUR_APP = evil2; Path=/"),
          .init("Set-Cookie", "__host-lower=1; Path=/; Secure"),
          .init("Set-Cookie", "__SECURE-upper=1; Path=/; Secure"),
          .init("Set-Cookie", "sess=ok; Domain = evil.com; Secure=1; Partitioned; HttpOnly; Path=/"),
        ], Data("ok".utf8)))
      } else {
        let loc = URLComponents(string: request.target)?.queryItems?.first { $0.name == "loc" }?.value ?? ""
        stream.feed(Upstairs.response(302, [.init("Location", loc)], Data()))
      }
      stream.feedEOF()
    }

    let cookies = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/cookies")))
    XCTAssertEqual(cookies?.status, 200)
    XCTAssertNil(cookies?.head["Server-Timing"])
    XCTAssertEqual(cookies?.head.all("Set-Cookie"), ["sess=ok; HttpOnly; Path=/"])

    let blocked = [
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
    for loc in blocked {
      var comps = URLComponents()
      comps.path = "/redir"
      comps.queryItems = [URLQueryItem(name: "loc", value: loc)]
      let res = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", comps.string!)))
      XCTAssertEqual(res?.status, 302, loc)
      XCTAssertNil(res?.head["Location"], "should block loopback Location: \(loc)")
    }

    // Relay's own origin, relative paths, and non-loopback URLs remain allowed.
    for (loc, expected) in [
      ("/chat/1", "/chat/1"),
      ("http://localhost:3001/chat/2?x=1", "http://127.0.0.1:\(relay.port)/chat/2?x=1"),
      ("http://umbrel.local:2000/app-auth", "http://umbrel.local:2000/app-auth"),
    ] {
      var comps = URLComponents()
      comps.path = "/redir"
      comps.queryItems = [URLQueryItem(name: "loc", value: loc)]
      let res = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", comps.string!)))
      XCTAssertEqual(res?.head["Location"], expected, loc)
    }
  }

  // ── 4. Single-use /__app/enter nonces + Referrer-Policy + constant-time same() ──

  func testSingleUseEntryNoncesAndConstantTimeSame() async {
    let (relay, _, _) = makeRelay()
    let entry = relay.entry(to: "/chat/1?q=a b#top")
    XCTAssertFalse((entry.query ?? "").contains(relay.secret))
    let target = entry.path + "?" + entry.query!

    let first = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", target, cookie: false)))
    XCTAssertEqual(first?.status, 302)
    XCTAssertEqual(first?.head["Location"], "/chat/1?q=a%20b#top")
    XCTAssertEqual(first?.head["Set-Cookie"], "\(Relay.cookie)=\(relay.secret); Path=/; HttpOnly; SameSite=Lax")
    XCTAssertEqual(first?.head["Referrer-Policy"], "no-referrer")

    // Replay is rejected.
    let second = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", target, cookie: false)))
    XCTAssertEqual(second?.status, 403)
    XCTAssertNil(second?.head["Set-Cookie"])

    // Long-lived secret rejected in URL.
    let secretURL = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/__app/enter?key=\(relay.secret)&to=/", cookie: false)))
    XCTAssertEqual(secretURL?.status, 403)

    // Constant-time SHA-256 comparison works for equal, unequal, and differing lengths.
    XCTAssertTrue(Exchange.same("abc", "abc"))
    XCTAssertFalse(Exchange.same("abc", "abd"))
    XCTAssertFalse(Exchange.same("abc", "abcd"))
    XCTAssertFalse(Exchange.same("", "a"))
  }

  // ── 5. TCP half-close & coalesced 1xx + 200 & framing truncation ────────

  func testHalfCloseCoalesced1xxAndFramingTruncationInMemory() async {
    let (relay, carrier, _) = makeRelay()

    // Half-close: client sends POST + FIN immediately; upstream delays response; client still gets full 200 OK.
    carrier.handle { _, _, body, stream in
      DispatchQueue.global().asyncAfter(deadline: .now() + 0.08) {
        stream.feed(Upstairs.response(200, [], Data("got:\(String(decoding: body, as: UTF8.self))".utf8)))
        stream.feedEOF()
      }
    }
    let halfCloseReq = req(relay, "POST", "/hermes/api/echo", [.init("Origin", "http://127.0.0.1:\(relay.port)")], body: Data("hello".utf8))
    let halfCloseRes = parsed(await runExchange(on: relay, rawRequest: halfCloseReq, halfCloseAfterSend: true))
    XCTAssertEqual(halfCloseRes?.status, 200)
    XCTAssertEqual(halfCloseRes?.text, "got:hello")

    // Coalesced 103 Early Hints + 200 OK in a single upstream write does not hang.
    carrier.handle { _, _, _, stream in
      stream.feed(Data("HTTP/1.1 103 Early Hints\r\nLink: </a.js>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 4\r\n\r\ndoneTRAILING".utf8))
      stream.feedEOF()
    }
    let coalescedRaw = await runExchange(on: relay, rawRequest: req(relay, "GET", "/page"))
    let coalescedText = String(decoding: coalescedRaw, as: UTF8.self)
    XCTAssertTrue(coalescedText.hasPrefix("HTTP/1.1 103 Early Hints"))
    XCTAssertTrue(coalescedText.contains("HTTP/1.1 200 OK"))
    // Forwarded body is truncated to exact Content-Length (4 bytes: "done", NOT "doneTRAILING").
    XCTAssertTrue(coalescedText.hasSuffix("\r\n\r\ndone"))
    XCTAssertFalse(coalescedText.contains("TRAILING"))
  }

  // ── 6. Ask.send premature EOF & stream error protection ─────────────────

  func testAskSendRejectsPrematureEOFAndTransportErrors() async {
    let queue = DispatchQueue(label: "test.ask")
    func dialReturning(_ action: @escaping (MemoryCarried) -> Void) -> Dialer {
      { q, _, done in
        let stream = MemoryCarried(onWrite: { _ in })
        q.async {
          done(.success((wire: Wire(stream, queue: q), as: Upstream(secure: false, host: "localhost", port: 3000))))
          action(stream)
        }
      }
    }

    // Truncated Content-Length MUST fail even on clean EOF.
    let truncLen = await Ask.send(via: dialReturning { s in
      s.feed(Data("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nshort".utf8))
      s.feedEOF()
    }, "GET", "/a", queue: queue)
    XCTAssertNil(try? truncLen.get())

    // Truncated chunked MUST fail even on clean EOF.
    let truncChunk = await Ask.send(via: dialReturning { s in
      s.feed(Data("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n".utf8))
      s.feedEOF()
    }, "GET", "/b", queue: queue)
    XCTAssertNil(try? truncChunk.get())

    // Transport error on .untilClose MUST fail.
    let errClose = await Ask.send(via: dialReturning { s in
      s.feed(Data("HTTP/1.1 200 OK\r\n\r\npartial".utf8))
      s.feedError()
    }, "GET", "/c", queue: queue)
    XCTAssertNil(try? errClose.get())

    // Clean EOF on .untilClose succeeds.
    let cleanClose = await Ask.send(via: dialReturning { s in
      s.feed(Data("HTTP/1.1 200 OK\r\n\r\ncomplete".utf8))
      s.feedEOF()
    }, "GET", "/d", queue: queue)
    XCTAssertEqual(try? cleanClose.get().text, "complete")

    // Coalesced 103 + 200 skips 1xx and returns 200.
    let coalesced = await Ask.send(via: dialReturning { s in
      s.feed(Data("HTTP/1.1 103 Early Hints\r\nLink: </a>\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".utf8))
      s.feedEOF()
    }, "GET", "/e", queue: queue)
    XCTAssertEqual(try? coalesced.get().status, 200)
    XCTAssertEqual(try? coalesced.get().text, "ok")

    // More than 8 consecutive 1xx responses fails.
    let tooMany1xx = await Ask.send(via: dialReturning { s in
      let hints = String(repeating: "HTTP/1.1 103 Early Hints\r\n\r\n", count: 9)
      s.feed(Data((hints + "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok").utf8))
      s.feedEOF()
    }, "GET", "/f", queue: queue)
    XCTAssertNil(try? tooMany1xx.get())
  }

  // ── 7. Keeper /murmur/shell.json SHA-256 verification, mismatch, and forget cancellation ──

  func testKeeperVerifiesShellManifestSHA256AndCancelsOnForget() async throws {
    let queue = DispatchQueue(label: "test.keeper")
    Keeper.pause = 0
    let jsData = Data("app('verified')".utf8)
    let pageData = Data("<!doctype html>verified".utf8)
    let jsHash = Build.sha256Hex(jsData)
    let pageHash = Build.sha256Hex(pageData)

    func mockDial(manifestHash: String, delayAsset: TimeInterval = 0) -> Dialer {
      { q, _, done in
        var reqBuf = Data()
        var replied = false
        var streamRef: MemoryCarried!
        let stream = MemoryCarried(onWrite: { chunk in
          reqBuf.append(chunk)
          guard !replied, case .head(let head, _) = HTTPHead.parse(reqBuf) else { return }
          replied = true
          let target = streamRef!
          let path = head.path
          let reply: @Sendable () -> Void = {
            switch path {
            case "/murmur/shell.json":
              let json = #"{"version":"m1","files":[{"path":"/assets/app.js","sha256":"\#(manifestHash)"},{"path":"/index.html","sha256":"\#(pageHash)"}]}"#
              target.feed(Upstairs.response(200, [.init("Content-Type", "application/json")], Data(json.utf8)))
            case "/assets/app.js":
              target.feed(Upstairs.response(200, [.init("Content-Type", "text/javascript")], jsData))
            default:
              target.feed(Upstairs.response(200, [.init("Content-Type", "text/html; charset=utf-8")], pageData))
            }
            target.feedEOF()
          }
          if head.path == "/assets/app.js", delayAsset > 0 {
            DispatchQueue.global().asyncAfter(deadline: .now() + delayAsset, execute: reply)
          } else {
            reply()
          }
        })
        streamRef = stream
        q.async { done(.success((wire: Wire(stream, queue: q), as: Upstream(secure: false, host: "localhost", port: 3000)))) }
      }
    }

    // 1. Valid SHA-256 keeps the build.
    let goodStore = KeptStore(root: folder())
    let keeper = Keeper(queue: queue)
    queue.sync { keeper.keep(for: "s1", via: mockDial(manifestHash: jsHash), cookies: nil, into: goodStore) }
    await eventually("manifest build kept") { queue.sync { goodStore.version } == "m1" }
    XCTAssertEqual(queue.sync { goodStore.file("/assets/app.js")?.data }, jsData)
    XCTAssertEqual(queue.sync { goodStore.page?.data }, pageData)

    // 2. SHA-256 mismatch rejects and does NOT mark build kept.
    let badStore = KeptStore(root: folder())
    let badHash = String(repeating: "0", count: 64)
    queue.sync { keeper.keep(for: "s2", via: mockDial(manifestHash: badHash), cookies: nil, into: badStore) }
    try await Task.sleep(nanoseconds: 250_000_000)
    XCTAssertNil(queue.sync { badStore.version })

    // 3. Cancelling mid-download prevents resurrecting deleted cache directory.
    let cancelRoot = folder()
    let cancelStore = KeptStore(root: cancelRoot)
    queue.sync { keeper.keep(for: "s3", via: mockDial(manifestHash: jsHash, delayAsset: 0.2), cookies: nil, into: cancelStore) }
    try await Task.sleep(nanoseconds: 50_000_000)
    queue.sync { keeper.cancel(for: "s3") }
    try await Task.sleep(nanoseconds: 300_000_000)
    XCTAssertFalse(FileManager.default.fileExists(atPath: cancelRoot.path))
    XCTAssertNil(queue.sync { cancelStore.version })
  }

  // ── 8. Shell symlink rejection, directory rejection, SVG sandbox CSP, readBody hardening ──

  func testShellSymlinkRejectionSVGCSPAndReadBodyHardeningInMemory() async throws {
    let shellDir = try ownPage()
    try Data("<svg/>".utf8).write(to: shellDir.appendingPathComponent("assets/logo.svg"))
    try FileManager.default.createDirectory(at: shellDir.appendingPathComponent("assets/dir.d"), withIntermediateDirectories: true)
    let secretFile = folder().appendingPathComponent("secret.txt")
    try FileManager.default.createDirectory(at: secretFile.deletingLastPathComponent(), withIntermediateDirectories: true)
    try Data("secret".utf8).write(to: secretFile)
    try FileManager.default.createSymbolicLink(at: shellDir.appendingPathComponent("assets/escape.js"), withDestinationURL: secretFile)

    let (relay, _, _) = makeRelay(shell: shellDir)
    let host = "127.0.0.1:\(relay.port)"

    // Regular JS has frame-ancestors 'none'; SVG has sandbox + frame-ancestors 'none'.
    let js = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/__app/assets/own-1.js")))
    XCTAssertEqual(js?.status, 200)
    XCTAssertEqual(js?.head["Content-Security-Policy"], "frame-ancestors 'none'")
    let svg = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/__app/assets/logo.svg")))
    XCTAssertEqual(svg?.status, 200)
    XCTAssertEqual(svg?.head["Content-Security-Policy"], "sandbox; frame-ancestors 'none'")
    // Symlink escaping shell root and directories both return 404.
    let escaped = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/__app/assets/escape.js")))
    XCTAssertEqual(escaped?.status, 404)
    let dirRes = parsed(await runExchange(on: relay, rawRequest: req(relay, "GET", "/__app/assets/dir.d")))
    XCTAssertEqual(dirRes?.status, 404)

    // readBody rejects Transfer-Encoding on /__app/api/* endpoints.
    let chunkedAPI = parsed(await runExchange(on: relay, rawRequest: req(relay, "POST", "/__app/api/forget", [
      .init("Origin", "http://\(host)"), .init("Transfer-Encoding", "chunked"),
    ])))
    XCTAssertEqual(chunkedAPI?.status, 400)
  }

  // ── 9. Cross-server cookie isolation & Relay.activity(method:body:for:) ─

  func testCrossServerIsolationAndTargetedActivityInMemory() async {
    let (relay, carrier, _) = makeRelay()
    carrier.handle { _, _, _, stream in
      stream.feed(Upstairs.response(200, [.init("Content-Type", "application/json")], Data(#"{"ok":true}"#.utf8)))
      stream.feedEOF()
    }
    relay.queue.sync {
      relay.open(Server(remote: Remote(id: serverB, port: 3002)))
    }
    // Current server is B; stale noteReached/noteFailed/noteReach for A must be ignored.
    relay.queue.sync {
      relay.noteReached(for: serverA, cookies: "murmur_session=secret-a")
      relay.noteFailed(for: serverA)
      relay.noteReach(.unreachable, for: serverA)
      XCTAssertNil(relay.reach)
    }
    // Now B gets its own session cookie.
    relay.queue.sync {
      relay.noteReached(for: serverB, cookies: "murmur_session=secret-b")
    }
    // activity(method:body:for: serverA) targets ONLY server A and does NOT leak B's cookie!
    let body = Data(#"{"address":"https://push.example/apns-live/aa"}"#.utf8)
    let statusA = await relay.activity(method: "DELETE", body: body, for: serverA)
    XCTAssertEqual(statusA, 200)
    XCTAssertEqual(carrier.requests.last?.remote.id, serverA)
    XCTAssertNil(carrier.requests.last?.head["Cookie"])

    // activity(method:body:for: nil) targets current server B WITH B's cookie.
    let statusB = await relay.activity(method: "DELETE", body: body)
    XCTAssertEqual(statusB, 200)
    XCTAssertEqual(carrier.requests.last?.remote.id, serverB)
    XCTAssertEqual(carrier.requests.last?.head["Cookie"], "murmur_session=secret-b")

    // activity(method:body:for: unknown) returns 0 without dialing.
    let countBefore = carrier.requests.count
    let statusUnknown = await relay.activity(method: "DELETE", body: body, for: String(repeating: "ff", count: 32))
    XCTAssertEqual(statusUnknown, 0)
    XCTAssertEqual(carrier.requests.count, countBefore)
  }
}
