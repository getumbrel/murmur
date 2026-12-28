// One request from the page, and its answer: from the kept app, from the
// app's own page, or from the person's Murmur, passed along as it comes.

import CryptoKit
import Foundation

/// Lives on the relay's queue: every callback it's handed runs there.
final class Exchange: @unchecked Sendable {
  /// Maximum time allowed to receive the client's HTTP request head.
  private static let requestHeadTimeout: TimeInterval = 10
  /// Maximum time allowed to read a small API request body in `readBody`.
  private static let requestBodyTimeout: TimeInterval = 15
  /// Maximum consecutive `1xx` interim responses tolerated from upstream.
  private static let maxInterimResponses = 8

  let relay: Relay
  private let down: Wire
  private var up: Wire?
  private var buffer = Data()
  private var downScanOffset = 0
  private var upScanOffset = 0
  private var infoCount = 0
  private(set) var request = HTTPHead(startLine: "GET / HTTP/1.1")
  /// What came after the request's head: the start of its body.
  private var pending = Data()
  /// An answer is on its way down, from somewhere: nothing else may start one.
  private var answered = false
  private var over = false
  private var headReceived = false
  private var unregistered = false
  /// The request is its head alone: nothing more is read from whoever sent it.
  private var headOnly = false
  /// Whoever sent it said along with it that there's no more to come. A connection can't be read past that.
  private var saidAll = false
  /// True for guarded unauthenticated OAuth/SSO return requests (strict header & Set-Cookie isolation).
  private var unauthenticatedReturn = false
  /// Follows the answer's body to its end. Nil after an upgrade, which ends when either side hangs up.
  private var tracker: BodyTracker?
  private var responseFraming: BodyFraming?
  private var headTimer: DispatchWorkItem?
  private var bodyTimer: DispatchWorkItem?

  init(relay: Relay, down: Wire) {
    self.relay = relay
    self.down = down
  }

  func start() {
    down.start(on: relay.queue)
    let timer = DispatchWorkItem { [weak self] in
      guard let self, !self.headReceived, !self.over else { return }
      self.close()
    }
    headTimer = timer
    relay.queue.asyncAfter(deadline: .now() + Self.requestHeadTimeout, execute: timer)
    readRequest()
  }

  private func unregister() {
    headTimer?.cancel()
    headTimer = nil
    bodyTimer?.cancel()
    bodyTimer = nil
    guard !unregistered else { return }
    unregistered = true
    relay.exchangeClosed(self)
  }

  func close() {
    over = true
    down.cancel()
    up?.cancel()
    unregister()
  }

  private func readRequest() {
    down.read { [self] data, end in
      guard !over else { return }
      buffer.append(data)
      switch HTTPHead.parse(buffer, scanningFrom: &downScanOffset) {
      case .head(let head, let rest):
        headReceived = true
        headTimer?.cancel()
        headTimer = nil
        request = head
        pending = rest
        saidAll = end == .eof
        buffer = Data()
        downScanOffset = 0
        route()
      case .incomplete:
        end != .none ? close() : readRequest()
      case .malformed:
        headReceived = true
        headTimer?.cancel()
        headTimer = nil
        respond(400, "Bad Request")
      }
    }
  }

  // ── Answers of the relay's own ────────────────────────────────────────────

  func respond(_ status: Int, _ reason: String, type: String = "text/plain; charset=utf-8", headers: [HTTPHead.Header] = [], body: Data = Data()) {
    guard !answered else { return }
    answered = true
    headTimer?.cancel()
    headTimer = nil
    bodyTimer?.cancel()
    bodyTimer = nil
    var head = HTTPHead.response(status, reason, headers)
    head.set("Content-Type", type)
    head.set("Content-Length", String(body.count))
    if head["Cache-Control"] == nil { head.set("Cache-Control", "no-store") }
    head.set("X-Content-Type-Options", "nosniff")
    head.set("Connection", "close")
    down.write(head.serialized + (request.method == "HEAD" ? Data() : body)) { [self] _ in
      over = true
      down.finish()
      up?.cancel()
      unregister()
    }
  }

  func respond(json: Any, status: Int = 200) {
    let body = (try? JSONSerialization.data(withJSONObject: json)) ?? Data("{}".utf8)
    respond(status, status == 200 ? "OK" : "Unprocessable Content", type: "application/json; charset=utf-8", body: body)
  }

