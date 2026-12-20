import Foundation
import WatchConnectivity
import SwiftUI

@MainActor
final class Phone: NSObject, ObservableObject, WCSessionDelegate {
  @Published private(set) var call: Call?
  @Published private(set) var agent: WristAgent?
  @Published private(set) var problem: WristReply.Problem?
  @Published private(set) var sending = false
  @Published private(set) var sent: String?
  @Published var draft = ""
  @Published var path: [String] = []
  private var owner = ""
  private var active = false
  private var latest: UUID?
  private var next: Task<Void, Never>?
  private var deadline: Task<Void, Never>?
  private var sentAt: Date?

  func visible(_ visible: Bool) {
    active = visible
    next?.cancel()
    guard active else { return }
    let session = WCSession.default
    session.delegate = self
    if session.activationState == .activated { refresh() }
    else { session.activate() }
  }

  nonisolated func session(_ session: WCSession, activationDidCompleteWith activationState: WCSessionActivationState, error: Error?) {
    Task { @MainActor in
      if activationState == .activated { refresh() }
      else { problem = .openPhone }
    }
  }

  nonisolated func sessionReachabilityDidChange(_ session: WCSession) {
    Task { @MainActor in
      if let call {
        if call.phase != .connecting && !session.isReachable { call.end("Can’t reach your iPhone.") }
        return
      }
      if session.isReachable { refresh() }
      else if !sending { problem = .offline }
    }
  }

  func refresh() {
    guard active, call == nil, deadline == nil else { return }
    let session = WCSession.default
    guard session.activationState == .activated else { return session.activate() }
    guard session.isReachable else {
      problem = .offline
      return
    }
    if agent == nil { problem = nil }
    ask(.read)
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

  func send() {
    guard !sending, let agent, let text = WristRequest.message(draft) else { return }
    guard WCSession.default.isReachable else {
      problem = .offline
      return
    }
    sending = true
    ask(.send(owner: owner, destination: agent.destination, text: text))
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
      // A slow refresh shouldn't take away the words someone's reading.
      if !sendingMessage, agent != nil, problem == nil { return schedule() }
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
    sending = false
    problem = nil
    switch reply {
    case let .home(stamp, home):
      if stamp != owner || home.destination != agent?.destination { clear() }
      owner = stamp
      agent = home
      if let sent, home.chats.contains(where: { $0.id == sent && $0.reply != nil }) || (sentAt?.timeIntervalSinceNow ?? 0) <= -60 {
        self.sent = nil
      }
    case .call: return
    case .sent(let chat):
      draft = ""
      sent = chat
      sentAt = Date()
      path = [chat]
    case .problem(let issue):
      problem = issue
      if ![.uncertain, .unavailable, .offline, .slow].contains(issue) { clear() }
      return
    }
    schedule()
  }

  private func schedule() {
    guard active else { return }
    let waiting = sent != nil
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
