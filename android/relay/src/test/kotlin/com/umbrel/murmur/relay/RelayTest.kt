package com.umbrel.murmur.relay

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import org.junit.jupiter.api.Assumptions.assumeTrue
import org.junit.jupiter.api.BeforeEach
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.ConnectException
import java.net.Inet4Address
import java.net.InetSocketAddress
import java.net.NetworkInterface
import java.net.Socket
import java.net.URI
import java.nio.file.Files
import java.util.Collections
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.GZIPOutputStream
import kotlin.random.Random
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The timings the Swift tests use: a short patience, keeping soon after a page opens, and every page asking to keep. */
open class Quick : Harness() {
  @BeforeEach
  fun quick() {
    Relay.patienceMs = 400
    Relay.keepAfterMs = 50
    Keeper.pauseMs = 0
    teardown {
      Relay.patienceMs = 2_500
      Relay.keepAfterMs = 2_000
      Keeper.pauseMs = 30_000
    }
  }
}

class RelayTest : Quick() {
  @Test
  fun aNativeAnswerOrANewNetworkLetsThePageTryAgainAtOnce() {
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    val path = "/murmur/session"
    val before = relay.lastAnswer
    relay.direct.place(MURMUR_ID, null)
    assertNull(page.get(path))
    relay.direct.place(MURMUR_ID, upstairs.upstream)
    assertNull(page.get(path))
    assertEquals(0, upstairs.accepted.get())
    val dial = relay.dial(relay.server!!)!!
    assertEquals(200, Ask.send(dial, "GET", path).status)
    assertEquals("identity", upstairs.requests.single()["Accept-Encoding"])
    relay.noteFailed(MURMUR_ID, before)
    assertEquals(200, page.get(path)?.status)
    val next = relay.lastAnswer
    relay.noteFailed(MURMUR_ID, next)
    relay.connected("another")
    assertTrue(relay.justFailed)
    relay.networkBack()
    relay.noteFailed(MURMUR_ID, next)
    assertEquals(200, page.get(path)?.status)
  }

  @Test
  fun anApiAnswerOvertakesAFailureWithoutKeepingAPage() {
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    val first = relay.lastAnswer
    upstairs.answer {
      relay.noteFailed(MURMUR_ID, first)
      Reply(500)
    }
    assertEquals(500, page.get("/hermes/api/test")?.status)
    assertFalse(relay.justFailed)
    relay.noteFailed(MURMUR_ID, first)
    assertFalse(relay.justFailed)
    assertEquals(1, upstairs.accepted.get())
    val beforeHandshake = relay.lastAnswer
    relay.noteFailed(MURMUR_ID, beforeHandshake)
    relay.connected(MURMUR_ID)
    relay.noteFailed(MURMUR_ID, beforeHandshake)
    assertFalse(relay.justFailed)
  }

  @Test
  fun murmurIsAskedWhetherItAnswersAndGivenOnlySoLong() {
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    val relay = relay(to = upstairs)
    // Whatever it says is an answer.
    upstairs.answer { Reply(401) }
    assertTrue(relay.answers(2_000))
    assertEquals("GET /murmur/session HTTP/1.1", upstairs.requests.single().startLine)
    upstairs.answerRaw { _, _, _ -> } // Picks up, and says nothing.
    val started = System.currentTimeMillis()
    assertFalse(relay.answers(300))
    assertTrue(System.currentTimeMillis() - started < 1_500)
    relay.direct.place(MURMUR_ID, null)
    assertFalse(relay.answers(2_000))
  }

  @Test
  fun murmurSeesWhatABrowserAtItsOwnAddressWouldSend() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val page = Page(relay(to = upstairs))

    val answer = page.send(page.head("POST", "/murmur/login?x=1", listOf(
      header("Origin", "http://${page.host}"), header("Referer", "http://${page.host}/settings"),
      header("Cookie", "murmur_session=1.x"), header("Connection", "keep-alive"), header("X-Murmur-Hermes", "env"),
    )), "{}".toByteArray())
    assertEquals(200, answer?.status)

