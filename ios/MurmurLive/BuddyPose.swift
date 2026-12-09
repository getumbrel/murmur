// A Live Activity can't run animations of its own, so each of the Buddy's states is one still frame: its CSS loops
// (src/ui/buddy.css) worked out at the moment the mock-ups held them, with this agent's own rhythm (its seed's delays and
// durations), and the blink left open. The keyframes below are buddy.css's, number for number, with their timing curves.

import CoreGraphics
import Foundation

/// The poses the island shows. A call's four (connecting and ended are the Buddy at rest, as on the call screen, `buddyFor`
/// in call.tsx), and an agent at work's four: working, waiting on the person (asking first), done, and asleep (`offline`:
/// lost touch). Named as buddy.tsx names its states.
enum BuddyPose: String, CaseIterable {
  case idle, listening, thinking, speaking, working, waiting, done, offline

  /// When each loop is held, in milliseconds into it: the mock-ups' own picks (report-mock.md), chosen so every pose reads.
  func moment(seed: String) -> Double {
    switch self {
    case .listening: 1500
    case .thinking: 3500
    case .speaking: 3900
    // Held a little earlier for Basil, whose glance would otherwise be on its way back.
    case .idle: seed == "basil" ? 1500 : 2300
    case .working: 1900
    case .done: 2300
    // Between two "hey!" bobs, at rest and perked, for each agent's own rhythm.
    case .waiting: seed == "basil" ? 3100 : seed == "scout" ? 5900 : 3900
    case .offline: seed == "scout" || seed == "basil" ? 1500 : 2300
    }
  }
}

/// A cubic-bezier timing curve, solved for y at a given x as a browser does.
struct Curve {
  let x1, y1, x2, y2: Double

  static let linear = Curve(x1: 0, y1: 0, x2: 1, y2: 1)
  /// CSS's own keywords.
  static let easeInOut = Curve(x1: 0.42, y1: 0, x2: 0.58, y2: 1)
  static let easeIn = Curve(x1: 0.42, y1: 0, x2: 1, y2: 1)
  static let easeOut = Curve(x1: 0, y1: 0, x2: 0.58, y2: 1)
  /// Murmur's `--ease-out`.
  static let out = Curve(x1: 0.16, y1: 1, x2: 0.3, y2: 1)
  /// Murmur's `--ease-sheet`.
  static let sheet = Curve(x1: 0.32, y1: 0.72, x2: 0, y2: 1)

  func callAsFunction(_ x: Double) -> Double {
    guard x > 0 else { return 0 }
    guard x < 1 else { return 1 }
    func bez(_ t: Double, _ a: Double, _ b: Double) -> Double { 3 * a * t * (1 - t) * (1 - t) + 3 * b * t * t * (1 - t) + t * t * t }
    var lo = 0.0, hi = 1.0, t = x
    for _ in 0..<40 {
      let v = bez(t, x1, x2)
      if abs(v - x) < 1e-7 { break }
      if v < x { lo = t } else { hi = t }
      t = (lo + hi) / 2
    }
    return bez(t, y1, y2)
  }
}

/// One loop of keyframes: offsets with the values they hold, eased between each pair as CSS does. A keyframe can name the
/// curve to the next one (its `animation-timing-function`); any that doesn't uses the animation's own.
struct Keyframes {
  let frames: [(Double, [Double])]
  let curve: Curve
  var curves: [Curve?] = []

  func at(_ p: Double) -> [Double] {
    var i = 0
    while i < frames.count - 2 && p >= frames[i + 1].0 { i += 1 }
    let (a, va) = frames[i]
    let (b, vb) = frames[i + 1]
    let ease = i < curves.count ? curves[i] ?? curve : curve
    let k = ease(b > a ? (p - a) / (b - a) : 1)
    return zip(va, vb).map { $0 + ($1 - $0) * k }
  }

