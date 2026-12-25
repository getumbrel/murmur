// What an agent at work looks like in the Dynamic Island and on the Lock Screen (…/live/DESIGN.md, section B, and its
// mock-ups, live-working.png): the agent's own Buddy in its own light (amber while it's asking first), "Scout is working",
// the chat's title under it, the running time, and Open once there's something to open. Plain values in, so each piece
// can be drawn anywhere (WorkActivityWidget.swift hands them over from the activity). Built the way the call's views
// are (CallViews.swift), with the same light, sizes and margins, and the same care for where iOS clips the island.

import SwiftUI
import MurmurKit

/// One moment of an agent's work, as the activity knows it.
struct WorkLook {
  enum Phase { case working, asking, done, waiting }

  var name: String
  var hue: Double
  var seed: String
  var title: String
  var since: Date?
  var phase: Phase
  /// Nothing has been heard for a while (no push came, the app was quit): it says so rather than show what may be over.
  var stale = false
  var activity = ""
  var link: URL?
  var detail: LiveDetail?
  var delivery: WorkState.Delivery?
  var deadline: Date?
  var receipt: String?
  var ended: Date?
  var canAct = false
  var hidden = false

  var length: String? {
    guard let ended, let since else { return nil }
    let s = max(0, Int(ended.timeIntervalSince(since)))
    return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
  }

  /// Lost touch: never for a finished one, which says so for its last quarter hour whatever happens.
  var due = false
  var feedbackWords: String?
  var lost: Bool { !due && (stale || delivery == .stale) && phase != .done }
  var asking: Bool { phase == .asking && !lost && delivery == nil }

  var pose: BuddyPose {
    if due { return .working }
    if lost { return .offline }
    if delivery != nil { return .working }
    switch phase {
    case .waiting: return .asleep
    case .working: return .working
    case .asking: return .waiting
    case .done: return .done
    }
  }

  /// "Scout is working", or, lost, what to do about it.
  var headline: String {
    if lost { return "Open Murmur to check" }
    if delivery == .telling { return "Telling \(name)…" }
    if delivery == .unreachable { return "Couldn’t reach \(name)" }
    if phase == .waiting { return action }
    return "\(name) \(action)"
  }

  var action: String {
    switch phase {
    case .waiting:
      guard let deadline, !due else { return "Asking again" }
      return "Asking again at \(deadline.formatted(date: .omitted, time: .shortened))"
    case .working: return "is working"
    case .asking: return "is asking first"
    case .done: return "is done"
    }
  }

  /// The time and the small glyphs, in a light tint of the agent's hue.
  var tint: Color { Oklch(0.86, 0.085, hue).color }
  /// Murmur's amber (its dark `--warning`): only while it's asking first.
  static let amber = Oklch(0.8, 0.15, 75).color
  /// What the light behind the Buddy is: its hue, amber while asking, nothing once lost.
  var light: (hue: Double, lightness: Double)? {
    if lost || phase == .waiting { return nil }
    return asking ? (74, 0.68) : (hue, 0.58)
  }
  /// The island's hairline round its edge.
  var keyline: Color { asking ? Self.amber : tint }

  /// VoiceOver: "Scout is working, Heat pump for an older house, 2 minutes".
  var spoken: Text {
    if lost { return Text(headline) }
    if phase == .working, let since { return Text("\(headline), \(title), ") + Text(since, style: .relative) }
    return Text("\(headline), \(title)")
  }
}

// ── Pieces ───────────────────────────────────────────────────────────────────

/// The Buddy with its light behind it, in a box the light stays inside (iOS clips the island's content a little inside its edge).
private struct WorkBuddy: View {
  let look: WorkLook
  let size: CGFloat
  /// The light's half width and height, and how far its middle sits from the Buddy's.
  var light: CGFloat
  var shift: CGSize = .zero
  var room: CGFloat?
  var strength = 1.0
  /// Lost touch in the island: asleep, dimmed.
  var dimmed = false

  var body: some View {
    ZStack {
      if let tone = look.light {
        HueLight(hue: tone.hue, radius: light, strength: strength, lightness: tone.lightness)
          .offset(shift)
          .transition(.opacity)
      }
      Group {
        if room == nil {
          BuddyView(hue: look.hue, seed: look.seed, state: look.pose, size: size)
        } else {
          SnugBuddy(hue: look.hue, seed: look.seed, state: look.pose, size: size)
        }
      }
      .opacity(dimmed && look.lost ? 0.55 : 1)
    }
    .frame(width: room ?? size, height: room ?? size)
    .animation(.smooth(duration: 0.3), value: look.pose)
  }
}

/// The running time, from when the turn began: the system's own timer, so it runs with nothing of the app's awake.
struct WorkTime: View {
  let since: Date
  let size: CGFloat
  let tint: Color

