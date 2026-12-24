// Notifications with the app closed (docs/IOS.md; MurmurKit's Push.swift).
//
// The app signs up for Murmur's notifications the way a browser does, with
// keys of its own for each Murmur and a push address at a forwarder that hands
// Murmur's ciphertext to Apple. The page does the signing up, through the
// bridge's `notifications`, exactly as it does with a browser's subscription.
// The app's notification extension (ios/MurmurNotifications) opens each note
// and shows it in Murmur's own words; a tap opens the app where the note says.
//
// A build with no forwarder has none of this: it asks for nothing, and the
// page sees no `notifications` on the bridge.

import MurmurKit
import UIKit
import UserNotifications

@MainActor
final class Notifier: NSObject {
  static let shared = Notifier()

  /// Said whenever what the device says about notifications may have changed: the page is told (`murmur:notifications`).
  static let changed = Notification.Name("murmur.notifications.changed")

  /// The forwarder this build signs up at, from Info.plist's `MurmurPushURL` or, while developing,
  /// the `MURMUR_PUSH` environment variable. Murmur's server only sends to an https address.
  let forwarder: String? = {
    var address = Bundle.main.object(forInfoDictionaryKey: "MurmurPushURL") as? String ?? ""
    #if DEBUG
      if let given = ProcessInfo.processInfo.environment["MURMUR_PUSH"] { address = given }
    #endif
    while address.hasSuffix("/") { address.removeLast() }
    guard let url = URL(string: address), url.scheme == "https", url.host != nil, url.query == nil else { return nil }
    return address
  }()

  /// Where this device's keys are kept: the app group's folder, which the extension reads too.
  private let subscriptions = Subscriptions.shared

  /// There's a forwarder, and somewhere the extension can read the keys: the bridge has `notifications`.
  var available: Bool { forwarder != nil && subscriptions != nil }

  /// The device's own address at Apple, as hex, once iOS has given it.
  private var token: String?
  private var registering = false
  /// Continuations waiting for the APNs token to arrive (woken immediately by `registered(_:)` / `failed(_:)`).
  private var tokenWaiters: [UUID: CheckedContinuation<String?, Never>] = [:]
  /// The system's question, while it's up.
  private var asking: Task<UNAuthorizationStatus, Never>?
  private var waiting = false

  /// Gates only the automatic prompt (`askOnce`). Never blocks explicit user-initiated `request()` while status is `.notDetermined`.
  private var asked: Bool {
    get { UserDefaults.standard.bool(forKey: "notifications.asked") }
    set { UserDefaults.standard.set(newValue, forKey: "notifications.asked") }
  }

  private var center: UNUserNotificationCenter { .current() }

  // ── Starting ──────────────────────────────────────────────────────────────

  /// At launch: told of a tap even when it's what launched the app, and signed up at Apple again (iOS answers at once).
  func start() {
    center.delegate = self
    if forwarder != nil, subscriptions == nil { log.error("Notifications: no app group folder, so the extension couldn't read the keys") }
    guard available else { return }
    Task {
      if Self.allowed(await center.notificationSettings().authorizationStatus) { register() }
    }
  }

  private static func allowed(_ status: UNAuthorizationStatus) -> Bool {
    status == .authorized || status == .provisional || status == .ephemeral
  }

  private static func permission(_ status: UNAuthorizationStatus) -> String {
    switch status {
    case .notDetermined: "default"
    case .denied: "denied"
    default: "granted"
    }
  }

  // ── Asking, once Murmur is on the screen ──────────────────────────────────
  //
  // Asked once automatically, and only with Murmur itself on the screen: when its page says it has settled (the bridge's
  // `settled`: its own screens are up, not its loading mark, not its welcome). Someone who never reaches a Murmur is
  // never asked; there'd be nothing to tell them. A Murmur from before the app (its page never says `whole`) is asked a
  // while after its page has drawn instead. Never two questions at once, and never over Murmur's greeting and first-run steps (a path under
  // /welcome): once the page has left them.

  /// How long after an older Murmur's page has drawn it's asked, for want of its saying it has settled.
  private static let unsaid: Duration = .seconds(8)

  /// Murmur's page has drawn. If it never says it has settled (an older Murmur), the question comes a while after.
  func drew(_ kind: Page.Kind) {
    guard case .murmur = kind else { return }
    later()
  }

