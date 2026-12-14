package com.umbrel.murmur.relay

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import org.junit.jupiter.api.BeforeEach
import java.io.File
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Writes bytes as a code is written: RFC 4648 base32, lowercase, no padding. */
private fun base32(bytes: ByteArray): String {
  val alphabet = "abcdefghijklmnopqrstuvwxyz234567"
  val out = StringBuilder()
  var value = 0
  var bits = 0
  for (byte in bytes) {
    value = (value shl 8) or (byte.toInt() and 0xff)
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out.append(alphabet[(value shr bits) and 31])
      value = value and ((1 shl bits) - 1)
    }
  }
  if (bits > 0) out.append(alphabet[(value shl (5 - bits)) and 31])
  return out.toString()
}

/** The code a Murmur whose id is `byte` 32 times would show. */
private fun code(byte: Int = 0xc3, version: Int = 1): String =
  base32(byteArrayOf(version.toByte()) + ByteArray(32) { byte.toByte() } + ByteArray(10) { it.toByte() })

private fun id(byte: Int): String = "%02x".format(byte).repeat(32)

/** A carrier that counts what it's asked to open: a code that isn't one is never dialed. */
private class Counted : Carrier {
  val inner = DirectCarrier()
  private val count = AtomicInteger()
  override val id: String get() = inner.id
  val opened: Int get() = count.get()

  override fun open(remote: Remote, timeoutMs: Long): Carried {
    count.incrementAndGet()
    return inner.open(remote, timeoutMs)
  }
}

/** A Murmur that takes any code, saying its port and where it's opened, and answers everything else with its name. */
internal fun Harness.murmur(name: String, port: Int = 3000, address: String? = "http://umbrel.local:18793"): Upstairs {
  val upstairs = Upstairs()
  teardown { upstairs.stop() }
  val taken = buildJsonObject {
    put("ok", true)
    put("port", port)
    put("address", address?.let { JsonPrimitive(it) } ?: JsonNull)
  }.toString()
  upstairs.answer { request ->
    if (request.target == "/murmur/anywhere/pair") Reply(200, listOf(header("Content-Type", "application/json")), taken) else Reply(200, body = name)
  }
  return upstairs
}

private fun pairing(code: String): JsonObject = json("code" to code)

private val nothing = JsonObject(emptyMap())

private val JsonObject?.murmurs: List<JsonObject> get() = (this?.get("murmurs") as? JsonArray).orEmpty().map { it as JsonObject }

/** Waits for a callback the relay makes on its own thread. */
private fun CountDownLatch.happened(what: String) = assertTrue(await(2, TimeUnit.SECONDS), "never happened: $what")

class AnywhereTest : Harness() {
  @BeforeEach
  fun quick() {
    Relay.patienceMs = 400
    // (Keeping the app is another test's business: nothing dials a stand-in after its test is over.)
    Relay.keepAfterMs = 60_000
    teardown {
      Relay.patienceMs = 3_000
      Relay.keepAfterMs = 2_000
    }
  }

