// The Buddy, every agent's face, for the Dynamic Island and the Lock Screen: a lightweight vector rendering of
// src/ui/buddy.tsx that draws the same seed-derived body silhouette, single OKLCH body gradient, soft top highlight,
// eyes, rosy cheeks and accessory, held still in one of its poses (BuddyPose.swift), without offscreen blur or mask
// passes so WidgetKit stays well inside its memory budget.

import SwiftUI

struct BuddyView: View {
  @Environment(\.isLuminanceReduced) private var dim
  let hue: Double
  let seed: String
  let state: BuddyPose
  let size: CGFloat
  let glow: Bool

  init(hue: Double, seed: String, state: BuddyPose, size: CGFloat, glow: Bool = true) {
    self.hue = hue
    self.seed = seed
    self.state = state
    self.size = size
    self.glow = glow
  }

  var body: some View {
    let look = BuddyLook(hue: hue, seed: seed, pose: state, size: size)
    ZStack(alignment: .topLeading) {
      if !dim, glow, let glow = look.frame.glow { BuddyGlow(look: look, scale: glow.0, opacity: glow.1) }
      if !dim, let ripple = look.frame.ripple { BuddyRipple(look: look, scale: ripple.0, opacity: ripple.1) }
      BuddyContactShadow(look: look)
      ZStack(alignment: .topLeading) {
        if let accessory = look.accessory { BuddyAccessoryView(look: look, kind: accessory) }
        if let outfit = look.outfit { BuddyClothes(look: look, outfit: outfit, place: .behind) }
        BuddyBody(look: look)
        if let cheeks = look.cheeks, !look.tiny { BuddyCheeks(look: look).opacity(cheeks) }
        // A scarf waits for a size where it's more than a stripe.
        if let outfit = look.outfit, look.glossy { BuddyClothes(look: look, outfit: outfit, place: .neck) }
        BuddyEyes(look: look)
        if let outfit = look.outfit { BuddyClothes(look: look, outfit: outfit, place: .head) }
      }
      .frame(width: size, height: size, alignment: .topLeading)
      .transformEffect(look.frame.body(size: size))
    }
    .frame(width: size, height: size, alignment: .topLeading)
    .opacity(look.frame.opacity)
    .accessibilityHidden(true)
  }
}

/// One Buddy worked out: its traits, its pose, its colours, and its parts' places in points.
struct BuddyLook {
  let traits: BuddyTraits
  let frame: BuddyFrame
  let size: CGFloat
  let hue: Double
  let tiny: Bool
  /// The pill eyes lose their gloss at small sizes, as on the page.
  let glossy: Bool
  let outfit: BuddyOutfit?
  let path: Path

  init(hue: Double, seed: String, pose: BuddyPose, size: CGFloat) {
    traits = BuddyTraits(seed: seed)
    frame = BuddyFrame(pose: pose, traits: traits)
    outfit = BuddyOutfit(traits)
    self.size = size
    self.hue = hue
    tiny = size < 24
    glossy = size >= 40
    path = traits.body(tiny: tiny).applying(CGAffineTransform(scaleX: size / 100, y: size / 100))
  }

  /// A length in the 100 box, in points.
  func u(_ n: Double) -> CGFloat { CGFloat(n) * size / 100 }

  /// Not under 24 points, where it would be a smudge, nor under a hat.
  var accessory: BuddyTraits.Accessory? { tiny || outfit != nil || traits.acc == .none ? nil : traits.acc }

  /// The cheeks' opacity: the seed's own (rosy or not), unless the pose says for everyone (done blushes, asleep doesn't).
  var cheeks: Double? { frame.cheeks ?? (traits.rosy ? 0.38 : nil) }

  // ── Colours (buddy.css "Paint"): its usual lightness and chroma, grey while asleep, a warm rim while waiting ──

  /// `--l` and `--c`.
  var l: Double { frame.asleep ? 0.74 : 0.66 }
  var c: Double { frame.asleep ? 0.018 : 0.19 }
  var base: Oklch { Oklch(l, c, hue) }
  var highlight: Color { base.lab.mix(0.42, Oklch(0.97, 0.045, 60).lab).color }
  var low: Color { Oklch(l - 0.13, c * 1.06, hue).lab.mix(0.86, Oklch(0.42, 0.15, 285).lab).color }
  var rim: Color { (frame.warm ? Oklch(0.9, 0.17, 80) : Oklch(0.98, 0.03, hue)).opacity(frame.warm ? 0.45 : 0.24) }
  var eye: Oklch { frame.asleep ? Oklch(0.36, 0.01, hue) : Oklch(0.25, 0.07, hue) }

