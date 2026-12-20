import AVFoundation
import SwiftUI
import WatchConnectivity
import WatchKit

@MainActor
final class Call: ObservableObject {
  let agent: WristAgent
  private let owner: String
  private let audio = CallAudio()
  private let close: (Call) -> Void
  private var id: String?
  private var turn = 0
  private var speech = WristSpeech()
  private var listening: UUID?
  private var work: Task<Void, Never>?
  private var check: Task<Void, Never>?
  private var buffer = Data()
  private(set) var chat: String?
  @Published private var link = WristCallLink()
  var phase: WristCallLink.Phase { link.phase }
  var reconnecting: Bool { link.reconnecting }
  @Published private(set) var muted = false
  @Published private(set) var detail: String?

  init(agent: WristAgent, owner: String, close: @escaping (Call) -> Void) {
    self.agent = agent
    self.owner = owner
    self.close = close
  }

  func start() {
    work = Task { [self] in
      let granted = await AVAudioApplication.requestRecordPermission()
      guard phase == .connecting else { return }
      guard granted else { return end("Allow the microphone for Murmur in Settings.") }
      // The permission sheet briefly makes both the app and its link inactive.
      for _ in 0..<30 {
        if WKApplication.shared().applicationState == .active { break }
        try? await Task.sleep(for: .milliseconds(100))
        guard phase == .connecting else { return }
      }
      guard WKApplication.shared().applicationState == .active else { return end("Raise your wrist and call again.") }
      do {
        try audio.start { [weak self] in
          Task { @MainActor in self?.end("Call interrupted.") }
        }
      } catch { return end("Can’t use the microphone. Try again.") }
      link.queue(.init(action: .start, destination: agent.destination, start: UUID().uuidString), during: .connecting)
      pump()
    }
  }

  func mute() {
    muted.toggle()
    microphone()
    WKInterfaceDevice.current().play(.click)
  }

  private func microphone() {
    listening = nil
    speech = WristSpeech()
    audio.listen(nil)
    guard phase == .listening, !muted else { return }
    let key = UUID()
    listening = key
    audio.listen { [weak self] samples in
      Task { @MainActor in
        guard let self, self.listening == key else { return }
        if let turn = self.speech.append(samples) { self.send(turn) }
      }
    }
  }

  func finishTurn() {
    guard phase == .listening, !muted, let data = speech.finish() else { return }
    send(data)
  }

  private func listen() {
    detail = nil
    checkIn(.listening)
    WKInterfaceDevice.current().play(.start)
    microphone()
  }

  private func checkIn(_ phase: WristCallLink.Phase) {
    link.queue(.init(action: .read, destination: agent.destination, id: id), during: phase, after: .seconds(12))
    pump()
  }

  private func send(_ data: Data) {
    guard phase == .listening else { return }
    buffer = data
    turn += 1
    upload(0)
    microphone()
    WKInterfaceDevice.current().play(.click)
  }

  private func upload(_ part: Int) {
    let bytes = Data(buffer.prefix(WristCall.partSize))
    buffer.removeFirst(bytes.count)
    link.queue(.init(action: .audio, destination: agent.destination, id: id, turn: turn, part: part,
      audio: bytes, last: buffer.isEmpty), during: .thinking)
    pump()
  }

  private func advance(_ request: WristCall, _ reply: WristCallReply) {
    if let chat = reply.chat { self.chat = chat }
    if request.action == .start {
      guard let id = reply.id, !id.isEmpty else { return end("Can’t reach your Murmur.") }
      self.id = id
      return listen()
    }
    if request.turn == nil { return checkIn(phase) }
    if request.action == .audio, request.last == false { return upload((request.part ?? 0) + 1) }
    // The last upload can carry the first part of the answer.
    var part = request.action == .audio ? 0 : request.part ?? 0
    switch reply.state {
    case .thinking: detail = reply.step
    case .listening: return listen()
    case .speaking:
      guard let chunk = reply.audio, !chunk.isEmpty, part < 32 else { return end("Read the reply on your iPhone.") }
      buffer.append(chunk)
      if reply.last == true {
        play(buffer, reply)
        buffer = Data()
        return
      }
      part += 1
    case .phone: return end("Open Murmur on your iPhone to answer.")
    case .failed: return end("Call ended. Check your chat on your iPhone.")
    case .ended: return end()
    }
    link.queue(.init(action: .read, destination: agent.destination, id: id, turn: turn, part: part),
      during: .thinking, after: reply.state == .thinking ? .milliseconds(550) : .zero)
    pump()
  }

