// Work on this phone. The page starts a turn. Its card then has one reader for the page,
// pushes and replies, and one queue for writing to ActivityKit. Nothing private goes in the log.

import ActivityKit
import CryptoKit
import MurmurKit
import UIKit
import WebKit

@MainActor
final class Working {
  static let shared = Working()
  var available: Bool { Notifier.shared.forwarder != nil }
  var looking: String?
  private var relay: Relay { AppModel.shared.relay }
  private var defaults: UserDefaults { .standard }

  struct Owner {
    let id: String
    let generation: UUID
    let stamp: String
    let servers: [String]
    let cookie: String
  }

  private struct Key: Hashable {
    let id: String
    let href: String
  }

  private struct Entry: Equatable {
    let key: Key
    let tag: String
    let hermes: String
    let agent: String
    let name: String
    let hue: Double
    let seed: String
    let title: String
    let since: Date
    var state: WorkState
  }

  private final class Kept {
    let owner: Owner
    let activity: Activity<WorkAttributes>
    let entry: Entry
    /// Found at launch, from an earlier one: Murmur has its address already.
    let adopted: Bool
    /// The page that tells of it. Any other was opened since, and can't say when the work began.
    var page: String?
    var reader: LiveSelection
    var tasks: [Task<Void, Never>] = []
    var tail: Task<Void, Never>?
    var revision = 0
    var desired: String?
    var addresses = Set<String>()
    var registered: String?
    var registering = false
    var confirmed = false
    var reading: Task<Void, Never>?
    var expiry: Task<Void, Never>?
    var published: WorkState?
    // An intent can arrive just after adoption put up the plain version.
    var restored: WorkState?
    var sending: LivePermit?

    init(_ activity: Activity<WorkAttributes>, _ entry: Entry, owner: Owner, adopted: Bool) {
      self.owner = owner
      self.activity = activity
      self.entry = entry
      self.adopted = adopted
      reader = LiveSelection(entry.state)
    }
  }

  /// Murmur isn't in front of the person, so work that finishes is news to them: its card says "Done" for a while.
  private var away: Bool { UIApplication.shared.applicationState != .active }

  private var kept: [Key: Kept] = [:]
  private var started: [Key: Date] = [:]
  private var latest: [String: [Key: Entry]] = [:]
  private var retired: [Key: Set<Date>] = [:]
  // A page opened with work already under way can only say when it first saw it. That time, and when the work really began.
  private var began: [Key: (seen: Date, at: Date)] = [:]
  private var telling: String?
  // A link can change between turns. Order by the destination Murmur numbers.
  private struct Destination: Hashable {
    let id: String
    let hermes: String
    let tag: String
  }

  private var newest: [Destination: Int64] = [:]

  private func route(_ entry: Entry) -> Destination {
    Destination(id: entry.key.id, hermes: entry.hermes, tag: entry.tag)
  }

  private func remember(_ rev: Int64?, for destination: Destination) {
    guard let rev, (1...9_007_199_254_740_991).contains(rev) else { return }
    newest[destination] = max(newest[destination] ?? 0, rev)
  }
  private var waiting: [String: Task<Void, Never>] = [:]
  private var retry: [String: Task<Void, Never>] = [:]
  private var coverage: (id: String, tag: String, hermes: String)?
  // Only while the intent is running. Never restore a press after termination.
  private var pressing = [String: WorkState]()
  // Cards showing ‘Telling…’ while a press waits for adoption and the signed read: nothing else redraws them.
  private var verifying = Set<String>()
  private var adopting: [String: Task<Void, Never>] = [:]
  private var heard = Set<String>()
  private var passwordless = [String: UUID]()

  // A new installation has no stamp. Reusing the same address after signing out gets a new one too.
  func current(_ owner: Owner) -> Bool {
    relay.generation(owner.id) == owner.generation && defaults.string(forKey: "live." + owner.id) == owner.stamp
  }

  func identity(_ id: String) async -> Owner? {
    guard !Task.isCancelled, relay.servers.contains(where: { $0.id == id }) else { return nil }
    let generation = relay.generation(id)
    let key = "live." + id
    guard let cookies = await cookies(id) else {
      if relay.generation(id) == generation { uncertain(id) }
      return nil
    }
    guard relay.generation(id) == generation else { return nil }
    let cookie = cookies["murmur_session"].map { "murmur_session=" + $0 } ?? ""
    let fingerprint = Data(SHA256.hash(data: Data(cookie.utf8))).base64EncodedString()
    if let old = defaults.string(forKey: key + ".sign"), old != fingerprint {
      relay.revoke(id)
      return nil
    }
    if cookie.isEmpty, passwordless[id] != generation {
      let open = await relay.passwordless(id)
      guard relay.generation(id) == generation else { return nil }
      guard let open else { uncertain(id); return nil }
      guard open else { relay.revoke(id); return nil }
      passwordless[id] = generation
    }
    guard relay.generation(id) == generation, !Task.isCancelled else { return nil }
    let servers = (cookies["murmur_servers"] ?? cookies["murmur_hermes"] ?? "").split(separator: ".").map(String.init)
    let stamp = defaults.string(forKey: key) ?? UUID().uuidString
    defaults.set(stamp, forKey: key)
    LiveHistory.mark(id, stamp: stamp)
    defaults.set(fingerprint, forKey: key + ".sign")
    let owner = Owner(id: id, generation: generation, stamp: stamp, servers: servers, cookie: cookie)
    for each in kept.values where each.owner.id == id && !LiveRoute.owns(each.entry.agent, hermes: each.entry.hermes, servers: servers) {
      finish(each)
    }
    return owner
  }