  // ── Places ──

  var eyeSize: CGSize {
    let ew = traits.w * 0.102 * traits.eyeScale
    let eh = ew * 1.85
    // Under 24 points the eyes would vanish: they keep a floor.
    let w = max(ew / 100 * size, tiny ? 2.2 : 1.6)
    let h = max(eh / 100 * size, tiny ? 4.2 : 3)
    return CGSize(width: w, height: h)
  }

  /// Each eye's box in points, before the face's own movement.
  func eyeBox(right: Bool) -> CGRect {
    let eyeW = eyeSize.width / size * 100
    let eyeH = eyeSize.height / size * 100
    let cy = traits.top + traits.h * traits.eyeY
    let cx = 50 + (right ? 1 : -1) * traits.w * traits.eyeGap / 2
    return CGRect(x: u(f(cx - eyeW / 2)), y: u(f(cy - eyeH / 2)), width: u(f(eyeW)), height: u(f(eyeH)))
  }
}

// ── The body ─────────────────────────────────────────────────────────────────

/// The body: a single vector radial gradient fill plus a soft top-left highlight, with zero offscreen masks or blurs.
private struct BuddyBody: View {
  let look: BuddyLook

  var body: some View {
    let box = look.path.boundingRect
    let s = max(look.size, 1)
    let t = look.traits
    let center = UnitPoint(x: (box.minX + box.width * 0.35) / s, y: (box.minY + box.height * 0.16) / s)
    let highlightCenter = CGPoint(x: look.u(f(50 - t.w * 0.14)), y: look.u(f(t.top + t.h * 0.2)))
    let highlightW = look.u(f(t.w * 0.42))
    let highlightH = look.u(f(t.h * 0.2))
    ZStack(alignment: .topLeading) {
      look.path.fill(
        RadialGradient(
          stops: [.init(color: look.highlight, location: 0), .init(color: look.base.color, location: 0.52), .init(color: look.low, location: 1)],
          center: center, startRadius: 0, endRadius: max(box.width, box.height) * 0.95)
      )
      if look.frame.warm {
        look.path.stroke(look.rim, lineWidth: max(1, look.u(1.8)))
      }
      if !look.tiny {
        Ellipse()
          .fill(
            EllipticalGradient(
              stops: [
                .init(color: .white.opacity(0.38), location: 0),
                .init(color: .white.opacity(0.12), location: 0.55),
                .init(color: .white.opacity(0), location: 1),
              ],
              center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
          )
          .frame(width: highlightW, height: highlightH)
          .rotationEffect(.degrees(-24))
          .position(highlightCenter)
      }
    }
    .frame(width: look.size, height: look.size, alignment: .topLeading)
  }
}

// ── Face ─────────────────────────────────────────────────────────────────────

/// Two little pill eyes, glossy from 40 points up.
private struct BuddyEyes: View {
  let look: BuddyLook

  var body: some View {
    ZStack(alignment: .topLeading) {
      Eye(look: look, box: look.eyeBox(right: false))
      Eye(look: look, box: look.eyeBox(right: true))
      if look.outfit == .antlers { BuddyNose(look: look) }
    }
    .frame(width: look.size, height: look.size, alignment: .topLeading)
    .transformEffect(CGAffineTransform(translationX: look.size * look.frame.gaze.0, y: look.size * look.frame.gaze.1))
  }
}

private struct Eye: View {
  let look: BuddyLook
  let box: CGRect

