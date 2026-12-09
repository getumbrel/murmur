// The relay: the person's own Murmur, on a local address.
//
// A web view only gives a page the microphone, the clipboard and the share
// sheet in a secure context, and at home most Murmurs are plain http
// (http://umbrel.local). A page from this device itself is always secure. So
// the app's web view opens http://127.0.0.1:<port>, and the relay passes
// every request on to the Murmur the person chose, byte for byte, changing
// only the names in a few headers. Murmur's server sees what a browser at its
// own address would send, and its page behaves exactly as it does in one:
// cookies, uploads, streamed replies and the live connection included. It is
// the desktop app's arrangement (desktop/main.ts), with the server at the
// other end of the network instead of inside the app.
//
// The relay also keeps the app itself on the device and opens it when Murmur
// doesn't answer (Kept.swift), and serves the app's own first-run page and
// its small API under /__app/ (Shell.swift).
//
// Nothing else on the device may use it: every request must carry a cookie
// only the app's own web view has, new each launch, the way the desktop app's
// server wants its header (server/app.ts, `requireHeader`).

import Foundation
import Network

/// The Murmur this device opens.
public struct Server: Codable, Equatable, Sendable {
  public var upstream: Upstream
  public var `where`: Where
  /// Sign-in cookies from whatever sits in front of Murmur (umbrelOS's), kept here and sent along, never shown to the page.
  public var cookies: [String: String]
  /// The one authority whose certificates it's trusted by: an Umbrel's own (Trust.swift). Nil for the device's usual trust.
  public var anchor: Data?
  /// Where it is from anywhere, once its server has said (Anywhere.swift). Missing in what earlier builds saved.
  public var remote: Remote?

  public init(upstream: Upstream, where: Where, cookies: [String: String] = [:], anchor: Data? = nil, remote: Remote? = nil) {
    self.upstream = upstream
    self.where = `where`
    self.cookies = cookies
    self.anchor = anchor
    self.remote = remote
  }

  /// It didn't answer the last time a page asked. Missing in what earlier builds saved.
  public var away: Bool?

  /// What to show for it (see `Found.host`).
  public var host: String { Found(upstream: upstream, where: `where`, signIn: false).host }
}

/// What the device's connection says about whether a Murmur could answer at all.
enum Hope {
  /// A name or address that only means something on the network it's on: a home's.
  static func isLocal(_ host: String) -> Bool {
    let host = host.lowercased()
    if host == "localhost" || host.hasPrefix("127.") || host == "[::1]" { return false }
    if host.hasSuffix(".local") || !host.contains(".") && !host.contains(":") { return true }
    let parts = host.split(separator: ".").compactMap { UInt8($0) }
    guard parts.count == 4, host.split(separator: ".").count == 4 else { return host.hasPrefix("[fe80:") || host.hasPrefix("[fd") || host.hasPrefix("[fc") }
    return parts[0] == 10 || parts[0] == 192 && parts[1] == 168 || parts[0] == 172 && (16...31).contains(parts[1]) || parts[0] == 169 && parts[1] == 254
  }

  /// Whether there's no point waiting on it: a Murmur at a home address, and a device with no Wi-Fi, cable or VPN to be at home through.
  static func none(for host: String, wifi: Bool, wired: Bool, other: Bool) -> Bool {
    isLocal(host) && !wifi && !wired && !other
  }
}

public final class Relay: @unchecked Sendable {
  public struct App: Sendable {
    public var platform: String
    public var device: String
    public var version: String
    public init(platform: String, device: String, version: String) {
      self.platform = platform
      self.device = device
      self.version = version
    }
  }

  /// Why the app's own page is standing in for Murmur.
  enum Reach: String {
    case unreachable
    case denied = "local-network-denied"
    /// An Umbrel answered with a certificate from another authority than the one remembered for it (Trust.swift).
    case changed = "identity-changed"

    init(_ error: DialError) {
      switch error {
      case .unreachable: self = .unreachable
      case .denied: self = .denied
      case .untrusted: self = .changed
      }
    }
  }

  /// The cookie every request must carry.
  public static let cookie = "murmur_app"
  /// The port the page's address is built on. Browser storage is filed by address, so it has to stay put.
  public static let port: UInt16 = 28687
  /// How long a page waits on Murmur before the kept one opens instead (sw.js's PATIENCE).
  static var patience: TimeInterval = 3
  /// How long after a page opens the app is looked at for keeping: once the page has what it needs for its first screen (src/lib/keep-app.ts).
  static var keepAfter: TimeInterval = 2

