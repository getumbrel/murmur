// What an agent at work looks like in the Dynamic Island and on the Lock Screen (…/live/DESIGN.md, section B, and its
// mock-ups, live-working.png): the agent's own Buddy in its own light (amber while it's asking first), "Scout is working",
// the chat's title under it, the running time, and Open once there's something to open. Plain values in, so each piece
// can be drawn anywhere (WorkActivityWidget.swift hands them over from the activity). Built the way the call's views
// are (CallViews.swift), with the same light, sizes and margins, and the same care for where iOS clips the island.

import SwiftUI
#if canImport(UIKit)
  import UIKit
  private typealias SystemFont = UIFont
#else
  import AppKit
  private typealias SystemFont = NSFont
#endif

/// One moment of an agent's work, as the activity knows it.
struct WorkLook {
  enum Phase { case working, asking, done }

  var name: String
  var hue: Double
  var seed: String
  var title: String
  var since: Date
  var phase: Phase
  /// Nothing has been heard for a while (no push came, the app was quit): it says so rather than show what may be over.
  var stale = false

  /// Lost touch: never for a finished one, which says so for its last quarter hour whatever happens.
  var lost: Bool { stale && phase != .done }
  var asking: Bool { phase == .asking && !lost }

  var pose: BuddyPose {
    if lost { return .offline }
    switch phase {
    case .working: return .working
    case .asking: return .waiting
    case .done: return .done
    }
  }

  /// "Scout is working", or, lost, what to do about it.
  var headline: String {
    if lost { return "Open Murmur to see how \(name) is doing." }
    switch phase {
    case .working: return "\(name) is working"
    case .asking: return "\(name) is asking first"
    case .done: return "\(name) is done"
    }
  }

  /// The time and the small glyphs, in a light tint of the agent's hue.
  var tint: Color { Oklch(0.86, 0.085, hue).color }
  /// Murmur's amber (its dark `--warning`): only while it's asking first.
  static let amber = Oklch(0.8, 0.15, 75).color
  /// What the light behind the Buddy is: its hue, amber while asking, nothing once lost.
  var light: (hue: Double, lightness: Double)? {
    if lost { return nil }
    return asking ? (74, 0.68) : (hue, 0.58)
  }
  /// The island's hairline round its edge.
  var keyline: Color { asking ? Self.amber : tint }

  /// VoiceOver: "Scout is working, Heat pump for an older house, 2 minutes".
  var spoken: Text {
    if lost { return Text(headline) }
    if phase == .working { return Text("\(headline), \(title), ") + Text(since, style: .relative) }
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
      BuddyView(hue: look.hue, seed: look.seed, state: look.pose, size: size)
        .opacity(dimmed && look.lost ? 0.55 : 1)
    }
    .frame(width: room ?? size, height: room ?? size)
    .animation(.easeOut(duration: 0.3), value: look.pose)
  }
}

/// The running time, from when the turn began: the system's own timer, so it runs with nothing of the app's awake.
struct WorkTime: View {
  let since: Date
  let size: CGFloat
  let tint: Color

  var body: some View {
    Text(timerInterval: since...Date.distantFuture, countsDown: false)
      .font(.system(size: size, weight: .semibold))
      .monospacedDigit()
      .foregroundStyle(tint)
      .lineLimit(1)
      // A running timer takes the room of its longest text: held to what it shows now (as the call's, CallTime).
      .frame(width: width, alignment: .trailing)
  }

  private var width: CGFloat {
    let s = Date().timeIntervalSince(since)
    let digits: CGFloat = s < 590 ? 3 : s < 3590 ? 4 : 5
    let colons: CGFloat = s < 3590 ? 1 : 2
    return ceil((digits * 0.62 + colons * 0.3) * size) + 1
  }
}

/// The chat's title in one line, cut with a proper ellipsis straight after the last word it keeps ("Heat pump for an
/// older…", never "older …"), at whatever width it's given.
struct ChatTitle: View {
  let title: String
  let size: CGFloat

