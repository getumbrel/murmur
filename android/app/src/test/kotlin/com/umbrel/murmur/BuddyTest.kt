// The numbers from BuddyShape, BuddyPose and Oklch in ios/MurmurLive, before either phone draws.

package com.umbrel.murmur

import java.time.LocalDate
import kotlin.test.Test
import kotlin.test.assertEquals

class BuddyTest {
  @Test
  fun theSameFaceEvenWhenTheSeedTakesTwoUtf16UnitsForALetter() {
    val first = Buddy("default")
    assertEquals(66.76737528340891, first.width)
    assertEquals(81.31497053615749, first.height)
    assertEquals(11.238032107241452, first.notch)
    assertEquals(15.068131057079881, first.depth)
    assertEquals(0.08, first.tilt)
    assertEquals(true, first.rosy)
    assertEquals(62.06396233337, Buddy("atlas").width)
    val last = Buddy("芽🌱")
    assertEquals(63.27041562576778, last.width)
    assertEquals(82.72582398634404, last.height)
    assertEquals(-1.0, last.side)
    assertEquals(-1.1815421064384282, last.accessoryX)
    assertEquals(Buddy("buddy").width, Buddy("").width)
    assertEquals(Accessory.Sprout, Buddy("willow").accessory)
    assertEquals(Accessory.Tuft, Buddy("owl").accessory)
    assertEquals(Accessory.Antenna, Buddy("fern").accessory)
    assertEquals(79.0, Buddy("fern").height)
  }

  @Test
  fun theHeldFramesHaveTheSameBreathAndGaze() {
    val buddy = Buddy("default")
    assertEquals(-3.4047797, buddy.Frame(Pose.Idle).gazeX, 0.00001)
    assertEquals(3.08, buddy.Frame(Pose.Listening).rotation)
    assertEquals(3.5193736, buddy.Frame(Pose.Thinking).gazeX, 0.00001)
    assertEquals(-3.151609, buddy.Frame(Pose.Speaking).gazeY)
    assertEquals(0.98 * 1.00405263 * 1.01616991, buddy.Frame(Pose.Working).scaleY, 0.00001)
    assertEquals(3.535688, buddy.Frame(Pose.Waiting).sway, 0.00001)
    assertEquals(0.99420608, buddy.Frame(Pose.Done).scaleX, 0.00001)
    assertEquals(0.955 * 1.00026194, buddy.Frame(Pose.Asleep).scaleY, 0.00001)
    assertEquals(-32.0, Buddy("芽🌱").Frame(Pose.Asleep).sway)
  }

  @Test
  fun atChristmasEachIsDressedAsItIsOnThePage() {
    assertEquals(listOf(Outfit.Antlers, Outfit.Santa, Outfit.Bobble, Outfit.Elf), listOf("wren", "default", "juniper", "pip").map { Buddy(it).outfit })
    val eve = LocalDate.of(2026, 12, 24)
    assertEquals(listOf(false) + List(13) { true } + false, List(15) { christmas(eve.plusDays(it.toLong())) })
  }

  @Test
  fun theSameLinearLightAsSwiftEncodedForAnSrgbIcon() {
    assertEquals(0xff7a80ff.toInt(), oklch(0.66, 0.19, 278.0).color())
    assertEquals(0xff00b25b.toInt(), oklch(0.66, 0.19, 155.0).color())
    assertEquals(0xfff0584b.toInt(), oklch(0.66, 0.19, 28.0).color())
  }
}