  /// Where a loop is at `ms` into its animation, or nil while its delay hasn't run out or (a one-off) once it's over.
  static func progress(_ ms: Double, duration: Double, delay: Double = 0, once: Bool = false) -> Double? {
    let active = ms - delay * 1000
    let length = duration * 1000
    guard active >= 0, !once || active < length else { return nil }
    return active.truncatingRemainder(dividingBy: length) / length
  }

  static let breathe = Keyframes(frames: [(0, [1, 1]), (0.5, [0.994, 1.02]), (1, [1, 1])], curve: .easeInOut)
  static let glance = Keyframes(
    frames: [
      (0, [0, 0]), (0.38, [0, 0]), (0.42, [-0.035, 0.004]), (0.54, [-0.035, 0.004]), (0.58, [0, 0]), (0.8, [0, 0]),
      (0.84, [0.03, -0.012]), (0.92, [0.03, -0.012]), (0.96, [0, 0]), (1, [0, 0]),
    ], curve: .easeInOut)
  /// translateY (% of the box), scale x, scale y.
  static let nod = Keyframes(
    frames: [(0, [0, 1, 1]), (0.58, [0, 1, 1]), (0.66, [1.2, 1.02, 0.965]), (0.76, [-0.6, 0.99, 1.015]), (0.86, [0, 1, 1]), (1, [0, 1, 1])],
    curve: .easeInOut)
  static let sway = Keyframes(frames: [(0, [0]), (0.25, [-2.6]), (0.75, [2.6]), (1, [0])], curve: .easeInOut)
  static let ponder = Keyframes(frames: [(0, [0]), (0.35, [0.014]), (0.85, [-0.014]), (1, [0])], curve: .easeInOut)
  static let sheen = Keyframes(frames: [(0, [-110]), (0.7, [240]), (1, [240])], curve: .sheet)
  static let inhale = Keyframes(frames: [(0, [1, 1]), (0.6, [0.975, 1.045]), (1, [1, 1])], curve: .out)
  static let talk = Keyframes(
    frames: [
      (0, [1, 1]), (0.09, [0.975, 1.045]), (0.17, [1.015, 0.98]), (0.27, [0.97, 1.055]), (0.36, [1.02, 0.975]), (0.44, [1, 1]),
      (0.55, [0.985, 1.03]), (0.62, [1.01, 0.99]), (0.74, [0.965, 1.06]), (0.85, [1.015, 0.98]), (1, [1, 1]),
    ], curve: .easeInOut)
  static let chatter = Keyframes(frames: [(0, [0]), (0.27, [-0.012]), (0.44, [0]), (0.74, [-0.014]), (1, [0])], curve: .easeInOut)
  static let accSway = Keyframes(frames: [(0, [-3]), (0.5, [4]), (1, [-3])], curve: .easeInOut)
  static let rippleScale = Keyframes(frames: [(0, [0.82]), (1, [1.18])], curve: .out)
  static let rippleOpacity = Keyframes(frames: [(0, [0]), (0.25, [1]), (1, [0])], curve: .out)

  // ── An agent at work ──

