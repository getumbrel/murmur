// The relay: the person's own Murmur, on a local address.
//
// A Murmur is reached by a key, not at an address (Anywhere.swift), and a web
// view needs an address to open. A page from this device itself is also
// always a secure one, with the microphone, the clipboard and the share
// sheet. So the app's web view opens http://127.0.0.1:<port>, and the relay
// passes every request on to the Murmur the person chose, byte for byte,
// changing only the names in a few headers. Murmur's server sees what a browser at its
// own address would send, and its page behaves exactly as it does in one:
// cookies, uploads, streamed replies and the live connection included. It is
// the desktop app's arrangement (desktop/main.ts), with the server somewhere
// else instead of inside the app.
//
// The relay also keeps the app itself on the device and opens it when Murmur
// doesn't answer (Kept.swift), and serves the app's own first-run page and
// its small API under /__app/ (Shell.swift).
//
// Nothing else on the device may use it: every request must carry a cookie
// only the app's own web view has, new each launch, the way the desktop app's
// server wants its header (server/app.ts, `requireHeader`).

import Darwin
import Foundation
import Network
import Security

/// A Murmur this device knows: one whose code it was shown, and that lets it in.
public struct Server: Codable, Equatable, Sendable {
  /// Where it is, by its key.
  public var remote: Remote
  /// Where its person opens it in a browser ("http://umbrel.local:18793"), as it said when it took the code. The relay
  /// never calls it there: it's for show, and for what the page works out from where Murmur lives. Nil when it couldn't say.
  public var address: String?
  /// When this device was let in.
  public var added: Date
  /// The last time a page asked, it didn't answer within the usual wait.
  public var away: Bool?

  public init(remote: Remote, address: String? = nil, added: Date = Date()) {
    self.remote = remote
    self.address = address
    self.added = added
  }

  /// What the app knows it by, and files what's its under: its key's own id (64 hex). It never changes.
  public var id: String { remote.id }

  /// What to show for it: where it lives, without the port people never say ("umbrel.local").
  public var name: String? { address.flatMap { Upstream(origin: $0)?.host } }
}

/// Cryptographically secure random bytes, checking `SecRandomCopyBytes` and never silently returning zeroes.
enum SecureRandom {
  static func bytes(_ count: Int) -> Data {
    var buf = [UInt8](repeating: 0, count: count)
    let status = SecRandomCopyBytes(kSecRandomDefault, count, &buf)
    if status != errSecSuccess {
      assertionFailure("SecRandomCopyBytes failed with OSStatus \(status)")
      var rng = SystemRandomNumberGenerator()
      for i in 0..<count {
        buf[i] = UInt8.random(in: 0...255, using: &rng)
      }
    }
    return Data(buf)
  }

  static func token(bytes count: Int = 24) -> String {
    bytes(count).base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}

/// Atomic file writes whose temporary file is created with mode `0o600` before any sensitive bytes are written.
enum SecureFile {
  static func write(_ data: Data, to destination: URL) throws {
    let dir = destination.deletingLastPathComponent()
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    let tempURL = dir.appendingPathComponent(".\(destination.lastPathComponent).\(UUID().uuidString).tmp")
    let fd = open(tempURL.path, O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, mode_t(0o600))
    guard fd >= 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    var moved = false
    defer {
      if !moved { _ = unlink(tempURL.path) }
    }
    do {
      try data.withUnsafeBytes { raw in
        guard let base = raw.baseAddress else { return }
        var written = 0
        while written < raw.count {
          let n = Darwin.write(fd, base.advanced(by: written), raw.count - written)
          if n < 0 {
            if errno == EINTR { continue }
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
          }
          written += n
        }
      }
      _ = fsync(fd)
      _ = close(fd)
    } catch {
      _ = close(fd)
      throw error
    }
    _ = chmod(tempURL.path, mode_t(0o600))
    #if os(iOS)
      try? FileManager.default.setAttributes(
        [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
        ofItemAtPath: tempURL.path
      )
    #endif
    guard rename(tempURL.path, destination.path) == 0 else {
      throw NSError(domain: NSPOSIXErrorDomain, code: Int(errno))
    }
    moved = true
  }

  static func isNotFound(_ error: Error) -> Bool {
    let ns = error as NSError
    return (ns.domain == NSCocoaErrorDomain && ns.code == NSFileReadNoSuchFileError)
      || (ns.domain == NSPOSIXErrorDomain && ns.code == Int(ENOENT))
  }
}

/// "0.18.2" against "0.19.0": which of two versions came first, part by part. One that isn't numbers ("dev") is never old.
enum Version {
  static func parts(_ text: String) -> [Int]? {
    let trimmed = text.trimmingCharacters(in: .whitespaces)
    guard !trimmed.isEmpty else { return nil }
    // Drop pre-release ("-beta.1") or build metadata ("+build.42"), matching shared/native-app.ts.
    let core = trimmed.prefix { $0 != "-" && $0 != "+" }
    guard !core.isEmpty else { return nil }
    let pieces = core.split(separator: ".", omittingEmptySubsequences: false)
    guard !pieces.isEmpty else { return nil }
    var parsed: [Int] = []
    parsed.reserveCapacity(pieces.count)
    for piece in pieces {
      guard !piece.isEmpty, piece.unicodeScalars.allSatisfy({ (0x30...0x39).contains($0.value) }),
        let value = Int(piece), value >= 0
      else { return nil }
      parsed.append(value)
    }
    return parsed
  }

