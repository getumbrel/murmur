// An agent at work in the Dynamic Island and on the Lock Screen (ios/MurmurLive draws it; …/live/DESIGN.md, section B).
//
// The page says which chats have an agent working for the person right now (`working`, src/state/native-working.ts),
// whenever that changes. A turn that has been going for 8 seconds while the app is in front gets a Live Activity (iOS only
// lets an app start one while it's in front, and a quick reply never flashes one): the chat most recently started, two at
// most. While the app is in front the page's word keeps it right. Once the app is off the screen iOS suspends it, and only
// a push can change the activity: so as soon as an activity has its push token the app tells Murmur's server where it is
// (`POST /murmur/notifications/activities`, through the relay, `Relay.activity`), Murmur tells the forwarder one word when
// the agent asks or finishes, and Apple delivers that word as the activity's content state (`WorkState`). When the
// activity ends on the phone, for whatever reason, Murmur is told it's gone (`DELETE`).
//
// When the app comes back to the front, the page's next word is the truth: an activity for a chat no longer in it ends at
// once if the person is looking at that chat, and otherwise is left saying "done" for the quarter hour the design gives.
// A turn that ends while the app is in front, and was never away, ends its activity at once and leaves nothing (the person
// watched it finish). Every activity goes stale 15 minutes after the last thing the app told it, so one that hears nothing
// says "lost touch" rather than show what may be over. Leftovers from an app that was quit end at launch, as the call's do.
//
// Only in a build with a forwarder (the same `MurmurPushURL`/`MURMUR_PUSH` notifications use): without one, nothing could
// change the activity off the screen, so the bridge has no `working` and nothing here runs. If Live Activities are off for
// Murmur in Settings, iOS says so and nothing starts. Nothing of the person's (no title, no name) is ever logged.

import ActivityKit
import MurmurKit
import UIKit

@MainActor
final class Working {
  static let shared = Working()

  /// How long a turn has been going, with the app in front, before it gets an activity.
  static let startAfter: TimeInterval = 8
  /// How soon an activity counts as stale with nothing new: pushed forward with every local update.
  static let freshFor: TimeInterval = 15 * 60
  /// How long a finished one stays on the Lock Screen when the person didn't see it finish.
  static let doneFor: TimeInterval = 15 * 60
  /// At most this many at once.
  static let atMost = 2

  /// There's a forwarder for Murmur to reach an activity by: the bridge has `working`.
  var available: Bool { Notifier.shared.forwarder != nil }

  /// The path the page on screen is at (WebScreen keeps it), so a turn that ended under the person's eyes leaves nothing.
  var looking: String?

  /// Identifies one chat within a specific Murmur so multi-Murmur activities never collide.
  struct Key: Hashable {
    let serverId: String
    let href: String
  }

  /// One chat with an agent at work, as the page says it.
  struct Entry: Equatable {
    var tag: String
    var hermes: String?
    var name: String
    var hue: Double
    var seed: String
    var title: String
    var href: String
    var since: Date
    var state: WorkState.State
  }

  /// An activity the app started, and what it knows of it.
  private final class Kept {
    let serverId: String
    let activity: Activity<WorkAttributes>
    var entry: Entry
    /// It has been off the screen since it started: it's been seen in the island or on the Lock Screen.
    var away = false
    /// Most recent push token received from ActivityKit, kept so transient POST failures can retry.
    var latestToken: Data?
    /// Where Murmur reaches it, set only once Murmur accepted registration (200/201).
    var address: String?
    var watching: [Task<Void, Never>] = []
    /// Serializes ActivityKit `update`/`end` calls for this activity in FIFO order.
    private var tail: Task<Void, Never>?

    var key: Key { Key(serverId: serverId, href: entry.href) }

    init(_ activity: Activity<WorkAttributes>, _ entry: Entry, serverId: String) {
      self.serverId = serverId
      self.activity = activity
      self.entry = entry
    }

    func enqueue(_ work: @escaping @Sendable () async -> Void) {
      let previous = tail
      tail = Task {
        await previous?.value
        await work()
      }
    }
  }

  private var kept: [Key: Kept] = [:]
  private var latest: [Entry] = []
  private var latestServerId: String?
  /// Chats whose turn has had an activity, while the page still lists them: one ended by a push, or swiped away by the
  /// person, isn't started again for the same turn.
  private var started: Set<Key> = []
  /// The page has spoken since the app came to the front: before it has, what the app last heard may be out of date.
  private var heard = false
  private var waiting: Task<Void, Never>?
  private var keeping: Task<Void, Never>?
  /// Addresses of leftovers from an app that was quit, told gone once the page has loaded (and so the relay has its sign-in).
  private var leftovers: [(address: String, serverId: String?)] = []

