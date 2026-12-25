// What the Buddies wear from 25 December to 6 January, as the page draws it (src/ui/christmas.ts). Each piece lies
// round (0, 0), the middle of the top of the head, in the Buddy's 100 box, for a head that leans right. Paths alone, like the
// Buddy itself: what the page blurs is two strokes here. SwiftUI reads a path with its points first: `m` goes there,
// `l`, `q` and `c` draw there, `h` closes it.

import SwiftUI

/// Each agent has its own, by the last of the numbers its seed gives.
enum BuddyOutfit: Int {
  case antlers, santa, bobble, elf

  /// What this one has on today, by the device's own calendar: nothing, but at Christmas.
  init?(_ traits: BuddyTraits) {
    let today = Calendar(identifier: .gregorian).dateComponents([.month, .day], from: Date())
    guard let month = today.month, let day = today.day, month == 12 ? day >= 25 : month == 1 && day <= 6 else { return nil }
    self.init(rawValue: Int(traits.phase * 4))
  }
}

/// A Buddy right under something: the edge where the island clips, or a name. With a hat on it's a little smaller on the same
/// spot, so that the hat, too, fits in the room it always had.
struct SnugBuddy: View {
  let hue: Double
  let seed: String
  let state: BuddyPose
  let size: CGFloat

  var body: some View {
    BuddyView(hue: hue, seed: seed, state: state, size: BuddyOutfit(BuddyTraits(seed: seed)) == nil ? size : size * 0.85)
      .frame(width: size, height: size, alignment: .bottom)
  }
}

/// What it has on in one of the three places: behind the head, round the neck, or over the face.
struct BuddyClothes: View {
  enum Place { case behind, neck, head }
  let look: BuddyLook
  let outfit: BuddyOutfit
  let place: Place

  var body: some View {
    switch (place, outfit) {
    case (.behind, .antlers): Marks(look: look, marks: antlers)
    case (.neck, .antlers): Marks(look: look, marks: scarf(green))
    case (.neck, .bobble): Marks(look: look, marks: scarf(red))
    case (.head, .santa): hat(santa, tip: fold(red) + bobble(31, -5, 5.7, .lit(fur, 29.4, -7.4, 9)))
    case (.head, .bobble): hat(knitted, tip: bobble(0, -17.6, 6.2, .lit(fur, -1.8, -20.2, 10)))
    case (.head, .elf): hat(elf, tip: fold(green) + bell)
    default: EmptyView()
    }
  }

  /// Asleep, it has slipped down over its brow. What folds over swings where it's sewn on.
  private func hat(_ hat: [Mark], tip: [Mark]) -> some View {
    let asleep = look.frame.asleep
    let on = CGAffineTransform.about(.zero, lift: asleep ? look.u(4) : 0, rotate: asleep ? 9 : 5)
    let swung = CGAffineTransform.about(CGPoint(x: look.u(4), y: look.u(-11.6)), rotate: look.frame.accessory * look.traits.side)
    return ZStack(alignment: .topLeading) {
      Marks(look: look, marks: soft("-21 14.6 m 0 4 21 14.6 q", 6.5, shade, 0.34) + hat, turned: on)
      Marks(look: look, marks: tip, turned: swung.concatenating(on))
    }
  }
}

/// The red nose goes with the antlers, and where the eyes go.
struct BuddyNose: View {
  let look: BuddyLook

  var body: some View {
    let eye = look.eyeBox(right: true)
    Circle()
      .fill(RadialGradient(
        stops: [
          .init(color: look.dyed(Oklch(0.93, 0.06, 30)), location: 0.08), .init(color: look.dyed(Oklch(0.64, 0.23, 27)), location: 0.26),
          .init(color: look.dyed(Oklch(0.52, 0.2, 25)), location: 1),
        ],
        center: UnitPoint(x: 0.34, y: 0.3), startRadius: 0, endRadius: look.u(8.3)))
      .frame(width: look.u(8.6), height: look.u(8.6))
      .offset(x: look.u(45.7), y: eye.minY + eye.height * 1.25)
  }
}

private extension BuddyLook {
  /// Asleep, its clothes fade with it.
  func dyed(_ own: Oklch) -> Color { Oklch(own.l, frame.asleep ? own.c * 0.35 : own.c, own.h).color }
}

// ── How it's drawn ───────────────────────────────────────────────────────────

/// Where it's lit, its own colour, and in shadow.
private typealias Cloth = [Oklch]

private enum Paint {
  case plain(Oklch)
  /// Lit at x and y, and in shadow that far away.
  case lit(Cloth, Double, Double, Double)
}

/// One path: filled, or with a width drawn along.
private struct Mark {
  let path: Path
  let paint: Paint
  var width = 0.0
  var cap = CGLineCap.round
  var dash: [Double] = []
  var phase = 0.0
  var opacity = 1.0
}