  private func cookies(_ id: String) async -> [String: String]? {
    let store = WKWebsiteDataStore(forIdentifier: Page(kind: .murmur(id), path: "/").store)
    return await withCheckedContinuation { continuation in
      var pending = true
      store.httpCookieStore.getAllCookies { cookies in
        guard pending else { return }
        pending = false
        var values = [String: String]()
        for cookie in cookies where cookie.domain == "127.0.0.1" && cookie.path == "/" &&
          (cookie.expiresDate ?? .distantFuture) > Date() {
          values[cookie.name] = cookie.value
        }
        continuation.resume(returning: values)
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 2) {
        guard pending else { return }
        pending = false
        continuation.resume(returning: nil)
      }
    }
  }

  private func uncertain(_ id: String) {
    passwordless[id] = nil
    relay.pauseCards(id)
    heard.remove(id)
    for each in kept.values where each.owner.id == id {
      started[each.entry.key] = nil
      finish(each)
    }
    Live.shared.forget(id)
    guard retry[id] == nil else { return }
    retry[id] = Task {
      try? await Task.sleep(for: .seconds(3))
      guard !Task.isCancelled else { return }
      self.retry[id] = nil
      _ = await self.identity(id)
    }
  }

  func forget(_ id: String) {
    let key = "live." + id
    passwordless[id] = nil
    LiveHistory.mark(id, stamp: nil)
    if let stamp = defaults.string(forKey: key) {
      LiveHistory.remove(stamp)
      LiveKeys.shared?.forget(stamp)
    }
    defaults.removeObject(forKey: key)
    defaults.removeObject(forKey: key + ".sign")
    LiveKeys.shared?.forget(id)
    heard.remove(id)
    latest[id] = nil
    waiting[id]?.cancel()
    retry.removeValue(forKey: id)?.cancel()
    for each in kept.values where each.owner.id == id { finish(each) }
    started = started.filter { $0.key.id != id }
    newest = newest.filter { $0.key.id != id }
    retired = retired.filter { $0.key.id != id }
    began = began.filter { $0.key.id != id }
    Live.shared.forget(id)
  }

  func settled(_ owner: Owner, _ decision: String) -> Bool {
    LiveHistory.contains(owner.stamp, decision)
  }

  func claim(_ owner: Owner, _ decision: String) -> Bool {
    current(owner) && LiveHistory.insert(owner.stamp, decision)
  }

  func alert(_ owner: Owner, q: String?, ask: LiveAsk?, name: String, call: Bool, hidden: Bool) -> Bool {
    guard !hidden, let q, let ask, ask.question == q, ask.offersAnswers,
      !settled(owner, "q." + q) else { return false }
    #if os(iOS)
      // The app knows the text setting and the explicit privacy flag. Only
      // the system knows whether it is redacting a particular presentation.
      let size = UIApplication.shared.preferredContentSizeCategory
      guard !size.isAccessibilityCategory,
        CommandFit(name: name, words: ask.words, call: call, expanded: true).width <= 330 else { return false }
    #endif
    return claim(owner, "alert." + q)
  }

  func start() {
    #if DEBUG
      DebugLive.watch()
    #endif
    relay.cardsRetired = { id in Task { @MainActor in Working.shared.forget(id) } }
    AnswerIntent.pressed = { id, press, receipt in
      #if DEBUG && targetEnvironment(simulator)
        if await DebugLive.press(id, press, receipt) { return }
      #endif
      if let card = Activity<WorkAttributes>.activities.first(where: { $0.id == id }) {
        await self.press(card, press, receipt)
      } else {
        await Live.shared.answer(id, press, receipt)
      }
    }
    for card in Activity<WorkAttributes>.activities {
      #if DEBUG && targetEnvironment(simulator)
        if card.attributes.ownership == "sample" { continue }
      #endif
      // (One that has ended has nothing left to follow. It says "Done" until its time is up, or Murmur is open.)
      if card.activityState == .ended { continue }
      adopting[card.id] = Task {
        defer { self.adopting[card.id] = nil }
        let a = card.attributes
        guard let stamp = a.ownership, self.defaults.string(forKey: "live." + a.murmurId) == stamp,
          let owner = await self.identity(a.murmurId), owner.stamp == stamp,
          let tag = a.tag, let hermes = a.hermes, let agent = a.agent,
          LiveRoute.owns(agent, hermes: hermes, servers: owner.servers),
          LiveRoute.matches(a.href, tag: tag, agent: agent) else {
          await card.end(nil, dismissalPolicy: .immediate)
          return
        }
        var state = self.pressing[card.id] ?? card.content.state.opened(with: LiveKeys.shared?.read(owner.stamp))
        guard LiveHistory.permits(card.id, state: state) else {
          await card.end(nil, dismissalPolicy: .immediate)
          return
        }
        if state.delivery == .telling || card.activityState == .stale || state.expired(at: Date()) {
          state = state.withoutActions
          state.delivery = .stale
          state.feedbackUntil = nil
          state.feedbackWords = nil
        }
        let entry = Entry(key: Key(id: owner.id, href: a.href), tag: tag, hermes: hermes, agent: agent,
          name: a.name, hue: a.hue, seed: a.seed, title: a.title, since: a.since, state: state)
        guard self.kept[entry.key] == nil else { await card.end(nil, dismissalPolicy: .immediate); return }
        self.watch(card, entry, owner: owner, adopted: true)
      }
    }
  }

