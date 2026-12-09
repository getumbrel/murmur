package com.umbrel.murmur.relay

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import org.junit.jupiter.api.BeforeEach
import java.io.IOException
import java.net.Socket
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/**
 * The app's carrier, stood in for by a plain connection to a stand-in Murmur: what the relay does with a way from
 * anywhere is the same whatever carries the bytes.
 */
internal class Road(far: Upstairs) : Carrier {
  override val id: String = "5a".repeat(32)
  private val port = far.port
  @Volatile
  var shut = false
  private val count = AtomicInteger()
  val opened: Int get() = count.get()

  override fun open(remote: Remote, timeoutMs: Long): Carried {
    if (shut) throw IOException("no way")
    count.incrementAndGet()
    return Lane(Socket(LOCALHOST, port))
  }
}

class Lane(private val socket: Socket) : Carried {
  private val buffer = ByteArray(65536)

  override fun read(): ByteArray {
    val count = socket.getInputStream().read(buffer)
    return if (count <= 0) EMPTY else buffer.copyOf(count)
  }

  override fun write(bytes: ByteArray) {
    socket.getOutputStream().write(bytes)
  }

  override fun finish() {
    socket.shutdownOutput()
  }

  override fun cancel() {
    socket.close()
  }
}

class AnywhereTest : Harness() {
  private val id = "c3".repeat(32)

  @BeforeEach
  fun quick() {
    Relay.patienceMs = 400
    Relay.keepAfterMs = 60_000
    Relay.homePatienceMs = 400
    Relay.homeAgainMs = 0
    teardown {
      Relay.patienceMs = 3_000
      Relay.keepAfterMs = 2_000
      Relay.homePatienceMs = 1_500
      Relay.homeAgainMs = 20_000
    }
  }

  private class Setup(val home: Upstairs, val far: Upstairs, val relay: Relay, val road: Road)

  /** A Murmur at home that also says how it's reached from anywhere, and the same Murmur as that way reaches it. */
  private fun murmur(): Setup {
    val home = Upstairs()
    val far = Upstairs()
    home.answer { Reply(200, body = "home") }
    far.answer { Reply(200, body = "far") }
    val relay = relay()
    val road = Road(far)
    relay.carrier = road
    relay.connect(Found(home.upstream, Where.NETWORK, false, remote = Remote(id, "https://relay.example", 3000)))
    return Setup(home, far, relay, road)
  }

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

  private fun code(version: Int = 1): String = base32(byteArrayOf(version.toByte()) + ByteArray(32) { 0xc3.toByte() } + ByteArray(10) { it.toByte() })

  @Test
  fun aCodeIsReadAsWrittenOrNotAtAll() {
    val text = code()
    assertEquals(69, text.length)
    for (written in listOf(text, "murmur://anywhere/$text", "  MURMUR://anywhere/${text.uppercase()}\n")) {
      val code = Code.parse(written)
      assertEquals(id, code?.remote?.id, written)
      assertEquals(text, code?.text)
      assertNull(code?.remote?.relay)
    }
    assertEquals("https://relay.example/", Code.parse("murmur://anywhere/$text?r=https%3A%2F%2Frelay.example%2F")?.remote?.relay)
    // A hint that isn't a relay's address is no hint.
    assertNull(Code.parse("murmur://anywhere/$text?r=javascript%3Aalert(1)")?.remote?.relay)

    assertNull(Code.parse(code(version = 2)))
    assertNull(Code.parse(text.dropLast(1)))
    assertNull(Code.parse(text + "a"))
    assertNull(Code.parse(text.replace("a", "1")))
    assertNull(Code.parse("umbrel.local"))
    assertNull(Code.parse("192.168.1.20:3000"))
    assertNull(Code.parse(""))
  }

  @Test
  fun homeIsTheWayWhileItAnswers() {
    val setup = murmur()
    val page = Page(setup.relay)
    val answer = page.get("/murmur/session", listOf(header("Origin", "http://${page.host}")))
    assertEquals("home", answer?.text)
    assertEquals(setup.home.upstream.authority, setup.home.requests.lastOrNull()?.get("Host"))
    assertEquals(0, setup.road.opened)
    assertTrue(setup.far.requests.isEmpty())
  }