  /// Murmur's page says it has settled: Murmur itself is on the screen. The moment to ask.
  func settled() {
    log.debug("Notifications: Murmur's page has settled")
    said = true
    waitingOut?.cancel()
    waitingOut = nil
    askOnce()
  }

  /// The question a while from now, for a page that hasn't said it has settled. Under /welcome then, a while after it leaves.
  private var waitingOut: Task<Void, Never>?
  private var overdue = false
  /// Murmur's page has said it has settled, or knows this app (it said `whole`) and so will: nothing is asked for want
  /// of it, however long its loading mark is up. Only a Murmur from before the app is asked a while after it has drawn.
  private var said = false

  /// Murmur's page knows this app (the bridge's `whole`): it will say when it has settled.
  func knows() {
    said = true
    waitingOut?.cancel()
    waitingOut = nil
  }

  private func later() {
    // (From the first time it's said: the page is said to have drawn again a few seconds in.)
    guard waitingOut == nil, !said else { return }
    waitingOut = Task {
      try? await Task.sleep(for: Self.unsaid)
      guard !Task.isCancelled, !said else { return }
      waitingOut = nil
      guard available, !asked else { return }
      if holding {
        overdue = true
      } else {
        log.debug("Notifications: Murmur's page never said it settled")
        askOnce()
      }
    }
  }

  /// Murmur's pages that are at a path under /welcome (its greeting and first-run steps): no moment for the question.
  /// It waits while any is, and is put once they've left.
  private var holders: Set<ObjectIdentifier> = []
  /// The question was due while it waited.
  private var owed = false
  private var holding: Bool { !holders.isEmpty }

  /// Murmur's page (`holder`, its window) is at a path under /welcome, or no longer is.
  func hold(_ on: Bool, for holder: AnyObject) {
    let was = holding
    if on { holders.insert(ObjectIdentifier(holder)) } else { holders.remove(ObjectIdentifier(holder)) }
    guard was != holding else { return }
    guard !holding else { return log.debug("Notifications: waiting while Murmur's page is at /welcome") }
    log.debug("Notifications: Murmur's page has left /welcome")
    if owed {
      askOnce()
    } else if overdue {
      overdue = false
      later()
    }
  }

  private func askOnce() {
    guard available, !asked, !waiting else { return }
    guard !holding else {
      owed = true
      return
    }
    owed = false
    waiting = true
    Task {
      // iOS's own question takes the app out of the front while it's up: the next one waits until it's back, and a moment more.
      repeat {
        while UIApplication.shared.applicationState != .active {
          log.debug("Notifications: waiting for the app to be in front")
          _ = await NotificationCenter.default.notifications(named: UIApplication.didBecomeActiveNotification).first { _ in true }
        }
        try? await Task.sleep(nanoseconds: 600_000_000)
      } while UIApplication.shared.applicationState != .active
      waiting = false
      guard !asked else { return }
      // Murmur's page went on to its greeting meanwhile: after that.
      guard !holding else {
        owed = true
        return
      }
      _ = await request()
    }
  }

  /// Puts the system's question if it hasn't been determined yet, and says what the device says now.
  private func request() async -> UNAuthorizationStatus {
    if let asking { return await asking.value }
    log.debug("Notifications: asking iOS where things stand")
    let status = await center.notificationSettings().authorizationStatus
    log.debug("Notifications: iOS says \(Self.permission(status), privacy: .public)")
    guard status == .notDetermined else {
      asked = true
      return status
    }
    let task = Task { () -> UNAuthorizationStatus in
      log.info("Notifications: asking")
      _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
      return await center.notificationSettings().authorizationStatus
    }
    asking = task
    let answer = await task.value
    asking = nil
    if answer != .notDetermined { asked = true }
    log.info("Notifications: \(Self.permission(answer), privacy: .public)")
    if Self.allowed(answer) { register() }
    NotificationCenter.default.post(name: Self.changed, object: nil)
    return answer
  }

  // ── Apple's address for this device ──────────────────────────────────────

  private func register() {
    guard !registering, token == nil else { return }
    registering = true
    UIApplication.shared.registerForRemoteNotifications()
  }

  func registered(_ deviceToken: Data) {
    registering = false
    let next = deviceToken.map { String(format: "%02x", $0) }.joined()
    let didChange = token != next
    token = next
    log.info("Notifications: registered with Apple")
    wakeTokenWaiters(with: next)
    if didChange { NotificationCenter.default.post(name: Self.changed, object: nil) }
  }

