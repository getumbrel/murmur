import AVFoundation
import SwiftUI
import WatchConnectivity
import WatchKit

@MainActor
final class Call: ObservableObject {
  enum Phase: Equatable {
    case connecting, listening, thinking, speaking, ended
  }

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
  @Published private(set) var phase = Phase.connecting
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
        if WKApplication.shared().applicationState == .active && WCSession.default.isReachable { break }
        try? await Task.sleep(for: .milliseconds(100))
        guard phase == .connecting else { return }
      }
      guard WKApplication.shared().applicationState == .active else { return end("Raise your wrist and call again.") }
      do {
        try audio.start { [weak self] in
          Task { @MainActor in self?.end("Call interrupted.") }
        }
      } catch { return end("Can’t use the microphone. Try again.") }
      let reply = await ask(.init(action: .start, destination: agent.destination))
      guard let id = reply?.id, !id.isEmpty else { return end("Can’t reach your Murmur.") }
      self.id = id
      guard phase != .ended else { return hangUp() }
      listen()
      check = Task {
        while !Task.isCancelled {
          try? await Task.sleep(for: .seconds(12))
          if !Task.isCancelled && phase != .thinking {
            _ = await ask(.init(action: .read, destination: agent.destination, id: id))
          }
        }
      }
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
    phase = .listening
    WKInterfaceDevice.current().play(.start)
    microphone()
  }

  private func send(_ data: Data) {
    guard let id else { return }
    phase = .thinking
    microphone()
    WKInterfaceDevice.current().play(.click)
    turn += 1
    work = Task {
      let size = WristCall.partSize
      var first: WristCallReply?
      for offset in stride(from: 0, to: data.count, by: size) {
        let end = min(data.count, offset + size)
        guard !Task.isCancelled else { return }
        first = await ask(.init(action: .audio, destination: agent.destination,
          id: id, turn: turn, part: offset / size, audio: data.subdata(in: offset..<end), last: end == data.count))
        if first == nil { return }
      }
      var bytes = Data()
      var part = 0
      while !Task.isCancelled && phase == .thinking {
        if first == nil {
          first = await ask(.init(action: .read, destination: agent.destination, id: id, turn: turn, part: part))
        }
        guard let reply = first, !Task.isCancelled else { return }
        first = nil
        switch reply.state {
        case .thinking:
          detail = reply.step
          try? await Task.sleep(for: .milliseconds(550))
        case .listening: return listen()
        case .speaking:
          guard let chunk = reply.audio, !chunk.isEmpty, part < 32 else { return end("Read the reply on your iPhone.") }
          bytes.append(chunk)
          if reply.last == true { return play(bytes, reply) }
          part += 1
        case .phone: return end("Open Murmur on your iPhone to answer.")
        case .failed: return end("Call ended. Check your chat on your iPhone.")
        case .ended: return end()
        }
      }
    }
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
      phase = .speaking
      WKInterfaceDevice.current().play(.directionUp)
    } catch { end(question ? answer : read) }
  }

  func end(_ message: String? = nil) {
    guard phase != .ended else { return }
    phase = .ended
    detail = message
    work?.cancel()
    check?.cancel()
    audio.stop()
    hangUp()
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

  private func hangUp() {
    guard let id else { return }
    self.id = nil
    Task { _ = await ask(.init(action: .end, destination: agent.destination, id: id)) }
  }

  // Reachability can stay true long after a phone goes away. Stop even
  // when neither the reply nor a change in reachability makes it back.
  private func ask(_ request: WristCall) async -> WristCallReply? {
    let session = WCSession.default
    guard session.isReachable, let data = WristCall.message(WristRequest.call(owner: owner, request: request))
    else { end("Can’t reach your iPhone."); return nil }
    let reply: WristReply = await withCheckedContinuation { continuation in
      var waiting = true
      let finish: @MainActor (WristReply) -> Void = { value in
        guard waiting else { return }
        waiting = false
        continuation.resume(returning: value)
      }
      let deadline = Task {
        try? await Task.sleep(for: .seconds(16))
        if !Task.isCancelled { finish(.problem(.offline)) }
      }
      session.sendMessageData(data) { bytes in
        let result = try? PropertyListDecoder().decode(WristReply.self, from: bytes)
        Task { @MainActor in
          deadline.cancel()
          finish(result ?? .problem(.update))
        }
      } errorHandler: { _ in
        Task { @MainActor in
          deadline.cancel()
          finish(.problem(.offline))
        }
      }
    }
    switch reply {
    case .call(let value): return value
    case .problem(.offline): end("Can’t reach your iPhone.")
    case .problem(.unavailable): end("Can’t reach your Murmur.")
    case .problem(.noVoice): end("Choose a voice in Murmur on your iPhone.")
    case .problem(.changed): end("Call ended. Check your chat on your iPhone.")
    default: end("Open Murmur on your iPhone, then try again.")
    }
    return nil
  }
}
