// The two things the watch can ask for. Only the phone knows how to reach Murmur.
import Foundation

public enum WristRequest: Codable, Equatable, Sendable {
  case read
  case send(owner: String, destination: String, text: String)

  public static func message(_ draft: String) -> String? {
    let text = draft.trimmingCharacters(in: .whitespacesAndNewlines)
    return !text.isEmpty && text.utf8.count <= 4096 ? text : nil
  }
}

public enum WristReply: Codable, Equatable, Sendable {
  case home(owner: String, agent: WristAgent)
  case sent(String)
  case problem(Problem)

  public enum Problem: String, Codable, Sendable {
    case connect, noAgent, changed, openPhone, update, unavailable, offline, slow, uncertain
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
    public let state: State
  }

  public let destination: String
  public let name: String
  public let seed: String
  public let hue: Double
  public let state: State
  public let chats: [Chat]
}
