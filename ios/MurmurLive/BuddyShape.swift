// The Buddy's shape, worked out from its seed exactly as src/ui/buddy.tsx does: the same hash, the same random
// numbers in the same order, the same body path. Two agents look alike here only if they look alike in the app.

import SwiftUI

/// Everything a seed decides about a Buddy (buddy.tsx `Traits`), in its 100 × 100 box with the feet on y = 91.
struct BuddyTraits {
  enum Accessory { case none, sprout, tuft, antenna }

  var w: Double
  var h: Double
  var arch: Double
  var full: Double
  var notchW: Double
  var notchD: Double
  var tilt: Double
  var side: Double
  var eyeGap: Double
  var eyeY: Double
  var eyeScale: Double
  var acc: Accessory
  var accX: Double
  var rosy: Bool
  var breath: Double
  var blink: Double
  var doubleBlink: Bool
  var glance: Double
  var phase: Double

  init(seed: String) {
    let next = Self.random(seed.isEmpty ? "buddy" : seed)
    func between(_ a: Double, _ b: Double) -> Double { a + (b - a) * next() }
    let pick = next()
    acc = pick < 0.5 ? .none : pick < 0.67 ? .sprout : pick < 0.84 ? .tuft : .antenna
    w = between(62, 67)
    h = between(79, 83)
    arch = between(0.98, 1.1)
    full = between(0.62, 0.68)
    notchW = between(10, 12)
    notchD = between(14, 17)
    tilt = between(-2.2, 2.2)
    side = next() < 0.5 ? -1 : 1
    eyeGap = between(0.25, 0.3)
    eyeY = between(0.3, 0.35)
    eyeScale = between(0.94, 1.08)
    accX = between(-7, 7)
    rosy = next() < 0.3
    breath = between(4.4, 5.8)
    blink = between(3.8, 6.8)
    doubleBlink = next() < 0.35
    glance = between(11, 17)
    phase = next()
    // A sprout or antenna needs a little headroom.
    if acc != .none { h = min(h, 79) }
  }

  /// FNV-1a over the seed's UTF-16 units, as `hash` in buddy.tsx.
  static func hash(_ s: String) -> UInt32 {
    var h: UInt32 = 2_166_136_261
    for unit in s.utf16 { h = (h ^ UInt32(unit)) &* 16_777_619 }
    return h
  }

  /// mulberry32, as `rng` in buddy.tsx: JavaScript's 32-bit integer steps, wrapped the same way.
  static func random(_ seed: String) -> () -> Double {
    var a = hash(seed)
    return {
      a = a &+ 0x6D2B_79F5
      var t = (a ^ (a >> 15)) &* (1 | a)
      t = (t &+ ((t ^ (t >> 7)) &* (61 | t))) ^ t
      return Double(t ^ (t >> 14)) / 4_294_967_296
    }
  }

  /// Where the feet stand.
  static let floor = 91.0
  var top: Double { Self.floor - h }
}

/// Two decimals, as the page writes every number into its styles (`f` in buddy.tsx).
func f(_ n: Double) -> Double { (n * 100 + 0.5).rounded(.down) / 100 }