  @Test
  fun aCodeIsReadAsWrittenOrNotAtAll() {
    val text = code()
    assertEquals(69, text.length)
    for (written in listOf(text, "murmur://anywhere/$text", "  MURMUR://anywhere/${text.uppercase()}\n")) {
      val code = Code.parse(written)
      assertEquals(id(0xc3), code?.remote?.id, written)
      assertEquals(text, code?.text)
      assertNull(code?.remote?.relay)
    }
    assertEquals("https://relay.example/", Code.parse("murmur://anywhere/$text?r=https%3A%2F%2Frelay.example%2F")?.remote?.relay)
    // A hint that isn't a public https relay origin is no hint.
    for (badRelay in listOf(
      "javascript:alert(1)",
      "http://relay.example/",
      "https://127.0.0.1/",
      "https://localhost/",
      "https://10.0.0.1/",
      "https://172.16.0.1/",
      "https://192.168.1.1/",
      "https://169.254.169.254/",
      "https://100.64.0.1/",
      "https://[::1]/",
      "https://[fc00::1]/",
      "https://[fe80::1]/",
      "https://user:pass@relay.example/",
      "https://relay.example/path",
      "https://relay.example?a=1",
    )) {
      val encoded = Query.encode(badRelay, "")
      assertNull(Code.parse("murmur://anywhere/$text?r=$encoded")?.remote?.relay, badRelay)
    }
    // Gate.runs normalizes case & trailing dots and returns false for invalid non-null URLs.
    assertTrue(Gate.runs(null))
    assertTrue(Gate.runs("https://MURMUR-RELAY-FRA.UMBREL.COM./"))
    assertFalse(Gate.runs("https://relay.example/"))
    assertFalse(Gate.runs("not a url"))
    // The compact form: all in capitals, with one of Murmur's own relays by name.
    for ((name, url) in listOf("FRA" to Gate.RELAYS[0], "NYC" to Gate.RELAYS[1], "SGP" to Gate.RELAYS[2])) {
      val compact = Code.parse("MURMUR://ANYWHERE/${text.uppercase()}/$name")
      assertEquals(id(0xc3), compact?.remote?.id)
      assertEquals(text, compact?.text)
      assertEquals(url, compact?.remote?.relay)
      assertEquals(url, Code.parse("murmur://anywhere/$text/${name.lowercase()}")?.remote?.relay)
    }
    assertEquals(text, Code.parse("MURMUR://ANYWHERE/${text.uppercase()}")?.text)
    assertNull(Code.parse("MURMUR://ANYWHERE/${text.uppercase()}/XYZ"))
    assertNull(Code.parse("MURMUR://ANYWHERE/${text.uppercase()}/FRA/"))

    assertNull(Code.parse(code(version = 2)))
    assertNull(Code.parse(text.dropLast(1)))
    assertNull(Code.parse(text + "a"))
    assertNull(Code.parse(text.replace("a", "1")))
    assertNull(Code.parse("umbrel.local"))
    assertNull(Code.parse("192.168.1.20:3000"))
    assertNull(Code.parse(""))
  }

  @Test
  fun aCodeItsMurmurTakesMakesItThisDevicesOwn() {
    val far = murmur("far")
    val storage = folder()
    val relay = relay(storage = storage)
    relay.direct.place(id(0xc3), far.upstream)
    val changed = CountDownLatch(1)
    relay.onServerChange = { server -> if (server?.id == id(0xc3)) changed.countDown() }
    val page = Page(relay)

    val text = code()
    val paired = page.post("/__app/api/pair", pairing("murmur://anywhere/$text?r=https%3A%2F%2Frelay.example"))
    assertEquals(200, paired?.status)
    assertEquals(true, paired?.json.boolean("ok"))
    assertEquals(id(0xc3), paired?.json.string("id"))
    changed.happened("the app hears of it")

    // The Murmur is shown the code whole, and told what this device is called.
    val pair = assertNotNull(far.requests.firstOrNull())
    assertEquals("POST /murmur/anywhere/pair HTTP/1.1", pair.startLine)
    assertEquals("application/json", pair["Content-Type"])
    assertEquals(json("code" to text, "name" to "phone"), Json.parseToJsonElement(far.bodies[0].decodeToString()))

    val server = assertNotNull(relay.server)
    assertEquals(Remote(id(0xc3), "https://relay.example", 3000), server.remote)
    assertEquals("http://umbrel.local:18793", server.address)
    val state = page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json
    val murmur = assertNotNull(state.obj("murmur"))
    assertEquals(id(0xc3), murmur.string("id"))
    assertEquals("umbrel.local", murmur.string("name"))
    assertEquals(server.added, (murmur["added"] as? JsonPrimitive)?.longOrNull)
    assertEquals(listOf(id(0xc3)), state.murmurs.map { it.string("id") })

    // Everything after goes there, named as Murmur knows itself.
    assertEquals("far", page.get("/murmur/session")?.text)
    assertEquals("localhost:3000", far.requests.lastOrNull()?.get("Host"))

    // It's remembered: a relay started on the same storage opens the same Murmur.
    val again = Relay(relay.app, null, storage)
    val remembered = assertNotNull(again.server)
    assertEquals(server.remote, remembered.remote)
    assertEquals(server.address, remembered.address)
    assertEquals(server.added, remembered.added)
    assertEquals(1, again.servers.size)
  }

