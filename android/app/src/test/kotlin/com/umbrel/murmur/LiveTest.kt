// A page, an opened message and a call must agree about the exact request, where
// the answer goes and when to leave it for the page.

package com.umbrel.murmur

import kotlinx.serialization.json.JsonPrimitive
import kotlin.test.*

class LiveTest {
  private val fields = """
    "agent":{"id":"a4~atlas","seed":"a4~atlas","name":"Atlas","hue":155},
    "hermes":"a4","rev":1700000000001,"since":1700000000000,
    "tag":"murmur:chat:abc","href":"/chat/a4~atlas/abc","title":"Lisbon"
  """
  private val key = "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480"
  private fun ask(words: String = "pwd", offer: Boolean = true) =
    """"ask":{"key":${JsonPrimitive(key)},"words":${JsonPrimitive(words)}${if (offer) ""","answers":["once","deny"]""" else ""}}"""

  private fun pushed(detail: String, v: Int = 1) =
    Work.read("""{$fields,"state":"asking","q":"xgAqDuzF89gvhelM5ebOVw","detail":{"v":$v,$detail}}""".json()!!, true)!!
  private fun page(detail: String) = Work.read("""{$fields,"state":"asking","q":"xgAqDuzF89gvhelM5ebOVw",$detail}""".json()!!, false)!!
  private fun call(detail: String, muted: Boolean = false) =
    Call.read("""{$fields,"state":"thinking","muted":$muted,"q":"xgAqDuzF89gvhelM5ebOVw",$detail}""".json()!!)!!