  private var relay: Relay { AppModel.shared.relay }

  // ── Launch, front and back ────────────────────────────────────────────────

  /// At launch: an activity the app didn't see to its end (it was quit, or it crashed) leaves nothing behind.
  func start() {
    #if DEBUG
      DebugLive.watch()
    #endif
    let old = Activity<WorkAttributes>.activities
    if !old.isEmpty { log.info("Working: ending \(old.count, privacy: .public) left over from before") }
    for leftover in old {
      if let token = leftover.pushToken, let forwarder = Notifier.shared.forwarder {
        let serverId = leftover.attributes.murmurId.isEmpty ? nil : leftover.attributes.murmurId
        leftovers.append((address: LiveWork.address(forwarder: forwarder, token: token), serverId: serverId))
      }
      Task { await leftover.end(nil, dismissalPolicy: .immediate) }
    }
  }

  func foreground() {
    heard = false
    keep()
  }

  func background() {
    for each in kept.values { each.away = true }
    waiting?.cancel()
    waiting = nil
    keeping?.cancel()
    keeping = nil
  }

  /// A Murmur was forgotten: immediately end any activities belonging to it.
  func forget(_ serverId: String) {
    let matching = kept.values.filter { $0.serverId == serverId }
    for each in matching {
      for task in each.watching { task.cancel() }
      each.watching = []
      each.address = nil
      finish(each, watched: true)
    }
    started = started.filter { $0.serverId != serverId }
    leftovers.removeAll { $0.serverId == serverId }
    if latestServerId == serverId {
      latest = []
      latestServerId = nil
      waiting?.cancel()
      waiting = nil
    }
    if kept.isEmpty {
      keeping?.cancel()
      keeping = nil
    }
  }

  // ── What the page says ────────────────────────────────────────────────────

  /// The bridge's `working(now)`: every chat where an agent is at work for the person, or none.
  func page(_ now: Any?) {
    guard available, let serverId = relay.server?.id else { return }
    let back = !heard
    heard = true
    latestServerId = serverId
    latest = ((now as? [Any]) ?? []).prefix(16).compactMap { Self.entry($0) }
    if !leftovers.isEmpty {
      let matching = leftovers.filter { $0.serverId == nil || $0.serverId == serverId }
      if !matching.isEmpty {
        leftovers.removeAll { $0.serverId == nil || $0.serverId == serverId }
        Task {
          for item in matching {
            _ = await relay.activity("DELETE", address: item.address, for: item.serverId ?? serverId)
          }
        }
      }
    }
    reconcile(for: serverId)
    // Back in front: refresh active ones and retry any registration that failed earlier.
    if back, UIApplication.shared.applicationState == .active {
      for each in kept.values where each.serverId == serverId && each.activity.activityState == .active {
        show(each)
        if each.address == nil, let token = each.latestToken {
          Task { await self.tell(each, token: token) }
        }
      }
    }
  }

  private func reconcile(for serverId: String) {
    var now: [String: Entry] = [:]
    for entry in latest { now[entry.href] = entry }
    let front = UIApplication.shared.applicationState == .active
    for (key, each) in kept where key.serverId == serverId {
      if let entry = now[key.href], entry.title != each.entry.title, front {
        // Hermes names a chat a little after its first message, often after the activity began: an activity's title is
        // fixed, so while the app is in front (and nobody sees the island) it's started again under the chat's name.
        finish(each, watched: true)
        started.remove(key)
      } else if let entry = now[key.href] {
        if entry.state != each.entry.state {
          each.entry = entry
          show(each)
        }
      } else {
        // (Looking at the chat counts only with the app in front: off the screen the page still shows it, to nobody.)
        finish(each, watched: !each.away || (front && looking == key.href))
      }
    }
    // A chat the page no longer lists has finished its turn: its next one may have an activity of its own.
    started = started.filter { $0.serverId != serverId || now[$0.href] != nil }
    // Starting is for the app in front, once it has heard the page.
    guard heard, front else { return }
    let moment = Date()
    let due = latest.filter {
      let key = Key(serverId: serverId, href: $0.href)
      return kept[key] == nil && !started.contains(key) && moment.timeIntervalSince($0.since) >= Self.startAfter
    }
    for entry in due.sorted(by: { $0.since > $1.since }) {
      if kept.count >= Self.atMost {
        // The most recently started win: an older one makes room, never a newer.
        guard let oldest = kept.values.min(by: { $0.entry.since < $1.entry.since }), oldest.entry.since < entry.since else { break }
        finish(oldest, watched: true)
      }
      begin(entry, serverId: serverId)
    }
    wait(for: serverId)
  }