  @Test
  fun whereAMurmurSaysItIsOpenedIsItsNameOnlyIfItIsAnAddress() {
    for ((said, name) in listOf("https://murmur.example.com" to "murmur.example.com", "javascript:alert(1)" to null, "my umbrel" to null)) {
      val far = murmur("far", address = said)
      val relay = relay()
      relay.direct.place(id(0xc3), far.upstream)
      val page = Page(relay)
      assertEquals(200, page.post("/__app/api/pair", pairing(code()))?.status, said)
      assertEquals(name, relay.server?.name, said)
      // What isn't an address isn't kept at all: it would only ever be shown.
      if (name == null) assertNull(relay.server?.address, said)
      assertEquals(name, page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json.obj("murmur").string("name"), said)
      // Each example is independent. Leave the port free for the next one.
      relay.close()
    }
    // And one that says nothing is known all the same.
    val quiet = murmur("far", address = null)
    val relay = relay()
    relay.direct.place(id(0xc3), quiet.upstream)
    assertEquals(200, Page(relay).post("/__app/api/pair", pairing(code()))?.status)
    assertNotNull(relay.server)
    assertNull(relay.server?.address)
  }

  @Test
  fun aGateIsShownTheCodesScrambleBeforeItsMurmurIsCalled() {
    val far = murmur("far")
    val gate = Upstairs()
    teardown { gate.stop() }
    val heardFirst = AtomicBoolean(false)
    gate.answer {
      heardFirst.set(far.requests.isEmpty())
      Reply(200, emptyList(), "{}")
    }
    val relay = relay()
    relay.gate = gate.upstream.origin
    relay.direct.place(id(0xc3), far.upstream)

    // (In the compact form, all in capitals: it's scrambled from its letters in lowercase all the same.)
    assertEquals(200, Page(relay).post("/__app/api/pair", pairing("MURMUR://ANYWHERE/${code().uppercase()}/FRA"))?.status)
    assertEquals(listOf("POST /claim HTTP/1.1"), gate.requests.map { it.startLine })
    assertTrue(heardFirst.get())
    // The same scramble Murmur's server leaves the gate's other half of (server/vouch.ts), and never the code.
    val shown = Json.parseToJsonElement(gate.bodies.first().toString(Charsets.UTF_8)).jsonObject
    assertEquals(id(0xc3), shown.string("murmur"))
    assertEquals(relay.direct.id, shown.string("phone"))
    assertEquals("3370fdf94318102a2127a103ff947ccffd52860f856dc575614b068412a0c944", shown.string("proof"))

    // A code that names somebody else's relay has no gate to tell.
    val other = relay()
    other.gate = gate.upstream.origin
    other.direct.place(id(0xc3), far.upstream)
    Page(other).post("/__app/api/pair", pairing("murmur://anywhere/${code()}?r=https%3A%2F%2Frelay.example"))
    assertEquals(1, gate.requests.size)
  }

  @Test
  fun aGateThatCantBeReachedHoldsNothingUp() {
    val far = murmur("far")
    val relay = relay()
    relay.gate = "http://127.0.0.1:1"
    relay.direct.place(id(0xc3), far.upstream)
    assertEquals(200, Page(relay).post("/__app/api/pair", pairing(code()))?.status)
  }