  func failed(_ error: Error) {
    registering = false
    log.error("Notifications: couldn't register with Apple (\(error.localizedDescription, privacy: .public))")
    #if DEBUG
      // Only synthesize a Simulator token when an explicit dev forwarder (MURMUR_PUSH) is configured so dev Simulators
      // never send fake tokens to the production forwarder.
      if ProcessInfo.processInfo.environment["MURMUR_PUSH"] != nil {
        let made = ProcessInfo.processInfo.environment["MURMUR_PUSH_TOKEN"] ?? String(repeating: "5e", count: 32)
        if made.count >= 64, made.count <= 200, made.allSatisfy(\.isHexDigit) { token = made.lowercased() }
      }
    #endif
    wakeTokenWaiters(with: token)
  }

  /// The device's address, waiting up to 5 seconds for iOS to deliver it via `registered(_:)` / `failed(_:)`.
  private func deviceToken() async -> String? {
    if let token { return token }
    register()
    if let token { return token }
    let id = UUID()
    return await withTaskCancellationHandler {
      await withCheckedContinuation { (continuation: CheckedContinuation<String?, Never>) in
        if let token {
          continuation.resume(returning: token)
          return
        }
        if Task.isCancelled {
          continuation.resume(returning: nil)
          return
        }
        tokenWaiters[id] = continuation
        Task { @MainActor [weak self] in
          try? await Task.sleep(for: .seconds(5))
          self?.finishTokenWaiter(id, returning: self?.token)
        }
      }
    } onCancel: {
      Task { @MainActor [weak self] in
        self?.finishTokenWaiter(id, returning: nil)
      }
    }
  }

  private func finishTokenWaiter(_ id: UUID, returning value: String?) {
    guard let waiter = tokenWaiters.removeValue(forKey: id) else { return }
    waiter.resume(returning: value)
  }

  private func wakeTokenWaiters(with value: String?) {
    let waiters = tokenWaiters
    tokenWaiters.removeAll()
    for waiter in waiters.values { waiter.resume(returning: value) }
  }

  // ── The page's side (the bridge's `notifications`) ───────────────────────

  /// One of the three calls, from Murmur's own page; its answer is what the page's promise resolves to.
  func answer(_ call: String, key: String?, for murmur: String) async -> Any {
    guard available, let forwarder, let subscriptions else { return NSNull() }
    switch call {
    case "permission":
      return Self.permission(await center.notificationSettings().authorizationStatus)
    case "request":
      return Self.permission(await request())
    case "subscribe":
      // Murmur's push key, as GET /murmur/notifications says it: an uncompressed P-256 point (0x04 || X || Y).
      guard let key, let point = Data(base64url: key), point.count == 65, point.first == 4,
        Self.allowed(await center.notificationSettings().authorizationStatus), let token = await deviceToken()
      else { return NSNull() }
      guard let (id, subscription) = subscriptions.subscription(murmur: murmur, key: key),
        let p256dh = subscription.p256dh
      else { return NSNull() }
      return ["endpoint": "\(forwarder)/apns/\(token)/\(id)", "keys": ["p256dh": p256dh, "auth": subscription.auth]] as [String: Any]
    default:
      return NSNull()
    }
  }

  // ── Notes that are done with ──────────────────────────────────────────────
  //
  // A note is for someone who isn't in Murmur. Once they are, what it says is there to be read, so it goes from the Lock
  // Screen and Notification Center by itself, as a messenger's do. One that comes while they're in Murmur slides down and
  // is gone (willPresent, below): its chat is marked as new there, and so is the way back to it.

  /// Murmur is open, in front of the person: the notes it sent go (`Push.opening` has which).
  func caughtUp() {
    guard let subscriptions else { return }
    Task {
      let shown = await center.deliveredNotifications().map { Push.Shown(id: $0.request.identifier, payload: $0.request.content.userInfo) }
      // (With no way out at all, the words on a note may be the only ones this phone has: they stay until it's back.)
      let relay = AppModel.shared.relay
      guard !shown.isEmpty, UIApplication.shared.applicationState == .active, relay.online, let known = subscriptions.all else { return }
      let (done, strangers) = Push.opening(relay.server?.id, shown: shown, known: known)
      log.debug("Notifications: Murmur is open, so \(done.count, privacy: .public) of \(shown.count, privacy: .public) go")
      center.removeDeliveredNotifications(withIdentifiers: done)
      leave(strangers)
    }
  }

