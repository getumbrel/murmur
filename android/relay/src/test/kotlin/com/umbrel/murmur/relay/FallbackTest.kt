package com.umbrel.murmur.relay

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

/**
 * The rule for falling back on the public relays, step by step, as the app's Away.kt keeps to it: a look every half
 * minute, asking Murmur's own relays whether they answer only while the public ones are in use. The same cases as the
 * server's (server/anywhere.test.ts) and the iPhone's, so the three can't drift apart.
 */
class FallbackTest {
  private val ours = Gate.RELAYS
  private val publicOne = "https://euc1-1.relay.n0.iroh.link./"
  private val rule = Fallback(now = 0)
  private var minutes = 0.0
  /** Whether Murmur's own answer when they're asked, and whether the public ones do (false for both: no network). */
  private var answering = false
  private var publicUp = true
  private var asked = 0
  private var checks = 0

  private fun at(minutes: Double): Long = (minutes * 60_000).toLong()

  /** On to that many minutes after the endpoint was made, looking every half minute as the app does. */
  private fun until(end: Double) {
    while (minutes + 0.5 <= end) {
      minutes += 0.5
      if (rule.using) {
        asked++
        rule.answered(answering, at(minutes))
      } else if (rule.due(at(minutes))) {
        checks++
        rule.checked(answering, publicUp, at(minutes))
      }
      rule.step(at(minutes))
    }
  }

  @Test
  fun `falls back after two minutes with none of ours home, and goes back once ours have answered for three`() {
    until(1.75)
    assertFalse(rule.using)
    assertEquals(0, asked + checks)
    until(2.25)
    assertTrue(rule.using)
    assertEquals(1, checks)
    // At home on a public one, which isn't Murmur's.
    rule.home(listOf(publicOne), at(2.25))
    until(12.25)
    assertTrue(rule.using)
    assertTrue(asked > 0)
    answering = true
    until(15.25)
    assertTrue(rule.using)
    until(15.75)
    assertFalse(rule.using)
  }

  @Test
  fun `never falls back while one of ours is home`() {
    rule.home(listOf(ours[2]), at(0.0))
    until(30.0)
    assertFalse(rule.using)
    assertEquals(0, asked)
  }

  @Test
  fun `counts again from the start when ours don't answer, even once`() {
    until(2.25)
    answering = true
    until(4.75)
    assertTrue(rule.using)
    answering = false
    until(5.25)
    answering = true
    until(8.25)
    assertTrue(rule.using)
    until(8.75)
    assertFalse(rule.using)
  }

  @Test
  fun `waits twice as long after going back didn't last, and as long as before once it has`() {
    until(2.25)
    answering = true
    until(5.75)
    assertFalse(rule.using)
    // None of ours becomes home, and they stop answering: back on the public ones two minutes later.
    answering = false
    until(7.75)
    assertTrue(rule.using)
    answering = true
    until(13.75)
    assertTrue(rule.using)
    until(14.25)
    assertFalse(rule.using)
    // This time one does, and stays for ten minutes and more.
    rule.home(listOf(ours[0]), at(14.25))
    until(25.0)
    rule.home(emptyList(), at(25.0))
    answering = false
    until(27.25)
    answering = true
    assertTrue(rule.using)
    until(30.25)
    assertTrue(rule.using)
    until(30.75)
    assertFalse(rule.using)
  }

  @Test
  fun `goes back without waiting for a home that's ours already`() {
    until(2.25)
    // The library may pick one of Murmur's own as home while the public ones are there too, if it's quicker.
    rule.home(listOf(ours[1]), at(2.25))
    answering = true
    until(5.75)
    assertFalse(rule.using)
    until(60.0)
    assertFalse(rule.using)
  }

  @Test
  fun `says each step once`() {
    val fresh = Fallback(now = 0)
    val steps = (1..20).mapNotNull { half ->
      val now = at(half / 2.0)
      // Ours answer only while the public ones are in use.
      if (fresh.using) fresh.answered(true, now) else if (fresh.due(now)) fresh.checked(ours = false, anyPublic = true, at = now)
      fresh.step(now)
    }
    assertEquals(listOf(Fallback.Step.FALL_BACK, Fallback.Step.GO_BACK, Fallback.Step.FALL_BACK), steps)
  }

  @Test
  fun `never falls back for a network that's down, and never once it's back with ours fine`() {
    publicUp = false
    until(10.0)
    assertFalse(rule.using)
    // It asked, every half minute from two minutes on, and nothing answered.
    assertEquals(17, checks)
    answering = true
    publicUp = true
    // A look finds ours answering, and the library settles on one of them moments later.
    until(10.75)
    rule.home(listOf(ours[0]), at(10.75))
    until(30.0)
    assertFalse(rule.using)
  }

  @Test
  fun `falls back when ours answer but turn it away for two minutes, and waits longer each time`() {
    // The gate's list is down, say: the relays are up, but none will carry a Murmur it can't vouch for.
    answering = true
    val expected = listOf(3.75 to false, 4.25 to true, 7.25 to true, 7.75 to false, 11.25 to false, 11.75 to true,
      17.75 to true, 18.25 to false, 22.25 to true, 34.25 to true, 34.75 to false)
    for ((time, using) in expected) {
      until(time)
      assertEquals(using, rule.using, "at $time minutes")
    }
  }

  @Test
  fun `falls back at the first look a public relay answers, once the network is back and ours still aren't`() {
    publicUp = false
    until(6.25)
    assertFalse(rule.using)
    publicUp = true
    until(6.5)
    assertTrue(rule.using)
  }

  @Test
  fun `wouldn't fall back without asking`() {
    val fresh = Fallback(now = 0)
    assertTrue(fresh.due(at(2.0)))
    assertEquals(null, fresh.step(at(2.0)))
    fresh.checked(ours = false, anyPublic = true, at = at(2.0))
    assertEquals(Fallback.Step.FALL_BACK, fresh.step(at(2.5)))
  }

  @Test
  fun `knows our relays however they're written`() {
    assertTrue(Fallback.isOurs("https://murmur-relay-sgp.umbrel.com./", ours))
    assertTrue(Fallback.isOurs("HTTPS://MURMUR-RELAY-FRA.UMBREL.COM", ours))
    assertFalse(Fallback.isOurs(publicOne, ours))
    assertFalse(Fallback.isOurs("not a relay", ours))
  }
}
