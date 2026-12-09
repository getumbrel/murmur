package com.umbrel.murmur

import android.view.HapticFeedbackConstants
import kotlin.test.Test
import kotlin.test.assertEquals

/** Which of Android's own taps each of Murmur's kinds plays, on old and new Android. */
class HapticsTest {
  @Test
  fun eachKindHasItsOwnOnCurrentAndroid() {
    assertEquals(HapticFeedbackConstants.SEGMENT_FREQUENT_TICK, Haptics.constant("select", 35))
    assertEquals(HapticFeedbackConstants.CONTEXT_CLICK, Haptics.constant("tick", 35))
    assertEquals(HapticFeedbackConstants.GESTURE_END, Haptics.constant("soft", 35))
    assertEquals(HapticFeedbackConstants.VIRTUAL_KEY, Haptics.constant("medium", 35))
    assertEquals(HapticFeedbackConstants.CONFIRM, Haptics.constant("success", 35))
    assertEquals(HapticFeedbackConstants.REJECT, Haptics.constant("warning", 35))
  }

  @Test
  fun olderAndroidGetsTheClosestItHas() {
    // Android 10, the oldest the app runs on: no confirm, reject, gesture or segment taps yet.
    assertEquals(HapticFeedbackConstants.CLOCK_TICK, Haptics.constant("select", 29))
    assertEquals(HapticFeedbackConstants.CONTEXT_CLICK, Haptics.constant("soft", 29))
    assertEquals(HapticFeedbackConstants.VIRTUAL_KEY, Haptics.constant("success", 29))
    assertEquals(HapticFeedbackConstants.LONG_PRESS, Haptics.constant("warning", 29))
  }

  @Test
  fun aKindFromANewerPagePlaysTheOldDefault() {
    assertEquals(HapticFeedbackConstants.CLOCK_TICK, Haptics.constant("sparkle", 35))
  }
}
