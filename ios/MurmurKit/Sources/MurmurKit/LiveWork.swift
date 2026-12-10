// An agent at work, as a Live Activity: what changes on it, and how Apple delivers that.
//
// While an agent works for the person the app shows it in the Dynamic Island and on the Lock Screen (ios/MurmurLive).
// Once the app is off the screen only Apple can change it, addressed to a token of that one activity. The app tells the
// person's Murmur where that is (`Relay.activity`), Murmur tells the forwarder one word (push/), and the forwarder hands
// Apple that word as the activity's content state. iOS decodes it into `WorkState` itself, with no code of the app's
// running, so this type's coding must be exactly the forwarder's payload: `{"state": "working" | "asking" | "done"}`.

import Foundation

/// What changes on an agent's activity: one word, and nothing else (the agent's name, the chat's title and when it began
/// are the activity's fixed attributes, set by the app as it starts). The app's `WorkAttributes.ContentState`.
public struct WorkState: Codable, Hashable, Sendable {
  public enum State: String, Codable, Hashable, Sendable {
    case working, asking, done
  }

  public var state: State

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
  /// Where Murmur's server reaches one activity: the forwarder's Live Activity door, with the activity's push token as hex.
  public static func address(forwarder: String, token: Data) -> String {
    var base = forwarder
    while base.hasSuffix("/") { base.removeLast() }
    return "\(base)/apns-live/\(token.map { String(format: "%02x", $0) }.joined())"
  }

  /// Murmur's route for them (server/notifications.ts).
  public static let route = "/murmur/notifications/activities"
}
