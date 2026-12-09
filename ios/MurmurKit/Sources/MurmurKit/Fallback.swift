// When none of Murmur's own relays can be reached (docs/ANYWHERE.md, "When
// Murmur's relays are out of reach"). The twin of server/anywhere-fallback.ts.
//
// The library moves between Murmur's three relays by itself, so one failing
// is nothing to do here. All three failing at once is: then, after a while,
// the library's makers' public relays are added to the ones the endpoint may
// use, and once Murmur's own answer again, steadily, they're taken away.
// They're never simply in the list: the library picks the quickest, so every
// phone would be on them every day, and they're for hobby use.
//
// A phone with no internet at all has none of Murmur's relays at home either.
// So before it falls back it asks, and falls back only when a public relay
// answers and either none of Murmur's own does, or they've answered at every
// look for two minutes and still none has become home (they're up, but turning
// this one away). When nothing answers, the network is down, and it asks again
// next time.
//
// The app keeps to the same rule as Murmur's server (Away.swift), though it
// needn't for the two to meet: a Murmur on any relay is found by its id.

import Foundation

/// The rule, with no clock or network of its own: it's told what the endpoint's home is, what asking the relays found,
/// and the time, and says what to do. It starts with nothing home yet, as an endpoint does.
public struct Fallback: Sendable {
  public enum Step: Equatable, Sendable {
    /// Add the public relays.
    case fallBack
    /// Take them away again.
    case goBack
  }

  /// How long none of Murmur's own relays is home before the public ones are added.
  public static let down: TimeInterval = 2 * 60
  /// How long Murmur's own must answer, every time they're asked, before the public ones are let go.
  public static let up: TimeInterval = 3 * 60
  /// The most that wait grows to, each time going back didn't last.
  public static let upMost: TimeInterval = 60 * 60
  /// How long Murmur's own have to stay home after going back for it to have lasted.
  public static let held: TimeInterval = 10 * 60
  /// How often to look, and, when it's about to fall back or while the public ones are in use, to ask whether relays answer.
  public static let every: TimeInterval = 30

  /// The public relays are in use.
  public private(set) var using = false
  private let ours: [String]
  /// One of ours is home right now; since when none has been.
  private var ourHome = false
  private var lostSince: Date?
  /// Since when ours have answered every time they were asked (while the public ones are in use).
  private var answeringSince: Date?
  /// When it last went back, until that has lasted; and how long ours must answer before going back.
  private var backAt: Date?
  private var patience = Fallback.up
  /// What asking found when it was last due to fall back: a reason to, and a public relay that answered.
  private var confirmed = false
  /// Since when ours have answered at every look while it was due, with none of them home (they're turning it away).
  private var refusedSince: Date?
  /// A public relay that's well known, where the library's own list of them can't be had.
  public static let aPublicRelay = "https://euc1-1.relay.n0.iroh.link./"

  public init(ours: [String] = Gate.relays, now: Date) {
    self.ours = ours
    lostSince = now
  }

  /// The relays the endpoint is at home on now.
  public mutating func home(_ relays: [String], at now: Date) {
    ourHome = relays.contains { Fallback.isOurs($0, ours) }
    if ourHome {
      lostSince = nil
      refusedSince = nil
    } else if lostSince == nil {
      lostSince = now
    }
  }

  /// Whether any of ours answered just now, while the public ones are in use.
  public mutating func answered(_ yes: Bool, at now: Date) {
    answeringSince = yes ? (answeringSince ?? now) : nil
  }

  /// It would fall back now, if asking the relays says it's ours that are out of reach and not the network.
  public func due(at now: Date) -> Bool {
    guard !using, let lost = lostSince else { return false }
    return now.timeIntervalSince(lost) >= Fallback.down
  }

  /// What asking found, when it was due: whether any of ours answered, and whether any public one did.
  public mutating func checked(ours own: Bool, anyPublic: Bool, at now: Date) {
    refusedSince = own ? (refusedSince ?? now) : nil
    // None of ours answers; or they do, and have at every look for two minutes, and none has become home.
    confirmed = anyPublic && (!own || now.timeIntervalSince(refusedSince ?? now) >= Fallback.down)
  }

  /// What to do now, if anything.
  public mutating func step(at now: Date) -> Step? {
    if !using, let back = backAt, ourHome, now.timeIntervalSince(back) >= Fallback.held {
      backAt = nil
      patience = Fallback.up
    }
    // (Asked afresh each time: nothing answering is a network that's down, which is no reason, and still counts as lost.)
    let fallBack = confirmed && due(at: now)
    confirmed = false
    if fallBack {
      using = true
      answeringSince = nil
      refusedSince = nil
      // Going back didn't last (ours stopped answering, or answer but still won't carry it): it waits longer next time.
      if backAt != nil { patience = min(patience * 2, Fallback.upMost) }
      backAt = nil
      return .fallBack
    }
    if using, let since = answeringSince, now.timeIntervalSince(since) >= patience {
      using = false
      answeringSince = nil
      backAt = now
      // Ours have as long again to become home before it falls back once more.
      lostSince = ourHome ? nil : now
      refusedSince = nil
      return .goBack
    }
    return nil
  }

  /// Whether a relay is one of `ours`, by its host, without the dot the library sometimes ends one with.
  static func isOurs(_ relay: String, _ ours: [String]) -> Bool {
    func host(_ url: String) -> String? {
      guard let host = URL(string: url)?.host?.lowercased() else { return nil }
      return host.hasSuffix(".") ? String(host.dropLast()) : host
    }
    guard let mine = host(relay) else { return false }
    return ours.contains { host($0) == mine }
  }

  /// Whether any of these relays answers its probe (`/ping`, which the library asks too), soon.
  public static func answering(_ relays: [String] = Gate.relays) async -> Bool {
    await withTaskGroup(of: Bool.self) { group in
      for relay in relays { group.addTask { await answers(relay) } }
      for await yes in group where yes {
        group.cancelAll()
        return true
      }
      return false
    }
  }

  private static let session = URLSession(configuration: .ephemeral)

  private static func answers(_ relay: String) async -> Bool {
    guard let url = URL(string: relay)?.appendingPathComponent("ping") else { return false }
    let request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 5)
    guard let (_, response) = try? await session.data(for: request) else { return false }
    return (response as? HTTPURLResponse)?.statusCode == 200
  }
}
