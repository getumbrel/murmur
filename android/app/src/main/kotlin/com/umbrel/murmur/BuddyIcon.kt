// One still frame for Android's large icon and the person on a call. Draw in the same square as
// Buddy.swift, with room above the arch for a hop or a sprout even when the icon is cropped.

package com.umbrel.murmur

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Shader.TileMode.CLAMP
import androidx.core.graphics.createBitmap
import androidx.core.graphics.withTranslation

internal fun Buddy.icon(hue: Double, pose: Pose, dressed: Boolean = christmas()): Bitmap {
  val image = createBitmap(192, 192)
  val canvas = Canvas(image)
  canvas.scale(1.92f, 1.92f)
  val frame = Frame(pose)
  val asleep = pose == Pose.Asleep
  val l = if (asleep) 0.74 else 0.66
  val c = if (asleep) 0.018 else 0.19
  val base = oklch(l, c, hue)
  val high = base.mix(0.42, oklch(0.97, 0.045, 60.0))
  val low = oklch(l - 0.13, c * 1.06, hue).mix(0.86, oklch(0.42, 0.15, 285.0))
  val w = width.toFloat()
  val h = height.toFloat()
  val t = top.toFloat()
  if (asleep) canvas.saveLayerAlpha(null, 217)
  if (pose == Pose.Waiting) {
    canvas.light(50f, 50f, 49f, 49f, intArrayOf(
      oklch(0.84, 0.15, 75.0).color(0.532), oklch(0.82, 0.15, 72.0).color(0.271), oklch(0.8, 0.15, 70.0).color(0.0),
    ), floatArrayOf(0f, 0.45f, 1f))
  }
  if (pose == Pose.Speaking) {
    val ring = oklch(0.75, 0.15, hue)
    canvas.light(50f, 50f, 49f, 49f, intArrayOf(ring.color(0.0), ring.color(0.257), ring.color(0.0)), floatArrayOf(0.62f, 0.78f, 1f))
  }
  val hop = pose == Pose.Working
  // The plant rises another 17 units above the arch, before the hop, and a hat up to 24.
  // Leave it room inside the bitmap while keeping the feet over the shadow.
  val size = when {
    dressed -> 0.78f
    accessory != Accessory.None -> 0.83f
    hop -> 0.96f
    else -> 1f
  }
  canvas.scale(size, size, 50f, 91f)
  val shadow = if (hop) 0.738f else 1f
  canvas.light(50f, 90.75f, w * 0.55f * shadow, 4.25f * shadow, intArrayOf(0xa6000000.toInt(), 0x38000000, 0),
    opacity = if (hop) 146 else if (asleep) 179 else 255)

  canvas.translate(50f, 91f)
  canvas.rotate(frame.rotation.toFloat())
  canvas.translate(0f, frame.lift.toFloat())
  canvas.scale(frame.scaleX.toFloat(), frame.scaleY.toFloat())
  canvas.translate(-50f, -91f)
  val clothes = if (dressed) BuddyClothes(this, canvas, asleep) else null
  clothes?.antlers()
  if (!dressed && accessory != Accessory.None) canvas.withTranslation(40 + accessoryX.toFloat(), t - 17) {
    rotate(frame.sway.toFloat(), 10f, 20f)
    if (hop) scale(1f, 1.00485f, 10f, 20f)
    plant(accessory, l, c, hue)
  }
  val body = body()
  canvas.drawPath(body, paint().apply {
    shader = RadialGradient(50 - w * 0.15f, t + h * 0.16f, h * 0.95f,
      intArrayOf(high.color(), base.color(), low.color()), floatArrayOf(0f, 0.52f, 1f), CLAMP)
  })
  if (pose == Pose.Waiting) canvas.drawPath(body, paint(oklch(0.9, 0.17, 80.0).color(0.45), 1.8f))
  canvas.withTranslation(50 - w * 0.14f, t + h * 0.2f) {
    rotate(-24f)
    light(0f, 0f, w * 0.21f, h * 0.1f, intArrayOf(0x61ffffff, 0x1fffffff, 0x00ffffff))
  }
  clothes?.scarf()
  val blush = if (pose == Pose.Done) 0.85 else if (rosy && !asleep) 0.38 else 0.0
  val cheek = oklch(0.78, 0.14, 12.0)
  val ew = eye.toFloat()
  val eh = ew * 1.85f
  val ink = oklch(0.25, 0.07, hue)
  for (side in listOf(-1, 1)) {
    val x = 50 + side * gap.toFloat() / 2
    val y = eyesAt.toFloat()
    if (blush > 0) canvas.light(x + side * ew * 0.6f, y + eh * 0.55f + 4, 7f, 4f,
      intArrayOf(cheek.color(0.75 * blush), cheek.color(0.0)), null)
    canvas.withTranslation(x + frame.gazeX.toFloat() - ew / 2, y + frame.gazeY.toFloat() - eh / 2) {
      if (asleep || pose == Pose.Done) {
        val r = ew * 1.05f - 1.3f
        val cy = (if (asleep) -0.64f else 0.06f) * eh + r + 1.3f
        val color = if (asleep) oklch(0.36, 0.01, hue) else ink
        drawArc(ew / 2 - r, cy - r, ew / 2 + r, cy + r, if (asleep) 45f else -135f, 90f, false, paint(color.color(), 2.6f))
      } else {
        scale(frame.eyeX.toFloat(), frame.eyeY.toFloat(), ew / 2, eh / 2)
        drawRoundRect(0f, 0f, ew, eh, ew / 2, ew / 2, paint().apply {
          shader = LinearGradient(0f, 0f, ew, eh,
            intArrayOf(oklch(0.33, 0.07, hue).color(), ink.color(), oklch(0.19, 0.07, hue).color()), stops, CLAMP)
        })
        rotate(-12f, ew * 0.43f, eh * 0.26f)
        drawOval(ew * 0.26f, eh * 0.13f, ew * 0.6f, eh * 0.39f, paint(0xebffffff.toInt()))
      }
    }
  }
  clothes?.nose(50 + frame.gazeX.toFloat(), eyesAt.toFloat() + eh * 0.75f + 4.3f + frame.gazeY.toFloat())
  clothes?.hat(frame.sway.toFloat())
  if (asleep) canvas.restore()
  return image
}

