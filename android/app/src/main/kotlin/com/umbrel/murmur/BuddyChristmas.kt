// What the Buddies wear from 25 December to 6 January, as the page draws it (src/ui/christmas.ts). Each
// piece lies round (0, 0), the middle of the top of the head, in the Buddy's 100 square, for a head
// that leans right. What the page blurs is two strokes here.

package com.umbrel.murmur

import android.graphics.Canvas
import android.graphics.DashPathEffect
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Shader
import android.graphics.Shader.TileMode.CLAMP
import androidx.core.graphics.PathParser
import androidx.core.graphics.withScale
import androidx.core.graphics.withTranslation

/** Where it's lit, its own colour, and in shadow. */
private typealias Cloth = List<Lab>

private val white = oklch(1.0, 0.0, 0.0)
private val shadow = oklch(0.28, 0.12, 285.0)
private val red = listOf(oklch(0.74, 0.16, 27.0), oklch(0.6, 0.225, 27.0), oklch(0.45, 0.175, 22.0))
private val green = listOf(oklch(0.74, 0.14, 150.0), oklch(0.55, 0.13, 155.0), oklch(0.39, 0.09, 160.0))
private val wool = listOf(white, oklch(0.965, 0.016, 85.0), oklch(0.86, 0.026, 70.0))
private val fur = listOf(white, oklch(0.975, 0.006, 80.0), oklch(0.85, 0.024, 285.0))
private val gold = listOf(oklch(0.96, 0.08, 98.0), oklch(0.84, 0.15, 86.0), oklch(0.63, 0.13, 68.0))
private val horn = listOf(oklch(0.77, 0.085, 70.0), oklch(0.63, 0.095, 62.0), oklch(0.46, 0.08, 50.0))
private val ruby = listOf(oklch(0.93, 0.06, 30.0), oklch(0.64, 0.23, 27.0), oklch(0.52, 0.2, 25.0))

/** The line a hat's edge lies on, round the head. */
private const val EDGE = "M-26.7 12.6Q0-3.2 26.7 12.6"

internal class BuddyClothes(private val buddy: Buddy, private val canvas: Canvas, private val asleep: Boolean) {
  // Asleep, they fade with it.
  private fun Lab.ink(alpha: Double = 1.0) = (if (asleep) Lab(l, a * 0.35, b * 0.35) else this).color(alpha)

  private fun Cloth.lit(x: Float, y: Float, r: Float, at: FloatArray = floatArrayOf(0f, 0.38f, 1f)): Shader =
    RadialGradient(x, y, r, IntArray(3) { this[it].ink() }, at, CLAMP)

