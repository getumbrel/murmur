// Exercise every boundary with the same clock, selection and destination.
package com.umbrel.murmur

import kotlinx.serialization.json.*
import kotlin.test.*

class DecisionTest {
  private val t = 1800000000000L
  private val key = "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480"
  private val q = "xgAqDuzF89gvhelM5ebOVw"
  private val target = Target("home", "murmur:chat:x", "/chat/default/x")
  private val a = Work(Agent("default", "Hermes", 278.0, "default"), target, t, "Lisbon", t,
    State.Asking, Question(key, "pwd", true), null, null)
  private val other = digest("other")
  private val b = a.copy(rev = t + 2, ask = Question(other, "date", true), q = other.questionMark())
  private val wait = a.copy(state = State.Waiting, ask = null, q = null, until = t + 8000, wait = Wait("A".repeat(22), true))
  private val gone = a.copy(rev = t + 1, state = State.Gone, ask = null, q = null)
  private fun card() = Card("one", target.slot("one"), "mine")
  private fun Card.draw(work: Work) = update(work, t + 3, false, "call")
  private fun Card.cold() = Card.read(json())

  @Test fun thePublicMarkIsBoundToAllTheKeyBytes() {
    assertEquals(q, key.questionMark())
    for (bad in listOf("", key.drop(1), key + "=", key.dropLast(1) + "B", "$key\n", "+${key.drop(1)}"))
      assertNull(bad.questionMark())
    val full = """{"state":"asking","rev":$t,"q":"$q","detail":{"v":1,"ask":{"words":"pwd","key":"$key","answers":["once","deny"]}}}"""
    fun read(value: String) = a.live("""{"result":"stale","live":$value}""".json())!!
    assertEquals(a.actions, read(full).actions)
    for (bad in listOf(full.replace(q, ""), full.replace(q, other.questionMark()!!), full.replace("once", "always"),
      full.replace(key, "old"), full.replace("pwd", "pwd?"))) assertTrue(read(bad).actions.isEmpty())
    assertEquals(a.target, read(full.replace("asking", """asking","hermes":"elsewhere""")).target)
  }

  @Test fun literalLimitsBeforeMeasuring() {
    val ninety = "x".repeat(40) + " " + "a".repeat(40) + " " + "b".repeat(8)
    for (s in listOf("x", ninety, "<a", "git ... x", "a?b", "~", "a".repeat(40))) assertTrue(s.command())
    for (s in listOf("", ninety + "x", " pwd", "pwd ", "a  b", "a\tb", "a\nb", "x?", "x...", "a".repeat(41),
        "café", "a\u007f", "a\u001f", "a\u202eb")) assertFalse(s.command())
    assertTrue(fits(360, 1.15f, 176.39f, 108f))
    assertFalse(fits(360, 1.1501f, 104f, 108f))
    assertFalse(fits(360, 1.15f, 176.41f, 108f))
    assertFalse(fits(411, 1f, 222.31f, 100f))
  }

  @Test fun bothOrdersOfThePrivateAndPublicHalvesAcrossAColdStart() {
    for (first in listOf(a, a.copy(ask = null))) {
      val card = card()
      assertEquals(Change.Alert, card.draw(first))
      val restored = card.cold()
      val ticket = card.receipt
      val last = if (first.ask == null) a else a.copy(ask = null)
      assertNotEquals(Change.Alert, restored.draw(last))
      assertTrue(restored.work!!.actions.isEmpty())
      restored.update(a, t + 2, false, null, read = true)
      assertEquals(a.actions, restored.work?.actions)
      assertNotEquals(ticket, restored.receipt)
      val active = restored.receipt!!
      assertEquals(Change.Alert, restored.draw(b.copy(ask = null)))
      assertNull(restored.claim(active, Press.Allow, t))
      assertNull(restored.cold().work?.ask)
      assertEquals(Change.Ignore, restored.draw(a))
      assertEquals(Change.Quiet, restored.draw(b))
      assertEquals("date", restored.work?.ask?.words)
      assertNotEquals(Change.Alert, restored.cold().draw(b.copy(rev = t + 4, ask = null)))
    }
  }