  /// A Murmur forgotten: what it sends from now on can't be opened here, so the address it sends to is left too.
  func forget(_ murmur: String) {
    leave(subscriptions?.forget(murmur: murmur) ?? [])
  }

  /// Tells the forwarder this phone no longer has these keys (`DELETE /apns/<device token>/<key id>`, push/README.md). It
  /// turns away what's still sent to them, and the Murmur sending it forgets the phone. Not waited on: if it isn't heard,
  /// the next note that gets through has it said again.
  private func leave(_ keys: [String]) {
    guard let forwarder, !keys.isEmpty else { return }
    Task {
      guard let token = await deviceToken() else { return }
      let session = URLSession(configuration: .ephemeral)
      defer { session.finishTasksAndInvalidate() }
      for key in keys {
        guard let address = URL(string: "\(forwarder)/apns/\(token)/\(key)") else { continue }
        var request = URLRequest(url: address)
        request.httpMethod = "DELETE"
        let status = ((try? await session.data(for: request))?.1 as? HTTPURLResponse)?.statusCode
        log.info("Notifications: left an address this phone has no keys for (\(status ?? 0, privacy: .public))")
      }
    }
  }

  /// What a note that comes with the app in front does. It still shows, quietly: Murmur's server already holds back the
  /// ones about what the person is looking at, so this is another chat's, and they're here to see it slide down. No sound,
  /// and so no buzz. Notification Center keeps only another Murmur's, which isn't the one they're in.
  private func arriving(_ note: Push.Shown) -> UNNotificationPresentationOptions {
    guard let known = subscriptions?.all else { return .banner }
    switch Push.sender(of: note, among: known) {
    case .murmur(let id): return id == AppModel.shared.relay.server?.id ? .banner : [.banner, .list]
    case .stranger(let key):
      leave([key])
      return []
    case .unknown: return .banner
    }
  }
}

extension Notifier: UNUserNotificationCenterDelegate {
  /// A note with the app in front (`arriving`).
  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    let content = notification.request.content
    #if DEBUG
      // Whether the extension had it: its title is the note's, not the forwarder's.
      log.debug("Notifications: showing \"\(content.title, privacy: .public)\" (thread \(content.threadIdentifier, privacy: .public))")
      // Not opened (a push from `simctl push` never reaches the extension): the extension's own way of opening it, here.
      if content.userInfo["m"] != nil, let subscriptions = Subscriptions.shared {
        let note = Push.open(content.userInfo, in: subscriptions)?.note
        let place = Push.place(note?.href, hermes: note?.hermes) ?? "/"
        log.debug("Notifications: the extension would show \"\(note?.title ?? "(couldn't open it)", privacy: .public)\": \"\(note?.body ?? "", privacy: .public)\", thread \(note?.tag ?? "", privacy: .public), opening \(place, privacy: .public)")
      }
    #endif
    return await arriving(Push.Shown(id: notification.request.identifier, payload: content.userInfo))
  }

  /// A tap: the app opens where the note says, or at Murmur's home, in the Murmur that sent it (the note says which of
  /// this device's it was for). The extension put the place and Murmur id in; if it couldn't open the note, the app tries once more here.
  ///
  /// Not the `async` form: that one tells iOS it's done from a background thread, and iOS, which then takes its
  /// picture of the app, stops the app for it. Done is said on the main thread.
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping @Sendable () -> Void
  ) {
    let payload = response.notification.request.content.userInfo
    let opened: Push.Opened? = payload["href"] == nil ? Subscriptions.shared.flatMap { Push.open(payload, in: $0) } : nil
    let href = (payload["href"] as? String) ?? opened?.note.href
    let hermes = (payload["hermes"] as? String) ?? opened?.note.hermes
    let place = Push.place(href, hermes: hermes) ?? "/"
    let from =
      (payload["murmur"] as? String)
      ?? opened?.murmur
      ?? (payload["k"] as? String).flatMap { Subscriptions.shared?.subscription($0)?.murmur }
    Task { @MainActor in
      AppModel.shared.open(place, in: from)
      done()
    }
  }
}