  @Test
  fun aCodeAMurmurWontTakeSaysWhy() {
    val far = Upstairs()
    teardown { far.stop() }
    val relay = relay()
    relay.direct.place(id(0xc3), far.upstream)
    val page = Page(relay)
    val pair = { page.post("/__app/api/pair", pairing(code())) }

    far.answer { Reply(403, listOf(header("Content-Type", "application/json")), """{"error":"code"}""") }
    val refused = pair()
    assertEquals(422, refused?.status)
    assertEquals("code", refused?.json.string("error"))

    // Anything but a code taken, with the port to name it by, is a code that wasn't.
    far.answer { Reply(200, listOf(header("Content-Type", "application/json")), """{"ok":true}""") }
    assertEquals("code", pair()?.json.string("error"))

    far.answer { Reply(429, listOf(header("Content-Type", "application/json")), """{"error":"busy"}""") }
    val busy = pair()
    assertEquals(422, busy?.status)
    assertEquals("busy", busy?.json.string("error"))

    relay.direct.place(id(0xc3), null)
    val silent = pair()
    assertEquals(422, silent?.status)
    assertEquals("unreachable", silent?.json.string("error"))

    assertNull(relay.server)
    assertTrue(relay.servers.isEmpty())
  }

  @Test
  fun whatIsntACodeIsNeverDialed() {
    val relay = relay()
    val carrier = Counted()
    relay.carrier = carrier
    val page = Page(relay)
    for (typed in listOf("umbrel.local", "192.168.1.20:3000", code(version = 2), code().dropLast(1), "")) {
      val answer = page.post("/__app/api/pair", pairing(typed))
      assertEquals(422, answer?.status, typed)
      assertEquals("invalid", answer?.json.string("error"), typed)
    }
    assertEquals("invalid", page.post("/__app/api/pair", nothing)?.json.string("error"))
    assertEquals(0, carrier.opened)
    assertNull(relay.server)
  }
}

class MurmursTest : Harness() {
  @BeforeEach
  fun quick() {
    Relay.patienceMs = 400
    Relay.keepAfterMs = 60_000
    teardown {
      Relay.patienceMs = 3_000
      Relay.keepAfterMs = 2_000
    }
  }

  private class Two(val a: Upstairs, val b: Upstairs, val relay: Relay, val page: Page)

  /** A relay that knows two Murmurs, "a" then "b", by their codes. "b" is the one it opens. */
  private fun two(storage: File = folder()): Two {
    val a = murmur("a", port = 3001, address = "http://a.local:18793")
    val b = murmur("b", port = 3002, address = "http://b.local:18793")
    val relay = relay(storage = storage)
    relay.direct.place(id(0xa1), a.upstream)
    relay.direct.place(id(0xb2), b.upstream)
    val page = Page(relay)
    assertEquals(200, page.post("/__app/api/pair", pairing(code(0xa1)))?.status)
    assertEquals(200, page.post("/__app/api/pair", pairing(code(0xb2)))?.status)
    return Two(a, b, relay, page)
  }

  @Test
  fun aSecondMurmurIsAddedBesideTheFirst() {
    val two = two()
    assertEquals(listOf(id(0xa1), id(0xb2)), two.relay.servers.map { it.id })
    assertEquals(id(0xb2), two.relay.server?.id)
    val state = two.page.get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json
    assertEquals("b.local", state.obj("murmur").string("name"))
    assertEquals(listOf("a.local", "b.local"), state.murmurs.map { it.string("name") })
    assertEquals("b", two.page.get("/murmur/session")?.text)
    assertEquals("localhost:3002", two.b.requests.lastOrNull()?.get("Host"))
    assertFalse(two.a.requests.any { it.path == "/murmur/session" })
  }

  @Test
  fun openingAnotherMurmurSendsEverythingThere() {
    val two = two()
    val changed = CountDownLatch(1)
    two.relay.onServerChange = { server -> if (server?.id == id(0xa1)) changed.countDown() }
    val opened = two.page.post("/__app/api/open", json("id" to id(0xa1)))
    assertEquals(true, opened?.json.boolean("ok"))
    changed.happened("the app hears of it")
    assertEquals(id(0xa1), two.relay.server?.id)
    assertEquals("a", two.page.get("/murmur/session")?.text)
    assertEquals("localhost:3001", two.a.requests.lastOrNull()?.get("Host"))

    // One it doesn't know is nothing to open.
    assertEquals(404, two.page.post("/__app/api/open", json("id" to id(0xee)))?.status)
    assertEquals(404, two.page.post("/__app/api/open", nothing)?.status)
    assertEquals(id(0xa1), two.relay.server?.id)
  }