  /// Working: two busy hops, then a beat of rest. translateY (%), scale x, scale y; each keyframe with its own curve.
  static let hop = Keyframes(
    frames: [
      (0, [0, 1, 1]), (0.07, [0, 1.07, 0.9]), (0.17, [-6.5, 0.95, 1.07]), (0.25, [-8.5, 1, 1.01]), (0.34, [0, 1.08, 0.9]),
      (0.41, [0, 0.98, 1.03]), (0.46, [0, 1.05, 0.94]), (0.54, [-4, 0.97, 1.04]), (0.62, [0, 1.06, 0.92]), (0.7, [0, 0.99, 1.015]),
      (0.78, [0, 1, 1]), (1, [0, 1, 1]),
    ], curve: .linear,
    curves: [.easeOut, .easeOut, .easeOut, .easeIn, .easeOut, .easeInOut, .easeOut, .easeIn, .easeOut, .easeInOut])
  /// The shadow under the hops: scale x, scale y. Its opacity is a track of its own (it isn't given at every keyframe).
  static let hopShadow = Keyframes(
    frames: [
      (0, [1.04, 1]), (0.07, [1.04, 1]), (0.25, [0.72, 0.72]), (0.34, [1.06, 1]), (0.46, [1, 1]), (0.54, [0.84, 0.84]), (0.62, [1.04, 1]),
      (0.78, [1, 1]), (1, [1, 1]),
    ], curve: .linear, curves: [.easeOut, .easeOut, .easeIn, nil, .easeOut, .easeIn])
  static let hopShadowOpacity = Keyframes(
    frames: [(0, [1]), (0.07, [1]), (0.25, [0.55]), (0.34, [1]), (0.54, [0.75]), (0.62, [1]), (0.78, [1]), (1, [1])],
    curve: .linear, curves: [.easeOut, .easeOut, .easeIn, nil, .easeIn])
  /// The eyes scanning side to side, as fractions of the size.
  static let scan = Keyframes(frames: [(0, [-0.04]), (0.45, [0.04]), (0.55, [0.04]), (1, [-0.04])], curve: .easeInOut)
  /// The accessory lagging the hops: rotation (degrees), scale y.
  static let accHop = Keyframes(
    frames: [
      (0, [0, 1]), (0.1, [0, 1]), (0.2, [-14, 0.92]), (0.31, [10, 1.06]), (0.4, [-12, 0.94]), (0.5, [7, 1]), (0.58, [-9, 1]), (0.67, [8, 1]),
      (0.78, [-4, 1]), (0.9, [0, 1]), (1, [0, 1]),
    ], curve: .linear)
  /// Waiting: crouch, spring up tall, land perked (once). translateY (%), scale x, scale y, rotation.
  static let perk = Keyframes(
    frames: [(0, [0, 1, 1, 0]), (0.22, [0, 1.06, 0.9, 0]), (0.48, [-7, 0.94, 1.09, 0]), (0.68, [0, 1.04, 0.95, 0]), (0.84, [0, 0.99, 1.015, 0]), (1, [0, 1, 1, 0])],
    curve: .linear, curves: [.easeInOut, Curve(x1: 0.2, y1: 0.8, x2: 0.4, y2: 1), .easeIn, .easeOut])
  static let perkShadow = Keyframes(frames: [(0, [1, 1]), (0.22, [1, 1]), (0.48, [0.78, 0.6]), (0.68, [1, 1]), (1, [1, 1])], curve: .linear)
  /// "Hey!": a quick up-down-up with a wiggle, then waits. translateY (%), scale x, scale y, rotation.
  static let hey = Keyframes(
    frames: [
      (0, [0, 1, 1, 0]), (0.52, [0, 1, 1, 0]), (0.58, [0, 1.05, 0.93, 0]), (0.65, [-7, 0.96, 1.05, -3]), (0.72, [0, 1.04, 0.95, 0]),
      (0.78, [-4, 0.98, 1.03, 3]), (0.85, [0, 1.02, 0.98, 0]), (0.92, [0, 1, 1, 0]), (1, [0, 1, 1, 0]),
    ], curve: .out)
  /// Its shadow: scale, opacity.
  static let heyShadow = Keyframes(
    frames: [(0, [1, 1]), (0.58, [1, 1]), (0.65, [0.8, 0.7]), (0.72, [1, 1]), (0.78, [0.88, 0.8]), (0.85, [1, 1]), (1, [1, 1])], curve: .out)
  /// The amber glow behind it, breathing: scale, opacity.
  static let glow = Keyframes(frames: [(0, [0.92, 0.75]), (0.5, [1.06, 1]), (1, [0.92, 0.75])], curve: .easeInOut)
  /// Done: one big happy jump (once). translateY (%), scale x, scale y, rotation.
  static let joy = Keyframes(
    frames: [
      (0, [0, 1, 1, 0]), (0.18, [1, 1.1, 0.84, 0]), (0.34, [-15, 0.92, 1.1, -5]), (0.46, [-18, 1.01, 1, 4]), (0.58, [0, 1.1, 0.87, 0]),
      (0.7, [0, 0.96, 1.05, 0]), (0.82, [0, 1.02, 0.98, 0]), (0.92, [0, 1, 1, 0]), (1, [0, 1, 1, 0]),
    ], curve: .linear,
    curves: [.easeInOut, Curve(x1: 0.2, y1: 0.8, x2: 0.4, y2: 1), .easeOut, .easeIn, .easeOut, .easeInOut, .easeInOut])
  static let joyShadow = Keyframes(
    frames: [(0, [1, 1, 1]), (0.18, [1.08, 1, 1]), (0.46, [0.66, 0.66, 0.45]), (0.58, [1.08, 1, 1]), (0.92, [1, 1, 1]), (1, [1, 1, 1])],
    curve: .linear, curves: [nil, nil, .easeIn])
  /// Then a contented sway, in degrees.
  static let content = Keyframes(frames: [(0, [0]), (0.3, [-2]), (0.7, [2]), (1, [0])], curve: .easeInOut)
  /// Asleep: slow, deep breaths.
  static let sleep = Keyframes(frames: [(0, [1, 1]), (0.45, [1.012, 1.04]), (1, [1, 1])], curve: .easeInOut)
}