  @Test
  fun theExactCommandOverEveryWay() {
    for (work in listOf(pushed(ask()), page(ask()), call(ask()).question()!!)) {
      assertEquals(Target("a4", "murmur:chat:abc", "/chat/atlas/abc"), work.target)
      assertEquals("/chat/atlas/abc?hermes=a4", work.target.place)
      assertEquals("pwd", work.ask?.words)
      assertEquals(key, work.ask?.key)
      assertEquals(Pose.Waiting, work.pose)
      assertEquals(listOf(Press.Deny, Press.Allow), work.actions)
      for ((press, choice) in listOf(Press.Allow to "once", Press.Deny to "deny")) {
        val request = work.request(press, 1)!!
        assertEquals("/murmur/notifications/answers", request.path)
        assertEquals("""{"hermes":"a4","tag":"murmur:chat:abc","key":${JsonPrimitive(key)},"choice":"$choice"}""".json(), request.body)
      }
      assertNull(work.request(Press.Try, 1))
    }
    assertEquals(Press.Mute, call(ask()).control)
    assertEquals(Press.Unmute, call(ask(), true).control)
    assertEquals("Reading", call(""""doing":"Reading"""").doing)
  }

  @Test
  fun noOffersFromProsePreviewsOrAnUnknownProducer() {
    val samples = listOf("Do you want to continue?", "Deploys need your OK", "Delete files...", "Send this email?",
      "Needs your OK", "Use saved card", "Pay", "Connect", "A plugin asks", "MCP", "<email>", "<card>")
    for (words in samples) {
      val detail = ask(words, false)
      for (work in listOf(pushed(detail), page(detail), call(detail).question()!!)) {
        assertEquals(words, work.ask?.words)
        assertTrue(work.actions.isEmpty())
      }
    }
    val bad = listOf("do\nthis", "git\tpush", "echo\u0000foo", "abc\u202Etxt", "abc\u200E", "abc\u2028pwd",
      "cut…", "cut...", "a".repeat(91), " pwd", "pwd ", "a  b", "Send this email?", "Do you want to continue?")
    for (detail in bad.map { ask(it) } + listOf(ask().replace("deny", "always"), ask().replace(JsonPrimitive(key).toString(), "\"\""))) {
      for (work in listOfNotNull(pushed(detail), page(detail), call(detail).question())) assertTrue(work.actions.isEmpty())
    }
    assertNull(pushed(ask(), 2).ask)
    for (badFields in listOf(fields.replace("chat:abc", "group:abc"), fields.replace("abc", "cron_x_20250101_010203"),
      fields.replace("/abc", "/wrong"), fields.replace("/abc", "/abc?hermes=b"), fields.replace("/chat/", "//chat/"),
      fields.replace("/a4~atlas", "/b~atlas"), fields.replace("\"a4\"", "\"b\""), fields.replace("155", "null"),
      fields.replace("1700000000001", "0"), fields.replace("hermes", "missing"))) {
      val data = """{$badFields,"state":"asking",${ask()}}"""
      for (sealed in listOf(true, false)) assertNull(Work.read(data.json()!!, sealed))
      val call = Call.read(data.replace(""""asking"""", """"thinking","muted":true""").json()!!)
      assertNull(call?.question())
    }
  }

  @Test
  fun aDecisionNeedsThePhoneOpen() {
    for (api in listOf(29, 30, 31, 35, 37)) for (press in Press.entries) {
      assertEquals(api >= 31 || press == Press.Mute, press.supported(api))
      for (locked in listOf(true, false)) for (keyguard in listOf(true, false))
        assertEquals(press == Press.Mute || api >= 31 && !locked && !keyguard, press.permitted(api, locked, keyguard))
    }
    assertTrue(fits(360, 1f, 44f, 95f))
    assertFalse(fits(360, 1f, 177f, 95f))
    assertFalse(fits(411, 1f, 44f, 145f))
    assertFalse(fits(411, 2f, 44f, 95f))
    assertFalse(fits(320, 1f, 44f, 95f))
  }

  @Test
  fun twoWaitsEvenAtTheVerySameTimeAreDifferent() {
    val first = "AAAAAAAAAAAAAAAAAAAAAA"
    val second = "BBBBBBBBBBBBBBBBBBBBBB"
    fun wait(id: String, time: Long, extra: String = "", push: Boolean = false): Work {
      val held = """"wait":{"id":"$id"$extra}"""
      val detail = if (push) """"detail":{"v":1,$held}""" else held
      return Work.read("""{$fields,"state":"waiting","until":$time,$detail}""".json()!!, push)!!
    }
    val at = 1700000702123L
    val old = wait(first, at)
    val push = wait(first, at / 1000, push = true)
    assertEquals(1700000702000L, push.until)
    assertEquals(listOf(Press.Try, Press.Cancel), old.actions)
    for (work in listOf(old, push)) {
      for ((press, path) in listOf(Press.Try to "now", Press.Cancel to "cancel")) {
        val req = work.request(press, 1)!!
        assertEquals("/murmur/ask-again/$path", req.path)
        assertEquals("""{"chat":"abc","id":"$first"}""".json(), req.body)
        assertNull(work.request(press, work.until!!))
        for (time in listOf(at, at + 400)) {
          val card = Card("one", "slot", "profile")
          card.replace(work, at)
          val ticket = card.receipt!!
          card.replace(wait(second, time), time)
          assertNull(card.claim(ticket, press, 1))
        }
      }
    }
    assertTrue(wait(first, at, ""","now":true""").actions.isEmpty())
    assertTrue(wait("", at).actions.isEmpty())
    for (pushed in listOf(true, false)) {
      val legacy = wait(first, if (pushed) at / 1000 else at, ""","now":false""", pushed)
      assertEquals(listOf(Press.Cancel), legacy.actions)
      assertNull(legacy.request(Press.Try, 1))
    }
    assertNull(old.after(Press.Cancel, "cancelled"))
    assertEquals(State.Stale, old.after(Press.Cancel, "tooLate")?.state)
    assertEquals(State.Stale, old.after(Press.Cancel, "stale")?.state)
    assertEquals(State.Unreachable, old.after(Press.Cancel, null)?.state)
    assertNull(old.after(Press.Try, "accepted"))
  }

  @Test
  fun thePhoneKeepsOrderAndRemembersWhichQuestionsItAlreadyAnnounced() {
    val a = page(ask())
    val b = a.copy(q = digest("second").questionMark())
    val order = Order()
    assertTrue(order.accept(10, Delivery.Live))
    assertTrue(order.alert(a))
    assertFalse(order.alert(a))
    assertTrue(order.alert(b))
    val restored = Order.read(order.json().toString().json()!!)
    assertFalse(restored.alert(a))
    assertFalse(restored.accept(9, Delivery.End))
    assertFalse(restored.accept(9, Delivery.Reply))
    assertTrue(restored.accept(11, Delivery.Reply))
    assertFalse(restored.accept(12, Delivery.End))
    assertFalse(restored.accept(11, Delivery.Live))
    assertEquals(Delivery.Reply, restored.last)
    assertTrue(restored.accept(13, Delivery.Live))
    assertTrue(restored.accept(14, Delivery.End))
    assertFalse(restored.accept(13, Delivery.Live))
    assertFalse(restored.accept(14, Delivery.Reply))
    assertTrue(restored.accept(15, Delivery.Reply))
    assertFalse(restored.json().toString().contains("pwd"))
    for (pushed in listOf(true, false))
      assertEquals(State.Gone, Work.read("""{$fields,"state":"gone"}""".json()!!, pushed)?.state)
  }

  @Test
  fun aPressIsClaimedBeforeAndroidLearnsOfItAndNeverSentAgainOnRestart() {
    val work = page(ask())
    val card = Card("one", "slot", "profile")
    card.order.accept(work.rev, Delivery.Live)
    card.order.alert(work)
    card.replace(work, work.rev + FRESH)
    val ticket = card.receipt!!
    assertNotNull(card.claim(ticket, Press.Allow, 1))
    assertNull(card.claim(ticket, Press.Deny, 2))
    assertEquals(Answer.Pending, card.order.answer)
    val restored = Card.read(card.json())
    assertNull(restored.claim(ticket, Press.Allow, 3))
    assertTrue(restored.settle(ticket, null, 4))
    assertEquals(State.Unreachable, restored.work?.state)
    assertTrue(restored.work!!.actions.isEmpty())
    assertFalse(restored.settle(ticket, "accepted", 5))
    assertTrue(card.settle(ticket, "accepted", 6))
    assertEquals(Answer.Answered, card.order.answer)
    assertTrue(card.work!!.actions.isEmpty())
    assertTrue(card.needsRead)
    card.replace(work, work.rev + FRESH)
    val old = card.receipt!!
    assertNotNull(card.claim(old, Press.Deny, 1))
    card.replace(work.copy(ask = work.ask!!.copy(key = "other")), work.rev + FRESH)
    assertTrue(card.settle(old, "accepted", 3))
    assertTrue(card.work!!.actions.isEmpty())
  }

  @Test
  fun oneAddressPerMurmurHermesAndSignIn() {
    val work = page(ask())
    val target = work.target
    assertNotEquals(target.slot("one"), target.slot("two"))
    assertNotEquals(target.slot("one"), target.copy(hermes = "b").slot("one"))
    assertNotEquals(target.slot("one"), target.copy(tag = "other").slot("one"))
    val signIn = login("one", 1, "murmur_session=mine")
    assertEquals(signIn, login("one", 1, "relay=other; murmur_session=mine"))
    assertNotEquals(signIn, login("one", 2, "murmur_session=mine"))
    assertNotEquals(signIn, login("one", 1, "murmur_session=yours"))
    assertNotEquals(signIn, login("one", 1, ""))
    assertNull(login("one", 1, "murmur_session=mine; murmur_session=yours"))
    val card = Card("one", target.slot("one"), signIn)
    for (state in Registration.entries) {
      val sub = Subscription(target, "device", state)
      card.subscription = sub
      assertEquals(sub, Card.read(card.json()).subscription)
      assertEquals("""{"device":"device","tag":"murmur:chat:abc","hermes":"a4","knows":2}""".json(), sub.body())
    }
  }

  @Test
  fun aWalkThroughTheCardsAsksOnceWhoIsSignedIn() {
    val asked = mutableListOf<String>()
    var busy = true
    val who = once { murmur ->
      asked += murmur
      if (busy) null else "me at $murmur"
    }
    assertNull(who("one"))
    busy = false
    repeat(3) { for (murmur in listOf("one", "two")) assertEquals("me at $murmur", who(murmur)) }
    assertEquals(listOf("one", "one", "two"), asked)
  }

  @Test
  fun aCardGoesAWeekAfterItsChatWentQuiet() {
    val work = page(ask())
    val end = work.rev + 1
    val later = end + KEPT + 1
    val card = Card("one", work.target.slot("one"), "mine")
    card.update(work, work.rev, false, null)
    assertFalse(card.spent(later))
    card.update(work.copy(rev = end, state = State.Gone), end, false, null)
    assertFalse(card.spent(end + KEPT))
    assertTrue(card.spent(later))
    // Not while something is still owed.
    fun owed(change: Card.() -> Unit) = assertFalse(Card.read(card.json()).apply(change).spent(later))
    owed { waking = true }
    owed { subscription = Subscription(work.target, "device", Registration.Confirmed) }
    owed { leaving = Subscription(work.target, "device", Registration.Withdrawn) }
    owed {
      replace(work, later)
      assertNotNull(claim(receipt!!, Press.Allow, end))
      replace(null)
    }
  }

  @Test
  fun pagesCannotMintAPushNumberOrOverruleALaterMessage() {
    val local = fields.replace("\"rev\":1700000000001,", "")
    val data = """{$local,"state":"asking",${ask()}}""".json()!!
    assertNull(Work.read(data, true))
    val snapshot = Work.read(data, false)!!
    assertTrue(snapshot.actions.isEmpty())
    val card = Card("one", "slot", "me", Order(10))
    assertEquals(Change.Save, card.update(snapshot, 100, false, null))
    assertEquals(10L, card.order.rev)
    assertEquals(Change.Alert, card.update(pushed(ask()), 101, false, null))
    assertEquals(Change.Quiet, card.update(snapshot, 102, false, null))
    assertTrue(card.work!!.actions.isEmpty())
    assertTrue(card.order.accept(1700000000002, Delivery.Reply))
    assertEquals(Change.Quiet, card.update(snapshot, 103, false, null))
    val path = "/chat/atlas/a%2Fb?hermes=a4"
    val target = Target.read("a4", "murmur:chat:a/b", path, "a4~atlas")
    assertEquals(path, target?.place)
    assertEquals(target, Target.read("a4", "murmur:chat:a/b", "/chat/a4~atlas/a%2Fb", "a4~atlas"))
    assertNull(Target.read("b", "murmur:chat:a/b", path, "a4~atlas"))
    assertNull(Target.read("a4", "murmur:chat:a/b", path, "a4~other"))
  }

  @Test
  fun onlyTheRegistrationThatGotAnAnswerCanStartTheClock() {
    val a = page(ask())
    val b = a.copy(rev = a.rev + 1, ask = a.ask!!.copy(key = "new"))
    val card = Card("one", a.target.slot("one"), "mine")
    val requested = Subscription(a.target, "device", Registration.Asked)
    card.change(requested)
    card.update(b, a.rev, false, null)
    assertTrue(card.work!!.actions.isEmpty())
    card.change(requested.copy(state = Registration.Withdrawn))
    assertFalse(card.confirm(requested))
    val second = requested.copy()
    card.change(second)
    assertFalse(card.confirm(requested))
    assertTrue(card.confirm(second))
    assertTrue(card.work!!.actions.isEmpty())
    assertEquals(b.rev, card.order.rev)
    assertEquals(Registration.Confirmed, Card.read(card.json()).subscription?.state)
  }

  @Test
  fun latePacketsBareQuestionsAndDelayedRepliesCannotReplaceTheTruth() {
    val a = page(ask())
    val now = a.rev
    val other = digest("another")
    val b = a.copy(ask = a.ask!!.copy(key = other), q = other.questionMark())
    val card = Card("one", a.target.slot("one"), "mine")
    fun offer(work: Work, offset: Int, route: String? = null) =
      card.update(work.copy(rev = now + offset), now + offset, false, route)
    assertEquals(Change.Alert, offer(a, 0))
    val first = card.receipt!!
    assertEquals(a.copy(ask = null, q = null), Card.read(card.json()).work)
    assertEquals(Change.Quiet, offer(a.copy(ask = null), 1))
    assertEquals("pwd", card.work?.ask?.words)
    assertEquals(Change.Ignore, offer(a, 1, "call"))
    assertNull(card.call)
    assertNull(card.claim(first, Press.Deny, now))
    val ticket = card.receipt!!
    assertNotNull(card.claim(ticket, Press.Deny, now + 1))
    assertEquals(Change.Quiet, offer(a.copy(title = "changed"), 2))
    assertNull(card.claim(ticket, Press.Allow, now + 2))
    assertTrue(card.settle(ticket, null, now + TELLING))
    assertEquals(State.Asking, card.work?.state)
    assertEquals(Change.Quiet, offer(a, 3))
    assertEquals(Answer.Open, card.order.answer)
    assertEquals(Change.Alert, offer(b, 4))
    assertEquals(Change.Quiet, offer(a, 5))
    assertEquals(2, card.order.heard.size)
    val next = card.receipt!!
    assertNotNull(card.claim(next, Press.Allow, now + 6))
    assertTrue(card.settle(next, "accepted", now + 7))
    assertEquals(Change.Quiet, offer(a, 8))
    assertTrue(card.work!!.actions.isEmpty())
    assertEquals(Change.Ignore, offer(a.copy(state = State.Gone), 7))
    assertEquals(Change.Remove, offer(a.copy(state = State.Done, ask = null), 9))
    assertNull(card.receipt)
    val restored = Card.read(card.json())
    assertEquals(Change.Ignore, restored.update(a, now + 10, false, null))
    assertTrue(restored.order.accept(now + 10, Delivery.Reply))
    assertEquals(Change.Save, restored.update(a.copy(state = State.Gone, rev = now + 11), now + 11, false, null))
    assertEquals(Delivery.Reply, restored.order.last)
    assertFalse(restored.json().toString().contains("pwd"))
  }

  @Test
  fun clocksAndRecoveryHaveBounds() {
    val ask = page(ask())
    val now = ask.rev
    val card = Card("one", "slot", "login")
    assertEquals(Change.Remove, card.update(ask, now + FRESH, false, null))
    assertNull(card.work)
    val wait = ask.copy(state = State.Waiting, wait = Wait("held", true), until = now + 500, ask = null)
    val selection = """{"hermes":"a4","tag":"murmur:chat:abc","live":{"state":"working","rev":$now}}"""
    assertEquals(State.Working, wait.selection(selection.json())?.state)
    assertNull(wait.selection(selection.replace("abc", "other").json()))
    assertNull(wait.selection(selection.replace("a4", "other").json()))
    assertNull(wait.request(Press.Try, now + 500))
    card.replace(wait, now + 500)
    val ticket = card.receipt!!
    assertNotNull(card.claim(ticket, Press.Cancel, now))
    assertTrue(card.settle(ticket, "tooLate", now + 1))
    assertEquals(State.Stale, card.work?.state)
    assertTrue(card.work!!.actions.isEmpty())
    card.replace(wait, now + 500)
    val second = card.receipt!!
    card.claim(second, Press.Try, now)
    assertTrue(card.settle(second, "accepted", now + 501))
    assertNull(card.work)
    val ending = Ending("first", 1)
    assertTrue(ending.matches("first", 1))
    assertFalse(ending.matches("first", 2))
    assertFalse(ending.matches("second", 1))
    assertEquals(2000L, Ending.LIMIT)
  }

  @Test
  fun theRealCallerChecksTheProfileAndPassesOnlyItsCookiesAndItsAnswer() {
    val work = page(ask())
    val target = work.target
    val cookies = "murmur_session=one"
    val owner = login("one", 1, cookies)
    val card = Card("one", target.slot("one"), owner)
    card.replace(work, work.rev + FRESH)
    val request = card.claim(card.receipt!!, Press.Deny, work.rev)!!
    val restored = Card.read(card.json())
    var calls = 0
    fun send(to: Target = target, login: String? = owner, jar: String? = cookies, current: Boolean = true, ms: Long = 500) =
      restored.send(to, request, "POST", login, jar, ms, { current }) { id, hermes, path, method, body, cookie, left ->
        calls++
        assertEquals("one", id)
        assertEquals("a4", hermes)
        assertEquals(cookies, cookie)
        assertEquals("/murmur/notifications/answers", path)
        assertEquals("POST", method)
        assertEquals(request.body, body?.json())
        assertEquals("deny", body?.json()?.text("choice"))
        assertEquals(500L, left)
        """{"result":"accepted"}"""
      }
    assertNull(send(to = target.copy(hermes = "another")))
    assertNull(send(login = login("one", 1, "")))
    assertNull(send(login = null))
    assertNull(send(jar = null))
    assertNull(send(current = false))
    assertNull(send(ms = 0))
    assertEquals(0, calls)
    assertEquals("accepted", send()?.text("result"))
    assertEquals(1, calls)
  }
}
