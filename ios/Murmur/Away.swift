// The way to a Murmur from anywhere (MurmurKit's Anywhere.swift, docs/ANYWHERE.md).
//
// This device has a key of its own, made once and kept. Murmur's server has
// one too. The library that connects two keys (iroh) carries the relay's
// requests between them when Murmur's address at home can't be reached:
// directly where the two networks allow it, through one of its makers' relay
// servers where they don't, and encrypted from this device to Murmur's server
// either way. The server only lets in the devices it knows, by their keys.

import Foundation
import IrohLib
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

    func open(to remote: Remote, key: Data, timeout: TimeInterval) async throws -> any Carried {
      // A connection made before carries every request after it: a new stream is all each one costs.
      if let connection = connections[remote.id] {
        if let stream = try? await within(min(timeout, 4), { try await connection.openBi() }) { return Stream(stream) }
        connections[remote.id] = nil
        try? connection.close(errorCode: 0, reason: Data())
      }
      let endpoint = try await bound(key)
      let address = EndpointAddr(id: try EndpointId.fromString(s: remote.id), relayUrl: remote.relay, addresses: [])
      let connection = try await within(timeout) { try await endpoint.connect(addr: address, alpn: Away.alpn) }
      connections[remote.id] = connection
      return Stream(try await within(timeout) { try await connection.openBi() })
    }

    private func bound(_ key: Data) async throws -> Endpoint {
      if let endpoint, !endpoint.isClosed() { return endpoint }
      // The library's own preset: its makers' relay servers, and their lookup of where a key is now.
      let made = try await Endpoint.bind(options: EndpointOptions(preset: presetN0(), secretKey: key, alpns: [Away.alpn]))
      endpoint = made
      return made
    }

    func rest() async {
      for connection in connections.values { try? connection.close(errorCode: 0, reason: Data()) }
      connections = [:]
      try? await endpoint?.close()
      endpoint = nil
    }

    private struct TimedOut: Error {}

    private func within<T: Sendable>(_ seconds: TimeInterval, _ work: @escaping @Sendable () async throws -> T) async throws -> T {
      try await withThrowingTaskGroup(of: T.self) { group in
        group.addTask { try await work() }
        group.addTask {
          try await Task.sleep(nanoseconds: UInt64(max(0.1, seconds) * 1_000_000_000))
          throw TimedOut()
        }
        defer { group.cancelAll() }
        return try await group.next()!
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