  private func play(_ bytes: Data, _ reply: WristCallReply) {
    let question = reply.question == true
    let bye = reply.bye == true
    let answer = "Open Murmur on your iPhone to answer."
    let read = "Read the full reply on your iPhone."
    detail = question ? answer : reply.more == true ? read : nil
    do {
      try audio.play(bytes) { [weak self] ok in
        Task { @MainActor in
          guard let self, self.phase == .speaking else { return }
          if question { return self.end(answer) }
          guard ok else { return self.end(read) }
          if bye { return self.end() }
          self.listen()
        }
      }
      checkIn(.speaking)
      WKInterfaceDevice.current().play(.directionUp)
    } catch { end(question ? answer : read) }
  }

  func end(_ message: String? = nil) {
    guard phase != .ended else { return }
    link.end()
    listening = nil
    speech = WristSpeech()
    buffer = Data()
    detail = message
    work?.cancel()
    check?.cancel()
    audio.stop()
    if let id { hangUp(id) }
    WKInterfaceDevice.current().play(.stop)
    if message == nil {
      Task {
        try? await Task.sleep(for: .seconds(1))
        close(self)
      }
    }
  }

  func done() {
    guard phase == .ended, detail != nil else { return }
    close(self)
  }

  private func hangUp(_ id: String) {
    let request = WristCall(action: .end, destination: agent.destination, id: id)
    let session = WCSession.default
    guard session.activationState == .activated, session.isReachable,
      let data = WristCall.message(WristRequest.call(owner: owner, request: request)) else { return }
    session.sendMessageData(data, replyHandler: { _ in }, errorHandler: nil)
  }

  // Both the timer and changes in reachability drive the same exchange.
  func pump() {
    check?.cancel()
    let session = WCSession.default
    let reachable = session.activationState == .activated && session.isReachable
    switch link.step(reachable: reachable) {
    case .idle: return
    case .end: end(link.unavailable ? "Can’t reach your Murmur." : "Can’t reach your iPhone.")
    case .wait(let delay):
      check = Task {
        try? await Task.sleep(for: delay)
        if !Task.isCancelled { pump() }
      }
    case let .send(request, key):
      guard let data = WristCall.message(WristRequest.call(owner: owner, request: request)) else {
        return end("Call ended. Try again.")
      }
      let starting = request.action == .start
      session.sendMessageData(data) { bytes in
        let result = try? PropertyListDecoder().decode(WristReply.self, from: bytes)
        Task { @MainActor in
          if self.phase == .ended, starting, case .call(let reply) = result, let id = reply.id {
            return self.hangUp(id)
          }
          self.receive(result ?? .problem(.update), key)
        }
      } errorHandler: { _ in
        Task { @MainActor in self.receive(.problem(.offline), key) }
      }
      pump()
    }
  }

  private func receive(_ reply: WristReply, _ key: UUID) {
    guard phase != .ended else { return }
    if reply == .problem(.offline) || reply == .problem(.unavailable) {
      link.failed(key, unavailable: reply == .problem(.unavailable))
      return pump()
    }
    guard let request = link.answered(key) else { return pump() }
    switch reply {
    case .call(let value): advance(request, value)
    case .problem(.noVoice): end("Choose a voice in Murmur on your iPhone.")
    case .problem(.changed): end("Call ended. Check your chat on your iPhone.")
    default: end("Open Murmur on your iPhone, then try again.")
    }
  }
}