    val seen = assertNotNull(upstairs.requests.lastOrNull())
    assertEquals("POST /murmur/login?x=1 HTTP/1.1", seen.startLine)
    // Named as Murmur knows itself: its own port on its own machine.
    assertEquals("localhost:${upstairs.port}", seen["Host"])
    assertEquals("http://localhost:${upstairs.port}", seen["Origin"])
    assertEquals("http://localhost:${upstairs.port}/settings", seen["Referer"])
    // The page's own cookies, and nothing more. Never the app's own.
    assertEquals("murmur_session=1.x", seen["Cookie"])
    assertEquals("close", seen["Connection"])
    assertEquals("env", seen["X-Murmur-Hermes"])
    assertEquals("{}", upstairs.bodies.last().decodeToString())
  }

  @Test
  fun anotherSitesOriginIsLeftAsItIs() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val page = Page(relay(to = upstairs))
    page.get("/murmur/session", listOf(header("Origin", "https://evil.example")))
    // Murmur's own check refuses it (server/http.ts): the relay doesn't vouch for anyone.
    assertEquals("https://evil.example", upstairs.requests.lastOrNull()?.get("Origin"))
  }

  @Test
  fun onlyTheAppsOwnWebViewIsAnswered() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    val page = Page(relay)

    assertEquals(403, page.get("/murmur/session", cookie = false)?.status)
    assertEquals(403, page.get("/murmur/session", listOf(header("Cookie", "${Relay.COOKIE}=guess")), cookie = false)?.status)
    // A name some other site pointed at this device.
    assertEquals(403, page.send(page.head("GET", "/murmur/session", host = "evil.example:${relay.port}"))?.status)
    assertEquals(403, page.get("/__app/api/state", cookie = false)?.status)
    assertTrue(upstairs.requests.isEmpty())

    // Where an app's sign-in comes back, in another browser: let through, as Murmur's own server lets it,
    // but stripped of incoming credentials/origin headers, stripped of outgoing Set-Cookie, and never upgraded.
    upstairs.answer { Reply(200, listOf(header("Set-Cookie", "murmur_session=leaked; Path=/")), "ok") }
    val back = page.get("/hermes/api/mcp/oauth/callback/notion?code=1&state=2", listOf(
      header("Cookie", "other=secret"), header("Origin", "http://${page.host}"),
      header("Referer", "http://${page.host}/x"), header("X-Murmur-Hermes", "env"),
    ), cookie = false)
    assertEquals(200, back?.status)
    assertEquals(emptyList(), back?.head?.all("Set-Cookie"))
    val seenReturn = assertNotNull(upstairs.requests.lastOrNull())
    assertEquals("/hermes/api/mcp/oauth/callback/notion", seenReturn.path)
    assertNull(seenReturn["Cookie"])
    assertNull(seenReturn["Origin"])
    assertNull(seenReturn["Referer"])
    assertNull(seenReturn["X-Murmur-Hermes"])
    val asked = upstairs.requests.size
    assertEquals(403, page.get("/hermes/api/mcp/oauth/callback/notion", listOf(header("Connection", "Upgrade"), header("Upgrade", "websocket")), cookie = false)?.status)
    assertEquals(403, page.get("/hermes/api/mcp/oauth/callback/notion", listOf(header("Upgrade", "websocket")), cookie = false)?.status)
    assertEquals(403, page.send(page.head("POST", "/hermes/api/mcp/oauth/callback/notion", cookie = false))?.status)
    // Nothing deeper than the one return, however it's spelled: the sign-in the relay holds isn't lent to anything else.
    for (path in listOf(
      "/hermes/api/mcp/oauth/callback/", "/hermes/api/mcp/oauth/callback/a/b", "/hermes/api/mcp/oauth/callback/../../sessions",
      "/hermes/api/mcp/oauth/callback/..%2F..%2Fsessions", "/hermes/api/mcp/oauth/callback/.hidden", "/hermes/api/mcp/oauth/callback/nötion",
    )) {
      assertEquals(403, page.get(path, cookie = false)?.status, path)
    }
    val smuggled = page.send(page.head("GET", "/hermes/api/mcp/oauth/callback/notion", cookie = false), "GET /hermes/api/sessions HTTP/1.1\r\n\r\n".toByteArray())
    assertEquals(403, smuggled?.status)
    assertEquals(asked, upstairs.requests.size)
  }

  @Test
  fun aSignInComingBackWaitsForMurmur() {
    teardown { Relay.returnPatienceMs = 60_000 }
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    val relay = relay(to = upstairs)
    val told = CopyOnWriteArrayList<Boolean>()
    relay.onReturn = { over -> told += over }
    val page = Page(relay)
    val back = "/hermes/api/mcp/oauth/callback/notion?code=1&state=2"
    val away = { relay.direct.place(MURMUR_ID, null) }
    val there = { relay.direct.place(MURMUR_ID, upstairs.upstream) }

    // Out of reach, as something else of the page's has just found, and there a moment later. And the first connection it has then goes before the answer.
    away()
    assertNull(page.get("/murmur/session"))
    assertTrue(told.isEmpty())
    upstairs.answerRaw { _, _, wire ->
      if (upstairs.requests.size == 1) return@answerRaw wire.cancel()
      wire.write(Upstairs.response(200, body = "signed in".toByteArray()))
      wire.finish()
    }
    relay.after(600) { there() }
    assertEquals("signed in", page.get(back, cookie = false)?.body?.decodeToString())
    assertEquals(listOf(back, back), upstairs.requests.map { it.target })
    eventually("it's over") { told == listOf(false, true) }

    // The browser is gone by then, closed as the app came back: it arrives all the same.
    away()
    page.connect().use { it.getOutputStream().write(page.head("GET", back, cookie = false).serialized) }
    eventually("the return is told of") { told == listOf(false, true, false) }
    there()
    eventually("it arrives") { upstairs.requests.size == 3 && told.size == 4 }

    // Never there: the browser is let go in the end.
    away()
    Relay.returnPatienceMs = 300
    assertNull(page.get(back, cookie = false))
    assertEquals(3, upstairs.requests.size)
    eventually("it's given up") { told == listOf(false, true, false, true, false, true) }
  }

  @Test
  fun aSignInThatComesBackSaysSo() {
    val relay = relay()
    val here = "http%3A%2F%2F127.0.0.1%3A${relay.port}"
    assertTrue(relay.comesBack("https://notion.example/authorize?client_id=a&redirect_uri=$here%2Fhermes%2Fapi%2Fmcp%2Foauth%2Fcallback%2Fnotion&state=b"))
    assertTrue(relay.comesBack("https://login.example/?redirect_uri=http://127.0.0.1:${relay.port}/murmur/sign-in/return#x"))
    for (address in listOf(
      "https://notion.example/", "https://notion.example/authorize?client_id=a", "https://notion.example/authorize?redirect_uri=${here}1%2F", "https://notion.example/?next=$here%2F",
      "https://notion.example/authorize?redirect_uri=https%3A%2F%2Fnotion.example%2F$here%2F", "https://notion.example/?a=%", "https://notion.example/#?redirect_uri=$here%2F", "",
    )) assertFalse(relay.comesBack(address), address)
  }

  @Test
  fun onlyMurmursOwnPageMayChangeAnything() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    val other = "http://127.0.0.1:${relay.port + 1}"

    // A page from another port of this device carries the cookie too, and says where it's from.
    val posted = page.send(page.head("POST", "/murmur/login", listOf(header("Origin", other), header("Sec-Fetch-Site", "same-site"))), "{}".toByteArray())
    assertEquals(403, posted?.status)
    val older = page.send(page.head("POST", "/murmur/login", listOf(header("Origin", other))), "{}".toByteArray())
    assertEquals(403, older?.status)
    assertEquals(403, page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-site")))?.status)
    assertEquals(403, page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "cross-site")))?.status)
    assertEquals(403, page.send(page.head("POST", "/__app/api/forget", listOf(header("Origin", other))))?.status)
    assertEquals(403, page.send(page.head("POST", "/__app/api/connect", listOf(header("Origin", other), header("Sec-Fetch-Site", "same-site"))), "{}".toByteArray())?.status)
    assertEquals(403, page.send(page.head("PUT", "/__app/api/save?name=a", listOf(header("Sec-Fetch-Site", "same-site"))), "a".toByteArray())?.status)
    // Upgrades and requests missing both Sec-Fetch-Site and Origin fail closed on mutating/upgrade/__app/api routes.
    assertEquals(403, page.get("/hermes/api/ws", listOf(header("Connection", "Upgrade"), header("Upgrade", "websocket"), header("Origin", other)))?.status)
    assertEquals(403, page.get("/hermes/api/ws", listOf(header("Connection", "Upgrade"), header("Upgrade", "websocket")))?.status)
    assertEquals(403, page.get("/hermes/api/ws", listOf(header("Upgrade", "websocket")))?.status)
    assertEquals(403, page.send(page.head("POST", "/murmur/login"), "{}".toByteArray())?.status)
    assertEquals(403, page.get("/__app/api/state")?.status)
    assertTrue(upstairs.requests.isEmpty())
    assertNotNull(relay.server)

    // Murmur's own page, as a web view sends it, and as one too old to say.
    val own = page.send(page.head("POST", "/murmur/login", listOf(header("Origin", "http://${page.host}"), header("Sec-Fetch-Site", "same-origin"))), "{}".toByteArray())
    assertEquals(200, own?.status)
    val plain = page.send(page.head("POST", "/murmur/login", listOf(header("Origin", "http://${page.host}"))), "{}".toByteArray())
    assertEquals(200, plain?.status)
    assertEquals(200, page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.status)
    assertEquals(200, page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "none")))?.status)
    // Plain GET outside /__app/api/ (such as the app's own file download) works with no fetch metadata headers.
    assertEquals(200, page.get("/murmur/session")?.status)
    // Looking is no harm from anywhere: a picture asked for by another page gets its answer.
    assertEquals(200, page.get("/murmur/session", listOf(header("Sec-Fetch-Site", "same-site")))?.status)
  }

  @Test
  fun noOtherPortOfThisDeviceIsEverAsked() {
    val relay = "http://127.0.0.1:28687"
    for (url in listOf("http://127.0.0.1:28687/", "http://127.0.0.1:28687", "http://127.0.0.1:28687/chat/1?a=b#c", "HTTP://127.0.0.1:28687/x", "ws://127.0.0.1:28687/hermes/ws")) {
      assertFalse(Loopback.isOther(url, relay), url)
    }
    for (url in listOf(
      "http://127.0.0.1:9999/a.png", "http://127.0.0.1/", "http://127.0.0.1:80/", "https://127.0.0.1:28687/", "http://localhost:28687/",
      "http://LOCALHOST:28687/", "http://localhost./", "http://app.localhost:28687/", "http://127.0.0.2:28687/", "http://127.255.255.254/",
      "http://127.0.0.1.:28687/", "http://[::1]:28687/", "http://[0:0:0:0:0:0:0:1]/", "http://[::ffff:127.0.0.1]:28687/", "http://[::ffff:7f00:1]/",
      "http://0.0.0.0:28687/", "http://[::]:9999/", "http://0:28687/", "http://127.1:28687/", "http://2130706433:28687/", "http://0x7f000001:28687/",
      "http://0177.0.0.1:28687/", "http://user:pass@127.0.0.1:9999/", "http://127.0.0.1:028687/", "wss://localhost:9999/", "http:\\\\127.0.0.1:9999/",
      "http:/127.0.0.1:9999/", "http://127.0.0.1:28687@127.0.0.1:9999/",
      // Tab/CR/LF, percent-encoding, fullwidth/IDNA, IPv6 zone, and malformed IDNA fail-closed vectors.
      "http://127.0.0.\t1:9999/", "http://127.0.0.1\r\n:9999/", "http://%31%32%37.0.0.1:9999/", "http://%31%32%37.0.0.1:28687/",
      "http://\uff11\uff12\uff17.\uff10.\uff10.\uff11:9999/", "http://localhost\u3002:9999/", "http://[::1%25lo]:9999/", "http://a..b:9999/",
    )) {
      assertTrue(Loopback.isOther(url, relay), url)
    }
    for (url in listOf(
      "http://umbrel.local:18793/", "https://example.com/127.0.0.1:9999", "http://128.0.0.1/", "http://10.0.2.2:3222/", "http://[2001:db8::1]/",
      "http://localhost.example.com/", "http://127.0.0.1.example.com/", "about:blank", "data:text/plain,127.0.0.1", "blob:http://127.0.0.1:28687/x",
      "mailto:a@127.0.0.1", "/relative", "",
    )) {
      assertFalse(Loopback.isOther(url, relay), url)
    }
  }

  @Test
  fun murmurCantSendThePageToAnotherPortOfThisDevice() {
    val upstairs = Upstairs()
    val origin = upstairs.own.origin
    upstairs.answer { request ->
      when (request.path) {
        "/elsewhere" -> Reply(302, listOf(header("Location", "http://127.0.0.1:9999/a.png")))
        "/sideways" -> Reply(302, listOf(header("Location", "//localhost:9999/")))
        "/backslash" -> Reply(302, listOf(header("Location", "/\\127.0.0.1:9999/")))
        "/doubleback" -> Reply(302, listOf(header("Location", "\\\\localhost:9999/")))
        "/tabbed" -> Reply(302, listOf(header("Location", "\t//127.0.0.1:9999/")))
        "/home" -> Reply(302, listOf(header("Location", "$origin/chat/1")))
        else -> Reply(200, body = "ok")
      }
    }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    val refused = page.get("/elsewhere")
    assertEquals(403, refused?.status)
    assertNull(refused?.head?.get("Location"))
    assertEquals(403, page.get("/sideways")?.status)
    assertEquals(403, page.get("/backslash")?.status)
    assertEquals(403, page.get("/doubleback")?.status)
    assertEquals(403, page.get("/tabbed")?.status)
    // Murmur's own address is still the page's own.
    assertEquals("http://${page.host}/chat/1", page.get("/home")?.head?.get("Location"))
  }

  @Test
  fun secretsAreComparedWhole() {
    assertTrue(Exchange.same("abc", "abc"))
    assertFalse(Exchange.same("abc", "abd"))
    assertFalse(Exchange.same("abc", "ab"))
    assertFalse(Exchange.same("", "a"))
    assertTrue(Exchange.same("", ""))
  }

  @Test
  fun aConnectionThatSaysNothingIsLetGoButASlowBodyIsNot() {
    Relay.headTimeoutMs = 300
    teardown { Relay.headTimeoutMs = 30_000 }
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    val page = Page(relay)

    // Silent: let go once its time is up.
    page.connect().use { socket ->
      socket.soTimeout = 3_000
      val started = System.currentTimeMillis()
      assertEquals(-1, socket.getInputStream().read())
      assertTrue(System.currentTimeMillis() - started < 2_500)
    }
    // Half a head, then nothing: the same.
    page.connect().use { socket ->
      socket.soTimeout = 3_000
      socket.getOutputStream().write("GET /murmur/session HTTP/1.1\r\nHost: ${page.host}\r\n".toByteArray())
      assertEquals(-1, socket.getInputStream().read())
    }
    // A head in time, and its body slower than the head's limit: it all arrives.
    page.connect().use { socket ->
      socket.soTimeout = 5_000
      val head = page.head("POST", "/murmur/upload", listOf(header("Origin", "http://${page.host}"), header("Content-Length", "4")))
      socket.getOutputStream().apply { write(head.serialized + "ab".toByteArray()); flush() }
      Thread.sleep(700)
      socket.getOutputStream().apply { write("cd".toByteArray()); flush() }
      val answer = socket.getInputStream().readBytes().decodeToString()
      assertTrue(answer.startsWith("HTTP/1.1 200 "), answer)
    }
    eventually("the body arrived whole") { upstairs.bodies.lastOrNull()?.decodeToString() == "abcd" }
  }

  @Test
  fun theWayInGivesTheWebViewItsCookie() {
    val relay = relay()
    val page = Page(relay)
    val entry = URI(relay.entry("/chat/1?find=a b#top"))
    assertEquals("127.0.0.1", entry.host)
    val way = page.get(entry.rawPath + "?" + entry.rawQuery, cookie = false)
    assertEquals(302, way?.status)
    assertEquals("/chat/1?find=a%20b#top", way?.head?.get("Location"))
    assertEquals("${Relay.COOKIE}=${relay.secret}; Path=/; HttpOnly; SameSite=Lax", way?.head?.get("Set-Cookie"))
    // Nothing in the path can add a line to the answer.
    val split = page.get("/__app/enter?key=${relay.secret}&to=/x%0D%0ASet-Cookie:%20a=b", cookie = false)
    assertEquals("/x%0D%0ASet-Cookie:%20a=b", split?.head?.get("Location"))
    assertEquals(1, split?.head?.all("Set-Cookie")?.size)
    for (bad in listOf(
      "/__app/enter?key=guess&to=/", "/__app/enter?to=/", "/__app/enter?key=${relay.secret}&to=//evil.example",
      "/__app/enter?key=${relay.secret}&to=https://evil.example",
    )) {
      val refused = page.get(bad, cookie = false)
      assertEquals(403, refused?.status, bad)
      assertNull(refused?.head?.get("Set-Cookie"))
    }
    // New here: a path whose own query has more than one part arrives whole (the Swift's loses what follows an "&").
    val whole = page.get(URI(relay.entry("/chat/1?a=1&b=2")).let { it.rawPath + "?" + it.rawQuery }, cookie = false)
    assertEquals("/chat/1?a=1&b=2", whole?.head?.get("Location"))
  }

  @Test
  fun theAnswerIsThePagesAtItsLocalAddress() {
    val upstairs = Upstairs()
    val origin = upstairs.own.origin
    upstairs.answer { request ->
      when (request.path) {
        "/in" -> Reply(302, listOf(header("Location", "$origin/chat/1?a=b")))
        "/out" -> Reply(302, listOf(header("Location", "http://umbrel.local:2000/app-auth?app=murmur")))
        "/near" -> Reply(302, listOf(header("Location", "${origin}0/x")))
        else -> Reply(200, listOf(
          header("Set-Cookie", "murmur_session=1.x; Path=/; Max-Age=60; Domain = umbrel.local; HttpOnly; Secure; Partitioned; SameSite=Lax"),
          header("Set-Cookie", "murmur_servers=env; Path=/"),
          header("Set-Cookie", "${Relay.COOKIE}=hijack; Path=/"),
          header("Set-Cookie", "MURMUR_APP=hijack; Path=/"),
          header("Set-Cookie", "__Host-UMBREL_APP_SESSION_HTTPS=gate; Path=/; Secure; HttpOnly"),
          header("Set-Cookie", "__host-lower=gate; Path=/"),
          header("Set-Cookie", "__Secure-token=t; Path=/; Secure"),
          header("Set-Cookie", "__secure-lower=t; Path=/"),
          header("Server-Timing", "murmur-kept"),
          header("Strict-Transport-Security", "max-age=1"), header("Connection", "keep-alive"), header("Keep-Alive", "timeout=5"),
        ), "ok")
      }
    }
    val relay = relay(to = upstairs)
    val page = Page(relay)

    assertEquals("http://${page.host}/chat/1?a=b", page.get("/in")?.head?.get("Location"))
    assertEquals("http://umbrel.local:2000/app-auth?app=murmur", page.get("/out")?.head?.get("Location"))
    // An address that only starts like Murmur's isn't taken for it. (Here, with Murmur on this computer, that's another
    // port of this device, so it isn't passed on at all: Loopback.)
    val near = page.get("/near")
    assertEquals(403, near?.status)
    assertNull(near?.head?.get("Location"))

    val answer = page.get("/")
    assertEquals(listOf("murmur_session=1.x; Path=/; Max-Age=60; HttpOnly; SameSite=Lax", "murmur_servers=env; Path=/"), answer?.head?.all("Set-Cookie"))
    assertNull(answer?.head?.get("Server-Timing"))
    assertNull(answer?.head?.get("Strict-Transport-Security"))
    assertNull(answer?.head?.get("Keep-Alive"))
    assertEquals("close", answer?.head?.get("Connection"))
    // Referer rewrite enforces a /?# boundary so lookalike origins are never rewritten.
    page.get("/check", listOf(header("Referer", "http://${page.host}.evil.example/x")))
    assertEquals("http://${page.host}.evil.example/x", upstairs.requests.lastOrNull()?.get("Referer"))
  }

  @Test
  fun noCookieGoesToMurmurButThePagesOwn() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, listOf(header("Set-Cookie", "__Host-UMBREL_APP_SESSION_HTTPS=gate; Path=/; Secure; HttpOnly")), "ok") }
    val page = Page(relay(to = upstairs))
    // A cookie only a secure page may hold never reaches the page, and the relay holds none of its own to send instead.
    assertEquals(emptyList(), page.open("/")?.head?.all("Set-Cookie"))
    page.get("/murmur/session")
    assertNull(upstairs.requests.last { it.path == "/murmur/session" }["Cookie"])
    page.get("/murmur/status", listOf(header("Cookie", "murmur_session=1.x")))
    assertEquals("murmur_session=1.x", upstairs.requests.last { it.path == "/murmur/status" }["Cookie"])
  }

  @Test
  fun anAnswerArrivesAsItIsWritten() {
    val upstairs = Upstairs()
    val sentAt = AtomicLong()
    upstairs.answerRaw { _, _, wire ->
      val head = HttpHead.response(200, "OK", listOf(header("Content-Type", "text/event-stream"), header("Transfer-Encoding", "chunked")))
      head.set("Connection", "close")
      wire.write(head.serialized + "5\r\nfirst\r\n".toByteArray())
      Thread.sleep(600)
      sentAt.set(System.nanoTime())
      wire.write("4\r\nlast\r\n0\r\n\r\n".toByteArray())
      // Murmur keeps the connection open here: the relay knows the answer is over from the answer itself.
    }
    val relay = relay(to = upstairs)
    var firstAt = 0L
    val body = ByteArrayOutputStream()
    Page(relay).connect().use { socket ->
      socket.soTimeout = 5_000
      socket.getOutputStream().write(Page(relay).head("GET", "/hermes/api/stream").serialized)
      val buffer = ByteArray(65536)
      while (true) {
        val count = socket.getInputStream().read(buffer)
        if (count < 0) break
        body.write(buffer, 0, count)
        val text = body.toByteArray().decodeToString()
        if (firstAt == 0L && text.contains("first") && !text.contains("last")) firstAt = System.nanoTime()
      }
    }
    val wholeAt = System.nanoTime()
    assertTrue(firstAt != 0L && firstAt < sentAt.get(), "the first piece arrives before the last is written")
    assertTrue(sentAt.get() < wholeAt, "the relay hangs up when the answer ends")
    assertTrue(body.toByteArray().decodeToString().endsWith("5\r\nfirst\r\n4\r\nlast\r\n0\r\n\r\n"))
  }

  @Test
  fun anUploadArrivesWhole() {
    val upstairs = Upstairs()
    upstairs.answerRaw { _, body, wire ->
      wire.write(Upstairs.response(200, emptyList(), body.size.toString().toByteArray()))
      wire.finish()
    }
    val page = Page(relay(to = upstairs))
    val photo = ByteArray(3_000_000) { (it * 31).toByte() }
    val answer = page.send(page.head("POST", "/hermes/api/upload", listOf(header("Content-Type", "application/octet-stream"), header("Origin", "http://${page.host}"))), photo, 15_000)
    assertEquals("3000000", answer?.text)
    assertContentEquals(photo, upstairs.bodies.last())
  }

  @Test
  fun tcpHalfCloseAfterRequestBodyStillReceivesResponse() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "received") }
    val page = Page(relay(to = upstairs))
    page.connect().use { socket ->
      socket.soTimeout = 5_000
      val head = page.head("POST", "/murmur/half", listOf(header("Origin", "http://${page.host}"), header("Content-Length", "4")))
      socket.getOutputStream().apply {
        write(head.serialized + "ab".toByteArray())
        flush()
        Thread.sleep(30)
        write("cd".toByteArray())
        flush()
      }
      // Half-close client output right after writing body; relay must forward FIN without aborting the response.
      socket.shutdownOutput()
      val raw = socket.getInputStream().readBytes().decodeToString()
      assertTrue(raw.startsWith("HTTP/1.1 200 ") && raw.endsWith("received"), raw)
    }
  }

  @Test
  fun askFailsOnPrematureEofAndSkips1xxAndRejectsBadTargets() {
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    val dial = Dialer { Dialed(SocketWire(Dial.socket(upstairs.upstream, it)), upstairs.own) }

    // Reject CRLF/whitespace in target.
    assertFailsWith<DialException> { Ask.send(dial, "GET", "/ok\r\nX-Inject: 1") }
    assertFailsWith<DialException> { Ask.send(dial, "GET", "/has space") }

    // Premature EOF on Content-Length fails.
    upstairs.answerRaw { _, _, wire ->
      wire.write("HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nshort".toByteArray())
      wire.finish()
    }
    assertFailsWith<DialException> { Ask.send(dial, "GET", "/trunc-len") }

    // Premature EOF on Transfer-Encoding: chunked fails.
    upstairs.answerRaw { _, _, wire ->
      wire.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n".toByteArray())
      wire.finish()
    }
    assertFailsWith<DialException> { Ask.send(dial, "GET", "/trunc-chunk") }

    // Informational 1xx responses are skipped before reading the final answer.
    upstairs.answerRaw { _, _, wire ->
      wire.write("HTTP/1.1 103 Early Hints\r\nLink: </a.js>; rel=preload\r\n\r\nHTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok".toByteArray())
      wire.finish()
    }
    val ok = Ask.send(dial, "GET", "/with-1xx")
    assertEquals(200, ok.status)
    assertEquals("ok", ok.text)
  }

  @Test
  fun malformedChunkedUpstreamResponseAbortsExchange() {
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    upstairs.answerRaw { _, _, wire ->
      wire.write("HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nWikiXX0\r\n\r\n".toByteArray())
      wire.finish()
    }
    val page = Page(relay(to = upstairs))
    val raw = page.sendRaw(page.head("GET", "/bad-chunk"))?.decodeToString()
    assertNotNull(raw)
    assertTrue(raw.startsWith("HTTP/1.1 200 "))
    // Malformed chunked payload is aborted before forwarding the bad chunk bytes.
    assertFalse(raw.contains("WikiXX"), raw)
  }

  @Test
  fun theLiveConnectionRunsBothWays() {
    val upstairs = Upstairs()
    val upgrade = AtomicLong()
    upstairs.answerRaw { request, _, wire ->
      if (request["Upgrade"] == "websocket" && request.lists("Connection", "upgrade")) upgrade.set(1)
      wire.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n".toByteArray())
      while (true) {
        val data = wire.read()
        if (data.isEmpty()) return@answerRaw wire.cancel()
        wire.write("echo:".toByteArray() + data)
      }
    }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    var said = false
    page.connect().use { socket ->
      socket.soTimeout = 5_000
      val output = socket.getOutputStream()
      output.write(page.head("GET", "/hermes/api/ws?hermes=env", listOf(header("Upgrade", "websocket"), header("Connection", "Upgrade"), header("Origin", "http://${page.host}"))).serialized)
      val buffer = ByteArrayOutputStream()
      val chunk = ByteArray(1024)
      var upgraded = false
      while (true) {
        val count = socket.getInputStream().read(chunk)
        if (count < 0) break
        buffer.write(chunk, 0, count)
        val text = buffer.toByteArray().decodeToString()
        if (!upgraded && text.contains("\r\n\r\n")) {
          upgraded = true
          assertTrue(text.startsWith("HTTP/1.1 101"))
          assertTrue(text.contains("Connection: Upgrade"))
          output.write("hello".toByteArray())
        }
        if (text.endsWith("echo:hello")) {
          said = true
          break
        }
      }
    }
    assertTrue(said, "what's said after the upgrade comes back")
    assertEquals(1, upgrade.get())
    assertEquals(upstairs.own.origin, upstairs.requests.lastOrNull()?.get("Origin"))
  }


  @Test
  fun aMurmurThatIsAwayIsNoAnswerAtAll() {
    val upstairs = Upstairs()
    val relay = relay(to = upstairs)
    upstairs.stop()
    val page = Page(relay)
    // As a browser sees a server that's down, so the page's own "out of reach" takes over (src/state/reach.ts).
    assertNull(page.get("/murmur/session"))
    // With nothing kept, a screen is the app's own page, and it knows why it's there.
    assertEquals(503, page.open("/chat/1")?.status)
    assertEquals("unreachable", page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json.string("reach"))
  }

  @Test
  fun aMurmurTheCarrierCantReachIsNoAnswerAtAllUntilItCanAgain() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    relay.direct.place(MURMUR_ID, null)
    assertEquals(503, page.open("/chat/1")?.status)
    assertTrue(upstairs.requests.isEmpty())

    relay.direct.place(MURMUR_ID, upstairs.upstream)
    assertEquals("ok", page.open("/chat/1")?.text)
    assertTrue(page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json.isNull("reach"))
  }

  // ── Grown apart ───────────────────────────────────────────────────────────

  private class Seen(val answer: Answer?, val state: kotlinx.serialization.json.JsonObject?, val call: Answer?)

  /** A screen from a Murmur that says the given versions, and what the app's own page then says about it. */
  private fun screen(saying: List<HttpHead.Header>): Seen {
    val upstairs = Upstairs()
    // (Held until the test is over: the app may be looked at for keeping after this returns.)
    teardown { upstairs.stop() }
    upstairs.answer { Reply(200, listOf(header("Content-Type", "text/html")) + saying, "<!doctype html>murmur") }
    val page = Page(relay(to = upstairs, shell = ownPage()))
    val answer = page.open("/chat/1")
    val state = page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json
    val call = page.get("/murmur/session")
    return Seen(answer, state, call)
  }

  @Test
  fun aMurmurNewerThanTheAppTakesIsShownAsTheAppsOwnPage() {
    val seen = screen(listOf(header("Murmur-App-Floor", "1.0.1"), header("Murmur-Version", "0.19.0")))
    assertEquals("<!doctype html>own", seen.answer?.text)
    assertEquals("app-too-old", seen.state.string("reach"))
    // Only a screen is stood in for: a call is Murmur's own answer.
    assertEquals("<!doctype html>murmur", seen.call?.text)
  }

  @Test
  fun aMurmurOlderThanTheAppNeedsIsShownAsTheAppsOwnPage() {
    val seen = screen(listOf(header("Murmur-App-Floor", "0.9.0"), header("Murmur-Version", "0.17.9")))
    assertEquals("<!doctype html>own", seen.answer?.text)
    assertEquals("murmur-too-old", seen.state.string("reach"))
  }

  @Test
  fun aMurmurAndAnAppThatStillGoTogetherAreShownAsTheyAre() {
    val seen = screen(listOf(header("Murmur-App-Floor", "1.0.0"), header("Murmur-Version", Relay.murmurFloor)))
    assertEquals("<!doctype html>murmur", seen.answer?.text)
    assertTrue(seen.state.isNull("reach"))
  }

  @Test
  fun aMurmurThatSaysNeitherIsTakenAsItIs() {
    val seen = screen(emptyList())
    assertEquals("<!doctype html>murmur", seen.answer?.text)
    assertTrue(seen.state.isNull("reach"))
  }

  @Test
  fun versionsAreComparedPartByPart() {
    assertTrue(Version.older("0.17.9", "0.18.0"))
    assertTrue(Version.older("0.18.1-beta.2", "0.18.2"))
    assertTrue(Version.older("0.18", "0.18.1"))
    assertFalse(Version.older("0.18.0", "0.18.0"))
    assertFalse(Version.older("0.18", "0.18.0"))
    assertFalse(Version.older("1.10.0", "1.9.0"))
    // One that isn't numbers, or isn't said at all, is never old, and never makes another old.
    assertFalse(Version.older("dev", "0.18.0"))
    assertFalse(Version.older(null, "0.18.0"))
    assertFalse(Version.older("0.1.0", "dev"))
    assertFalse(Version.older("0.1.0", null))
  }
}

