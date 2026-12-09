package com.umbrel.murmur.relay

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class HttpTest {
  @Test
  fun readsAHeadAndWhatFollows() {
    val data = "POST /hermes/api/x?y=1 HTTP/1.1\r\nHost: 127.0.0.1:28687\r\nCookie: a=1; murmur_app=s\r\nSet-Cookie: one\r\nset-cookie: two\r\n\r\nbody".toByteArray()
    val parsed = assertIs<HttpHead.Parsed.Head>(HttpHead.parse(data))
    val head = parsed.head
    assertEquals("POST", head.method)
    assertEquals("/hermes/api/x?y=1", head.target)
    assertEquals("/hermes/api/x", head.path)
    assertEquals("127.0.0.1:28687", head["host"])
    assertEquals(listOf("one", "two"), head.all("Set-Cookie"))
    assertEquals("body", parsed.rest.decodeToString())
    assertEquals(HttpHead.Parsed.Head(head, parsed.rest), HttpHead.parse(head.serialized + parsed.rest))
  }

  @Test
  fun waitsForAWholeHeadAndRefusesWhatIsNotOne() {
    assertEquals(HttpHead.Parsed.Incomplete, HttpHead.parse("GET / HTTP/1.1\r\nHost: x\r\n".toByteArray()))
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse("nonsense\r\n\r\n".toByteArray()))
    // A space before the colon is how one server is made to read a request differently from another.
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse("GET / HTTP/1.1\r\nTransfer-Encoding : chunked\r\n\r\n".toByteArray()))
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse(ByteArray(HttpHead.LIMIT + 1) { 0x61 }))
  }

  @Test
  fun setReplacesEveryHeaderOfAName() {
    val head = HttpHead("GET / HTTP/1.1", listOf(header("Connection", "keep-alive"), header("Host", "a"), header("connection", "x")))
    head.set("Connection", "close")
    assertEquals(listOf(header("Connection", "close"), header("Host", "a")), head.headers)
    assertTrue(head.lists("connection", "CLOSE"))
  }

  @Test
  fun knowsWhereABodyEnds() {
    val ok = { headers: List<HttpHead.Header> -> HttpHead.response(200, "OK", headers) }
    assertEquals(BodyFraming.Length(12), BodyFraming.response(ok(listOf(header("Content-Length", "12"))), "GET"))
    assertEquals(BodyFraming.None, BodyFraming.response(ok(listOf(header("Content-Length", "12"))), "HEAD"))
    assertEquals(BodyFraming.Chunked, BodyFraming.response(ok(listOf(header("Transfer-Encoding", "gzip, chunked"), header("Content-Length", "12"))), "GET"))
    assertEquals(BodyFraming.UntilClose, BodyFraming.response(ok(emptyList()), "GET"))
    assertEquals(BodyFraming.None, BodyFraming.response(HttpHead.response(304, "Not Modified", listOf(header("Content-Length", "12"))), "GET"))

    val length = BodyTracker(BodyFraming.Length(5))
    assertEquals("abc", length.consume("abc".toByteArray()).decodeToString())
    assertFalse(length.finished)
    assertEquals("de", length.consume("defgh".toByteArray()).decodeToString())
    assertTrue(length.finished)
  }

  @Test
  fun followsChunksHoweverTheyAreCut() {
    val wire = "4;ext=1\r\nWiki\r\n6\r\npedia \r\nE\r\nin \r\n\r\nchunks.\r\n0\r\nTrailer: 1\r\n\r\n".toByteArray()
    for (size in listOf(1, 2, 3, 7, wire.size)) {
      val tracker = BodyTracker(BodyFraming.Chunked)
      var body = EMPTY
      var offset = 0
      while (offset < wire.size) {
        assertFalse(tracker.finished, "ended early, cut every $size")
        body += tracker.consume(wire.copyOfRange(offset, minOf(offset + size, wire.size)))
        offset += size
      }
      assertTrue(tracker.finished, "cut every $size")
      assertEquals("Wikipedia in \r\n\r\nchunks.", body.decodeToString())
    }
    val bad = BodyTracker(BodyFraming.Chunked)
    bad.consume("zz\r\n".toByteArray())
    assertTrue(bad.malformed)
  }

  @Test
  fun readsCookies() {
    assertEquals(listOf("a", "murmur_app"), Cookies.pairs("a=1; murmur_app=s=; b").map { it.first })
    assertEquals("a=1; b=2=3", Cookies.header(Cookies.pairs("a=1;  b=2=3")))
    val cookie = Cookies.parse("murmur_session=1.x; Path=/; Domain=umbrel.local; HttpOnly; Secure; SameSite=Lax")
    assertEquals("murmur_session", cookie?.name)
    assertEquals("1.x", cookie?.value)
    assertEquals(listOf("Path=/", "Domain=umbrel.local", "HttpOnly", "Secure", "SameSite=Lax"), cookie?.attributes)
  }

  /** New here: a head goes back on the wire byte for byte, whatever it held (the Swift writes it back as UTF-8). */
  @Test
  fun aHeadIsWrittenBackByteForByte() {
    val bytes = "HTTP/1.1 200 OK\r\nContent-Disposition: attachment; filename=\"résumé.pdf\"\r\n\r\n".toByteArray(Charsets.UTF_8)
    val parsed = assertIs<HttpHead.Parsed.Head>(HttpHead.parse(bytes))
    assertTrue(parsed.head.serialized.contentEquals(bytes))
  }
}