  func foreground() {
    heard.removeAll()
    passwordless.removeAll()
    for id in Set(kept.keys.map(\.id)) {
      Task {
        guard let owner = await identity(id) else { return }
        for each in kept.values where each.owner.stamp == owner.stamp {
          register(each, renew: true)
          reconcile(each)
        }
      }
    }
  }

  /// Murmur is open, so what finished while it wasn't is there to be read: a card that says "Done" has said it, and goes
  /// now rather than when its time is up. Another Murmur's stays, and so does one for work still going, or waiting on them.
  func caughtUp() {
    guard !away else { return }
    let open = relay.server?.id, known = relay.servers.map(\.id)
    for card in Activity<WorkAttributes>.activities where card.activityState == .ended {
      let id = card.attributes.murmurId
      if id == open || !known.contains(id) { Task { await card.end(nil, dismissalPolicy: .immediate) } }
    }
  }

  func background() {
    for task in waiting.values { task.cancel() }
    heard.removeAll()
  }

  func cover(_ owner: Owner, tag: String?, hermes: String?) {
    guard let tag, let hermes else { return }
    coverage = (owner.id, tag, hermes)
    for each in kept.values where covered(each.entry) {
      finish(each)
      started[each.entry.key] = nil
    }
  }

  private func covered(_ entry: Entry) -> Bool {
    coverage?.id == entry.key.id && coverage?.hermes == entry.hermes && coverage?.tag == entry.tag
  }

  func uncover() {
    guard let id = coverage?.id else { return }
    coverage = nil
    // A fresh page report must confirm that work outlived the call.
    heard.remove(id)
  }

  func page(_ value: Any?, owner: Owner, lifetime: String) {
    guard available, current(owner), let rows = value as? [Any] else { return }
    let id = owner.id
    telling = lifetime
    // Its first word on a card that was up before it.
    for entry in rows.compactMap({ entry($0, owner) }) {
      guard let each = kept[entry.key], each.page != lifetime else { continue }
      each.page = lifetime
      if entry.since != each.entry.since { began[entry.key] = (entry.since, each.entry.since) }
    }
    // A withdrawal can name just the route already verified when this card began.
    for row in rows {
      if let item = row as? [String: Any], let tag = item["tag"] as? String, LiveRoute.destination(tag) != nil,
        let hermes = item["hermes"] as? String, owner.servers.contains(hermes),
        let rev = LiveRoute.withdrawal(row, tag: tag, hermes: hermes, after: nil) {
        remember(rev, for: Destination(id: id, hermes: hermes, tag: tag))
      }
      for (key, each) in kept where key.id == id {
        guard let rev = LiveRoute.withdrawal(row, tag: each.entry.tag, hermes: each.entry.hermes,
          after: each.reader.state.rev) else { continue }
        var gone = WorkState(.gone)
        gone.rev = rev
        latest[id]?[key] = nil
        receive(gone, each)
      }
    }
    let entries = rows.compactMap { entry($0, owner) }
    for entry in entries { remember(entry.state.rev, for: route(entry)) }
    var complete = entries.count == rows.count
    if !complete {
      for row in rows where entry(row, owner) == nil {
        guard let item = row as? [String: Any], let href = item["href"] as? String,
          let each = kept[Key(id: id, href: href)] else { continue }
        if let tag = item["tag"] as? String, let hermes = item["hermes"] as? String,
          tag != each.entry.tag || hermes != each.entry.hermes {
          finish(each)
        } else { receive(WorkState(.working), each) }
      }
    }
    var now = [Key: Entry]()
    var conflicts = Set<Key>()
    for entry in entries where entry.state.state == .gone {
      let key = entry.key
      if let rev = entry.state.rev, rev < (newest[route(entry)] ?? 0) { continue }
      if let old = kept[key], old.entry.since == entry.since, let rev = old.reader.state.rev,
        (entry.state.rev ?? 0) < rev { continue }
      retired[key, default: []].insert(entry.since)
      if let old = kept[key], old.entry.tag == entry.tag, old.entry.hermes == entry.hermes,
        old.entry.since == entry.since, (entry.state.rev ?? 0) >= (old.reader.state.rev ?? 0) {
        finish(old)
      }
      if started[key] == entry.since { started[key] = nil }
      if latest[id]?[key]?.since == entry.since { latest[id]?[key] = nil }
    }
    for entry in entries where entry.state.state != .gone {
      if retired[entry.key]?.contains(entry.since) == true { continue }
      if let floor = newest[route(entry)], let rev = entry.state.rev, rev < floor { continue }
      if let other = now[entry.key], other != entry {
        complete = false
        conflicts.insert(entry.key)
      }
      now[entry.key] = entry
    }
    for key in conflicts {
      now[key] = nil
      if let each = kept[key] { finish(each) }
    }
    heard.insert(id)
    for (key, each) in kept where key.id == id {
      guard let entry = now[key] else {
        if complete && rows.isEmpty && each.reader.state.rev == nil {
          finish(each, done: away && looking != key.href && each.reader.state.state != .waiting)
        } else { reconcile(each) }
        continue
      }
      if let rev = each.reader.state.rev, (entry.state.rev ?? 0) < rev {
        if !entry.state.numbered { receive(entry.state, each) }
        continue
      }
      if entry.hermes != each.entry.hermes || entry.tag != each.entry.tag || entry.since != each.entry.since ||
        (entry.title != each.entry.title && UIApplication.shared.applicationState == .active) {
        if entry.since != each.entry.since { retired[key, default: []].insert(each.entry.since) }
        finish(each)
        started[key] = nil
      } else {
        receive(entry.state, each)
      }
    }
    if !complete {
      for (key, previous) in latest[id] ?? [:] where now[key] == nil && !conflicts.contains(key) && kept[key] != nil {
        now[key] = previous
      }
    }
    latest[id] = now
    startDue(owner)
  }

