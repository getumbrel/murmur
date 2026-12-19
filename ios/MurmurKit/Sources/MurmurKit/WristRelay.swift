import Foundation

extension Relay {
  private struct Reading: Decodable {
    let home: WristAgent?
    let sent: String?
    let problem: WristReply.Problem?
  }

  /// Use the same carrier as a press from the Lock Screen, even while the page sleeps.
  public func wrist(_ request: WristRequest, for id: String, owner: String, cookies: String, generation: UUID) async -> WristReply {
    var body: Data?
    if case let .send(stamp, destination, draft) = request {
      guard owner == stamp, let text = WristRequest.message(draft),
        let data = try? JSONEncoder().encode(["destination": destination, "text": text])
      else { return .problem(.changed) }
      body = data
    }
    let current = { self.saved?.id == id && self.generations[id] == generation }
    guard let dial = queue.sync(execute: { current() ? self.saved.flatMap(self.dial) : nil }) else {
      return .problem(.changed)
    }
    let missed = WristReply.problem(body == nil ? .unavailable : .uncertain)
    let result = await Ask.send(via: dial, body == nil ? "GET" : "POST", "/murmur/wrist", body: body,
      cookies: cookies, queue: queue, timeout: 12, current: current)
    guard let answer = try? result.get() else { return missed }
    guard queue.sync(execute: current) else { return .problem(.changed) }
    if Relay.isRemoval(answer.head) {
      queue.sync { if current() { wasRemoved(id) } }
      return .problem(.connect)
    }
    if answer.status == 404 { return .problem(.update) }
    if answer.status == 401 || answer.status == 403 { return .problem(.openPhone) }
    guard let reading = try? JSONDecoder().decode(Reading.self, from: answer.body) else { return missed }
    if answer.status == 409, let problem = reading.problem { return .problem(problem) }
    guard answer.status == 200 else { return missed }
    if body != nil, let sent = reading.sent, !sent.isEmpty { return .sent(sent) }
    guard body == nil, let home = reading.home, home.chats.count <= 4, !home.destination.isEmpty,
      !home.name.isEmpty, Set(home.chats.map(\.id)).count == home.chats.count else { return missed }
    return .home(owner: owner, agent: home)
  }
}
