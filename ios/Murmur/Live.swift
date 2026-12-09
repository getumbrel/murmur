// A call in the Dynamic Island and on the Lock Screen (ios/MurmurLive draws it). The page says what the call is doing
// through the bridge (`call`, src/features/talk/native-call.ts) and the app keeps a Live Activity in step: started when the
// page first says there's a call (the app is on screen then, as iOS requires), changed with each change, and, once the
// page says it's over, left a few seconds saying "Call ended" before it goes. The app is awake through a call (its audio
// mode), so this needs no push and no server. What the person presses there comes back through App Intents
// (CallActivity.swift) and goes to the page as `murmur:call`.
//
// If Live Activities are off for Murmur in Settings, iOS says so and nothing here does anything.

import ActivityKit
import UIKit

@MainActor
final class Live {
  static let shared = Live()

  /// Said with `userInfo["action"]` when the person pressed Mute, Unmute or End: Murmur's page is told.
  static let pressed = Notification.Name("murmur.call.pressed")

  /// How long "Call ended" stays. (While developing, MURMUR_ENDED_FOR in the environment holds it longer, to look at.)
  private static let lingering: Duration = {
    #if DEBUG
      if let given = ProcessInfo.processInfo.environment["MURMUR_ENDED_FOR"].flatMap(Double.init) { return .seconds(given) }
    #endif
    return .seconds(4)
  }()
  /// How soon an activity counts as stale if the app stops keeping it (it was quit mid-call). The app looks in well before.
  private static let freshFor: TimeInterval = 5 * 60

  private var activity: Activity<CallAttributes>?
  private var state: CallAttributes.ContentState?
  private var keeping: Task<Void, Never>?
  private var leaving: Task<Void, Never>?
  private var task: UIBackgroundTaskIdentifier = .invalid

  /// At launch: the buttons are heard, and a call the app didn't see to its end (it was quit, or it crashed) leaves nothing behind.
  func start() {
    CallAction.pressed = { [weak self] action in self?.press(action) }
    for leftover in Activity<CallAttributes>.activities {
      Task { await leftover.end(nil, dismissalPolicy: .immediate) }
    }
  }

  // ── What the page says ────────────────────────────────────────────────────

  /// The bridge's `call(now)`: the call as the page knows it, or nothing when there's none.
  func page(_ now: Any?) {
    guard let now = now as? [String: Any], let call = Call(now) else { return over() }
    if call.state.phase == .ended { return over(at: Date()) }
    // A new call while the last one is still saying goodbye: that one goes now.
    if let activity, activity.attributes.agent != call.attributes.agent || leaving != nil {
      finish(activity, now: true)
    }
    if activity == nil { begin(call) } else { show(call.state) }
  }

  private func begin(_ call: Call) {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    do {
      activity = try Activity.request(attributes: call.attributes, content: content(call.state), pushType: nil)
      state = call.state
      keep()
    } catch {
      log.info("Call activity: iOS didn't start it (\(error.localizedDescription, privacy: .public))")
    }
  }

  private func show(_ next: CallAttributes.ContentState) {
    guard let activity, next != state else { return }
    state = next
    Task { await activity.update(content(next)) }
  }

  private func content(_ state: CallAttributes.ContentState) -> ActivityContent<CallAttributes.ContentState> {
    ActivityContent(state: state, staleDate: state.phase == .ended ? nil : Date().addingTimeInterval(Self.freshFor))
  }

  /// While the call is on, the activity is told every minute that it's still current (so it only goes stale if the app is
  /// gone), which also lets the time's width follow the call past ten minutes and an hour.
  private func keep() {
    keeping?.cancel()
    keeping = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(60))
        guard let self, let activity = self.activity, let state = self.state, state.phase != .ended, !Task.isCancelled else { return }
        await activity.update(self.content(state))
      }
    }
  }

  // ── Over ──────────────────────────────────────────────────────────────────

  /// The call is over: "Call ended" with the final time, then gone.
  private func over(at moment: Date = Date()) {
    guard let activity, var ended = state, leaving == nil else { return }
    keeping?.cancel()
    ended.phase = .ended
    ended.ended = ended.ended ?? moment
    state = ended
    // Off the screen the app may have only moments left once the call's audio stops: enough for these few seconds.
    if task == .invalid { task = UIApplication.shared.beginBackgroundTask { [weak self] in self?.letGo() } }
    leaving = Task { [weak self] in
      await activity.update(ActivityContent(state: ended, staleDate: nil))
      try? await Task.sleep(for: Self.lingering)
      guard let self, !Task.isCancelled else { return }
      self.finish(activity, now: false)
    }
  }

  private func finish(_ old: Activity<CallAttributes>, now: Bool) {
    if now { leaving?.cancel() }
    let last = state.map { ActivityContent(state: $0, staleDate: nil) }
    Task {
      await old.end(last, dismissalPolicy: .immediate)
      await MainActor.run { self.letGo() }
    }
    if activity?.id == old.id {
      activity = nil
      state = nil
      leaving = nil
      keeping?.cancel()
    }
  }

  private func letGo() {
    guard task != .invalid else { return }
    UIApplication.shared.endBackgroundTask(task)
    task = .invalid
  }

  // ── What the person presses ───────────────────────────────────────────────

  /// End is shown at once, before the page has hung up; Mute too. The page then says the same, and nothing changes.
  private func press(_ action: CallAction) {
    switch action {
    case .end:
      over()
    case .mute, .unmute:
      if var next = state, next.phase != .ended {
        next.muted = action == .mute
        show(next)
      }
    }
    NotificationCenter.default.post(name: Self.pressed, object: nil, userInfo: ["action": action.rawValue])
  }
}

/// The page's `call(now)`, checked: anything not in its shape is no call at all.
private struct Call {
  let attributes: CallAttributes
  let state: CallAttributes.ContentState

  init?(_ now: [String: Any]) {
    guard let agent = now["agent"] as? [String: Any], let id = agent["id"] as? String, let name = agent["name"] as? String,
      let hue = (agent["hue"] as? NSNumber)?.doubleValue, hue.isFinite, let seed = agent["seed"] as? String,
      let word = now["state"] as? String, let phase = CallAttributes.ContentState.Phase(rawValue: word),
      let since = (now["since"] as? NSNumber)?.doubleValue, since.isFinite, let muted = now["muted"] as? Bool
    else { return nil }
    // (An activity's whole description has to stay small: no agent's name or id is anywhere near this long.)
    attributes = CallAttributes(agent: String(id.prefix(200)), name: String(name.prefix(100)), hue: hue.truncatingRemainder(dividingBy: 360), seed: String(seed.prefix(200)))
    state = .init(phase: phase, since: Date(timeIntervalSince1970: since / 1000), muted: muted, ended: nil)
  }
}