/// Closed eyes: an arc the width of the pill and a bit. ∩ is happy, ∪ is asleep.
enum ClosedEyes { case happy, asleep }

/// Everything about one still frame that isn't the Buddy's shape: how it's held, where it looks, what glows, its colours.
struct BuddyFrame {
  /// The held pose (`.buddy-pose`): rotation in degrees and scale, about the feet.
  var rotation = 0.0
  var scale = (1.0, 1.0)
  /// The loop's own movement (`.buddy-act`): a nod, a sway, a syllable, a hop.
  var actLift = 0.0
  var actRotation = 0.0
  var actScale = (1.0, 1.0)
  /// The loop's functions are written translate, scale, rotate (hop, hey, joy) rather than translate, rotate, scale.
  var actScalesFirst = false
  /// Breathing (`.buddy-breath`).
  var breath = (1.0, 1.0)
  /// Where the eyes are, as fractions of the size (`.buddy-face` and `.buddy-look` together).
  var gaze = (0.0, 0.0)
  /// The eyes' own scale.
  var eyes = (1.0, 1.0)
  /// Eyes shut, as arcs, or nil for the open pills.
  var closed: ClosedEyes?
  /// The accessory's sway in degrees, and its stretch (working's hop).
  var accessory = 0.0
  var accessoryStretch = 1.0
  /// Thinking and working: the light moving through the body, as translateX (% of its own width), and how strong it is.
  var sheen: Double?
  var sheenOpacity = 1.0
  /// Speaking: the ring of its own colour, as (scale, opacity), or nil.
  var ripple: (Double, Double)?
  /// Waiting: the warm amber glow behind it, as (scale, opacity), or nil.
  var glow: (Double, Double)?
  /// The contact shadow: its scale (x, y) and opacity, which a hop shrinks.
  var shadow = (1.0, 1.0, 1.0)
  /// The cheeks' opacity, where the state sets it for everyone (done blushes, asleep doesn't), or nil for the seed's own.
  var cheeks: Double?
  /// Waiting: the rim and bounce light turn warm.
  var warm = false
  /// Asleep: grey (its lightness and chroma), its eyes darker, the whole of it a little faded.
  var asleep = false
  var opacity = 1.0

