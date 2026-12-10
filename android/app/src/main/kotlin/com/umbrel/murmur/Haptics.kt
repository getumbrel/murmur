package com.umbrel.murmur

import android.annotation.SuppressLint
import android.os.Build
import android.util.Log
import android.view.HapticFeedbackConstants
import android.view.View

/**
 * The taps Murmur's page asks for through the bridge's `haptic` (src/lib/haptics.ts says what each kind means, and when
 * the page asks). Each is Android's own feedback, through the page's view, so it follows the system's touch feedback
 * setting the way every app's taps do. Android has fewer words for a tap than an iPhone: each kind takes the closest
 * this version of Android has, lightest to firmest: select (a texture tick), tick and soft (a tick), medium (a click),
 * success and warning (Android's confirm and reject). A kind this build doesn't know plays a clock tick, as every build
 * before the kinds did.
 */
object Haptics {
  /** Android's feedback for Murmur's `kind`, on Android `sdk`. */
  @SuppressLint("InlinedApi")
  fun constant(kind: String, sdk: Int = Build.VERSION.SDK_INT): Int =
    when (kind) {
      "select" -> if (sdk >= 34) HapticFeedbackConstants.SEGMENT_FREQUENT_TICK else HapticFeedbackConstants.CLOCK_TICK
      "tick" -> HapticFeedbackConstants.CONTEXT_CLICK
      "soft" -> if (sdk >= 30) HapticFeedbackConstants.GESTURE_END else HapticFeedbackConstants.CONTEXT_CLICK
      "medium" -> HapticFeedbackConstants.VIRTUAL_KEY
      "success" -> if (sdk >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
      "warning" -> if (sdk >= 30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
      else -> HapticFeedbackConstants.CLOCK_TICK
    }

  /** Plays `kind` through `view`, while it's on screen: a page left running behind another app is felt by nobody. */
  fun play(view: View, kind: String) {
    if (view.windowVisibility != View.VISIBLE || !view.isShown) return
    val played = view.performHapticFeedback(constant(kind))
    // (While developing: each tap in the log, to prove the page asked for it, and to match a recording's frames to it.)
    if (BuildConfig.DEBUG) Log.d(TAG, "Haptic: $kind${if (played) "" else " (not played)"}")
  }
}