  private func startDue(_ owner: Owner) {
    guard current(owner), heard.contains(owner.id), UIApplication.shared.applicationState == .active else { return }
    let moment = Date()
    var next: Date?
    for entry in (latest[owner.id] ?? [:]).values.sorted(by: { $0.since > $1.since }) {
      guard kept[entry.key] == nil, started[entry.key] != entry.since, !covered(entry),
        retired[entry.key]?.contains(entry.since) != true,
        (entry.state.rev ?? 0) >= (newest[route(entry)] ?? 0) else { continue }
      let due = entry.state.deadline?.addingTimeInterval(-28800) ?? entry.since.addingTimeInterval(8)
      if due > moment { next = min(next ?? due, due); continue }
      guard entry.state.mayStart(at: moment, since: entry.since) else { continue }
      if kept.count >= 2 {
        guard let oldest = kept.values.min(by: { $0.entry.since < $1.entry.since }), oldest.entry.since < entry.since else { continue }
        finish(oldest)
      }
      begin(entry, owner)
    }
    waiting[owner.id]?.cancel()
    if let next {
      waiting[owner.id] = Task {
        try? await Task.sleep(for: .seconds(next.timeIntervalSinceNow + 0.1))
        guard !Task.isCancelled, let fresh = await identity(owner.id), fresh.stamp == owner.stamp else { return }
        startDue(fresh)
      }
    }
  }

  private func entry(_ value: Any, _ owner: Owner) -> Entry? {
    guard let item = value as? [String: Any], let tag = item["tag"] as? String,
      let hermes = item["hermes"] as? String, let agent = item["agent"] as? [String: Any],
      let id = agent["id"] as? String, LiveRoute.owns(id, hermes: hermes, servers: owner.servers),
      let name = agent["name"] as? String, !name.isEmpty, let hue = agent["hue"] as? Double, hue.isFinite,
      let seed = agent["seed"] as? String, let title = item["title"] as? String,
      let href = item["href"] as? String, Push.place(href) == href, LiveRoute.matches(href, tag: tag, agent: id),
      let ms = item["since"] as? Int64, ms > 1, ms <= 9_007_199_254_740_991, var state = WorkState(page: item)
    else { return nil }
    let key = Key(id: owner.id, href: href)
    var since = Date(timeIntervalSince1970: Double(ms) / 1000)
    if let known = began[key], known.seen == since { since = known.at }
    if state.state != .waiting { state.since = since }
    return Entry(key: key, tag: tag, hermes: hermes, agent: id,
      name: String(name.prefix(100)), hue: hue.truncatingRemainder(dividingBy: 360), seed: String(seed.prefix(200)),
      title: String(title.prefix(200)), since: since, state: state)
  }

  private func content(_ state: WorkState, since: Date? = nil) -> ActivityContent<WorkState> {
    ActivityContent(state: state, staleDate: state.staleDate ?? Date().addingTimeInterval(900),
      relevanceScore: state.relevance(since: since))
  }

  private func begin(_ entry: Entry, _ owner: Owner) {
    guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
    let a = WorkAttributes(name: entry.name, hue: entry.hue, seed: entry.seed, title: entry.title,
      href: entry.key.href, since: entry.since, murmurId: owner.id, tag: entry.tag, hermes: entry.hermes,
      ownership: owner.stamp, agent: entry.agent, created: Date())
    do {
      let first = LiveSelection(entry.state).state.withoutActions
      let card = try Activity.request(attributes: a, content: content(first, since: entry.since), pushType: .token)
      watch(card, entry, owner: owner, adopted: false)
    } catch {
      log.info("Work start: \((error as NSError).code, privacy: .public)")
    }
  }

