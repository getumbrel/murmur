// Connections, as the relay uses them: dial a Murmur, read and write in turn,
// and ask one small thing of a server and read its whole answer.
//
// Everything is Network.framework, which App Transport Security doesn't sit in
// front of, so a Murmur on a home network's plain http needs no exception.

import Foundation
import Network

/// Why a Murmur couldn't be dialed.
public enum DialError: Error, Equatable, Sendable {
  /// Nothing answered: it's off, somewhere else, or the address is wrong.
  case unreachable
  /// iOS's Local Network permission is off for the app.
  case denied
  /// Something answered, with a certificate that isn't to be trusted: not the authority remembered for an Umbrel, or none the device knows.
  case untrusted
}

/// One end of a conversation: reads and writes happen one at a time, on the queue it was started on.
/// It's a connection on the network, or a stream the app's carrier opened to a Murmur from anywhere (Anywhere.swift).
final class Wire: @unchecked Sendable {
  private let connection: NWConnection?
  private let carried: (any Carried)?
  private let queue: DispatchQueue?
  /// What's being written to a carried stream, in the order it was handed over.
  private var writing: Task<Bool, Never>?
  private(set) var closed = false

  init(_ connection: NWConnection) {
    self.connection = connection
    carried = nil
    queue = nil
  }

  /// - Parameter queue: The queue its answers come back on, as a connection's do on the one it was started on.
  init(_ carried: any Carried, queue: DispatchQueue) {
    connection = nil
    self.carried = carried
    self.queue = queue
  }

  /// Starts a connection that was handed over not yet started (one a listener took in).
  func start(on queue: DispatchQueue) {
    connection?.start(queue: queue)
  }

  /// The next bytes. `data` is empty only at the end (`ended`), or when it broke.
  func read(_ handler: @escaping (_ data: Data, _ ended: Bool) -> Void) {
    guard !closed else { return handler(Data(), true) }
    if let connection {
      return connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) { data, _, complete, error in
        handler(data ?? Data(), complete || error != nil)
      }
    }
    guard let carried, let queue else { return handler(Data(), true) }
    Task {
      let data = (try? await carried.read()) ?? Data()
      queue.async { handler(data, data.isEmpty) }
    }
  }

  /// Writes, then says whether it went. One write at a time is what holds a fast side back for a slow one.
  func write(_ data: Data, then: @escaping (_ sent: Bool) -> Void = { _ in }) {
    guard !closed else { return then(false) }
    if let connection {
      return connection.send(content: data, completion: .contentProcessed { error in then(error == nil) })
    }
    guard let carried, let queue else { return then(false) }
    let before = writing
    writing = Task {
      guard await before?.value != false else {
        queue.async { then(false) }
        return false
      }
      let sent = (try? await carried.write(data)) != nil
      queue.async { then(sent) }
      return sent
    }
  }

  /// Says there's no more to come, lets what's written go out, then lets go.
  func finish() {
    guard !closed else { return }
    closed = true
    if let connection {
      return connection.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { [connection] _ in
        connection.cancel()
      })
    }
    guard let carried else { return }
    let before = writing
    Task {
      _ = await before?.value
      await carried.finish()
    }
  }

  func cancel() {
    guard !closed else { return }
    closed = true
    connection?.cancel()
    carried?.cancel()
  }
}

/// A way to open a connection to a Murmur, and the address its requests should name once it's open
/// (its own on the home network, or the one it knows itself by when it's reached from anywhere).
typealias Dialer = (_ queue: DispatchQueue, _ timeout: TimeInterval, _ done: @escaping (Result<(wire: Wire, as: Upstream), DialError>) -> Void) -> Void

enum Dial {
  /// How long a Murmur gets to pick up.
  static let patience: TimeInterval = 10

  /// The way to a Murmur at an address on the network.
  static func to(_ upstream: Upstream, trusting anchor: Data? = nil) -> Dialer {
    { queue, timeout, done in
      open(upstream, trusting: anchor, queue: queue, timeout: timeout) { done($0.map { (wire: $0, as: upstream) }) }
    }
  }

  /// The way to a Murmur from anywhere, by the app's carrier.
  static func to(_ remote: Remote, by carrier: any Carrier) -> Dialer {
    { queue, timeout, done in
      Task {
        do {
          let stream = try await carrier.open(to: remote, timeout: timeout)
          queue.async { done(.success((wire: Wire(stream, queue: queue), as: remote.upstream))) }
        } catch {
          queue.async { done(.failure(.unreachable)) }
        }
      }
    }
  }

