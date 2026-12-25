// What a call looks like in the Dynamic Island and on the Lock Screen (…/live/DESIGN.md, section A, and its mock-ups):
// the agent's own Buddy in its own light, its name, one word for what it's doing, the time, and the call's two buttons.
// Plain values in, so each piece can be drawn anywhere (CallActivityWidget.swift hands them over from the activity).

import SwiftUI
import MurmurKit
import WidgetKit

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
  /// Loss of contact says nothing about when a call ended.
  var stale = false
  var activity = ""
  var doing: String?
  var saying: CallCaption?
  var ask: LiveAsk?
  var delivery: WorkState.Delivery?
  var canAct = false
  var hidden = false
  var awaitingDetail = false
  var asking: Bool { (ask != nil || awaitingDetail) && delivery == nil && !over }

  var over: Bool { phase == .ended || ended != nil || stale }

  /// The Buddy's pose: connecting and ended are at rest, as on the call screen.
  var pose: BuddyPose {
    if over { return .idle }
    if asking { return .waiting }
    switch phase {
    case .listening: return .listening
    case .thinking: return .thinking
    case .speaking: return .speaking
    default: return .idle
    }
  }

  var word: String {
    if phase == .ended || ended != nil { return "Call ended" }
    if stale || delivery == .stale { return "Open Murmur to check" }
    if delivery == .telling { return "Telling \(name)…" }
    if delivery == .unreachable { return "Couldn’t reach \(name)" }
    if asking { return "Asking first" }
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
    if stale { return Text(name) }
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
  @Environment(\.isLuminanceReduced) private var dim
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
      .opacity(dim ? 0 : 1)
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
          .contentTransition(.numericText(countsDown: false))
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
      HueLight(hue: look.asking ? 74 : look.hue, radius: light.width, height: light.height, strength: strength, lightness: look.asking ? 0.68 : 0.58)
        .offset(shift)
      if room == nil {
        BuddyView(hue: look.hue, seed: look.seed, state: look.pose, size: size)
      } else {
        SnugBuddy(hue: look.hue, seed: look.seed, state: look.pose, size: size)
      }
    }
    .frame(width: room?.width ?? size, height: room?.height ?? size)
    .animation(.smooth(duration: 0.3), value: look.pose)
  }
}

// ── The island ───────────────────────────────────────────────────────────────

/// Compact, leading: the Buddy, 24 points, on a faint glow of its hue.
struct CompactBuddy: View {
  @Environment(\.privateCard) private var privacy
  @Environment(\.narrowIsland) private var narrow
  let look: CallLook

  var body: some View {
    // The leading region is as big as what's in it, and clips there: the light fits inside a box a little bigger than the Buddy.
    LitBuddy(look: look, size: 24, light: CGSize(width: 18, height: 18), room: CGSize(width: 36, height: 36), strength: 0.85)
      .padding(.leading, -6)
      .offset(narrow ? look.pose.upright(seed: look.seed) : .zero)
      .accessibilityElement()
      .accessibilityLabel(privacy || look.hidden ? Text("Murmur") : look.spoken)
      .modifier(LiveMotion(pose: look.pose))
  }
}

extension EnvironmentValues {
  /// In a vertical island the two compact regions sit one above the other. The timer has only 29 points across.
  var narrowIsland: Bool {
    if #available(iOS 27, *) { return isDynamicIslandLimitedInWidth }
    return false
  }
}

/// A clock that fits across the island when it stands on end. Keep the seconds and make room
/// for another digit as the minutes go by, without having to wake the app.
struct NarrowTime: View {
  let since: Date
  let tint: Color
  var length: String?

  var body: some View {
    Group {
      if let length {
        Text(length).foregroundStyle(.white.opacity(0.5))
      } else {
        Text(timerInterval: since...Date.distantFuture, countsDown: false)
          .foregroundStyle(tint)
          .contentTransition(.numericText(countsDown: false))
      }
    }
    .font(.system(size: 12, weight: .semibold))
    .monospacedDigit()
    .lineLimit(1)
    .minimumScaleFactor(0.5)
    .multilineTextAlignment(.center)
    .frame(width: 29)
  }
}

/// Compact, trailing: the time, with a muted microphone before it while muted.
struct CompactTime: View {
  @Environment(\.narrowIsland) private var narrow
  let look: CallLook

  var body: some View {
    let row = narrow ? AnyLayout(VStackLayout(spacing: 0)) : AnyLayout(HStackLayout(spacing: 4))
    row {
      if look.muted && !look.over {
        Image(systemName: "mic.slash.fill")
          .font(.system(size: narrow ? 10 : 13, weight: .semibold))
          .foregroundStyle(look.tint)
      }
      if narrow {
        if !look.stale || look.length != nil {
          NarrowTime(since: look.since, tint: look.tint, length: look.length)
        }
      } else {
        CallTime(look: look, size: 15)
      }
    }
    .offset(x: narrow ? 2.5 : 0, y: narrow ? (look.muted && !look.over ? -1 : 5) : 0)
    .accessibilityHidden(true)
    .modifier(LiveMotion(pose: look.pose))
  }
}

/// Minimal: the Buddy alone, 22 points, in its light.
struct MinimalBuddy: View {
  @Environment(\.privateCard) private var privacy
  let look: CallLook

