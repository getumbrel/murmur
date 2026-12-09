// One request from the page, and its answer: from the kept app, from the
// app's own page, or from the person's Murmur, passed along as it comes.

import Foundation

/// Lives on the relay's queue: every callback it's handed runs there.
final class Exchange: @unchecked Sendable {
  let relay: Relay
  private let down: Wire
  private var up: Wire?
  private var buffer = Data()
  private(set) var request = HTTPHead(startLine: "GET / HTTP/1.1")
  /// What came after the request's head: the start of its body.
  private var pending = Data()
  /// An answer is on its way down, from somewhere: nothing else may start one.
  private var answered = false
  private var over = false
  /// The request is its head alone: nothing more is read from whoever sent it.
  private var headOnly = false
  /// Follows the answer's body to its end. Nil after an upgrade, which ends when either side hangs up.
  private var tracker: BodyTracker?

  init(relay: Relay, down: Wire) {
    self.relay = relay
    self.down = down
  }

  func start() {
    down.start(on: relay.queue)
    readRequest()
  }

  func close() {
    over = true
    down.cancel()
    up?.cancel()
  }

  private func readRequest() {
    down.read { [self] data, ended in
      buffer.append(data)
      switch HTTPHead.parse(buffer) {
      case .head(let head, let rest):
        request = head
        pending = rest
        buffer = Data()
        route()
      case .incomplete:
        ended ? close() : readRequest()
      case .malformed:
        respond(400, "Bad Request")
      }
    }
  }

  // ── Answers of the relay's own ────────────────────────────────────────────

  func respond(_ status: Int, _ reason: String, type: String = "text/plain; charset=utf-8", headers: [HTTPHead.Header] = [], body: Data = Data()) {
    guard !answered else { return }
    answered = true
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
    headers.append(.init("Content-Security-Policy", "frame-ancestors 'none'"))
    respond(200, "OK", type: file.type, headers: headers, body: file.data)
  }

  /// The rest of a request's body, for the app's own API: small, and all of it.
  func readBody(limit: Int = 64 * 1024, _ done: @escaping (Data) -> Void) {
    let length = max(0, request["Content-Length"].flatMap { Int($0) } ?? 0)
    guard length <= limit else { return respond(413, "Content Too Large") }
    func more() {
      if pending.count >= length { return done(pending.prefix(length)) }
      down.read { [self] data, ended in
        pending.append(data)
        ended && pending.count < length ? close() : more()
      }
    }
    more()
  }

  // ── Where a request goes ──────────────────────────────────────────────────

  private var path: String { request.path }
  private var isApp: Bool { path == "/__app" || path.hasPrefix("/__app/") }
  /// Hermes and Murmur's own server: never answered from the device (sw.js).
  private var isLive: Bool { path == "/hermes" || path.hasPrefix("/hermes/") || path == "/murmur" || path.hasPrefix("/murmur/") }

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
  /// before the sign-in the relay holds for the person could be lent to it.
  private var isReturn: Bool {
    guard request.method == "GET" else { return false }
    if path == "/murmur/sign-in/return" { return true }
    let prefix = "/hermes/api/mcp/oauth/callback/"
    guard path.hasPrefix(prefix) else { return false }
    let app = path.dropFirst(prefix.count).unicodeScalars
    let plain = { (c: Unicode.Scalar) in c.isASCII && (CharacterSet.alphanumerics.contains(c) || "._-".unicodeScalars.contains(c)) }
    return app.first.map { $0.isASCII && CharacterSet.alphanumerics.contains($0) } == true && app.allSatisfy(plain)
  }

  /// Whether the page asking is the one at this address: the web view says where a request comes from (`Sec-Fetch-Site`),
  /// and where it doesn't, a request from another page names it (`Origin`).
  private var isOwnPages: Bool {
    if let site = request["Sec-Fetch-Site"]?.lowercased() { return site == "same-origin" || site == "none" }
    guard let origin = request["Origin"] else { return true }
    return origin.lowercased() == local
  }

  /// Whether two secrets are the same, taking as long whichever way it comes out.
  static func same(_ a: String, _ b: String) -> Bool {
    let (a, b) = (Array(a.utf8), Array(b.utf8))
    guard a.count == b.count else { return false }
    return zip(a, b).reduce(UInt8(0)) { $0 | ($1.0 ^ $1.1) } == 0
  }