  @Test
  fun awayFromHomeTheOtherWayTakesOverAndHomeTakesItBack() {
    val setup = murmur()
    val page = Page(setup.relay)
    val port = setup.home.port
    setup.home.stop()

    val away = page.send(page.head("POST", "/murmur/login", listOf(header("Origin", "http://${page.host}"), header("Cookie", "murmur_session=1.x"))), "{}".toByteArray())
    assertEquals("far", away?.text)
    // Reached this way, Murmur is named as it knows itself: its own port on its own machine.
    val seen = assertNotNull(setup.far.requests.lastOrNull())
    assertEquals("localhost:3000", seen["Host"])
    assertEquals("http://localhost:3000", seen["Origin"])
    assertEquals("murmur_session=1.x", seen["Cookie"])
    assertEquals("{}", setup.far.bodies.last().decodeToString())

    // It stays the way, with no more waiting on home.
    val before = System.currentTimeMillis()
    assertEquals("far", page.get("/murmur/session")?.text)
    assertTrue(System.currentTimeMillis() - before < 300)
    assertFalse(setup.relay.hopeless)

    // Back in the door: home is asked quietly, and the next thing goes there.
    val back = Upstairs(port = port)
    back.answer { Reply(200, body = "home") }
    eventually("home takes it back") { page.get("/murmur/session")?.text == "home" }
    val opened = setup.road.opened
    page.get("/murmur/session")
    assertEquals(opened, setup.road.opened)
  }

  @Test
  fun withNoWayAtAllItIsAwayAsItAlwaysWas() {
    val setup = murmur()
    setup.home.stop()
    setup.road.shut = true
    assertNull(Page(setup.relay).get("/murmur/session"))
  }

  @Test
  fun theSignInHeldForHomeStaysAtHome() {
    val setup = murmur()
    val page = Page(setup.relay)
    setup.relay.adopt(mapOf("UMBREL_APP_SESSION" to "held"))
    eventually("the sign-in is held") { setup.relay.server?.cookies?.get("UMBREL_APP_SESSION") == "held" }

    page.get("/murmur/session", listOf(header("Cookie", "murmur_session=1.x")))
    assertEquals("murmur_session=1.x; UMBREL_APP_SESSION=held", setup.home.requests.last()["Cookie"])
    // From anywhere nothing sits in front of Murmur: what was held for that isn't handed to it.
    setup.home.stop()
    assertEquals("far", page.get("/murmur/session", listOf(header("Cookie", "murmur_session=1.x")))?.text)
    assertEquals("murmur_session=1.x", setup.far.requests.last()["Cookie"])
  }

  @Test
  fun somethingElseAtHomesAddressIsHomeOutOfReach() {
    val setup = murmur()
    // Home is known by its own authority's certificate, and what answers at its address now has another's: a friend's
    // Umbrel on a friend's network, not theirs.
    val theirs = Authority.make()
    val friends = Upstairs(identity = Authority.make().issue(name = "127.0.0.1"))
    friends.answer { Reply(200, body = "friend") }
    val home = Found(Upstream(true, "127.0.0.1", friends.port), Where.UMBREL, false, theirs.certificate, Remote(id, null, 3000))
    setup.relay.connect(home)
    val answer = Page(setup.relay).get("/murmur/session")
    assertEquals("far", answer?.text)
    assertEquals("localhost:3000", setup.far.requests.last()["Host"])
    assertTrue(friends.requests.isEmpty())
    // And with no way from anywhere either, home's answer stands: something there isn't who it says.
    setup.road.shut = true
    val stranded = relay()
    stranded.carrier = setup.road
    stranded.connect(home)
    val page = Page(stranded)
    assertNull(page.get("/murmur/session"))
    assertEquals(503, page.open("/")?.status)
    assertEquals("identity-changed", page.get("/__app/api/state")?.json.string("reach"))
  }

  @Test
  fun atHomeItLearnsTheWayFromAnywhereAndSaysItIsOneToLetIn() {
    val home = Upstairs()
    val far = Upstairs()
    home.answer { request ->
      if (request.target != "/murmur/anywhere/phones") return@answer Reply(200, listOf(header("Content-Type", "text/html")), "<html>")
      Reply(200, listOf(header("Content-Type", "application/json")), """{"available":true,"on":true,"id":"${"c3".repeat(32)}","relay":"https://relay.example/","port":18793,"phones":[]}""")
    }
    val relay = relay(to = home, app = Relay.App("android", "phone", "1.0", name = "Craig’s Pixel"))
    val road = Road(far)
    relay.carrier = road
    relay.adopt(mapOf("UMBREL_APP_SESSION" to "gate"))

    Page(relay).open("/", listOf(header("Cookie", "murmur_session=1.x")))
    eventually("the way from anywhere is kept") { relay.server?.remote != null }
    assertEquals(Remote(id, "https://relay.example/", 18793), relay.server?.remote)

    val index = home.requests.indexOfFirst { it.target == "/murmur/anywhere/phones" }
    val asked = home.requests[index]
    assertEquals("POST", asked.method)
    assertEquals(home.upstream.origin, asked["Origin"])
    // Signed in as the page is: past what sits in front of Murmur, and past Murmur's own password.
    assertEquals("UMBREL_APP_SESSION=gate; murmur_session=1.x", asked["Cookie"])
    val body = Json.parseToJsonElement(home.bodies[index].decodeToString()) as JsonObject
    // Listed by this device's own name; the kind of device is the page's business.
    assertEquals(mapOf("id" to road.id, "name" to "Craig’s Pixel"), body.mapValues { (it.value as JsonPrimitive).content })
    assertEquals("phone", Relay.App("android", "phone", "1.0").name)
  }

