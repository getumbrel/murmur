import Foundation
import Network
import XCTest
@testable import MurmurKit

/// A stand-in for someone's Murmur: answers each request with whatever the test hands back, and remembers what it was sent.
final class Upstairs: @unchecked Sendable {
  typealias Handler = (_ request: HTTPHead, _ body: Data, _ wire: Wire) -> Void

  let queue = DispatchQueue(label: "test.upstairs")
  private var listener: NWListener!
  private var handler: Handler = { _, _, wire in wire.finish() }
  private var seen: [(HTTPHead, Data)] = []
  private(set) var port: UInt16 = 0

  var upstream: Upstream { Upstream(secure: false, host: "127.0.0.1", port: port) }
  var requests: [HTTPHead] { queue.sync { seen.map(\.0) } }
  var bodies: [Data] { queue.sync { seen.map(\.1) } }

  /// - Parameters:
  ///   - identity: A certificate to answer with over TLS; plain http without one.
  ///   - port: The port to answer on (one that another stand-in had, to come back where it was); any, without one.
  init(identity: SecIdentity? = nil, port wanted: UInt16? = nil) throws {
    var parameters = NWParameters.tcp
    if let identity {
      let tls = NWProtocolTLS.Options()
      sec_protocol_options_set_local_identity(tls.securityProtocolOptions, sec_identity_create(identity)!)
      parameters = NWParameters(tls: tls)
    }
    parameters.allowLocalEndpointReuse = true
    listener = try NWListener(using: parameters, on: wanted.flatMap { NWEndpoint.Port(rawValue: $0) } ?? .any)
    let ready = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
    listener.newConnectionHandler = { [unowned self] connection in
      connection.start(queue: queue)
      read(Wire(connection), Data())
    }
    listener.start(queue: queue)
    _ = ready.wait(timeout: .now() + 3)
    port = listener.port!.rawValue
  }

  /// Stops answering, and is gone by the time it returns. A listener's cancel takes a moment, and in that moment it still
  /// takes connections and never answers them: a test that stops "home" and asks again would find home there, answering
  /// nothing, instead of gone.
  func stop() {
    guard !stopped else { return }
    stopped = true
    let gone = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { if case .cancelled = $0 { gone.signal() } }
    listener.cancel()
    _ = gone.wait(timeout: .now() + 2)
  }
  private var stopped = false

  func answer(_ handler: @escaping Handler) {
    queue.sync { self.handler = handler }
  }

  /// Answers with a whole response.
  func answer(_ respond: @escaping (HTTPHead) -> (status: Int, headers: [HTTPHead.Header], body: String)) {
    answer { request, _, wire in
      let reply = respond(request)
      wire.write(Self.response(reply.status, reply.headers, Data(reply.body.utf8))) { _ in wire.finish() }
    }
  }

  static func response(_ status: Int, _ headers: [HTTPHead.Header] = [], _ body: Data = Data()) -> Data {
    var head = HTTPHead.response(status, "Test", headers)
    if head["Content-Length"] == nil, head["Transfer-Encoding"] == nil { head.set("Content-Length", String(body.count)) }
    return head.serialized + body
  }

  private func read(_ wire: Wire, _ buffer: Data) {
    wire.read { [self] data, ended in
      var buffer = buffer
      buffer.append(data)
      guard case .head(let head, let rest) = HTTPHead.parse(buffer) else { return ended ? wire.cancel() : read(wire, buffer) }
      body(wire, head, rest, Int(head["Content-Length"] ?? "0") ?? 0)
    }
  }

  private func body(_ wire: Wire, _ head: HTTPHead, _ body: Data, _ length: Int) {
    if body.count >= length {
      seen.append((head, body))
      return handler(head, body, wire)
    }
    wire.read { [self] data, ended in
      ended && data.isEmpty ? wire.cancel() : self.body(wire, head, body + data, length)
    }
  }
}

/// What a page would do, by hand: one request to the relay, and everything it says back.
struct Page {
  let relay: Relay
  static let queue = DispatchQueue(label: "test.page")