  private fun fill(path: Path, cloth: Shader) = canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = cloth })

  private fun line(path: Path, width: Float, more: Paint.() -> Unit) = canvas.drawPath(path, Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeWidth = width
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
    more()
  })

  private fun fill(d: String, cloth: Shader) = fill(path(d), cloth)
  private fun line(d: String, width: Float, cloth: Shader) = line(path(d), width) { shader = cloth }
  private fun line(d: String, width: Float, ink: Int) = line(path(d), width) { color = ink }
  private fun path(d: String) = PathParser.createPathFromPathData(d)
  private fun ball(x: Float, y: Float, r: Float) = Path().apply { addCircle(x, y, r, Path.Direction.CW) }

  /** Dots so close that they touch. */
  private fun dots(path: Path, width: Float, apart: Float, cloth: Shader) = line(path, width) {
    shader = cloth
    pathEffect = DashPathEffect(floatArrayOf(0.01f, apart - 0.01f), 0f)
  }

  /** Light and shadow lying on something, without an edge. */
  private fun soft(d: String, width: Float, tone: Lab, alpha: Double) {
    line(d, width - 0.8f, tone.ink(alpha / 2))
    line(d, width + 1.8f, tone.ink(alpha / 2))
  }

  private inline fun worn(draw: () -> Unit) = canvas.withTranslation(50f, buddy.top.toFloat()) {
    scale(buddy.side.toFloat(), 1f)
    draw()
  }

  /** Behind the head. */
  fun antlers() {
    if (buddy.outfit != Outfit.Antlers) return
    worn {
      for (side in listOf(1f, -1f)) canvas.withScale(side, 1f) {
        line("M9 5C9.6-4 13.4-9.4 20.5-14.4M12-5C10-9 9.4-12 9.8-16.4M16.6-11C20.6-9 23.6-7.8 27.4-8.2", 5.4f, horn.lit(-14f, -18f, 44f))
      }
    }
  }

  fun scarf() {
    val cloth = when (buddy.outfit) {
      Outfit.Antlers -> green
      Outfit.Bobble -> red
      else -> return
    }
    worn {
      line("M11.6 72v3.6M14 71.6l.3 3.6M16.4 71l.5 3.6M18.8 70.4l.7 3.6M20.6 69.8l.9 3.5", 1.5f, cloth[1].ink())
      val end = "M9 54L18.6 52.8L21 69.6L10.8 72Z"
      val hanging = cloth.lit(4f, 50f, 40f)
      fill(end, hanging)
      line(end, 2.6f, hanging)
      line(path("M8.6 62.6L21.2 60.8M9.4 68L22 66.2"), 2.6f) {
        color = wool[1].ink()
        strokeCap = Paint.Cap.BUTT
      }
      soft("M-30 53.6Q0 66 30 53.6", 4.4f, shadow, 0.34)
      val round = "M-32.6 44.6C-16 50.6 16 50.6 32.6 44.6Q33.6 48 32.8 51.4C16 58.8-16 58.8-32.8 51.4Q-33.6 48-32.6 44.6Z"
      val lit = cloth.lit(-16f, 42f, 58f)
      fill(round, lit)
      line(round, 3f, lit)
      line("M-31.6 48.4C-16 54.6 16 54.6 31.6 48.4", 0.9f, shadow.ink(0.3))
      soft("M-26 45.8Q-14 49.2-2 49.8", 1.8f, white, 0.2)
      soft("M9 57.6Q14 59.6 19 57", 3.6f, shadow, 0.36)
      line("M13.3 53.1l1-.2", 11.4f, cloth.lit(10f, 48f, 18f))
    }
  }

  /** It goes with the antlers, and where the eyes go. */
  fun nose(x: Float, y: Float) {
    if (buddy.outfit == Outfit.Antlers) fill(ball(x, y, 4.3f), ruby.lit(x - 1.4f, y - 1.7f, 8.3f, floatArrayOf(0.08f, 0.26f, 1f)))
  }

  /** Over the face. Asleep, it has slipped down over its brow. */
  fun hat(sway: Float) {
    if (buddy.outfit == Outfit.Antlers) return
    worn {
      if (asleep) canvas.translate(0f, 4f)
      canvas.rotate(if (asleep) 9f else 5f)
      soft("M-21 14.6Q0 4 21 14.6", 6.5f, shadow, 0.34)
      when (buddy.outfit) {
        Outfit.Santa -> {
          cone(red)
          val trim = fur.lit(-18f, -4f, 56f)
          line(EDGE, 7f, trim)
          dots(path(EDGE), 9.8f, 6.38f, trim)
        }
        Outfit.Elf -> {
          cone(green)
          val collar = "M-27.8 9.3Q0-7.2 27.8 9.3L28.4 15.2L26.6 13.6L21.3 17L16 8.6L10.7 13.3L5.35 5.9L0 12L-5.35 5.9L-10.7 13.3L-16 8.6L-21.3 17L-26.6 13.6L-28.4 15.2Z"
          val lit = red.lit(-12f, 0f, 42f)
          fill(collar, lit)
          line(collar, 1.8f, lit)
        }
        else -> knitted()
      }
      // What folds over swings where it's sewn on.
      canvas.rotate(sway * buddy.side.toFloat(), 4f, -11.6f)
      when (buddy.outfit) {
        Outfit.Santa -> {
          fold(red)
          bobble(31f, -5f, 5.7f, fur.lit(29.4f, -7.4f, 9f))
        }
        Outfit.Elf -> {
          fold(green)
          fill(ball(31f, -5f, 4.8f), gold.lit(29.2f, -6.8f, 7.4f))
          line("M27.7-4.3Q31-3.4 34.3-4.3M31-3.7V-1.4", 1f, oklch(0.42, 0.09, 55.0).ink())
        }
        else -> bobble(0f, -17.6f, 6.2f, fur.lit(-1.8f, -20.2f, 10f))
      }
    }
  }

  /** A pointed hat, up to where it folds over. */
  private fun cone(cloth: Cloth) {
    fill("M-24.4 11C-24.4-4-13-19.8 4-20C15.5-20 22-7 24.4 11Q0-3-24.4 11Z", cloth.lit(-7f, -13f, 40f))
    soft("M6.5-9C12.6-8 18-4 21.6 4.4", 3.6f, shadow, 0.3)
    soft("M-12.6-2.6L-6.8-10.2", 4f, white, 0.26)
  }

  private fun fold(cloth: Cloth) {
    fill("M-4.2-13.6C-3-18.2 0-20 4-20C15-20.6 25.6-17.4 31.6-8.2L27.2-3.4C22.6-8 14-7.4 6-8.6C1-9.4-3-11-4.2-13.6Z", cloth.lit(-7f, -13f, 40f))
    soft("M4-18C13-18.4 21-16 27-9.6", 1.8f, white, 0.2)
  }

  private fun knitted() {
    fill("M-25.8 11C-26.4-5-15-14.6 0-14.6C15-14.6 26.4-5 25.8 11Q0-3-25.8 11Z", red.lit(-7f, -13f, 40f))
    line("M-20.6-4.4L-17-4.6L-11.6-9.4L-6-7.6L0-11.6L6-7.6L11.6-9.4L17-4.6L20.6-4.4", 2.6f, wool[1].ink())
    soft("M-15.6-1.4L-8.8-8", 3.4f, white, 0.22)
    line(EDGE, 9.4f, wool.lit(-12f, 0f, 46f))
    line(path(EDGE), 5.8f) {
      color = oklch(0.68, 0.04, 60.0).ink(0.4)
      strokeCap = Paint.Cap.BUTT
      pathEffect = DashPathEffect(floatArrayOf(1f, 4.1f), -1.4f)
    }
  }

  /** A ball of fur: a round one with nine smaller ones round its edge. */
  private fun bobble(x: Float, y: Float, r: Float, cloth: Shader) {
    val ball = ball(x, y, r * 0.7f)
    fill(ball, cloth)
    dots(ball, r * 0.64f, r * 1.4f * Math.PI.toFloat() / 9, cloth)
  }
}