  @Test
  fun aCodeForAMurmurItKnowsAlreadyIsTheSameMurmur() {
    val two = two()
    val added = assertNotNull(two.relay.servers.firstOrNull()?.added)
    // (A moment later, so a new one would be told apart by when it was added.)
    Thread.sleep(5)
    assertEquals(200, two.page.post("/__app/api/pair", pairing(code(0xa1)))?.status)
    assertEquals(listOf(id(0xa1), id(0xb2)), two.relay.servers.map { it.id })
    assertEquals(added, two.relay.servers.first().added)
    assertEquals(id(0xa1), two.relay.server?.id)
  }

  @Test
  fun forgettingTheMurmurItOpensOpensAnotherItKnows() {
    val storage = folder()
    val two = two(storage)
    val relay = two.relay
    val page = two.page
    // The page has been to "b", signed in to it.
    page.open("/", listOf(header("Cookie", "murmur_session=1.x")))
    val forgotten = CountDownLatch(1)
    relay.onForgotten = { gone -> if (gone == id(0xb2)) forgotten.countDown() }
    val changed = CountDownLatch(1)
    relay.onServerChange = { server -> if (server?.id == id(0xa1)) changed.countDown() }

    assertEquals(true, page.post("/__app/api/forget", nothing)?.json.boolean("ok"))
    forgotten.happened("the app hears which was forgotten")
    changed.happened("the app hears which it opens now")
    assertEquals(listOf(id(0xa1)), relay.servers.map { it.id })
    assertEquals(id(0xa1), relay.server?.id)
    assertEquals("a", page.get("/murmur/session")?.text)

    // "b" is told this device is no longer one to let in, as the page was signed in to it.
    eventually("b is told") { two.b.requests.any { it.method == "DELETE" } }
    val told = two.b.requests.first { it.method == "DELETE" }
    assertEquals("DELETE /murmur/anywhere/phones/${relay.direct.id} HTTP/1.1", told.startLine)
    assertEquals("localhost:3002", told["Host"])
    assertEquals("http://localhost:3002", told["Origin"])
    assertEquals("murmur_session=1.x", told["Cookie"])
    assertFalse(two.a.requests.any { it.method == "DELETE" })

    // It's remembered so.
    val again = Relay(relay.app, null, storage)
    assertEquals(listOf(id(0xa1)), again.servers.map { it.id })
    assertEquals(id(0xa1), again.server?.id)
  }

  @Test
  fun forgettingAnotherMurmurLeavesTheOneItOpens() {
    val two = two()
    val forgotten = CountDownLatch(1)
    two.relay.onForgotten = { gone -> if (gone == id(0xa1)) forgotten.countDown() }
    assertEquals(200, two.page.post("/__app/api/forget", json("id" to id(0xa1)))?.status)
    forgotten.happened("the app hears which was forgotten")
    assertEquals(listOf(id(0xb2)), two.relay.servers.map { it.id })
    assertEquals(id(0xb2), two.relay.server?.id)
    eventually("a is told") { two.a.requests.any { it.method == "DELETE" } }
    // (Not as the page is signed in: that was to another Murmur.)
    assertNull(two.a.requests.first { it.method == "DELETE" }["Cookie"])
    assertFalse(two.b.requests.any { it.method == "DELETE" })
  }