class KeptTest : Quick() {
  private fun murmur(
    upstairs: Upstairs, version: String = "v1", pageTakesMs: Long = 0, saying: List<HttpHead.Header> = emptyList(), away: () -> Int? = { null },
  ) {
    upstairs.answer { request ->
      val status = away()
      if (status != null) return@answer Reply(status, body = "the proxy says no")
      when (request.path) {
        "/sw.js" -> Reply(200, listOf(header("Content-Type", "text/javascript")), "// worker\nconst SHELL = {\"version\":\"$version\",\"files\":[\"/assets/app-1.js\",\"/assets/only-$version.js\",\"/icon.svg\"]}\nrest()\n")
        "/assets/app-1.js", "/assets/only-$version.js" -> Reply(200, listOf(header("Content-Type", "text/javascript; charset=utf-8")), "app($version)")
        "/icon.svg" -> Reply(200, listOf(header("Content-Type", "image/svg+xml")), "<svg/>")
        "/murmur/session" -> Reply(200, listOf(header("Content-Type", "application/json")), "{\"required\":false,\"signedIn\":true}")
        else -> when {
          request.path.startsWith("/assets/") -> Reply(404)
          else -> {
            if (request.path != KeptStore.PAGE) Thread.sleep(pageTakesMs)
            Reply(200, listOf(header("Content-Type", "text/html; charset=utf-8")) + saying, "<!doctype html>$version")
          }
        }
      }
    }
  }