  var body: some View {
    LitBuddy(look: look, size: 22, light: CGSize(width: 18, height: 18), room: CGSize(width: 36, height: 36), strength: 0.85)
      // The listening tilt puts the body one pixel to the right of the centre of its light.
      .offset(x: look.pose == .listening ? -1.0 / 3 : 0)
      .accessibilityElement()
      .accessibilityLabel(privacy || look.hidden ? Text("Murmur") : look.spoken)
      .modifier(LiveMotion(pose: look.pose))
  }
}

let lockScreenLight = 0.85
let activityGlass = Color(red: 14 / 255, green: 14 / 255, blue: 18 / 255).opacity(0.86)

struct CallCard<Press: View>: View {
  @Environment(\.privateCard) private var privacy
  @Environment(\.dynamicTypeSize) private var size
  let look: CallLook
  let expanded: Bool
  var part: CardPart = .both
  let press: (CallButtonKind) -> Press

  private var hidden: Bool { privacy || look.hidden }
  private var feedback: Bool { look.delivery == .telling || look.delivery == .unreachable }
  private var offer: CommandFit? {
    guard !hidden, look.asking, look.canAct, let ask = look.ask, ask.offersAnswers else { return nil }
    return CommandFit(name: look.name, words: ask.words, call: true, expanded: expanded)
  }

  var body: some View {
    CardLayout(part: part, call: true, offer: offer) { fits in
      HStack(alignment: .top, spacing: 8) {
        LitBuddy(look: look, size: 44, light: CGSize(width: 36, height: 36), strength: expanded ? 1 : 0)
        VStack(alignment: .leading, spacing: 2) {
          HStack(spacing: 6) {
            Text(verbatim: hidden ? "Murmur" : look.name)
              .font(.system(size: expanded ? 15 : 17, weight: .semibold))
              .lineLimit(1).minimumScaleFactor(0.85)
              .privacySensitive(!hidden)
            if shouldOpen(fits) {
              Spacer(minLength: 0)
              Link("Open", destination: URL(string: "murmur://call")!)
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(look.asking ? WorkLook.amber : look.tint)
                .fixedSize()
            } else {
              CallTime(look: look, size: expanded ? 13 : 14).layoutPriority(1)
            }
          }
          detail(fits)
            .frame(maxWidth: .infinity, minHeight: expanded ? 32 : 38,
              maxHeight: expanded ? 32 : 38, alignment: .topLeading)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(hidden && feedback ? "Open Murmur to check" : look.word)
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        if !look.over {
          press(.mute(look.muted))
          press(.end(wide: false))
        }
      }
    } actions: { fits in
      if feedback && !hidden {
        Feedback(name: look.name, failed: look.delivery == .unreachable, tint: look.tint, link: nil)
      } else if fits, let ask = look.ask {
        Answers(activity: look.activity, receipt: ask.receipt)
      }
    }
    .foregroundStyle(.white)
    .background(alignment: .topLeading) {
      if !expanded {
        HueLight(hue: look.asking ? 74 : look.hue, radius: 180, strength: look.over ? 0.35 : lockScreenLight,
          lightness: look.asking ? 0.68 : 0.58)
          .offset(x: 30 - 180, y: 6 - 180)
      }
    }
    .modifier(LiveMotion(pose: look.pose))
  }

  private func shouldOpen(_ fits: Bool) -> Bool {
    look.stale || look.delivery == .stale || (look.asking && !fits) || (hidden && feedback)
  }

  private func detail(_ fits: Bool) -> some View {
    let plain = hidden || look.over
    let offer = plain ? nil : look.ask?.words
    let saying = plain || look.asking || look.delivery != nil ? nil : look.saying
    let step = plain || look.delivery != nil ? nil : look.doing
    let line = hidden && feedback ? "Open Murmur to check" : offer ?? saying?.text ?? step ?? look.word
    return CallLine(line: line, saying: saying, command: offer != nil && (fits || feedback), expanded: expanded)
      .privacySensitive(!hidden && (feedback || saying != nil || step != nil || offer != nil))
  }
}

private struct CallLine: View {
  let line: String
  let saying: CallCaption?
  let command: Bool
  let expanded: Bool

  var body: some View {
    GeometryReader { column in
      let size: CGFloat = expanded ? 13 : (command ? 14 : 15)
      let face = command ? UIFont.monospacedSystemFont(ofSize: size, weight: .regular) : UIFont.systemFont(ofSize: size)
      let width = max(1, column.size.width - 2)
      let words = saying?.fitting {
        let bounds = ($0 as NSString).boundingRect(with: CGSize(width: width, height: 1000),
          options: [.usesLineFragmentOrigin, .usesFontLeading], attributes: [.font: face], context: nil)
        return bounds.height <= ceil(face.lineHeight) * 2
      } ?? line
      let wrap = command && (line as NSString).size(withAttributes: [.font: face]).width > width
      Text(verbatim: wrap ? LiveAsk.commandLines(line).joined(separator: "\n") : words)
        .font(.system(size: size, design: command ? .monospaced : .default))
        .lineLimit(2)
        .foregroundStyle(.white.opacity(saying?.by == .agent ? 1 : 0.78))
        .replaceLine(saying?.line)
    }
  }
}