  /// Looks again when the next turn on the page reaches its 8 seconds.
  private func wait(for serverId: String) {
    waiting?.cancel()
    waiting = nil
    let moment = Date()
    let next = latest.filter {
      let key = Key(serverId: serverId, href: $0.href)
      return kept[key] == nil && !started.contains(key)
    }.map { $0.since.addingTimeInterval(Self.startAfter) }.filter { $0 > moment }.min()
    guard let next else { return }
    waiting = Task { [weak self] in
      try? await Task.sleep(for: .seconds(next.timeIntervalSince(moment) + 0.05))
      guard let self, !Task.isCancelled, self.latestServerId == serverId else { return }
      self.reconcile(for: serverId)
    }
  }

  // ── The activity ──────────────────────────────────────────────────────────

  private func content(_ state: WorkState.State) -> ActivityContent<WorkState> {
    ActivityContent(state: WorkState(state), staleDate: Date().addingTimeInterval(Self.freshFor))
  }

  private func begin(_ entry: Entry, serverId: String) {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    let key = Key(serverId: serverId, href: entry.href)
    let attributes = WorkAttributes(
      name: entry.name, hue: entry.hue, seed: entry.seed, title: entry.title,
      href: entry.href, since: entry.since, murmurId: serverId)
    do {
      let activity = try Activity.request(attributes: attributes, content: content(entry.state), pushType: .token)
      started.insert(key)
      let each = Kept(activity, entry, serverId: serverId)
      kept[key] = each
      each.watching = [
        Task { [weak self] in
          for await token in activity.pushTokenUpdates { await self?.tell(each, token: token) }
        },
        Task { [weak self] in
          for await state in activity.activityStateUpdates where state == .ended || state == .dismissed {
            self?.gone(each)
            return
          }
        },
      ]
      keep()
      log.info("Working: an activity started")
    } catch {
      log.info("Working: iOS didn't start an activity (\(error.localizedDescription, privacy: .public))")
    }
  }

  private func show(_ each: Kept) {
    let next = content(each.entry.state)
    let activity = each.activity
    each.enqueue { await activity.update(next) }
  }

  /// The turn is over, or makes room. Watched (the app never left, or the person is looking at the chat): gone at once.
  /// Otherwise it stays on the Lock Screen saying "done" for a quarter of an hour, as a push's "done" would leave it.
  private func finish(_ each: Kept, watched: Bool) {
    if kept[each.key] === each { kept[each.key] = nil }
    if kept.isEmpty {
      keeping?.cancel()
      keeping = nil
    }
    let done = ActivityContent(state: WorkState(.done), staleDate: nil)
    let policy: ActivityUIDismissalPolicy = watched ? .immediate : .after(Date().addingTimeInterval(Self.doneFor))
    let activity = each.activity
    each.enqueue { await activity.end(done, dismissalPolicy: policy) }
  }

  /// It ended on the phone, whatever ended it (the app, a push's "done", the person swiping it away): Murmur is told.
  private func gone(_ each: Kept) {
    if kept[each.key] === each { kept[each.key] = nil }
    for task in each.watching { task.cancel() }
    each.watching = []
    if kept.isEmpty {
      keeping?.cancel()
      keeping = nil
    }
    guard let address = each.address else { return }
    each.address = nil
    let serverId = each.serverId
    Task {
      let status = await relay.activity("DELETE", address: address, for: serverId)
      log.info("Working: told Murmur an activity is gone (\(status.map(String.init) ?? "unreachable", privacy: .public))")
    }
  }

  /// The activity's push token, new or changed: Murmur is told where it is now (and that the old address is gone).
  private func tell(_ each: Kept, token: Data) async {
    each.latestToken = token
    // (A token that arrives after its activity was already ended, say restarted under the chat's name, is nobody's.)
    guard let forwarder = Notifier.shared.forwarder, kept[each.key] === each, each.activity.activityState == .active else { return }
    let address = LiveWork.address(forwarder: forwarder, token: token)
    guard address != each.address else { return }
    let old = each.address
    let serverId = each.serverId
    let status = await relay.activity("POST", address: address, tag: each.entry.tag, hermes: each.entry.hermes, for: serverId)
    log.info("Working: told Murmur where an activity is (\(status.map(String.init) ?? "unreachable", privacy: .public))")
    guard status == 200 || status == 201 else { return }
    if let old, old != address {
      _ = await relay.activity("DELETE", address: old, for: serverId)
    }
    // Ended while Murmur was being told: it's told the address is gone, too.
    if kept[each.key] !== each || each.activity.activityState != .active {
      _ = await relay.activity("DELETE", address: address, for: serverId)
      return
    }
    each.address = address
  }