  private func watch(_ card: Activity<WorkAttributes>, _ entry: Entry, owner: Owner, adopted: Bool) {
    let each = Kept(card, entry, owner: owner, adopted: adopted)
    each.page = adopted ? nil : telling
    if adopted && entry.state.delivery == nil { each.restored = entry.state }
    started[entry.key] = entry.since
    kept[entry.key] = each
    each.tasks = [
      Task {
        for await token in card.pushTokenUpdates where !Task.isCancelled {
          self.register(each, token: token)
        }
      },
      Task {
        for await content in card.contentUpdates where !Task.isCancelled {
          guard self.pressing[card.id] == nil || content.state.delivery != .telling,
            card.content.state == content.state, content.state != each.published else { continue }
          self.receive(content.state, each, pushed: true)
        }
      },
      Task {
        for await state in card.activityStateUpdates {
          guard !Task.isCancelled, self.kept[entry.key] === each else { return }
          if state == .ended || state == .dismissed {
            self.remove(each)
            self.caughtUp()
            return
          }
          if state == .stale { self.checkExpiry(each) }
        }
      },
    ]
    register(each, token: card.pushToken)
    if pressing[card.id] == nil { reconcile(each) }
  }

  func read(_ owner: Owner, tag: String, hermes: String) async -> WorkState? {
    guard current(owner), let fresh = await identity(owner.id), fresh.stamp == owner.stamp, current(owner),
      fresh.servers.contains(hermes) else { return nil }
    return await relay.live(for: owner.id, tag: tag, hermes: hermes, cookies: fresh.cookie, generation: owner.generation)
  }

  private func reconcile(_ each: Kept) {
    guard kept[each.entry.key] === each, current(each.owner), each.reader.pending == nil else { return }
    each.confirmed = false
    show(each)
    guard each.reading == nil else { return }
    each.reading = Task {
      defer { each.reading = nil }
      let entry = each.entry
      for delay in [0, 2, 6, 18] {
        if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
        guard !Task.isCancelled, kept[entry.key] === each, current(each.owner),
          !each.confirmed, each.reader.pending == nil else { return }
        guard let live = await read(each.owner, tag: entry.tag, hermes: entry.hermes),
          !Task.isCancelled, kept[entry.key] === each, current(each.owner), each.reader.pending == nil,
          (live.rev ?? 0) >= (newest[route(entry)] ?? 0) else { continue }
        guard pressing[each.activity.id] == nil else { return }
        each.reader.read(live, confirmed: true)
        each.confirmed = !each.reader.needsRead
        show(each)
        if each.confirmed { return }
      }
    }
  }

  private func receive(_ report: WorkState, _ each: Kept, pushed: Bool = false) {
    guard kept[each.entry.key] === each, current(each.owner) else { return }
    let old = each.reader.state
    let next = report.opened(with: LiveKeys.shared?.read(each.owner.stamp))
    if next == old {
      if !each.confirmed && !pushed { reconcile(each) }
      return
    }
    if pushed && report.sealed != nil && next.local == nil {
      var unknown = next
      unknown.q = nil
      each.reader.read(unknown)
    } else { each.reader.read(next) }
    if each.reader.needsRead || (!each.confirmed && each.registered == nil) {
      reconcile(each)
    } else if each.reader.state != old || pushed {
      each.confirmed = true
      show(each)
    }
  }

  private func checkExpiry(_ each: Kept) {
    guard kept[each.entry.key] === each, current(each.owner), each.reader.expire(at: Date()) else { return }
    reconcile(each)
  }

  private func show(_ each: Kept) {
    let card = each.activity
    each.expiry?.cancel()
    each.reader.expire(at: Date())
    var next = each.reader.state
    remember(next.rev, for: route(each.entry))
    if next.state == .gone || next.state == .done {
      retired[each.entry.key, default: []].insert(each.entry.since)
      finish(each, done: next.state == .done && away)
      return
    }
    if next.state == .waiting, let deadline = next.deadline,
      deadline.timeIntervalSince(card.attributes.created ?? Date()) > 28800 {
      var entry = each.entry
      entry.state = next
      latest[each.owner.id, default: [:]][entry.key] = entry
      started[entry.key] = nil
      finish(each)
      startDue(each.owner)
      return
    }
    if each.reader.pending == nil { each.sending?.cancel() }
    if each.confirmed || next != each.restored { each.restored = nil }
    LiveHistory.remember(card.id, state: next)
    // Without the app group no press can be checked or remembered: show the plain card, never dead buttons.
    if !each.confirmed || LiveKeys.shared == nil || (next.decision.map { settled(each.owner, $0) } == true && next.delivery == nil) {
      next = next.withoutActions
    }
    // ActivityKit can defer its stale redraw. While running we can also publish
    // the plain card ourselves, including if a cookie read or reply never returned.
    if let deadline = next.staleDate {
      each.expiry = Task {
        try? await Task.sleep(for: .seconds(max(0, deadline.timeIntervalSinceNow)))
        if !Task.isCancelled { self.checkExpiry(each) }
      }
    }
    each.published = next
    each.revision += 1
    let version = each.revision
    let previous = each.tail
    let payload = content(next, since: each.entry.since)
    let held = verifying.contains(card.id)
    each.tail = Task {
      await previous?.value
      guard self.kept[each.entry.key] === each, self.current(each.owner), version == each.revision else { return }
      let alert = !held && each.confirmed && next.state == .asking && next.delivery == nil && next.numbered &&
        self.alert(each.owner, q: next.q, ask: next.local?.ask, name: card.attributes.name,
          call: false, hidden: card.attributes.hidden == true)
      if !held, alert || card.content.state != next || (next.staleDate != nil && next.staleDate != card.content.staleDate) {
        await card.update(payload, alertConfiguration: alert ? .asking : nil)
      }
    }
  }

