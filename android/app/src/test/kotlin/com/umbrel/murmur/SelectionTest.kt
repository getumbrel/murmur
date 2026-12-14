// The same conversation can be heard from the window, a call and a sealed delivery,
// in any order. Exercise the races with a fixed clock and the actual wire readers.

package com.umbrel.murmur

import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.*

class SelectionTest {
  private val now = 1800000000000L
  private val key = "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480"
  private val q = "xgAqDuzF89gvhelM5ebOVw"
  private val fields = """"agent":{"id":"default","name":"Hermes","hue":278},"hermes":"home","tag":"murmur:chat:x","since":$now"""
  private fun ask(words: String, id: String = key) =
    """"ask":{"words":${JsonPrimitive(words)},"key":"$id","answers":["once","deny"]}"""
  private fun delivery(detail: String, mark: String = q, rev: Long = now) = Work.read(
    """{$fields,"href":"/chat/default/x?hermes=home","rev":$rev,"q":"$mark","state":"asking","detail":{"v":1,$detail}}""".json()!!, true)!!
  private fun call(detail: String) = Call.read("""{$fields,"state":"thinking","muted":false,$detail}""".json()!!)!!.question()!!
  private val a = delivery(ask("pwd"))
  private val b = delivery(ask("date", "A".repeat(43)), "BUpJB1_3VH-daSIIsmHfaQ", now + 2)
  private val wait = a.copy(state = State.Waiting, ask = null, wait = Wait("A".repeat(22), true), until = now + 5000)
  private fun slot() = Card("one", a.target.slot("one"), "login")
  private fun Card.show(w: Work, via: String? = null) = update(w, now + 20, false, via)

  @Test fun aBufferedDeliveryOutranksAnEarlierEnd() {
    val card = slot()
    val sub = Subscription(a.target, "dev", Registration.Asked)
    card.change(sub)
    card.show(b)
    card.show(a.copy(state = State.Gone, rev = now + 1, ask = null))
    assertTrue(card.confirm(sub))
    assertEquals(b.rev, card.order.rev)
    assertTrue(card.work!!.actions.isEmpty())
    card.update(b, now + 30, false, null, read = true)
    assertEquals(b, card.work)
  }

  @Test fun noDetailsAndNoIdentityRetireTheReceipt() {
    val card = slot()
    card.show(a)
    val ticket = card.receipt!!
    card.show(delivery(""""vague":true""", "", now + 1))
    assertNull(card.work!!.ask)
    assertNull(card.claim(ticket, Press.Allow, now + 2))
  }

  @Test fun withoutDetailsTheSameQuestionInterruptsOnlyOnce() {
    val card = slot()
    assertEquals(Change.Alert, card.show(delivery(""""vague":true""")))
    assertNotEquals(Change.Alert, card.show(a.copy(rev = now + 1)))
    assertEquals(a.actions, card.work!!.actions)
  }

  @Test fun reobservingACallDoesNotReopenAnUncertainPress() {
    val card = slot()
    card.show(a)
    val ticket = card.receipt!!
    assertNotNull(card.claim(ticket, Press.Deny, now + 2))
    card.settle(ticket, null, now + 4)
    card.show(call(ask("pwd")), "call")
    assertTrue(card.work?.actions.isNullOrEmpty())
  }

  @Test fun interveningWorkDoesNotUndoAcceptance() {
    val card = slot()
    card.show(a)
    val ticket = card.receipt!!
    card.claim(ticket, Press.Allow, now)
    card.settle(ticket, "accepted", now)
    card.show(a.copy(state = State.Working, ask = null, rev = now + 1))
    card.show(a.copy(rev = now + 2))
    assertTrue(card.work?.actions.isNullOrEmpty())
  }

  @Test fun anEarlierCallCannotChooseOverTheServer() {
    val card = slot()
    card.show(a)
    card.show(b.copy(rev = 0), "call")
    card.show(a.copy(rev = 0), "call")
    assertTrue(card.work?.actions.isNullOrEmpty())
  }

  @Test fun localWorkCannotReplaceANumberedQuestion() {
    val card = slot()
    card.show(a)
    card.show(a.copy(rev = 0, ask = null, state = State.Working))
    assertEquals(State.Asking, card.work?.state)
    assertTrue(card.work?.actions.isNullOrEmpty())
  }

  @Test fun aWithdrawnOfferIsNotARefresh() {
    val card = slot()
    card.show(a)
    card.show(a.copy(rev = 0, ask = a.ask!!.copy(answers = false)))
    assertTrue(card.work!!.actions.isEmpty())
  }

  @Test fun aCancelledWaitStaysCancelled() {
    val card = slot()
    card.show(wait)
    val ticket = card.receipt!!
    card.claim(ticket, Press.Cancel, now + 15)
    card.show(wait.copy(rev = now + 1))
    card.settle(ticket, "cancelled", now + 30)
    card.show(wait.copy(rev = now + 2))
    assertTrue(card.work?.actions.isNullOrEmpty())
  }

  @Test fun aClockIsNeverATitle() {
    val card = slot()
    card.show(wait)
    val restored = Card.read(card.json())
    assertNull(restored.work!!.title)
    assertTrue(restored.work!!.actions.isEmpty())
  }

  @Test fun aChangedWaitCannotRestoreTry() {
    val reply = """{"hermes":"home","tag":"murmur:chat:x","live":{"state":"waiting","rev":$now,
      "until":${now/1000+5},"detail":{"v":1,"wait":{"id":"${wait.wait!!.id}","now":false}}}}"""
    assertEquals(listOf(Press.Cancel), wait.selection(reply.json())!!.actions)
  }

  @Test fun unnumberedCallHasNoAnswers() = assertTrue(call(ask("pwd")).actions.isEmpty())
  @Test fun fileNamesWithAccentsOpenTheWindow() = assertTrue(delivery(ask("café")).actions.isEmpty())
  @Test fun neverMoreThanFortyTogether() = assertTrue(delivery(ask("a".repeat(41))).actions.isEmpty())
  @Test fun oldKeyIsNotAnOffer() = assertTrue(delivery(ask("pwd", "old")).actions.isEmpty())
  @Test fun compositeKeyIsNotAnOffer() = assertTrue(delivery(ask("pwd", "[old]")).actions.isEmpty())
  @Test fun threeDotsInsideAreLiteral() = assertEquals(listOf(Press.Deny, Press.Allow), delivery(ask("git ... x")).actions)
}