  @Test
  fun theAppIsKeptAndOpensWhenMurmurIsAway() {
    val upstairs = Upstairs()
    murmur(upstairs)
    val relay = relay(to = upstairs)
    val page = Page(relay)

    val fresh = page.open("/", listOf(header("Cookie", "UMBREL_APP_SESSION=gate")))
    assertEquals("<!doctype html>v1", fresh?.text)
    assertNull(fresh?.head?.get("Server-Timing"))
    eventually("the build is kept") { relay.kept?.version == "v1" }
    // Fetched with the cookies the page had, as whatever sits in front of Murmur wants them.
    assertEquals("UMBREL_APP_SESSION=gate", upstairs.requests.firstOrNull { it.path == "/assets/app-1.js" }?.get("Cookie"))

    val asked = upstairs.requests.size
    val file = page.get("/assets/app-1.js")
    assertEquals("app(v1)", file?.text)
    assertEquals("text/javascript; charset=utf-8", file?.head?.get("Content-Type"))
    assertEquals("public, max-age=31536000, immutable", file?.head?.get("Cache-Control"))
    assertEquals(asked, upstairs.requests.size, "a kept file isn't asked of Murmur again")

    upstairs.stop()
    val kept = page.open("/chat/1")
    assertEquals("<!doctype html>v1", kept?.text)
    assertEquals("murmur-kept", kept?.head?.get("Server-Timing"))
    assertEquals(200, page.get("/icon.svg")?.status)
    // Hermes and Murmur's own server are never answered from the device.
    assertNull(page.get("/murmur/session"))
    assertTrue(page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json.isNull("reach"))
  }

