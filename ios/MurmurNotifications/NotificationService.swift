// Murmur's notification extension: what the forwarder hands Apple is a
// generic line and Murmur's ciphertext. This opens the note with this device's
// keys (MurmurKit's Push.swift) and shows it in its own words, grouped by its
// chat, with where a tap goes. If anything is wrong, or time runs out, the
// generic line Apple was given stands. It never reaches the network and
// writes nothing.

import MurmurKit
import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
  private var deliver: ((UNNotificationContent) -> Void)?
  private var generic: UNNotificationContent?

  override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
    deliver = contentHandler
    generic = request.content
    guard let subscriptions = Subscriptions.shared, let note = Push.note(request.content.userInfo, in: subscriptions),
      let content = request.content.mutableCopy() as? UNMutableNotificationContent
    else { return finish(request.content) }
    content.title = note.title
    content.body = note.body
    if let tag = note.tag { content.threadIdentifier = tag }
    var place: [AnyHashable: Any] = [:]
    if let href = note.href { place["href"] = href }
    if let hermes = note.hermes { place["hermes"] = hermes }
    content.userInfo = place
    finish(content)
  }

  override func serviceExtensionTimeWillExpire() {
    if let generic { finish(generic) }
  }

  private func finish(_ content: UNNotificationContent) {
    deliver?(content)
    deliver = nil
  }
}