  init(pose: BuddyPose, traits t: BuddyTraits, seed: String) {
    let ms = pose.moment(seed: seed)
    // The seed's rhythm, rounded as the page writes it into its styles.
    let delay = f(-t.phase * 10)
    let side = t.side
    rotation = f(t.tilt)
    if pose == .offline {
      if let p = Keyframes.progress(ms, duration: 6.5, delay: delay) {
        let v = Keyframes.sleep.at(p)
        breath = (v[0], v[1])
      }
    } else if let p = Keyframes.progress(ms, duration: f(t.breath), delay: delay) {
      let v = Keyframes.breathe.at(p)
      breath = (v[0], v[1])
    }
    var look = (0.0, 0.0)
    var accDuration = 5.2
    var accDelay = delay
    var accSways = true
    switch pose {
    case .idle:
      if let p = Keyframes.progress(ms, duration: f(t.glance), delay: delay) {
        let v = Keyframes.glance.at(p)
        look = (v[0], v[1])
      }
    case .listening:
      rotation += side * 3
      scale = (1.025, 0.975)
      gaze = (0, 0.05)
      eyes = (1.08, 1.08)
      if let p = Keyframes.progress(ms, duration: 3.2, delay: delay * 0.3) {
        let v = Keyframes.nod.at(p)
        actLift = v[0]
        actScale = (v[1], v[2])
      }
    case .thinking:
      scale = (1, 1.01)
      gaze = (side * 0.035, -0.055)
      eyes = (1, 0.78)
      if let p = Keyframes.progress(ms, duration: 3.4) { actRotation = Keyframes.sway.at(p)[0] }
      if let p = Keyframes.progress(ms, duration: 3.4) { look.0 = Keyframes.ponder.at(p)[0] }
      if let p = Keyframes.progress(ms, duration: 2.6) { sheen = Keyframes.sheen.at(p)[0] }
      accDuration = 3.4
      accDelay = 0.25
    case .speaking:
      gaze = (0, -0.02)
      eyes = (1, 0.92)
      // A breath in before the first word, then syllables.
      if let p = Keyframes.progress(ms, duration: 0.38, once: true) {
        let v = Keyframes.inhale.at(p)
        actScale = (v[0], v[1])
      }
      if let p = Keyframes.progress(ms, duration: 1.7, delay: 0.38) {
        let v = Keyframes.talk.at(p)
        actScale = (v[0], v[1])
      }
      if let p = Keyframes.progress(ms, duration: 1.7) { look.1 = Keyframes.chatter.at(p)[0] }
      if let p = Keyframes.progress(ms, duration: 1.7) { ripple = (Keyframes.rippleScale.at(p)[0], Keyframes.rippleOpacity.at(p)[0]) }
    case .working:
      // Busy little double hops, eyes narrowed and scanning, a quicker light through the body.
      scale = (1.02, 0.98)
      gaze = (0, 0.03)
      eyes = (1, 0.8)
      actScalesFirst = true
      if let p = Keyframes.progress(ms, duration: 1.5) {
        let v = Keyframes.hop.at(p)
        actLift = v[0]
        actScale = (v[1], v[2])
        let s = Keyframes.hopShadow.at(p)
        shadow = (s[0], s[1], Keyframes.hopShadowOpacity.at(p)[0])
        let a = Keyframes.accHop.at(p)
        accessory = a[0]
        accessoryStretch = a[1]
      }
      if let p = Keyframes.progress(ms, duration: 3) { look.0 = Keyframes.scan.at(p)[0] }
      if let p = Keyframes.progress(ms, duration: 1.5) { sheen = Keyframes.sheen.at(p)[0] }
      sheenOpacity = 0.7
      accSways = false
    case .waiting:
      // Perked up tall with wide eyes, a warm amber glow, and a "hey!" every couple of seconds.
      scale = (0.975, 1.045)
      gaze = (0, -0.015)
      eyes = (1.14, 1.14)
      warm = true
      actScalesFirst = true
      var act: [Double]?
      if let p = Keyframes.progress(ms, duration: 0.68, once: true) {
        act = Keyframes.perk.at(p)
        let s = Keyframes.perkShadow.at(p)
        shadow = (s[0], s[0], s[1])
      }
      if let p = Keyframes.progress(ms, duration: 2.4, delay: 0.68) {
        act = Keyframes.hey.at(p)
        let s = Keyframes.heyShadow.at(p)
        shadow = (s[0], s[0], s[1])
      }
      if let act {
        actLift = act[0]
        actScale = (act[1], act[2])
        actRotation = act[3]
      }
      if let p = Keyframes.progress(ms, duration: 2.4) {
        let g = Keyframes.glow.at(p)
        glow = (g[0], g[1])
      }
    case .done:
      // Happy ∩ ∩ eyes, rosy cheeks, a joyful hop and then a contented sway.
      gaze = (0, -0.01)
      closed = .happy
      cheeks = 0.85
      actScalesFirst = true
      if let p = Keyframes.progress(ms, duration: 1.2, once: true) {
        let v = Keyframes.joy.at(p)
        actLift = v[0]
        actScale = (v[1], v[2])
        actRotation = v[3]
        let s = Keyframes.joyShadow.at(p)
        shadow = (s[0], s[1], s[2])
      }
      if let p = Keyframes.progress(ms, duration: 3.6, delay: 1.2) { actRotation = Keyframes.content.at(p)[0] }
    case .offline:
      // Grey and asleep: eyes closed, slow deep breaths, a little slumped, the accessory drooping.
      scale = (1.035, 0.955)
      gaze = (0, 0.03)
      closed = .asleep
      cheeks = 0
      asleep = true
      opacity = 0.85
      shadow = (1, 1, 0.7)
      accessory = side * 32
      accSways = false
    }
    gaze = (gaze.0 + look.0, gaze.1 + look.1)
    if accSways, let p = Keyframes.progress(ms, duration: accDuration, delay: accDelay) { accessory = Keyframes.accSway.at(p)[0] }
  }

