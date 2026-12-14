// Selections collected from a disposable installation. A wait with
// a clock on delivery can arrive without one on the signed-in route.
package com.umbrel.murmur

import kotlin.test.*

class DeliveryTest {
  private val waiting = """{"agent":{"id":"default","name":"Hermes","seed":"default","hue":278},"title":"Try later [[fail]]",
      "tag":"murmur:chat:local-3d8f671c2a0acaf1258e137751fa50a403154ea429ac54cc1ed2b3cc078b613d",
      "state":"waiting","until":1797219785,
        "detail":{"v":1,"wait":{"id":"hxT-HksxPrQQNFP3EY4XGw"}},"since":1797216185007,
      "href":"/chat/default/local-3d8f671c2a0acaf1258e137751fa50a403154ea429ac54cc1ed2b3cc078b613d?hermes=env","hermes":"env","rev":1797216185175,"silent":true}"""
  private val stale = """{"result":"stale",
      "live":{"state":"waiting","rev":1797216703861,
        "detail":{"v":1,"wait":{"id":"hxT-HksxPrQQNFP3EY4XGw"}}}}"""
  private val end = """{"tag":"murmur:chat:local-3d8f671c2a0acaf1258e137751fa50a403154ea429ac54cc1ed2b3cc078b613d",
      "state":"gone","hermes":"env","rev":1797216719607}"""

  @Test fun staleWithoutATimeStillOrdersTheAnswer() {
    val work = Work.read(waiting.json()!!, true)!!
    val card = Card("one", work.target.slot("one"), "mine")
    card.update(work, work.rev, false, null)
    val ticket = card.receipt!!
    assertNotNull(card.claim(ticket, Press.Try, work.rev))
    val reply = stale.json()!!
    val rev = work.live(reply)!!.rev
    card.finish(ticket, work, reply, rev, false)
    assertEquals(rev, card.order.rev)
    assertTrue(card.needsRead)
    assertEquals(State.Waiting, card.work?.state)
    assertTrue(card.work!!.actions.isEmpty())
    assertEquals(Change.Ignore, card.update(work, rev, false, null))
    assertEquals(Change.Remove, card.withdrawal(end.json()!!))
    val cold = Card.read(card.json())
    assertEquals(Change.Ignore, cold.update(work, rev, false, null))
    assertNull(cold.work)
  }

  @Test fun staleCanBringTheNextQuestion() {
    val initial = Work.read("""{"agent":{"id":"default","name":"Hermes","seed":"default","hue":278},"title":"",
      "tag":"murmur:chat:local-2b547d77ba5e94d4521ef37dd97aa490c14c01a53ae0891d7d9793640d8f3fd1",
      "state":"asking",
        "detail":{"v":1,"ask":{"key":"RV2XuEg_wuNrpABvaQcefZio02nr4iySwiskXvf93yU","words":"rm -rf /tmp/d","answers":["once","deny"]}},"since":1797216820637,
      "href":"/chat/default/local-2b547d77ba5e94d4521ef37dd97aa490c14c01a53ae0891d7d9793640d8f3fd1?hermes=env","q":"gUEQoPW0stGwHD7odgvyhQ","hermes":"env","rev":1797216866800,"silent":true}""".json()!!, true)!!
    val card = Card("one", initial.target.slot("one"), "mine")
    card.update(initial, initial.rev, false, null)
    val ticket = card.receipt!!
    val request = card.claim(ticket, Press.Allow, initial.rev)!!
    assertEquals("""{"tag":"murmur:chat:local-2b547d77ba5e94d4521ef37dd97aa490c14c01a53ae0891d7d9793640d8f3fd1","hermes":"env","key":"RV2XuEg_wuNrpABvaQcefZio02nr4iySwiskXvf93yU","choice":"once"}""".json(), request.body)
    val reply = """{"result":"stale",
      "live":{"state":"asking","rev":1797216879433,"q":"kKRzaPuNr5hESidj8llFOQ",
        "detail":{"v":1,"ask":{"key":"_ekmSX3a8Nd0QRQdr1zQcMudecPfe2YtLijcQL8-cJU","words":"rm -rf /tmp/e","answers":["once","deny"]}}}}""".json()!!
    val change = card.finish(ticket, initial, reply, initial.live(reply)!!.rev, false)
    assertEquals(Change.Alert, change)
    assertEquals("rm -rf /tmp/e", card.work?.ask?.words)
    assertEquals(listOf(Press.Deny, Press.Allow), card.work?.actions)
    assertNull(card.claim(ticket, Press.Allow, card.order.rev))
    assertEquals(Change.Ignore, card.update(initial, card.order.rev, false, null))
  }