  @Test
  fun forgettingAMurmurOutOfReachStillForgetsIt() {
    val two = two()
    val relay = two.relay
    val page = two.page
    relay.direct.place(id(0xb2), null)
    assertEquals(200, page.post("/__app/api/forget", nothing)?.status)
    assertEquals(listOf(id(0xa1)), relay.servers.map { it.id })

    val changed = CountDownLatch(1)
    relay.onServerChange = { server -> if (server == null) changed.countDown() }
    relay.direct.place(id(0xa1), null)
    page.post("/__app/api/forget", nothing)
    changed.happened("the app hears there's none left")
    assertNull(relay.server)
    assertTrue(relay.servers.isEmpty())
    assertEquals("/__app/", page.open("/chat/1")?.head?.get("Location"))
  }

  /** New here: what a build from before a device could know several Murmurs left behind is let go, not carried over. */
  @Test
  fun aBuildThatKeptOneMurmurAtAnAddressStartsWithNone() {
    val storage = folder()
    storage.mkdirs()
    File(storage, "murmur.json").writeText("""{"upstream":"http://umbrel.local:18793","cookies":{"UMBREL_APP_SESSION":"gate"}}""")
    File(storage, "kept/http-umbrel.local-18793").mkdirs()
    val relay = Relay(Relay.App("android", "phone", "1.0"), null, storage)
    assertNull(relay.server)
    // What it held, a sign-in among it, is gone.
    assertFalse(File(storage, "murmur.json").exists())
    assertFalse(File(storage, "kept/http-umbrel.local-18793").exists())
  }
}

class KeptForEachTest : Harness() {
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

  /** A Murmur that takes any code and serves a build of the app named for it. */
  private fun builds(name: String, port: Int): Upstairs {
    val upstairs = Upstairs()
    teardown { upstairs.stop() }
    upstairs.answer { request ->
      when (request.path) {
        "/murmur/anywhere/pair" -> Reply(200, listOf(header("Content-Type", "application/json")), """{"ok":true,"port":$port}""")
        "/sw.js" -> Reply(200, listOf(header("Content-Type", "text/javascript")), "const SHELL = {\"version\":\"$name\",\"files\":[\"/assets/app-1.js\"]}\n")
        "/assets/app-1.js" -> Reply(200, listOf(header("Content-Type", "text/javascript")), "app($name)")
        else -> Reply(200, listOf(header("Content-Type", "text/html; charset=utf-8")), "<!doctype html>$name")
      }
    }
    return upstairs
  }

  @Test
  fun forgettingAMurmurLetsOnlyItsOwnAppGo() {
    val storage = folder()
    val a = builds("a", 3001)
    val b = builds("b", 3002)
    val relay = relay(storage = storage)
    relay.direct.place(id(0xa1), a.upstream)
    relay.direct.place(id(0xb2), b.upstream)
    val page = Page(relay)
    val kept = { byte: Int -> File(storage, "kept/${id(byte)}") }

    page.post("/__app/api/pair", pairing(code(0xa1)))
    eventually("a's app is kept") {
      page.open("/")
      relay.kept?.version == "a"
    }
    page.post("/__app/api/pair", pairing(code(0xb2)))
    eventually("b's app is kept") {
      page.open("/")
      relay.kept?.version == "b"
    }
    assertTrue(kept(0xa1).exists())
    assertTrue(kept(0xb2).exists())

    page.post("/__app/api/forget", json("id" to id(0xb2)))
    assertFalse(kept(0xb2).exists())
    assertTrue(kept(0xa1).exists())

    // The one left opens its own kept app when it's away.
    relay.direct.place(id(0xa1), null)
    val screen = page.open("/chat/1")
    assertEquals("<!doctype html>a", screen?.text)
    assertEquals("murmur-kept", screen?.head?.get("Server-Timing"))
  }
}

/** A Murmur's Settings › Devices removed this device: the Murmur says so on its next answer, and the app lets it go. */
class RemovedTest : Harness() {
  @BeforeEach
  fun quick() {
    Relay.patienceMs = 400
    Relay.keepAfterMs = 60_000
    teardown {
      Relay.patienceMs = 3_000
      Relay.keepAfterMs = 2_000
    }
  }

