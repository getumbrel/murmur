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

  init() throws {
    let parameters = NWParameters.tcp
    parameters.allowLocalEndpointReuse = true
    listener = try NWListener(using: parameters, on: .any)
    let ready = DispatchSemaphore(value: 0)
    listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
    // A stand-in whose test is over turns away what still comes (the app looked at for keeping, a moment late).
    listener.newConnectionHandler = { [weak self] connection in
      guard let self else { return connection.cancel() }
      connection.start(queue: queue)
      read(Wire(connection), Data())
    }
    listener.start(queue: queue)
    _ = ready.wait(timeout: .now() + 3)
    port = listener.port!.rawValue
  }

  /// Stops answering, and is gone by the time it returns. A listener's cancel takes a moment, and in that moment it still
  /// takes connections and never answers them: a test that stops a Murmur and asks again would find it there, answering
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
    wire.read { [self] data, end in
      var buffer = buffer
      buffer.append(data)
      guard case .head(let head, let rest) = HTTPHead.parse(buffer) else { return end != .none ? wire.cancel() : read(wire, buffer) }
      body(wire, head, rest, Int(head["Content-Length"] ?? "0") ?? 0)
    }
  }

  private func body(_ wire: Wire, _ head: HTTPHead, _ body: Data, _ length: Int) {
    if body.count >= length {
      seen.append((head, body))
      return handler(head, body, wire)
    }
    wire.read { [self] data, end in
      end != .none && data.isEmpty ? wire.cancel() : self.body(wire, head, body + data, length)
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
          wire.read { data, end in
            buffer.append(data)
            guard end != .none else { return next() }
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
    var headers = headers
    let hasSiteInfo = headers.contains {
      let lower = $0.name.lowercased()
      return lower == "sec-fetch-site" || lower == "origin" || lower == "referer"
    }
    if cookie, !hasSiteInfo, target.hasPrefix("/__app/api/") {
      headers.append(.init("Sec-Fetch-Site", "same-origin"))
    }
    return await send(head("GET", target, headers, cookie: cookie))
  }

  /// A screen of the app, as a web view asks for one.
  func open(_ target: String, _ headers: [HTTPHead.Header] = []) async -> Answer? {
    await get(target, [.init("Sec-Fetch-Mode", "navigate"), .init("Accept", "text/html")] + headers)
  }

  func post(_ target: String, json: [String: Any]) async -> Answer? {
    await send(
      head("POST", target, [
        .init("Content-Type", "application/json"),
        .init("Origin", "http://\(host)"),
        .init("Sec-Fetch-Site", "same-origin"),
      ]),
      body: try! JSONSerialization.data(withJSONObject: json)
    )
  }
}

extension XCTestCase {
  /// The id of the Murmur `relay(to:)` opens.
  static let murmurID = String(repeating: "c3", count: 32)

  func folder() -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent("murmur-tests-\(UUID().uuidString)", isDirectory: true)
    addTeardownBlock { try? FileManager.default.removeItem(at: url) }
    return url
  }

  /// The app's own built page, as `npm run ios:shell` leaves it: a page and one file.
  func ownPage() throws -> URL {
    let folder = folder()
    try FileManager.default.createDirectory(at: folder.appendingPathComponent("assets"), withIntermediateDirectories: true)
    try Data("<!doctype html>own".utf8).write(to: folder.appendingPathComponent("index.html"))
    try Data("own()".utf8).write(to: folder.appendingPathComponent("assets/own-1.js"))
    return folder
  }

  /// A relay on its own storage, with a carrier that reaches Murmurs on this Mac (`relay.direct`), and opening a
  /// stand-in Murmur, by `id`, if one is given.
  func relay(to upstairs: Upstairs? = nil, id: String = murmurID, shell: URL? = nil, storage: URL? = nil, guarded: Bool = true) throws -> Relay {
    let relay = Relay(app: .init(platform: "ios", device: "iPhone", version: "1.0"), shell: shell, storage: storage ?? folder(), guarded: guarded)
    let carrier = DirectCarrier()
    relay.carrier = carrier
    try relay.start()
    addTeardownBlock { relay.stop() }
    if let upstairs {
      carrier.place(id, at: upstairs.upstream)
      relay.queue.sync { relay.open(Server(remote: Remote(id: id, port: upstairs.port))) }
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

extension Relay {
  /// The carrier `relay(to:)` gave it: where each Murmur is, to take one away or bring it back.
  var direct: DirectCarrier { carrier as! DirectCarrier }
}

extension Answer {
  var text: String { String(decoding: body, as: UTF8.self) }
}