  static func older(_ version: String?, than floor: String?) -> Bool {
    guard let version, let floor, let a = parts(version), let b = parts(floor) else { return false }
    for i in 0..<max(a.count, b.count) {
      let (x, y) = (i < a.count ? a[i] : 0, i < b.count ? b[i] : 0)
      if x != y { return x < y }
    }
    return false
  }
}

public final class Relay: @unchecked Sendable {
  public struct App: Sendable {
    public var platform: String
    public var device: String
    public var name: String
    public var version: String
    public init(platform: String, device: String, name: String? = nil, version: String) {
      self.platform = platform
      self.device = device
      self.name = name ?? device
      self.version = version
    }
  }

  /// Why the app's own page is standing in for Murmur.
  enum Reach: String {
    case unreachable
    /// Murmur is newer than this app can work with (it says the oldest app it takes: `Murmur-App-Floor`).
    case appTooOld = "app-too-old"
    /// Murmur is older than this app needs (`Relay.murmurFloor`).
    case murmurTooOld = "murmur-too-old"
  }

  /// The cookie every request must carry.
  public static let cookie = "murmur_app"
  /// The port the page's address is built on. Browser storage is filed by address, so it has to stay put.
  public static let port: UInt16 = 28687
  /// Maximum concurrent client connections accepted by the local relay.
  static let maxConnections = 128
  /// How long a single-use `/__app/enter` nonce stays valid.
  private static let entryNonceTTL: TimeInterval = 60
  private static let maxEntryNonces = 64
  /// The oldest Murmur this app works with, by the version it says on every page (`Murmur-Version`).
  static var murmurFloor = "0.18.0"
  /// How long a page waits on Murmur before the kept one opens instead (sw.js's PATIENCE).
  static var patience: TimeInterval = 3
  /// How long after a page opens the app is looked at for keeping: once the page has what it needs for its first screen (src/lib/keep-app.ts).
  static var keepAfter: TimeInterval = 2

  public let secret: String
  public let app: App

  /// The port it's listening on, once started.
  public var port: UInt16 { queue.sync { _port } }
  /// Called on the main queue when the Murmur this device opens changes: a code was taken, another it knows was chosen,
  /// or it was forgotten (nil with none left).
  public var onServerChange: (@Sendable (Server?) -> Void)? {
    get { queue.sync { _onServerChange } }
    set { queue.sync { _onServerChange = newValue } }
  }
  /// Called on the main queue when a Murmur is forgotten, with its id: what the app holds for it can go.
  public var onForgotten: (@Sendable (String) -> Void)? {
    get { queue.sync { _onForgotten } }
    set { queue.sync { _onForgotten = newValue } }
  }
  /// The way to a Murmur, which the app brings (Anywhere.swift). Set before `start`.
  public var carrier: (any Carrier)? {
    get { queue.sync { _carrier } }
    set { queue.sync { _carrier = newValue } }
  }
  /// The gate Murmur's own relays ask who to let in (`Gate`), told of each new code before its Murmur is called.
  /// Nil where the carrier doesn't go through those relays (the tests, a Murmur at a plain address). Set before `start`.
  public var gate: URL? {
    get { queue.sync { _gate } }
    set { queue.sync { _gate = newValue } }
  }

  let queue = DispatchQueue(label: "murmur.relay")
  let shell: URL?
  private let storage: URL
  private let guarded: Bool
  private lazy var keeper = Keeper(queue: queue) { [weak self] in self?.apart($0) != nil }
  private let monitor = NWPathMonitor()
  private var path: NWPath?
  private var networkChanged: (@Sendable () -> Void)?
  public var onNetworkChange: (@Sendable () -> Void)? {
    get { queue.sync { networkChanged } }
    set { queue.sync { networkChanged = newValue } }
  }