  var body: some View {
    let eye = look.eye
    ZStack(alignment: .topLeading) {
      if let closed = look.frame.closed {
        ClosedEye(look: look, box: box, closed: closed)
      } else if look.glossy {
        Capsule()
          .fill(
            LinearGradient(
              stops: [
                .init(color: Oklch(eye.l + 0.08, eye.c, eye.h).color, location: 0),
                .init(color: eye.color, location: 0.55),
                .init(color: Oklch(eye.l - 0.06, eye.c, eye.h).color, location: 1),
              ],
              startPoint: .topLeading, endPoint: .bottomTrailing)
          )
          .frame(width: box.width, height: box.height)
        Ellipse()
          .fill(Color.white.opacity(0.92))
          .frame(width: box.width * 0.34, height: box.height * 0.26)
          .rotationEffect(.degrees(-12))
          .offset(x: box.width * 0.26, y: box.height * 0.13)
      } else {
        Capsule().fill(eye.color).frame(width: box.width, height: box.height)
      }
    }
    .frame(width: box.width, height: box.height, alignment: .topLeading)
    .scaleEffect(x: look.frame.eyes.0, y: look.frame.eyes.1, anchor: .center)
    .offset(x: box.minX, y: box.minY)
  }
}

/// An eye shut: an arc of a ring the width of the pill and a bit, ∩ when happy; turned over and raised, ∪, when asleep.
private struct ClosedEye: View {
  let look: BuddyLook
  let box: CGRect
  let closed: ClosedEyes

  var body: some View {
    let d = box.width * 2.1
    let stroke = max(1.2, look.size * 0.026)
    ArcShape(width: stroke)
      .fill(look.eye.color)
      .frame(width: d, height: d)
      .rotationEffect(.degrees(closed == .asleep ? 180 : 0))
      .offset(x: -0.55 * box.width, y: (closed == .asleep ? -0.64 : 0.06) * box.height)
  }
}

/// The top quarter of a ring, cut square to its centre at each end.
private struct ArcShape: Shape {
  let width: CGFloat

  func path(in rect: CGRect) -> Path {
    let r = rect.width / 2
    let centre = CGPoint(x: rect.midX, y: rect.midY)
    var p = Path()
    p.addArc(center: centre, radius: r, startAngle: .degrees(-135), endAngle: .degrees(-45), clockwise: false)
    p.addArc(center: centre, radius: max(0, r - width), startAngle: .degrees(-45), endAngle: .degrees(-135), clockwise: true)
    p.closeSubpath()
    return p
  }
}

/// Rosy cheeks: the agents whose seed gives them, or everyone when it's done.
private struct BuddyCheeks: View {
  let look: BuddyLook

  var body: some View {
    let t = look.traits
    let eyeW = look.eyeSize.width / look.size * 100
    let eyeH = look.eyeSize.height / look.size * 100
    let cy = t.top + t.h * t.eyeY
    let gap = t.w * t.eyeGap
    let colour = Oklch(0.78, 0.14, 12)
    ZStack(alignment: .topLeading) {
      ForEach([-1.0, 1.0], id: \.self) { side in
        let cx = 50 + side * (gap / 2 + eyeW * 0.6)
        Ellipse()
          .fill(
            EllipticalGradient(
              stops: [.init(color: colour.opacity(0.75), location: 0), .init(color: colour.opacity(0), location: 1)],
              center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
          )
          .frame(width: look.u(14), height: look.u(8))
          .offset(x: look.u(f(cx - 7)), y: look.u(f(cy + eyeH * 0.55)))
      }
    }
    .frame(width: look.size, height: look.size, alignment: .topLeading)
  }
}

// ── Accessory ────────────────────────────────────────────────────────────────

/// A sprout, a tuft or an antenna, planted just inside the top of the head, swaying on its own.
private struct BuddyAccessoryView: View {
  let look: BuddyLook
  let kind: BuddyTraits.Accessory

