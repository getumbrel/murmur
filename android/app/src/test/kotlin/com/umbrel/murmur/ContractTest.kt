// What survives a change of address, a cold start and a late answer.
// Use the same readers as an opened delivery and the reply to a button.

package com.umbrel.murmur

import kotlin.test.*

class ContractTest {
  private val t = 1800000000000L
  private val key = "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480"
  private val q = key.questionMark()
  private val fields = """"agent":{"id":"default","name":"Hermes","hue":278},"hermes":"home","tag":"murmur:chat:x","since":$t"""
  private val ask = """"ask":{"key":"$key","words":"pwd","answers":["once","deny"]}"""
  private val a = Work.read("""{$fields,"href":"/chat/default/x?hermes=home","rev":$t,"q":"$q","state":"asking","detail":{"v":1,$ask}}""".json()!!, true)!!
  private val b = a.copy(rev = t + 2, ask = Question("A".repeat(43), "date", true), q = "A".repeat(43).questionMark())
  private val wait = a.copy(state = State.Waiting, q = null, ask = null, until = t + 8000, wait = Wait("A".repeat(22), true))
  private val asked = Subscription(a.target, "device", Registration.Asked)
  private fun card(first: Work = a) = Card("one", a.target.slot("one"), "login").apply { show(first) }
  private fun Card.show(w: Work) = update(w, t + 2, false, null)
  private fun Card.end(n: Long) {
    val body = """{"state":"gone","tag":"murmur:chat:x","hermes":"home","rev":${t+n}}""".json()!!
    withdrawal(body)
  }
  private fun Card.finish(ticket: String, work: Work, json: String) {
    finish(ticket, work, json.json(), t + 3, false)
  }

  @Test fun aWithdrawalNeedsNoDisplayIdentity() {
    val c = card(b)
    c.end(1)
    assertEquals(b.actions, c.work?.actions)
    c.end(10)
    assertNull(c.work)
    assertEquals(t + 10, c.order.rev)
    assertEquals(Change.Ignore, Card.read(c.json()).show(b))
  }

  @Test fun waitingWithoutAClockStillWithdrawsTry() {
    val c = card(wait)
    val ticket = c.receipt!!
    c.claim(ticket, Press.Cancel, t)
    c.finish(ticket, wait, """{"result":"stale","live":{"state":"waiting","rev":${t+10},"detail":{"v":1,"wait":{"id":"AAAAAAAAAAAAAAAAAAAAAA","now":false}}}}""")
    c.show(wait.copy(rev = t + 5))
    assertTrue(c.work?.actions.isNullOrEmpty())
    assertEquals(t + 10, c.order.rev)
    assertNull(c.work?.until)
  }

  @Test fun aNewTimeIsKeptEvenWhilePressing() {
    val c = card(wait)
    val ticket = c.receipt!!
    c.claim(ticket, Press.Cancel, t)
    val latest = wait.copy(rev = t + 12, until = t + 9999, wait = wait.wait!!.copy(now = false))
    c.show(latest)
    assertEquals(latest.rev, c.work?.rev)
    assertFalse(c.maySend(ticket, Press.Cancel, t + 1))
    c.finish(ticket, wait, """{"result":"stale"}""")
    c.show(latest)
    assertEquals(State.Waiting, c.work?.state)
    assertTrue(Press.Try !in c.work!!.actions)
  }

  @Test fun aWithdrawnOfferOutlivesAnOlderResult() {
    val c = card()
    val ticket = c.receipt!!
    c.claim(ticket, Press.Allow, t)
    c.show(a.copy(rev = t + 3, ask = a.ask!!.copy(answers = false)))
    c.finish(ticket, a, """{"result":"stale"}""")
    assertEquals(State.Asking, c.work?.state)
    assertTrue(c.work!!.actions.isEmpty())
    c.show(a)
    assertTrue(c.work!!.actions.isEmpty())
  }

