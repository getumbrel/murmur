// The taps Murmur's page asks for through the bridge's `haptic` (src/lib/haptics.ts says what each kind means, and when
// the page asks). The generators live as long as the app, and are kept prepared, so the first tap after a while
// isn't late: preparing wakes the Taptic Engine for a few seconds, and each one is prepared again after it plays.
// A kind this build doesn't know plays a light tap, as every build before the kinds did.

import AVFoundation
import UIKit

@MainActor
final class Haptics {
  static let shared = Haptics()

  private let light = UIImpactFeedbackGenerator(style: .light)
  private let soft = UIImpactFeedbackGenerator(style: .soft)
  private let medium = UIImpactFeedbackGenerator(style: .medium)
  private let selection = UISelectionFeedbackGenerator()
  private let notification = UINotificationFeedbackGenerator()

  private var interruption: NSObjectProtocol?

  private init() {
    // A call has the microphone open, and iOS holds haptics back while an app records unless it's told otherwise:
    // the call picking up, the agent asking, mute, are all felt mid-call.
    allowDuringRecording()
    interruption = NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
      guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
        AVAudioSession.InterruptionType(rawValue: raw) == .ended
      else { return }
      MainActor.assumeIsolated { self?.allowDuringRecording() }
    }
    prepare()
  }

  /// Re-asserts that haptics stay enabled while the microphone records (WebKit can reconfigure the audio session).
  func allowDuringRecording() {
    let session = AVAudioSession.sharedInstance()
    guard !session.allowHapticsAndSystemSoundsDuringRecording else { return }
    try? session.setAllowHapticsAndSystemSoundsDuringRecording(true)
  }

  /// Wakes the engine for whatever the page asks next. Cheap: the system lets it idle again after a few seconds.
  func prepare() {
    light.prepare()
    selection.prepare()
  }

  func play(_ kind: String) {
    // Only for the page in front of the person: a page still running with the app gone to the background is felt by nobody.
    guard UIApplication.shared.applicationState == .active else { return }
    if AppModel.shared.listeningIn { allowDuringRecording() }
    switch kind {
    case "select":
      selection.selectionChanged()
      selection.prepare()
    case "soft":
      soft.impactOccurred()
      soft.prepare()
    case "medium":
      medium.impactOccurred()
      medium.prepare()
    case "success":
      notification.notificationOccurred(.success)
      notification.prepare()
    case "warning":
      notification.notificationOccurred(.warning)
      notification.prepare()
    default:
      light.impactOccurred()
      light.prepare()
    }
    #if DEBUG
      // (While developing: each tap in the log, to prove the page asked for it, since a simulator can't play one.)
      log.debug("Haptic: \(kind, privacy: .public)")
    #endif
  }
}