  /// The body's whole transform in a box of `size` points: pose, then the loop, then breath, each about the feet.
  func body(size: Double) -> CGAffineTransform {
    let feet = CGPoint(x: size * 0.5, y: size * 0.91)
    let pose = CGAffineTransform.about(feet, rotate: rotation, scale: scale)
    let act =
      actScalesFirst
      ? CGAffineTransform.about(feet, lift: actLift / 100 * size, scaleThenRotate: actScale, rotate: actRotation)
      : CGAffineTransform.about(feet, lift: actLift / 100 * size, rotate: actRotation, scale: actScale)
    let breathe = CGAffineTransform.about(feet, scale: breath)
    // (CSS applies the innermost first: breath, then the loop, then the pose.)
    return breathe.concatenating(act).concatenating(pose)
  }
}

extension CGAffineTransform {
  /// translateY(lift) rotate(deg) scale(x, y) about a point, as a CSS transform with that transform-origin.
  static func about(_ o: CGPoint, lift: Double = 0, rotate deg: Double = 0, scale: (Double, Double) = (1, 1)) -> CGAffineTransform {
    CGAffineTransform(translationX: -o.x, y: -o.y)
      .concatenating(CGAffineTransform(scaleX: scale.0, y: scale.1))
      .concatenating(CGAffineTransform(rotationAngle: deg * .pi / 180))
      .concatenating(CGAffineTransform(translationX: 0, y: lift))
      .concatenating(CGAffineTransform(translationX: o.x, y: o.y))
  }

  /// translateY(lift) scale(x, y) rotate(deg) about a point: the order buddy.css writes its hops in.
  static func about(_ o: CGPoint, lift: Double, scaleThenRotate scale: (Double, Double), rotate deg: Double) -> CGAffineTransform {
    CGAffineTransform(translationX: -o.x, y: -o.y)
      .concatenating(CGAffineTransform(rotationAngle: deg * .pi / 180))
      .concatenating(CGAffineTransform(scaleX: scale.0, y: scale.1))
      .concatenating(CGAffineTransform(translationX: 0, y: lift))
      .concatenating(CGAffineTransform(translationX: o.x, y: o.y))
  }
}