  @Test fun aRegistrationCannotConfirmAContradictedDecision() {
    val c = card()
    c.change(asked)
    c.show(b)
    val local = b.copy(ask = null, q = null, rev = 0)
    c.show(local)
    val cold = Card.read(c.json())
    assertTrue(cold.confirm(cold.subscription!!))
    assertEquals(b.rev, cold.order.rev)
    assertTrue(cold.work?.actions.isNullOrEmpty())
  }

  @Test fun coldRegistrationCannotGrantAWait() {
    val c = card()
    c.change(asked)
    c.show(wait.copy(rev = t + 1))
    val cold = Card.read(c.json())
    assertTrue(cold.confirm(cold.subscription!!))
    assertTrue(cold.work?.actions.isNullOrEmpty())
    assertEquals(t + 1, cold.order.rev)
  }

  @Test fun ordinaryFirstThenEarlierDetailOfThatQuestion() {
    val c = card()
    assertEquals(Change.Alert, c.show(b.copy(rev = t + 3, ask = null)))
    assertNotEquals(Change.Alert, c.show(b))
    assertEquals(b.ask, c.work?.ask)
    assertEquals(t + 3, c.order.rev)
  }

  @Test fun newerWorkWhileRegisteringCannotRecoverTheQuestion() {
    val c = card()
    c.change(asked)
    c.show(b)
    c.show(b.copy(rev = t + 3, ask = null))
    assertTrue(c.work?.actions.isNullOrEmpty())
    assertNotEquals(Change.Alert, c.show(b.copy(rev = t + 4)))
    assertTrue(c.work?.actions.isNullOrEmpty())
    c.show(b.copy(rev = t + 5, ask = null, q = null, state = State.Working))
    assertEquals(State.Working, c.work?.state)
  }

  @Test fun staleCanStillMeanAsking() {
    val c = card()
    val ticket = c.receipt!!
    c.claim(ticket, Press.Deny, t)
    c.finish(ticket, a, """{"result":"stale","live":{"state":"asking","q":"$q","rev":${t+4},"detail":{"v":1,$ask}}}""")
    assertEquals(State.Asking, c.work?.state)
    assertEquals("pwd", c.work?.ask?.words)
    assertTrue(c.work!!.actions.isEmpty())
  }

  @Test fun settledQuestionAfterAnUnidentifiedOneIsStillOrdered() {
    val c = card()
    val ticket = c.receipt!!
    c.claim(ticket, Press.Allow, t)
    c.settle(ticket, "accepted", t + 1)
    c.show(a.copy(ask = null, q = null, rev = t + 2))
    c.show(a.copy(rev = t + 3))
    assertEquals(t + 3, c.work?.rev)
    assertTrue(c.work!!.actions.isEmpty())
  }

  @Test fun theCallCannotChooseItsOwnMark() {
    for (mark in listOf("${b.q}", "")) {
      val call = Call.read("""{$fields,"state":"thinking","muted":false,"rev":$t,"q":"$mark",$ask}""".json()!!)!!
      assertTrue(call.question()?.actions.isNullOrEmpty())
    }
  }

  @Test fun aLateAnswerStillCarriesANumber() {
    val c = card()
    val ticket = c.receipt!!
    c.claim(ticket, Press.Deny, t)
    c.settle(ticket, null, t + 1)
    c.show(b)
    val second = c.receipt!!
    c.claim(second, Press.Allow, t + 2)
    c.finish(ticket, a, """{"result":"accepted","live":{"state":"working","rev":${t+30}}}""")
    assertEquals(t + 30, c.order.rev)
    assertEquals(State.Working, c.work?.state)
    assertFalse(c.settle(ticket, "accepted", t + 4))
  }

  @Test fun theSameQuestionAfterAnAddressChangeIsQuiet() {
    val c = card()
    c.show(a.copy(state = State.Gone, rev = t + 1, ask = null, q = null))
    val cold = Card.read(c.json())
    assertNotEquals(Change.Alert, cold.show(a.copy(rev = t + 2)))
    assertEquals(Change.Alert, cold.show(b.copy(rev = t + 3)))
  }

  @Test fun restartingNeverRestoresAnOffer() {
    val restored = Card.read(card().json())
    assertTrue(restored.work!!.actions.isEmpty())
    assertNull(restored.work!!.ask)
  }
}
