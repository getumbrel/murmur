// A carrier for working on the relay, and for its tests: each Murmur is a
// plain address on this Mac, dialed as it is. The app never uses it; the
// real one connects two keys (ios/Murmur/Away.swift).

import Foundation

public final class DirectCarrier: Carrier, @unchecked Sendable {
  public let id: String
  private let queue = DispatchQueue(label: "murmur.direct")
  private var places: [String: Upstream] = [:]

  /// - Parameter id: What this device calls itself.
  public init(id: String = String(repeating: "d", count: 64)) {
    self.id = id
  }

  /// Where the Murmur with this id answers. Nil takes it away: it's out of reach from then on.
  public func place(_ id: String, at upstream: Upstream?) {
    queue.sync { places[id.lowercased()] = upstream }
  }

  public func open(to remote: Remote, timeout: TimeInterval) async throws -> any Carried {
    guard let upstream = queue.sync(execute: { places[remote.id] }) else { throw DialError.unreachable }
    return try await withCheckedThrowingContinuation { continuation in
      Dial.open(upstream, queue: queue, timeout: timeout) { result in
        continuation.resume(with: result.map { Stream(wire: $0) as any Carried })
      }
    }
  }

  private final class Stream: Carried, @unchecked Sendable {
    let wire: Wire
    private let lock = NSLock()
    private var failed = false
    init(wire: Wire) { self.wire = wire }

    func read() async throws -> Data {
      if lock.withLock({ failed }) { throw DialError.unreachable }
      return try await withCheckedThrowingContinuation { continuation in
        wire.read { data, end in
          if end == .error {
            if data.isEmpty {
              continuation.resume(throwing: DialError.unreachable)
            } else {
              self.lock.withLock { self.failed = true }
              continuation.resume(returning: data)
            }
          } else {
            continuation.resume(returning: data)
          }
        }
      }
    }

    func write(_ data: Data) async throws {
      let sent = await withCheckedContinuation { continuation in wire.write(data) { continuation.resume(returning: $0) } }
      if !sent { throw DialError.unreachable }
    }

    func finish() async { wire.finishWriting() }
    func cancel() { wire.cancel() }
  }
}
