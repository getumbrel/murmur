// What the watch can ask for. Only the phone knows how to reach Murmur.
import Foundation

public enum WristRequest: Codable, Equatable, Sendable {
  case read
  case view(WristPlace)
  case sealed(key: String, message: String)
  case call(owner: String, request: WristCall)
  case send(owner: String, destination: String, text: String)
  // A phone that only knows how to start chats must reject a reply.
  case reply(owner: String, destination: String, chat: String, after: String, text: String)

  public static func message(_ draft: String) -> String? {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    return !text.isEmpty && text.utf8.count <= 4096 ? text : nil
  }
}

// A thread groups notifications. Only the link also tells us whose chat
// this is. Never open a same-named chat on another Murmur or connection.
public struct WristPlace: Codable, Equatable, Sendable {
  let murmur: String
  let hermes: String
  let profile: String
  let chat: String

  init(murmur: String, hermes: String, profile: String, chat: String) {
    self.murmur = murmur
    self.hermes = hermes
    self.profile = profile
    self.chat = chat
  }

  init?(murmur: String?, hermes: String?, href: String?, thread: String?) {
    guard let murmur, !murmur.isEmpty, let hermes, !hermes.isEmpty,
      let href, href.hasPrefix("/chat/"), href.utf8.count <= 2048,
      let url = URLComponents(string: href, encodingInvalidCharacters: false),
      url.queryItems?.allSatisfy({ $0.name != "hermes" || $0.value == hermes }) != false
    else { return nil }
    let parts = url.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
    guard parts.count == 4, let profile = parts[2].removingPercentEncoding, let chat = parts[3].removingPercentEncoding,
      [profile, chat].allSatisfy({ !$0.isEmpty && $0 != "." && $0 != ".." && !$0.contains("/") && !$0.contains("\\")
        && $0.rangeOfCharacter(from: .controlCharacters) == nil }),
      thread?.isEmpty != false || thread == "murmur:chat:" + chat else { return nil }
    self.init(murmur: murmur, hermes: hermes, profile: profile, chat: chat)
  }
}

public enum WristReply: Codable, Equatable, Sendable {
  case home(owner: String, agent: WristAgent)
  case call(WristCallReply)
  case sent(String)
  case problem(Problem)

  public enum Problem: String, Codable, Sendable {
    case connect, noAgent, noVoice, changed, chatChanged, openPhone, update, unavailable, offline, slow, uncertain
  }
}

public struct WristAgent: Codable, Equatable, Sendable {
  public enum State: String, Codable, Sendable {
    case idle, working, waiting, unknown
  }

  public struct Chat: Codable, Identifiable, Equatable, Sendable {
    public let id: String
    public let title: String
    public let reply: String?
    public let replyTo: String?
    public let state: State

    var canReply: Bool { state == .idle && reply != nil && replyTo?.isEmpty == false }
  }

  public let destination: String
  public let name: String
  public let seed: String
  public let hue: Double
  public let state: State
  public internal(set) var canCall: Bool?
  public internal(set) var chats: [Chat]
  var hermes: String?
  var murmur: String?

  func place(_ chat: String?) -> WristPlace? {
    guard let chat, let hermes, let murmur else { return nil }
    return WristPlace(murmur: murmur, hermes: hermes, profile: seed, chat: chat)
  }
}

struct WristSent {
  let chat: String
  let after: String?
  private let at = ContinuousClock.now
  var recent: Bool { ContinuousClock.now - at < .seconds(60) }

  func answered(in agent: WristAgent) -> Bool {
    guard let latest = agent.chats.first(where: { $0.id == chat }), latest.reply != nil else { return false }
    guard let after else { return true }
    return latest.replyTo != nil && latest.replyTo != after
  }
}

// The link can still be waking when activation finishes. A reachability
// change can prompt a read, but only an answer starts the clock afresh.
struct WristReading {
  enum Step { case ignore, read, wait, offline }
  private(set) var active = false
  private var missing: ContinuousClock.Instant?

  mutating func visible(_ visible: Bool) {
    active = visible
    missing = nil
  }

  mutating func answered() { missing = nil }

  mutating func check(reachable: Bool, now: ContinuousClock.Instant = .now) -> Step {
    guard active else { return .ignore }
    if reachable { return .read }
    if let missing, now - missing >= .seconds(5) { return .offline }
    if missing == nil { missing = now }
    return .wait
  }
}

// Keep audio binary over the live link. Only the phone's HTTP request uses
// base64. Leave room for the envelope below 64 KiB in both directions.
public struct WristCall: Codable, Equatable, Sendable {
  public static let partSize = 60_000
  public static let limit = 63 * 1024
  static let jsonLimit = 84 * 1024
  public enum Action: String, Codable, Sendable { case start, audio, read, end }

  let action: Action
  let destination: String
  var id: String?
  var turn: Int?
  var part: Int?
  var audio: Data?
  var last: Bool?
  var start: String?

  public static func message<T: Encodable>(_ value: T) -> Data? {
    let encoder = PropertyListEncoder()
    encoder.outputFormat = .binary
    guard let data = try? encoder.encode(value), data.count <= limit else { return nil }
    return data
  }

  var encoded: Data? {
    guard (audio?.count ?? 0) <= Self.partSize else { return nil }
    let encoder = JSONEncoder()
    encoder.outputFormatting = .withoutEscapingSlashes
    guard let data = try? encoder.encode(self), data.count <= Self.jsonLimit else { return nil }
    return data
  }
}