  @Test
  fun theKeptPageOpensWhenMurmurIsSlowOrSomethingInFrontSaysItsAway() {
    val upstairs = Upstairs()
    val status = java.util.concurrent.atomic.AtomicReference<Int?>(null)
    murmur(upstairs) { status.get() }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("the build is kept") { relay.kept?.version == "v1" }

    status.set(502)
    assertEquals("murmur-kept", page.open("/")?.head?.get("Server-Timing"))
    // A file that isn't the app's is Murmur's to answer, whatever it says.
    assertEquals(502, page.get("/murmur/session")?.status)

    upstairs.answerRaw { _, _, _ -> } // Picks up, and says nothing.
    val started = System.currentTimeMillis()
    assertEquals("murmur-kept", page.open("/")?.head?.get("Server-Timing"))
    assertTrue(System.currentTimeMillis() - started < 2_000)
  }

  @Test
  fun aNewBuildTakesTheOldOnesPlaceOnceItIsWhole() {
    val upstairs = Upstairs()
    murmur(upstairs)
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("v1 is kept") { relay.kept?.version == "v1" }

    murmur(upstairs, version = "v2")
    page.open("/")
    eventually("v2 is kept") { relay.kept?.version == "v2" }
    assertEquals("app(v2)", page.get("/assets/app-1.js")?.text)
  }

  /** The page on screen can be from the build that was just replaced, and ask for a part of it only now. */
  @Test
  fun theOldBuildStaysUntilThePageItMayHaveOpenedIsGone() {
    val upstairs = Upstairs()
    murmur(upstairs)
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("v1 is kept") { relay.kept?.version == "v1" }

    murmur(upstairs, version = "v2")
    page.open("/")
    eventually("v2 is kept") { relay.kept?.version == "v2" }
    assertEquals("app(v1)", page.get("/assets/only-v1.js")?.text)
    assertEquals("app(v2)", page.get("/assets/only-v2.js")?.text)

    page.open("/")
    eventually("v1 is gone") { page.get("/assets/only-v1.js")?.status == 404 }
    assertEquals("app(v2)", page.get("/assets/only-v2.js")?.text)
  }

  /** A Murmur whose page always comes too late, as over a slow connection: what's kept of it is one opening behind at most. */
  @Test
  fun theNewBuildIsKeptThoughMurmursOwnPageNeverOpens() {
    val upstairs = Upstairs()
    murmur(upstairs)
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("v1 is kept") { relay.kept?.version == "v1" }

    for ((version, before) in listOf("v2" to "v1", "v3" to "v2")) {
      murmur(upstairs, version, pageTakesMs = 1_000)
      val opened = page.open("/")
      assertEquals("<!doctype html>$before", opened?.text)
      assertEquals("murmur-kept", opened?.head?.get("Server-Timing"))
      Thread.sleep(200)
      assertEquals(before, relay.kept?.version, "nothing is fetched until Murmur answers")
      // The page goes on to ask for what it shows, and gets it once the connection is there.
      relay.connected(MURMUR_ID)
      assertEquals(200, page.get("/murmur/session")?.status)
      eventually("$version is kept") { relay.kept?.version == version }
      // Waiting longer for the page wouldn't have brought it.
      assertEquals(true, relay.server?.away)
    }
  }