  private func remove(_ each: Kept) {
    if kept[each.entry.key] === each { kept[each.entry.key] = nil }
    each.sending?.cancel()
    each.reading?.cancel()
    each.expiry?.cancel()
    LiveHistory.forget(each.activity.id)
    for task in each.tasks { task.cancel() }
    each.tasks = []
    each.desired = nil
    if LiveHistory.current(each.owner.id, stamp: each.owner.stamp) { register(each) }
  }

  private func finish(_ each: Kept, done: Bool = false) {
    remove(each)
    var last = WorkState(done ? .done : .gone)
    last.since = each.reader.state.since
    last.ended = Date()
    let policy: ActivityUIDismissalPolicy = done ? .after(Date().addingTimeInterval(900)) : .immediate
    Task {
      await each.tail?.value
      await each.activity.end(ActivityContent(state: last, staleDate: nil, relevanceScore: last.relevance), dismissalPolicy: policy)
      // (Murmur may have come to the front while it was being told.)
      if done { self.caughtUp() }
    }
  }

  /// Only one address change in flight. An end during a POST queues removal of that address too.
  private func register(_ each: Kept, token: Data? = nil, renew: Bool = false) {
    if let token, kept[each.entry.key] === each, let forwarder = Notifier.shared.forwarder {
      let address = LiveWork.address(forwarder: forwarder, token: token)
      if each.desired != address, each.desired != nil { reconcile(each) }
      each.desired = address
      if each.adopted { each.addresses.insert(address) }
    }
    if renew { each.registered = nil }
    guard !each.registering else { return }
    each.registering = true
    Task {
      defer { each.registering = false }
      var delay = 1
      let owner = each.owner
      while current(owner), LiveHistory.current(owner.id, stamp: owner.stamp) {
        let post = each.desired != nil && each.desired != each.registered
        guard let address = post ? each.desired : each.addresses.first(where: { $0 != each.desired }) else { return }
        guard let fresh = await identity(owner.id), fresh.stamp == owner.stamp, current(owner) else { return }
        if post && each.desired != address { continue }
        if post { each.addresses.insert(address) }
        let status = await relay.activity(post ? "POST" : "DELETE", address: address, tag: each.entry.tag,
          hermes: each.entry.hermes, key: post ? LiveKeys.shared?.registration(owner.stamp) : nil,
          cookies: fresh.cookie, generation: owner.generation, for: owner.id)
        if status == 200 || status == 201 || (!post && (status == 204 || status == 404)) {
          if post {
            each.registered = address
            if !each.confirmed { reconcile(each) }
          } else { each.addresses.remove(address) }
          delay = 1
        } else if post && each.desired != address {
          continue
        } else {
          if delay >= 64 && each.desired == nil { return }
          try? await Task.sleep(for: .seconds(delay))
          delay = min(64, delay * 2)
        }
      }
    }
  }