  var body: some View {
    Text(timerInterval: since...Date.distantFuture, countsDown: false)
      .contentTransition(.numericText(countsDown: false))
      .font(.system(size: size, weight: .semibold))
      .monospacedDigit()
      .foregroundStyle(tint)
      .lineLimit(1)
      .multilineTextAlignment(.trailing)
      // A running timer takes the room of its longest text: held to what it shows now (as the call's, CallTime).
      .frame(width: width, alignment: .trailing)
  }

  private var width: CGFloat {
    let s = max(0, Date().timeIntervalSince(since))
    let digits: CGFloat = s < 590 ? 3 : s < 3590 ? 4 : s < 35990 ? 5 : 6
    let colons: CGFloat = s < 3590 ? 1 : 2
    return ceil((digits * 0.62 + colons * 0.3) * size) + 1
  }
}

/// The chat's title in one line, truncated cleanly at the tail.
struct ChatTitle: View {
  let title: String
  let size: CGFloat

  var body: some View {
    Text(title.trimmingCharacters(in: .whitespacesAndNewlines))
      .font(.system(size: size))
      .foregroundStyle(.white.opacity(0.6))
      .lineLimit(1)
      .truncationMode(.tail)
  }
}

/// The trailing side of the compact island: the time while it works, a small amber hand while it asks, a check in the
/// hue's tint once it's done, a quiet moon once lost.
struct WorkTrailing: View {
  @Environment(\.narrowIsland) private var narrow
  let look: WorkLook

  var body: some View {
    Group {
      if look.lost || look.due || look.delivery != nil || (look.phase == .working && look.since == nil) {
        Image(systemName: "moon.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white.opacity(0.38))
      } else {
        switch look.phase {
        case .waiting:
          if let deadline = look.deadline {
            Countdown(deadline: deadline, narrow: narrow)
          } else {
            Image(systemName: "moon.fill")
          }
        case .working:
          if let since = look.since {
            if narrow { NarrowTime(since: since, tint: look.tint) }
            else { WorkTime(since: since, size: 15, tint: look.tint) }
          }
        case .asking: Image(systemName: "hand.raised.fill").font(.system(size: 16, weight: .semibold)).foregroundStyle(WorkLook.amber)
        case .done: Image(systemName: "checkmark").font(.system(size: 14, weight: .bold)).foregroundStyle(look.tint)
        }
      }
    }
    .offset(x: narrow ? 2.5 : 0, y: narrow ? drop : 0)
    .contentTransition(.opacity)
    .accessibilityHidden(true)
    .modifier(LiveMotion(pose: look.pose))
  }

  // The glyphs and the clock have different cap heights. Give their ink the same bottom inset.
  private var drop: CGFloat {
    if look.lost || look.due || look.delivery != nil || (look.phase == .working && look.since == nil) { return 3 }
    switch look.phase {
    case .working, .waiting: return 5
    case .asking: return 1
    case .done: return 3.5
    }
  }
}

// ── The island ───────────────────────────────────────────────────────────────

/// Compact, leading: the Buddy, 24 points, on a faint glow of its hue (amber while asking; asleep and dimmed once lost).
struct CompactWorkBuddy: View {
  @Environment(\.privateCard) private var privacy
  @Environment(\.narrowIsland) private var narrow
  let look: WorkLook

  var body: some View {
    // The leading region is as big as what's in it, and clips there: the light fits a box a little bigger than the Buddy.
    WorkBuddy(look: look, size: 24, light: 18, room: 36, strength: 0.85, dimmed: true)
      .padding(.leading, -6)
      .offset(narrow ? look.pose.upright(seed: look.seed) : .zero)
      .accessibilityElement()
      .accessibilityLabel(privacy || look.hidden ? Text("Murmur") : look.spoken)
      .modifier(LiveMotion(pose: look.pose))
  }
}

/// Minimal: the Buddy alone, 22 points, its light amber while it's asking.
struct MinimalWorkBuddy: View {
  @Environment(\.privateCard) private var privacy
  let look: WorkLook

  var body: some View {
    WorkBuddy(look: look, size: 22, light: 18, room: 36, strength: 0.85, dimmed: true)
      .accessibilityElement()
      .accessibilityLabel(privacy || look.hidden ? Text("Murmur") : look.spoken)
      .modifier(LiveMotion(pose: look.pose))
  }
}

struct Countdown: View {
  let deadline: Date
  var narrow = false

  var body: some View {
    Text(timerInterval: min(Date(), deadline)...deadline, countsDown: true)
      .font(.system(size: narrow ? 12 : 15, weight: .semibold))
      .monospacedDigit()
      .contentTransition(.numericText(countsDown: true))
      .foregroundStyle(.white.opacity(0.8))
      .lineLimit(1)
      .minimumScaleFactor(narrow ? 0.5 : 0.75)
      .multilineTextAlignment(.center)
      .frame(width: narrow ? 29 : (deadline.timeIntervalSinceNow >= 3600 ? 62 : 45))
  }
}

struct WorkCard: View {
  @Environment(\.privateCard) private var privacy
  @Environment(\.isLuminanceReduced) private var dim
  let look: WorkLook
  let expanded: Bool
  var part: CardPart = .both

