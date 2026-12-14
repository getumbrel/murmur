// ActivityKit runs this in the app even when it must first wake it up. Carry only a reference to
// what the person saw. The app checks it against the current activity after authentication.

import ActivityKit
import AppIntents
import MurmurKit
import UIKit

struct AnswerIntent: LiveActivityIntent {
  static let title: LocalizedStringResource = "Answer in Murmur"
  static let isDiscoverable = false
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  @MainActor static var pressed: ((String, LivePress, String) async -> Void)?

  @Parameter(title: "Card") var activity: String
  @Parameter(title: "Action") var action: String
  @Parameter(title: "Request") var receipt: String

  init() {}

  init(_ press: LivePress, activity: String, receipt: String) {
    self.activity = activity
    self.action = press.rawValue
    self.receipt = receipt
  }

  @MainActor
  func perform() async throws -> some IntentResult {
    if let press = LivePress(rawValue: action) {
      await Self.pressed?(activity, press, receipt)
    }
    return .result()
  }
}

extension AlertConfiguration {
  static var asking: Self {
    .init(title: "Murmur", body: "Asking first", sound: .default)
  }
}

// Minimum width of the whole row. The two island regions test this same width
// against their own proposal. The app can also rule out an alert for a long request.
struct CommandFit {
  let name: String
  let words: String
  let call: Bool
  let expanded: Bool

  var width: CGFloat {
    let headline = call ? name : name + " is asking first"
    let face = UIFont.systemFont(ofSize: expanded ? 15 : 17, weight: .semibold)
    let title = (headline as NSString).size(withAttributes: [.font: face]).width
    let mono = UIFont.monospacedSystemFont(ofSize: expanded ? 13 : 14, weight: .regular)
    let required = LiveAsk.commandLines(words).map { ($0 as NSString).size(withAttributes: [.font: mono]).width }.max() ?? 0
    let beside: CGFloat = call ? 44 + 8 + 8 + 96 : 46 + 9
    let clock: CGFloat = call ? 53 : 0
    return beside + ceil(max(title + clock, required)) + 2
  }
}