private val stops = floatArrayOf(0f, 0.55f, 1f)

private fun paint(ink: Int = 0xff000000.toInt(), stroke: Float = 0f) = Paint(Paint.ANTI_ALIAS_FLAG).apply {
  color = ink
  if (stroke > 0) {
    style = Paint.Style.STROKE
    strokeWidth = stroke
  }
}

private fun Canvas.light(x: Float, y: Float, rx: Float, ry: Float, colors: IntArray, at: FloatArray? = stops, opacity: Int = 255) {
  withTranslation(x, y) {
    scale(rx, ry)
    drawCircle(0f, 0f, 1f, paint().apply {
      shader = RadialGradient(0f, 0f, 1f, colors, at, CLAMP)
      alpha = opacity
    })
  }
}

private fun Buddy.body() = Path().apply {
  val half = width.toFloat() / 2
  val left = 50 - half
  val right = 50 + half
  val t = top.toFloat()
  val shoulder = t + half * arch.toFloat()
  val k = full.toFloat()
  val bend = shoulder - (shoulder - t) * k
  val r = width.toFloat() * 0.27f
  val first = shoulder + (91 - r - shoulder) * 0.35f
  val second = shoulder + (91 - r - shoulder) * 0.78f
  val n = notch.toFloat() / 2
  val foot = n * 0.9f
  val archTop = 91 - depth.toFloat()
  moveTo(left, shoulder)
  cubicTo(left, bend, 50 - half * k, t, 50f, t)
  cubicTo(50 + half * k, t, right, bend, right, shoulder)
  cubicTo(right + 0.9f, first, right + 0.9f, second, right, 91 - r)
  cubicTo(right, 91 - r * 0.42f, right - r * 0.42f, 91f, right - r, 91f)
  lineTo(50 + n + foot, 91f)
  quadTo(50 + n, 91f, 50 + n, 91 - foot)
  arcTo(50 - n, archTop, 50 + n, archTop + 2 * n, 0f, -180f, false)
  lineTo(50 - n, 91 - foot)
  quadTo(50 - n, 91f, 50 - n - foot, 91f)
  lineTo(left + r, 91f)
  cubicTo(left + r * 0.42f, 91f, left, 91 - r * 0.42f, left, 91 - r)
  cubicTo(left - 0.9f, second, left - 0.9f, first, left, shoulder)
  close()
}

/** BuddyShape's little 20 square, turning about the middle of its bottom edge. */
private fun Canvas.plant(kind: Accessory, l: Double, c: Double, h: Double) {
  fun stalk(width: Float) = paint(oklch(l - 0.1, c * 1.05, h + 8).color(), width).apply { strokeCap = Paint.Cap.ROUND }
  when (kind) {
    Accessory.Sprout -> {
      drawPath(Path().apply {
        moveTo(10f, 20f)
        cubicTo(10f, 16f, 10.3f, 13f, 10.8f, 10.5f)
      }, stalk(1.4f))
      drawPath(Path().apply {
        moveTo(10.6f, 11.6f)
        cubicTo(7.6f, 12.4f, 4.4f, 11f, 3.4f, 7.6f)
        cubicTo(6.8f, 6.6f, 9.8f, 8f, 10.6f, 11.6f)
      }, paint(oklch(l + 0.06, c * 1.05, h - 4).color()))
      drawPath(Path().apply {
        moveTo(10.9f, 10.4f)
        cubicTo(11.6f, 7.4f, 14.4f, 5.2f, 17.8f, 5.6f)
        cubicTo(17.4f, 9f, 14.6f, 11f, 10.9f, 10.4f)
      }, paint(oklch(l + 0.12, c * 0.85, h - 8).color()))
    }
    Accessory.Tuft -> drawPath(Path().apply {
      moveTo(7.2f, 20f)
      cubicTo(6.4f, 15.6f, 7.6f, 11.6f, 11.4f, 9f)
      cubicTo(13.6f, 7.5f, 15.6f, 7.6f, 16.4f, 6.2f)
      cubicTo(17f, 9.6f, 15.6f, 12.4f, 13.4f, 14f)
      cubicTo(12.2f, 15f, 12.4f, 17.6f, 13f, 20f)
    }, paint(oklch(l + 0.1, c * 0.85, h - 8).color()))
    Accessory.Antenna -> {
      drawPath(Path().apply {
        moveTo(10f, 20f)
        cubicTo(10f, 15.5f, 10.4f, 12.5f, 11f, 9.6f)
      }, stalk(1.5f))
      drawCircle(11.2f, 7.2f, 3.2f, paint(oklch(l + 0.08, c * 1.1, h - 6).color()))
      drawCircle(10.2f, 6.1f, 1f, paint(0xbfffffff.toInt()))
    }
    Accessory.None -> Unit
  }
}