  @Test fun withdrawnAndConflictingReportsCannotBeUndoneByReplayingThePage() {
    for (other in listOf(b.copy(rev = t), a.copy(ask = a.ask!!.copy(answers = false)),
      a.copy(state = State.Working, ask = null), a.copy(ask = null, q = null))) {
      val card = card()
      card.draw(a)
      val first = card.receipt!!
      card.draw(other)
      assertNull(card.claim(first, Press.Allow, t))
      val cold = card.cold()
      cold.draw(a)
      assertTrue(cold.work!!.actions.isEmpty())
      cold.draw(b)
      assertEquals(b.actions, cold.work?.actions)
    }
  }

  @Test fun changingTheWordsWithoutChangingTheKeyWithdrawsTheOffer() {
    val c = card()
    c.draw(a)
    val ticket = c.receipt!!
    val changed = a.copy(rev = t + 1, ask = a.ask!!.copy(words = "date"))
    assertEquals(Change.Quiet, c.draw(changed))
    assertNull(c.work?.ask)
    assertNull(c.claim(ticket, Press.Allow, t + 1))
    val cold = c.cold()
    cold.draw(changed)
    assertTrue(cold.work!!.actions.isEmpty())
  }

  @Test fun deleteThenRegisterAcrossEveryRestartBoundary() {
    val old = Subscription(target, "old", Registration.Withdrawn)
    val asked = Subscription(target, "next", Registration.Asked)
    for (reverse in listOf(false, true)) for (restart in -1..4) {
      var c = card()
      c.leaving = old
      c.change(asked)
      if (restart == 0) c = c.cold()
      assertEquals(old, c.leaving)
      c.leaving = null
      val events = if (reverse) listOf(b, gone) else listOf(gone, b)
      for ((index, work) in events.withIndex()) {
        c.draw(work)
        if (restart == index + 1) c = c.cold()
        assertTrue(c.work?.actions.isNullOrEmpty())
      }
      assertFalse(c.order.accept(t + 1, Delivery.Reply))
      assertTrue(c.confirm(c.subscription!!))
      assertEquals(b.rev, c.order.rev)
      assertTrue(c.work!!.actions.isEmpty())
      assertNotEquals(Change.Alert, c.update(b, t + 4, false, null, read = true))
      if (restart == 3) c = c.cold()
      assertEquals(Change.Ignore, c.draw(gone))
      if (restart == 4) c = c.cold()
      if (restart >= 3) assertTrue(c.work!!.actions.isEmpty())
      c.update(b, t + 4, false, null, read = true)
      assertEquals(b.actions, c.work?.actions)
      assertEquals(t + 2, c.order.rev)
      assertEquals(Registration.Confirmed, c.subscription!!.state)
    }
    val failed = card()
    failed.change(asked)
    failed.draw(b)
    failed.change(null)
    assertFalse(failed.confirm(asked))
    assertEquals(Change.Ignore, failed.cold().draw(a))
  }

  @Test fun aWithdrawalDuringRegistrationCannotLoseToAnEqualOffer() {
    val withdrawn = a.copy(ask = a.ask!!.copy(answers = false))
    for (order in listOf(listOf(a, withdrawn), listOf(withdrawn, a))) {
      val c = card()
      c.change(Subscription(target, "device", Registration.Asked))
      for (work in order) c.draw(work)
      val cold = c.cold()
      assertTrue(cold.confirm(cold.subscription!!))
      assertTrue(cold.work!!.actions.isEmpty())
      cold.draw(a)
      assertTrue(cold.work!!.actions.isEmpty())
    }
  }

