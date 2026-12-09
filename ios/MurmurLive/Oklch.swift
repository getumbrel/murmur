// Murmur's colours are written in OKLCH, so every agent's hue comes out at the same brightness. These are the page's
// own conversions (CSS Color 4): OKLCH to Oklab, Oklab mixes as `color-mix(in oklab, …)` makes them, and then on to
// Display P3, which is what an iPhone's screen shows and what Safari draws the page in.

import SwiftUI

struct Oklch {
  var l: Double
  var c: Double
  var h: Double

  init(_ l: Double, _ c: Double, _ h: Double) {
    self.l = l
    self.c = c
    self.h = h
  }

  var lab: Oklab {
    let r = h * .pi / 180
    return Oklab(l: l, a: c * cos(r), b: c * sin(r))
  }

  var color: Color { lab.color }
  func opacity(_ alpha: Double) -> Color { lab.color.opacity(alpha) }
}

struct Oklab {
  var l: Double
  var a: Double
  var b: Double

  /// `color-mix(in oklab, self p, other)`.
  func mix(_ p: Double, _ other: Oklab) -> Oklab {
    Oklab(l: l * p + other.l * (1 - p), a: a * p + other.a * (1 - p), b: b * p + other.b * (1 - p))
  }

  /// Linear-light sRGB (Björn Ottosson's matrices, which CSS uses).
  var linearSRGB: (Double, Double, Double) {
    let l_ = l + 0.3963377774 * a + 0.2158037573 * b
    let m_ = l - 0.1055613458 * a - 0.0638541728 * b
    let s_ = l - 0.0894841775 * a - 1.2914855480 * b
    let (L, M, S) = (l_ * l_ * l_, m_ * m_ * m_, s_ * s_ * s_)
    return (
      4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
      -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
      -0.0041960863 * L - 0.7034186147 * M + 1.7076147010 * S
    )
  }

  /// Linear-light Display P3.
  var linearP3: (Double, Double, Double) {
    let (r, g, b) = linearSRGB
    return (
      0.8224621209 * r + 0.1775378791 * g,
      0.0331941989 * r + 0.9668058011 * g,
      0.0170826307 * r + 0.0723974407 * g + 0.9105199286 * b
    )
  }

  /// The colour on an iPhone's screen. Anything past what P3 can show is held at its edge, channel by channel, as browsers do.
  var color: Color {
    let (r, g, b) = linearP3
    return Color(.displayP3, red: Self.encode(r), green: Self.encode(g), blue: Self.encode(b))
  }

  /// The sRGB transfer curve, which Display P3 shares.
  static func encode(_ x: Double) -> Double {
    let v = min(max(x, 0), 1)
    return v <= 0.0031308 ? 12.92 * v : 1.055 * pow(v, 1 / 2.4) - 0.055
  }
}
