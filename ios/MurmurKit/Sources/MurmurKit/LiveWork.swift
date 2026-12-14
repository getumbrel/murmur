// An agent at work, as the app, widget and forwarder know it. iOS itself decodes the content state.
// All the forwarder's dates are Unix seconds. A page also knows the exact millisecond of a wait.

import Foundation

public struct WorkState: Codable, Hashable, Sendable {
  public enum State: String, Codable, Hashable, Sendable {
    case working, asking, done, waiting, gone
  }

  public var state: State

  public var rev: Int64?
  public var q: String?
  public var feedbackWords: String?
  public var feedbackUntil: Date?
  public var numbered: Bool { (1...9_007_199_254_740_991).contains(rev ?? 0) }

  public var sealed: String?
  public var until: Int64?

  // Local only. A push always replaces the entire state, never retaining a previous question.
  public var local: LiveDetail?
  public var at: Int64?
  public var since: Date?
  public var ended: Date?
  public enum Delivery: String, Codable, Sendable { case telling, unreachable, stale }
  public var delivery: Delivery?

  public var deadline: Date? {
    if let at { return Date(timeIntervalSince1970: Double(at) / 1000) }
    return until.map { Date(timeIntervalSince1970: Double($0)) }
  }

  public func detail(key: Data?) -> LiveDetail? {
    guard state != .gone, state != .done, delivery == nil else { return nil }
    guard let sealed else { return local }
    guard let key else { return nil }
    return LiveDetail.open(sealed, state: state, key: key)
  }

  /// The page counts milliseconds, including the fraction a push can't carry. Keep only the
  /// detail belonging to this word. A withdrawn wait has its own final word.
  public init?(page item: [String: Any]) {
    guard let word = item["state"] as? String, let state = State(rawValue: word) else { return nil }
    self.init(state)
    if let number = item["rev"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() {
      rev = number as? Int64
    }
    q = item["q"] as? String
    switch state {
    case .waiting:
      guard let ms = item["until"] as? NSNumber, CFGetTypeID(ms) != CFBooleanGetTypeID(),
        let exact = ms as? Int64, exact > 0 else { return nil }
      at = exact
      until = exact / 1000
      if let wait = item["wait"], JSONSerialization.isValidJSONObject(wait),
        let data = try? JSONSerialization.data(withJSONObject: wait),
        var value = try? JSONDecoder().decode(LiveDetail.Wait.self, from: data) {
        if item["tryNow"] as? Bool == false { value.now = false }
        local = LiveDetail(wait: value)
      }
    case .asking:
      if let ask = LiveAsk.read(item["ask"]) { local = LiveDetail(ask: ask) }
    case .working:
      if let doing = item["doing"] as? String { local = LiveDetail(doing: String(doing.prefix(160))) }
    case .gone: break
    case .done: return nil
    }
  }

  public func mayStart(at now: Date, since start: Date) -> Bool {
    switch state {
    case .done, .gone: return false
    case .waiting:
      guard let deadline else { return false }
      return deadline > now && deadline.timeIntervalSince(now) <= 8 * 3600
    case .working, .asking: return now.timeIntervalSince(start) >= LiveWork.startAfter
    }
  }

  /// Which card the island and the Lock Screen put first: asking outranks waiting, waiting outranks
  /// working, working outranks done, and within a state the one that got there last wins.
  public var relevance: Double { relevance(since: nil) }

  /// The same, timed by `fallback` when the state carries no time of its own.
  public func relevance(since fallback: Date?) -> Double {
    let rank: Double
    switch state {
    case .asking: rank = 4
    case .waiting: rank = 3
    case .working: rank = 2
    case .done: rank = 1
    case .gone: rank = 0
    }
    return rank * 1e10 + max(0, min((since ?? fallback)?.timeIntervalSince1970 ?? 0, 1e10 - 1))
  }

  public init(_ state: State) {
    self.state = state
  }
}

/// A Live Activity update as Apple delivers it (the forwarder's payload, push/apns.ts `livePayloadFor`), read the way iOS
/// reads it: the content state decoded into `WorkState`, and the dates it carries. The app applies one locally in a debug
/// build (the Simulator can't be sent one), through the same decoding.
public struct LiveUpdate: Equatable, Sendable {
  public enum Event: String, Sendable { case update, end }

  public var event: Event
  public var content: WorkState
  public var timestamp: Date?
  /// For an update: when it goes stale if nothing follows.
  public var staleDate: Date?
  /// For an end: when it leaves the Lock Screen.
  public var dismissalDate: Date?

  /// Nil when it isn't one: no `aps`, an event other than update or end, or a content state `WorkState` doesn't decode.
  public init?(payload: Data) {
    guard let json = (try? JSONSerialization.jsonObject(with: payload)) as? [String: Any], let aps = json["aps"] as? [String: Any],
      let event = (aps["event"] as? String).flatMap(Event.init(rawValue:)), let state = aps["content-state"],
      JSONSerialization.isValidJSONObject(state), let data = try? JSONSerialization.data(withJSONObject: state),
      let content = try? JSONDecoder().decode(WorkState.self, from: data)
    else { return nil }
    let date = { (key: String) -> Date? in
      guard let num = aps[key] as? NSNumber, CFGetTypeID(num) != CFBooleanGetTypeID() else { return nil }
      let seconds = num.doubleValue
      guard seconds.isFinite else { return nil }
      return Date(timeIntervalSince1970: seconds)
    }
    self.event = event
    self.content = content
    timestamp = date("timestamp")
    staleDate = date("stale-date")
    dismissalDate = date("dismissal-date")
  }
}

public enum LiveWork {
  public static let startAfter: TimeInterval = 8

  /// Where Murmur's server reaches one activity: the forwarder's Live Activity door, with the activity's push token as hex.
  public static func address(forwarder: String, token: Data) -> String {
    var base = forwarder
    while base.hasSuffix("/") { base.removeLast() }
    return "\(base)/apns-live/\(token.map { String(format: "%02x", $0) }.joined())"
  }

  /// Murmur's route for them (server/notifications.ts).
  public static let route = "/murmur/notifications/activities"
}