  @Test fun anEndAfterThePostAndBeforeItsFirstDeliveryCannotEraseTheSuccessor() {
    val c = card()
    val asked = Subscription(target, "next", Registration.Asked)
    c.change(asked)
    c.draw(a)
    assertTrue(c.confirm(asked))
    val restart = c.cold()
    restart.update(gone, t + 3, false, null, delivery = true)
    assertNull(restart.work)
    assertEquals(Registration.Confirmed, restart.subscription?.state)
    assertEquals(Change.Alert, restart.update(b, t + 3, false, null, delivery = true))
    restart.update(gone.copy(rev = t + 4), t + 4, false, null, delivery = true)
    assertNull(restart.subscription)
  }

  @Test fun noReissueBeforeFreshEvidenceAndNoLateEcho() {
    val c = card()
    c.draw(a)
    val first = c.receipt!!
    assertNotNull(c.claim(first, Press.Allow, t))
    assertNull(c.claim(first, Press.Allow, t))
    assertTrue(c.maySend(first, Press.Allow, t + 1))
    assertFalse(c.maySend(first, Press.Allow, t + TELLING))
    val restart = c.cold()
    assertFalse(restart.maySend(first, Press.Allow, t + 2))
    assertNull(restart.claim(first, Press.Allow, t + 2))
    assertTrue(restart.settle(first, null, t + TELLING))
    restart.draw(a)
    assertTrue(restart.work!!.actions.isEmpty())
    restart.draw(a.copy(rev = t + TELLING + 1))
    val second = restart.receipt!!
    assertNotNull(restart.claim(second, Press.Allow, t + TELLING + 2))
    for (late in listOf(first, null, "")) assertFalse(restart.matches("call", "allow", key, late))
    assertTrue(restart.matches("call", "allow", key, second))
    assertFalse(restart.settle(first, "accepted", t + TELLING + 3))
    restart.draw(b.copy(rev = t + TELLING + 5))
    assertFalse(restart.maySend(second, Press.Allow, t + TELLING + 6))
    assertTrue(restart.settle(second, "accepted", t + TELLING + 7))
    assertEquals(b.q, restart.order.question)
    assertEquals(Answer.Open, restart.order.answer)
  }

  @Test fun onlyMissingLiveCanLeaveTheFallbackMessage() {
    for (hasLive in listOf(true, false)) for ((work, action, result) in listOf(
      Triple(a, Press.Allow, "stale"), Triple(wait, Press.Cancel, "tooLate"),
    )) {
      val c = card()
      c.draw(work)
      val ticket = c.receipt!!
      assertNotNull(c.claim(ticket, action, t))
      assertTrue(c.settle(ticket, result, t + 1, hasLive))
      if (hasLive) {
        assertEquals(Change.Ignore, c.draw(work.copy(rev = work.rev - 1)))
        assertTrue(c.work?.actions.isNullOrEmpty())
      } else {
        assertEquals(State.Stale, c.work?.state)
        assertTrue(c.work!!.actions.isEmpty())
        assertEquals(t + 60_001, c.expires)
      }
    }
  }

  @Test fun coldReadUsesTheCurrentTimeAndCapabilityOnTheSameHermes() {
    val c = card()
    c.draw(wait)
    val cold = c.cold()
    assertEquals("Lisbon", cold.work!!.title)
    assertTrue(cold.work!!.actions.isEmpty())
    val reply = """{"hermes":"home","tag":"murmur:chat:x","live":{"state":"waiting","rev":${t+1},
      "until":${t/1000+4},"detail":{"v":1,"wait":{"id":"${wait.wait!!.id}","now":false}}}}"""
    for (field in listOf("home", "murmur:chat:x")) {
      assertNull(wait.selection(reply.replace(field, "elsewhere").json()))
    }
    val live = wait.selection(reply.json())!!
    assertEquals(t + 4000, live.until)
    cold.update(live, t, false, null, read = true)
    assertNull(cold.claim(cold.receipt!!, Press.Try, t))
    val cancel = cold.claim(cold.receipt!!, Press.Cancel, t)!!
    assertEquals(wait.wait.id, cancel.body.text("id"))
    assertTrue(cold.settle(cold.receipt!!, "cancelled", t + 20))
    val done = cold.cold()
    done.draw(wait.copy(rev = t + 25))
    assertTrue(done.work!!.actions.isEmpty())
  }