  private func press(_ card: Activity<WorkAttributes>, _ press: LivePress, _ receipt: String) async {
    let moment = Date()
    let a = card.attributes
    let key = Key(id: a.murmurId, href: a.href)
    // A build without the app group can't check a press: turn the buttons into the plain card at once.
    if LiveKeys.shared == nil, pressing[card.id] == nil {
      var plain = card.content.state.withoutActions
      plain.delivery = .stale
      plain.feedbackUntil = nil
      await card.update(content(plain, since: a.since))
      return
    }
    guard pressing[card.id] == nil, let stamp = a.ownership,
      LiveHistory.current(a.murmurId, stamp: stamp), a.hidden != true else { return }
    let held = kept[key]
    var drawn = card.content.state.opened(with: LiveKeys.shared?.read(stamp))
    if let held, held.activity.id == card.id, !held.confirmed, let original = held.restored,
      original.withoutActions == drawn, held.published == drawn {
      drawn = original
    }
    guard LiveHistory.permits(card.id, state: drawn) else { return }
    if card.activityState == .stale || (card.content.staleDate ?? .distantFuture) <= moment || drawn.expired(at: moment) {
      var plain = drawn.withoutActions
      plain.delivery = .stale
      plain.feedbackUntil = nil
      await card.update(content(plain, since: a.since))
      if let each = kept[key], each.activity.id == card.id { reconcile(each) }
      return
    }
    guard card.activityState == .active, let decision = drawn.decision, !LiveHistory.contains(stamp, decision),
      press.matches(drawn, detail: drawn.local, receipt: receipt, now: moment) else { return }
    pressing[card.id] = drawn
    defer {
      pressing[card.id] = nil
      verifying.remove(card.id)
    }

    // On a cold launch the activity can be ahead of both adoption and its observer.
    // Acknowledge that exact receipt first. No write leaves the phone until the
    // signed read confirms the very same revision, question and choices.
    let verify = held?.confirmed != true || held?.reader.state.rev != drawn.rev ||
      held?.reader.state.local != drawn.local || held?.reader.state.decision != decision
    if verify {
      var pending = LiveSelection(drawn)
      guard pending.begin(press, receipt: receipt, at: moment) else { return }
      if let held, held.activity.id == card.id {
        held.revision += 1
        held.restored = nil
      }
      verifying.insert(card.id)
      await card.update(content(pending.state, since: a.since))
      await adopting[card.id]?.value
    }
    // Adoption's own redraw was skipped while the card was held on "Telling…". Any way out
    // after the hold drops it and redraws the card that is still kept, so it never outlives the press.
    func release() {
      guard verify else { return }
      verifying.remove(card.id)
      guard let each = kept[key], each.activity.id == card.id else { return }
      if each.reader.pending == nil { reconcile(each) } else { show(each) }
    }
    guard let each = kept[key], each.activity.id == card.id, current(each.owner),
      each.owner.stamp == stamp, !covered(each.entry), !settled(each.owner, decision) else { release(); return }
    let owner = each.owner
    if verify {
      let live = await read(owner, tag: each.entry.tag, hermes: each.entry.hermes)
      guard kept[key] === each, current(owner) else { release(); return }
      if let live { each.reader.read(live, confirmed: true) }
      let visible = card.content.state
      // The same selection can come back at a later revision (the card was drawn before Murmur
      // republished it). Same question, same request and same choices is the same selection.
      guard let live, (live.rev ?? 0) >= (drawn.rev ?? 1), live.decision == decision,
        live.local == drawn.local, live.until == drawn.until,
        live.rev == each.reader.state.rev, visible.rev == drawn.rev,
        visible.delivery == .telling || visible.opened(with: LiveKeys.shared?.read(stamp)).decision == decision,
        Date().timeIntervalSince(moment) < 8 else {
        // Never leave buttons that did nothing: the plain card at once, then the true state.
        var plain = drawn.withoutActions
        plain.delivery = .stale
        plain.feedbackUntil = nil
        verifying.remove(card.id)
        await card.update(content(plain, since: a.since))
        reconcile(each)
        return
      }
      drawn.rev = live.rev
      each.confirmed = true
      verifying.remove(card.id)
    }
    let previous = each.reader.state
    guard previous.rev == drawn.rev, previous.decision == decision, previous.local == drawn.local,
      (previous.rev ?? 0) >= (newest[route(each.entry)] ?? 0),
      press.matches(previous, detail: previous.local, receipt: receipt, now: Date()),
      !settled(owner, decision), each.reader.begin(press, receipt: receipt, at: moment),
      claim(owner, decision) else { reconcile(each); return }
    let permit = LivePermit()
    each.sending = permit
    show(each)
    await each.tail?.value
    guard let fresh = await identity(owner.id), fresh.stamp == owner.stamp, current(owner),
      kept[each.entry.key] === each, each.reader.pending == decision, permit.valid,
      card.content.state.delivery == .telling, !each.reader.state.expired(at: Date()) else { return }
    let reply = await relay.press(press, for: owner.id, tag: each.entry.tag, hermes: each.entry.hermes,
      state: previous, detail: previous.local, receipt: receipt, cookies: fresh.cookie, generation: owner.generation,
      current: { permit.valid && Date().timeIntervalSince(moment) < 8 })
    guard kept[each.entry.key] === each, current(owner) else { return }
    each.reader.finish(decision, reply: reply, at: Date())
    show(each)
    if reply.live == nil || each.reader.needsRead { reconcile(each) }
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
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
      else {
        say("not an update")
        return
      }
      #if targetEnvironment(simulator)
        if let sample = json["sample"] as? String, ProcessInfo.processInfo.environment["MURMUR_SHOTS"] == "1" {
          do { say(try await show(sample, json)) } catch { say("could not start") }
          return
        }
      #endif
      guard let payload = json["payload"], JSONSerialization.isValidJSONObject(payload),
        let raw = try? JSONSerialization.data(withJSONObject: payload), var update = LiveUpdate(payload: raw)
      else {
        say("not an update")
        return
      }
      let all = Activity<WorkAttributes>.activities
      let href = json["href"] as? String
      guard let activity = href == nil ? all.last : all.first(where: { $0.attributes.href == href }) else {
        say("no activity")
        return
      }
      #if targetEnvironment(simulator)
        if activity.attributes.ownership == "sample" {
          if update.content.state != .waiting { update.content.since = activity.attributes.since }
          if update.content.state == .done { update.content.ended = Date() }
          if update.content.delivery != nil {
            var request = update.content
            request.delivery = nil
            update.content.feedbackWords = request.detail(key: Data(0..<32))?.ask?.words
            update.content.sealed = nil
          }
          if update.content.delivery == .telling {
            update.content.feedbackUntil = Date().addingTimeInterval(8)
            update.staleDate = update.content.feedbackUntil
          } else if let deadline = update.content.deadline { update.staleDate = deadline }
        }
      #endif
      if update.content.state == .gone {
        await activity.end(ActivityContent(state: update.content, staleDate: nil), dismissalPolicy: .immediate)
        say("end gone")
        return
      }
      switch update.event {
      case .update:
        await activity.update(ActivityContent(state: update.content, staleDate: update.staleDate, relevanceScore: update.content.relevance))
      case .end:
        await activity.end(ActivityContent(state: update.content, staleDate: nil), dismissalPolicy: update.dismissalDate.map { .after($0) } ?? .default)
      }
      say("\(update.event.rawValue) \(update.content.state.rawValue) stale \(update.staleDate.map { "\($0)" } ?? "none") dismissal \(update.dismissalDate.map { "\($0)" } ?? "none")")
    }