  /** A Murmur that takes any code and answers with its name, until this device is removed from it, or `instead` answers. */
  private class Door {
    @Volatile var removed = false
    @Volatile var instead: ((HttpHead) -> Reply?)? = null
  }

  private class Known(val relay: Relay, val page: Page, val doors: List<Door>, val murmurs: List<Upstairs>)

  /** A relay with the app's own page that knows the Murmurs given, by name, in order: the last is the one it opens. */
  private fun knowing(vararg names: Pair<String, Int>, storage: File = folder()): Known {
    val relay = relay(shell = ownPage(), storage = storage)
    val page = Page(relay)
    val doors = ArrayList<Door>()
    val murmurs = ArrayList<Upstairs>()
    names.forEachIndexed { index, (name, byte) ->
      val door = Door()
      val upstairs = Upstairs()
      teardown { upstairs.stop() }
      upstairs.answer { request ->
        door.instead?.invoke(request)
          ?: when {
            door.removed -> UNKNOWN
            request.target == "/murmur/anywhere/pair" ->
              Reply(200, listOf(header("Content-Type", "application/json")), """{"ok":true,"port":${3001 + index},"address":"http://$name.local:18793"}""")
            else -> Reply(200, listOf(header("Content-Type", "text/html")), "<!doctype html>$name")
          }
      }
      relay.direct.place(id(byte), upstairs.upstream)
      assertEquals(200, page.post("/__app/api/pair", pairing(code(byte)))?.status)
      doors.add(door)
      murmurs.add(upstairs)
    }
    return Known(relay, page, doors, murmurs)
  }

  private fun Page.said(): JsonObject? = get("/__app/api/state", listOf(header("Sec-Fetch-Site", "same-origin")))?.json

  @Test
  fun theFirstScreenAfterBeingRemovedIsTheAppsOwnPageNeverWhatTheMurmurSaid() {
    val storage = folder()
    val known = knowing("umbrel" to 0xa1, storage = storage)
    val (relay, page) = known.relay to known.page
    page.open("/")
    val forgotten = CountDownLatch(1)
    relay.onForgotten = { gone -> if (gone == id(0xa1)) forgotten.countDown() }
    val changed = CountDownLatch(1)
    relay.onServerChange = { server -> if (server == null) changed.countDown() }

    known.doors[0].removed = true
    val screen = page.open("/")
    assertEquals(200, screen?.status)
    assertEquals("<!doctype html>own", screen?.text)
    forgotten.happened("the app hears it was let go of")
    changed.happened("the app hears there's none left")
    assertNull(relay.server)
    assertTrue(relay.servers.isEmpty())

    val said = page.said()
    assertTrue(said.isNull("murmur"))
    assertEquals("umbrel.local", said.obj("removed").string("name"))
    // Said again on a second look (a reload), until something is opened.
    assertEquals("umbrel.local", page.said().obj("removed").string("name"))
    // It knows already: it isn't told.
    Thread.sleep(200)
    assertFalse(known.murmurs[0].requests.any { it.method == "DELETE" })
    // And it's remembered so.
    assertTrue(Relay(relay.app, null, storage).servers.isEmpty())
    assertFalse(File(storage, "kept/${id(0xa1)}").exists())
  }

  @Test
  fun aCallMidUseIsNoAnswerAndTheMurmurIsLetGo() {
    val known = knowing("umbrel" to 0xa1)
    known.doors[0].removed = true
    assertNull(known.page.get("/murmur/session"))
    eventually("it's let go of") { known.relay.servers.isEmpty() }
    assertEquals("umbrel.local", known.page.said().obj("removed").string("name"))
    // From then on a screen is where a code goes.
    assertEquals("/__app/", known.page.open("/chat/1")?.head?.get("Location"))
  }