  var body: some View {
    let t = look.traits
    let h = look.hue
    let (l, c) = (look.l, look.c)
    let box = CGRect(x: look.u(f(50 + t.accX - 10)), y: look.u(f(t.top - 17)), width: look.u(20), height: look.u(20))
    let scale = CGAffineTransform(scaleX: look.size / 100, y: look.size / 100)
    let stroke = { (w: Double) in StrokeStyle(lineWidth: look.u(w), lineCap: .round) }
    ZStack(alignment: .topLeading) {
      switch kind {
      case .sprout:
        BuddyAccessory.stalk.applying(scale).stroke(Oklch(l - 0.1, c * 1.05, h + 8).color, style: stroke(1.4))
        BuddyAccessory.leaf.applying(scale).fill(Oklch(min(l + 0.06, 0.92), c * 1.05, h - 4).color)
        BuddyAccessory.leaf2.applying(scale).fill(Oklch(min(l + 0.12, 0.94), c * 0.85, h - 8).color)
      case .tuft:
        BuddyAccessory.tuft.applying(scale).fill(Oklch(min(l + 0.1, 0.94), c * 0.85, h - 8).color)
      case .antenna:
        BuddyAccessory.antenna.applying(scale).stroke(Oklch(l - 0.1, c * 1.05, h + 8).color, style: stroke(1.5))
        BuddyAccessory.bulb.applying(scale).fill(Oklch(min(l + 0.08, 0.94), c * 1.1, h - 6).color)
        if look.glossy { BuddyAccessory.shine.applying(scale).fill(Color.white.opacity(0.75)) }
      case .none:
        EmptyView()
      }
    }
    .frame(width: box.width, height: box.height, alignment: .topLeading)
    .scaleEffect(x: 1, y: look.frame.accessoryStretch, anchor: .bottom)
    .rotationEffect(.degrees(look.frame.accessory), anchor: .bottom)
    .offset(x: box.minX, y: box.minY)
  }
}

// ── Around it ────────────────────────────────────────────────────────────────

/// The contact shadow it stands on.
private struct BuddyContactShadow: View {
  let look: BuddyLook

  var body: some View {
    let w = look.u(f(look.traits.w) * 1.1)
    let h = look.u(8.5)
    let x = look.u(50 - f(look.traits.w) * 0.55)
    Ellipse()
      .fill(
        EllipticalGradient(
          stops: [.init(color: .black.opacity(0.65), location: 0), .init(color: .black.opacity(0.22), location: 0.55), .init(color: .black.opacity(0), location: 1)],
          center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5)
      )
      .frame(width: w, height: h)
      .scaleEffect(x: look.frame.shadow.0, y: look.frame.shadow.1)
      .opacity(look.frame.shadow.2)
      .offset(x: x, y: look.u(86.5))
  }
}

/// Waiting: a warm amber glow behind it, which means "needs you".
private struct BuddyGlow: View {
  let look: BuddyLook
  let scale: Double
  let opacity: Double

  var body: some View {
    let d = look.u(128)
    let mid = f(look.traits.top + look.traits.h * 0.52)
    Circle()
      .fill(RadialGradient(
        stops: [
          .init(color: Oklch(0.84, 0.15, 75).opacity(0.55), location: 0), .init(color: Oklch(0.82, 0.15, 72).opacity(0.28), location: 0.45),
          .init(color: Oklch(0.8, 0.15, 70).opacity(0), location: 1),
        ],
        center: .center, startRadius: 0, endRadius: d / 2))
      .frame(width: d, height: d)
      .scaleEffect(scale)
      .opacity(opacity)
      .offset(x: look.u(-14), y: look.u(mid - 64))
  }
}

/// Speaking: a soft ring of its own colour, caught partway out.
private struct BuddyRipple: View {
  let look: BuddyLook
  let scale: Double
  let opacity: Double

  var body: some View {
    let d = look.u(128)
    let colour = Oklch(0.75, 0.15, look.hue)
    let mid = f(look.traits.top + look.traits.h * 0.52)
    Circle()
      .fill(RadialGradient(
        stops: [.init(color: colour.opacity(0), location: 0.62), .init(color: colour.opacity(0.38), location: 0.78), .init(color: colour.opacity(0), location: 1)],
        center: .center, startRadius: 0, endRadius: d / 2))
      .frame(width: d, height: d)
      .scaleEffect(scale)
      .opacity(opacity)
      .offset(x: look.u(-14), y: look.u(mid - 64))
  }
}

extension BuddyPose {
  /// In the upright island the compact regions share a centre. Account for the lean about the
  /// feet and the hop, so it's the body that lines up with the clock, whatever the seed.
  func upright(seed: String) -> CGSize {
    let traits = BuddyTraits(seed: seed)
    let frame = BuddyFrame(pose: self, traits: traits)
    let transform = CGAffineTransform(scaleX: 0.24, y: 0.24).concatenating(frame.body(size: 24))
    let bounds = traits.body(tiny: false).applying(transform).cgPath.boundingBoxOfPath
    return CGSize(width: 2.5 + 12 - bounds.midX, height: 2.5 - bounds.minY)
  }
}
