// The way to a Murmur (MurmurKit's Anywhere.swift, docs/ANYWHERE.md).
//
// This device has a key of its own, made once and kept. Murmur's server has
// one too. The library that connects two keys (iroh) carries the relay's
// requests between them: straight across the home network when both are on
// it, directly across the internet where the two networks allow it, through
// a relay server where they don't, and encrypted from this device to
// Murmur's server every way. The server only lets in the devices it knows,
// by their keys.

import Foundation
import IrohLib
import UIKit
import MurmurKit

final class Away: Carrier, @unchecked Sendable {
  /// What both ends call what they speak to each other (server/anywhere.ts).
  private static let alpn = Data("murmur/1".utf8)

  let id: String
  private let key: Data
  private let link = Link()

  /// - Parameter storage: Where this device's key is kept, beside which Murmur it opens.
  init(storage: URL) {
    let file = storage.appendingPathComponent("device.key")
    try? FileManager.default.createDirectory(at: storage, withIntermediateDirectories: true)
    var secret = (try? Data(contentsOf: file)).flatMap { try? SecretKey.fromBytes(bytes: $0) }
    if secret == nil {
      let made = SecretKey.generate()
      // The app's alone, and unreadable while the phone has never been unlocked. It never leaves the device: only its public half is told.
      try? made.toBytes().write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
      secret = made
    }
    key = secret!.toBytes()
    id = secret!.public().description
  }

  func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried {
    try await link.open(to: remote, key: key, timeout: timeout)
  }

  /// Lets every connection go: the app is leaving the screen, and iOS takes a sleeping app's sockets anyway.
  func rest() {
    Task { await link.rest() }
  }

  /// The endpoint and its connections, one caller at a time.
  private actor Link {
    private var endpoint: Endpoint?
    private var connections: [String: Connection] = [:]
    /// A connection on its way, by the Murmur it's to: a page asks for many things at once, and they all wait on the one.
    private var connecting: [String: Task<Connection, Error>] = [:]

    func open(to remote: Remote, key: Data, timeout: TimeInterval) async throws -> any Carried {
      // A connection made before carries every request after it: a new stream is all each one costs.
      // One its Murmur has since closed (a code it wouldn't take ends the call) would open a stream that leads nowhere.
      if let connection = connections[remote.id] {
        if connection.closeReason() == nil, let stream = try? await within(min(timeout, 4), { try await connection.openBi() }) { return Stream(stream) }
        // (Only if it's still the one that failed: another request may have replaced it while this one waited.)
        if connections[remote.id] === connection {
          connections[remote.id] = nil
          try? connection.close(errorCode: 0, reason: Data())
        }
      }
      let connection = try await connect(to: remote, key: key, timeout: timeout)
      return Stream(try await within(timeout) { try await connection.openBi() })
    }

    /// The one connection to a Murmur: made once, however many ask for it while it's being made.
    private func connect(to remote: Remote, key: Data, timeout: TimeInterval) async throws -> Connection {
      if let connection = connections[remote.id] { return connection }
      if let waiting = connecting[remote.id] { return try await waiting.value }
      let making = Task {
        let endpoint = try await self.bound(key)
        let address = EndpointAddr(id: try EndpointId.fromString(s: remote.id), relayUrl: remote.relay, addresses: [])
        return try await self.within(timeout) { try await endpoint.connect(addr: address, alpn: Away.alpn) }
      }
      connecting[remote.id] = making
      defer { if connecting[remote.id] == making { connecting[remote.id] = nil } }
      let connection = try await making.value
      connections[remote.id] = connection
      return connection
    }

    private func bound(_ key: Data) async throws -> Endpoint {
      if let endpoint, !endpoint.isClosed() { return endpoint }
      // Murmur's own relays (`Gate`), with the library's makers' lookup of where a key is now.
      let relays = try RelayMode.customFromUrls(urls: Gate.relays)
      let made = try await Endpoint.bind(options: EndpointOptions(preset: presetN0(), secretKey: key, alpns: [Away.alpn], relayMode: relays))
      endpoint = made
      mind(made)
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

    private func mind(_ endpoint: Endpoint) {
      // (Anew for each endpoint, which starts out on Murmur's own relays only.)
      minding?.cancel()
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

    /// What the endpoint is at home on, each time that changes.
    private final class Home: HomeRelayCallback {
      let told: @Sendable ([String]) async -> Void
      init(_ told: @escaping @Sendable ([String]) async -> Void) { self.told = told }
      func onChange(relayUrls: [String]) async throws { await told(relayUrls) }
    }

    func rest() async {
      minding?.cancel()
      minding = nil
      await watching?.stop()
      watching = nil
      for connection in connections.values { try? connection.close(errorCode: 0, reason: Data()) }
      connections = [:]
      for making in connecting.values { making.cancel() }
      connecting = [:]
      try? await endpoint?.close()
      endpoint = nil
    }

    private struct TimedOut: Error {}

    /// The work's answer, or `TimedOut` once the time is up: whichever comes first. The library's calls don't stop when
    /// they're cancelled, so nothing here waits for the loser (a task group would, for as long as the library took).
    private nonisolated func within<T: Sendable>(_ seconds: TimeInterval, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
      let once = Once<T>()
      return try await withCheckedThrowingContinuation { continuation in
        let working = Task {
          do { once.finish(continuation, .success(try await work())) } catch { once.finish(continuation, .failure(error)) }
        }
        Task {
          try? await Task.sleep(nanoseconds: UInt64(max(0.1, seconds) * 1_000_000_000))
          if once.finish(continuation, .failure(TimedOut())) { working.cancel() }
        }
      }
    }

    /// Whichever of the two finishes first answers, and the other is ignored.
    private final class Once<T: Sendable>: @unchecked Sendable {
      private let lock = NSLock()
      private var done = false

      @discardableResult
      func finish(_ continuation: CheckedContinuation<T, Error>, _ result: Result<T, Error>) -> Bool {
        let first: Bool = lock.withLock {
          defer { done = true }
          return !done
        }
        if first { continuation.resume(with: result) }
        return first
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
