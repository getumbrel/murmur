// A button's request must go to the right Murmur without switching the open page or taking the relay's cookie along.

package com.umbrel.murmur.relay

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull

class CardTest : Harness() {
  @Test
  fun aPressNamesItsOwnMurmurAndHermes() {
    val first = Upstairs()
    val second = Upstairs()
    teardown { first.stop(); second.stop() }
    first.answer { if (it["Cookie"] == "murmur_session=mine") Reply(200, body = """{"result":"accepted"}""") else Reply(401) }
    second.answer { if (it["Cookie"] == "murmur_session=second") Reply(200, body = """{"result":"stale"}""") else Reply(401) }
    val relay = relay(to = first)
    val id = relay.server!!.id
    val other = "ab".repeat(32)
    (relay.carrier as DirectCarrier).place(other, second.upstream)
    relay.open(Server(Remote(other, port = second.port)))
    val path = "/murmur/notifications/answers"
    val body = """{"tag":"murmur:chat:same","hermes":"home","key":"one","choice":"deny"}"""
    val cookies = "${Relay.COOKIE}=local; murmur_session=mine"
    assertNull(relay.card("missing", null, path, "POST", body, cookies, 2000))
    assertEquals("""{"result":"accepted"}""", relay.card(id, "home", path, "POST", body, cookies, 2000))
    val request = first.requests.single()
    assertEquals("POST $path HTTP/1.1", request.startLine)
    assertEquals("home", request["X-Murmur-Hermes"])
    assertEquals("murmur_session=mine", request["Cookie"])
    assertEquals("http://localhost:${first.port}", request["Origin"])
    assertEquals(body, first.bodies.single().decodeToString())
    assertEquals(other, relay.server?.id)
    assertEquals("""{"result":"stale"}""", relay.card(other, "home", path, "POST", body, "murmur_session=second", 2000))
    assertEquals(body, second.bodies.single().decodeToString())
    assertNull(relay.card(id, "home", path, "POST", body, null, 2000))
    assertNull(relay.card(other, "home", path, "POST", body, cookies, 2000))
    relay.wasRemoved(id)
    assertNull(relay.card(id, "home", path, "POST", body, cookies, 2000))
    assertEquals(2, first.requests.size)
  }
  @Test
  fun useTheHermesInTheLinkOnlyOnce() {
    val note = Push.Note("Wren", "Done", "group", "/group/one?hermes=env", "env", 1)
    assertEquals(note.href, Push.place(note))
    assertEquals("/", Push.place(note.copy(hermes = "other")))
  }

  @Test
  fun retireTheRightSignInAcrossRestart() {
    val server = Upstairs()
    teardown { server.stop() }
    val storage = folder()
    val first = relay(to = server, storage = storage)
    val id = first.server!!.id
    val changed = java.util.concurrent.CopyOnWriteArrayList<String>()
    first.onSessionChange = { changed.add(it) }
    val page = Page(first)
    server.answer { Reply(401) }
    assertEquals(401, page.post("/murmur/login", json())?.status)
    assertEquals(emptyList(), changed.toList())
    server.answer { Reply(200, body = "{}") }
    for (path in listOf("/murmur/login?now", "/murmur/logout"))
      assertEquals(200, page.post(path, json())?.status)
    assertEquals(listOf(id, id), changed.toList())
    first.close()
    val again = relay(storage = storage)
    assertEquals(id, again.server!!.id)
    (again.carrier as DirectCarrier).place(id, server.upstream)
    again.onSessionChange = { changed.add(it) }
    assertEquals("{}", again.card(id, "home", "/murmur/ask-again", "GET", null, "murmur_session=new", 2000))
    assertEquals("murmur_session=new", server.requests.last()["Cookie"])
    again.wasRemoved(id)
    assertEquals(listOf(id, id, id), changed.toList())
    assertNull(again.card(id, "home", "/murmur/ask-again", "GET", null, "murmur_session=new", 2000))
  }
}
