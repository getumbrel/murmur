// A call with an agent, as a Live Activity: the Dynamic Island and the Lock Screen (ios/MurmurLive draws it, the app
// starts it and keeps it right: Live.swift). Both targets compile this file, so the two always agree on its shape.

import ActivityKit
import AppIntents
import Foundation
import os

struct CallAttributes: ActivityAttributes {
  /// What changes as the call goes on.
  struct ContentState: Codable, Hashable {
    enum Phase: String, Codable, Hashable {
      case connecting, listening, thinking, speaking, ended
    }

    var phase: Phase
    /// When the call began: the time runs from here.
    var since: Date
    var muted: Bool
    /// When it ended: the time stops here.
    var ended: Date?
  }

  /// Who the call is with, fixed for the call: the agent's id, name, colour (an OKLCH hue) and the seed its Buddy grows from.
  var agent: String
  var name: String
  var hue: Double
  var seed: String
}

// ── What the person presses on it ────────────────────────────────────────────
// Live Activity intents run in the app, which tells the page (`murmur:call`); the page mutes or hangs up and says so,
// and the activity follows.

enum CallAction: String {
  case end, mute, unmute

  /// Set by the app as it starts. (In the widget's own process there's nothing to tell, and the intents never run there.)
  @MainActor static var pressed: ((CallAction) -> Void)?

  @MainActor static func press(_ action: CallAction) {
    Logger(subsystem: "com.umbrel.murmur", category: "live").debug("Call: \(action.rawValue, privacy: .public) pressed, in \(Bundle.main.bundleIdentifier ?? "?", privacy: .public)")
    pressed?(action)
  }
}

struct EndCallIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "End call"
  static let isDiscoverable = false

  func perform() async throws -> some IntentResult {
    await MainActor.run { CallAction.press(.end) }
    return .result()
  }
}

struct MuteCallIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Mute call"
  static let isDiscoverable = false

  @Parameter(title: "Muted")
  var muted: Bool

  init() {}

  init(muted: Bool) {
    self.muted = muted
  }

  func perform() async throws -> some IntentResult {
    await MainActor.run { CallAction.press(muted ? .mute : .unmute) }
    return .result()
  }
}