private struct Marks: View {
  let look: BuddyLook
  let marks: [Mark]
  var turned = CGAffineTransform.identity

  var body: some View {
    ZStack(alignment: .topLeading) {
      ForEach(marks.indices, id: \.self) { i in drawn(marks[i]).opacity(marks[i].opacity) }
    }
    .frame(width: look.size, height: look.size, alignment: .topLeading)
    .transformEffect(turned.concatenating(CGAffineTransform(a: look.traits.side, b: 0, c: 0, d: 1, tx: look.u(50), ty: look.u(look.traits.top))))
  }

  @ViewBuilder private func drawn(_ mark: Mark) -> some View {
    let path = mark.path.applying(CGAffineTransform(scaleX: look.size / 100, y: look.size / 100))
    if mark.width == 0 {
      path.fill(style(mark.paint))
    } else {
      path.stroke(
        style(mark.paint),
        style: StrokeStyle(lineWidth: look.u(mark.width), lineCap: mark.cap, lineJoin: .round, dash: mark.dash.map(look.u), dashPhase: look.u(mark.phase)))
    }
  }

  private func style(_ paint: Paint) -> AnyShapeStyle {
    switch paint {
    case .plain(let own): return AnyShapeStyle(look.dyed(own))
    case .lit(let cloth, let x, let y, let r):
      let stops = zip(cloth, [0, 0.38, 1]).map { Gradient.Stop(color: look.dyed($0), location: $1) }
      return AnyShapeStyle(RadialGradient(stops: stops, center: UnitPoint(x: x / 100, y: y / 100), startRadius: 0, endRadius: look.u(r)))
    }
  }
}

private func fill(_ d: String, _ paint: Paint) -> Mark { Mark(path: Path(d) ?? Path(), paint: paint) }

private func line(_ d: String, _ width: Double, _ paint: Paint, cap: CGLineCap = .round, dash: [Double] = [], phase: Double = 0, opacity: Double = 1) -> Mark {
  Mark(path: Path(d) ?? Path(), paint: paint, width: width, cap: cap, dash: dash, phase: phase, opacity: opacity)
}

/// Dots so close that they touch.
private func dots(_ path: Path, _ width: Double, apart: Double, _ paint: Paint) -> Mark {
  Mark(path: path, paint: paint, width: width, dash: [0.01, apart - 0.01])
}

/// Light and shadow lying on something, without an edge.
private func soft(_ d: String, _ width: Double, _ tone: Oklch, _ alpha: Double) -> [Mark] {
  [width - 0.8, width + 1.8].map { line(d, $0, .plain(tone), opacity: alpha / 2) }
}

private func ball(_ x: Double, _ y: Double, _ r: Double) -> Path { Path(ellipseIn: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r)) }

// ── What there is ────────────────────────────────────────────────────────────

private let white = Oklch(1, 0, 0)
private let shade = Oklch(0.28, 0.12, 285)
private let red: Cloth = [Oklch(0.74, 0.16, 27), Oklch(0.6, 0.225, 27), Oklch(0.45, 0.175, 22)]
private let green: Cloth = [Oklch(0.74, 0.14, 150), Oklch(0.55, 0.13, 155), Oklch(0.39, 0.09, 160)]
private let wool: Cloth = [white, Oklch(0.965, 0.016, 85), Oklch(0.86, 0.026, 70)]
private let fur: Cloth = [white, Oklch(0.975, 0.006, 80), Oklch(0.85, 0.024, 285)]
private let gold: Cloth = [Oklch(0.96, 0.08, 98), Oklch(0.84, 0.15, 86), Oklch(0.63, 0.13, 68)]
private let horn: Cloth = [Oklch(0.77, 0.085, 70), Oklch(0.63, 0.095, 62), Oklch(0.46, 0.08, 50)]

/// The line a hat's edge lies on, round the head.
private let edge = "-26.7 12.6 m 0 -3.2 26.7 12.6 q"

/// A pointed hat, up to where it folds over.
private func cone(_ cloth: Cloth) -> [Mark] {
  [fill("-24.4 11 m -24.4 -4 -13 -19.8 4 -20 c 15.5 -20 22 -7 24.4 11 c 0 -3 -24.4 11 q h", .lit(cloth, -7, -13, 40))]
    + soft("6.5 -9 m 12.6 -8 18 -4 21.6 4.4 c", 3.6, shade, 0.3)
    + soft("-12.6 -2.6 m -6.8 -10.2 l", 4, white, 0.26)
}

private func fold(_ cloth: Cloth) -> [Mark] {
  [fill(
    "-4.2 -13.6 m -3 -18.2 0 -20 4 -20 c 15 -20.6 25.6 -17.4 31.6 -8.2 c 27.2 -3.4 l 22.6 -8 14 -7.4 6 -8.6 c 1 -9.4 -3 -11 -4.2 -13.6 c h",
    .lit(cloth, -7, -13, 40))]
    + soft("4 -18 m 13 -18.4 21 -16 27 -9.6 c", 1.8, white, 0.2)
}