  private func serve(_ file: KeptStore.File, kept: Bool = false) {
    var headers = [HTTPHead.Header("Cache-Control", request.path.hasPrefix("/assets/") ? "public, max-age=31536000, immutable" : "no-cache")]
    // The page knows from its first moment that it's on its own (src/lib/keep-app.ts, `openedKept`).
    if kept { headers = [.init("Cache-Control", "no-store"), .init("Server-Timing", "murmur-kept")] }
    let csp = file.type.lowercased().hasPrefix("image/svg+xml") ? "sandbox; frame-ancestors 'none'" : "frame-ancestors 'none'"
    headers.append(.init("Content-Security-Policy", csp))
    respond(200, "OK", type: file.type, headers: headers, body: file.data)
  }

  /// The rest of a request's body, for the app's own API: small, and all of it.
  func readBody(limit: Int = 64 * 1024, _ done: @escaping (Data) -> Void) {
    guard request["Transfer-Encoding"] == nil else { return respond(400, "Bad Request") }
    let contentLengths = request.all("Content-Length")
    let length: Int
    if contentLengths.isEmpty {
      length = 0
    } else if contentLengths.count == 1, let parsed = HTTPHead.parseContentLength(contentLengths[0]) {
      length = parsed
    } else {
      return respond(400, "Bad Request")
    }
    guard length <= limit else { return respond(413, "Content Too Large") }

    var completed = false
    let timer = DispatchWorkItem { [weak self] in
      guard let self, !completed, !self.over else { return }
      completed = true
      self.respond(408, "Request Timeout")
    }
    bodyTimer?.cancel()
    bodyTimer = timer
    relay.queue.asyncAfter(deadline: .now() + Self.requestBodyTimeout, execute: timer)

    func finish(_ body: Data) {
      guard !completed, !over else { return }
      completed = true
      timer.cancel()
      bodyTimer = nil
      done(body)
    }

    func more() {
      guard !completed, !over else { return }
      if pending.count >= length { return finish(Data(pending.prefix(length))) }
      down.read { [self] data, end in
        guard !completed, !over else { return }
        pending.append(data)
        if pending.count >= length {
          finish(Data(pending.prefix(length)))
        } else if end != .none {
          completed = true
          timer.cancel()
          bodyTimer = nil
          close()
        } else {
          more()
        }
      }
    }
    more()
  }

  // ── Where a request goes ──────────────────────────────────────────────────

  private var path: String { request.path }
  private var isApp: Bool { path == "/__app" || path.hasPrefix("/__app/") }
  /// Hermes and Murmur's own server: never answered from the device (sw.js).
  private var isLive: Bool { path == "/hermes" || path.hasPrefix("/hermes/") || path == "/murmur" || path.hasPrefix("/murmur/") }
  /// Any WebSocket or protocol upgrade attempt.
  private var isUpgrade: Bool { request.lists("Connection", "upgrade") || request["Upgrade"] != nil }

  /// A screen of the app (they're all one page), not a file or a call.
  private var isPage: Bool {
    guard request.method == "GET", !isLive else { return false }
    let named = (path.split(separator: "/").last ?? "").contains(".")
    if let mode = request["Sec-Fetch-Mode"] { return mode == "navigate" && !named }
    return (request["Accept"] ?? "").contains("text/html") && !named
  }

  /// Where an app's sign-in, or a single sign-on to Hermes, comes back: often in another browser, without the app's cookie.
  /// Murmur's server keeps both public for the same reason (server/oauth-return.ts, server/sso.ts) and accepts only what it
  /// started. Exactly those two and nothing deeper, as the server reads them: whatever else is asked this way is refused here,
  /// before the page's own sign-in could be lent to it.
  private var isReturn: Bool {
    guard request.method == "GET" else { return false }
    if path == "/murmur/sign-in/return" { return true }
    let prefix = "/hermes/api/mcp/oauth/callback/"
    guard path.hasPrefix(prefix) else { return false }
    let app = path.dropFirst(prefix.count).unicodeScalars
    let plain = { (c: Unicode.Scalar) in c.isASCII && (CharacterSet.alphanumerics.contains(c) || "._-".unicodeScalars.contains(c)) }
    return app.first.map { $0.isASCII && CharacterSet.alphanumerics.contains($0) } == true && app.allSatisfy(plain)
  }