  /// While the app is in front, every minute each activity is told it's still current (it only goes stale if nothing
  /// is told it), and unregistered tokens retry cleanly.
  private func keep() {
    keeping?.cancel()
    keeping = nil
    guard !kept.isEmpty else { return }
    keeping = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(for: .seconds(60))
        guard let self, !Task.isCancelled else { return }
        if self.kept.isEmpty {
          self.keeping = nil
          return
        }
        guard self.heard, UIApplication.shared.applicationState == .active else { continue }
        for each in self.kept.values where each.activity.activityState == .active {
          self.show(each)
          if each.address == nil, let token = each.latestToken {
            Task { await self.tell(each, token: token) }
          }
        }
      }
    }
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  /// One of the page's entries, checked: anything not in its shape is left out.
  static func entry(_ value: Any) -> Entry? {
    guard let item = value as? [String: Any], let tag = item["tag"] as? String, tag.hasPrefix("murmur:chat:"), tag.count <= 512,
      let agent = item["agent"] as? [String: Any], let name = agent["name"] as? String, !name.isEmpty,
      let hue = (agent["hue"] as? NSNumber)?.doubleValue, hue.isFinite, let seed = agent["seed"] as? String,
      let title = item["title"] as? String, let href = item["href"] as? String, href.hasPrefix("/chat/"), Push.place(href) == href,
      let since = (item["since"] as? NSNumber)?.doubleValue, since.isFinite, since > 0,
      let word = item["state"] as? String, let state = WorkState.State(rawValue: word), state != .done
    else { return nil }
    let hermes = (item["hermes"] as? String).flatMap { $0.isEmpty || $0.count > 64 ? nil : $0 }
    // (An activity's whole description has to stay small: no name or title is anywhere near this long.)
    return Entry(
      tag: tag, hermes: hermes, name: String(name.prefix(100)), hue: hue.truncatingRemainder(dividingBy: 360), seed: String(seed.prefix(200)),
      title: String(title.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200)), href: href,
      since: min(Date(timeIntervalSince1970: since / 1000), Date()), state: state)
  }

  /// A tap on an activity (`murmur://open?to=<the chat's path>&in=<murmur id>`, WorkAttributes.link):
  /// the place in Murmur it opens and the Murmur id (when present).
  static func destination(for url: URL) -> (place: String, murmurId: String?)? {
    guard url.scheme?.lowercased() == "murmur", url.host?.lowercased() == "open",
      let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
      let to = items.first(where: { $0.name == "to" })?.value,
      let place = Push.place(to)
    else { return nil }
    let murmurId = items.first(where: { $0.name == "in" })?.value.flatMap { $0.isEmpty ? nil : $0 }
    return (place, murmurId)
  }
}

#if DEBUG
  /// While developing: `notifyutil -p com.umbrel.murmur.debug.live` in the Simulator applies the Live Activity update in
  /// tmp/live.json in the app's folder (`{"href": "<a chat's path>"?, "payload": <what Apple would deliver>}`) to that
  /// chat's activity (or the newest), decoded exactly as iOS decodes a push (`LiveUpdate`), and writes what it did to
  /// tmp/live.out. The Simulator can't be sent a Live Activity push, so this is how its pushed states are seen there.
  @MainActor
  enum DebugLive {
    static func watch() {
      CFNotificationCenterAddObserver(
        CFNotificationCenterGetDarwinNotifyCenter(), nil,
        { _, _, _, _, _ in Task { @MainActor in await DebugLive.run() } },
        "com.umbrel.murmur.debug.live" as CFString, nil, .deliverImmediately)
    }

    private static func run() async {
      let folder = FileManager.default.temporaryDirectory
      let say = { (text: String) in _ = try? text.write(to: folder.appendingPathComponent("live.out"), atomically: true, encoding: .utf8) }
      guard let data = try? Data(contentsOf: folder.appendingPathComponent("live.json")),
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let payload = json["payload"],
        let raw = try? JSONSerialization.data(withJSONObject: payload), let update = LiveUpdate(payload: raw)
      else {
        say("not an update")
        return
      }
      let all = Activity<WorkAttributes>.activities
      guard let activity = (json["href"] as? String).flatMap({ href in all.first { $0.attributes.href == href } }) ?? all.last else {
        say("no activity")
        return
      }
      switch update.event {
      case .update:
        await activity.update(ActivityContent(state: update.content, staleDate: update.staleDate))
      case .end:
        await activity.end(ActivityContent(state: update.content, staleDate: nil), dismissalPolicy: update.dismissalDate.map { .after($0) } ?? .default)
      }
      say("\(update.event.rawValue) \(update.content.state.rawValue) stale \(update.staleDate.map { "\($0)" } ?? "none") dismissal \(update.dismissalDate.map { "\($0)" } ?? "none")")
    }
  }
#endif