  /// Opens a connection to a Murmur. Calls back once, on `queue`.
  /// - Parameter anchor: The one authority whose certificates are accepted (an Umbrel's own, Trust.swift). Without it, the device's usual trust.
  static func open(_ upstream: Upstream, trusting anchor: Data? = nil, queue: DispatchQueue, timeout: TimeInterval = patience, _ done: @escaping (Result<Wire, DialError>) -> Void) {
    let tcp = NWProtocolTCP.Options()
    tcp.noDelay = true
    tcp.connectionTimeout = Int(timeout.rounded(.up))
    var tls: NWProtocolTLS.Options?
    if upstream.secure {
      let options = NWProtocolTLS.Options()
      if let anchor {
        sec_protocol_options_set_verify_block(options.securityProtocolOptions, { _, trust, complete in
          complete(Trust.holds(sec_trust_copy_ref(trust).takeRetainedValue(), anchor: anchor))
        }, queue)
      }
      tls = options
    }
    let parameters = NWParameters(tls: tls, tcp: tcp)
    guard let port = NWEndpoint.Port(rawValue: upstream.port) else { return queue.async { done(.failure(.unreachable)) } }
    let connection = NWConnection(host: NWEndpoint.Host(upstream.dialHost), port: port, using: parameters)

    var settled = false
    let settle = { (result: Result<Wire, DialError>) in
      guard !settled else { return }
      settled = true
      connection.stateUpdateHandler = nil
      if case .failure = result { connection.cancel() }
      done(result)
    }
    let denied = { connection.currentPath?.unsatisfiedReason == .localNetworkDenied }
    connection.stateUpdateHandler = { state in
      switch state {
      case .ready:
        settle(.success(Wire(connection)))
      case .waiting(let error), .failed(let error):
        // "Waiting" is Network.framework hoping the network changes. A person is watching: say it didn't answer.
        if case .tls = error { return settle(.failure(.untrusted)) }
        settle(.failure(denied() ? .denied : .unreachable))
      case .cancelled:
        settle(.failure(.unreachable))
      default:
        break
      }
    }
    queue.asyncAfter(deadline: .now() + timeout) { settle(.failure(denied() ? .denied : .unreachable)) }
    connection.start(queue: queue)
  }
}

/// A whole answer to one small request.
struct Answer {
  var head: HTTPHead
  var body: Data

  var status: Int { head.status }
  var json: [String: Any]? { (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] }
  var isJSON: Bool { (head["Content-Type"] ?? "").lowercased().contains("json") }
}

enum Ask {
  /// The biggest answer read whole: more than any file of Murmur's own.
  static let limit = 48 * 1024 * 1024

  /// Asks a Murmur for one thing and reads the whole answer. Redirects aren't followed: where one points is the answer.
  static func get(
    _ upstream: Upstream, _ target: String, trusting anchor: Data? = nil, cookies: String? = nil, queue: DispatchQueue, timeout: TimeInterval = 8,
    _ done: @escaping (Result<Answer, DialError>) -> Void
  ) {
    send(via: Dial.to(upstream, trusting: anchor), "GET", target, cookies: cookies, queue: queue, timeout: timeout, done)
  }

  /// Asks by whatever way is given. A `body` is sent as JSON. `cookiesFor`, where given, says the cookies once it's known
  /// which way the request went (home, or anywhere), in place of `cookies`.
  static func send(
    via dial: @escaping Dialer, _ method: String, _ target: String, body: Data? = nil, cookies: String? = nil,
    cookiesFor: ((Upstream) -> String?)? = nil, queue: DispatchQueue, timeout: TimeInterval = 8,
    _ done: @escaping (Result<Answer, DialError>) -> Void
  ) {
    var settled = false
    var wire: Wire?
    let settle = { (result: Result<Answer, DialError>) in
      guard !settled else { return }
      settled = true
      wire?.cancel()
      done(result)
    }
    queue.asyncAfter(deadline: .now() + timeout) { settle(.failure(.unreachable)) }
    dial(queue, timeout) { result in
      guard case .success(let (up, upstream)) = result else {
        if case .failure(let error) = result { settle(.failure(error)) }
        return
      }
      guard !settled else { return up.cancel() }
      wire = up
      var request = HTTPHead(startLine: "\(method) \(target) HTTP/1.1")
      request.set("Host", upstream.authority)
      request.set("Accept", "*/*")
      // As it is on disk: a kept file is stored once and served to whatever asks.
      request.set("Accept-Encoding", "identity")
      request.set("User-Agent", "Murmur")
      if let cookies = cookiesFor.map({ $0(upstream) }) ?? cookies, !cookies.isEmpty { request.set("Cookie", cookies) }
      if let body {
        request.set("Content-Type", "application/json")
        request.set("Content-Length", String(body.count))
        // (Murmur's server takes a change only from its own address.)
        request.set("Origin", upstream.origin)
      }
      request.set("Connection", "close")
      up.write(request.serialized + (body ?? Data()))

      var buffer = Data()
      var head: HTTPHead?
      var tracker: BodyTracker?
      var answer = Data()
      func next() {
        up.read { data, ended in
          if head == nil {
            buffer.append(data)
            switch HTTPHead.parse(buffer) {
            case .head(let parsed, let rest):
              head = parsed
              tracker = BodyTracker(BodyFraming.response(parsed, to: method))
              answer.append(tracker!.consume(rest))
            case .malformed:
              return settle(.failure(.unreachable))
            case .incomplete:
              break
            }
          } else {
            answer.append(tracker!.consume(data))
          }
          guard answer.count <= limit, tracker?.malformed != true else { return settle(.failure(.unreachable)) }
          if let head, tracker!.finished || ended { return settle(.success(Answer(head: head, body: answer))) }
          if ended { return settle(.failure(.unreachable)) }
          next()
        }
      }
      next()
    }
  }

  static func get(_ upstream: Upstream, _ target: String, trusting anchor: Data? = nil, cookies: String? = nil, queue: DispatchQueue, timeout: TimeInterval = 8) async -> Result<Answer, DialError> {
    await send(via: Dial.to(upstream, trusting: anchor), "GET", target, cookies: cookies, queue: queue, timeout: timeout)
  }

  static func send(via dial: @escaping Dialer, _ method: String, _ target: String, body: Data? = nil, cookies: String? = nil, queue: DispatchQueue, timeout: TimeInterval = 8) async -> Result<Answer, DialError> {
    await withCheckedContinuation { continuation in
      queue.async { send(via: dial, method, target, body: body, cookies: cookies, queue: queue, timeout: timeout) { continuation.resume(returning: $0) } }
    }
  }
}