  @Test
  fun aMurmurThatWouldHaveAnsweredInTimeIsGivenTheUsualWaitAgain() {
    Relay.patienceMs = 2_500
    val upstairs = Upstairs()
    murmur(upstairs)
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("v1 is kept") { relay.kept?.version == "v1" }
    // Out of reach once, as on the way through a tunnel.
    relay.direct.place(MURMUR_ID, null)
    assertEquals("murmur-kept", page.open("/")?.head?.get("Server-Timing"))
    assertEquals(true, relay.server?.away)

    relay.direct.place(MURMUR_ID, upstairs.upstream)
    murmur(upstairs, version = "v2", pageTakesMs = 1_500)
    val started = System.currentTimeMillis()
    assertEquals("<!doctype html>v1", page.open("/")?.text)
    assertTrue(System.currentTimeMillis() - started < 1_500, "it was away the last time, so it isn't waited for as long")
    relay.connected(MURMUR_ID)
    assertEquals(200, page.get("/murmur/session")?.status)
    assertNull(relay.server?.away)
    assertEquals("<!doctype html>v2", page.open("/")?.text)
  }

  @Test
  fun aBuildThisAppIsTooOldForIsNotKept() {
    val upstairs = Upstairs()
    murmur(upstairs)
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("v1 is kept") { relay.kept?.version == "v1" }

    murmur(upstairs, version = "v2", saying = listOf(header("Murmur-App-Floor", "1.1")))
    val asked = upstairs.requests.size
    page.open("/")
    eventually("v2's page is looked at") { upstairs.requests.drop(asked).any { it.path == KeptStore.PAGE } }
    Thread.sleep(200)
    assertEquals("v1", relay.kept?.version)
  }

  @Test
  fun aKeepThatWasInterruptedKeepsEverythingOnceItsWhole() {
    val upstairs = Upstairs()
    // More files than one batch, so the first batch is stored before the second is cut off.
    val files = (1..8).map { "/assets/part-$it.js" }
    val broken = java.util.concurrent.atomic.AtomicBoolean(true)
    upstairs.answer { request ->
      when {
        request.path == "/sw.js" -> Reply(200, body = "const SHELL = {\"version\":\"v1\",\"files\":[${files.joinToString(",") { "\"$it\"" }}]}\n")
        // Something in front of Murmur takes over halfway: the keep stops there.
        request.path == files.last() && broken.get() -> Reply(302, listOf(header("Location", "http://umbrel.local/app-auth")))
        request.path in files -> Reply(200, listOf(header("Content-Type", "text/javascript")), "part(${request.path})")
        else -> Reply(200, listOf(header("Content-Type", "text/html; charset=utf-8")), "<!doctype html>v1")
      }
    }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("the keep stopped at the last file") { upstairs.requests.any { it.path == files.last() } }
    Thread.sleep(200)
    assertNull(relay.kept?.version)

    broken.set(false)
    page.open("/")
    eventually("the build is kept") { relay.kept?.version == "v1" }
    // The second try fetched only what was missing.
    assertEquals(1, upstairs.requests.count { it.path == files.first() })

    upstairs.stop()
    for (file in files) {
      val answer = page.get(file)
      assertEquals("part($file)", answer?.text, "$file is served from the device")
      assertEquals("text/javascript", answer?.head?.get("Content-Type"))
    }
  }

  @Test
  fun aSignInPageInAFilesPlaceIsNotKept() {
    val upstairs = Upstairs()
    upstairs.answer { request ->
      when (request.path) {
        "/sw.js" -> Reply(200, body = "const SHELL = {\"version\":\"v1\",\"files\":[\"/assets/app-1.js\"]}\n")
        "/assets/app-1.js" -> Reply(302, listOf(header("Location", "http://umbrel.local/app-auth")))
        else -> Reply(200, listOf(header("Content-Type", "text/html")), "page")
      }
    }
    val relay = relay(to = upstairs)
    Page(relay).open("/")
    eventually("the file was asked for") { upstairs.requests.any { it.path == "/assets/app-1.js" } }
    Thread.sleep(200)
    assertNull(relay.kept?.version)
  }

  @Test
  fun forgettingAMurmurLetsItsAppGo() {
    val upstairs = Upstairs()
    murmur(upstairs)
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("the build is kept") { relay.kept?.version == "v1" }

    assertEquals(200, page.post("/__app/api/forget", json())?.status)
    assertNull(relay.server)
    val screen = page.open("/chat/1")
    assertEquals(302, screen?.status)
    assertEquals("/__app/", screen?.head?.get("Location"))
  }

  private fun gzip(bytes: ByteArray): ByteArray {
    val out = ByteArrayOutputStream()
    GZIPOutputStream(out).use { it.write(bytes) }
    return out.toByteArray()
  }

  @Test
  fun unpackingChecksTheEndAndBoundsWhatComesOut() {
    val bytes = ByteArray(128 * 1024) { 42 }
    val packed = gzip(bytes)
    assertContentEquals(bytes, Keeper.unpack(packed, bytes.size))
    assertNull(Keeper.unpack(packed, bytes.size - 1))
    assertNull(Keeper.unpack(packed.copyOf(packed.size - 1)))
    packed[packed.size - 8]++
    assertNull(Keeper.unpack(packed))
  }

  @Test
  fun theNewBuildUsesVerifiedBytesAndKeepsTheOldOneUntilItIsWhole() {
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    val relay = relay(to = upstairs)
    val store = relay.kept!!
    val dial = relay.dial(relay.server!!)!!
    val js = "/app.js"
    val icon = "/icon.png"
    val page = KeptStore.PAGE
    fun keep(version: String, script: String, interrupt: Boolean = false): List<HttpHead> {
      val from = upstairs.requests.size
      val files = mapOf(js to script, icon to "picture", page to "<html>$version")
      val entries = files.map { (path, data) -> """{"path":"$path","sha256":"${KeptStore.sha256(data.toByteArray())}"}""" }
      val manifest = """{"version":"$version","files":[${entries.joinToString(",")}]}"""
      upstairs.answerRaw { request, _, wire ->
        val path = request.path
        val type = when (path) {
          page -> "text/html"
          js -> "text/javascript"
          icon -> "image/png"
          else -> "application/json"
        }
        val data = (files[path] ?: manifest).toByteArray()
        val headers = mutableListOf(header("Content-Type", type))
        if (path == js) headers.add(header("Content-Encoding", "gzip"))
        wire.write(Upstairs.response(if (path == page && interrupt) 503 else 200, headers, if (path == js) gzip(data) else data))
        wire.finish()
      }
      Keeper(relay.pool).keep(dial, null, store)
      return upstairs.requests.drop(from)
    }
    val first = keep("a", "one")
    assertEquals("gzip", first.single { it.path == js }["Accept-Encoding"])
    assertEquals("gzip", first.single { it.path == page }["Accept-Encoding"])
    assertEquals("identity", first.single { it.path == icon }["Accept-Encoding"])
    assertEquals("one", store.file(js)?.data?.decodeToString())
    assertEquals(listOf("/murmur/shell.json", page), keep("b", "one").map { it.path })
    assertEquals("b", store.version)
    assertEquals("text/javascript", store.file(js)?.type)
    assertEquals(listOf("/murmur/shell.json", js, page), keep("c", "two", true).map { it.path })
    assertEquals("b", store.version)
    assertEquals("<html>b", store.page?.data?.decodeToString())
    store.store(js, "wrong".toByteArray(), "c")
    assertEquals(listOf("/murmur/shell.json", js, page), keep("c", "two").map { it.path })
    assertEquals("two", store.file(js)?.data?.decodeToString())
    store.store(icon, "wrong".toByteArray(), "c")
    assertEquals(listOf("/murmur/shell.json", icon, page), keep("d", "two").map { it.path })
    assertEquals("picture", store.file(icon)?.data?.decodeToString())
  }

  @Test
  fun shellJsonVerifiesSha256AndRejectsMismatch() {
    val js = "console.log('verified')"
    val html = "<!doctype html>verified"
    val jsHash = KeptStore.sha256(js.toByteArray())
    val htmlHash = KeptStore.sha256(html.toByteArray())
    val tampered = java.util.concurrent.atomic.AtomicBoolean(true)
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    upstairs.answer { request ->
      when (request.path) {
        "/murmur/shell.json" -> Reply(
          200,
          listOf(header("Content-Type", "application/json")),
          """{"version":"s1","files":[{"path":"/assets/app.js","sha256":"$jsHash"},{"path":"/index.html","sha256":"$htmlHash"}]}""",
        )
        "/assets/app.js" -> Reply(200, listOf(header("Content-Type", "text/javascript")), if (tampered.get()) "console.log('evil')" else js)
        else -> Reply(200, listOf(header("Content-Type", "text/html; charset=utf-8")), html)
      }
    }
    val relay = relay(to = upstairs)
    val page = Page(relay)

    // Tampered asset fails SHA-256 verification and is never kept.
    page.open("/")
    eventually("tampered asset was fetched") { upstairs.requests.any { it.path == "/assets/app.js" } }
    Thread.sleep(200)
    assertNull(relay.kept?.version)

    // Matching digests succeed and keep the build.
    tampered.set(false)
    page.open("/")
    eventually("verified shell.json build is kept") { relay.kept?.version == "s1" }
    upstairs.stop()
    assertEquals(js, page.get("/assets/app.js")?.text)
    assertEquals(html, page.open("/chat/1")?.text)
  }

  @Test
  fun forgottenStoreCannotBeResurrectedByStoreOrFinish() {
    val dir = folder()
    val store = KeptStore(dir)
    val build = Build("v1", listOf("/assets/app.js"))
    store.forget()
    assertTrue(store.isForgotten)
    assertFalse(store.store("/assets/app.js", "js".toByteArray(), "v1"))
    store.note(mapOf("/assets/app.js" to "text/javascript"), "v1")
    assertFalse(store.finish(build, mapOf("/assets/app.js" to "text/javascript", KeptStore.PAGE to "text/html")))
    assertNull(store.version)
    assertFalse(dir.exists())
  }
}