  public let secret: String
  public let app: App
  /// The port it's listening on, once started.
  public private(set) var port: UInt16 = 0
  /// Called on the main queue when the page's API connects this device to a Murmur, or forgets it.
  public var onServerChange: (@Sendable (Server?) -> Void)?
  /// Called on the main queue when what sits in front of Murmur (umbrelOS's sign-in) stops letting the page's calls through:
  /// its session ran out. Opening the page again is what takes the person to its sign-in.
  public var onSignedOut: (@Sendable () -> Void)?
  /// The way to a Murmur from anywhere, which the app brings (Anywhere.swift). Set before `start`. Without it, home is the only way.
  public var carrier: (any Carrier)?
  /// Called on the main queue when the app's own page has looked for a Murmur, or at an address, and had its answer. The first
  /// look is what raises iOS's own local-network question, so after it the app may put another of its own.
  public var onLooked: (@Sendable () -> Void)?

  let queue = DispatchQueue(label: "murmur.relay")
  let shell: URL?
  private let storage: URL
  private let guarded: Bool
  private var listener: NWListener?
  private let keeper: Keeper
  private let monitor = NWPathMonitor()
  private var path: NWPath?

  // On `queue`:
  private(set) var saved: Server?
  private(set) var kept: KeptStore?
  var reach: Reach?
  private var failedAt = Date.distantPast
  private var signedOutAt = Date.distantPast
  /// Murmur's address at home didn't answer and the way from anywhere is being used. Home is tried again quietly, now and then.
  private var out = false
  private var triedHomeAt = Date.distantPast
  private var learnedAt = Date.distantPast
  /// The cookies the page's last screen went to Murmur with (its sign-in to Murmur itself among them), for what the app
  /// asks of Murmur on its own behalf (`learn`, `activity`).
  private var pageCookies: String?
  /// Murmurs a code has just led to, by the address the page was given for them, until the person opens one (Shell.swift).
  var introduced: [String: Found] = [:]

