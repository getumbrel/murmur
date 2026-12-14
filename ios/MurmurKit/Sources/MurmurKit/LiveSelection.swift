// Only Murmur can choose what a card answers. A page, a push and a reply use the same
// numbering. Keep that number even when we have to forget everything else.

import Foundation

public struct LiveSelection: Sendable {
  public private(set) var state: WorkState
  public private(set) var settled: Set<String>
  public private(set) var pending: String?
  private var blocked = false

  public init(_ initial: WorkState, settled: Set<String> = []) {
    state = WorkState(.working)
    self.settled = settled
    read(initial)
  }

  public var needsRead: Bool {
    if pending != nil { return false }
    if blocked || !state.numbered { return true }
    switch state.state {
    case .asking: return state.q == nil || state.local?.ask?.question != state.q
    case .waiting: return state.deadline == nil || state.waitReceipt == nil
    default: return false
    }
  }

  public mutating func read(_ report: WorkState, confirmed: Bool = false, onCall: Bool = false) {
    var next = report
    if !next.numbered {
      if state.numbered {
        // Losing the selection read is not evidence that a wait ended.
        // Keep its exact clock. An unnumbered question cannot inherit a key.
        if pending != nil { return }
        if state.state == .waiting {
          next = state.withoutActions
        } else if next.state != .waiting {
          next = WorkState(next.state == .asking || (!onCall && state.state == .asking) ? .asking : .working)
        }
        next.rev = state.rev
        blocked = true
      } else {
        next.rev = nil
      }
      next.q = nil
      next = next.withoutActions
    } else {
      if let old = state.rev, let rev = next.rev {
        if rev < old {
          // An earlier envelope can still supply the missing detail for this exact question.
          if !blocked, pending == nil, state.state == .asking, next.state == .asking,
            state.delivery == nil, state.local == nil, let q = state.q, q == next.q,
            next.local?.ask?.question == q, !settled.contains("q." + q) { state.local = next.local }
          return
        }
        if rev == old && !confirmed {
          if blocked { return }
          let differentWait = state.state == .waiting && (state.until != next.until ||
            (state.at != nil && next.at != nil && state.at != next.at))
          if state.state != next.state || state.q != next.q || differentWait ||
            (state.local != nil && next.local != nil && state.local != next.local &&
              !settled.contains(next.decision ?? "")) {
            next.local = nil
            next.sealed = nil
            next.q = nil
            blocked = true
          }
        } else { blocked = false }
      }
      if next.state == .waiting, state.rev == next.rev, next.at == nil, next.until == state.until {
        next.at = state.at
      }
      if next.state == .asking {
        if next.q != nil, next.q == state.q, next.local == nil, next.sealed == nil, !blocked {
          next.local = state.local
          next.sealed = state.sealed
        } else if next.q == nil || (next.local != nil && next.local?.ask?.question != next.q) {
          next.local = nil
          next.sealed = nil
          next.q = nil
        }
      }
      if let decision = next.decision, settled.contains(decision) {
        if state.delivery != nil && (pending == decision || state.decision == decision) {
          state.rev = next.rev
          return
        }
        next = next.withoutActions
      }
    }
    if next.since == nil, state.state != .waiting, next.state != .waiting { next.since = state.since }
    if next.delivery != .telling { pending = nil }
    state = next
  }

  public mutating func begin(_ press: LivePress, receipt: String, at time: Date) -> Bool {
    guard let decision = state.decision, !settled.contains(decision),
      press.matches(state, detail: state.local, receipt: receipt, now: time) else { return false }
    pending = decision
    settled.insert(decision)
    state.delivery = .telling
    state.feedbackUntil = time.addingTimeInterval(8)
    state.feedbackWords = state.local?.ask?.words
    state.local = nil
    state.sealed = nil
    return true
  }

  /// An already scheduled wake may belong to an earlier version of this card.
  @discardableResult
  public mutating func expire(at time: Date) -> Bool {
    guard state.expired(at: time) else { return false }
    pending = nil
    state = state.withoutActions
    state.delivery = .stale
    state.feedbackWords = nil
    state.feedbackUntil = nil
    return true
  }

  public mutating func finish(_ decision: String, reply: LivePress.Reply, at time: Date) {
    if let live = reply.live {
      if pending == decision, live.state == .asking, live.decision == decision, live.numbered,
        (live.rev ?? 0) >= (state.rev ?? 0), reply.result == .stale {
        pending = nil
        state.delivery = nil
        state.feedbackUntil = nil
      }
      read(live)
    }
    guard pending == decision else { return }
    pending = nil
    state.delivery = reply.result == .unreachable && !state.expired(at: time) ? .unreachable : .stale
    state.feedbackUntil = nil
  }
}

extension WorkState {
  public var withoutActions: Self {
    var plain = self
    plain.sealed = nil
    if let ask = local?.ask, state == .asking {
      plain.local = LiveDetail(ask: ask.withoutAnswers)
    } else if state == .waiting { plain.local = nil }
    return plain
  }

  public var decision: String? {
    switch state {
    case .asking: return q.map { "q." + $0 }
    case .waiting: return waitReceipt.map { "w." + $0 }
    default: return nil
    }
  }

