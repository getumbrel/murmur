import Foundation
import WatchConnectivity
import SwiftUI
import UserNotifications
import WatchKit

@MainActor
final class Phone: NSObject, ObservableObject, WCSessionDelegate {
  @Published private(set) var call: Call?
  @Published private(set) var agent: WristAgent?
  @Published private(set) var problem: WristReply.Problem?
  @Published private(set) var sending = false
  @Published private(set) var sent: WristSent?
  @Published var draft = ""
  @Published private(set) var path: [String] = [] {
    didSet { if path != oldValue { draft = "" } }
  }
  private var owner = ""
  private var reading = WristReading()
  private var opening: WristRequest?
  private var latest: UUID?
  private var next: Task<Void, Never>?
  private var deadline: Task<Void, Never>?

  private var viewing: WristPlace? {
    if let call { return call.phase == .ended ? nil : call.agent.place(call.chat) }
    guard reading.active, problem == nil else { return nil }
    return agent?.place(path.last ?? (sent?.recent == true ? sent?.chat : nil))
  }

  // A tap can arrive before the first scene, or while a call or a send
  // still owns the link. Keep it until we can make a signed-in read.
  private func open(_ request: WristRequest) {
    opening = request
    readNow()
  }

  func move(_ path: [String]) {
    guard path != self.path else { return }
    self.path = path
    opening = nil
    readNow()
  }

  private func readNow() {
    guard reading.active, call == nil, !sending else { return }
    deadline?.cancel()
    deadline = nil
    latest = nil
    refresh()
  }

  func visible(_ visible: Bool) {
    reading.visible(visible)
    next?.cancel()
    if let call { return call.pump() }
    guard !sending else { return }
    // A read begun before wrist-down can't report a failure on waking.
    deadline?.cancel()
    deadline = nil
    latest = nil
    if problem == .offline || problem == .slow { problem = nil }
    guard visible else { return }
    WCSession.default.delegate = self
    retry()
  }

  func retry() {
    let session = WCSession.default
    if session.activationState != .activated { session.activate() }
    refresh()
  }

  nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    Task { @MainActor in refresh() }
  }

  nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
    Task { @MainActor in refresh() }
  }

  private func refresh() {
    if let call { return call.pump() }
    guard deadline == nil, !sending else { return }
    if opening != nil {
      path = []
      problem = nil
    }
    let session = WCSession.default
    check(reachable: session.activationState == .activated && session.isReachable)
  }

  private func check(reachable: Bool) {
    next?.cancel()
    switch reading.check(reachable: reachable) {
    case .ignore: return
    case .read:
      ask(opening ?? viewing.map(WristRequest.view) ?? .read)
    case .wait:
      next = Task {
        try? await Task.sleep(for: .seconds(1))
        if !Task.isCancelled { refresh() }
      }
    case .offline:
      opening = nil
      problem = .offline
    }
  }

  func dial() {
    guard let agent, agent.canCall == true, call == nil, !sending else { return }
    next?.cancel()
    deadline?.cancel()
    deadline = nil
    latest = nil
    let call = Call(agent: agent, owner: owner) { [weak self] ended in
      guard let self, self.call === ended else { return }
      self.call = nil
      self.refresh()
    }
    self.call = call
    call.start()
  }

  func send(in chat: WristAgent.Chat?) {
    guard !sending, let agent, let text = WristRequest.message(draft) else { return }
    guard path.last == chat?.id else { return }
    let request: WristRequest
    if let chat {
      guard chat.canReply, let after = chat.replyTo, agent.chats.contains(chat), sent?.chat != chat.id else { return }
      request = .reply(owner: owner, destination: agent.destination, chat: chat.id, after: after, text: text)
    } else {
      request = .send(owner: owner, destination: agent.destination, text: text)
    }
    guard WCSession.default.isReachable else {
      problem = .offline
      return
    }
    sending = true
    ask(request)
  }

  private func ask(_ request: WristRequest) {
    next?.cancel()
    deadline?.cancel()
    let id = UUID()
    latest = id
    let sendingMessage = sending
    let lost = WristReply.problem(sendingMessage ? .uncertain : .offline)
    deadline = Task {
      try? await Task.sleep(for: .seconds(18))
      guard !Task.isCancelled, latest == id else { return }
      // A late receipt still counts until the person requests a newer reading.
      deadline = nil
      sending = false
      if opening != nil, !sendingMessage { return fallback() }
      problem = sendingMessage ? .uncertain : .slow
    }
    guard let data = try? JSONEncoder().encode(request) else { return receive(lost, id: id, request: request) }
    WCSession.default.sendMessageData(data) { answer in
      let result = try? JSONDecoder().decode(WristReply.self, from: answer)
      Task { @MainActor in self.receive(result ?? lost, id: id, request: request) }
    } errorHandler: { _ in
      Task { @MainActor in self.receive(lost, id: id, request: request) }
    }
  }

  private func fallback() {
    opening = nil
    path = []
    readNow()
  }

  private func receive(_ reply: WristReply, id: UUID, request: WristRequest) {
    // A send can overtake an older read. Only its own receipt may clear the draft.
    guard latest == id else { return }
    latest = nil
    next?.cancel()
    deadline?.cancel()
    deadline = nil
    if !sending, reply == .problem(.offline) { return check(reachable: false) }
    reading.answered()
    let tapped = !sending && opening != nil
    sending = false
    problem = nil
    switch reply {
    case let .home(stamp, reading):
      var home = reading
      if stamp != owner || home.destination != agent?.destination { clear() }
      if tapped { opening = nil }
      if request != .read, let chat = home.chats.first {
        if tapped {
          guard chat.reply != nil || chat.state == .working || chat.state == .waiting else { return fallback() }
          path = [chat.id]
        }
        if let agent {
          home.canCall = agent.canCall
          home.chats = [chat] + agent.chats.filter { $0.id != chat.id }.prefix(3)
        }
      }
      owner = stamp
      agent = home
      if sent?.answered(in: home) == true { sent = nil }
    case .call: return
    case .sent(let chat):
      draft = ""
      sent = WristSent(chat: chat, after: agent?.chats.first { $0.id == chat }?.replyTo)
      path = [chat]
    case .problem(let issue):
      if tapped { return fallback() }
      if issue == .chatChanged, case .view(let place) = request {
        if sent?.chat == place.chat, sent?.recent == true { return schedule() }
        return fallback()
      }
      problem = issue
      if ![.uncertain, .unavailable, .offline, .slow].contains(issue) { clear() }
      return
    }
    if opening != nil { return refresh() }
    schedule()
  }

  private func schedule() {
    guard reading.active else { return }
    let waiting = sent?.recent == true || viewing != nil
    let busy = agent?.state == .working || agent?.state == .waiting
    next = Task {
      try? await Task.sleep(for: .seconds(waiting ? 3 : busy ? 6 : 30))
      if !Task.isCancelled { refresh() }
    }
  }

  private func clear() {
    agent = nil
    sent = nil
    draft = ""
    path = []
  }
}

extension Phone: WKApplicationDelegate, UNUserNotificationCenterDelegate {
  func applicationDidFinishLaunching() {
    UNUserNotificationCenter.current().delegate = self
  }

  private nonisolated func place(_ content: UNNotificationContent) -> WristPlace? {
    let info = content.userInfo
    return WristPlace(murmur: info["murmur"] as? String, hermes: info["hermes"] as? String,
      href: info["href"] as? String, thread: content.threadIdentifier)
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
    if let place = place(notification.request.content), await viewing == place { return [] }
    return [.banner, .list, .sound]
  }

  nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
    guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { return }
    let content = response.notification.request.content
    if let place = place(content) {
      await open(.view(place))
    } else if let key = content.userInfo["k"] as? String, let message = content.userInfo["m"] as? String {
      await open(.sealed(key: key, message: message))
    } else {
      await open(.read)
    }
  }
}