/// A ball of fur: a round one with nine smaller ones round its edge.
private func bobble(_ x: Double, _ y: Double, _ r: Double, _ paint: Paint) -> [Mark] {
  let middle = ball(x, y, r * 0.7)
  return [Mark(path: middle, paint: paint), dots(middle, r * 0.64, apart: r * 1.4 * .pi / 9, paint)]
}

private let santa: [Mark] = {
  let trim = Paint.lit(fur, -18, -4, 56)
  return cone(red) + [line(edge, 7, trim), dots(Path(edge) ?? Path(), 9.8, apart: 6.38, trim)]
}()

private let elf: [Mark] = {
  let collar =
    "-27.8 9.3 m 0 -7.2 27.8 9.3 q 28.4 15.2 l 26.6 13.6 l 21.3 17 l 16 8.6 l 10.7 13.3 l 5.35 5.9 l 0 12 l -5.35 5.9 l -10.7 13.3 l -16 8.6 l -21.3 17 l -26.6 13.6 l -28.4 15.2 l h"
  let lit = Paint.lit(red, -12, 0, 42)
  return cone(green) + [fill(collar, lit), line(collar, 1.8, lit)]
}()

private let bell: [Mark] = [
  Mark(path: ball(31, -5, 4.8), paint: .lit(gold, 29.2, -6.8, 7.4)),
  line("27.7 -4.3 m 31 -3.4 34.3 -4.3 q 31 -3.7 m 31 -1.4 l", 1, .plain(Oklch(0.42, 0.09, 55))),
]

private let knitted: [Mark] = {
  var marks = [
    fill("-25.8 11 m -26.4 -5 -15 -14.6 0 -14.6 c 15 -14.6 26.4 -5 25.8 11 c 0 -3 -25.8 11 q h", .lit(red, -7, -13, 40)),
    line("-20.6 -4.4 m -17 -4.6 l -11.6 -9.4 l -6 -7.6 l 0 -11.6 l 6 -7.6 l 11.6 -9.4 l 17 -4.6 l 20.6 -4.4 l", 2.6, .plain(wool[1])),
  ]
  marks += soft("-15.6 -1.4 m -8.8 -8 l", 3.4, white, 0.22)
  marks += [
    line(edge, 9.4, .lit(wool, -12, 0, 46)),
    line(edge, 5.8, .plain(Oklch(0.68, 0.04, 60)), cap: .butt, dash: [1, 4.1], phase: -1.4, opacity: 0.4),
  ]
  return marks
}()

private let antlers: [Mark] = {
  var both = Path("9 5 m 9.6 -4 13.4 -9.4 20.5 -14.4 c 12 -5 m 10 -9 9.4 -12 9.8 -16.4 c 16.6 -11 m 20.6 -9 23.6 -7.8 27.4 -8.2 c") ?? Path()
  both.addPath(both, transform: CGAffineTransform(scaleX: -1, y: 1))
  return [Mark(path: both, paint: .lit(horn, 0, -18, 28), width: 5.4)]
}()

/// Round the middle and tied, with the end that hangs.
private func scarf(_ cloth: Cloth) -> [Mark] {
  let end = "9 54 m 18.6 52.8 l 21 69.6 l 10.8 72 l h"
  let hanging = Paint.lit(cloth, 4, 50, 40)
  let round = "-32.6 44.6 m -16 50.6 16 50.6 32.6 44.6 c 33.6 48 32.8 51.4 q 16 58.8 -16 58.8 -32.8 51.4 c -33.6 48 -32.6 44.6 q h"
  let lit = Paint.lit(cloth, -16, 42, 58)
  var marks = [
    line("11.6 72 m 11.6 75.6 l 14 71.6 m 14.3 75.2 l 16.4 71 m 16.9 74.6 l 18.8 70.4 m 19.5 74 l 20.6 69.8 m 21.5 73.3 l", 1.5, .plain(cloth[1])),
    fill(end, hanging), line(end, 2.6, hanging),
    line("8.6 62.6 m 21.2 60.8 l 9.4 68 m 22 66.2 l", 2.6, .plain(wool[1]), cap: .butt),
  ]
  marks += soft("-30 53.6 m 0 66 30 53.6 q", 4.4, shade, 0.34)
  marks += [fill(round, lit), line(round, 3, lit), line("-31.6 48.4 m -16 54.6 16 54.6 31.6 48.4 c", 0.9, .plain(shade), opacity: 0.3)]
  marks += soft("-26 45.8 m -14 49.2 -2 49.8 q", 1.8, white, 0.2)
  marks += soft("9 57.6 m 14 59.6 19 57 q", 3.6, shade, 0.36)
  marks.append(line("13.3 53.1 m 14.3 52.9 l", 11.4, .lit(cloth, 10, 48, 18)))
  return marks
}
