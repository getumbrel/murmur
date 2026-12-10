// What a call looks like in the Dynamic Island and on the Lock Screen (…/live/DESIGN.md, section A, and its mock-ups):
// the agent's own Buddy in its own light, its name, one word for what it's doing, the time, and the call's two buttons.
// Plain values in, so each piece can be drawn anywhere (CallActivityWidget.swift hands them over from the activity).

import SwiftUI

/// One moment of a call, as the activity knows it.
struct CallLook {
  enum Phase { case connecting, listening, thinking, speaking, ended }

  var name: String
  var hue: Double
  var seed: String
  var phase: Phase
  var since: Date
  var muted: Bool
  var ended: Date?
  /// Nothing has been heard from the app for a while (it was quit): the call is taken as over, with no time.
  var stale = false

  var over: Bool { phase == .ended || ended != nil || stale }

  /// The Buddy's pose: connecting and ended are at rest, as on the call screen.
  var pose: BuddyPose {
    if over { return .idle }
    switch phase {
    case .listening: return .listening
    case .thinking: return .thinking
    case .speaking: return .speaking
    default: return .idle
    }
  }

  var word: String {
    if over { return "Call ended" }
    if muted { return "Muted" }
    switch phase {
    case .connecting: return "Connecting"
    case .listening: return "Listening"
    case .thinking: return "Thinking"
    case .speaking: return "Speaking"
    case .ended: return "Call ended"
    }
  }

  /// The time and the small glyphs, in a light tint of the agent's hue.
  var tint: Color { Oklch(0.86, 0.085, hue).color }

  /// The final time, once it's over.
  var length: String? {
    guard let ended else { return nil }
    let s = max(0, Int(ended.timeIntervalSince(since)))
    return s >= 3600 ? String(format: "%d:%02d:%02d", s / 3600, s / 60 % 60, s % 60) : String(format: "%d:%02d", s / 60, s % 60)
  }

  /// "Call with Basil, 1 minute 15 seconds".
  var spoken: Text {
    if let ended {
      let length = Duration.seconds(max(0, ended.timeIntervalSince(since))).formatted(.units(allowed: [.hours, .minutes, .seconds], width: .wide))
      return Text("Call with \(name) ended, \(length)")
    }
    return Text("Call with \(name), ") + Text(since, style: .relative)
  }
}

/// The two buttons, which do their work through the app (an App Intent each): drawn here, pressed in CallActivityWidget.swift.
enum CallButtonKind {
  case mute(Bool)
  /// A capsule with its word in the island, a circle on the Lock Screen.
  case end(wide: Bool)
}

// ── The light ────────────────────────────────────────────────────────────────

/// The agent's light behind its Buddy: its hue, brightest at the middle, falling off into black with no edge. Every step
/// of the fall is one of the hue's own darker shades (worked out in OKLCH, its chroma kept up as it darkens, so a red
/// stays red and never turns brown or grey on the way), and it reaches black with a flat tangent, so there's no ring.
/// Over black it's exactly those shades; over the Lock Screen's glass it lets the glass through as it fades.
struct HueLight: View {
  let hue: Double
  let radius: CGFloat
  /// Taller or shorter than it is wide, where the room it has calls for it.
  var height: CGFloat?
  /// How bright the middle is, 0–1.
  var strength = 1.0
  /// The lightness of its brightest shade (an agent asking first gets a lighter amber than a hue's own light).
  var lightness = 0.58

  var body: some View {
    Circle()
      .fill(RadialGradient(stops: Self.stops(hue: hue, strength: strength, lightness: lightness), center: .center, startRadius: 0, endRadius: radius))
      .frame(width: radius * 2, height: radius * 2)
      .scaleEffect(x: 1, y: (height ?? radius) / radius)
      .frame(width: radius * 2, height: (height ?? radius) * 2)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }

  static func stops(hue: Double, strength: Double, lightness: Double = 0.58) -> [Gradient.Stop] {
    let steps = 24
    return (0...steps).map { i in
      let t = Double(i) / Double(steps)
      // Full behind the Buddy, where it's mostly hidden, falling away round it, flat as it meets the black.
      let k = pow(1 - pow(t, 3), 2) * strength
      let shade = Oklch(lightness * k, 0.16 * pow(k, 0.75), hue).inGamut
      let (r, g, b) = shade.lab.linearP3
      // Over black this is the shade itself; elsewhere what's behind shows through in proportion.
      let alpha = min(1, max(r, g, b, 0))
      guard alpha > 0.0001 else { return .init(color: .clear, location: t) }
      let colour = Color(.displayP3, red: Oklab.encode(r / alpha), green: Oklab.encode(g / alpha), blue: Oklab.encode(b / alpha), opacity: alpha)
      return .init(color: colour, location: t)
    }
  }
}

