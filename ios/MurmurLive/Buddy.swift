// The Buddy, every agent's face, for the Dynamic Island and the Lock Screen: a port of src/ui/buddy.tsx and buddy.css
// that draws the same body from the same seed, lit the same way (the gradient, the shade, the light bounced off the floor,
// the rim, the sheen), with the same eyes, cheeks and accessory, held still in one of its poses (BuddyPose.swift).
// Each layer is its own small view, named for the part of the web Buddy it is.

import SwiftUI

struct BuddyView: View {
  let hue: Double
  let seed: String
  let state: BuddyPose
  let size: CGFloat

  init(hue: Double, seed: String, state: BuddyPose, size: CGFloat) {
    self.hue = hue
    self.seed = seed
    self.state = state
    self.size = size
  }

  var body: some View {
    let look = BuddyLook(hue: hue, seed: seed, pose: state, size: size)
    ZStack(alignment: .topLeading) {
      if let glow = look.frame.glow { BuddyGlow(look: look, scale: glow.0, opacity: glow.1) }
      if let ripple = look.frame.ripple { BuddyRipple(look: look, scale: ripple.0, opacity: ripple.1) }
      BuddyContactShadow(look: look)
      ZStack(alignment: .topLeading) {
        if let accessory = look.accessory { BuddyAccessoryView(look: look, kind: accessory) }
        BuddyBody(look: look)
        if let sheen = look.frame.sheen, !look.tiny { BuddySheen(look: look, shift: sheen).opacity(look.frame.sheenOpacity) }
        if let cheeks = look.cheeks, !look.tiny { BuddyCheeks(look: look).opacity(cheeks) }
        BuddyEyes(look: look)
      }
      .frame(width: size, height: size, alignment: .topLeading)
      .transformEffect(look.frame.body(size: size))
    }
    .frame(width: size, height: size, alignment: .topLeading)
    // (Asleep, the whole of it fades a little, as one: `.buddy { opacity }`.)
    .compositingGroup()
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
  let path: Path

  init(hue: Double, seed: String, pose: BuddyPose, size: CGFloat) {
    traits = BuddyTraits(seed: seed)
    frame = BuddyFrame(pose: pose, traits: traits, seed: seed)
    self.size = size
    self.hue = hue
    tiny = size < 24
    glossy = size >= 40
    path = traits.body(tiny: tiny).applying(CGAffineTransform(scaleX: size / 100, y: size / 100))
  }

  /// A length in the 100 box, in points.
  func u(_ n: Double) -> CGFloat { CGFloat(n) * size / 100 }

  /// Not under 24 points, where it would be a smudge. (On the page its little SVG sits on the line's text baseline, so it
  /// slips down behind the head at small sizes; this draws it where buddy.tsx puts it, planted on top.)
  var accessory: BuddyTraits.Accessory? { tiny || traits.acc == .none ? nil : traits.acc }

  /// The cheeks' opacity: the seed's own (rosy or not), unless the pose says for everyone (done blushes, asleep doesn't).
  var cheeks: Double? { frame.cheeks ?? (traits.rosy ? 0.38 : nil) }

  // ── Colours (buddy.css "Paint"): its usual lightness and chroma, grey while asleep, a warm rim while waiting ──

  /// `--l` and `--c`.
  var l: Double { frame.asleep ? 0.74 : 0.66 }
  var c: Double { frame.asleep ? 0.018 : 0.19 }
  var base: Oklch { Oklch(l, c, hue) }
  var highlight: Color { base.lab.mix(0.42, Oklch(0.97, 0.045, 60).lab).color }
  var low: Color { Oklch(l - 0.13, c * 1.06, hue).lab.mix(0.86, Oklch(0.42, 0.15, 285).lab).color }
  var shade: Color { Oklch(l - 0.3, c * 0.95, hue).lab.mix(0.85, Oklch(0.3, 0.12, 285).lab).color.opacity(0.5) }
  var bounce: Color { (frame.warm ? Oklch(0.86, 0.15, 72).lab : base.lab.mix(0.55, Oklch(0.93, 0.06, hue).lab)).color.opacity(0.4) }
  var rim: Color { (frame.warm ? Oklch(0.9, 0.17, 80) : Oklch(0.98, 0.03, hue)).opacity(0.38) }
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

/// The body: one gradient, then soft volume baked in (a core shadow at the lower right, light bounced up off the floor
/// along the bottom, a rim of light at the upper left), and a gentle specular sheen. `BuddyBody` in buddy.tsx.
private struct BuddyBody: View {
  let look: BuddyLook

  var body: some View {
    ZStack(alignment: .topLeading) {
      BodyGradient(look: look)
      InnerLight(path: look.path, color: look.shade, blur: look.u(7.5), offset: CGSize(width: look.u(-5), height: look.u(-7)))
      InnerLight(path: look.path, color: look.bounce, blur: look.u(1.8), offset: CGSize(width: look.u(-0.4), height: look.u(-2.6)))
      InnerLight(path: look.path, color: look.rim, blur: look.u(1.8), offset: CGSize(width: look.u(1.6), height: look.u(2.6)))
      Specular(look: look)
    }
    .frame(width: look.size, height: look.size, alignment: .topLeading)
  }
}

/// The SVG's radial gradient over the body's own bounds (`objectBoundingBox`), so it's an ellipse the body's shape.
private struct BodyGradient: View {
  let look: BuddyLook

  var body: some View {
    let box = look.path.cgPath.boundingBoxOfPath
    let n = look.size
    // Lit from a point a little above and left of the gradient's centre (its focus), drawn about their middle.
    Rectangle()
      .fill(
        RadialGradient(
          stops: [.init(color: look.highlight, location: 0), .init(color: look.base.color, location: 0.52), .init(color: look.low, location: 1)],
          center: UnitPoint(x: 0.35, y: 0.11), startRadius: 0, endRadius: 1.02 * n)
      )
      .frame(width: n, height: n)
      .transformEffect(CGAffineTransform(a: box.width / n, b: 0, c: 0, d: box.height / n, tx: box.minX, ty: box.minY))
      .frame(width: look.size, height: look.size, alignment: .topLeading)
      .mask(alignment: .topLeading) { look.path.fill(Color.white) }
  }
}

/// Light or shadow on the inside of an edge: the body less a blurred, shifted copy of itself (the SVG filter's
/// `feOffset` and `feComposite out`).
private struct InnerLight: View {
  let path: Path
  let color: Color
  let blur: CGFloat
  let offset: CGSize

  var body: some View {
    path.fill(color)
      .mask(alignment: .topLeading) {
        ZStack(alignment: .topLeading) {
          path.fill(Color.white)
          path.offsetBy(dx: offset.width, dy: offset.height).fill(Color.white)
            .blur(radius: blur * BuddyLook.blurScale)
            .blendMode(.destinationOut)
        }
        .compositingGroup()
      }
  }
}

extension BuddyLook {
  /// SwiftUI's blur radius for a Gaussian of the given standard deviation (the SVG's `stdDeviation`).
  static let blurScale: CGFloat = 1
}

/// The specular sheen: a soft white ellipse tipped up to the left, clipped to the body.
private struct Specular: View {
  let look: BuddyLook

  var body: some View {
    let t = look.traits
    let c = CGPoint(x: look.u(f(50 - t.w * 0.16)), y: look.u(f(t.top + t.h * 0.19)))
    let rx = look.u(f(t.w * 0.3))
    let ry = look.u(f(t.h * 0.17))
    Circle()
      .fill(
        RadialGradient(
          stops: [.init(color: .white.opacity(0.42), location: 0), .init(color: .white.opacity(0.14), location: 0.5), .init(color: .white.opacity(0), location: 1)],
          center: .center, startRadius: 0, endRadius: rx)
      )
      .frame(width: rx * 2, height: rx * 2)
      .transformEffect(
        CGAffineTransform(translationX: -rx, y: -rx)
          .concatenating(CGAffineTransform(scaleX: 1, y: ry / rx))
          .concatenating(CGAffineTransform(rotationAngle: -30 * .pi / 180))
          .concatenating(CGAffineTransform(translationX: c.x, y: c.y))
      )
      .frame(width: look.size, height: look.size, alignment: .topLeading)
      .mask(alignment: .topLeading) { look.path.fill(Color.white) }
  }
}

/// Thinking: a band of light partway through the body.
private struct BuddySheen: View {
  let look: BuddyLook
  let shift: Double

  var body: some View {
    let w = look.size * 0.46
    let h = look.size * 1.2
    // CSS's 100deg gradient line, its length the box's extent along it.
    let angle = 100 * Double.pi / 180
    let dir = CGVector(dx: sin(angle), dy: -cos(angle))
    let length = abs(w * dir.dx) + abs(h * dir.dy)
    let half = CGVector(dx: dir.dx * length / 2 / w, dy: dir.dy * length / 2 / h)
    let light = Oklch(0.98, 0.04, look.hue)
    Rectangle()
      .fill(
        LinearGradient(
          stops: [
            .init(color: light.opacity(0), location: 0), .init(color: light.opacity(0.32), location: 0.45),
            .init(color: .white.opacity(0.42), location: 0.52), .init(color: .white.opacity(0), location: 1),
          ],
          startPoint: UnitPoint(x: 0.5 - half.dx, y: 0.5 - half.dy), endPoint: UnitPoint(x: 0.5 + half.dx, y: 0.5 + half.dy))
      )
      .frame(width: w, height: h)
      .transformEffect(
        CGAffineTransform(translationX: -w / 2, y: -h / 2)
          .concatenating(CGAffineTransform(a: 1, b: 0, c: tan(-12 * Double.pi / 180), d: 1, tx: 0, ty: 0))
          .concatenating(CGAffineTransform(translationX: w / 2 + shift / 100 * w, y: h / 2 - look.size * 0.1))
      )
      .frame(width: look.size, height: look.size, alignment: .topLeading)
      .mask(alignment: .topLeading) { look.path.fill(Color.white) }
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
    }
    .frame(width: look.size, height: look.size, alignment: .topLeading)
    .transformEffect(CGAffineTransform(translationX: look.size * look.frame.gaze.0, y: look.size * look.frame.gaze.1))
  }
}

private struct Eye: View {
  let look: BuddyLook
  let box: CGRect