  private var hidden: Bool { privacy || look.hidden }
  private var request: LiveAsk? { look.asking && !hidden ? look.detail?.ask : nil }
  private var waiting: Bool { !look.lost && look.phase == .waiting }
  private var feedback: Bool { !look.lost && !look.due && look.delivery != nil }
  private var offer: CommandFit? {
    guard look.canAct, let request, request.offersAnswers else { return nil }
    return CommandFit(name: look.name, words: request.words, call: false, expanded: expanded)
  }

  var body: some View {
    CardLayout(part: part, offer: offer) { fits in
      HStack(alignment: .top, spacing: 0) {
        WorkBuddy(look: look, size: 46, light: 39, shift: CGSize(width: 3, height: 4), strength: expanded ? 1 : 0)
          .padding(.trailing, 9)
        VStack(alignment: .leading, spacing: 2) {
          Headline(name: name, action: action, expanded: expanded)
            .privacySensitive(!hidden && !look.lost)
          if !hidden && !look.lost { detail(fits) }
        }
        .frame(maxWidth: .infinity, minHeight: 46, alignment: .topLeading)
        if !feedback && !(fits && look.phase == .asking) && !look.due || (hidden && feedback) {
          trailing(fits).frame(height: 46).padding(.leading, 9)
        }
      }
    } actions: { fits in
      if feedback && !hidden {
        Feedback(name: look.name, failed: look.delivery == .unreachable, tint: look.tint, link: look.link)
      } else if fits, let request {
        Answers(activity: look.activity, receipt: request.receipt)
      } else if waiting && !look.due && !hidden && look.canAct, let receipt = look.receipt {
        HStack(spacing: 10) {
          LiveButton("Cancel", .cancel, look.activity, receipt)
          if look.detail?.wait?.now != false {
            LiveButton("Try now", .now, look.activity, receipt, primary: look.tint)
          }
        }
      }
    }
    .background(alignment: .topLeading) {
      if !expanded, !dim, let tone = look.light {
        HueLight(hue: tone.hue, radius: 180, strength: lockScreenLight, lightness: tone.lightness)
          .offset(x: 30 - 180, y: 6 - 180)
      }
    }
    .modifier(LiveMotion(pose: look.pose))
  }

  @ViewBuilder private func detail(_ fits: Bool) -> some View {
    if waiting {
      HStack(spacing: 0) {
        Text(verbatim: look.name).layoutPriority(1)
        if !look.title.isEmpty { Text(verbatim: " · " + look.title) }
      }
      .font(.system(size: expanded ? 13 : 15))
      .foregroundStyle(.white.opacity(0.65))
      .lineLimit(1)
      .privacySensitive()
      .replaceLine(look.name + look.title)
    } else if let words = request?.words ?? look.feedbackWords {
      if fits || feedback {
        CommandLineText(words: words, expanded: expanded)
      } else {
        Text(verbatim: words).font(.system(size: expanded ? 13 : 15))
          .foregroundStyle(.white.opacity(0.75)).lineLimit(2).privacySensitive().replaceLine(words)
      }
    } else if look.phase != .asking {
      let line = look.detail?.doing ?? look.title
      ChatTitle(title: line, size: expanded ? 13 : 15).privacySensitive().replaceLine(line)
    }
  }

  private var name: String {
    if look.lost || (hidden && feedback) { return "Open Murmur to check" }
    if waiting { return hidden ? "Asking again" : look.action }
    return hidden ? "Murmur" : look.name
  }

  private var action: String { look.lost || waiting || (hidden && feedback) ? "" : look.action }

  @ViewBuilder private func trailing(_ fits: Bool) -> some View {
    if look.lost || (hidden && feedback) {
      OpenLink(url: look.link, tint: look.tint)
    } else if !feedback {
      switch look.phase {
      case .working:
        if let since = look.since { WorkTime(since: since, size: expanded ? 15 : 17, tint: look.tint) }
      case .asking:
        if !fits { OpenLink(url: look.link, tint: WorkLook.amber) }
      case .done:
        HStack(spacing: 6) {
          if let length = look.length { Text(length).monospacedDigit().foregroundStyle(look.tint) }
          OpenLink(url: look.link, tint: look.tint)
        }
      case .waiting:
        if !look.due {
          if let deadline = look.deadline, look.canAct, !hidden {
            HStack(spacing: 3) {
              Image(systemName: "moon.fill").font(.system(size: 12))
              Countdown(deadline: deadline)
            }
            .foregroundStyle(.white.opacity(0.65))
          } else {
            OpenLink(url: look.link, tint: look.tint)
          }
        }
      }
    }
  }
}