  @Test
  fun withAnotherMurmurThatOneOpensAndThePageSaysWhichWasRemovedUntilItIsOpened() {
    val known = knowing("studio" to 0xa1, "umbrel" to 0xb2)
    val (relay, page) = known.relay to known.page
    assertEquals(id(0xb2), relay.server?.id)
    known.doors[1].removed = true
    assertEquals("<!doctype html>own", page.open("/")?.text)
    assertEquals(listOf(id(0xa1)), relay.servers.map { it.id })
    assertEquals(id(0xa1), relay.server?.id)
    val said = page.said()
    assertEquals("studio.local", said.obj("murmur").string("name"))
    assertEquals("umbrel.local", said.obj("removed").string("name"))

    assertEquals(200, page.post("/__app/api/open", json("id" to id(0xa1)))?.status)
    assertTrue(page.said().isNull("removed"))
    assertEquals("<!doctype html>studio", page.open("/")?.text)
    assertFalse(known.murmurs[1].requests.any { it.method == "DELETE" })
  }

  @Test
  fun addedAgainWithANewCodeItOpensAsBefore() {
    val known = knowing("umbrel" to 0xa1)
    known.doors[0].removed = true
    known.page.open("/")
    assertTrue(known.relay.servers.isEmpty())
    known.doors[0].removed = false
    assertEquals(200, known.page.post("/__app/api/pair", pairing(code(0xa1)))?.status)
    assertTrue(known.page.said().isNull("removed"))
    assertEquals("<!doctype html>umbrel", known.page.open("/")?.text)
  }

  @Test
  fun a403OfMurmursOwnIsShownAsItIsAndLetsNothingGo() {
    val known = knowing("umbrel" to 0xa1)
    // The very words Anywhere says, without its mark: Murmur's own page, or Hermes, saying no.
    known.doors[0].instead = { Reply(403, listOf(header("Content-Type", "application/json")), """{"error":"unknown"}""") }
    val call = known.page.get("/hermes/api/thing")
    assertEquals(403, call?.status)
    assertEquals("""{"error":"unknown"}""", call?.text)
    assertEquals(403, known.page.open("/")?.status)
    assertEquals(listOf(id(0xa1)), known.relay.servers.map { it.id })
    assertTrue(known.page.said().isNull("removed"))
  }

  @Test
  fun aDoorShutAfterWrongCodesIsOutOfReachForNowNeverAPageAndLetsNothingGo() {
    val known = knowing("umbrel" to 0xa1)
    known.doors[0].instead = { Reply(429, listOf(header("murmur-anywhere", "busy"), header("Content-Type", "application/json")), """{"error":"busy"}""") }
    assertNull(known.page.get("/murmur/session"))
    assertEquals("<!doctype html>own", known.page.open("/chat/1")?.text)
    val said = known.page.said()
    assertEquals("unreachable", said.string("reach"))
    assertTrue(said.isNull("removed"))
    assertEquals(listOf(id(0xa1)), known.relay.servers.map { it.id })
  }

  @Test
  fun onlyAMarked403SaysItsBeenRemoved() {
    val head = { status: Int, headers: List<HttpHead.Header> -> HttpHead.response(status, "x", headers) }
    assertTrue(Relay.isRemoval(head(403, listOf(header("Murmur-Anywhere", "unknown")))))
    assertTrue(Relay.isRemoval(head(403, listOf(header("murmur-anywhere", " Unknown ")))))
    assertFalse(Relay.isRemoval(head(403, emptyList())))
    assertFalse(Relay.isRemoval(head(403, listOf(header("Murmur-Anywhere", "code")))))
    assertFalse(Relay.isRemoval(head(429, listOf(header("Murmur-Anywhere", "unknown")))))
    assertFalse(Relay.isRemoval(head(200, listOf(header("Murmur-Anywhere", "unknown")))))
  }

  private companion object {
    /** What Anywhere answers a device it doesn't know (server/anywhere.ts, `stranger`). */
    val UNKNOWN = Reply(403, listOf(header("murmur-anywhere", "unknown"), header("Content-Type", "application/json; charset=utf-8")), """{"error":"unknown"}""")
  }
}