  var body: some View {
    let s = look.size
    let eye = look.eye
    ZStack(alignment: .topLeading) {
      if let closed = look.frame.closed {
        ClosedEye(look: look, box: box, closed: closed)
      } else if look.glossy {
        // A hairline of light under the pill and a faint ring round it (its box-shadows), then the pill and its glint.
        Capsule().fill(Color.white.opacity(0.08))
          .frame(width: box.width + s * 0.008, height: box.height + s * 0.008)
          .offset(x: -s * 0.004, y: -s * 0.004)
        Capsule().fill(Color.white.opacity(0.28))
          .frame(width: box.width, height: box.height)
          .offset(y: s * 0.006)
          .blur(radius: s * 0.002)
        EllipseGradient(
          stops: [
            .init(color: Oklch(eye.l + 0.08, eye.c, eye.h).color, location: 0), .init(color: eye.color, location: 0.55),
            .init(color: Oklch(eye.l - 0.06, eye.c, eye.h).color, location: 1),
          ],
          size: box.size, centre: CGPoint(x: box.width * 0.4, y: box.height * 0.3), rx: box.width * 1.2, ry: box.height * 0.9)
        .clipShape(Capsule())
        Ellipse().fill(Color.white.opacity(0.92))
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

/// An eye shut: an arc of a ring the width of the pill and a bit (`.buddy-arc`, a circle with only its top border coloured),
/// ∩ when happy; turned over and raised, ∪, when asleep.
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

/// The top quarter of a ring, cut square to its centre at each end (where a circle's top border meets its transparent sides).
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
        EllipseGradient(
          stops: [.init(color: colour.opacity(0.75), location: 0), .init(color: colour.opacity(0), location: 1)],
          size: CGSize(width: look.u(14), height: look.u(8)), centre: CGPoint(x: look.u(7), y: look.u(4)), rx: look.u(7), ry: look.u(4))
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

/// The contact shadow it stands on: on dark, a faint pool of its own light under a soft dark core (buddy.css's dark recipe,
/// since the island and the Lock Screen card are always dark).
private struct BuddyContactShadow: View {
  let look: BuddyLook

  var body: some View {
    let w = look.u(f(look.traits.w) * 1.2)
    let h = look.u(9)
    let x = look.u(50 - f(look.traits.w) * 0.6)
    let pool = Oklch(0.62, 0.12, look.hue)
    ZStack {
      EllipseGradient(
        stops: [.init(color: pool.opacity(0.26), location: 0), .init(color: pool.opacity(0), location: 1)],
        size: CGSize(width: w, height: h), centre: CGPoint(x: w / 2, y: h / 2), rx: w / 2, ry: h / 2)
      EllipseGradient(
        stops: [.init(color: .black.opacity(0.7), location: 0), .init(color: .black.opacity(0.25), location: 0.55), .init(color: .black.opacity(0), location: 1)],
        size: CGSize(width: w, height: h), centre: CGPoint(x: w / 2, y: h / 2), rx: w * 0.39, ry: h * 0.31)
    }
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

/// A CSS radial gradient whose end is an ellipse (rx, ry) about `centre`, over a box of `size`. Past the ellipse it holds
/// its last colour, which here is always clear or covers the box anyway.
struct EllipseGradient: View {
  let stops: [Gradient.Stop]
  let size: CGSize
  let centre: CGPoint
  let rx: CGFloat
  let ry: CGFloat

  var body: some View {
    Rectangle()
      .fill(EllipticalGradient(stops: stops, center: .center, startRadiusFraction: 0, endRadiusFraction: 0.5))
      .frame(width: rx * 2, height: ry * 2)
      .offset(x: centre.x - rx, y: centre.y - ry)
      .frame(width: size.width, height: size.height, alignment: .topLeading)
      .clipped()
  }
}
