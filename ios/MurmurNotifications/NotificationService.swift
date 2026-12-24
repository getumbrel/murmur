// Murmur's notification extension: what the forwarder hands Apple is a
// generic line and Murmur's ciphertext. This opens the note with this device's
// keys (MurmurKit's Push.swift) and shows it in its own words, grouped by its
// chat, with where a tap goes. If anything is wrong, or time runs out, the
// generic line Apple was given stands. It never reaches the network and
// writes nothing.

import Foundation
import MurmurKit
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var deliver: ((UNNotificationContent) -> Void)?
  private var generic: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    lock.withLock {
      deliver = contentHandler
      generic = request.content
    }
    guard let subscriptions = Subscriptions.shared, let content = request.content.mutableCopy() as? UNMutableNotificationContent
    else { return finish(request.content) }
    guard let opened = Push.open(request.content.userInfo, in: subscriptions) else {
      // Sent to keys this phone no longer has: no news of anything here. iOS lets no extension keep it back, so it comes
      // without a sound or the screen lighting up, and the app sees to it that it's the last (Notifications.swift).
      if let known = subscriptions.all, case .stranger = Push.sender(of: Push.Shown(id: request.identifier, payload: request.content.userInfo), among: known) {
        content.sound = nil
        content.interruptionLevel = .passive
      }
      return finish(content)
    }
    let note = opened.note
    content.title = note.title
    content.body = note.body
    content.sound = UNNotificationSound(named: UNNotificationSoundName("murmur.caf"))
    if let tag = note.tag { content.threadIdentifier = tag }
    var place: [AnyHashable: Any] = ["k": opened.key, "murmur": opened.murmur]
    if let href = note.href { place["href"] = href }
    if let hermes = note.hermes { place["hermes"] = hermes }
    content.userInfo = place
    finish(content)
  }

  override func serviceExtensionTimeWillExpire() {
    let fallback = lock.withLock { generic }
    if let fallback { finish(fallback) }
  }

  private func finish(_ content: UNNotificationContent) {
    let handler: ((UNNotificationContent) -> Void)? = lock.withLock {
      let current = deliver
      deliver = nil
      return current
    }
    handler?(content)
  }
}