  public var online: Bool { queue.sync { path?.status == .satisfied } }

  /// What's saved: every Murmur this device knows, oldest first, and which it opens.
  private struct Saved: Codable {
    var current: String?
    var murmurs: [Server] = []
  }

  // All mutable state below is accessed exclusively on `queue` (after `init`):
  private var _port: UInt16 = 0
  private var _onServerChange: (@Sendable (Server?) -> Void)?
  private var _onForgotten: (@Sendable (String) -> Void)?
  private var _carrier: (any Carrier)?
  private var _gate: URL?
  private var listener: NWListener?
  private var exchanges: [ObjectIdentifier: Exchange] = [:]
  /// Single-use `/__app/enter` nonces mapped to their monotonic expiration uptime.
  private var entryNonces: [String: TimeInterval] = [:]
  private var known = Saved()
  /// True if `murmurs.json` existed on disk at launch but could not be read or decoded: never silently wipe it.
  private var storageUnreadable = false
  private(set) var kept: KeptStore?
  var reach: Reach?
  /// A Murmur that no longer knows this device (it was removed in that Murmur's Settings), let go of here: the app's own
  /// page says so, once, until a Murmur is opened or added. Kept in memory only.
  private(set) var removed: Server?
  private var failedAt = Date.distantPast
  private(set) var lastAnswer: UInt64 = 0
  /// The cookies the page's last screen went to Murmur with (its sign-in to Murmur among them), for what the app
  /// asks of Murmur on its own behalf (`activity`, `forget`).
  private var pageCookies: String?
  /// When a page was last asked of this Murmur, until Murmur answers: what's kept of it is looked at then.
  private var askedAt: Date?
  var generations: [String: UUID] = [:]
  private var addresses: [String: Set<String>] = [:]
  public var cardsRetired: (@Sendable (String) -> Void)?

  /// The relay sees a change of sign-in before WebKit does. Revoke queued writes before dialing.
  func retireCards(_ id: String) {
    generations[id] = UUID()
    let cookies = cookiesForActivity(id)
    if known.current == id { pageCookies = nil }
    LiveHistory.retire(id)
    LiveKeys.shared?.forget(id)
    cardsRetired?(id)
    let old = addresses.removeValue(forKey: id) ?? []
    guard let server = all.first(where: { $0.id == id }), let dial = dial(server) else { return }
    for address in old {
      let data = try? JSONEncoder().encode(["address": address])
      Ask.send(via: dial, "DELETE", LiveWork.route, body: data, cookies: cookies, queue: queue) { _ in }
    }
  }

  public func generation(_ id: String) -> UUID {
    queue.sync {
      if let current = generations[id] { return current }
      let next = UUID()
      generations[id] = next
      return next
    }
  }

  /// A missed WebKit read is not a logout. Cancel old writes without using an old cookie, even for removal.
  public func pauseCards(_ id: String) {
    queue.sync {
      generations[id] = UUID()
      LiveHistory.mark(id, stamp: nil)
    }
  }

  public func revoke(_ id: String) {
    queue.sync { retireCards(id) }
  }

  /// Only an explicit answer establishes that no password is needed.
  public func passwordless(_ id: String) async -> Bool? {
    guard let dial = queue.sync(execute: { all.first(where: { $0.id == id }).flatMap { self.dial($0) } }) else { return nil }
    let result = await Ask.send(via: dial, "GET", "/murmur/session", queue: queue, timeout: 2)
    guard let answer = try? result.get(), answer.status == 200, let required = answer.json?["required"] as? Bool,
      let signed = answer.json?["signedIn"] as? Bool else { return nil }
    return !required && signed
  }

  /// The Murmur this device opens. On `queue`.
  var saved: Server? { known.murmurs.first { $0.id == known.current } }
  /// Every Murmur it knows. On `queue`.
  var all: [Server] { known.murmurs }

