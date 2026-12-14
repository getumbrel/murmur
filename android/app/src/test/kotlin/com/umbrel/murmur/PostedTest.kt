// A button can wake a new process. Only the button supplies the original
// decision, and only the card that posted it can receive that decision.
package com.umbrel.murmur

import kotlin.test.*

class PostedTest {
  private val now = 1800000000000L
  private val key = digest("first")
  private val target = Target("home", "murmur:chat:x", "/chat/default/x")
  private val ask = Work(Agent("default", "Hermes", 278.0, "default"), target, now, null, now,
    State.Asking, Question(key, "pwd", true), null, null)
  private val wait = ask.copy(state = State.Waiting, q = null, ask = null, until = now + 8000, wait = Wait("A".repeat(22), true))
  private fun card(work: Work) = Card("one", target.slot("one"), "mine").apply { update(work, now, false, null) }

  @Test fun aColdPressUsesThePostedKeyOnceAndTheBookCannotOfferIt() {
    for (work in listOf(ask, wait, wait.copy(wait = wait.wait!!.copy(now = false)))) for (action in work.actions) {
      val card = card(work)
      val selection = card.buttonsFor(work, "screen")
      val id = card.fingerprint(selection)
      card.posted = id
      val saved = card.json()
      assertFalse(saved.toString().contains(work.ask?.key ?: work.wait!!.id))
      val cold = Card.read(saved)
      assertTrue(cold.work!!.actions.isEmpty())
      assertNull(cold.pressedWork(id, selection, "changed"))
      assertNull(cold.pressedWork(id, card.buttonsFor(work.copy(rev = now + 1), "screen"), "screen"))
      val original = assertNotNull(cold.pressedWork(id, selection, "screen"))
      assertEquals(work, original)
      assertEquals(work.request(action, now), cold.claim(cold.receipt!!, action, now, original))
      assertTrue(cold.work!!.actions.isEmpty())
      assertNull(cold.pressedWork(id, selection, "screen"))
      assertNull(Card.read(cold.json()).pressedWork(id, selection, "screen"))
    }
  }

  @Test fun everyChangeRetiresTheEarlierIntent() {
    val card = card(ask)
    val selection = card.buttonsFor(ask, "screen")
    val id = card.fingerprint(selection)
    card.posted = id
    fun refused(change: Card.() -> Unit) {
      val cold = Card.read(card.json())
      cold.change()
      assertNull(cold.pressedWork(id, selection, "screen"))
    }
    refused { generation++ }
    refused { plain() }
    refused { order.answer = Answer.Answered }
    refused { order.answer = Answer.Stale }
    refused { update(ask.copy(rev = now + 1), now, false, null) }
    refused { update(ask.copy(rev = now + 1, state = State.Gone), now, false, null) }
    refused { change(Subscription(target, "phone", Registration.Asked)) }
  }
}