class ShellTest : Quick() {
  private fun shell(): File = ownPage()

  @Test
  fun theAppsOwnPageAndItsFiles() {
    val relay = relay(shell = shell())
    val page = Page(relay)
    assertEquals("/__app/", page.open("/")?.head?.get("Location"))
    assertEquals("<!doctype html>own", page.open("/__app/")?.text)
    val file = page.get("/__app/assets/own-1.js")
    assertEquals("text/javascript; charset=utf-8", file?.head?.get("Content-Type"))
    assertEquals("public, max-age=31536000, immutable", file?.head?.get("Cache-Control"))
    assertEquals(404, page.get("/__app/assets/none.js")?.status)
    assertEquals(404, page.get("/__app/assets/..%2F..%2Findex.html")?.status)
    val state = page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json
    assertTrue(state.isNull("murmur"))
    assertEquals(0, (state?.get("murmurs") as? kotlinx.serialization.json.JsonArray)?.size)
    assertTrue(state.isNull("reach"))
    assertEquals("phone", state.obj("app").string("device"))
  }

  /** New here: the app's own page in a folder gives nothing outside it, by any path or link. */
  @Test
  fun aFolderShellGivesNothingOutsideIt() {
    val root = shell()
    val outside = File(root.parentFile, "outside-${root.name}.txt").apply { writeText("secret") }
    teardown { outside.delete() }
    Files.createSymbolicLink(File(root, "link.txt").toPath(), outside.toPath())
    val shell = DirectoryShell(root)
    assertEquals("<!doctype html>own", shell.open("/index.html")?.decodeToString())
    assertNull(shell.open("/../${outside.name}"))
    assertNull(shell.open("/assets/../../${outside.name}"))
    assertNull(shell.open("/link.txt"))
    assertNull(shell.open("/assets"))
    assertNull(shell.open(outside.absolutePath))
    // And the relay never hands it such a path.
    val page = Page(relay(shell = root))
    assertEquals(404, page.get("/__app/assets/%2E%2E/%2E%2E/${outside.name}")?.status)
    assertEquals(404, page.get("/__app/link.txt")?.status)
  }
}

// ── New here ────────────────────────────────────────────────────────────────

/** The app's own calls (`Relay.own`). */
class OwnTest : Quick() {
  @Test
  fun aCallTheAppTakesIsTheAppsAndOneItDoesntIsNotFound() {
    val relay = relay()
    val asked = Collections.synchronizedList(ArrayList<String>())
    relay.own = { call ->
      asked.add(call.name)
      when (call.name) {
        "share/file one" -> {
          val body = ByteArrayOutputStream()
          if (call.body(1024, body)) {
            call.respond(buildJsonObject {
              put("method", call.method)
              put("type", call.header("content-type"))
              put("size", body.size())
              put("text", body.toByteArray().decodeToString())
              putJsonArray("query") { for ((name, value) in call.query) add(JsonPrimitive("$name=$value")) }
            })
          }
          true
        }
        "teapot" -> {
          call.respond(418, "I'm a teapot")
          true
        }
        "broken" -> throw IllegalStateException("the app's own mistake")
        else -> false
      }
    }
    val page = Page(relay)

    val ownApi = listOf(header("Sec-Fetch-Site", "same-origin"))
    val shared = page.send(page.head("POST", "/__app/api/share/file%20one?to=a%20b&x", listOf(header("Content-Type", "text/plain"), header("Origin", "http://${page.host}"))), "hello".toByteArray())
    assertEquals(200, shared?.status)
    val json = shared?.json
    assertEquals("POST", json.string("method"))
    assertEquals("text/plain", json.string("type"))
    assertEquals("hello", json.string("text"))
    assertEquals("[\"to=a b\",\"x=\"]", json?.get("query").toString())

    assertEquals(418, page.get("/__app/api/teapot", ownApi)?.status)
    assertEquals(500, page.get("/__app/api/broken", ownApi)?.status)
    assertEquals(404, page.get("/__app/api/nothing", ownApi)?.status)
    // The relay's own calls are the relay's: the app isn't asked for them.
    assertEquals(200, page.get("/__app/api/state", ownApi)?.status)
    assertTrue("state" !in asked)
    // A body longer than the app takes, and one that says no length.
    val long = page.send(page.head("POST", "/__app/api/share/file%20one", listOf(header("Origin", "http://${page.host}"))), ByteArray(2048))
    assertEquals(413, long?.status)
    val unsized = page.sendRaw(page.head("POST", "/__app/api/share/file%20one", listOf(header("Transfer-Encoding", "chunked"), header("Origin", "http://${page.host}"))), "5\r\nhello\r\n0\r\n\r\n".toByteArray())
    assertTrue(unsized?.decodeToString()?.startsWith("HTTP/1.1 400 ") == true)
  }

  @Test
  fun theAppsCallsAreForTheAppsOwnWebViewAlone() {
    val relay = relay()
    val asked = AtomicInteger()
    relay.own = {
      asked.incrementAndGet()
      it.respond(json("ok" to "yes"))
      true
    }
    val page = Page(relay)
    assertEquals(403, page.get("/__app/api/share", cookie = false)?.status)
    assertEquals(403, page.send(page.head("GET", "/__app/api/share", host = "evil.example:${relay.port}"))?.status)
    assertEquals(0, asked.get())
    assertEquals(200, page.get("/__app/api/share", listOf(header("Sec-Fetch-Site", "same-origin")))?.status)
    assertEquals(1, asked.get())
  }
}

/** Listening on this device alone. */
class ListenerTest : Quick() {
  @Test
  fun itListensOnLoopbackAloneAndStartsAgainAfterAStop() {
    val relay = relay()
    val at = assertNotNull(relay.listeningAt)
    assertEquals("127.0.0.1", at.address.hostAddress)
    assertTrue(relay.port in Relay.PORT..Relay.PORT + 4)
    // Something else here already has the port: the next one is taken.
    val second = relay()
    assertTrue(second.port != relay.port && second.port in Relay.PORT..Relay.PORT + 4)

    // Not reachable at this computer's other addresses, by anyone on the network.
    val other = NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }
      .flatMap { it.inetAddresses.toList() }.firstOrNull { it is Inet4Address }
    assumeTrue(other != null, "no address but loopback here")
    assertFailsWith<IOException> { Socket().use { it.connect(InetSocketAddress(other, relay.port), 1_000) } }

    relay.stop()
    // Linux gives the port up a moment later, once the thread that waited there has woken.
    eventually("nothing listens there") { runCatching { Socket(LOCALHOST, relay.port).close() }.exceptionOrNull() is ConnectException }
    relay.start()
    assertEquals(200, Page(relay).get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.status)
  }
}

