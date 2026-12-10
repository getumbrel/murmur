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
    // Bare CR/LF, duplicate Host, and conflicting/signed Content-Length are rejected.
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse("GET / HTTP/1.1\nHost: x\r\n\r\n".toByteArray()))
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse("GET / HTTP/1.1\r\nHost: x\rFoo: bar\r\n\r\n".toByteArray()))
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse("GET / HTTP/1.1\r\nHost: a\r\nHost: b\r\n\r\n".toByteArray()))
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse("POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 5\r\nContent-Length: 6\r\n\r\n".toByteArray()))
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse("POST / HTTP/1.1\r\nHost: a\r\nContent-Length: +5\r\n\r\n".toByteArray()))
    assertEquals(HttpHead.Parsed.Malformed, HttpHead.parse("POST / HTTP/1.1\r\nHost: a\r\nContent-Length: 5, 6\r\n\r\n".toByteArray()))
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
    // Non-chunked Transfer-Encoding still overrides Content-Length (RFC 9112 §6.3).
    assertEquals(BodyFraming.UntilClose, BodyFraming.response(ok(listOf(header("Transfer-Encoding", "gzip"), header("Content-Length", "12"))), "GET"))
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
    // Signed hex chunk sizes, bare LF, and invalid chunk data terminators are rejected.
    val signed = BodyTracker(BodyFraming.Chunked)
    signed.consume("+4\r\nWiki\r\n0\r\n\r\n".toByteArray())
    assertTrue(signed.malformed)
    val badEnd = BodyTracker(BodyFraming.Chunked)
    badEnd.consume("4\r\nWikiXX0\r\n\r\n".toByteArray())
    assertTrue(badEnd.malformed)
    // Trailer lines (> 8 KB) and total trailer bytes (> 64 KB) are capped against OOM.
    val longLine = BodyTracker(BodyFraming.Chunked)
    longLine.consume(("0\r\nX-Big: " + "a".repeat(9 * 1024) + "\r\n\r\n").toByteArray())
    assertTrue(longLine.malformed)
    val bigTotal = BodyTracker(BodyFraming.Chunked)
    val line = "X-Pad: " + "b".repeat(4000) + "\r\n"
    bigTotal.consume(("0\r\n" + line.repeat(20) + "\r\n").toByteArray())
    assertTrue(bigTotal.malformed)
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

class UpstreamTest {
  @Test
  fun anOriginRoundTrips() {
    assertEquals("http://umbrel.local:18793", Upstream.parse("http://umbrel.local:18793")?.origin)
    assertEquals("https://murmur.example.com", Upstream.parse("HTTPS://Murmur.Example.com:443/")?.origin)
    assertEquals("[fd00::1]:3000", Upstream.parse("http://[fd00::1]:3000")?.authority)
    assertNull(Upstream.parse("http://umbrel.local/path"))
    assertNull(Upstream.parse("umbrel.local"))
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
    // Reject CRLF/whitespace, API/internal paths, non-ASCII version, and excessive file counts.
    assertNull(Build.read("const SHELL = {\"version\":\"v1\",\"files\":[\"/a\\r\\nX-Bad: 1\"]}\n"))
    assertNull(Build.read("const SHELL = {\"version\":\"v1\",\"files\":[\"/a b.js\"]}\n"))
    assertNull(Build.read("const SHELL = {\"version\":\"v1\",\"files\":[\"/murmur/session\"]}\n"))
    assertNull(Build.read("const SHELL = {\"version\":\"v1\",\"files\":[\"/hermes/api/sessions\"]}\n"))
    assertNull(Build.read("const SHELL = {\"version\":\"v1\",\"files\":[\"/__app/api/state\"]}\n"))
    assertNull(Build.read("const SHELL = {\"version\":\"v١\",\"files\":[\"/a.js\"]}\n"))
    val tooMany = (1..501).joinToString(",") { "\"/assets/f$it.js\"" }
    assertNull(Build.read("const SHELL = {\"version\":\"v1\",\"files\":[$tooMany]}\n"))
  }

  @Test
  fun readsAndValidatesShellJsonManifest() {
    val h1 = "a".repeat(64)
    val h2 = "b".repeat(64)
    val manifest = """{"version":"abc123","files":[{"path":"/assets/app.js","sha256":"$h1"},{"path":"/index.html","sha256":"$h2"}]}"""
    val parsed = Build.readManifest(manifest)
    assertEquals(Build("abc123", listOf("/assets/app.js"), mapOf("/assets/app.js" to h1, "/index.html" to h2)), parsed)
    // Invalid digest, forbidden path, and duplicate path are rejected.
    assertNull(Build.readManifest("""{"version":"abc123","files":[{"path":"/assets/app.js","sha256":"short"}]}"""))
    assertNull(Build.readManifest("""{"version":"abc123","files":[{"path":"/murmur/session","sha256":"$h1"}]}"""))
    assertNull(Build.readManifest("""{"version":"abc123","files":[{"path":"/assets/app.js","sha256":"$h1"},{"path":"/assets/app.js","sha256":"$h2"}]}"""))
  }
}