class AddressTest {
  private fun origins(typed: String): List<String> = Address.candidates(typed).map { it.origin }

  @Test
  fun aNameAloneIsTriedWhereMurmurUsuallyIs() {
    assertEquals(listOf("http://umbrel.local:18793", "https://umbrel.local", "http://umbrel.local:3000", "http://umbrel.local"), origins("umbrel.local"))
    assertEquals(origins("umbrel.local"), origins(" Umbrel.local/ "))
    assertEquals(listOf("http://umbrel.local:18793", "http://umbrel.local", "http://umbrel.local:3000"), origins("http://umbrel.local"))
  }

  @Test
  fun anAddressWithAPortOrASchemeIsTakenAtItsWord() {
    assertEquals(listOf("http://192.168.1.20:3000", "https://192.168.1.20:3000"), origins("192.168.1.20:3000"))
    assertEquals(listOf("https://murmur.example.com"), origins("https://murmur.example.com"))
    assertEquals(listOf("https://murmur.example.com"), origins("murmur.example.com:443"))
    assertEquals(listOf("http://umbrel.local:18793"), origins("http://umbrel.local:18793/chat/abc?x=1#y"))
    assertEquals("http://[fd00::1]:3000", origins("[fd00::1]:3000").first())
  }

  @Test
  fun whatIsNotAnAddressIsNothing() {
    for (typed in listOf("", "   ", "my umbrel", "ftp://umbrel.local", "http://", "umbrel.local:99999", "user@umbrel.local", "a<b>")) {
      assertEquals(emptyList(), origins(typed), typed)
    }
  }

  @Test
  fun anOriginRoundTrips() {
    assertEquals("http://umbrel.local:18793", Upstream.parse("http://umbrel.local:18793")?.origin)
    assertEquals("https://murmur.example.com", Upstream.parse("HTTPS://Murmur.Example.com:443/")?.origin)
    assertEquals("[fd00::1]:3000", Upstream.parse("http://[fd00::1]:3000")?.authority)
    assertNull(Upstream.parse("http://umbrel.local/path"))
    assertNull(Upstream.parse("umbrel.local"))
    assertEquals("http-umbrel.local-18793", Upstream.parse("http://umbrel.local:18793")?.key)
  }
}

class BuildTest {
  @Test
  fun readsABuildOutOfTheWorker() {
    val worker = "// comment\nconst SHELL = {\"version\":\"e663cb5341de\",\"files\":[\"/assets/a-1.js\",\"/icon.svg\"]}\n\nconst KEPT = 'murmur-app-'\n"
    assertEquals(Build("e663cb5341de", listOf("/assets/a-1.js", "/icon.svg")), Build.read(worker))
    assertNull(Build.read("const SHELL = null\n"))
    assertNull(Build.read("const SHELL = {\"version\":\"../x\",\"files\":[]}\n"))
    assertNull(Build.read("const SHELL = {\"version\":\"v\",\"files\":[\"/../etc/passwd\"]}\n"))
  }
}

class HopeTest {
  @Test
  fun aHomeAddressIsKnownFromOneOnTheInternet() {
    for (host in listOf("umbrel.local", "umbrel-2.local", "192.168.1.20", "10.0.0.5", "172.16.4.1", "169.254.1.1", "nas", "[fe80::1]", "[fd00::1]")) {
      assertTrue(Hope.isLocal(host), host)
    }
    for (host in listOf("murmur.example.com", "umbrel.tail1234.ts.net", "8.8.8.8", "172.32.0.1", "localhost", "127.0.0.1", "[::1]", "[2001:db8::1]", "192.168.1")) {
      assertFalse(Hope.isLocal(host), host)
    }
  }

  /** New here (Android's local-network permission): what asks for it, and what doesn't. */
  @Test
  fun whatIsOnTheLocalNetworkAndWhatIsNot() {
    val table = mapOf(
      "100.100.1.1" to false, "100.64.0.1" to false, "machine.tailnet.ts.net" to false, "10.0.2.2" to true, "umbrel.local" to true,
      "umbrel" to true, "192.168.1.5" to true, "172.20.0.1" to true, "172.32.0.1" to false, "8.8.8.8" to false, "localhost" to false,
      "127.0.0.1" to false, "[::1]" to false, "[fe80::1]" to true, "[fd12::1]" to true, "[fc00::1]" to true, "[2001:db8::1]" to false,
    )
    for ((host, local) in table) assertEquals(local, Hope.isLocal(host), host)
  }

  @Test
  fun onMobileDataAloneAHomesMurmurIsNotWaitedFor() {
    assertTrue(Hope.none("umbrel.local", wifi = false, wired = false, other = false))
    assertFalse(Hope.none("umbrel.local", wifi = true, wired = false, other = false))
    // A VPN (Tailscale) may well lead home.
    assertFalse(Hope.none("umbrel.local", wifi = false, wired = false, other = true))
    assertFalse(Hope.none("murmur.example.com", wifi = false, wired = false, other = false))
  }
}