  var body: some View {
    GeometryReader { room in
      Text(Self.fit(title, in: room.size.width, size: size))
        .font(.system(size: size))
        .foregroundStyle(.white.opacity(0.6))
        .lineLimit(1)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    .frame(height: ceil(size * 1.34))
  }

  /// The title, or as much of it as fits with an ellipsis, measured in the system font at that size.
  static func fit(_ title: String, in width: CGFloat, size: CGFloat) -> String {
    let font = SystemFont.systemFont(ofSize: size)
    let measure = { (text: String) in ceil((text as NSString).size(withAttributes: [.font: font]).width) }
    let whole = title.trimmingCharacters(in: .whitespacesAndNewlines)
    guard width > 0, measure(whole) > width else { return whole }
    let characters = Array(whole)
    var lo = 0, hi = characters.count
    var best = "…"
    while lo <= hi {
      let mid = (lo + hi) / 2
      // No space (or dangling punctuation) left before the ellipsis.
      let kept = String(characters.prefix(mid)).trimmingCharacters(in: .whitespacesAndNewlines.union(.init(charactersIn: ",;:-–—")))
      let candidate = kept + "…"
      if measure(candidate) <= width {
        best = candidate
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return best
  }
}

/// What the agent is doing, over the chat's title; lost, the one line of what to do, on two lines if it needs them.
private struct WorkTitle: View {
  let look: WorkLook
  let nameSize: CGFloat
  let lineSize: CGFloat

  var body: some View {
    if look.lost {
      Text(look.headline)
        .font(.system(size: lineSize))
        .foregroundStyle(.white.opacity(0.9))
        .lineLimit(2)
        .fixedSize(horizontal: false, vertical: true)
    } else {
      VStack(alignment: .leading, spacing: 2) {
        // Whole words before a cut: on a narrow card (a folding iPhone's outer screen, beside Open) it closes up and
        // comes down a size rather than lose its last word ("Scout is askin…").
        Text(look.headline)
          .font(.system(size: nameSize, weight: .semibold))
          .foregroundStyle(.white)
          .lineLimit(1)
          .allowsTightening(true)
          .minimumScaleFactor(0.8)
          .contentTransition(.opacity)
        ChatTitle(title: look.title, size: lineSize)
      }
    }
  }
}

/// Open: a capsule, amber while it's asking, the agent's own colour once it's done, its word in near black.
struct OpenFace: View {
  let look: WorkLook

  var body: some View {
    Text("Open")
      .font(.system(size: 15, weight: .semibold))
      .foregroundStyle(Oklch(0.2, 0.03, 70).color)
      .padding(.horizontal, 18)
      .frame(height: 36)
      .background(Capsule().fill(look.asking ? WorkLook.amber : Oklch(0.72, 0.15, look.hue).color))
      .accessibilityLabel("Open the chat")
  }
}

/// The trailing side of the compact island: the time while it works, a small amber hand while it asks, a check in the
/// hue's tint once it's done, a quiet moon once lost.
struct WorkTrailing: View {
  let look: WorkLook

  var body: some View {
    Group {
      if look.lost {
        Image(systemName: "moon.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(.white.opacity(0.38))
      } else {
        switch look.phase {
        case .working: WorkTime(since: look.since, size: 15, tint: look.tint)
        case .asking: Image(systemName: "hand.raised.fill").font(.system(size: 16, weight: .semibold)).foregroundStyle(WorkLook.amber)
        case .done: Image(systemName: "checkmark").font(.system(size: 14, weight: .bold)).foregroundStyle(look.tint)
        }
      }
    }
    .contentTransition(.opacity)
    .accessibilityHidden(true)
  }
}

// ── The island ───────────────────────────────────────────────────────────────

/// Compact, leading: the Buddy, 24 points, on a faint glow of its hue (amber while asking; asleep and dimmed once lost).
struct CompactWorkBuddy: View {
  let look: WorkLook

  var body: some View {
    // The leading region is as big as what's in it, and clips there: the light fits a box a little bigger than the Buddy.
    WorkBuddy(look: look, size: 24, light: 18, room: 36, strength: 0.85, dimmed: true)
      .padding(.leading, -6)
      .accessibilityElement()
      .accessibilityLabel(look.spoken)
  }
}

/// Minimal: the Buddy alone, 22 points, its light amber while it's asking.
struct MinimalWorkBuddy: View {
  let look: WorkLook

  var body: some View {
    WorkBuddy(look: look, size: 22, light: 18, room: 36, strength: 0.85, dimmed: true)
      .accessibilityElement()
      .accessibilityLabel(look.spoken)
  }
}

/// Expanded, touch and hold: the Buddy in its light, what it's doing and the chat's title beside it, and at the right the
/// running time while it works, or Open.
struct ExpandedWork: View {
  let look: WorkLook

  var body: some View {
    HStack(alignment: .center, spacing: 12) {
      // As the call's: the row sits a little further in than the mock-ups have it, inside where iOS clips the island.
      WorkBuddy(look: look, size: 52, light: 40, shift: CGSize(width: 3, height: 4))
        .accessibilityHidden(true)
      // (The words take all the room up to what's at the right, not a spacer's: on a narrow island every point is theirs.)
      WorkTitle(look: look, nameSize: 15, lineSize: 13)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(look.spoken)
      if !look.lost {
        switch look.phase {
        case .working: WorkTime(since: look.since, size: 15, tint: look.tint).padding(.trailing, 4).accessibilityHidden(true)
        case .asking, .done: OpenFace(look: look)
        }
      }
    }
    .padding(.leading, 8)
  }
}

// ── The Lock Screen ──────────────────────────────────────────────────────────

/// The Lock Screen card (and the banner on a phone without the island): the hue as a soft light falling from the top left
/// over dark glass, amber while it asks, none once lost.
struct LockScreenWork: View {
  let look: WorkLook

  var body: some View {
    HStack(alignment: .center, spacing: 12) {
      BuddyView(hue: look.hue, seed: look.seed, state: look.pose, size: 52)
      // (Up to what's at the right, as in the island: a folding iPhone's outer screen leaves the card about 350 points.)
      WorkTitle(look: look, nameSize: 17, lineSize: 15)
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(look.spoken)
      if !look.lost {
        switch look.phase {
        case .working:
          WorkTime(since: look.since, size: 17, tint: look.tint)
            .padding(.trailing, 4)
            .frame(maxHeight: .infinity, alignment: .top)
            .padding(.top, 6)
            .accessibilityHidden(true)
        case .asking, .done: OpenFace(look: look)
        }
      }
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .leading)
    .frame(height: 84)
    .background(alignment: .topLeading) {
      if let tone = look.light {
        HueLight(hue: tone.hue, radius: 180, strength: WorkLook.lockLight, lightness: tone.lightness)
          .offset(x: 30 - 180, y: 6 - 180)
      }
    }
    .clipped()
  }
}

extension WorkLook {
  /// How strong the Lock Screen card's light is: the call card's (CallViews.swift), so the two read alike.
  static var lockLight: Double { lockScreenLight }
}