  // A read with one ineligible request and two eligible ones, followed
  // by the answer and next read after withdrawing the first offer.
  @Test fun bothBridgesFollowTheSameSelectionAsThePress() {
    val before = """{"tag":"murmur:chat:c","hermes":"env",
      "live":{"state":"asking","rev":1797217677728,"q":"tT5gBKiB7rRGC2jXN1onUA",
        "detail":{"v":1,"ask":{"key":"SO5Br-leb9Iud6xAQAJufDDue1k1yk9OxocOmicVdkg","words":"rm -rf /tmp/b","answers":["once","deny"]}}}}""".json()!!
    val result = """{"result":"stale",
      "live":{"state":"asking","rev":1797217677738,"q":"YJQvIlBzRgBt0IJwcZbEoQ",
        "detail":{"v":1,"ask":{"key":"P3S0VYAehQBIWvFJ3DoMW1lqG9P-uUww_ZqnKr4IN6o","words":"rm -rf /tmp/c","answers":["once","deny"]}}}}""".json()!!
    val after = """{"tag":"murmur:chat:c","hermes":"env",
      "live":{"state":"asking","rev":1797217677745,"q":"YJQvIlBzRgBt0IJwcZbEoQ",
        "detail":{"v":1,"ask":{"key":"P3S0VYAehQBIWvFJ3DoMW1lqG9P-uUww_ZqnKr4IN6o","words":"rm -rf /tmp/c","answers":["once","deny"]}}}}""".json()!!
    val target = Target("env", "murmur:chat:c", "/chat/atlas/c")
    val base = Work(Agent("atlas", "Atlas", 28.0, "atlas"), target, 0, null, 1, State.Working, null, null, null)
    val a = base.selection(before)!!
    val b = base.selection(after)!!
    assertNotEquals(a.q, b.q)
    assertEquals(b.ask, a.live(result)?.ask)
    for (work in listOf(a, b)) {
      val ask = work.ask!!
      val fields = """"agent":{"name":"Atlas","id":"atlas","hue":28},"hermes":"env","tag":"murmur:chat:c",
        "since":1,"rev":${work.rev},"q":"${work.q}","ask":{"key":"${ask.key}","words":"${ask.words}","answers":["once","deny"]}"""
      val page = Work.read("""{$fields,"state":"asking","href":"/chat/atlas/c"}""".json()!!, false)!!
      val call = Call.read("""{$fields,"state":"thinking","muted":false}""".json()!!)!!.question()!!
      assertEquals(ask, page.ask)
      assertEquals(ask, call.ask)
      assertEquals(listOf(Press.Deny, Press.Allow), call.actions)
      val card = Card("one", target.slot("one"), "mine")
      assertEquals(Change.Alert, card.update(work.copy(ask = null), work.rev, false, null))
      assertEquals(Change.Quiet, card.update(page, work.rev, false, null))
      assertEquals(Change.Ignore, card.update(call, work.rev, false, "call"))
      assertEquals(ask, card.work?.ask)
    }
  }

