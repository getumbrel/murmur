// Every agent's face, as the island draws it (BuddyShape, BuddyPose and Oklch in ios/MurmurLive).
// All lengths are in its 100 square. Only the last step, putting it on an icon, needs Android.

package com.umbrel.murmur

import java.time.LocalDate
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

internal enum class Pose(val moment: Double) {
  Idle(2.3), Listening(1.5), Thinking(3.5), Speaking(3.9), Working(1.9), Waiting(3.9), Done(2.3), Asleep(2.3),
}

internal enum class Accessory { None, Sprout, Tuft, Antenna }

/** What each has of its own from 25 December to 6 January, by the phone's calendar (BuddyChristmas.kt). */
internal enum class Outfit { Antlers, Santa, Bobble, Elf }

internal fun christmas(day: LocalDate = LocalDate.now()) = when (day.monthValue) {
  12 -> day.dayOfMonth >= 25
  1 -> day.dayOfMonth <= 6
  else -> false
}

private fun rounded(n: Double) = floor(n * 100 + 0.5) / 100

internal class Buddy(seed: String) {
  // FNV-1a over UTF-16, then mulberry32, wrapping as the page does. Keep even the draws for the blink.
  private var a = seed.ifEmpty { "buddy" }.fold(2166136261L.toInt()) { h, unit -> (h xor unit.code) * 16777619 }
  private fun next(): Double {
    a += 0x6d2b79f5
    var t = (a xor (a ushr 15)) * (1 or a)
    t = (t + ((t xor (t ushr 7)) * (61 or t))) xor t
    return (t xor (t ushr 14)).toUInt().toDouble() / 4294967296
  }

  private fun between(low: Double, high: Double) = low + (high - low) * next()

  val accessory = next().let {
    when {
      it < 0.5 -> Accessory.None
      it < 0.67 -> Accessory.Sprout
      it < 0.84 -> Accessory.Tuft
      else -> Accessory.Antenna
    }
  }
  val width = between(62.0, 67.0)
  val height = between(79.0, 83.0).let { if (accessory == Accessory.None) it else 79.0 }
  val top = 91 - height
  val arch = between(0.98, 1.1)
  val full = between(0.62, 0.68)
  val notch = between(10.0, 12.0)
  val depth = between(14.0, 17.0)
  val tilt = rounded(between(-2.2, 2.2))
  val side = if (next() < 0.5) -1.0 else 1.0
  val gap = width * between(0.25, 0.3)
  val eyesAt = top + height * between(0.3, 0.35)
  val eye = width * 0.102 * between(0.94, 1.08)
  val accessoryX = between(-7.0, 7.0)
  val rosy = next() < 0.3
  private val breath = rounded(between(4.4, 5.8))
  init {
    next()
    next()
  }
  private val glance = rounded(between(11.0, 17.0))
  private val phase = next()
  private val delay = rounded(-phase * 10)
  val outfit = Outfit.entries[(phase * 4).toInt()]

