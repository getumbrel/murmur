// The way to a Murmur (MurmurKit's Anywhere.swift, docs/ANYWHERE.md).
//
// This device has a key of its own, made once and kept in the Keychain. Murmur's
// server has one too. The library that connects two keys (iroh) carries the
// relay's requests between them: straight across the home network when both are
// on it, directly across the internet where the two networks allow it, through a
// relay server where they don't, and encrypted from this device to Murmur's
// server every way. The server only lets in the devices it knows, by their keys.

import Foundation
import IrohLib
import MurmurKit
import Security
import UIKit

final class Away: Carrier, @unchecked Sendable {
  /// What both ends call what they speak to each other (server/anywhere.ts).
  private static let alpn = Data("murmur/1".utf8)
  private static let keychainService = "com.umbrel.murmur.device"
  private static let keychainAccount = "iroh.secret"

  enum KeyError: Error {
    case keychain(OSStatus)
    case unreadable
  }

  private let storage: URL
  private let stateLock = NSLock()
  private var cachedSecret: (key: Data, id: String)?
  private let link = Link()

  /// - Parameter storage: Where this device's legacy `device.key` file may exist for migration to the Keychain.
  init(storage: URL) {
    self.storage = storage
    try? FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true)
    // Eagerly resolve on normal launches; if the Keychain is temporarily locked (e.g. pre-first-unlock),
    // leave cachedSecret nil and retry cleanly on later access without generating or overwriting a key.
    _ = try? loadOrCreate()
  }

  var id: String {
    (try? loadOrCreate())?.id ?? ""
  }

  func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried {
    let secret = try loadOrCreate()
    return try await link.open(to: remote, key: secret.key, timeout: timeout)
  }

  func preconnect(_ remote: Remote, relay: Relay) async {
    do {
      try await link.preconnect(remote, key: loadOrCreate().key, relay: relay)
    } catch {
      // The page still gets its own try.
    }
  }

  /// Lets every connection go: the app is leaving the screen, and iOS takes a sleeping app's sockets anyway.
  func rest() async {
    await link.rest()
  }

  // ── Device key in Keychain (with one-time migration from legacy file) ────

  private func loadOrCreate() throws -> (key: Data, id: String) {
    try stateLock.withLock {
      if let cachedSecret { return cachedSecret }
      let resolved = try Self.resolveKey(legacyFile: storage.appendingPathComponent("device.key"))
      cachedSecret = resolved
      return resolved
    }
  }

  private static func keychainBaseQuery() -> [String: Any] {
    [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: keychainService,
      kSecAttrAccount as String: keychainAccount,
    ]
  }

  private static func readKeychain() -> (status: OSStatus, data: Data?) {
    var query = keychainBaseQuery()
    query[kSecReturnData as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    var result: AnyObject?
    let status = SecItemCopyMatching(query as CFDictionary, &result)
    return (status, result as? Data)
  }

  private static func saveKeychain(_ data: Data) -> OSStatus {
    var query = keychainBaseQuery()
    query[kSecValueData as String] = data
    query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
    return SecItemAdd(query as CFDictionary, nil)
  }

  private static func decodeSecret(_ data: Data) throws -> (key: Data, id: String) {
    guard let secret = try? SecretKey.fromBytes(bytes: data) else { throw KeyError.unreadable }
    return (secret.toBytes(), secret.public().description)
  }

  private static func resolveKey(legacyFile: URL) throws -> (key: Data, id: String) {
    let existing = readKeychain()
    switch existing.status {
    case errSecSuccess:
      guard let data = existing.data else { throw KeyError.unreadable }
      return try decodeSecret(data)
    case errSecItemNotFound:
      // Migrate a legacy device.key file if present; never generate a new key if the file exists but can't be read yet.
      if FileManager.default.fileExists(atPath: legacyFile.path) {
        let legacyData = try Data(contentsOf: legacyFile)
        let decoded = try decodeSecret(legacyData)
        let saved = saveKeychain(decoded.key)
        if saved == errSecSuccess {
          try? FileManager.default.removeItem(at: legacyFile)
          return decoded
        }
        if saved == errSecDuplicateItem {
          let retry = readKeychain()
          if retry.status == errSecSuccess, let data = retry.data {
            try? FileManager.default.removeItem(at: legacyFile)
            return try decodeSecret(data)
          }
        }
        log.error("Device key migration to Keychain failed with status \(saved, privacy: .public)")
        throw KeyError.keychain(saved)
      }
      // First launch on this device: generate and persist in Keychain.
      let made = SecretKey.generate()
      let bytes = made.toBytes()
      let saved = saveKeychain(bytes)
      if saved == errSecSuccess {
        return (bytes, made.public().description)
      }
      if saved == errSecDuplicateItem {
        let retry = readKeychain()
        if retry.status == errSecSuccess, let data = retry.data {
          return try decodeSecret(data)
        }
      }
      log.error("Device key save to Keychain failed with status \(saved, privacy: .public)")
      throw KeyError.keychain(saved)
    default:
      // CRITICAL: On errSecInteractionNotAllowed or any other error, never generate or overwrite a key.
      log.error("Device key Keychain read failed with status \(existing.status, privacy: .public)")
      throw KeyError.keychain(existing.status)
    }
  }

  /// The endpoint and its connections, one caller at a time.
  private actor Link {
    private var endpoint: Endpoint?
    /// An endpoint bind in flight: concurrent callers wait on the same bind instead of leaking duplicate endpoints.
    private var binding: Task<Endpoint, Error>?
    private var connections: [String: Connection] = [:]
    /// A connection on its way, by the Murmur it's to: a page asks for many things at once, and they all wait on the one.
    private var connecting: [String: Task<Connection, Error>] = [:]
    /// Incremented on every `rest()` so stale in-flight binds and connects are discarded and closed.
    private var generation = 0

    func open(to remote: Remote, key: Data, timeout: TimeInterval) async throws -> any Carried {
      let gen = generation
      // A connection made before carries every request after it: a new stream is all each one costs.
      // One its Murmur has since closed (a code it wouldn't take ends the call) would open a stream that leads nowhere.
      if let connection = connections[remote.id] {
        if connection.closeReason() == nil, let stream = try? await within(min(timeout, 4), { try await connection.openBi() }) {
          guard gen == generation else {
            Stream(stream).cancel()
            throw CancellationError()
          }
          return Stream(stream)
        }
        // (Only if it's still the one that failed: another request may have replaced it while this one waited.)
        if connections[remote.id] === connection {
          connections[remote.id] = nil
          try? connection.close(errorCode: 0, reason: Data())
        }
      }
      guard gen == generation else { throw CancellationError() }
      let connection = try await connect(to: remote, key: key, timeout: timeout)
      let stream = try await within(timeout) { try await connection.openBi() }
      guard gen == generation else {
        Stream(stream).cancel()
        throw CancellationError()
      }
      return Stream(stream)
    }

    /// Leave a live connection to iroh as it moves between networks.
    func preconnect(_ remote: Remote, key: Data, relay: Relay) async throws {
      guard !Task.isCancelled, relay.online, relay.server?.remote == remote else { return }
      if let connection = connections[remote.id], connection.closeReason() == nil { return }
      _ = try await within(10) {
        try await self.connect(to: remote, key: key, timeout: 10)
      }
      if !Task.isCancelled { relay.connected(remote.id) }
    }

    /// The one connection to a Murmur: made once, however many ask for it while it's being made.
    private func connect(to remote: Remote, key: Data, timeout: TimeInterval) async throws -> Connection {
      if let connection = connections[remote.id], connection.closeReason() == nil { return connection }
      let gen = generation
      let making: Task<Connection, Error>
      let owner: Bool
      if let waiting = connecting[remote.id] {
        making = waiting
        owner = false
      } else {
        let task = Task {
          let endpoint = try await self.bound(key)
          let address = EndpointAddr(id: try EndpointId.fromString(s: remote.id), relayUrl: remote.relay, addresses: [])
          return try await self.within(timeout) { try await endpoint.connect(addr: address, alpn: Away.alpn) }
        }
        connecting[remote.id] = task
        making = task
        owner = true
      }
      defer { if owner, connecting[remote.id] == making { connecting[remote.id] = nil } }
      let connection = try await making.value
      guard gen == generation else {
        if owner { try? connection.close(errorCode: 0, reason: Data()) }
        throw CancellationError()
      }
      if owner {
        if let previous = connections[remote.id], previous !== connection {
          try? previous.close(errorCode: 0, reason: Data())
        }
        connections[remote.id] = connection
      }
      return connection
    }

    private func bound(_ key: Data) async throws -> Endpoint {
      if let endpoint, !endpoint.isClosed() { return endpoint }
      let gen = generation
      let making: Task<Endpoint, Error>
      let owner: Bool
      if let existing = binding {
        making = existing
        owner = false
      } else {
        let task = Task {
          // Murmur's own relays (`Gate`), with the library's makers' lookup of where a key is now.
          let relays = try RelayMode.customFromUrls(urls: Gate.relays)
          return try await Endpoint.bind(options: EndpointOptions(preset: presetN0(), secretKey: key, alpns: [Away.alpn], relayMode: relays))
        }
        binding = task
        making = task
        owner = true
      }
      defer { if owner, binding == making { binding = nil } }
      let made = try await making.value
      guard gen == generation else {
        if owner { try? await made.close() }
        throw CancellationError()
      }
      if owner {
        if let existing = endpoint, !existing.isClosed() {
          try? await made.close()
          return existing
        }
        endpoint = made
        await mind(made, generation: gen)
      }
      return made
    }

    // ── None of Murmur's own relays answering (MurmurKit's Fallback) ──
    // The library's makers' public relays are added to the endpoint's as it runs, and taken away again once Murmur's
    // own answer: the endpoint and its connections stay as they are. A Murmur on the public ones is found by its id
    // whatever this does; it keeps this side to the same rule as Murmur's. Before falling back it asks whether it's
    // Murmur's relays that are out of reach or the network, and it asks nothing while the app is in the background.

    private var fallback = Fallback(now: Date())
    private var watching: WatchHandle?
    private var minding: Task<Void, Never>?
    private static let publicRelays = RelayMode.defaultMode().relayMap().urls()

    private func mind(_ endpoint: Endpoint, generation gen: Int) async {
      // (Anew for each endpoint, which starts out on Murmur's own relays only.)
      minding?.cancel()
      minding = nil
      let previousWatch = watching
      watching = nil
      await previousWatch?.stop()
      guard gen == generation, self.endpoint === endpoint else { return }
      fallback = Fallback(now: Date())
      watching = endpoint.watchHomeRelay(callback: Home { [weak self] relays in await self?.home(relays) })
      minding = Task { [weak self] in
        while !Task.isCancelled {
          try? await Task.sleep(nanoseconds: UInt64(Fallback.every * 1_000_000_000))
          guard let self, !Task.isCancelled else { return }
          await self.look(endpoint)
        }
      }
    }

    private func home(_ relays: [String]) {
      fallback.home(relays, at: Date())
    }

    private func look(_ endpoint: Endpoint) async {
      // (Held up a call with the app away, say: nothing's asked, and nothing changes, until it's back on screen.)
      if await MainActor.run(body: { UIApplication.shared.applicationState == .background }) { return }
      if fallback.using {
        let answering = await Fallback.answering()
        fallback.answered(answering, at: Date())
      } else if fallback.due(at: Date()) {
        async let ours = Fallback.answering()
        async let anyPublic = Fallback.answering(Link.publicRelays.isEmpty ? [Fallback.aPublicRelay] : Link.publicRelays)
        let (own, open) = await (ours, anyPublic)
        fallback.checked(ours: own, anyPublic: open, at: Date())
      }
      // (Not for an endpoint that has been let go of while Murmur's relays were being asked.)
      guard endpoint === self.endpoint, let step = fallback.step(at: Date()) else { return }
      if step == .fallBack {
        log.info("None of Murmur’s relays can be reached: the public ones as well, until they can")
        for url in Link.publicRelays { try? await endpoint.insertRelay(config: RelayConfig(url: url)) }
      } else {
        log.info("Murmur’s relays answer again: the public ones are let go")
        for url in Link.publicRelays { _ = try? await endpoint.removeRelay(url: url) }
      }
    }

    /// What the endpoint is at home on, each time that changes. The library tells of every relay it means to be at
    /// home on, connected or not: home is those it's connected to.
    private final class Home: HomeRelayCallback {
      let told: @Sendable ([String]) async -> Void
      init(_ told: @escaping @Sendable ([String]) async -> Void) { self.told = told }
      func onChange(statuses: [RelayStatus]) async throws { await told(statuses.filter(\.isConnected).map(\.url)) }
    }

    func rest() async {
      generation += 1
      minding?.cancel()
      minding = nil
      let previousWatch = watching
      watching = nil
      let previousBinding = binding
      binding = nil
      previousBinding?.cancel()
      let previousConnecting = connecting
      connecting = [:]
      for making in previousConnecting.values { making.cancel() }
      let previousConnections = connections
      connections = [:]
      let previousEndpoint = endpoint
      endpoint = nil

      await previousWatch?.stop()
      for connection in previousConnections.values { try? connection.close(errorCode: 0, reason: Data()) }
      try? await previousEndpoint?.close()
    }

    private struct TimedOut: Error {}

    /// The work's answer, or `TimedOut` once the time is up: whichever comes first. The library's calls don't stop when
    /// they're cancelled, so nothing here waits for the loser, and the timer is cancelled immediately once work completes.
    private nonisolated func within<T: Sendable>(_ seconds: TimeInterval, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
      let once = Once<T>()
      return try await withTaskCancellationHandler {
        try await withCheckedThrowingContinuation { continuation in
          guard once.arm(continuation) else { return }
          let timer = Task {
            try? await Task.sleep(nanoseconds: UInt64(max(0.1, seconds) * 1_000_000_000))
            guard !Task.isCancelled else { return }
            once.finish(.failure(TimedOut()))
          }
          let working = Task {
            do {
              once.finish(.success(try await work()))
            } catch {
              once.finish(.failure(error))
            }
          }
          once.attach(working: working, timer: timer)
        }
      } onCancel: {
        once.cancel()
      }
    }

    /// Whichever of work, timeout, or outer cancellation finishes first answers, cancelling the rest.
    private final class Once<T: Sendable>: @unchecked Sendable {
      private let lock = NSLock()
      private var done = false
      private var cancelled = false
      private var continuation: CheckedContinuation<T, Error>?
      private var working: Task<Void, Never>?
      private var timer: Task<Void, Never>?

      func arm(_ continuation: CheckedContinuation<T, Error>) -> Bool {
        let alreadyCancelled: Bool = lock.withLock {
          if cancelled || Task.isCancelled {
            done = true
            return true
          }
          self.continuation = continuation
          return false
        }
        if alreadyCancelled {
          continuation.resume(throwing: CancellationError())
          return false
        }
        return true
      }

      func attach(working: Task<Void, Never>, timer: Task<Void, Never>) {
        let cancelNow: Bool = lock.withLock {
          if done { return true }
          self.working = working
          self.timer = timer
          return false
        }
        if cancelNow {
          working.cancel()
          timer.cancel()
        }
      }

      func finish(_ result: Result<T, Error>) {
        let resolved: (CheckedContinuation<T, Error>, Task<Void, Never>?, Task<Void, Never>?)? = lock.withLock {
          guard !done, let continuation else { return nil }
          done = true
          self.continuation = nil
          let w = working
          let t = timer
          working = nil
          timer = nil
          return (continuation, w, t)
        }
        guard let (continuation, w, t) = resolved else { return }
        w?.cancel()
        t?.cancel()
        continuation.resume(with: result)
      }

      func cancel() {
        let resolved: (CheckedContinuation<T, Error>, Task<Void, Never>?, Task<Void, Never>?)? = lock.withLock {
          cancelled = true
          guard !done, let continuation else { return nil }
          done = true
          self.continuation = nil
          let w = working
          let t = timer
          working = nil
          timer = nil
          return (continuation, w, t)
        }
        guard let (continuation, w, t) = resolved else { return }
        w?.cancel()
        t?.cancel()
        continuation.resume(throwing: CancellationError())
      }
    }
  }

  /// One request and its answer, or a connection that stays open: a stream each way.
  private final class Stream: Carried, @unchecked Sendable {
    private let send: SendStream
    private let recv: RecvStream

    init(_ stream: BiStream) {
      send = stream.send()
      recv = stream.recv()
    }

    func read() async throws -> Data {
      try await recv.read(sizeLimit: 64 * 1024)
    }

    func write(_ data: Data) async throws {
      try await send.writeAll(buf: data)
    }

    func finish() async {
      try? await send.finish()
    }

    func cancel() {
      Task {
        try? await send.reset(errorCode: 0)
        try? await recv.stop(errorCode: 0)
      }
    }
  }
}