  /// - Parameters:
  ///   - shell: The folder holding the app's own built page (index.html and its assets), served under /__app/.
  ///   - storage: Where the Murmurs this device knows, and the kept copy of each one's app, live.
  ///   - guarded: False only for development on a Mac, where a browser stands in for the app's web view.
  public init(app: App, shell: URL?, storage: URL, guarded: Bool = true) {
    self.app = app
    self.shell = shell
    self.storage = storage
    self.guarded = guarded
    secret = SecureRandom.token(bytes: 24)
    try? FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true)
    // What a build from before a device could know several Murmurs saved: the one it opened at an address, and the
    // sign-in it held for it. None of it is any use now, and the held sign-in isn't left lying here.
    let earlier = storage.appendingPathComponent("murmur.json")
    if FileManager.default.fileExists(atPath: earlier.path) {
      try? FileManager.default.removeItem(at: earlier)
      if !FileManager.default.fileExists(atPath: file.path) {
        try? FileManager.default.removeItem(at: storage.appendingPathComponent("kept", isDirectory: true))
      }
    }
    let decoder = JSONDecoder()
    decoder.dateDecodingStrategy = .millisecondsSince1970
    do {
      let data = try Data(contentsOf: file)
      known = try decoder.decode(Saved.self, from: data)
    } catch where SecureFile.isNotFound(error) {
      known = Saved()
    } catch {
      // Distinguish ENOENT from read/decode error: never silently wipe a corrupt or temporarily unreadable file.
      known = Saved()
      storageUnreadable = true
    }
    if saved == nil { known.current = known.murmurs.first?.id }
    kept = saved.map { store(for: $0.id) }
    monitor.pathUpdateHandler = { [weak self] path in
      guard let self, self.path != path else { return }
      self.path = path
      if path.status == .satisfied { self.clearFailure() }
      if let changed = self.networkChanged { DispatchQueue.main.async(execute: changed) }
    }
    monitor.start(queue: queue)
  }

  deinit {
    monitor.cancel()
    listener?.cancel()
  }

  // ── The Murmurs this device knows ─────────────────────────────────────────

  private var file: URL { storage.appendingPathComponent("murmurs.json") }

  private func store(for id: String) -> KeptStore {
    KeptStore(root: storage.appendingPathComponent("kept", isDirectory: true).appendingPathComponent(id, isDirectory: true))
  }

  /// The Murmur this device opens.
  public var server: Server? { queue.sync { saved } }
  /// Every Murmur this device knows.
  public var servers: [Server] { queue.sync { all } }

  /// Opens another of the Murmurs this device knows, from the app's side: a notification from it was tapped. False when it isn't one.
  @discardableResult
  public func choose(_ id: String) -> Bool { queue.sync { turn(to: id) } }

  /// The page's address.
  public var origin: String { "http://127.0.0.1:\(port)" }

  /// The way in for the app's own web view: an address carrying a freshly minted single-use nonce that gives it the cookie
  /// and sends it on to a path (without exposing `secret` in any URL).
  public func entry(to path: String) -> URL {
    let (currentPort, nonce): (UInt16, String) = queue.sync { (_port, mintEntryNonce()) }
    var url = URLComponents(string: "http://127.0.0.1:\(currentPort)/__app/enter")!
    url.queryItems = [URLQueryItem(name: "key", value: nonce), URLQueryItem(name: "to", value: path)]
    return url.url!
  }

  private func mintEntryNonce() -> String {
    let now = ProcessInfo.processInfo.systemUptime
    entryNonces = entryNonces.filter { $0.value > now }
    if entryNonces.count >= Self.maxEntryNonces, let oldest = entryNonces.min(by: { $0.value < $1.value })?.key {
      entryNonces.removeValue(forKey: oldest)
    }
    let nonce = SecureRandom.token(bytes: 24)
    entryNonces[nonce] = now + Self.entryNonceTTL
    return nonce
  }

  /// Consumes a single-use `/__app/enter` nonce in constant time. On `queue`.
  func consumeEntryNonce(_ candidate: String) -> Bool {
    let now = ProcessInfo.processInfo.systemUptime
    entryNonces = entryNonces.filter { $0.value > now }
    guard !candidate.isEmpty else { return false }
    var matched: String?
    for key in entryNonces.keys {
      if Exchange.same(key, candidate) {
        matched = key
      }
    }
    guard let matched else { return false }
    entryNonces.removeValue(forKey: matched)
    return true
  }

  private func save() {
    let encoder = JSONEncoder()
    encoder.dateEncodingStrategy = .millisecondsSince1970
    if known.murmurs.isEmpty {
      // Never delete an unreadable/corrupt file that wasn't explicitly emptied from a loaded state.
      guard !storageUnreadable else { return }
      try? FileManager.default.removeItem(at: file)
      return
    }
    guard let data = try? encoder.encode(known) else { return }
    if storageUnreadable {
      // Preserve the unreadable file before writing newly paired state so recovery data isn't silently lost.
      let backup = storage.appendingPathComponent("murmurs.json.corrupt")
      if !FileManager.default.fileExists(atPath: backup.path) {
        try? FileManager.default.copyItem(at: file, to: backup)
      }
      storageUnreadable = false
    }
    // Created with 0o600 before writing and atomically renamed: no world-readable TOCTOU window.
    try? SecureFile.write(data, to: file)
  }