extension Oklch {
  /// The same lightness and hue with as much of its chroma as Display P3 can show.
  var inGamut: Oklch {
    func fits(_ c: Double) -> Bool {
      let (r, g, b) = Oklch(l, c, h).lab.linearP3
      return [r, g, b].allSatisfy { $0 >= -0.0001 && $0 <= 1.0001 }
    }
    if fits(c) { return self }
    var lo = 0.0, hi = c
    for _ in 0..<20 {
      let mid = (lo + hi) / 2
      if fits(mid) { lo = mid } else { hi = mid }
    }
    return Oklch(l, lo, h)
  }
}

// ── Pieces ───────────────────────────────────────────────────────────────────

/// The call's time: the system's own running timer from when it began, or the final time once it's over.
struct CallTime: View {
  let look: CallLook
  let size: CGFloat

  var body: some View {
    Group {
      if let length = look.length {
        Text(length).foregroundStyle(.white.opacity(0.5))
      } else if look.stale {
        EmptyView()
      } else {
        Text(timerInterval: look.since...Date.distantFuture, countsDown: false)
          .foregroundStyle(look.tint)
          .multilineTextAlignment(.trailing)
          // A running timer takes the room of its longest text: held to what it shows now.
          .frame(width: width, alignment: .trailing)
      }
    }
    .font(.system(size: size, weight: .semibold))
    .monospacedDigit()
    .lineLimit(1)
  }

  /// m:ss, mm:ss or h:mm:ss at this size (the app looks again as the call crosses ten minutes and an hour).
  private var width: CGFloat {
    let s = max(0, Date().timeIntervalSince(look.since))
    let digits: CGFloat = s < 590 ? 3 : s < 3590 ? 4 : s < 35990 ? 5 : 6
    let colons: CGFloat = s < 3590 ? 1 : 2
    return ceil((digits * 0.62 + colons * 0.3) * size) + 1
  }
}

/// The agent's name over what it's doing.
struct CallTitle: View {
  let look: CallLook
  let nameSize: CGFloat
  let wordSize: CGFloat

  var body: some View {
    VStack(alignment: .leading, spacing: 2) {
      Text(look.name)
        .font(.system(size: nameSize, weight: .semibold))
        .foregroundStyle(.white)
      Text(look.word)
        .font(.system(size: wordSize))
        .foregroundStyle(.white.opacity(0.6))
        .contentTransition(.opacity)
    }
    .lineLimit(1)
    .truncationMode(.tail)
  }
}

/// Mute, the call screen's own: a 44-point circle, white at 16%; filled white with a dark glyph while muted.
struct MuteFace: View {
  let muted: Bool

  var body: some View {
    Image(systemName: muted ? "mic.slash.fill" : "mic.fill")
      .font(.system(size: 19, weight: .semibold))
      .foregroundStyle(muted ? Color.black : Color.white)
      .frame(width: 44, height: 44)
      .background(Circle().fill(muted ? Color.white : Color.white.opacity(0.16)))
      .accessibilityLabel(muted ? "Unmute" : "Mute")
  }
}

/// End, red: a capsule with the hang-up glyph and "End" in the island, a circle on the Lock Screen.
struct EndFace: View {
  var wide = true

  /// A touch deeper than Murmur's own red, so it never reads as a coral agent's colour (report-mock.md).
  static let red = Oklch(0.65, 0.215, 27).color

  var body: some View {
    HStack(spacing: 8) {
      Image(systemName: "phone.down.fill").font(.system(size: 19, weight: .semibold))
      if wide { Text("End").font(.system(size: 16, weight: .semibold)) }
    }
    .foregroundStyle(.white)
    .padding(.leading, wide ? 18 : 0)
    .padding(.trailing, wide ? 22 : 0)
    .frame(minWidth: wide ? 132 : 44, minHeight: 44)
    .background(Capsule().fill(Self.red))
    .accessibilityElement(children: .ignore)
    .accessibilityLabel("End call")
  }
}

/// The Buddy with its light behind it, the light reaching only as far as `room` (iOS clips what's drawn in the island a
/// little inside its edge, so a light that ran on would end in a hard line there).
struct LitBuddy: View {
  let look: CallLook
  let size: CGFloat
  /// The light's half width and half height, and how far its middle sits from the Buddy's.
  var light: CGSize
  var shift: CGSize = .zero
  /// The box the Buddy and all of its light are laid out in; the Buddy sits in its middle.
  var room: CGSize?
  var strength = 1.0

  var body: some View {
    ZStack {
      HueLight(hue: look.hue, radius: light.width, height: light.height, strength: strength)
        .offset(shift)
      BuddyView(hue: look.hue, seed: look.seed, state: look.pose, size: size)
    }
    .frame(width: room?.width ?? size, height: room?.height ?? size)
    .animation(.easeOut(duration: 0.3), value: look.pose)
  }
}

