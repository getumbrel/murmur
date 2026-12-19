import AppIntents

struct CallMyAgent: AppIntent {
  static let title: LocalizedStringResource = "Call my agent"
  static let description = IntentDescription("Talk to your main agent in Murmur.")
  static let authenticationPolicy: IntentAuthenticationPolicy = .requiresLocalDeviceAuthentication
  static let openAppWhenRun = true
  @available(iOS 26.0, *)
  static var supportedModes: IntentModes { .foreground }

  @MainActor
  func perform() async throws -> some IntentResult {
    AppModel.shared.callAgent()
    return .result()
  }
}

struct MurmurShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: CallMyAgent(),
      phrases: [
        "Call my agent in \(.applicationName)",
        "Talk to my agent in \(.applicationName)",
        "Call my \(.applicationName) agent",
      ],
      shortTitle: "Call my agent",
      systemImageName: "phone.fill"
    )
  }
}