public struct WristCallReply: Codable, Equatable, Sendable {
  public enum State: String, Codable, Sendable { case listening, thinking, speaking, phone, failed, ended }
  let state: State
  let id: String?
  let step: String?
  let audio: Data?
  let last: Bool?
  let bye: Bool?
  let question: Bool?
  let more: Bool?
  let chat: String?
}

// One outstanding part, read or check-in. Losing the link never changes
// whose turn it is. Only an answer buys another 45 seconds (Murmur allows 55).
struct WristCallLink {
  enum Phase { case connecting, listening, thinking, speaking, ended }
  enum Step: Equatable {
    case idle, wait(Duration), send(WristCall, UUID), end
  }

  private(set) var phase = Phase.connecting
  private(set) var reconnecting = false
  private(set) var unavailable = false
  private var pending: WristCall?
  private var attempt: UUID?
  private var due = ContinuousClock.now
  private var expires: ContinuousClock.Instant?
  private var missing: ContinuousClock.Instant?
  private var offline = false
  private var delay: Duration = .milliseconds(500)

  mutating func queue(_ request: WristCall, during phase: Phase, after delay: Duration = .zero, now: ContinuousClock.Instant = .now) {
    guard self.phase != .ended else { return }
    self.phase = phase
    // Playback can finish while a check-in is still on its way.
    if pending == request { return }
    pending = request
    attempt = nil
    due = now + delay
    if expires == nil { expires = now + .seconds(45) }
  }

  mutating func step(reachable: Bool, now: ContinuousClock.Instant = .now) -> Step {
    guard let pending, let expires else { return .idle }
    guard now < expires else { return .end }
    if !reachable {
      offline = true
      unavailable = false
      if missing == nil { missing = now }
    } else if offline {
      // Retry immediately, including a check-in that wasn't due yet.
      offline = false
      attempt = nil
      due = now
    } else if let attempt, now >= due {
      failed(attempt, now: now)
    }
    var wake = expires
    if let missing {
      reconnecting = now - missing >= .seconds(2)
      if !reconnecting { wake = min(wake, missing + .seconds(2)) }
    }
    if offline { return .wait(min(wake - now, .seconds(2))) }
    if now < due { return .wait(min(wake, due) - now) }
    let key = UUID()
    attempt = key
    due = now + .seconds(14)  // The phone allows its own request 12 seconds.
    return .send(pending, key)
  }

  mutating func failed(_ key: UUID, unavailable: Bool = false, now: ContinuousClock.Instant = .now) {
    guard key == attempt else { return }
    attempt = nil
    self.unavailable = unavailable
    if missing == nil { missing = now }
    due = now + delay
    delay = min(delay * 2, .seconds(4))
  }

  mutating func answered(_ key: UUID, now: ContinuousClock.Instant = .now) -> WristCall? {
    guard key == attempt, let expires, now < expires else { return nil }
    defer { pending = nil }
    attempt = nil
    missing = nil
    reconnecting = false
    unavailable = false
    delay = .milliseconds(500)
    self.expires = now + .seconds(45)
    return pending
  }

  mutating func end() {
    phase = .ended
    pending = nil
    attempt = nil
    reconnecting = false
  }
}

/// One watch microphone, already downmixed to 16 kHz. Like the phone,
/// keep the first syllable, learn the room and ignore an isolated click.
struct WristSpeech {
  private var floor: Float = 0.004
  private var level: Float = 0
  private var steady = 0
  private var lead = [Data]()
  private var sound = Data()
  private var spoken = 0
  private var pause = 0
  private var frame = [Float]()

  mutating func append(_ samples: [Float]) -> Data? {
    for sample in samples {
      frame.append(sample.isFinite ? sample : 0)
      guard frame.count == 320 else { continue }  // 20 ms
      let rms = sqrt(frame.reduce(Float(0)) { $0 + $1 * $1 } / Float(frame.count))
      let loud = rms > max(0.012, floor * 3)
      let bytes = Data(frame.map(Self.encode))
      frame.removeAll(keepingCapacity: true)
      if spoken == 0 {
        if !loud {
          floor = floor * 0.97 + rms * 0.03
          lead.append(bytes)
          if lead.count > 20 { lead.removeFirst() }
          continue
        }
        for part in lead { sound.append(part) }
        lead.removeAll()
      }
      sound.append(bytes)
      if loud {
        spoken += 1
        pause = 0
        // A low hum can be louder than the room we started in. Count it
        // as quiet only once it has held steady for a whole pause.
        if steady == 0 || abs(rms - level) > level * 0.15 {
          level = rms
          steady = 0
        }
        steady += 1
        if steady == 38 && level < 0.05 {
          floor = level
          spoken -= steady
          pause = steady
        }
      } else {
        steady = 0
        pause += 1
      }
      if pause >= 38 || sound.count >= 960_000 {
        if let turn = finish() { return turn }
      }
    }
    return nil
  }

  mutating func finish() -> Data? {
    defer { self = WristSpeech(floor: floor) }
    return spoken >= 14 ? sound : nil
  }

  // G.711 µ-law companding. Keep the speech bandwidth of the 16 kHz input.
  private static func encode(_ sample: Float) -> UInt8 {
    let level = min(32635, Int(min(abs(sample), 1) * 32768)) + 132
    let exponent = Int.bitWidth - 8 - level.leadingZeroBitCount
    let mantissa = (level >> (exponent + 3)) & 15
    let sign = sample < 0 ? 128 : 0
    return ~UInt8(sign | (exponent << 4) | mantissa)
  }
}