  private func route() {
    // The name the page was asked by must be this device's own: no other site can point its name here and be let in.
    guard let host = request["Host"], relay.authorities().contains(host.lowercased()) else { return respond(403, "Forbidden") }
    if path == "/__app/enter" { return enter() }
    let carries = Cookies.pairs(request["Cookie"]).contains { $0.name == Relay.cookie && Exchange.same($0.value, relay.secret) }
    guard !relay.isGuarded || carries || isReturn else { return respond(403, "Forbidden") }
    if relay.isGuarded, !carries {
      // A stranger's return is its address and nothing more: no body to carry a second request in behind it.
      guard pending.isEmpty, request["Content-Length"] == nil, request["Transfer-Encoding"] == nil else { return respond(403, "Forbidden") }
      headOnly = true
    }
    // A cookie goes to every port of this device, so a page from another one, shown in the window for a while, carries
    // it too. Whatever changes something, and every call of the app's own, has to come from Murmur's own page.
    if relay.isGuarded, !["GET", "HEAD"].contains(request.method) || path.hasPrefix("/__app/api/"), !isOwnPages {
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

  /// The app's web view arriving (`Relay.entry`): it shows the key only it was given, and leaves with the cookie.
  private func enter() {
    let query = URLComponents(string: request.target)?.queryItems ?? []
    let value = { (name: String) in query.first { $0.name == name }?.value ?? "" }
    let to = value("to")
    guard request.method == "GET", Exchange.same(value("key"), relay.secret), to.hasPrefix("/"), !to.hasPrefix("//"), !to.contains("\\") else {
      return respond(403, "Forbidden")
    }
    let target = to.addingPercentEncoding(withAllowedCharacters: .urlFragmentAllowed.union(.init(charactersIn: "#%"))) ?? "/"
    respond(302, "Found", headers: [
      .init("Location", target),
      .init("Set-Cookie", "\(Relay.cookie)=\(relay.secret); Path=/; HttpOnly; SameSite=Lax"),
    ])
  }

  // ── To Murmur and back ────────────────────────────────────────────────────

  private var local: String { "http://\(request["Host"] ?? "")" }

  private func proxy(to server: Server) {
    let page = isPage
    let keptPage = page ? relay.kept?.page : nil
    let upgrade = request.lists("Connection", "upgrade")

    // The request as Murmur should get it, naming the address it's reached at: its own on the home network, or the one it
    // knows itself by when it's reached from anywhere (Anywhere.swift).
    let addressed = { [self] (upstream: Upstream) -> (head: HTTPHead, cookies: String) in
      var outgoing = request
      outgoing.set("Host", upstream.authority)
      // Murmur checks that a request comes from its own page (server/http.ts): it does, at the address the person knows it by.
      if let origin = outgoing["Origin"], origin.lowercased() == local { outgoing.set("Origin", upstream.origin) }
      if let referer = outgoing["Referer"], referer.lowercased().hasPrefix(local) {
        outgoing.set("Referer", upstream.origin + referer.dropFirst(local.count))
      }
      var cookies = Cookies.pairs(outgoing["Cookie"]).filter { $0.name != Relay.cookie }
      // The sign-in the relay holds is for what sits in front of Murmur at home. From anywhere nothing sits in front, so it stays here.
      if upstream == server.upstream {
        for (name, value) in server.cookies.sorted(by: { $0.key < $1.key }) where !cookies.contains(where: { $0.name == name }) {
          cookies.append((name, value))
        }
      }
      let cookieHeader = Cookies.header(cookies)
      if cookies.isEmpty { outgoing.remove("Cookie") } else { outgoing.set("Cookie", cookieHeader) }
      // One request to a connection: where each answer ends is then never in doubt.
      if !upgrade { outgoing.set("Connection", "close") }
      outgoing.remove("Keep-Alive")
      outgoing.remove("Proxy-Connection")
      return (outgoing, cookieHeader)
    }

    let away = { [self] (error: DialError) in
      guard !answered, !over else { return }
      relay.noteFailed()
      // Why, for the app's own page to say: at once when it stands in here, or when it's opened from the kept Murmur's Settings.
      if error == .untrusted || (page && keptPage == nil) { relay.reach = Relay.Reach(error) }
      if let keptPage { return serve(keptPage, kept: true) }
      guard page else { return close() }  // As a browser sees a server that's away: no answer at all.
      shellPage()
    }
    if relay.justFailed || relay.hopeless, !page { return close() }
    if keptPage != nil {
      relay.queue.asyncAfter(deadline: .now() + relay.patience) { away(.unreachable) }
    }

    relay.dial(server)(relay.queue, Dial.patience) { [self] result in
      switch result {
      case .failure(let error):
        away(error)
      case .success(let (wire, upstream)):
        guard !answered, !over else { return wire.cancel() }
        up = wire
        let outgoing = addressed(upstream)
        wire.write(outgoing.head.serialized + pending) { sent in
          if !sent { away(.unreachable) }
        }
        pending = Data()
        if !headOnly { pumpUp() }
        readAnswer(page: page, keptPage: keptPage, upstream: upstream, cookies: outgoing.cookies, away: away)
      }
    }
  }

  /// The request's body, and after an upgrade whatever the page says: on to Murmur as it comes.
  private func pumpUp() {
    down.read { [self] data, ended in
      guard !over, let up else { return }
      // The page went away (a fetch given up on, a tab closed): so does its request.
      if ended && data.isEmpty { return close() }
      up.write(data) { [self] sent in
        sent && !ended ? pumpUp() : close()
      }
    }
  }

  private func readAnswer(page: Bool, keptPage: KeptStore.File?, upstream: Upstream, cookies: String, away: @escaping (DialError) -> Void) {
    guard let up else { return }
    up.read { [self] data, ended in
      guard !answered, !over else { return }
      buffer.append(data)
      switch HTTPHead.parse(buffer) {
      case .incomplete:
        ended ? away(.unreachable) : readAnswer(page: page, keptPage: keptPage, upstream: upstream, cookies: cookies, away: away)
      case .malformed:
        away(.unreachable)
      case .head(let head, let rest):
        buffer = Data()
        // Something in front of Murmur saying it's away isn't Murmur (sw.js).
        if let keptPage, [502, 503, 504].contains(head.status) { return serve(keptPage, kept: true) }
        // "Early hints" and the like: passed on, and the real answer follows.
        if (100..<200).contains(head.status), head.status != 101 {
          down.write(head.serialized)
          buffer = rest
          return readAnswer(page: page, keptPage: keptPage, upstream: upstream, cookies: cookies, away: away)
        }
        answered = true
        if page, (200..<400).contains(head.status) { relay.noteReached(cookies: cookies.isEmpty ? nil : cookies, home: upstream == relay.saved?.upstream) }
        // A call (not a screen) sent off to another address: a sign-in in front of Murmur wants the person again.
        if !page, isLive, (300..<400).contains(head.status), let location = head["Location"]?.lowercased(),
          location.hasPrefix("http"), !location.hasPrefix(upstream.origin)
        {
          relay.noteSignedOut()
        }
        tracker = head.status == 101 ? nil : BodyTracker(BodyFraming.response(head, to: request.method))
        down.write(rewritten(head, from: upstream)) { [self] sent in
          sent ? pass(rest, ended: ended) : close()
        }
      }
    }
  }

  /// Passes a piece of the answer down, then reads the next, until the answer says it's over or Murmur hangs up.
  private func pass(_ data: Data, ended: Bool) {
    guard !over else { return }
    tracker?.consume(data)
    let last = ended || tracker?.finished == true
    let next = { [self] in
      guard !over else { return }
      if last {
        over = true
        down.finish()
        up?.cancel()
      } else {
        up?.read { [self] data, ended in pass(data, ended: ended) }
      }
    }
    data.isEmpty ? next() : down.write(data) { [self] sent in sent ? next() : close() }
  }

  /// The answer's head, as the page at its local address should see it.
  private func rewritten(_ head: HTTPHead, from upstream: Upstream) -> Data {
    var out = head
    out.remove("Set-Cookie")
    for line in head.all("Set-Cookie") {
      guard let cookie = Cookies.parse(setCookie: line) else { continue }
      if cookie.name.hasPrefix("__Host-") || cookie.name.hasPrefix("__Secure-") {
        // Only a secure page may hold these, and the page here is plain http on this device. The relay holds it instead.
        let gone = cookie.value.isEmpty || cookie.attributes.contains { $0.lowercased() == "max-age=0" || $0.lowercased().hasPrefix("max-age=-") }
        relay.hold(cookie: cookie.name, gone ? nil : cookie.value)
        continue
      }
      // The cookie is for the address the page is at, which isn't Murmur's own name and isn't https.
      let attributes = cookie.attributes.filter { !$0.lowercased().hasPrefix("domain=") && $0.lowercased() != "secure" }
      out.headers.append(.init("Set-Cookie", (["\(cookie.name)=\(cookie.value)"] + attributes).joined(separator: "; ")))
    }
    // A redirect to Murmur's own address stays on the local one. Any other (a sign-in page somewhere) goes where it says.
    if let location = head["Location"], location.lowercased().hasPrefix(upstream.origin),
      location.count == upstream.origin.count || "/?#".contains(location[location.index(location.startIndex, offsetBy: upstream.origin.count)])
    {
      out.set("Location", local + location.dropFirst(upstream.origin.count))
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
}