  public func opened(with key: Data?) -> Self {
    var next = self
    next.local = detail(key: key)
    next.sealed = nil
    return next
  }
}

/// The page uses encodeURIComponent on each part. The first Hermes alone has unqualified names.
public enum LiveRoute {
  public static func owns(_ agent: String, hermes: String, servers: [String]) -> Bool {
    guard Relay.validHermes(hermes), servers.contains(hermes), !agent.isEmpty else { return false }
    if let split = agent.firstIndex(of: "~") {
      return agent[..<split] == hermes && servers.first != hermes && agent.last != "~"
    }
    return servers.first == hermes
  }

  public static func destination(_ tag: String) -> String? {
    let prefix = "murmur:chat:"
    let id = String(tag.dropFirst(prefix.count))
    guard tag.hasPrefix(prefix), !id.isEmpty, id.utf16.count <= 256, id != ".", id != "..",
      id.trimmingCharacters(in: .whitespacesAndNewlines) == id else { return nil }
    return id
  }

  public static func withdrawal(_ item: Any, tag: String, hermes: String, after rev: Int64?) -> Int64? {
    guard let row = item as? [String: Any], row["tag"] as? String == tag, row["hermes"] as? String == hermes,
      row["href"] == nil, row["since"] == nil, let gone = WorkState(page: row), gone.state == .gone,
      gone.numbered, let number = gone.rev, number > (rev ?? 0) else { return nil }
    return number
  }

  public static func matches(_ href: String, tag: String, agent: String) -> Bool {
    let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
    guard let id = destination(tag), !agent.isEmpty, agent != ".", agent != "..",
      agent.trimmingCharacters(in: .whitespacesAndNewlines) == agent,
      let who = agent.addingPercentEncoding(withAllowedCharacters: allowed),
      let whereTo = id.addingPercentEncoding(withAllowedCharacters: allowed) else { return false }
    return href == "/chat/" + who + "/" + whereTo
  }
}

// The relay checks this once more after dialing, just before writing.
public final class LivePermit: @unchecked Sendable {
  private let lock = NSLock()
  private var active = true
  public init() {}
  public var valid: Bool { lock.withLock { active } }
  public func cancel() { lock.withLock { active = false } }
}

/// The app writes, the widget only reads. An old push cannot revive a settled decision.
public enum LiveHistory {
  private static var store: UserDefaults? { UserDefaults(suiteName: Subscriptions.group) }

  // The extension can see an older push before the app is awake. Keep a lower bound
  // for each activity, including the choice at that revision, without retaining words.
  public static func remember(_ activity: String, state: WorkState) {
    guard let rev = state.rev else { return }
    store?.set([String(rev), state.state.rawValue, state.decision ?? ""], forKey: "seen." + activity)
  }

  public static func permits(_ activity: String, state: WorkState) -> Bool {
    guard let seen = store?.stringArray(forKey: "seen." + activity), seen.count == 3, let rev = Int64(seen[0]) else { return true }
    guard let fresh = state.rev else { return false }
    if fresh != rev { return fresh > rev }
    // Hiding the controls while checking a waiting card omits its id.
    // That projection cannot authorise a press or resurrect another id.
    if seen[1] == "waiting", state.state == .waiting, state.waitReceipt == nil { return true }
    return seen[1] == state.state.rawValue && (seen[2] == (state.decision ?? "") || state.delivery != nil)
  }

  public static func forget(_ activity: String) {
    store?.removeObject(forKey: "seen." + activity)
  }

  public static func mark(_ id: String, stamp: String?) {
    store?.set(stamp, forKey: "owner." + id)
  }

  static func retire(_ id: String) {
    if let stamp = store?.string(forKey: "owner." + id) {
      mark(id, stamp: nil)
      LiveKeys.shared?.forget(stamp)
      remove(stamp)
    }
  }

  public static func current(_ id: String, stamp: String?) -> Bool {
    guard let stamp else { return false }
    return store?.string(forKey: "owner." + id) == stamp
  }

  public static func contains(_ stamp: String, _ decision: String) -> Bool {
    store?.stringArray(forKey: stamp)?.contains(decision) ?? false
  }

  public static func insert(_ stamp: String, _ decision: String) -> Bool {
    guard let store else { return false }
    var seen = store.stringArray(forKey: stamp) ?? []
    guard !seen.contains(decision) else { return false }
    seen.append(decision)
    store.set(seen, forKey: stamp)
    return true
  }

  public static func remove(_ stamp: String) {
    store?.removeObject(forKey: stamp)
  }
}

public struct LiveAttempt: Sendable {
  public let id = UUID().uuidString
  public let action: String
  public let key: String?
  public let since: Int64
  public let deadline: Date

  public init(action: String, key: String?, since: Int64, deadline: Date) {
    self.action = action
    self.key = key
    self.since = since
    self.deadline = deadline
  }

  public var detail: [String: Any] {
    var value: [String: Any] = ["attempt": id, "action": action, "since": since]
    value["key"] = key
    return value
  }

  public func matches(_ value: [String: Any], at now: Date = Date()) -> Bool {
    guard value["attempt"] as? String == id, value["since"] as? Int64 == since,
      value["action"] as? String == action, deadline > now else { return false }
    if let key { return value["key"] as? String == key }
    return value["key"] == nil
  }
}