// ── The island ───────────────────────────────────────────────────────────────

/// Compact, leading: the Buddy, 24 points, on a faint glow of its hue.
struct CompactBuddy: View {
  let look: CallLook

  var body: some View {
    // The leading region is as big as what's in it, and clips there: the light fits inside a box a little bigger than the Buddy.
    LitBuddy(look: look, size: 24, light: CGSize(width: 18, height: 18), room: CGSize(width: 36, height: 36), strength: 0.85)
      .padding(.leading, -6)
      .accessibilityElement()
      .accessibilityLabel(look.spoken)
  }
}

/// Compact, trailing: the time, with a muted microphone before it while muted.
struct CompactTime: View {
  let look: CallLook

  var body: some View {
    HStack(spacing: 4) {
      if look.muted && !look.over {
        Image(systemName: "mic.slash.fill").font(.system(size: 13, weight: .semibold)).foregroundStyle(look.tint)
      }
      CallTime(look: look, size: 15)
    }
    .accessibilityHidden(true)
  }
}

/// Minimal: the Buddy alone, 22 points, in its light.
struct MinimalBuddy: View {
  let look: CallLook

  var body: some View {
    LitBuddy(look: look, size: 22, light: CGSize(width: 18, height: 18), room: CGSize(width: 36, height: 36), strength: 0.85)
      .accessibilityElement()
      .accessibilityLabel(look.spoken)
  }
}

/// Expanded, touch and hold: the Buddy in its light, name and state beside it, the time at the right; Mute and End below.
struct ExpandedCall<Press: View>: View {
  let look: CallLook
  /// The buttons, made by whoever can make them do something.
  let press: (CallButtonKind) -> Press

  var body: some View {
    VStack(spacing: 12) {
      HStack(alignment: .top, spacing: 12) {
        // As far as the island lets it go: iOS clips its content 13 points in from the edge, a little short of the Buddy's own
        // speaking ring, so the row sits 8 points further in than the mock-ups have it, and the light leans right and down.
        LitBuddy(look: look, size: 52, light: CGSize(width: 40, height: 40), shift: CGSize(width: 3, height: 4))
          .accessibilityHidden(true)
        CallTitle(look: look, nameSize: 15, wordSize: 13)
          .padding(.top, 6)
        Spacer(minLength: 8)
        CallTime(look: look, size: 15)
          .padding(.top, 6)
          .padding(.trailing, 4)
      }
      .accessibilityElement(children: .combine)
      .accessibilityLabel(look.spoken)
      if !look.over {
        HStack {
          press(.mute(look.muted)).padding(.leading, 4)
          Spacer()
          press(.end(wide: true)).padding(.trailing, 4)
        }
        .transition(.opacity)
      }
    }
    .padding(.leading, 8)
  }
}

// ── The Lock Screen ──────────────────────────────────────────────────────────

/// How strong the light is on the Lock Screen's card, the call's and an agent's at work alike. The system's glass lifts the
/// card on the device, so it reads fainter there than the same number does over black: 0.85 matches live-call.png's card
/// on the device (0.6 was right on the Mac, and faint on the phone).
let lockScreenLight = 0.85

/// The Lock Screen card (and the banner on a phone without the island): the call screen in miniature, the hue as a soft
/// light falling from the top left over dark glass.
struct LockScreenCall<Press: View>: View {
  let look: CallLook
  let press: (CallButtonKind) -> Press

  /// The card's dark glass.
  static var glass: Color { Color(red: 14 / 255, green: 14 / 255, blue: 18 / 255).opacity(0.86) }

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(alignment: .top, spacing: 12) {
        BuddyView(hue: look.hue, seed: look.seed, state: look.pose, size: 52)
        CallTitle(look: look, nameSize: 17, wordSize: 15)
          .padding(.top, 6)
        Spacer(minLength: 8)
        CallTime(look: look, size: 17)
          .padding(.top, 6)
          .padding(.trailing, 4)
      }
      .accessibilityElement(children: .combine)
      .accessibilityLabel(look.spoken)
      if !look.over {
        Spacer(minLength: 0)
        HStack {
          press(.mute(look.muted)).padding(.leading, 4)
          Spacer()
          press(.end(wide: false))
        }
        .padding(.trailing, 4)
      }
    }
    .padding(16)
    .frame(maxWidth: .infinity, alignment: .topLeading)
    .frame(height: look.over ? 84 : 148, alignment: .topLeading)
    .background(alignment: .topLeading) {
      HueLight(hue: look.hue, radius: 180, strength: look.over ? 0.35 : lockScreenLight)
        .offset(x: 30 - 180, y: 6 - 180)
    }
    .clipped()
  }
}