  var host: String { "127.0.0.1:\(relay.port)" }
  private var local: Upstream { Upstream(secure: false, host: "127.0.0.1", port: relay.port) }

  func head(_ method: String, _ target: String, _ headers: [HTTPHead.Header] = [], cookie: Bool = true, host: String? = nil) -> HTTPHead {
    var head = HTTPHead(startLine: "\(method) \(target) HTTP/1.1", headers: [.init("Host", host ?? self.host)])
    var cookies = headers.filter { $0.name == "Cookie" }.map(\.value)
    if cookie { cookies.append("\(Relay.cookie)=\(relay.secret)") }
    head.headers += headers.filter { $0.name != "Cookie" }
    if !cookies.isEmpty { head.set("Cookie", cookies.joined(separator: "; ")) }
    return head
  }

  /// Sends a request and reads until the relay hangs up. Nil when it hangs up without answering.
  func send(_ head: HTTPHead, body: Data = Data(), timeout: TimeInterval = 5) async -> Answer? {
    var head = head
    if !body.isEmpty { head.set("Content-Length", String(body.count)) }
    return await withCheckedContinuation { continuation in
      var done = false
      let finish = { (answer: Answer?) in
        guard !done else { return }
        done = true
        continuation.resume(returning: answer)
      }
      Dial.open(local, queue: Self.queue) { result in
        guard case .success(let wire) = result else { return finish(nil) }
        Self.queue.asyncAfter(deadline: .now() + timeout) {
          wire.cancel()
          finish(nil)
        }
        wire.write(head.serialized + body)
        var buffer = Data()
        func next() {
          wire.read { data, ended in
            buffer.append(data)
            guard ended else { return next() }
            guard case .head(let head, let rest) = HTTPHead.parse(buffer) else { return finish(nil) }
            var tracker = BodyTracker(BodyFraming.response(head, to: "GET"))
            finish(Answer(head: head, body: tracker.consume(rest)))
          }
        }
        next()
      }
    }
  }

  func get(_ target: String, _ headers: [HTTPHead.Header] = [], cookie: Bool = true) async -> Answer? {
    await send(head("GET", target, headers, cookie: cookie))
  }

  /// A screen of the app, as a web view asks for one.
  func open(_ target: String, _ headers: [HTTPHead.Header] = []) async -> Answer? {
    await get(target, [.init("Sec-Fetch-Mode", "navigate"), .init("Accept", "text/html")] + headers)
  }

  func post(_ target: String, json: [String: Any]) async -> Answer? {
    await send(head("POST", target, [.init("Content-Type", "application/json")]), body: try! JSONSerialization.data(withJSONObject: json))
  }
}

extension XCTestCase {
  /// Whatever is on this Mac's port 80 (a pretend Umbrel, while developing) is nobody's authority here.
  func noUmbrelHere() {
    Trust.port = 9
    addTeardownBlock { Trust.port = 80 }
  }

  func folder() -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("murmur-tests-\(UUID().uuidString)", isDirectory: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: url) }
    return url
  }

  /// A relay on its own storage, connected to a stand-in Murmur if one is given.
  func relay(to upstairs: Upstairs? = nil, shell: URL? = nil, guarded: Bool = true) throws -> Relay {
    if Trust.port == 80 { noUmbrelHere() }
    let relay = Relay(app: .init(platform: "ios", device: "iPhone", version: "1.0"), shell: shell, storage: folder(), guarded: guarded)
    try relay.start()
    addTeardownBlock { relay.stop() }
    if let upstairs {
      relay.queue.sync { relay.connect(Found(upstream: upstairs.upstream, where: .network, signIn: false)) }
    }
    return relay
  }

  func eventually(_ what: String, within seconds: TimeInterval = 5, _ condition: () async -> Bool) async {
    let deadline = Date().addingTimeInterval(seconds)
    while Date() < deadline {
      if await condition() { return }
      try? await Task.sleep(nanoseconds: 50_000_000)
    }
    XCTFail("never happened: \(what)")
  }
}