  /// A Murmur took this device's code, or is chosen from the ones it knows: it's the one this device opens. On `queue`.
  func open(_ server: Server) {
    if let index = known.murmurs.firstIndex(where: { $0.id == server.id }) {
      // The same Murmur again keeps what it had (its place among the others, when it was added, its app) and takes what it says now.
      known.murmurs[index].remote = server.remote
      if let address = server.address { known.murmurs[index].address = address }
    } else {
      known.murmurs.append(server)
    }
    turn(to: server.id)
  }

  /// Opens another of the Murmurs this device knows. False when it isn't one. On `queue`.
  @discardableResult
  func turn(to id: String) -> Bool {
    guard known.murmurs.contains(where: { $0.id == id }) else { return false }
    if known.current != id {
      pageCookies = nil
      askedAt = nil
    }
    removed = nil
    known.current = id
    kept = store(for: id)
    reach = nil
    clearFailure()
    save()
    announce()
    return true
  }

  /// Forgets a Murmur (the one this device opens, unless told which): what's kept of it goes, and it's told this device
  /// is no longer one to let in, if it can be reached to hear it. Another the device knows, if there is one, is opened
  /// in its place. On `queue`.
  func forget(_ id: String? = nil) {
    removed = nil
    letGo(id, tell: true)
  }

  /// The Murmur that answered says it no longer knows this device (`Murmur-Anywhere: unknown`, server/anywhere.ts): it was
  /// removed there, by whoever. It's let go of here as forgetting does, all that's kept of it included, without telling it
  /// (it knows), and the app's own page says so. On `queue`. Nothing for a Murmur this device doesn't know (any longer).
  func wasRemoved(_ id: String) {
    guard let server = known.murmurs.first(where: { $0.id == id }) else { return }
    removed = server
    letGo(id, tell: false)
  }

  /// Whether an answer is a Murmur saying it no longer knows this device: Anywhere's own refusal, which only it marks.
  /// A 403 of Murmur's own pages, or of Hermes, is never marked.
  static func isRemoval(_ head: HTTPHead) -> Bool {
    head.status == 403 && head[Relay.mark]?.trimmingCharacters(in: .whitespaces).lowercased() == "unknown"
  }

  /// The header Anywhere puts on every answer it gives itself, never on one of Murmur's own (server/anywhere.ts, `MARK`).
  static let mark = "Murmur-Anywhere"

  private func letGo(_ id: String?, tell: Bool) {
    guard let server = known.murmurs.first(where: { $0.id == id ?? known.current }) else { return }
    let cookies = cookiesForActivity(server.id)
    retireCards(server.id)
    if tell, let carrier = _carrier {
      // (Asked as the page is signed in, when it's the one that was open. Not waited on: forgetting works with no way out too.)
      Ask.send(via: Dial.to(server.remote, by: carrier), "DELETE", "/murmur/anywhere/phones/\(carrier.id)", body: Data("{}".utf8), cookies: cookies, queue: queue) { _ in }
    }
    // Cancel any in-flight keep task for this server before removing disk state so it can never resurrect deleted files.
    keeper.cancel(for: server.id)
    if server.id == known.current {
      kept?.forget()
    }
    store(for: server.id).forget()
    known.murmurs.removeAll { $0.id == server.id }
    let gone = server.id
    let notifyForgotten = _onForgotten
    DispatchQueue.main.async { notifyForgotten?(gone) }
    guard server.id == known.current else { return save() }
    known.current = known.murmurs.last?.id
    kept = known.current.map { store(for: $0) }
    reach = nil
    clearFailure()
    pageCookies = nil
    askedAt = nil
    save()
    announce()
  }

  private func announce() {
    let server = saved
    let notifyChange = _onServerChange
    DispatchQueue.main.async { notifyChange?(server) }
  }

  // ── Listening ─────────────────────────────────────────────────────────────

  /// Starts listening on this device alone. The usual port, or one of the next few if something has it.
  public func start() throws {
    try queue.sync { try startOnQueue() }
  }

