// What a press can say and how its answer changes the card. Neither an old press nor a delayed
// reply should ever act on the question that came next.

import Foundation

public enum LivePress: String, Sendable {
  case allow, deny, now, cancel

  public enum Outcome: String, Sendable {
    case accepted, stale, unreachable, tooLate
  }

  public var choice: String? {
    switch self {
    case .allow: return "once"
    case .deny: return "deny"
    default: return nil
    }
  }

  public func matches(_ state: WorkState, detail: LiveDetail?, receipt: String, now: Date) -> Bool {
    guard state.numbered, state.delivery == nil, detail?.v == 1 else { return false }
    if choice != nil {
      guard state.state == .asking, let ask = detail?.ask else { return false }
      return ask.offersAnswers && ask.question == state.q && ask.receipt == receipt
    }
    guard state.state == .waiting, let deadline = state.deadline, deadline > now,
      detail?.wait?.identity == receipt, deadline.timeIntervalSince(now) <= 28800
    else { return false }
    return self == .cancel || detail?.wait?.now != false
  }

  public struct Reply: Sendable {
    public let result: Outcome
    public var live: WorkState?

    public init(result: Outcome, live: WorkState? = nil) {
      self.result = result
      self.live = live
    }
  }
}

extension WorkState {
  public var waitReceipt: String? { local?.wait?.identity }

  public var staleDate: Date? {
    if delivery == .telling { return feedbackUntil ?? .distantPast }
    return state == .waiting && delivery == nil ? deadline : nil
  }

  public func expired(at time: Date) -> Bool {
    staleDate.map { $0 <= time } ?? false
  }

  public static func answer(_ value: Any?) -> Self? {
    guard let object = value as? [String: Any], JSONSerialization.isValidJSONObject(object),
      let data = try? JSONSerialization.data(withJSONObject: object),
      let update = try? JSONDecoder().decode(Present.self, from: data)
    else { return nil }
    var next = Self(update.state)
    next.rev = update.rev
    next.q = update.q
    next.local = update.detail?.v == 1 ? update.detail : nil
    next.until = update.until
    return next.numbered ? next : nil
  }

  private struct Present: Decodable {
    let state: State
    let rev: Int64
    var q: String?
    var until: Int64?
    var detail: LiveDetail?
  }
}

extension Relay {
  /// Recover the current selection without repeating the press. Check the echoed route too.
  public func live(for id: String, tag: String, hermes: String, cookies: String, generation: UUID) async -> WorkState? {
    guard Self.validHermes(hermes), LiveRoute.destination(tag) != nil,
      let dial = queue.sync(execute: { all.first(where: { $0.id == id }).flatMap { self.dial($0) } }),
      let data = try? JSONSerialization.data(withJSONObject: ["tag": tag, "hermes": hermes]) else { return nil }
    let reply = await Ask.send(via: dial, "POST", "/murmur/notifications/live", body: data,
      cookies: cookies.isEmpty ? nil : cookies, hermes: hermes, queue: queue, timeout: 6) {
      self.generations[id] == generation
    }
    guard self.generation(id) == generation, let answer = try? reply.get(), answer.status == 200,
      let json = answer.json, json["tag"] as? String == tag, json["hermes"] as? String == hermes else { return nil }
    return WorkState.answer(json["live"])
  }

  /// A missing credential means unknown. Only a confirmed passwordless sign-in uses an empty string.
  public func press(
    _ press: LivePress, for id: String, tag: String, hermes: String?, state: WorkState,
    detail: LiveDetail?, receipt: String, cookies: String? = nil, generation: UUID? = nil, current: @escaping @Sendable () -> Bool = { true }
  ) async -> LivePress.Reply {
    let stale = LivePress.Reply(result: .stale)
    let unknown = LivePress.Reply(result: .unreachable)
    guard let cookies, let hermes, Self.validHermes(hermes), let target = LiveRoute.destination(tag),
      press.matches(state, detail: detail, receipt: receipt, now: Date()), current()
    else { return stale }
    guard let dial = queue.sync(execute: { all.first(where: { $0.id == id }).flatMap { self.dial($0) } }) else { return unknown }
    let body: [String: String]
    let path: String
    if let choice = press.choice, let ask = detail?.ask {
      path = "/murmur/notifications/answers"
      body = ["tag": tag, "key": ask.key, "choice": choice, "hermes": hermes]
    } else {
      path = "/murmur/ask-again/" + press.rawValue
      body = ["chat": target, "id": receipt]
    }
    guard let data = try? JSONSerialization.data(withJSONObject: body) else { return unknown }
    guard current(), press.matches(state, detail: detail, receipt: receipt, now: Date()) else { return stale }
    let reply = await Ask.send(via: dial, "POST", path, body: data, cookies: cookies.isEmpty ? nil : cookies,
      hermes: hermes, queue: queue, timeout: 6) {
      (generation == nil || self.generations[id] == generation) && current() && press.matches(state, detail: detail, receipt: receipt, now: Date())
    }
    guard current(), let answer = try? reply.get(), let json = answer.json, let word = json["result"] as? String,
      answer.status == 200 || (answer.status == 422 && word == "stale") else { return unknown }
    let outcome: LivePress.Outcome
    switch word {
    case "cancelled" where press == .cancel, "accepted" where press != .cancel: outcome = .accepted
    case "tooLate" where press == .cancel: outcome = .tooLate
    case "stale": outcome = .stale
    case "unreachable": outcome = .unreachable
    default: return unknown
    }
    return .init(result: outcome, live: WorkState.answer(json["live"]))
  }

  public static func validHermes(_ value: String) -> Bool {
    (1...64).contains(value.utf8.count) && value.utf8.allSatisfy {
      (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0)
    }
  }
}