  /// - Parameters:
  ///   - shell: The folder holding the app's own built page (index.html and its assets), served under /__app/.
  ///   - storage: Where the chosen Murmur and the kept copy of its app live.
  ///   - guarded: False only for development on a Mac, where a browser stands in for the app's web view.
  public init(app: App, shell: URL?, storage: URL, guarded: Bool = true) {
    self.app = app
    self.shell = shell
    self.storage = storage
    self.guarded = guarded
    keeper = Keeper(queue: queue)
    var bytes = [UInt8](repeating: 0, count: 24)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    secret = Data(bytes).base64EncodedString().replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    try? FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true)
    saved = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Server.self, from: $0) }
    kept = saved.map { store(for: $0) }
    monitor.pathUpdateHandler = { [weak self] path in
      self?.path = path
      // A different network: home may be in reach again, or gone.
      self?.triedHomeAt = .distantPast
    }
    monitor.start(queue: queue)
  }

  deinit {
    monitor.cancel()
  }

  // ── The chosen Murmur ─────────────────────────────────────────────────────

  private var file: URL { storage.appendingPathComponent("murmur.json") }

  private func store(for server: Server) -> KeptStore {
    KeptStore(root: storage.appendingPathComponent("kept", isDirectory: true).appendingPathComponent(server.upstream.key, isDirectory: true))
  }

  public var server: Server? { queue.sync { saved } }

  /// The page's address.
  public var origin: String { "http://127.0.0.1:\(port)" }

  /// The way in for the app's own web view: an address that gives it the cookie and sends it on to a path.
  /// Opening it is the web view's first request, so nothing waits on a cookie being set from outside first.
  public func entry(to path: String) -> URL {
    var url = URLComponents(string: origin + "/__app/enter")!
    url.queryItems = [URLQueryItem(name: "key", value: secret), URLQueryItem(name: "to", value: path)]
    return url.url!
  }

  private func save() {
    if let saved, let data = try? JSONEncoder().encode(saved) {
      // Sign-in cookies are in here: the app's alone, and unreadable while the phone has never been unlocked.
      try? data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
    } else {
      try? FileManager.default.removeItem(at: file)
    }
  }

  /// On `queue`.
  func connect(_ found: Found) {
    // The same Murmur again keeps what it had: its sign-in, and its app.
    if saved?.upstream != found.upstream {
      saved = Server(upstream: found.upstream, where: found.where, anchor: found.anchor, remote: found.remote)
      kept = saved.map { store(for: $0) }
      pageCookies = nil
    } else {
      // Choosing it again is also how a person says an Umbrel's new certificate (umbrelOS's Reset certificate) is theirs.
      saved?.where = found.where
      saved?.anchor = found.anchor
      if let remote = found.remote { saved?.remote = remote }
    }
    out = false
    triedHomeAt = .distantPast
    learnedAt = .distantPast
    reach = nil
    failedAt = .distantPast
    save()
    announce()
  }

  /// On `queue`.
  func forget() {
    kept?.forget()
    saved = nil
    kept = nil
    reach = nil
    pageCookies = nil
    save()
    announce()
  }

  private func announce() {
    let server = saved
    let tell = onServerChange
    DispatchQueue.main.async { tell?(server) }
  }

  /// Takes the sign-in cookies a person got from what sits in front of Murmur (umbrelOS's sign-in page), for the relay to send along.
  public func adopt(cookies: [String: String]) {
    queue.async {
      guard self.saved != nil, !cookies.isEmpty else { return }
      self.saved?.cookies.merge(cookies) { _, new in new }
      self.reach = nil
      self.failedAt = .distantPast
      self.save()
    }
  }

  // ── Listening ─────────────────────────────────────────────────────────────

  /// Starts listening on this device alone. The usual port, or one of the next few if something has it.
  public func start() throws {
    try queue.sync {
      guard listener == nil else { return }
      var last: Error = NWError.posix(.EADDRINUSE)
      for candidate in Relay.port...(Relay.port + 4) {
        do {
          listener = try listen(on: candidate)
          port = candidate
          return
        } catch {
          last = error
        }
      }
      throw last
    }
  }

  /// Stops listening and lets every connection go. iOS takes a suspended app's sockets back anyway; `start` opens it again.
  public func stop() {
    queue.sync {
      listener?.cancel()
      listener = nil
    }
  }

  private func listen(on port: UInt16) throws -> NWListener {
    let parameters = NWParameters.tcp
    parameters.allowLocalEndpointReuse = true
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port)!)
    let listener = try NWListener(using: parameters)
    // A port that's taken says so here, not from the initializer.
    let ready = DispatchSemaphore(value: 0)
    var failure: NWError?
    listener.stateUpdateHandler = { state in
      switch state {
      case .ready: ready.signal()
      case .failed(let error), .waiting(let error):
        failure = error
        ready.signal()
      default: break
      }
    }
    listener.newConnectionHandler = { [weak self] connection in
      guard let self else { return connection.cancel() }
      Exchange(relay: self, down: Wire(connection)).start()
    }
    // Its own queue for the state, so waiting here on the relay's doesn't hold it up.
    listener.start(queue: DispatchQueue(label: "murmur.relay.listener"))
    guard ready.wait(timeout: .now() + 3) == .success, failure == nil else {
      listener.cancel()
      throw failure ?? NWError.posix(.ETIMEDOUT)
    }
    listener.stateUpdateHandler = nil
    return listener
  }

  // ── What an exchange asks of the relay (on `queue`) ───────────────────────

  var isGuarded: Bool { guarded }

  func authorities() -> [String] { ["127.0.0.1:\(port)", "localhost:\(port)"] }

  /// Whether Murmur failed to answer a moment ago: the rest of a page's requests needn't each wait to find out.
  var justFailed: Bool { Date().timeIntervalSince(failedAt) < 1.5 }

  func noteFailed() {
    failedAt = Date()
    if saved?.away != true {
      saved?.away = true
      save()
    }
  }

  /// A phone on mobile data alone can't be on the network a home's Murmur is on: its kept page opens at once.
  /// (Unless there's a way to it from anywhere.)
  var hopeless: Bool {
    guard let saved, let path, saved.remote == nil || carrier == nil else { return false }
    return Hope.none(for: saved.upstream.host, wifi: path.usesInterfaceType(.wifi), wired: path.usesInterfaceType(.wiredEthernet), other: path.usesInterfaceType(.other))
  }

  /// How long a screen waits on Murmur before the kept one opens. Shorter when it was away the last time:
  /// it likely still is, and the page saying so beats an empty screen. It takes the page's place the moment it's back.
  var patience: TimeInterval { hopeless ? 0 : saved?.away == true ? min(1, Relay.patience) : Relay.patience }

  /// Murmur answered a page: it's in reach, and its app is worth keeping.
  /// - Parameter home: It answered at its own address on the home network, where it can be asked how to reach it from anywhere.
  func noteReached(cookies: String?, home: Bool) {
    reach = nil
    failedAt = .distantPast
    if saved?.away == true {
      saved?.away = nil
      save()
    }
    if let cookies { pageCookies = cookies }
    guard let saved, let kept else { return }
    let keeper = self.keeper
    let dial = self.dial(saved)
    queue.asyncAfter(deadline: .now() + Relay.keepAfter) { keeper.keep(via: dial, cookies: cookies, into: kept) }
    if home { learn(from: saved, cookies: cookies) }
  }

  // ── Home, or anywhere ─────────────────────────────────────────────────────

  /// How long home gets to answer when there's another way: on the same Wi-Fi it answers in a few milliseconds.
  static var homePatience: TimeInterval = 1.5
  /// How often home is tried again while the other way is in use.
  static var homeAgain: TimeInterval = 20

  /// The way to a Murmur right now: its address on the home network, and where its server has said how, from anywhere.
  /// Home comes first and stays the way while it answers. When it doesn't, the other way takes over at once and home is
  /// tried again quietly, so walking back in the door moves the phone back onto the Wi-Fi without anyone noticing.
  func dial(_ server: Server) -> Dialer {
    let home = Dial.to(server.upstream, trusting: server.anchor)
    guard let remote = server.remote, let carrier else { return home }
    let anywhere = Dial.to(remote, by: carrier)
    // One a code led to has no address at home at all.
    if server.where == .anywhere { return anywhere }
    return { [weak self] queue, timeout, done in
      guard let self else { return done(.failure(.unreachable)) }
      if self.out {
        self.tryHome(home)
        return anywhere(queue, timeout) { result in
          // (Both ways gone is how it looks with no connection at all: home's answer is the one to give.)
          if case .failure = result { return home(queue, timeout, done) }
          done(result)
        }
      }
      home(queue, min(timeout, Relay.homePatience)) { result in
        switch result {
        case .success:
          done(result)
        case .failure(let error):
          // (Something else answering at home's address, as at a friend's with an Umbrel of their own, is home out of
          // reach too: the other way is Murmur itself, known by its key. If there's no getting there, home's answer stands.)
          anywhere(queue, timeout) { other in
            guard case .success = other else { return done(.failure(error)) }
            self.out = true
            self.triedHomeAt = Date()
            done(other)
          }
        }
      }
    }
  }

  private func tryHome(_ home: Dialer) {
    guard Date().timeIntervalSince(triedHomeAt) > Relay.homeAgain else { return }
    triedHomeAt = Date()
    home(queue, Relay.homePatience) { [weak self] result in
      guard case .success(let (wire, _)) = result else { return }
      wire.cancel()
      self?.out = false
    }
  }

  /// Why a code didn't lead to a Murmur.
  enum CodeError: String, Error {
    /// The Murmur answered and wouldn't take it: used already, or more than ten minutes old.
    case refused = "code"
    /// Nothing answered: the Murmur is off, or this device has no connection.
    case unreachable
  }

  /// Shows a code to the Murmur it names. If the Murmur takes it, this device is one it lets in from then on. Called on `queue`.
  func introduce(_ code: Code, _ done: @escaping (Result<Found, CodeError>) -> Void) {
    guard let carrier else { return done(.failure(.unreachable)) }
    let body = try? JSONSerialization.data(withJSONObject: ["code": code.text, "name": app.device])
    Ask.send(via: Dial.to(code.remote, by: carrier), "POST", "/murmur/anywhere/pair", body: body, queue: queue, timeout: 20) { [weak self] result in
      guard let self, case .success(let answer) = result else { return done(.failure(.unreachable)) }
      guard answer.status == 200, let port = answer.json?["port"] as? Int, let port = UInt16(exactly: port), port > 0 else { return done(.failure(.refused)) }
      // It has no address on any network. This one is made of its id, so the page and what's kept for it have a name to go by.
      let found = Found(
        upstream: Upstream(secure: false, host: "\(code.remote.id.prefix(20)).anywhere", port: port), where: .anywhere, signIn: false,
        remote: Remote(id: code.remote.id, relay: code.remote.relay, port: port))
      self.introduced[found.origin] = found
      done(.success(found))
    }
  }

  /// At home, a Murmur is asked how it's reached from anywhere, and told this device is one to let in (`POST /murmur/anywhere/phones`).
  /// Once a day is plenty: neither answer changes. A Murmur from before it could be reached this way says nothing, and nothing is kept.
  private func learn(from server: Server, cookies: String?) {
    guard let carrier, server.where != .anywhere, Date().timeIntervalSince(learnedAt) > 24 * 60 * 60 else { return }
    learnedAt = Date()
    let queue = self.queue
    let body = try? JSONSerialization.data(withJSONObject: ["id": carrier.id, "name": app.device])
    let gate = Cookies.header(server.cookies.sorted { $0.key < $1.key }.map { ($0.key, $0.value) } + Cookies.pairs(cookies).filter { server.cookies[$0.name] == nil })
    Ask.send(via: Dial.to(server.upstream, trusting: server.anchor), "POST", "/murmur/anywhere/phones", body: body, cookies: gate, queue: queue) { [weak self] result in
      guard let self, case .success(let answer) = result, answer.status == 200, answer.isJSON, let json = answer.json,
        json["available"] as? Bool == true, json["on"] as? Bool == true, let id = json["id"] as? String, Remote.isID(id),
        let port = json["port"] as? Int, let port = UInt16(exactly: port), self.saved?.upstream == server.upstream
      else { return }
      let remote = Remote(id: id, relay: json["relay"] as? String, port: port)
      guard self.saved?.remote != remote else { return }
      self.saved?.remote = remote
      self.save()
      self.announce()
    }
  }

  /// Tells this device's Murmur where one of its agent-at-work Live Activities can be reached (`POST`, with the chat's tag
  /// and which Hermes), or that it's gone (`DELETE`): `POST|DELETE /murmur/notifications/activities` (server/notifications.ts).
  /// Signed in as the page is, as `learn` asks, and by whichever way the relay is reaching Murmur right now, home or
  /// anywhere (the sign-in held for what sits in front of Murmur at home goes only home). Says Murmur's answer's status,
  /// or nil when it couldn't be reached (or there's no Murmur).
  public func activity(_ method: String, address: String, tag: String? = nil, hermes: String? = nil) async -> Int? {
    var body: [String: String] = ["address": address]
    if method == "POST" {
      body["tag"] = tag
      body["hermes"] = hermes
    }
    guard ["POST", "DELETE"].contains(method), let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys]) else { return nil }
    let ask: (Dialer, Server, String?)? = queue.sync { saved.map { (dial($0), $0, pageCookies) } }
    guard let (dial, server, page) = ask else { return nil }
    let cookies = { (upstream: Upstream) -> String? in
      let pairs = Cookies.pairs(page).filter { server.cookies[$0.name] == nil }
      let held = upstream == server.upstream ? server.cookies.sorted { $0.key < $1.key }.map { ($0.key, $0.value) } : []
      return Cookies.header(held + pairs)
    }
    return await withCheckedContinuation { continuation in
      queue.async {
        Ask.send(via: dial, method, LiveWork.route, body: data, cookiesFor: cookies, queue: self.queue) { result in
          continuation.resume(returning: (try? result.get())?.status)
        }
      }
    }
  }

  func looked() {
    let tell = onLooked
    DispatchQueue.main.async { tell?() }
  }

  /// One of the page's calls was sent to a sign-in page somewhere else instead of answered. Said once, not for every call that follows.
  func noteSignedOut() {
    guard Date().timeIntervalSince(signedOutAt) > 5 else { return }
    signedOutAt = Date()
    let tell = onSignedOut
    DispatchQueue.main.async { tell?() }
  }

  /// A cookie that only a secure page may hold can't live in the web view at a plain local address: the relay holds it instead.
  func hold(cookie name: String, _ value: String?) {
    guard saved != nil else { return }
    if let value { saved?.cookies[name] = value } else { saved?.cookies[name] = nil }
    save()
  }
}
