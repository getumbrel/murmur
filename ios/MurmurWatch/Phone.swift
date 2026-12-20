import Foundation
import WatchConnectivity
import SwiftUI

@MainActor
final class Phone: NSObject, ObservableObject, WCSessionDelegate {
  @Published private(set) var call: Call?
  @Published private(set) var agent: WristAgent?
  @Published private(set) var problem: WristReply.Problem?
  @Published private(set) var sending = false
  @Published private(set) var sent: WristSent?
  @Published var draft = ""
  @Published var path: [String] = [] {
    didSet { if path != oldValue { draft = "" } }
  }
  private var owner = ""
  private var reading = WristReading()
  private var latest: UUID?
  private var next: Task<Void, Never>?
  private var deadline: Task<Void, Never>?

  func visible(_ visible: Bool) {
    reading.visible(visible)
    next?.cancel()
    guard call == nil, !sending else { return }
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
    Task { @MainActor in
      if let call {
        if call.phase != .connecting && !session.isReachable { call.end("Can’t reach your iPhone.") }
        return
      }
      refresh()
    }
  }

  private func refresh() {
    guard call == nil, deadline == nil, !sending else { return }
    let session = WCSession.default
    check(reachable: session.activationState == .activated && session.isReachable)
  }

  private func check(reachable: Bool) {
    next?.cancel()
    switch reading.check(reachable: reachable) {
    case .ignore: return
    case .read:
      ask(.read)
    case .wait:
      next = Task {
        try? await Task.sleep(for: .seconds(1))
        if !Task.isCancelled { refresh() }
      }
    case .offline:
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
      problem = sendingMessage ? .uncertain : .slow
    }
    guard let data = try? JSONEncoder().encode(request) else { return receive(lost, id: id) }
    WCSession.default.sendMessageData(data) { answer in
      let result = try? JSONDecoder().decode(WristReply.self, from: answer)
      Task { @MainActor in self.receive(result ?? lost, id: id) }
    } errorHandler: { _ in
      Task { @MainActor in self.receive(lost, id: id) }
    }
  }

  private func receive(_ reply: WristReply, id: UUID) {
    // A send can overtake an older read. Only its own receipt may clear the draft.
    guard latest == id else { return }
    latest = nil
    next?.cancel()
    deadline?.cancel()
    deadline = nil
    if !sending, reply == .problem(.offline) { return check(reachable: false) }
    reading.answered()
    sending = false
    problem = nil
    switch reply {
    case let .home(stamp, home):
      if stamp != owner || home.destination != agent?.destination { clear() }
      owner = stamp
      agent = home
      if sent?.answered(in: home) == true { sent = nil }
    case .call: return
    case .sent(let chat):
      draft = ""
      sent = WristSent(chat: chat, after: agent?.chats.first { $0.id == chat }?.replyTo)
      path = [chat]
    case .problem(let issue):
      problem = issue
      if ![.uncertain, .unavailable, .offline, .slow].contains(issue) { clear() }
      return
    }
    schedule()
  }

  private func schedule() {
    guard reading.active else { return }
    let waiting = sent?.recent == true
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