  /// Starts listening off the caller's actor/main thread so `@MainActor` never blocks waiting for bind readiness.
  public func startAsync() async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      queue.async {
        do {
          try self.startOnQueue()
          continuation.resume()
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  private func startOnQueue() throws {
    guard listener == nil else { return }
    var last: Error = NWError.posix(.EADDRINUSE)
    for candidate in Relay.port...(Relay.port + 4) {
      do {
        listener = try listen(on: candidate)
        _port = candidate
        return
      } catch {
        last = error
      }
    }
    throw last
  }

  /// Stops listening and lets every connection go. iOS takes a suspended app's sockets back anyway; `start` opens it again.
  public func stop() {
    queue.sync {
      listener?.cancel()
      listener = nil
      let active = Array(exchanges.values)
      exchanges.removeAll()
      for exchange in active {
        exchange.close()
      }
      keeper.cancelAll()
    }
  }

  /// Called on `queue` when an exchange finishes or closes.
  func exchangeClosed(_ exchange: Exchange) {
    exchanges.removeValue(forKey: ObjectIdentifier(exchange))
  }

  /// Synchronizes initial bind settlement for `NWListener` without racing between listener and relay queues.
  private final class ListenerWait: @unchecked Sendable {
    private let lock = NSLock()
    private let semaphore = DispatchSemaphore(value: 0)
    private var settled = false
    private var error: NWError?

    @discardableResult
    func succeed() -> Bool {
      let first: Bool = lock.withLock {
        guard !settled else { return false }
        settled = true
        return true
      }
      if first { semaphore.signal() }
      return first
    }

    @discardableResult
    func fail(_ err: NWError) -> Bool {
      let first: Bool = lock.withLock {
        guard !settled else { return false }
        settled = true
        error = err
        return true
      }
      if first { semaphore.signal() }
      return first
    }

    func wait(timeout: DispatchTime) -> NWError? {
      if semaphore.wait(timeout: timeout) == .timedOut {
        lock.withLock {
          if !settled {
            settled = true
            error = NWError.posix(.ETIMEDOUT)
          }
        }
      }
      return lock.withLock { error }
    }
  }

  private func listen(on port: UInt16) throws -> NWListener {
    let parameters = NWParameters.tcp
    // Disable SO_REUSEPORT so no other local process can bind alongside the relay's port.
    parameters.allowLocalEndpointReuse = false
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: NWEndpoint.Port(rawValue: port)!)
    let listener = try NWListener(using: parameters)
    let wait = ListenerWait()
    listener.stateUpdateHandler = { [weak self, weak listener] state in
      switch state {
      case .ready:
        wait.succeed()
      case .waiting(let error):
        _ = wait.fail(error)
      case .failed(let error):
        if !wait.fail(error) {
          // Socket died after startup (e.g. reclaimed while suspended): clear `listener` so future `start()` recovers.
          self?.queue.async {
            guard let self, let listener, self.listener === listener else { return }
            self.listener = nil
          }
        }
      case .cancelled:
        if !wait.fail(NWError.posix(.ECANCELED)) {
          self?.queue.async {
            guard let self, let listener, self.listener === listener else { return }
            self.listener = nil
          }
        }
      default: break
      }
    }
    listener.newConnectionHandler = { [weak self] connection in
      guard let self else { return connection.cancel() }
      self.queue.async {
        guard self.listener != nil, self.exchanges.count < Relay.maxConnections else {
          return connection.cancel()
        }
        let exchange = Exchange(relay: self, down: Wire(connection))
        self.exchanges[ObjectIdentifier(exchange)] = exchange
        exchange.start()
      }
    }
    // Its own queue for the state, so waiting here on the relay's doesn't hold it up.
    listener.start(queue: DispatchQueue(label: "murmur.relay.listener"))
    if let failure = wait.wait(timeout: .now() + 3) {
      listener.stateUpdateHandler = nil
      listener.cancel()
      throw failure
    }
    return listener
  }

  // ── What an exchange asks of the relay (on `queue`) ───────────────────────

  var isGuarded: Bool { guarded }

  func authorities() -> [String] {
    guarded ? ["127.0.0.1:\(_port)"] : ["127.0.0.1:\(_port)", "localhost:\(_port)"]
  }

  /// Whether Murmur failed to answer a moment ago: the rest of a page's requests needn't each wait to find out.
  var justFailed: Bool { Date().timeIntervalSince(failedAt) < 1.5 }

  private func note(away: Bool?) {
    guard let index = known.murmurs.firstIndex(where: { $0.id == known.current }), known.murmurs[index].away != away else { return }
    known.murmurs[index].away = away
    save()
  }

  func noteReach(_ next: Reach?, for id: String) {
    guard id == known.current else { return }
    reach = next
  }

  /// An older request can still fail after the next one got through.
  private func clearFailure() {
    lastAnswer &+= 1
    failedAt = .distantPast
  }

  /// A fresh handshake with this Murmur ends the wait for the rest of the page.
  public func connected(_ id: String) {
    queue.async {
      if id == self.known.current { self.clearFailure() }
    }
  }

  /// A page is asked of this Murmur, with the cookies it has for it.
  func noteAsked(of id: String, cookies: String?) {
    guard id == known.current else { return }
    askedAt = Date()
    pageCookies = cookies
  }

  /// An answer from this Murmur, to a page or to anything else, ends that wait too. The first since a page was asked also
  /// has the app looked at for keeping, whichever page opened. Were it only Murmur's own page that did, a phone whose
  /// Murmur is always a little late would open the same kept one from then on, whatever Murmur has been updated to.
  func answered(_ id: String) {
    guard id == known.current else { return }
    clearFailure()
    guard let asked = askedAt else { return }
    askedAt = nil
    // In time for the usual wait: the next page is given that again. Any later, and waiting longer would only hold it up.
    if Date().timeIntervalSince(asked) <= Relay.patience { note(away: nil) }
    guard let saved, let kept, let dial = dial(saved) else { return }
    let cookies = pageCookies
    queue.asyncAfter(deadline: .now() + Relay.keepAfter) { [weak self] in
      guard let self, self.known.current == id, self.kept === kept else { return }
      self.keeper.keep(for: id, via: dial, cookies: cookies, into: kept)
    }
  }

  func noteFailed(for id: String, since: UInt64? = nil) {
    guard id == known.current, since == nil || since == lastAnswer else { return }
    failedAt = Date()
    note(away: true)
  }

  /// A device with no way out at all can't reach anything: its kept page opens at once.
  var hopeless: Bool { path.map { $0.status != .satisfied } ?? false }

  /// How long a screen waits on Murmur before the kept one opens. Shorter when it was away the last time:
  /// it likely still is, and the page saying so beats an empty screen. It takes the page's place the moment it's back.
  var patience: TimeInterval { hopeless ? 0 : saved?.away == true ? min(1, Relay.patience) : Relay.patience }

  /// Whether a page Murmur answered with says the two have grown apart: Murmur says its own version and the oldest app
  /// it works with on every page, and the app knows the oldest Murmur it works with. The app's own page then stands
  /// in, to say which of the two to update. (A Murmur that says neither is taken as it is.)
  func apart(_ head: HTTPHead) -> Reach? {
    if Version.older(app.version, than: head["Murmur-App-Floor"]) { return .appTooOld }
    if Version.older(head["Murmur-Version"], than: Relay.murmurFloor) { return .murmurTooOld }
    return nil
  }

  // ── The way to a Murmur ───────────────────────────────────────────────────

  /// The way to a Murmur: by its key, whichever network either is on. Nil with no carrier to take it (the app always brings one). On `queue`.
  func dial(_ server: Server) -> Dialer? {
    _carrier.map { Dial.to(server.remote, by: $0) { [weak self] in self?.answered(server.id) } }
  }

  /// Why a code didn't lead to a Murmur.
  enum CodeError: String, Error {
    /// The Murmur answered and wouldn't take it: used already, or more than ten minutes old.
    case refused = "code"
    /// The device couldn't read or save its own key.
    case device
    /// The Murmur has had too many wrong codes and takes none for a minute: this one wasn't so much as looked at.
    case busy
    /// Nothing answered: the Murmur is off, or this device has no connection.
    case unreachable
  }

  /// Shows a code to the Murmur it names. If the Murmur takes it, this device is one it lets in from then on, and the
  /// Murmur is the one this device opens. Called on `queue`.
  func pair(_ code: Code, _ done: @escaping (Result<Server, CodeError>) -> Void) {
    // Give the monitor a moment to report its first path or catch up after a network change.
    if path == nil || noNetwork {
      queue.asyncAfter(deadline: .now() + 0.25) { self.tryPair(code, done) }
    } else {
      tryPair(code, done)
    }
  }

  // A local Wi-Fi network can reach Murmur even without a route to the internet.
  private var noNetwork: Bool {
    guard let path else { return false }
    return Self.noNetwork(path.status, reason: path.unsatisfiedReason, interfaces: path.availableInterfaces.map(\.type))
  }

  static func noNetwork(_ status: NWPath.Status, reason: NWPath.UnsatisfiedReason, interfaces: [NWInterface.InterfaceType]) -> Bool {
    status == .unsatisfied && reason == .notAvailable && interfaces.allSatisfy { $0 == .loopback }
  }

  private func tryPair(_ code: Code, _ done: @escaping (Result<Server, CodeError>) -> Void) {
    guard let carrier = _carrier else { return done(.failure(.unreachable)) }
    let body = try? JSONSerialization.data(withJSONObject: ["code": code.text, "name": app.name])
    let id = carrier.id
    guard !id.isEmpty else { return done(.failure(.device)) }
    guard !noNetwork else { return done(.failure(.unreachable)) }
    claim(code, as: id) { [weak self] in
      guard let self else { return }
      Ask.send(via: Dial.to(code.remote, by: carrier), "POST", "/murmur/anywhere/pair", body: body, queue: self.queue, timeout: Relay.pairPatience) { [weak self] result in
        guard let self, case .success(let answer) = result else { return done(.failure(.unreachable)) }
        if answer.status == 429 { return done(.failure(.busy)) }
        guard answer.status == 200, let json = answer.json, let port = json["port"] as? Int, let port = UInt16(exactly: port), port > 0 else {
          return done(.failure(.refused))
        }
        // Where it says it's opened in a browser: only ever shown, and only if it's an address at all.
        let address = (json["address"] as? String).flatMap { Upstream(origin: $0)?.origin }
        let server = Server(remote: Remote(id: code.remote.id, relay: code.remote.relay, port: port), address: address)
        self.open(server)
        done(.success(server))
      }
    }
  }

  /// How long the gate is waited for before the code is tried anyway.
  static let gatePatience: TimeInterval = 4

  /// How long the Murmur a code names gets to answer it. That first answer comes by a relay, and a relay connection that
  /// has gone quiet on the way takes iroh up to 20 s to notice and make again: time enough for that to happen twice.
  static let pairPatience: TimeInterval = 60

  /// Shows the gate this code's scramble, so Murmur's relays let this device through to the Murmur that made it. Then
  /// goes on, on `queue`, whatever the gate said: its Murmur may be reachable without a relay, and says no for itself.
  private func claim(_ code: Code, as id: String, then: @escaping @Sendable () -> Void) {
    guard let gate = _gate, Gate.runs(code.remote.relay) else { return then() }
    var request = URLRequest(url: gate.appendingPathComponent("claim"), timeoutInterval: Relay.gatePatience)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try? JSONSerialization.data(withJSONObject: ["murmur": code.remote.id, "phone": id, "proof": Gate.proof(of: code)])
    let session = URLSession(configuration: .ephemeral)
    session.dataTask(with: request) { [queue] _, _, _ in
      session.finishTasksAndInvalidate()
      queue.async(execute: then)
    }.resume()
  }

  /// Tells a Murmur where one of its agent-at-work Live Activities can be reached (`POST`, with the chat's tag
  /// and which Hermes), or that it's gone (`DELETE`): `POST|DELETE /murmur/notifications/activities` (server/notifications.ts).
  /// Signed in as the page is (when targeting the currently open Murmur). Says Murmur's answer's status, or nil when unreachable.
  public func activity(_ method: String, address: String, tag: String? = nil, hermes: String? = nil, key: String? = nil, cookies: String? = nil, generation: UUID? = nil, for serverId: String? = nil) async -> Int? {
    var body: [String: Any] = ["address": address]
    if method == "POST" {
      body["tag"] = tag
      body["hermes"] = hermes
      if let key {
        body["knows"] = 2
        body["key"] = key
      }
    }
    guard ["POST", "DELETE"].contains(method), let data = try? JSONSerialization.data(withJSONObject: body, options: [.sortedKeys]) else { return nil }
    return await sendActivity(method: method, body: data, for: serverId, credential: cookies,
      generation: generation, address: address)
  }

  func cookiesForActivity(_ id: String) -> String? {
    id == known.current ? pageCookies : nil
  }

  private func sendActivity(method: String, body: Data, for serverId: String?, credential: String? = nil,
    generation: UUID? = nil, address: String? = nil) async -> Int? {
    let ask: (Dialer, String?)? = queue.sync {
      let target: Server?
      if let serverId {
        target = known.murmurs.first { $0.id == serverId }
      } else {
        target = saved
      }
      guard let target, let dial = dial(target) else { return nil }
      // Never send the currently open Murmur's session cookies to a different Murmur.
      if let generation, generations[target.id] != generation { return nil }
      let cookies = credential ?? cookiesForActivity(target.id)
      return (dial, cookies)
    }
    guard let (dial, cookies) = ask else { return nil }
    return await withCheckedContinuation { continuation in
      queue.async {
        Ask.send(via: dial, method, LiveWork.route, body: body, cookies: cookies, queue: self.queue,
          current: {
            guard let generation, let serverId else { return true }
            guard self.generations[serverId] == generation else { return false }
            if let address, method == "POST" { self.addresses[serverId, default: []].insert(address) }
            return true
          }) { result in
          let status = (try? result.get())?.status
          if let serverId, let address, method == "DELETE", let status, (200..<300).contains(status) {
            self.addresses[serverId]?.remove(address)
          }
          continuation.resume(returning: status)
        }
      }
    }
  }
}