  @Test fun answersAndRetriesUseTheReturnedSelection() {
    fun check(body: String, press: Press, response: String, expected: State?) {
      val work = Work.read(body.json()!!, true)!!
      val card = Card("one", work.target.slot("one"), "mine")
      card.update(work, work.rev, false, null)
      val ticket = card.receipt!!
      assertNotNull(card.claim(ticket, press, work.rev))
      val reply = response.json()!!
      val current = work.live(reply)!!
      card.finish(ticket, work, reply, current.rev, false)
      assertEquals(current.rev, card.order.rev)
      assertEquals(expected, card.work?.state)
      assertTrue(card.work?.actions.isNullOrEmpty())
      assertNull(card.pending)
      assertEquals(Change.Ignore, card.update(work, current.rev, false, null))
    }
    check("""{"agent":{"id":"default","name":"Hermes","seed":"default","hue":278},"title":"[[tools: W3sibmFtZSI6InRlcm1pbmFsIiwiYXJncyI6eyJ…",
      "tag":"murmur:chat:local-9535b441cb32993897984c173479f65bed79a18994083da1329aa103e2eea234","state":"asking",
      "detail":{"v":1,"ask":{"key":"WW2po3QGAOOO4mdicrJX_8cOuH-J_VsBqC7GojDESaQ","words":"rm -rf /tmp/z","answers":["once","deny"]}},"since":1797216820637,
      "href":"/chat/default/local-9535b441cb32993897984c173479f65bed79a18994083da1329aa103e2eea234?hermes=env",
      "q":"LaZjsb5G4YECP0nHBAtrKw","hermes":"env","rev":1797216844398,"silent":true}""",
      Press.Allow, """{"result":"accepted","live":{"state":"working","rev":1797216857689}}""", State.Working)
    check("""{"agent":{"id":"default","name":"Hermes","seed":"default","hue":278},"title":"",
      "tag":"murmur:chat:local-ec083cc35f695fcae6b310d77bd0690aca14185ec3e737fcfa145603ad5455ab","state":"asking",
      "detail":{"v":1,"ask":{"key":"8SmlN0IFMCaeVEB5jjx0p8O9CZZGQzT8RA8Ko3sPLJI","words":"rm -rf /tmp/y","answers":["once","deny"]}},"since":1797216820637,
      "href":"/chat/default/local-ec083cc35f695fcae6b310d77bd0690aca14185ec3e737fcfa145603ad5455ab?hermes=env",
      "q":"LLv_m9XL_IbKUzZqDtju5A","hermes":"env","rev":1797216866835,"silent":true}""",
      Press.Deny, """{"result":"accepted","live":{"state":"working","rev":1797216882079}}""", State.Working)
    check("""{"agent":{"id":"default","name":"Hermes","seed":"default","hue":278},"title":"Try later [[fail]]",
      "tag":"murmur:chat:local-3d8f671c2a0acaf1258e137751fa50a403154ea429ac54cc1ed2b3cc078b613d","state":"waiting","until":1797219785,
      "detail":{"v":1,"wait":{"id":"hxT-HksxPrQQNFP3EY4XGw"}},"since":1797216997710,
      "href":"/chat/default/local-3d8f671c2a0acaf1258e137751fa50a403154ea429ac54cc1ed2b3cc078b613d?hermes=env","hermes":"env","rev":1797216997710,"silent":true}""",
      Press.Try, """{"result":"accepted","live":{"state":"working","rev":1797217005013}}""", State.Working)
    check("""{"agent":{"id":"default","name":"Hermes","seed":"default","hue":278},"title":"",
      "tag":"murmur:chat:local-25915e32a93707d0beeaed4eafc5c014b6b2fde6fbb5e296909c1383e7289b5c","state":"waiting","until":1797219929,
      "detail":{"v":1,"wait":{"id":"tKB_QjnXHV3_r7QfB44AWA"}},"since":1797216997771,
      "href":"/chat/default/local-25915e32a93707d0beeaed4eafc5c014b6b2fde6fbb5e296909c1383e7289b5c?hermes=env","hermes":"env","rev":1797216997771,"silent":true}""",
      Press.Cancel, """{"ok":true,"result":"cancelled","live":{"state":"gone","rev":1797217007014}}""", null)
  }

  @Test fun aLostCancelRaceWithoutASelectionAsksAgain() {
    val work = Work.read(waiting.json()!!, true)!!
    val card = Card("one", work.target.slot("one"), "mine")
    card.update(work, work.rev, false, null)
    val ticket = card.receipt!!
    assertNotNull(card.claim(ticket, Press.Cancel, work.rev))
    card.finish(ticket, work, """{"ok":false,"result":"tooLate"}""".json(), work.rev + 1, false)
    assertTrue(card.needsRead)
    assertEquals(State.Stale, card.work?.state)
    assertTrue(card.work!!.actions.isEmpty())
    assertEquals(work.rev + 60_001, card.expires)
  }

  @Test fun theNameComesFromTheNoteAndNeverItsTitle() {
    val data = """"href":"/chat/default/one?hermes=env","hermes":"env","title":"Trip planning" """
    assertNull("""{$data}""".json()!!.agent())
    assertEquals(Agent("default", "Home office", 278.0, "default"),
      """{$data,"agent":"Home office"}""".json()!!.agent())
    assertNull("""{"href":"/group/trip?hermes=env","agent":"Home office"}""".json()!!.agent())
  }

  @Test fun onlyAGroupLinkCanCarryTheGroupsRequest() {
    val group = com.umbrel.murmur.relay.Push.Note("Trip planning", "Atlas needs your OK", "murmur:group:trip",
      "/group/trip?hermes=env", "env", null)
    assertTrue(Target.group(group))
    assertFalse(Target.group(group.copy(href = "/group/elsewhere")))
    assertFalse(Target.group(group.copy(tag = "murmur:chat:trip")))
  }
}