extension BuddyTraits {
  /// A soft lowercase "n": a plump arch with a little gap between two stubby feet (`bodyPath` in buddy.tsx), in the 100 box.
  /// Under 24 points the gap would be a smudge, so it's a shallow, wider dimple.
  func body(tiny: Bool) -> Path {
    let cx = 50.0
    let hw = w / 2
    let L = cx - hw
    let R = cx + hw
    let B = Self.floor
    let T = B - h
    let S = T + hw * arch
    let k = full
    let r = w * 0.27
    let nw = tiny ? 12 : notchW
    let nd = tiny ? 9 : notchD
    let nr = nw / 2
    let fr = nr * 0.9
    let bulge = 0.9
    let s1 = S + (B - r - S) * 0.35
    let s2 = S + (B - r - S) * 0.78
    func p(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: f(x), y: f(y)) }
    var path = Path()
    path.move(to: p(L, S))
    path.addCurve(to: p(cx, T), control1: p(L, S - (S - T) * k), control2: p(cx - hw * k, T))
    path.addCurve(to: p(R, S), control1: p(cx + hw * k, T), control2: p(R, S - (S - T) * k))
    path.addCurve(to: p(R, B - r), control1: p(R + bulge, s1), control2: p(R + bulge, s2))
    path.addCurve(to: p(R - r, B), control1: p(R, B - r * 0.42), control2: p(R - r * 0.42, B))
    path.addLine(to: p(cx + nr + fr, B))
    path.addQuadCurve(to: p(cx + nr, B - fr), control: p(cx + nr, B))
    path.addLine(to: p(cx + nr, B - nd + nr))
    // Over the top of the gap: half a circle from its right side to its left.
    path.addRelativeArc(center: CGPoint(x: cx, y: f(B - nd + nr)), radius: f(nr), startAngle: .zero, delta: .degrees(-180))
    path.addLine(to: p(cx - nr, B - fr))
    path.addQuadCurve(to: p(cx - nr - fr, B), control: p(cx - nr, B))
    path.addLine(to: p(L + r, B))
    path.addCurve(to: p(L, B - r), control1: p(L + r * 0.42, B), control2: p(L, B - r * 0.42))
    path.addCurve(to: p(L, S), control1: p(L - bulge, s2), control2: p(L - bulge, s1))
    path.closeSubpath()
    return path
  }
}

/// The accessories, each in its own 20 × 20 box (`Accessory` in buddy.tsx).
enum BuddyAccessory {
  static let stalk: Path = {
    var p = Path()
    p.move(to: CGPoint(x: 10, y: 20))
    p.addCurve(to: CGPoint(x: 10.8, y: 10.5), control1: CGPoint(x: 10, y: 16), control2: CGPoint(x: 10.3, y: 13))
    return p
  }()

  static let leaf: Path = {
    var p = Path()
    p.move(to: CGPoint(x: 10.6, y: 11.6))
    p.addCurve(to: CGPoint(x: 3.4, y: 7.6), control1: CGPoint(x: 7.6, y: 12.4), control2: CGPoint(x: 4.4, y: 11))
    p.addCurve(to: CGPoint(x: 10.6, y: 11.6), control1: CGPoint(x: 6.8, y: 6.6), control2: CGPoint(x: 9.8, y: 8))
    p.closeSubpath()
    return p
  }()

  static let leaf2: Path = {
    var p = Path()
    p.move(to: CGPoint(x: 10.9, y: 10.4))
    p.addCurve(to: CGPoint(x: 17.8, y: 5.6), control1: CGPoint(x: 11.6, y: 7.4), control2: CGPoint(x: 14.4, y: 5.2))
    p.addCurve(to: CGPoint(x: 10.9, y: 10.4), control1: CGPoint(x: 17.4, y: 9), control2: CGPoint(x: 14.6, y: 11))
    p.closeSubpath()
    return p
  }()

  static let tuft: Path = {
    var p = Path()
    p.move(to: CGPoint(x: 7.2, y: 20))
    p.addCurve(to: CGPoint(x: 11.4, y: 9), control1: CGPoint(x: 6.4, y: 15.6), control2: CGPoint(x: 7.6, y: 11.6))
    p.addCurve(to: CGPoint(x: 16.4, y: 6.2), control1: CGPoint(x: 13.6, y: 7.5), control2: CGPoint(x: 15.6, y: 7.6))
    p.addCurve(to: CGPoint(x: 13.4, y: 14), control1: CGPoint(x: 17, y: 9.6), control2: CGPoint(x: 15.6, y: 12.4))
    p.addCurve(to: CGPoint(x: 13, y: 20), control1: CGPoint(x: 12.2, y: 15), control2: CGPoint(x: 12.4, y: 17.6))
    p.closeSubpath()
    return p
  }()

  static let antenna: Path = {
    var p = Path()
    p.move(to: CGPoint(x: 10, y: 20))
    p.addCurve(to: CGPoint(x: 11, y: 9.6), control1: CGPoint(x: 10, y: 15.5), control2: CGPoint(x: 10.4, y: 12.5))
    return p
  }()

  static let bulb = Path(ellipseIn: CGRect(x: 11.2 - 3.2, y: 7.2 - 3.2, width: 6.4, height: 6.4))
  static let shine = Path(ellipseIn: CGRect(x: 10.2 - 1, y: 6.1 - 1, width: 2, height: 2))
}