  // Only the seed's own loops need solving. For the others the held frame is the same for every
  // agent: the hop at 1900 ms, for example, is always 8.04 units up (BuddyFrame in Swift).
  inner class Frame(val pose: Pose) {
    private fun phase(duration: Double, start: Double = delay) = (pose.moment - start) % duration / duration
    private val asleep = pose == Pose.Asleep
    private val inhale = if (asleep) pulse(phase(6.5), 0.45) else pulse(phase(breath))
    private val look = if (pose == Pose.Idle) phase(glance) else 0.0
    private val left = ease((look - 0.38) / 0.04) - ease((look - 0.54) / 0.04)
    private val right = ease((look - 0.8) / 0.04) - ease((look - 0.92) / 0.04)
    private val nod = if (pose == Pose.Listening) phase(3.2, delay * 0.3) else 0.0
    private val down = ease((nod - 0.58) / 0.08) - ease((nod - 0.66) / 0.1)
    private val up = ease((nod - 0.66) / 0.1) - ease((nod - 0.76) / 0.1)

    val rotation = tilt + when (pose) {
      Pose.Listening -> side * 3
      Pose.Thinking -> -0.07146
      Pose.Done -> -1.99853
      else -> 0.0
    }
    val lift = if (pose == Pose.Working) -8.04043 * 0.98 else (1.2 * down - 0.6 * up) * 0.975
    val scaleX = (if (asleep) 1 + 0.012 * inhale else 1 - 0.006 * inhale) * when (pose) {
      Pose.Listening -> 1.025 * (1 + 0.02 * down - 0.01 * up)
      Pose.Speaking -> 0.977384
      Pose.Working -> 1.02 * 1.004325
      Pose.Waiting -> 0.975
      Pose.Asleep -> 1.035
      else -> 1.0
    }
    val scaleY = (if (asleep) 1 + 0.04 * inhale else 1 + 0.02 * inhale) * when (pose) {
      Pose.Listening -> 0.975 * (1 - 0.035 * down + 0.015 * up)
      Pose.Thinking -> 1.01
      Pose.Speaking -> 1.040708
      Pose.Working -> 0.98 * 1.004053
      Pose.Waiting -> 1.045
      Pose.Asleep -> 0.955
      else -> 1.0
    }
    val gazeX = when (pose) {
      Pose.Thinking -> side * 3.5 + 0.019374
      Pose.Working -> 3.442358
      else -> -3.5 * left + 3 * right
    }
    val gazeY = when (pose) {
      Pose.Idle -> 0.4 * left - 1.2 * right
      Pose.Listening -> 5.0
      Pose.Thinking -> -5.5
      Pose.Speaking -> -3.151609
      Pose.Working, Pose.Asleep -> 3.0
      Pose.Waiting -> -1.5
      Pose.Done -> -1.0
    }
    val eyeX = when (pose) {
      Pose.Listening -> 1.08
      Pose.Waiting -> 1.14
      else -> 1.0
    }
    val eyeY = when (pose) {
      Pose.Thinking -> 0.78
      Pose.Speaking -> 0.92
      Pose.Working -> 0.8
      else -> eyeX
    }
    val sway = when (pose) {
      Pose.Working -> 0.54545
      Pose.Thinking -> -2.89302
      Pose.Asleep -> side * 32
      else -> -3 + 7 * pulse(phase(5.2))
    }
  }
}

private fun pulse(p: Double, peak: Double = 0.5) = ease(if (p < peak) p / peak else (1 - p) / (1 - peak))

/** CSS ease-in-out, cubic-bezier(.42, 0, .58, 1). */
private fun ease(x: Double): Double {
  if (x <= 0 || x >= 1) return x.coerceIn(0.0, 1.0)
  var lo = 0.0
  var hi = 1.0
  repeat(24) {
    val t = (lo + hi) / 2
    val u = 1 - t
    if (3 * t * u * (0.42 * u + 0.58 * t) + t * t * t < x) lo = t else hi = t
  }
  return lo * lo * (3 - 2 * lo)
}

/** Mix in Oklab, then encode in the icon bitmap's sRGB. */
internal class Lab(val l: Double, val a: Double, val b: Double) {
  fun mix(p: Double, other: Lab) = Lab(l * p + other.l * (1 - p), a * p + other.a * (1 - p), b * p + other.b * (1 - p))

  fun color(alpha: Double = 1.0): Int {
    fun cube(x: Double) = x * x * x
    fun channel(x: Double): Int {
      val v = x.coerceIn(0.0, 1.0)
      return (255 * if (v <= 0.0031308) 12.92 * v else 1.055 * v.pow(1 / 2.4) - 0.055).roundToInt()
    }
    val red = cube(l + 0.3963377774 * a + 0.2158037573 * b)
    val green = cube(l - 0.1055613458 * a - 0.0638541728 * b)
    val blue = cube(l - 0.0894841775 * a - 1.2914855480 * b)
    val r = channel(4.0767416621 * red - 3.3077115913 * green + 0.2309699292 * blue)
    val g = channel(-1.2684380046 * red + 2.6097574011 * green - 0.3413193965 * blue)
    val b = channel(-0.0041960863 * red - 0.7034186147 * green + 1.7076147010 * blue)
    return ((alpha * 255).roundToInt() shl 24) or (r shl 16) or (g shl 8) or b
  }
}

internal fun oklch(l: Double, c: Double, hue: Double): Lab {
  val radians = Math.toRadians(hue)
  return Lab(l, c * cos(radians), c * sin(radians))
}