  /// Whether the page asking is the one at this address (fail-closed): rejects mismatched Origin, checks `Sec-Fetch-Site`,
  /// and when `Sec-Fetch-Site` is absent requires `Origin` or `Referer` origin matching `local`.
  private var isOwnPages: Bool {
    if let origin = request["Origin"], origin.lowercased() != local { return false }
    if let site = request["Sec-Fetch-Site"]?.lowercased() { return site == "same-origin" || site == "none" }
    if let origin = request["Origin"] { return origin.lowercased() == local }
    if let referer = request["Referer"] { return Self.originPrefixCount(referer, matching: local) != nil }
    return false
  }

  /// Constant-time comparison via SHA-256 digest equality (does not leak input length).
  static func same(_ a: String, _ b: String) -> Bool {
    let da = Array(SHA256.hash(data: Data(a.utf8)))
    let db = Array(SHA256.hash(data: Data(b.utf8)))
    return zip(da, db).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
  }

  private func route() {
    // Reject request-smuggling attempts combining Transfer-Encoding with Content-Length.
    if request["Transfer-Encoding"] != nil, request["Content-Length"] != nil {
      return respond(400, "Bad Request")
    }
    // The name the page was asked by must be this device's own: no other site can point its name here and be let in.
    guard let host = request["Host"], relay.authorities().contains(host.lowercased()) else { return respond(403, "Forbidden") }
    if path == "/__app/enter" { return enter() }
    let carries = Cookies.pairs(request["Cookie"]).contains {
      $0.name.lowercased() == Relay.cookie.lowercased() && Exchange.same($0.value, relay.secret)
    }
    guard !relay.isGuarded || carries || isReturn else { return respond(403, "Forbidden") }
    if relay.isGuarded, !carries {
      // A stranger's return is its address and nothing more: no body, no upgrade, no cookies or cross-origin headers.
      guard pending.isEmpty, request["Content-Length"] == nil, request["Transfer-Encoding"] == nil, !isUpgrade else {
        return respond(403, "Forbidden")
      }
      unauthenticatedReturn = true
      headOnly = true
    }
    // A cookie goes to every port of this device, so a page from another one, shown in the window for a while, carries
    // it too. Whatever changes something, any protocol upgrade, and every call of the app's own must come from Murmur's own page.
    if relay.isGuarded, (!["GET", "HEAD"].contains(request.method) || isUpgrade || path.hasPrefix("/__app/api/")), !isOwnPages {
      return respond(403, "Forbidden")
    }

    if isApp { return shell() }
    guard let server = relay.saved else {
      // No Murmur yet: every screen is the app's own first one.
      return isPage ? respond(302, "Found", headers: [.init("Location", "/__app/")]) : respond(503, "Service Unavailable")
    }
    if request.method == "GET", !isLive, let kept = relay.kept, kept.has(path), let file = kept.file(path) {
      return serve(file)
    }
    proxy(to: server)
  }