  @Test
  fun anUmbrelWhoseNameCantBeLookedUpIsStillToldAboutThisDevice() {
    val theirs = Authority.make()
    val home = Upstairs(identity = theirs.issue(name = "murmur.test"))
    home.answer { request ->
      if (request.target != "/murmur/anywhere/phones") return@answer Reply(200, listOf(header("Content-Type", "text/html")), "<html>")
      Reply(200, listOf(header("Content-Type", "application/json")), """{"available":true,"on":true,"id":"${"c3".repeat(32)}","port":18793,"phones":[]}""")
    }
    val storage = folder()
    Names.system = { name -> if (name == "murmur.test") listOf(LOCALHOST) else throw java.net.UnknownHostException(name) }
    val first = relay(storage = storage)
    first.connect(Found(Upstream(true, "murmur.test", home.port), Where.UMBREL, false, theirs.certificate))
    assertEquals(200, Page(first).get("/icon.svg")?.status)
    assertEquals("127.0.0.1", first.server?.address)
    first.close()

    // A new start where the system can't look the name up: where it last led is how home is reached, for this too.
    Names.forget()
    Names.system = { throw java.net.UnknownHostException(it) }
    val again = relay(storage = storage)
    again.carrier = Road(Upstairs())
    Page(again).open("/")
    eventually("the way from anywhere is learned") { again.server?.remote != null }
    assertEquals("murmur.test:${home.port}", home.requests.last { it.target == "/murmur/anywhere/phones" }["Host"])
  }

  @Test
  fun aMurmurThatSaysNothingOfAnywhereIsLeftAsItIs() {
    val home = Upstairs()
    home.answer { request ->
      if (request.target == "/murmur/anywhere/phones") Reply(404, body = "Not found") else Reply(200, listOf(header("Content-Type", "text/html")), "<html>")
    }
    val relay = relay(to = home)
    relay.carrier = Road(home)
    Page(relay).open("/")
    eventually("it was asked") { home.requests.any { it.target == "/murmur/anywhere/phones" } }
    Thread.sleep(100)
    assertNull(relay.server?.remote)
  }

  @Test
  fun aCodeLeadsToAMurmurWithNoAddressOnAnyNetwork() {
    val far = Upstairs()
    far.answer { request ->
      if (request.target == "/murmur/anywhere/pair") Reply(200, listOf(header("Content-Type", "application/json")), """{"ok":true,"port":3000}""")
      else Reply(200, body = "far")
    }
    val relay = relay(app = Relay.App("android", "phone", "1.0", name = "Craig’s Pixel"))
    val road = Road(far)
    relay.carrier = road
    val page = Page(relay)
    val text = code()

    val probed = page.post("/__app/api/probe", json("address" to "murmur://anywhere/$text"))
    assertEquals(200, probed?.status)
    val found = assertNotNull(probed?.json.obj("found"))
    assertEquals("anywhere", found.string("where"))
    val origin = assertNotNull(found.string("origin"))
    val pair = assertNotNull(far.requests.firstOrNull())
    assertEquals("POST /murmur/anywhere/pair HTTP/1.1", pair.startLine)
    val body = Json.parseToJsonElement(far.bodies[0].decodeToString()) as JsonObject
    assertEquals(mapOf("code" to text, "name" to "Craig’s Pixel"), body.mapValues { (it.value as JsonPrimitive).content })
    // Nothing is this device's Murmur until the person opens it.
    assertNull(relay.server)

    assertEquals(200, page.post("/__app/api/connect", json("origin" to origin))?.status)
    assertEquals(Where.ANYWHERE, relay.server?.where)
    assertEquals(Remote(id, port = 3000), relay.server?.remote)

    assertEquals("far", page.get("/murmur/session")?.text)
    assertEquals("localhost:3000", far.requests.lastOrNull()?.get("Host"))
    assertEquals(true, page.get("/__app/api/state")?.json.obj("server").boolean("anywhere"))
  }

  @Test
  fun aCodeAMurmurWontTakeSaysSo() {
    val far = Upstairs()
    far.answer { Reply(403, listOf(header("Content-Type", "application/json")), """{"error":"code"}""") }
    val relay = relay()
    val road = Road(far)
    relay.carrier = road
    val page = Page(relay)

    val refused = page.post("/__app/api/probe", json("address" to code()))
    assertEquals(422, refused?.status)
    assertEquals("code", refused?.json.string("error"))

    road.shut = true
    assertEquals("unreachable", page.post("/__app/api/probe", json("address" to code()))?.json.string("error"))
    assertNull(relay.server)
  }
}
