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
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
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
      Relay.patienceMs = 3_000
      Relay.keepAfterMs = 2_000
      Keeper.pauseMs = 30_000
    }
  }
}

class RelayTest : Quick() {
  @Test
  fun murmurSeesWhatABrowserAtItsOwnAddressWouldSend() {
    val upstairs = Upstairs()
    upstairs.answer { Reply(200, body = "ok") }
    val relay = relay(to = upstairs)
    relay.adopt(mapOf("UMBREL_APP_SESSION" to "gate"))
    val page = Page(relay)

    val answer = page.send(page.head("POST", "/murmur/login?x=1", listOf(
      header("Origin", "http://${page.host}"), header("Referer", "http://${page.host}/settings"),
      header("Cookie", "murmur_session=1.x"), header("Connection", "keep-alive"), header("X-Murmur-Hermes", "env"),
    )), "{}".toByteArray())
    assertEquals(200, answer?.status)

    val seen = assertNotNull(upstairs.requests.lastOrNull())
    assertEquals("POST /murmur/login?x=1 HTTP/1.1", seen.startLine)
    assertEquals(upstairs.upstream.authority, seen["Host"])
    assertEquals(upstairs.upstream.origin, seen["Origin"])
    assertEquals(upstairs.upstream.origin + "/settings", seen["Referer"])
    // The page's own cookies, then the sign-in kept for it. Never the app's own.
    assertEquals("murmur_session=1.x; UMBREL_APP_SESSION=gate", seen["Cookie"])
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

    // Where an app's sign-in comes back, in another browser: let through, as Murmur's own server lets it.
    val back = page.get("/hermes/api/mcp/oauth/callback/notion?code=1&state=2", cookie = false)
    assertEquals(200, back?.status)
    assertEquals("/hermes/api/mcp/oauth/callback/notion", upstairs.requests.lastOrNull()?.path)
    val asked = upstairs.requests.size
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
    assertTrue(upstairs.requests.isEmpty())
    assertNotNull(relay.server)

    // Murmur's own page, as a web view sends it, and as one too old to say.
    val own = page.send(page.head("POST", "/murmur/login", listOf(header("Origin", "http://${page.host}"), header("Sec-Fetch-Site", "same-origin"))), "{}".toByteArray())
    assertEquals(200, own?.status)
    val plain = page.send(page.head("POST", "/murmur/login", listOf(header("Origin", "http://${page.host}"))), "{}".toByteArray())
    assertEquals(200, plain?.status)
    assertEquals(200, page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.status)
    // The window's own navigation to one of them, and a fetch with no headers at all (the app's own download).
    assertEquals(200, page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "none")))?.status)
    assertEquals(200, page.get("/__app/api/state")?.status)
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
    val origin = upstairs.upstream.origin
    upstairs.answer { request ->
      when (request.path) {
        "/elsewhere" -> Reply(302, listOf(header("Location", "http://127.0.0.1:9999/a.png")))
        "/sideways" -> Reply(302, listOf(header("Location", "//localhost:9999/")))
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
    val origin = upstairs.upstream.origin
    upstairs.answer { request ->
      when (request.path) {
        "/in" -> Reply(302, listOf(header("Location", "$origin/chat/1?a=b")))
        "/out" -> Reply(302, listOf(header("Location", "http://umbrel.local:2000/app-auth?app=murmur")))
        "/near" -> Reply(302, listOf(header("Location", "${origin}0/x")))
        else -> Reply(200, listOf(
          header("Set-Cookie", "murmur_session=1.x; Path=/; Max-Age=60; Domain=umbrel.local; HttpOnly; Secure; SameSite=Lax"),
          header("Set-Cookie", "murmur_servers=env; Path=/"),
          header("Set-Cookie", "__Host-UMBREL_APP_SESSION_HTTPS=gate; Path=/; Secure; HttpOnly"),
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
    assertNull(answer?.head?.get("Strict-Transport-Security"))
    assertNull(answer?.head?.get("Keep-Alive"))
    assertEquals("close", answer?.head?.get("Connection"))
    // A cookie only a secure page may hold is held by the relay, and goes back to Murmur with every request.
    assertEquals(mapOf("__Host-UMBREL_APP_SESSION_HTTPS" to "gate"), relay.server?.cookies)
    page.get("/again")
    assertEquals("__Host-UMBREL_APP_SESSION_HTTPS=gate", upstairs.requests.lastOrNull()?.get("Cookie"))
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
    val answer = page.send(page.head("POST", "/hermes/api/upload", listOf(header("Content-Type", "application/octet-stream"))), photo, 15_000)
    assertEquals("3000000", answer?.text)
    assertContentEquals(photo, upstairs.bodies.last())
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
    assertEquals(upstairs.upstream.origin, upstairs.requests.lastOrNull()?.get("Origin"))
  }

  @Test
  fun aCallSentToASignInSaysTheSessionRanOutOnce() {
    val upstairs = Upstairs()
    upstairs.answer { request ->
      if (request.path == "/murmur/back") Reply(302, listOf(header("Location", "/chat/1")))
      else Reply(302, listOf(header("Location", "http://umbrel.local:2000/app-auth?app=murmur")))
    }
    val relay = relay(to = upstairs)
    val said = AtomicInteger()
    relay.onSignedOut = { said.incrementAndGet() }
    val page = Page(relay)
    // A screen being sent to sign in is the sign-in itself, and a redirect within Murmur is just Murmur.
    page.open("/")
    page.get("/murmur/back")
    Thread.sleep(100)
    assertEquals(0, said.get())
    page.get("/murmur/session")
    page.get("/hermes/api/status")
    eventually("the app hears of it") { said.get() == 1 }
    Thread.sleep(100)
    assertEquals(1, said.get())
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
    assertEquals("unreachable", page.get("/__app/api/state")?.json.string("reach"))
  }
}

class KeptTest : Quick() {
  private fun murmur(upstairs: Upstairs, version: String = "v1", away: () -> Int? = { null }) {
    upstairs.answer { request ->
      val status = away()
      if (status != null) return@answer Reply(status, body = "the proxy says no")
      when (request.path) {
        "/sw.js" -> Reply(200, listOf(header("Content-Type", "text/javascript")), "// worker\nconst SHELL = {\"version\":\"$version\",\"files\":[\"/assets/app-1.js\",\"/icon.svg\"]}\nrest()\n")
        "/assets/app-1.js" -> Reply(200, listOf(header("Content-Type", "text/javascript; charset=utf-8")), "app($version)")
        "/icon.svg" -> Reply(200, listOf(header("Content-Type", "image/svg+xml")), "<svg/>")
        "/murmur/session" -> Reply(200, listOf(header("Content-Type", "application/json")), "{\"required\":false,\"signedIn\":true}")
        else -> Reply(200, listOf(header("Content-Type", "text/html; charset=utf-8")), "<!doctype html>$version")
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
    assertTrue(page.get("/__app/api/state")?.json.isNull("reach"))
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
}

class ShellTest : Quick() {
  private fun shell(): File {
    val folder = folder()
    File(folder, "assets").mkdirs()
    File(folder, "index.html").writeText("<!doctype html>own")
    File(folder, "assets/own-1.js").writeText("own()")
    return folder
  }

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
    val state = page.get("/__app/api/state")?.json
    assertTrue(state.isNull("server"))
    assertEquals("phone", state.obj("app").string("device"))
  }

  @Test
  fun connectingToAMurmurByItsAddress() {
    val upstairs = Upstairs()
    upstairs.answer { request ->
      if (request.path == "/murmur/session") Reply(200, listOf(header("Content-Type", "application/json; charset=utf-8")), "{\"required\":true,\"signedIn\":false}")
      else Reply(404)
    }
    val relay = relay(shell = shell())
    val changed = CountDownLatch(1)
    relay.onServerChange = { server -> if (server != null) changed.countDown() }
    val page = Page(relay)

    val found = page.post("/__app/api/probe", json("address" to "127.0.0.1:${upstairs.port}"))?.json.obj("found")
    assertEquals(upstairs.upstream.origin, found.string("origin"))
    assertEquals("network", found.string("where"))
    assertEquals(true, found.boolean("signIn"))
    assertNull(relay.server, "looking isn't choosing")

    val nonsense = page.post("/__app/api/probe", json("address" to "my umbrel"))
    assertEquals(422, nonsense?.status)
    assertEquals("invalid", nonsense?.json.string("error"))

    assertEquals(true, page.post("/__app/api/connect", json("origin" to upstairs.upstream.origin))?.json.boolean("ok"))
    assertEquals(upstairs.upstream, relay.server?.upstream)
    assertTrue(changed.await(2, TimeUnit.SECONDS), "the app hears of it")
    assertEquals(upstairs.upstream.origin, page.get("/__app/api/state")?.json.obj("server").string("origin"))

    // It's remembered: a relay started on the same storage opens the same Murmur.
    assertNotNull(relay.server)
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

class ProbeTest : Harness() {
  @Test
  fun tellsAMurmurFromWhatIsNot() {
    noUmbrelHere()
    val upstairs = Upstairs()
    val look = { Probe.look(upstairs.upstream, 2_000) }

    upstairs.answer { Reply(200, listOf(header("Content-Type", "application/json")), "{\"required\":false,\"signedIn\":true}") }
    assertEquals(Probe.Result.Murmur(Found(upstairs.upstream, Where.NETWORK, false)), look())

    // On an Umbrel, umbrelOS answers first, and lets Murmur's manifest through.
    upstairs.answer { request ->
      if (request.path == "/manifest.webmanifest") Reply(200, listOf(header("Content-Type", "application/manifest+json")), "{\"name\":\"Murmur\"}")
      else Reply(302, listOf(header("Location", "http://umbrel.local/app-auth?origin=host&app=murmur&path=%2Fmurmur%2Fsession")))
    }
    assertEquals(Probe.Result.Murmur(Found(upstairs.upstream, Where.UMBREL, true)), look())

    // Another app on the Umbrel, behind the same sign-in.
    upstairs.answer { request ->
      if (request.path == "/manifest.webmanifest") Reply(200, body = "{\"name\":\"Photos\"}")
      else Reply(302, listOf(header("Location", "http://umbrel.local/app-auth?origin=host&app=photos")))
    }
    assertEquals(Probe.Result.Other, look())

    upstairs.answer { request ->
      if (request.path == "/api/status") Reply(200, listOf(header("Content-Type", "application/json")), "{\"version\":\"0.23.6\",\"gateway_state\":\"running\"}")
      else Reply(200, listOf(header("Content-Type", "text/html")), "<html>")
    }
    assertEquals(Probe.Result.Hermes, look())

    upstairs.answer { Reply(200, listOf(header("Content-Type", "text/html")), "<html>") }
    assertEquals(Probe.Result.Other, look())

    upstairs.stop()
    assertEquals(Probe.Result.Unreachable, look())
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

    val shared = page.send(page.head("POST", "/__app/api/share/file%20one?to=a%20b&x", listOf(header("Content-Type", "text/plain"))), "hello".toByteArray())
    assertEquals(200, shared?.status)
    val json = shared?.json
    assertEquals("POST", json.string("method"))
    assertEquals("text/plain", json.string("type"))
    assertEquals("hello", json.string("text"))
    assertEquals("[\"to=a b\",\"x=\"]", json?.get("query").toString())

    assertEquals(418, page.get("/__app/api/teapot")?.status)
    assertEquals(500, page.get("/__app/api/broken")?.status)
    assertEquals(404, page.get("/__app/api/nothing")?.status)
    // The relay's own calls are the relay's: the app isn't asked for them.
    assertEquals(200, page.get("/__app/api/state")?.status)
    assertTrue("state" !in asked)
    // A body longer than the app takes, and one that says no length.
    val long = page.send(page.head("POST", "/__app/api/share/file%20one"), ByteArray(2048))
    assertEquals(413, long?.status)
    val unsized = page.sendRaw(page.head("POST", "/__app/api/share/file%20one", listOf(header("Transfer-Encoding", "chunked"))), "5\r\nhello\r\n0\r\n\r\n".toByteArray())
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
    assertEquals(200, page.get("/__app/api/share")?.status)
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
    assertFailsWith<ConnectException> { Socket(LOCALHOST, relay.port).close() }
    relay.start()
    assertEquals(200, Page(relay).get("/__app/api/state")?.status)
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

/** A name that stands for the stand-ins here, as the system or the browsing would say. */
private fun names(vararg known: Pair<String, java.net.InetAddress>) {
  Names.system = { name -> known.firstOrNull { it.first == name }?.let { listOf(it.second) } ?: throw java.net.UnknownHostException(name) }
}

/** A Murmur's answer to `/murmur/session`, and nothing else. */
private fun Upstairs.isMurmur(): Upstairs = apply {
  answer { request ->
    if (request.path == "/murmur/session") Reply(200, listOf(header("Content-Type", "application/json")), "{\"required\":false,\"signedIn\":true}") else Reply(404)
  }
}

/** Android's local-network permission (`LocalNetwork`): asked before any local dial, and nothing is dialed without it. */
class LocalNetworkTest : Quick() {
  private val asks: MutableList<Boolean> = Collections.synchronizedList(ArrayList())

  private fun allow(answer: Boolean) {
    asks.clear()
    LocalNetwork.allowed = { ask -> asks.add(ask); answer }
  }

  @Test
  fun aLocalAddressIsNotDialedWithoutLeave() {
    val home = Upstairs().isMurmur()
    names("murmur-test.local" to LOCALHOST)
    allow(false)
    val failed = assertFailsWith<DialException> { Dial.to(Upstream(false, "murmur-test.local", home.port)).dial(2_000) }
    assertEquals(DialError.DENIED, failed.error)
    assertEquals(listOf(false), asks.toList())
    // This device's own address is never the local network's.
    assertEquals(200, Ask.get(home.upstream, "/murmur/session").status)
    assertEquals(listOf(false), asks.toList())
    assertEquals(1, home.accepted.get())

    // The relay standing in for it says why.
    val relay = relay()
    relay.connect(Found(Upstream(false, "murmur-test.local", home.port), Where.NETWORK, false))
    val page = Page(relay)
    assertNull(page.get("/murmur/session"))
    assertEquals(503, page.open("/chat/1")?.status)
    assertEquals("local-network-denied", page.get("/__app/api/state")?.json.string("reach"))
    assertEquals(1, home.accepted.get())
    assertTrue(asks.none { it }, "nobody was asked while nobody had asked to look")
  }

  @Test
  fun findingAsksOnceAndLooksOnlyAwayFromHomeWithoutLeave() {
    noUmbrelHere()
    val local = Upstairs().isMurmur()
    val elsewhere = Upstairs().isMurmur()
    names("murmur-test.local" to LOCALHOST)
    val browsed = AtomicInteger()
    Discovery.browser = Browser { browsed.incrementAndGet(); Browsed(listOf(Browsed.Host("umbrel-2.local")), false) }
    Discovery.extra = listOf(Upstream(false, "murmur-test.local", local.port), elsewhere.upstream)
    teardown {
      Discovery.browser = Browser { Browsed(emptyList(), false) }
      Discovery.extra = emptyList()
    }

    allow(false)
    val refused = Discovery.find(2.0)
    // Something was found all the same, so there's nothing to say about the permission.
    assertFalse(refused.denied)
    assertEquals(listOf(elsewhere.upstream), refused.found.map { it.upstream })
    assertEquals(0, local.accepted.get(), "no connection to a local address")
    assertEquals(0, browsed.get())
    assertEquals(listOf(true), asks.toList())

    // Nothing found, and nowhere at home to look: that's what `denied` says.
    Discovery.extra = listOf(Upstream(false, "murmur-test.local", local.port))
    asks.clear()
    val nothing = Discovery.find(2.0)
    assertTrue(nothing.denied)
    assertTrue(nothing.found.isEmpty())
    assertEquals(0, local.accepted.get())
    assertEquals(listOf(true), asks.toList())
    Discovery.extra = listOf(Upstream(false, "murmur-test.local", local.port), elsewhere.upstream)

    allow(true)
    val allowed = Discovery.find(2.0)
    assertFalse(allowed.denied)
    assertEquals(setOf(local.port, elsewhere.port), allowed.found.map { it.upstream.port }.toSet())
    assertEquals(1, browsed.get())
    assertEquals(true, asks.first())
  }

  @Test
  fun anAddressSomeoneTypedAsksWithTheQuestionAndIsDeniedWithoutLeave() {
    noUmbrelHere()
    val local = Upstairs().isMurmur()
    names("murmur-test.local" to LOCALHOST)
    allow(false)
    assertEquals(Probe.Result.Denied, Probe.look("murmur-test.local:${local.port}"))
    assertEquals(listOf(true), asks.toList())
    assertEquals(0, local.accepted.get())
    // Through the app's own page.
    val page = Page(relay())
    val probed = page.post("/__app/api/probe", json("address" to "murmur-test.local:${local.port}"))
    assertEquals(422, probed?.status)
    assertEquals("local-network-denied", probed?.json.string("error"))
    assertEquals(0, local.accepted.get())
    // Somewhere that isn't at home asks nobody.
    asks.clear()
    assertIs<Probe.Result.Murmur>(Probe.look("127.0.0.1:${local.port}"))
    assertTrue(asks.isEmpty())

    allow(true)
    assertIs<Probe.Result.Murmur>(Probe.look("murmur-test.local:${local.port}"))
    assertEquals(true, asks.first())
  }

  @Test
  fun findingTakesItsTimeAfterThePersonHasAnswered() {
    noUmbrelHere()
    val local = Upstairs().isMurmur()
    names("murmur-test.local" to LOCALHOST)
    Discovery.extra = listOf(Upstream(false, "murmur-test.local", local.port))
    teardown { Discovery.extra = emptyList() }
    // The person takes longer to answer than the whole look is given.
    LocalNetwork.allowed = { ask -> if (ask) Thread.sleep(1_500); true }
    val found = Discovery.find(1.0)
    assertEquals(listOf(local.port), found.found.map { it.upstream.port })
  }

  @Test
  fun aHomeNameThatDoesntLookLikeOneIsKnownByWhereItLeads() {
    noUmbrelHere()
    val home = java.net.InetAddress.getByName("192.168.1.9")
    names("nas.lan" to home)
    allow(false)
    // Refused before any socket: no time is spent waiting on a connection that isn't allowed.
    val started = System.currentTimeMillis()
    val refused = assertFailsWith<DialException> { Dial.to(Upstream(false, "nas.lan", 18793)).dial(5_000) }
    assertEquals(DialError.DENIED, refused.error)
    assertTrue(System.currentTimeMillis() - started < 1_000)
    assertEquals(listOf(false), asks.toList())

    // Typed in, it's asked about once, first, with the system's question.
    asks.clear()
    assertEquals(Probe.Result.Denied, Probe.look("nas.lan"))
    assertEquals(listOf(true), asks.toList())

    // What decides is the address: the name is no help.
    assertTrue(Hope.isLocal(home))
    assertFalse(Hope.isLocal("nas.lan"))
    for (address in listOf("10.1.2.3", "172.16.0.1", "169.254.1.1", "fe80::1", "fd12::1", "fc00::1")) {
      assertTrue(Hope.isLocal(java.net.InetAddress.getByName(address)), address)
    }
    for (address in listOf("127.0.0.1", "::1", "100.64.0.1", "100.100.100.100", "8.8.8.8", "2001:db8::1")) {
      assertFalse(Hope.isLocal(java.net.InetAddress.getByName(address)), address)
    }
  }

  @Test
  fun aHomeNameIsDialedOnceItsAllowed() {
    noUmbrelHere()
    // An address of this computer's on its own network, where a stand-in Murmur can listen.
    val lan = NetworkInterface.getNetworkInterfaces().toList().filter { it.isUp && !it.isLoopback }
      .flatMap { it.inetAddresses.toList() }.firstOrNull { it is Inet4Address && it.isSiteLocalAddress }
    assumeTrue(lan != null, "no private IPv4 address on this computer")
    val listener = java.net.ServerSocket()
    listener.bind(InetSocketAddress(lan, 0))
    teardown { listener.close() }
    val accepted = AtomicInteger()
    Thread {
      while (true) {
        val socket = try { listener.accept() } catch (_: IOException) { break }
        accepted.incrementAndGet()
        socket.close()
      }
    }.apply { isDaemon = true }.start()
    names("murmur.home.arpa" to lan!!)

    allow(false)
    assertEquals(DialError.DENIED, assertFailsWith<DialException> { Dial.to(Upstream(false, "murmur.home.arpa", listener.localPort)).dial(2_000) }.error)
    assertEquals(0, accepted.get())

    allow(true)
    Dial.to(Upstream(false, "murmur.home.arpa", listener.localPort)).dial(2_000).wire.cancel()
    eventually("it was dialed") { accepted.get() == 1 }
    assertEquals(listOf(false), asks.toList())
  }

  @Test
  fun aNameThatLeadsElsewhereNeverAsks() {
    noUmbrelHere()
    // (An address set aside for examples, where nothing answers.)
    names("murmur.example" to java.net.InetAddress.getByName("203.0.113.5"))
    allow(false)
    assertEquals(DialError.UNREACHABLE, assertFailsWith<DialException> { Dial.to(Upstream(false, "murmur.example", 18793)).dial(300) }.error)
    assertEquals(Probe.Result.Unreachable, Probe.look("murmur.example:18793"))
    assertTrue(asks.isEmpty())
  }
}

/** A name the system can't look up, though it led somewhere a minute ago (`Names`, `Server.address`). */
class NamesTest : Quick() {
  @Test
  fun aNameTheSystemForgetsStillLeadsWhereItDid() {
    val home = Upstairs().isMurmur()
    val asked = AtomicInteger()
    Names.system = { name -> if (asked.incrementAndGet() == 1 && name == "murmur.test") listOf(LOCALHOST) else throw java.net.UnknownHostException(name) }
    val relay = relay()
    relay.connect(Found(Upstream(false, "murmur.test", home.port), Where.NETWORK, false))
    val page = Page(relay)
    assertEquals(200, page.get("/murmur/session")?.status)
    assertEquals(200, page.get("/murmur/session")?.status)
    assertTrue(asked.get() >= 2, "the system was asked again, and couldn't say")
    // Named as ever.
    assertEquals("murmur.test:${home.port}", home.requests.last()["Host"])
  }

  @Test
  fun aNewStartWithNothingRememberedGoesWhereAnUmbrelsNameLastLed() {
    val theirs = Authority.make()
    val home = Upstairs(identity = theirs.issue(name = "murmur.test")).isMurmur()
    val storage = folder()
    names("murmur.test" to LOCALHOST)
    val first = relay(storage = storage)
    first.connect(Found(Upstream(true, "murmur.test", home.port), Where.UMBREL, false, theirs.certificate))
    assertEquals(200, Page(first).get("/murmur/session")?.status)
    assertEquals("127.0.0.1", first.server?.address)
    first.close()

    Names.forget()
    names()
    val again = relay(storage = storage)
    assertEquals("127.0.0.1", again.server?.address)
    assertEquals(200, Page(again).get("/murmur/session")?.status)
    assertEquals("murmur.test:${home.port}", home.requests.last()["Host"])
  }

  @Test
  fun aPlainMurmurIsNeverDialedWhereItsNameLedInAnEarlierRun() {
    val home = Upstairs().isMurmur()
    val storage = folder()
    names("murmur.test" to LOCALHOST)
    val first = relay(storage = storage)
    first.connect(Found(Upstream(false, "murmur.test", home.port), Where.NETWORK, false))
    assertEquals(200, Page(first).get("/murmur/session")?.status)
    assertEquals("127.0.0.1", first.server?.address)
    first.close()

    // A new start, perhaps on someone else's network, where the name leads nowhere: whatever has that address there
    // could be anyone's, and nothing would show it isn't, so the page's cookies don't go to it.
    Names.forget()
    names()
    val again = relay(storage = storage)
    val asked = home.requests.size
    assertNull(Page(again).get("/murmur/session"))
    assertEquals(asked, home.requests.size)
  }

  @Test
  fun aNameThatLeadsSomewhereSilentIsNotTakenElsewhere() {
    val home = Upstairs().isMurmur()
    names("murmur.test" to LOCALHOST)
    val relay = relay()
    relay.connect(Found(Upstream(false, "murmur.test", home.port), Where.NETWORK, false))
    val page = Page(relay)
    assertEquals(200, page.get("/murmur/session")?.status)
    assertEquals("127.0.0.1", relay.server?.address)
    val asked = home.requests.size
    // Now it leads to this computer's IPv6 address, where nothing is listening: that's the answer, not the old address.
    names("murmur.test" to java.net.InetAddress.getByName("::1"))
    assertNull(page.get("/murmur/session"))
    assertEquals(asked, home.requests.size)
  }

  @Test
  fun whatBrowsingFoundIsRememberedAndAddressesComeIPv4First() {
    names()
    // (An address set aside for examples, where nothing answers.)
    val example = java.net.InetAddress.getByName("192.0.2.1")
    Discovery.browser = Browser { Browsed(listOf(Browsed.Host("umbrel-9.local", example), Browsed.Host("umbrel-8.local")), false) }
    teardown { Discovery.browser = Browser { Browsed(emptyList(), false) } }
    noUmbrelHere()
    Discovery.find(1.0)
    assertEquals(listOf(example), Names.resolve("umbrel-9.local"))
    assertFailsWith<java.net.UnknownHostException> { Names.resolve("umbrel-8.local") }

    val six = java.net.InetAddress.getByName("::1")
    Names.system = { listOf(six, LOCALHOST) }
    assertEquals(listOf(LOCALHOST, six), Names.resolve("both.test"))
  }

  @Test
  fun theSavedAddressIsReadAndWrittenBesideTheRest() {
    val storage = folder()
    storage.mkdirs()
    // As an earlier build wrote it: no address.
    File(storage, "murmur.json").writeText("""{"upstream":{"secure":false,"host":"umbrel.local","port":18793},"where":"umbrel","cookies":{"a":"1"}}""")
    val relay = relay(storage = storage)
    assertEquals(Server(Upstream(false, "umbrel.local", 18793), Where.UMBREL, mapOf("a" to "1")), relay.server)
    val server = Server(Upstream(true, "umbrel.local", 18793), Where.UMBREL, mapOf("a" to "1"), byteArrayOf(1, 2), Remote("c3".repeat(32), null, 3000), true, "192.168.1.20")
    assertEquals(server, Server.read(server.json()))
    assertEquals("192.168.1.20", server.json().string("address"))
  }
}

/** Only the app's own process, once that's where the web view is known to connect from (`Relay.admits`, `Admission`). */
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
    assertTrue(asked.get() >= 7)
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