/** Exactly one answer starts down, whatever comes first. */
class RaceTest : Quick() {
  @Test
  fun anAnswerThatArrivesAsPatienceRunsOutIsOneAnswerNeverTwo() {
    val upstairs = Upstairs()
    val keeping = java.util.concurrent.atomic.AtomicBoolean(true)
    upstairs.answer { request ->
      when (request.path) {
        "/sw.js" -> Reply(200, listOf(header("Content-Type", "text/javascript")), "const SHELL = {\"version\":\"v1\",\"files\":[\"/assets/app-1.js\"]}\n")
        "/assets/app-1.js" -> Reply(200, listOf(header("Content-Type", "text/javascript")), "app()")
        else -> {
          // Just about when the kept page's turn comes, one way or the other.
          if (!keeping.get()) Thread.sleep(Random.nextLong(60, 140))
          Reply(200, listOf(header("Content-Type", "text/html; charset=utf-8")), if (keeping.get()) "<!doctype html>kept" else "<!doctype html>fresh, and longer than the kept one")
        }
      }
    }
    val relay = relay(to = upstairs)
    val page = Page(relay)
    page.open("/")
    eventually("the build is kept") { relay.kept?.version == "v1" }
    keeping.set(false)
    Relay.patienceMs = 100

    val kept = AtomicInteger()
    val fresh = AtomicInteger()
    val problems = Collections.synchronizedList(ArrayList<String>())
    val pool = Executors.newFixedThreadPool(4)
    repeat(200) { index ->
      pool.execute {
        val started = System.currentTimeMillis()
        val raw = page.sendRaw(page.head("GET", "/chat/$index", listOf(header("Sec-Fetch-Mode", "navigate"), header("Accept", "text/html"))), timeoutMs = 5_000)
        if (raw == null) return@execute problems.add("$index: no answer, or the relay never hung up").let { }
        val parsed = HttpHead.parse(raw) as? HttpHead.Parsed.Head ?: return@execute problems.add("$index: not an answer").let { }
        val length = parsed.head["Content-Length"]?.toIntOrNull()
        val body = parsed.rest.decodeToString()
        // A second answer would follow the first: the bytes after the head are exactly the one body.
        if (length != parsed.rest.size) problems.add("$index: ${parsed.rest.size} bytes after a head that said $length")
        when {
          body == "<!doctype html>kept" && parsed.head["Server-Timing"] == "murmur-kept" -> kept.incrementAndGet()
          body == "<!doctype html>fresh, and longer than the kept one" && parsed.head["Server-Timing"] == null -> fresh.incrementAndGet()
          else -> problems.add("$index: $body")
        }
        if (System.currentTimeMillis() - started > 3_000) problems.add("$index: took ${System.currentTimeMillis() - started} ms")
      }
    }
    pool.shutdown()
    assertTrue(pool.awaitTermination(120, TimeUnit.SECONDS))
    assertEquals(emptyList(), problems.toList())
    assertEquals(200, kept.get() + fresh.get())
    // Both ways won some of the time, so the race was really run.
    assertTrue(kept.get() > 0 && fresh.get() > 0, "kept ${kept.get()}, fresh ${fresh.get()}")
  }
}

class AdmissionTest : Quick() {
  @Test
  fun theFirstRequestWithTheCookieDecidesOnceAndForAll() {
    val told = mutableListOf<Boolean>()
    val strict = Admission { told.add(it) }
    assertEquals(Admission.Mode.UNDECIDED, strict.mode)
    // Before it's decided, anyone may knock: the cookie still decides who's let in.
    assertTrue(strict.stranger(ours = false, isReturn = false))
    assertTrue(strict.cookie(ours = true))
    assertEquals(Admission.Mode.STRICT, strict.mode)
    assertFalse(strict.cookie(ours = false))
    assertFalse(strict.stranger(ours = false, isReturn = false))
    assertTrue(strict.stranger(ours = false, isReturn = true))
    assertTrue(strict.stranger(ours = true, isReturn = false))
    assertTrue(strict.cookie(ours = true))
    assertEquals(listOf(true), told)

    told.clear()
    val off = Admission { told.add(it) }
    assertTrue(off.cookie(ours = false))
    assertEquals(Admission.Mode.OFF, off.mode)
    assertTrue(off.cookie(ours = false))
    assertTrue(off.cookie(ours = true))
    assertTrue(off.stranger(ours = false, isReturn = false))
    assertEquals(listOf(false), told)

    // Whatever the one told does, the decision stands.
    val throwing = Admission { error("no") }
    assertTrue(throwing.cookie(ours = true))
    assertEquals(Admission.Mode.STRICT, throwing.mode)
  }

  @Test
  fun inStrictModeAConnectionFromElsewhereGetsNothingEvenWithTheCookie() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    val ours = java.util.concurrent.atomic.AtomicBoolean(true)
    val asked = AtomicInteger()
    relay.admits = { asked.incrementAndGet(); ours.get() }
    val told = Collections.synchronizedList(ArrayList<Boolean>())
    relay.onAdmission = { told.add(it) }
    val page = Page(relay)

    // The app's own first request decides it.
    assertEquals(200, page.get("/murmur/session")?.status)
    assertEquals(listOf(true), told.toList())
    assertEquals(1, upstairs.requests.size)

    // From another process, with the right cookie: the connection is let go without a word.
    ours.set(false)
    assertContentEquals(EMPTY, page.sendRaw(page.head("GET", "/murmur/session")))
    assertContentEquals(EMPTY, page.sendRaw(page.head("POST", "/murmur/login", listOf(header("Origin", "http://${page.host}"))), "{}".toByteArray()))
    assertContentEquals(EMPTY, page.sendRaw(page.head("GET", "/__app/api/state")))
    assertContentEquals(EMPTY, page.sendRaw(page.head("GET", "/__app/enter?key=${relay.secret}&to=/", cookie = false)))
    assertEquals(1, upstairs.requests.size)
    // A sign-in coming back from the person's browser still arrives, as its address and nothing more.
    assertEquals(200, page.get("/hermes/api/mcp/oauth/callback/notion?code=1", cookie = false)?.status)
    assertEquals(2, upstairs.requests.size)
    // Asking that way with the cookie is refused all the same.
    assertContentEquals(EMPTY, page.sendRaw(page.head("GET", "/hermes/api/mcp/oauth/callback/notion?code=2")))
    assertEquals(2, upstairs.requests.size)

    // A check that throws is "not this process".
    relay.admits = { error("can't tell") }
    assertContentEquals(EMPTY, page.sendRaw(page.head("GET", "/murmur/session")))
    // And this process is served as ever.
    relay.admits = { true }
    assertEquals(200, page.get("/murmur/session")?.status)
    assertEquals(3, upstairs.requests.size)
    assertEquals(listOf(true), told.toList())
    // Exactly the 6 requests carrying the launch cookie or /__app/enter secret invoked `admits`; the cookie-less return did not.
    assertEquals(6, asked.get())
  }

  @Test
  fun unauthenticatedRequestsNeverInvokeAdmits() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    val asked = AtomicInteger()
    relay.admits = { asked.incrementAndGet(); true }
    val page = Page(relay)

    assertEquals(403, page.get("/murmur/session", cookie = false)?.status)
    assertEquals(403, page.get("/murmur/session", listOf(header("Cookie", "${Relay.COOKIE}=wrong")), cookie = false)?.status)
    assertEquals(403, page.get("/__app/enter?key=wrong&to=/", cookie = false)?.status)
    assertEquals(200, page.get("/hermes/api/mcp/oauth/callback/notion?code=1", cookie = false)?.status)
    assertEquals(0, asked.get())

    // Only a request carrying the valid cookie invokes `admits`.
    assertEquals(200, page.get("/murmur/session")?.status)
    assertEquals(1, asked.get())
  }

  @Test
  fun aWebViewInAnotherProcessTurnsTheCheckOffForTheLaunch() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    relay.admits = { false }
    val told = Collections.synchronizedList(ArrayList<Boolean>())
    relay.onAdmission = { told.add(it) }
    val page = Page(relay)
    // Without the cookie, before anything's decided: the cookie gate, as ever.
    assertEquals(403, page.get("/murmur/session", cookie = false)?.status)
    assertTrue(told.isEmpty())
    // The first request with it comes from elsewhere: the cookie alone decides from now on.
    assertEquals(200, page.get("/murmur/session")?.status)
    assertEquals(200, page.get("/murmur/session")?.status)
    assertEquals(403, page.get("/murmur/session", cookie = false)?.status)
    assertEquals(listOf(false), told.toList())
  }
}
