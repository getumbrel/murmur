// One call, on one page. Every button names the card it came from and every reply
// names the particular press. Only the page knows when the microphone changed.

import ActivityKit
import MurmurKit
import UIKit

@MainActor
final class Live {
  static let shared = Live()
  private typealias State = CallAttributes.ContentState
  private var activity: Activity<CallAttributes>?
  private var state: State?
  private weak var page: WebScreen.Coordinator?
  private var owner: Working.Owner?
  private var writing: Task<Void, Never>?
  private var reading: Task<Void, Never>?
  private var keeping: Task<Void, Never>?
  private var pageOffer: WorkState?
  private var offerLimit: (question: String, date: Date)?
  private var observing: Task<Void, Never>?
  private var end: Attempt?
  private var answer: Attempt?
  private var limit: Task<Void, Never>?
  private var release: Task<Void, Never>?
  private var time = UIBackgroundTaskIdentifier.invalid

  private typealias Attempt = LiveAttempt
  private var selection = LiveSelection(WorkState(.working))

  func start() {
    CallAction.pressed = { [weak self] action, target in self?.press(action, target) }
    for old in Activity<CallAttributes>.activities {
      #if DEBUG && targetEnvironment(simulator)
        if old.attributes.owner == "sample" { continue }
      #endif
      Task { await old.end(nil, dismissalPolicy: .immediate) }
    }
  }

  func leave(_ lifetime: String) {
    if activity?.attributes.page == lifetime { finish(confirmed: false) }
  }

  func forget(_ id: String) {
    guard owner?.id == id else { return }
    if end != nil, let a = activity?.attributes, let lifetime = a.page, let since = a.start,
      page?.owns(id, lifetime, since) == true { page?.releaseCapture() }
    finish(confirmed: false)
  }

