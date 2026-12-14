// A call with an agent, as a Live Activity: the Dynamic Island and the Lock Screen (ios/MurmurLive draws it, the app
// starts it and keeps it right: Live.swift). Both targets compile this file, so the two always agree on its shape.

import ActivityKit
import AppIntents
import Foundation
import CryptoKit
import MurmurKit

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
    var doing: String?
    var saying: CallCaption?
    var ask: LiveAsk?
    var asking: Bool?
    var delivery: WorkState.Delivery?
    var feedbackUntil: Date?
    var aliveUntil: Date?
    var answerUntil: Date?

    var expired: Bool {
      if let feedbackUntil { return feedbackUntil <= Date() }
      return answerUntil.map { $0 <= Date() } ?? false
    }
    var tag: String?
    var hermes: String?
    var rev: Int64?
    var q: String?
    var hidden: Bool?

    var offered: LiveAsk? {
      guard let rev, (1...9_007_199_254_740_991).contains(rev), tag != nil, hermes != nil,
        !expired, hidden != true, phase == .thinking, delivery == nil, let ask, ask.offersAnswers, ask.question == q else { return nil }
      return ask
    }
  }

  /// Who the call is with, fixed for the call: the agent's id, name, colour (an OKLCH hue) and the seed its Buddy grows from.
  var agent: String
  var name: String
  var hue: Double
  var seed: String
  var owner: String?
  var page: String?
  var start: Int64?
  var ownership: String?

  /// No name or address in a button. The same agent can call twice on one page.
  func target(_ activity: String) -> String {
    guard let owner, let page, let start else { return "" }
    let data = try? JSONEncoder().encode([activity, owner, page, String(start)])
    return Data(SHA256.hash(data: data ?? Data())).base64EncodedString()
  }
}

// ── What the person presses on it ────────────────────────────────────────────
// Live Activity intents run in the app, which tells the page (`murmur:call`); the page mutes or hangs up and says so,
// and the activity follows.

enum CallAction: String {
  case end, mute, unmute

  @MainActor static var pressed: ((CallAction, String) -> Void)?
}

struct EndCallIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "End call"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed
  @Parameter(title: "Card") var target: String

  init() {}
  init(_ target: String) { self.target = target }

  @MainActor
  func perform() async throws -> some IntentResult {
    CallAction.pressed?(.end, target)
    return .result()
  }
}

struct MuteCallIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Mute call"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .alwaysAllowed
  @Parameter(title: "Card") var target: String

  init() {}
  init(_ target: String) { self.target = target }

  @MainActor
  func perform() async throws -> some IntentResult {
    CallAction.pressed?(.mute, target)
    return .result()
  }
}

struct UnmuteCallIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Unmute"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  @Parameter(title: "Card") var target: String

  init() {}
  init(_ target: String) { self.target = target }

  @MainActor
  func perform() async throws -> some IntentResult {
    CallAction.pressed?(.unmute, target)
    return .result()
  }
}