    #if targetEnvironment(simulator)
      // Film a real intent with a scripted reply. Only a simulator sample can enter here.
      // No account, page, microphone, token or network request is involved.
      static func press(_ id: String, _ action: LivePress, _ receipt: String) async -> Bool {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("live.json")
        guard let data = try? Data(contentsOf: file),
          let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let scene = json["play"] as? String else { return false }
        let now = Date()
        if let card = Activity<WorkAttributes>.activities.first(where: { $0.id == id && $0.attributes.ownership == "sample" }) {
          let state = card.content.state.opened(with: Data(0..<32))
          var selection = LiveSelection(state)
          guard selection.begin(action, receipt: receipt, at: now), let decision = selection.pending else { return true }
          let pending = selection.state
          await card.update(ActivityContent(state: pending, staleDate: pending.staleDate))
          try? await Task.sleep(for: .seconds(scene == "slow" ? 3 : 1.4))
          guard card.content.state == pending else { return true }
          var next = WorkState(.working)
          next.rev = (state.rev ?? 0) + 1
          let reply = scene == "failure" ? LivePress.Reply(result: .unreachable) : LivePress.Reply(result: .accepted, live: next)
          selection.finish(decision, reply: reply, at: Date())
          await card.update(ActivityContent(state: selection.state, staleDate: nil))
          return true
        }
        guard let call = Activity<CallAttributes>.activities.first(where: {
          $0.attributes.owner == "sample" && $0.attributes.target($0.id) == id
        }) else { return false }
        var state = call.content.state
        guard let ask = state.offered, ask.receipt == receipt, action.choice != nil else { return true }
        state.delivery = .telling
        state.ask = ask.withoutAnswers
        state.feedbackUntil = now.addingTimeInterval(8)
        await call.update(ActivityContent(state: state, staleDate: state.feedbackUntil))
        try? await Task.sleep(for: .seconds(2))
        guard call.content.state == state else { return true }
        state.delivery = nil
        state.feedbackUntil = nil
        state.q = nil
        state.ask = nil
        state.doing = json["after"] as? String
        await call.update(ActivityContent(state: state, staleDate: nil))
        return true
      }

      // Give the photographer a moment to send a change with the app off screen. No sound, microphone or push address.
      private static var time = UIBackgroundTaskIdentifier.invalid

      private static func releaseTime() {
        if time != .invalid { UIApplication.shared.endBackgroundTask(time) }
        time = .invalid
      }

      private static func show(_ sample: String, _ json: [String: Any]) async throws -> String {
        let calls = Activity<CallAttributes>.activities
        let jobs = Activity<WorkAttributes>.activities
        if sample == "clear" {
          for call in calls { await call.end(nil, dismissalPolicy: .immediate) }
          for job in jobs { await job.end(nil, dismissalPolicy: .immediate) }
          releaseTime()
          return "clear"
        }
        guard UIApplication.shared.applicationState == .active || time != .invalid else { return "not ready" }
        if UIApplication.shared.applicationState == .active { releaseTime() }
        if time == .invalid {
          time = UIApplication.shared.beginBackgroundTask { releaseTime() }
        }
        let name = String((json["name"] as? String ?? "Hermes").prefix(100))
        let since = Date().addingTimeInterval(-134)
        switch sample {
        case "work", "second":
          let second = sample == "second"
          let href = second ? "/chat/second" : "/chat/sample"
          if !jobs.contains(where: { $0.attributes.href == href }) {
            let attributes = WorkAttributes(
              name: second ? "Atlas" : name, hue: second ? 155 : 278, seed: sample,
              title: String((json["title"] as? String ?? "Plan the Lisbon trip").prefix(200)), href: href, since: since,
              murmurId: "sample", tag: "murmur:chat:sample", hermes: "h", ownership: "sample", hidden: json["hidden"] as? Bool)
            _ = try Activity.request(attributes: attributes, content: ActivityContent(state: WorkState(.working), staleDate: nil))
          }
        case "call":
          guard let word = json["state"] as? String,
            let phase = CallAttributes.ContentState.Phase(rawValue: word == "muted" ? "listening" : word)
          else { return "unknown state" }
          let call = calls.first
          let state = CallAttributes.ContentState(
            phase: phase, since: call?.content.state.since ?? since, muted: word == "muted" || json["muted"] as? Bool == true, ended: phase == .ended ? Date() : nil,
            doing: json["doing"] as? String, saying: CallCaption(json["saying"], following: call?.content.state.saying), ask: LiveAsk.read(json["ask"]),
            delivery: (json["delivery"] as? String).flatMap(WorkState.Delivery.init(rawValue:)),
            feedbackUntil: json["delivery"] as? String == "telling" ? Date().addingTimeInterval(8) : nil,
            tag: "murmur:chat:sample", hermes: "h", rev: json["rev"] as? Int64, q: json["q"] as? String,
            hidden: json["hidden"] as? Bool)
          let content = ActivityContent(state: state, staleDate: state.feedbackUntil)
          if let call {
            await call.update(content)
          } else {
            let attributes = CallAttributes(agent: sample, name: name, hue: 278, seed: sample, owner: "sample", page: "sample", start: 1)
            _ = try Activity.request(attributes: attributes, content: content)
          }
        default: return "unknown sample"
        }
        return sample
      }
    #endif
  }
#endif