  func page(_ value: Any?, from source: WebScreen.Coordinator, owner: Working.Owner) {
    guard let now = value as? [String: Any] else {
      if value is NSNull, source === page, end == nil, let activity,
        current(activity.attributes.target(activity.id)) { finish(confirmed: true) }
      return
    }
    guard let agent = now["agent"] as? [String: Any], let id = agent["id"] as? String,
      let name = agent["name"] as? String, !name.isEmpty, let hue = agent["hue"] as? Double, hue.isFinite,
      let seed = agent["seed"] as? String, let word = now["state"] as? String, let phase = State.Phase(rawValue: word),
      let start = now["since"] as? Int64, start > 1, start <= 9_007_199_254_740_991, let muted = now["muted"] as? Bool,
      source.owns(owner.id, source.document, start) else { return }
    if let activity, source !== page || activity.attributes.start != start || activity.attributes.agent != id ||
      self.owner?.stamp != owner.stamp {
      finish(confirmed: false)
    }
    if phase == .ended {
      if end == nil { finish(confirmed: true) }
      return
    }
    if end != nil { return }
    let hermes = now["hermes"] as? String
    let tag = now["tag"] as? String
    if let hermes, !LiveRoute.owns(id, hermes: hermes, servers: owner.servers) {
      finish(confirmed: false)
      return
    }
    let routed = hermes != nil && tag.flatMap(LiveRoute.destination) != nil
    if let state, state.tag != nil && (tag != state.tag || hermes != state.hermes) {
      finish(confirmed: false)
    }
    var next = State(phase: phase, since: Date(timeIntervalSince1970: Double(start) / 1000), muted: muted)
    next.doing = (now["doing"] as? String).map { String($0.prefix(160)) }
    next.hidden = now["hidden"] as? Bool
    next.saying = next.hidden == true ? nil : CallCaption(now["saying"], following: state?.saying)
    next.tag = tag
    next.hermes = hermes
    var offer = WorkState(now["ask"] != nil || now["q"] != nil ? .asking : .working)
    if let ask = LiveAsk.read(now["ask"]) { offer.local = LiveDetail(ask: ask) }
    if routed, let number = now["rev"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID(), let rev = number as? Int64 {
      offer.rev = rev
      offer.q = now["q"] as? String
    }
    // Only the page knows whether this particular question is on its stage.
    // A signed read can fill in the words, but cannot put it there.
    pageOffer = offer.numbered && phase == .thinking ? offer : nil
    if let q = pageOffer?.q, offer.local?.ask?.question == q, offerLimit?.question != q {
      offerLimit = (q, Date().addingTimeInterval(300))
    }
    selection.read(offer, confirmed: pageOffer != nil && selection.needsRead, onCall: true)
    applySelection(to: &next, owner: owner)
    if activity == nil {
      guard ActivityAuthorizationInfo().areActivitiesEnabled else { return }
      let attributes = CallAttributes(agent: id, name: String(name.prefix(100)), hue: hue.truncatingRemainder(dividingBy: 360),
        seed: String(seed.prefix(200)), owner: owner.id, page: source.document, start: start, ownership: owner.stamp)
      do {
        next.aliveUntil = Date().addingTimeInterval(300)
        let made = try Activity.request(attributes: attributes, content: content(next))
        activity = made
        self.owner = owner
        page = source
        let target = made.attributes.target(made.id)
        keeping = Task {
          while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(60))
            guard !Task.isCancelled, self.current(target), let state = self.state else { return }
            self.show(state, renew: true)
          }
        }
        observing = Task {
          for await change in made.activityStateUpdates where change == .ended || change == .dismissed {
            if self.activity?.id == made.id && self.end == nil { self.finish(confirmed: false) }
            return
          }
        }
      } catch {
        log.info("Call start: \((error as NSError).code, privacy: .public)")
        return
      }
    }
    if routed { Working.shared.cover(owner, tag: tag, hermes: hermes) }
    show(next)
    if routed && !offer.numbered && phase == .thinking { reconcile() }
  }

  private func reconcile() {
    guard let activity, let owner, let tag = state?.tag, let hermes = state?.hermes, reading == nil,
      LiveRoute.destination(tag) != nil else { return }
    let target = activity.attributes.target(activity.id)
    reading = Task {
      defer { if self.activity?.id == activity.id { self.reading = nil } }
      for delay in [0, 2, 6, 18] {
        if delay > 0 { try? await Task.sleep(for: .seconds(delay)) }
        guard !Task.isCancelled, self.current(target), self.state?.phase == .thinking,
          self.end == nil, self.answer == nil else { return }
        guard let live = await Working.shared.read(owner, tag: tag, hermes: hermes) else { continue }
        guard !Task.isCancelled, self.current(target), self.end == nil, self.answer == nil,
          var next = self.state, next.phase == .thinking, next.tag == tag, next.hermes == hermes else { return }
        self.selection.read(live, confirmed: true)
        self.applySelection(to: &next, owner: owner)
        self.show(next)
        if !self.selection.needsRead { return }
      }
    }
  }

  private func applySelection(to next: inout State, owner: Working.Owner) {
    let selected = selection.state
    next.asking = selected.state == .asking && next.phase == .thinking
    next.ask = next.asking == true ? selected.local?.ask : nil
    if let ask = next.ask, pageOffer?.rev != selected.rev || pageOffer?.q != selected.q ||
      pageOffer?.local?.ask != ask {
      next.ask = selected.withoutActions.local?.ask
    }
    next.answerUntil = next.ask?.offersAnswers == true ? offerLimit?.date : nil
    next.rev = selected.rev
    next.q = selected.q
    next.delivery = selected.delivery
    next.feedbackUntil = selected.feedbackUntil
    if selection.pending == nil {
      answer = nil
      limit?.cancel()
      if let decision = selected.decision, Working.shared.settled(owner, decision) {
        next.ask = selected.withoutActions.local?.ask
      }
    }
    if next.delivery != nil || next.asking == true {
      next.doing = nil
      next.saying = nil
      if let words = selected.feedbackWords, let prior = state?.ask, prior.words == words, prior.question == selected.q {
        next.ask = prior.withoutAnswers
      }
    }
  }

  private func content(_ state: State) -> ActivityContent<State> {
    let expiry = [state.aliveUntil, state.feedbackUntil, state.answerUntil].compactMap { $0 }.min()
    // A call in progress comes before any agent at work.
    return ActivityContent(state: state, staleDate: expiry, relevanceScore: 1e11)
  }

  private func show(_ report: State, renew: Bool = false) {
    guard let activity, let owner, Working.shared.current(owner) else { return }
    var next = report
    next.aliveUntil = state?.aliveUntil ?? report.aliveUntil
    if renew || next != state { next.aliveUntil = Date().addingTimeInterval(300) }
    if next.expired {
      next.delivery = .stale
      next.ask = nil
      next.feedbackUntil = nil
      next.answerUntil = nil
    }
    guard next != state else { return }
    let previous = writing
    state = next
    let payload = content(next)
    writing = Task {
      await previous?.value
      guard self.activity?.id == activity.id, self.state == next, Working.shared.current(owner) else { return }
      let alert = Working.shared.alert(owner, q: next.q, ask: next.offered, name: activity.attributes.name,
        call: true, hidden: next.hidden == true)
      await activity.update(payload, alertConfiguration: alert ? .asking : nil)
    }
  }

  private func current(_ target: String) -> Bool {
    guard let activity, let owner, let lifetime = activity.attributes.page, let since = activity.attributes.start,
      !target.isEmpty, activity.attributes.target(activity.id) == target,
      Working.shared.current(owner), page?.owns(owner.id, lifetime, since) == true else { return false }
    return true
  }

  private func press(_ action: CallAction, _ target: String) {
    guard current(target), let activity, activity.activityState != .ended, activity.activityState != .dismissed, let state, end == nil,
      let start = activity.attributes.start else { return }
    let attempt = Attempt(action: action.rawValue, key: nil, since: start, deadline: Date().addingTimeInterval(2))
    switch action {
    case .mute, .unmute:
      guard state.muted == (action == .unmute) else { return }
    case .end:
      end = attempt
      time = UIApplication.shared.beginBackgroundTask { [weak self] in
        MainActor.assumeIsolated { self?.stop(target, id: attempt.id) }
      }
      release = Task {
        try? await Task.sleep(for: .seconds(max(0, attempt.deadline.timeIntervalSinceNow)))
        if !Task.isCancelled { self.stop(target, id: attempt.id) }
      }
    }
    page?.send(attempt.detail)
  }

  private func stop(_ target: String, id: String) {
    guard end?.id == id else { return }
    if current(target) { page?.releaseCapture() }
    finish(confirmed: false)
  }

  func answer(_ target: String, _ press: LivePress, _ receipt: String) async {
    guard current(target), let activity, let owner, let start = activity.attributes.start else { return }
    if var stale = state, stale.expired || activity.activityState == .stale {
      stale.delivery = .stale
      stale.ask = nil
      stale.answerUntil = nil
      stale.feedbackUntil = nil
      show(stale)
      await writing?.value
      return
    }
    guard activity.activityState == .active,
      var next = state, let ask = next.offered, let q = next.q, ask.receipt == receipt, press.choice != nil,
      answer == nil, end == nil, !Working.shared.settled(owner, "q." + q),
      selection.begin(press, receipt: receipt, at: Date()), Working.shared.claim(owner, "q." + q) else { return }
    let attempt = Attempt(action: press.rawValue, key: ask.key, since: start, deadline: Date().addingTimeInterval(8))
    answer = attempt
    applySelection(to: &next, owner: owner)
    show(next)
    limit = Task {
      try? await Task.sleep(for: .seconds(max(0, attempt.deadline.timeIntervalSinceNow)))
      if !Task.isCancelled, self.answer?.id == attempt.id { self.settle(.stale, live: nil) }
    }
    await writing?.value
    guard current(target), answer?.id == attempt.id, end == nil, state?.delivery == .telling,
      state?.phase == .thinking, state?.q == q, attempt.deadline > Date(),
      await Working.shared.identity(owner.id)?.stamp == owner.stamp,
      current(target), answer?.id == attempt.id, end == nil, state?.phase == .thinking, state?.q == q,
      state?.delivery == .telling, attempt.deadline > Date(),
      pageOffer?.rev == next.rev, pageOffer?.q == q, pageOffer?.local?.ask == ask else { return }
    page?.send(attempt.detail)
  }

  func result(_ value: Any?, from source: WebScreen.Coordinator) {
    guard source === page, let activity, current(activity.attributes.target(activity.id)),
      let reply = value as? [String: Any], let word = reply["result"] as? String else { return }
    if end?.matches(reply) == true && word == "released" {
      finish(confirmed: true)
    } else if answer?.matches(reply) == true && end == nil {
      guard let result = LivePress.Outcome(rawValue: word), result != .tooLate else { return }
      settle(result, live: WorkState.answer(reply["live"]))
    }
  }

  private func settle(_ result: LivePress.Outcome, live: WorkState?) {
    guard var next = state, let owner, let pending = selection.pending else { return }
    selection.finish(pending, reply: .init(result: result, live: live), at: Date())
    applySelection(to: &next, owner: owner)
    show(next)
    if live == nil || selection.needsRead { reconcile() }
  }

  private func finish(confirmed: Bool) {
    guard let activity, var final = state else { return }
    if time != .invalid { UIApplication.shared.endBackgroundTask(time); time = .invalid }
    reading?.cancel()
    reading = nil
    keeping?.cancel()
    keeping = nil
    pageOffer = nil
    offerLimit = nil
    observing?.cancel()
    release?.cancel()
    limit?.cancel()
    end = nil
    answer = nil
    selection = LiveSelection(WorkState(.working))
    self.activity = nil
    state = nil
    owner = nil
    page = nil
    let prior = writing
    writing = nil
    final.phase = .ended
    final.ended = Date()
    final.ask = nil
    final.asking = nil
    final.answerUntil = nil
    final.aliveUntil = nil
    final.saying = nil
    final.doing = nil
    final.delivery = nil
    final.feedbackUntil = nil
    let last = confirmed ? ActivityContent(state: final, staleDate: nil) : nil
    let policy: ActivityUIDismissalPolicy = confirmed ? .after(Date().addingTimeInterval(4)) : .immediate
    Task {
      await prior?.value
      await activity.end(last, dismissalPolicy: policy)
    }
    Working.shared.uncover()
  }
}