  @Test fun theDisplayClockCannotWithdrawTheWakeAddress() {
    for (duration in listOf(8000L, 36_000_000L)) {
      val c = card()
      c.change(Subscription(target, "here", Registration.Confirmed))
      c.draw(wait.copy(until = t + duration))
      val at = t + minOf(FRESH, duration)
      assertNull(c.claim(c.receipt!!, Press.Try, at))
      c.replace(null)
      val restart = c.cold()
      assertTrue(restart.waking)
      val next = a.copy(rev = t + duration + 60_000, state = State.Working, ask = null, q = null)
      assertEquals(Registration.Confirmed, restart.subscription?.state)
      assertEquals(Change.Quiet, restart.update(next, next.rev, false, null))
      assertFalse(restart.waking)
    }
  }

  @Test fun aVersionIsMandatoryAndOnlyAReplyRetiresTheAlertSet() {
    val c = card()
    c.draw(a)
    assertFails { Card.read(JsonObject(c.json() - "version")) }
    assertFails { Card.read(JsonObject(c.json() + ("version" to JsonPrimitive(2)))) }
    c.draw(gone)
    val end = c.cold()
    assertEquals(setOf(q), end.order.heard.toSet())
    assertTrue(end.order.accept(t + 2, Delivery.Reply))
    assertTrue(end.order.heard.isEmpty())
    assertEquals(Change.Ignore, end.draw(a))
  }

  @Test fun theWindowCanAnnounceOnceBeforeRegistering() {
    val c = card()
    c.update(a, t, true, null)
    assertTrue(c.announce())
    c.change(Subscription(target, "device", Registration.Asked))
    assertFalse(c.announce())
    val restored = c.cold()
    assertFalse(restored.announce())
    assertTrue(restored.confirm(restored.subscription!!))
    assertEquals(Change.Quiet, restored.update(a, t, false, null, read = true))
    assertEquals(a.actions, restored.work!!.actions)
    assertFalse(restored.announce())
  }

  @Test fun callAnswerAfterWithdrawalCanStillAdvanceTheNumber() {
    val c = card()
    c.draw(a)
    val ticket = c.receipt!!
    c.claim(ticket, Press.Allow, t)
    c.draw(gone)
    assertNull(c.work)
    assertTrue(c.matches("call", "allow", key, ticket))
    val reply = """{"result":"accepted","live":{"state":"working","rev":${t+2}}}""".json()!!
    c.finish(ticket, c.pressed!!, reply, t + 4, false)
    assertNull(c.pending)
    assertEquals(State.Working, c.work!!.state)
    assertEquals(t + 2, c.order.rev)
  }

  @Test fun priorBookRetainsOrderAndAddressWithoutTheOldDecision() {
    val c = card()
    c.draw(a)
    c.leaving = Subscription(target, "device", Registration.Withdrawn)
    val old = JsonObject(c.json() + mapOf("version" to JsonPrimitive(3),
      "order" to JsonObject(c.order.json() + ("answer" to JsonPrimitive("Gone"))),
      "receipt" to JsonPrimitive("previous"), "work" to JsonObject(c.json().getValue("work").jsonObject +
        mapOf("q" to JsonPrimitive(q), "key" to JsonPrimitive(key), "words" to JsonPrimitive("pwd"),
          "answers" to JsonPrimitive(true)))))
    val restored = Card.read(old)
    assertEquals(c.order.rev, restored.order.rev)
    assertEquals(c.leaving, restored.leaving)
    assertEquals(Answer.Stale, restored.order.answer)
    assertTrue(restored.needsRead)
    assertNull(restored.work!!.ask)
    assertNotEquals("previous", restored.receipt)
    assertTrue(restored.work!!.actions.isEmpty())
  }
}