  /// The app's web view arriving (`Relay.entry`): it shows its freshly minted single-use nonce and leaves with the cookie.
  private func enter() {
    let query = URLComponents(string: request.target)?.queryItems ?? []
    let value = { (name: String) in query.first { $0.name == name }?.value ?? "" }
    let to = value("to")
    guard request.method == "GET", to.hasPrefix("/"), !to.hasPrefix("//"), !to.contains("\\"),
      relay.consumeEntryNonce(value("key"))
    else {
      return respond(403, "Forbidden")
    }
    let target = to.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed.union(.init(charactersIn: "#%"))) ?? "/"
    respond(302, "Found", headers: [
      .init("Location", target),
      .init("Set-Cookie", "\(Relay.cookie)=\(relay.secret); Path=/; HttpOnly; SameSite=Lax"),
      .init("Referrer-Policy", "no-referrer"),
    ])
  }

  // ── To Murmur and back ────────────────────────────────────────────────────

  private var local: String { "http://\((request["Host"] ?? "").lowercased())" }

  /// The page's cookies for Murmur: all but the one that's for the relay. Nil when there are none.
  private var cookies: String? {
    let pairs = Cookies.pairs(request["Cookie"]).filter { $0.name.lowercased() != Relay.cookie.lowercased() }
    return pairs.isEmpty ? nil : Cookies.header(pairs)
  }

  private static func asciiLower(_ byte: UInt8) -> UInt8 {
    (0x41...0x5A).contains(byte) ? byte + 32 : byte
  }

  /// Returns `origin.utf8.count` if `value` begins with `origin` (ASCII case-insensitive) followed by end-of-string, `/`, `?`, or `#`.
  private static func originPrefixCount(_ value: String, matching origin: String) -> Int? {
    let v = Array(value.utf8)
    let o = Array(origin.utf8)
    guard !o.isEmpty, v.count >= o.count else { return nil }
    for i in 0..<o.count where asciiLower(v[i]) != asciiLower(o[i]) { return nil }
    if v.count > o.count {
      let next = v[o.count]
      guard next == 0x2F || next == 0x3F || next == 0x23 else { return nil }
    }
    return o.count
  }

  private func proxy(to server: Server) {
    if request.method == "POST", path == "/murmur/logout" || path == "/murmur/login" {
      relay.retireCards(server.id)
    }
    let page = isPage
    let keptPage = page ? relay.kept?.page : nil
    let upgrade = request.lists("Connection", "upgrade")

    // The request as Murmur should get it, naming the address it knows itself by (Anywhere.swift).
    let addressed = { [self] (upstream: Upstream) -> HTTPHead in
      var outgoing = request
      outgoing.set("Host", upstream.authority)
      if unauthenticatedReturn {
        // Strip ambient credentials and cross-origin metadata from unauthenticated OAuth/SSO callbacks.
        outgoing.remove("Cookie")
        outgoing.remove("Origin")
        outgoing.remove("Referer")
        outgoing.remove("X-Murmur-Hermes")
        outgoing.remove("Upgrade")
        outgoing.set("Connection", "close")
        outgoing.remove("Keep-Alive")
        outgoing.remove("Proxy-Connection")
        return outgoing
      }
      // Murmur checks that a request comes from its own page (server/http.ts): it does.
      if let origin = outgoing["Origin"], origin.lowercased() == local { outgoing.set("Origin", upstream.origin) }
      if let referer = outgoing["Referer"], let count = Self.originPrefixCount(referer, matching: local) {
        outgoing.set("Referer", upstream.origin + String(decoding: referer.utf8.dropFirst(count), as: UTF8.self))
      }
      if let cookies { outgoing.set("Cookie", cookies) } else { outgoing.remove("Cookie") }
      // One request to a stream: where each answer ends is then never in doubt.
      if !upgrade {
        outgoing.set("Connection", "close")
        outgoing.remove("Upgrade")
      }
      outgoing.remove("Keep-Alive")
      outgoing.remove("Proxy-Connection")
      return outgoing
    }

    let since = relay.lastAnswer
    if page { relay.noteAsked(of: server.id, cookies: cookies) }
    let away = { [self] (_: DialError) in
      guard !answered, !over else { return }
      relay.noteFailed(for: server.id, since: since)
      // Why, for the app's own page to say when it stands in here.
      if page, keptPage == nil { relay.noteReach(.unreachable, for: server.id) }
      if let keptPage { return serve(keptPage, kept: true) }
      guard page else { return close() }  // As a browser sees a server that's away: no answer at all.
      shellPage()
    }
    guard let dial = relay.dial(server) else { return away(.unreachable) }
    if relay.justFailed || relay.hopeless, !page { return close() }
    if keptPage != nil {
      relay.queue.asyncAfter(deadline: .now() + relay.patience) { away(.unreachable) }
    }

    dial(relay.queue, Dial.patience) { [self] result in
      switch result {
      case .failure(let error):
        away(error)
      case .success(let (wire, upstream)):
        guard !answered, !over else { return wire.cancel() }
        up = wire
        wire.write(addressed(upstream).serialized + pending) { sent in
          if !sent { away(.unreachable) }
        }
        pending = Data()
        if !headOnly { pumpUp() }
        readAnswer(server, page: page, keptPage: keptPage, upstream: upstream, away: away)
      }
    }
  }

  /// The request's body, and after an upgrade whatever the page says: on to Murmur as it comes.
  /// Clean client FIN half-closes only the upstream write side so in-flight responses and half-closed WebSockets finish cleanly.
  private func pumpUp() {
    if saidAll { up?.finishWriting(); return }
    down.read { [self] data, end in
      guard !over, let up else { return }
      switch end {
      case .error:
        // The page went away abruptly (a cancelled fetch, a closed tab): tear down both sides.
        return close()
      case .eof:
        if data.isEmpty {
          up.finishWriting()
        } else {
          up.write(data) { [self] sent in
            if sent { up.finishWriting() } else { close() }
          }
        }
      case .none:
        if data.isEmpty { return pumpUp() }
        up.write(data) { [self] sent in
          sent ? pumpUp() : close()
        }
      }
    }
  }

  private func readAnswer(_ server: Server, page: Bool, keptPage: KeptStore.File?, upstream: Upstream, away: @escaping (DialError) -> Void) {
    guard let up else { return }
    up.read { [self] data, end in
      guard !answered, !over else { return }
      buffer.append(data)
      parseAnswer(server, page: page, keptPage: keptPage, upstream: upstream, end: end, away: away)
    }
  }

  /// Parses buffered upstream response head(s), re-parsing immediately when `1xx` interim responses are coalesced with the final head.
  private func parseAnswer(
    _ server: Server, page: Bool, keptPage: KeptStore.File?, upstream: Upstream, end: Wire.ReadEnd, away: @escaping (DialError) -> Void
  ) {
    guard !answered, !over, let up else { return }
    while !answered, !over {
      switch HTTPHead.parse(buffer, scanningFrom: &upScanOffset) {
      case .incomplete:
        if end != .none {
          away(.unreachable)
        } else {
          readAnswer(server, page: page, keptPage: keptPage, upstream: upstream, away: away)
        }
        return
      case .malformed:
        away(.unreachable)
        return
      case .head(let head, let rest):
        buffer = Data()
        upScanOffset = 0
        // Anywhere's own answers are never a page of Murmur's, and are never shown as one (server/anywhere.ts, `MARK`).
        if head[Relay.mark] != nil {
          up.cancel()
          // This device was removed in that Murmur's Settings: it's let go of, and the app's own page says so, here too
          // for a screen (the app brings that page up over everything anyway).
          if Relay.isRemoval(head) {
            relay.wasRemoved(server.id)
            if page { shellPage() } else { close() }
            return
          }
          // Anything else of its own (the door shut for a minute after wrong codes, say) is Murmur out of reach for now.
          away(.unreachable)
          return
        }
        if head.status == 101 || head.status >= 200 { relay.answered(server.id) }
        // Something in front of Murmur saying it's away isn't Murmur (sw.js).
        if let keptPage, [502, 503, 504].contains(head.status) {
          serve(keptPage, kept: true)
          return
        }
        // "Early hints" and the like: passed on, and the real answer may already be sitting in `rest`.
        if (100..<200).contains(head.status), head.status != 101 {
          infoCount += 1
          guard infoCount <= Self.maxInterimResponses else {
            away(.unreachable)
            return
          }
          down.write(head.serialized)
          buffer = rest
          continue
        }
        if page, (200..<400).contains(head.status) {
          // The two have grown apart: the app's own page says which to update, in Murmur's place (kept or not: a kept
          // app would only fail in ways nobody could explain).
          if let apart = relay.apart(head) {
            relay.noteReach(apart, for: server.id)
            up.cancel()
            shellPage()
            return
          }
          relay.noteReach(nil, for: server.id)
        }
        answered = true
        if head.status == 101 {
          responseFraming = nil
          tracker = nil
        } else {
          let framing = BodyFraming.response(head, to: request.method)
          responseFraming = framing
          tracker = BodyTracker(framing)
        }
        down.write(rewritten(head, from: upstream)) { [self] sent in
          sent ? pass(rest, end: end) : close()
        }
        return
      }
    }
  }

  /// Passes a piece of the answer down, truncating to exact framing length and tearing down on malformed framing or premature EOF.
  private func pass(_ data: Data, end: Wire.ReadEnd) {
    guard !over else { return }
    let forwarded: Data
    if var current = tracker {
      let (_, consumed) = current.consumeCounting(data)
      tracker = current
      if current.malformed { return close() }
      forwarded = consumed == data.count ? data : Data(data.prefix(consumed))
    } else {
      forwarded = data
    }

    let completeByFraming = tracker?.finished == true
    let completeByCleanClose = end == .eof && (tracker == nil || responseFraming == .untilClose)
    let prematureOrError = (end == .error && !completeByFraming) || (end == .eof && !completeByFraming && !completeByCleanClose)

    if prematureOrError {
      // Never clean-finish a truncated Content-Length/chunked body or errored stream.
      return close()
    }

    let last = completeByFraming || completeByCleanClose
    let next = { [self] in
      guard !over else { return }
      if last {
        over = true
        down.finish()
        up?.cancel()
        unregister()
      } else {
        up?.read { [self] data, end in pass(data, end: end) }
      }
    }
    forwarded.isEmpty ? next() : down.write(forwarded) { [self] sent in sent ? next() : close() }
  }

  /// The answer's head, as the page at its local address should see it.
  private func rewritten(_ head: HTTPHead, from upstream: Upstream) -> Data {
    var out = head
    // Never allow upstream to spoof the relay's `murmur-kept` indicator.
    if head.all("Server-Timing") != ["murmur-in"] { out.remove("Server-Timing") }
    out.remove("Set-Cookie")
    if !unauthenticatedReturn {
      for line in head.all("Set-Cookie") {
        guard let cookie = Cookies.parse(setCookie: line) else { continue }
        let lowerName = cookie.name.trimmingCharacters(in: .whitespaces).lowercased()
        // Never allow upstream to overwrite the relay's auth cookie.
        if lowerName == Relay.cookie.lowercased() { continue }
        // Only a secure page may hold these, and the page here is plain http on this device. Murmur sets none; one from
        // something else on the way is nothing the page could use.
        if lowerName.hasPrefix("__host-") || lowerName.hasPrefix("__secure-") { continue }
        // The cookie is for the address the page is at, which isn't Murmur's own name and isn't https.
        let attributes = cookie.attributes.filter { attribute in
          let attrName = attribute.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)[0]
            .trimmingCharacters(in: .whitespaces)
            .lowercased()
          return attrName != "domain" && attrName != "secure" && attrName != "partitioned"
        }
        out.headers.append(.init("Set-Cookie", (["\(cookie.name)=\(cookie.value)"] + attributes).joined(separator: "; ")))
      }
    }
    // A redirect to Murmur's own address stays on the local one. Any redirect to another loopback address is refused.
    if var location = head["Location"] {
      if let count = Self.originPrefixCount(location, matching: upstream.origin) {
        location = local + String(decoding: location.utf8.dropFirst(count), as: UTF8.self)
        out.set("Location", location)
      }
      if Self.isUnsafeLoopbackLocation(location, allowedOrigin: local) {
        out.remove("Location")
      }
    }
    if head.status != 101 {
      out.set("Connection", "close")
      out.remove("Keep-Alive")
    }
    // Promises about Murmur's own address that mean nothing at this one.
    out.remove("Strict-Transport-Security")
    out.remove("Alt-Svc")
    return out.serialized
  }

  /// Whether a `Location` redirect targets any loopback/unspecified host or IP other than `allowedOrigin`.
  static func isUnsafeLoopbackLocation(_ raw: String, allowedOrigin: String) -> Bool {
    // WHATWG URL strips ASCII tab, LF, CR anywhere in the URL, and trims leading/trailing C0 controls + SP.
    var cleaned = ""
    cleaned.reserveCapacity(raw.count)
    for scalar in raw.unicodeScalars {
      let v = scalar.value
      if v == 0x09 || v == 0x0A || v == 0x0D { continue }
      cleaned.unicodeScalars.append(scalar)
    }
    var view = cleaned[...]
    while let first = view.unicodeScalars.first, first.value <= 0x20 { view = view.dropFirst() }
    while let last = view.unicodeScalars.last, last.value <= 0x20 { view = view.dropLast() }
    let text = String(view)
    guard !text.isEmpty else { return false }

    let hadBackslashOrControl = raw.contains("\\") || raw.unicodeScalars.contains(where: { $0.value < 0x20 || $0.value == 0x7F })
    let prefix2 = text.prefix(2).replacingOccurrences(of: "\\", with: "/")
    let scheme: String
    let afterSlashes: Substring
    let protocolRelative: Bool

    if prefix2 == "//" {
      scheme = "http"
      protocolRelative = true
      var rest = text.dropFirst(2)
      while let c = rest.first, c == "/" || c == "\\" { rest = rest.dropFirst() }
      afterSlashes = rest
    } else if let colon = text.firstIndex(of: ":"),
      colon > text.startIndex,
      let first = text.unicodeScalars.first,
      ((0x41...0x5A).contains(first.value) || (0x61...0x7A).contains(first.value)),
      text[..<colon].unicodeScalars.allSatisfy({ s in
        let v = s.value
        return (0x41...0x5A).contains(v) || (0x61...0x7A).contains(v) || (0x30...0x39).contains(v) || v == 0x2B || v == 0x2D || v == 0x2E
      })
    {
      scheme = text[..<colon].lowercased()
      protocolRelative = false
      guard scheme == "http" || scheme == "https" else { return false }
      var rest = text[text.index(after: colon)...]
      let slashCount = rest.prefix { $0 == "/" || $0 == "\\" }.count
      guard slashCount >= 2 else {
        return rest.first == "\\"
      }
      while let c = rest.first, c == "/" || c == "\\" { rest = rest.dropFirst() }
      afterSlashes = rest
    } else {
      return false
    }

    let authEnd = afterSlashes.firstIndex(where: { $0 == "/" || $0 == "\\" || $0 == "?" || $0 == "#" }) ?? afterSlashes.endIndex
    let authority = String(afterSlashes[..<authEnd])
    guard !authority.isEmpty else { return true }

    let hasUserinfo: Bool
    let hostPort: String
    if let at = authority.lastIndex(of: "@") {
      hasUserinfo = true
      hostPort = String(authority[authority.index(after: at)...])
    } else {
      hasUserinfo = false
      hostPort = authority
    }
    guard !hostPort.isEmpty else { return true }

    let rawHost: String
    let portText: String?
    if hostPort.hasPrefix("[") {
      guard let close = hostPort.firstIndex(of: "]") else { return true }
      rawHost = String(hostPort[...close])
      let after = hostPort[hostPort.index(after: close)...]
      if after.isEmpty {
        portText = nil
      } else if after.hasPrefix(":") {
        portText = String(after.dropFirst())
      } else {
        return true
      }
    } else if let colon = hostPort.firstIndex(of: ":") {
      if hostPort[hostPort.index(after: colon)...].contains(":") { return true }
      rawHost = String(hostPort[..<colon])
      portText = String(hostPort[hostPort.index(after: colon)...])
    } else {
      rawHost = hostPort
      portText = nil
    }

    let decodedHost: String
    if rawHost.contains("%") {
      guard let decoded = rawHost.removingPercentEncoding else { return true }
      if decoded.unicodeScalars.contains(where: { $0.value <= 0x20 || $0.value == 0x7F }) { return true }
      decodedHost = decoded
    } else {
      decodedHost = rawHost
    }

    let isLoopback = IPAddress.isLoopbackOrUnspecified(host: rawHost) || IPAddress.isLoopbackOrUnspecified(host: decodedHost)
    guard isLoopback else { return false }

    // Loopback redirect is only safe when it cleanly targets the relay's exact own origin.
    guard !protocolRelative, !hasUserinfo, !hadBackslashOrControl, !rawHost.contains("%"), scheme == "http" else {
      return true
    }
    let normalizedHost = decodedHost.lowercased()
    let effectiveOrigin: String
    if let portText, !portText.isEmpty {
      guard portText.unicodeScalars.allSatisfy({ (0x30...0x39).contains($0.value) }),
        let portNum = Int(portText), (1...65535).contains(portNum)
      else { return true }
      effectiveOrigin = portNum == 80 ? "http://\(normalizedHost)" : "http://\(normalizedHost):\(portNum)"
    } else {
      effectiveOrigin = "http://\(normalizedHost)"
    }
    return effectiveOrigin != allowedOrigin.lowercased()
  }
}
