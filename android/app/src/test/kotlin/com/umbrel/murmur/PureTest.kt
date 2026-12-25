package com.umbrel.murmur

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.util.concurrent.atomic.AtomicInteger
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The parts of the app that are arithmetic and words, with no device to ask. */
class ShapeTest {
  @Test
  fun aSeamlessFoldGetsRoomEitherSide() {
    // A crease 1080 device pixels from the left of a 2208-wide window, at density 2.625: 411.4 CSS pixels in.
    val fold = Fold.of("vertical", 1080, 1080, 0, 2208, 2.625f)
    assertEquals("vertical", fold?.axis)
    assertEquals(1080 / 2.625 - 12, fold!!.start, 0.001)
    assertEquals(24.0, fold.size, 0.001)
  }

  @Test
  fun aHingeKeepsItsOwnWidthAndIsMeasuredInTheWebViewsFrame() {
    // A 40px hinge across the middle; the web view starts 100px down (under a bar, say).
    val fold = Fold.of("horizontal", 900, 940, 100, 1600, 2f)!!
    assertEquals(800 / 2.0 - 12, fold.start, 0.001)
    assertEquals(40 / 2.0 + 24, fold.size, 0.001)
  }

  @Test
  fun aFoldTheWebViewDoesntReachIsNone() {
    assertNull(Fold.of("vertical", 1200, 1200, 0, 1000, 2f))
    assertNull(Fold.of("horizontal", 10, 20, 100, 1000, 2f))
  }

  @Test
  fun theScriptSetsTheFoldOrTakesItOff() {
    val on = Shape.script(Fold("vertical", 401.5, 64.0))
    assertTrue(on.contains("const fold = 'vertical'"))
    assertTrue(on.contains("['--fold-start', '401.5px']"))
    assertTrue(on.contains("['--fold-size', '64.0px']"))
    val off = Shape.script(null)
    assertTrue(off.contains("const fold = null"))
    assertTrue(off.contains("['--fold-start', null]"))
  }
}

class PageTest {
  @Test
  fun aMurmursStorageIsItsOwnIdTheSameEveryTime() {
    val id = "c3".repeat(32)
    assertEquals(id, Page(Page.Kind.Murmur(id), "/").profile)
    assertEquals(id, Page(Page.Kind.Murmur(id), "/chat/abc", turn = 4).profile)
    assertEquals("shell", Page(Page.Kind.Shell, "/__app/").profile)
    // Another Murmur is other storage: one Murmur's chats never meet another's.
    assertTrue(Page(Page.Kind.Murmur("ab".repeat(32)), "/").profile != id)
  }
}

class FilesTest {
  @Test
  fun aFileIsNamedAsThePageNamedIt() {
    assertEquals("Lisbon in May.md", Files.fileName("Lisbon in May.md", "md"))
    assertEquals("chart.png", Files.fileName("chart", "png"))
    assertEquals("notes", Files.fileName("notes", null))
  }

  @Test
  fun nothingInANameLeadsOutOfItsFolderOrTroublesAFileSystem() {
    assertEquals("passwd", Files.fileName("../../etc/passwd", null))
    assertEquals("report.pdf", Files.fileName("C:\\Users\\me\\report.pdf", null))
    assertEquals("ab.txt", Files.fileName("a\u0000b?.txt", null))
    assertEquals("what is this.txt", Files.fileName("what: is* this.txt", null))
    assertEquals("Download.bin", Files.fileName("...", "bin"))
    assertEquals("Download", Files.fileName(null, null))
    assertEquals("Download.jpg", Files.fileName("  ", "jpg"))
  }

  @Test
  fun aLongNameKeepsItsExtension() {
    val name = Files.fileName("x".repeat(300) + ".csv", null)
    assertEquals(120, name.length)
    assertTrue(name.endsWith(".csv"))
  }

  @Test
  fun aBatchIsAPagesRandomIdAndNothingElse() {
    assertTrue(Files.isBatch("1b4e28ba-2fa1-41d2-883f-0016d3cca427"))
    assertFalse(Files.isBatch("../../../../data/data/com.umbrel.murmur"))
    assertFalse(Files.isBatch(""))
  }
}

class TextScaleTest {
  @Test
  fun theDevicesTextSizeIsTheScaleUpToTheLargestEverydaySize() {
    assertEquals(1.0, Bridge.textScale(1f), 0.0001)
    assertEquals(0.85, Bridge.textScale(0.85f), 0.0001)
    assertEquals(1.15, Bridge.textScale(1.15f), 0.0001)
    assertEquals(1.3, Bridge.textScale(1.3f), 0.0001)
    assertEquals(23.0 / 17, Bridge.textScale(1.5f), 0.0001)
    assertEquals(23.0 / 17, Bridge.textScale(2f), 0.0001)
    assertEquals("1.353", Bridge.scale(Bridge.textScale(2f)))
  }
}

class DownloadTest {
  private val relay = "http://127.0.0.1:28687"

  @Test
  fun onlyTheRelaysOwnAddressIsFetchedWithTheAppsCookie() {
    assertTrue(Files.isRelays("http://127.0.0.1:28687/hermes/api/fs/file?path=a.csv", relay))
    assertTrue(Files.isRelays("http://127.0.0.1:28687/", relay))
    assertFalse(Files.isRelays("http://127.0.0.1:28688/x", relay))
    assertFalse(Files.isRelays("https://127.0.0.1:28687/x", relay))
    assertFalse(Files.isRelays("http://localhost:28687/x", relay))
    assertFalse(Files.isRelays("http://evil@127.0.0.1:28687/x", relay))
    assertFalse(Files.isRelays("http://127.0.0.1.evil.example:28687/x", relay))
    assertFalse(Files.isRelays("http://10.0.2.2:3222/x", relay))
    assertFalse(Files.isRelays("not an address", relay))
  }

  @Test
  fun thePagesNameWinsWhereItGaveOne() {
    assertEquals("Trip plan.csv", Files.downloadName("Trip plan.csv", "file.csv"))
    assertEquals("file.csv", Files.downloadName("", "file.csv"))
    assertEquals("file.csv", Files.downloadName("  ", "file.csv"))
    assertEquals("file.csv", Files.downloadName(null, "file.csv"))
  }
}

class KindTest {
  @Test
  fun aDeviceIsListedByTheNameThePersonGaveItElseByMakerAndModelNeverByABuildsOwnWord() {
    assertEquals("Craig’s phone", deviceName("  Craig’s phone ", "Google", "Pixel 9", "phone"))
    assertEquals("Google Pixel 9", deviceName(null, "Google", "Pixel 9", "phone"))
    assertEquals("Samsung SM-S931B", deviceName("", "samsung", "SM-S931B", "phone"))
    assertEquals("Galaxy Tab S10", deviceName(null, "unknown", "Galaxy Tab S10", "tablet"))
    // An emulator says its build's word for itself, as its name and as its model.
    assertEquals("Android phone", deviceName("sdk_gphone64_arm64", "Google", "sdk_gphone64_arm64", "phone"))
    assertEquals("Google Pixel Tablet", deviceName("sdk_gtablet_x86_64", "Google", "Pixel Tablet", "tablet"))
  }

  @Test
  fun aDeviceWithAHingeIsAPhoneHoweverLargeItOpens() {
    assertEquals("phone", kind(hinge = true, widthPx = 2076, heightPx = 2152, density = 2.4375f))
    assertEquals("phone", kind(hinge = true, widthPx = 1080, heightPx = 2424, density = 2.625f))
  }

  @Test
  fun withoutOneItsATabletFrom600dpOnTheSmallerSide() {
    assertEquals("phone", kind(hinge = false, widthPx = 1080, heightPx = 2424, density = 2.625f))
    assertEquals("phone", kind(hinge = false, widthPx = 720, heightPx = 1560, density = 2f))
    assertEquals("tablet", kind(hinge = false, widthPx = 1600, heightPx = 2560, density = 2f))
    assertEquals("tablet", kind(hinge = false, widthPx = 2560, heightPx = 1600, density = 2f))
    assertEquals("tablet", kind(hinge = false, widthPx = 1200, heightPx = 1920, density = 2f))
    assertEquals("phone", kind(hinge = false, widthPx = 1198, heightPx = 1920, density = 2f))
  }
}

class DefaultNetworkTest {
  @Test
  fun aHandoffNeedsNoOfflineMomentAndALateLossDoesNotUndoIt() {
    val path = DefaultNetwork(Result.success("wifi"))
    assertFalse(path.available("wifi"))
    assertTrue(path.available("mobile"))
    assertFalse(path.lost("wifi"))
    assertEquals(true, path.online)
    assertTrue(path.lost("mobile"))
    assertEquals(false, path.online)
    assertTrue(path.available("mobile"))
    assertEquals(true, path.online)
  }
}

/** The carrier's connections (Ways), with connections stood in for by numbered objects. */
class WaysTest {
  private class Made(val number: Int) {
    @Volatile
    var closed = false
  }

  private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Default)
  private val count = AtomicInteger()
  private val ways = Ways<Made>(scope) { it.closed = true }

  private fun made() = Made(count.incrementAndGet())

  /** As the app does it: on screen and online, with a connection that has nothing to say, unless told otherwise. */
  private suspend fun preconnect(current: () -> Boolean = { true }, good: suspend (Made) -> Boolean = { false }, connect: suspend () -> Made = ::made) =
    ways.preconnect("a", current, good, ways::rest, connect)

  @Test
  fun preconnectingAndTheFirstRequestShareOneDial() = runBlocking {
    val started = CompletableDeferred<Unit>()
    val finish = CompletableDeferred<Unit>()
    val connecting = async {
      preconnect {
        started.complete(Unit)
        finish.await()
        made()
      }
    }
    started.await()
    val request = async { ways.get("a", 1_000) { made() } }
    finish.complete(Unit)
    assertTrue(connecting.await())
    assertEquals(1, request.await().number)
    assertEquals(1, count.get())
  }

  @Test
  fun preconnectingLeavesAGoodConnectionAlone() = runBlocking {
    val existing = ways.get("a", 1_000) { made() }
    assertFalse(preconnect(good = { it === existing }) { error("already connected") })
    assertTrue(ways.get("a", 1_000) { made() } === existing)
    assertFalse(existing.closed)
  }

  @Test
  fun aConnectionThatIsNoGoodGoesWithAllTheOthersBeforeANewOneIsMade() = runBlocking {
    val old = ways.get("a", 1_000) { made() }
    val other = ways.get("b", 1_000) { made() }
    assertTrue(preconnect {
      assertTrue(old.closed && other.closed)
      made()
    })
    assertEquals(3, ways.get("a", 1_000) { error("already replaced") }.number)
  }

  @Test
  fun oneThatWasBeingMadeIsStartedAgainAndItsRequestWaitsForThat() = runBlocking {
    val begun = CompletableDeferred<Unit>()
    val request = async(Dispatchers.Default) {
      // (Started again, it may be this one that dials.)
      ways.get("a", 2_000) { if (begun.complete(Unit)) awaitCancellation() else made() }
    }
    begun.await()
    assertTrue(preconnect())
    assertEquals(1, request.await().number)
    assertEquals(1, count.get())
  }

  @Test
  fun offTheScreenOrOfflineNothingChanges() = runBlocking {
    val old = ways.get("a", 1_000) { made() }
    assertFalse(preconnect(current = { false }, good = { error("not asked") }))
    // Nor when it goes offline while the connection is being asked.
    var online = true
    assertFalse(preconnect(current = { online }, good = { online = false; false }))
    assertFalse(old.closed)
    assertEquals(1, count.get())
  }

  @Test
  fun oneThatARequestReplacedWhileItWasAskedIsLeftAtThat() = runBlocking {
    val old = ways.get("a", 1_000) { made() }
    assertTrue(preconnect(good = { ways.drop("a", it); ways.get("a", 1_000) { made() }; false }) { error("already replaced") })
    assertTrue(old.closed)
    val new = ways.get("a", 1_000) { error("already replaced") }
    assertEquals(2, new.number)
    assertFalse(new.closed)
  }

  @Test
  fun requestsForOneMurmurShareTheConnectionBeingMade() = runBlocking {
    val all = (1..8).map { async(Dispatchers.Default) { ways.get("a", 5_000) { delay(300); made() } } }.awaitAll()
    assertEquals(1, count.get())
    assertTrue(all.all { it === all[0] })
    // And the one made carries the next at once.
    assertTrue(ways.get("a", 50) { made() } === all[0])
    assertEquals(1, count.get())
  }

  @Test
  fun aSlowMurmurHoldsNoOtherUp() = runBlocking {
    val slow = async(Dispatchers.Default) { runCatching { ways.get("a", 2_000) { delay(1_500); made() } } }
    delay(50)
    val started = System.nanoTime()
    ways.get("b", 1_000) { made() }
    assertTrue((System.nanoTime() - started) / 1_000_000 < 300)
    slow.await()
    Unit
  }

  @Test
  fun nobodyWaitsLongerThanTheirOwnTime() = runBlocking {
    val first = async(Dispatchers.Default) { runCatching { ways.get("a", 1_500) { delay(10_000); made() } } }
    delay(100)
    val started = System.nanoTime()
    val second = runCatching { ways.get("a", 300) { made() } }
    val waited = (System.nanoTime() - started) / 1_000_000
    assertTrue(second.exceptionOrNull() is TimeoutCancellationException)
    assertTrue(waited in 250..700, "waited $waited ms")
    assertTrue(first.await().exceptionOrNull() is TimeoutCancellationException)
    // The second waited for the first's connection rather than making its own.
    assertEquals(0, count.get())
  }

  @Test
  fun aConnectionThatFailedIsTriedAfreshNextTime() = runBlocking {
    val failed = (1..3).map { async(Dispatchers.Default) { runCatching { ways.get("a", 2_000) { delay(100); error("nothing there") } } } }.awaitAll()
    assertTrue(failed.all { it.isFailure })
    assertEquals(1, ways.get("a", 1_000) { made() }.number)
  }

  @Test
  fun oneMadeAfterItsAskerGaveUpIsKeptForTheNext() = runBlocking {
    assertTrue(runCatching { ways.get("a", 600) { delay(300); made() } }.isSuccess)
    val gaveUp = runCatching { ways.get("b", 100) { delay(300); made() } }
    assertTrue(gaveUp.isFailure)
    // (Its connecting has its asker's own time, 100 ms here, so it gives up too.)
    val next = ways.get("b", 1_000) { made() }
    assertEquals(2, next.number)
  }

  @Test
  fun aConnectionFoundGoneIsLetGoAndReplaced() = runBlocking {
    val first = ways.get("a", 1_000) { made() }
    ways.drop("a", first)
    assertTrue(first.closed)
    val second = ways.get("a", 1_000) { made() }
    assertTrue(second !== first)
    // Dropped again by someone holding the old one: the new one stays.
    ways.drop("a", first)
    assertFalse(second.closed)
    assertTrue(ways.get("a", 1_000) { made() } === second)
  }

  @Test
  fun restingLetsEverythingGoEvenWhatsBeingMade() = runBlocking {
    val kept = ways.get("a", 1_000) { made() }
    val begun = CompletableDeferred<Unit>()
    val late = CompletableDeferred<Made>()
    val request = async(Dispatchers.Default) {
      ways.get("b", 2_000) {
        // The first one can't be called off any more: it arrives all the same.
        if (begun.complete(Unit)) withContext(NonCancellable) { delay(100); made().also(late::complete) } else made()
      }
    }
    begun.await()
    ways.rest()
    assertTrue(kept.closed)
    val next = request.await()
    val old = late.await()
    assertTrue(next !== old)
    withTimeout(1_000) { while (!old.closed) delay(10) }
    // Nothing old is handed out.
    assertTrue(ways.get("b", 1_000) { error("already made") } === next)
    assertFalse(next.closed)
    assertTrue(ways.get("a", 1_000) { made() } !== kept)
  }
}

/** The process check matches the very connection: both ends' addresses and ports (OwnSockets.same). */
class OwnSocketsTest {
  private fun at(address: String, port: Int) = java.net.InetSocketAddress(java.net.InetAddress.getByName(address), port)

  @Test
  fun theSameAddressAndPortIsTheSameEnd() {
    assertTrue(OwnSockets.same(at("127.0.0.1", 41000), at("127.0.0.1", 41000)))
  }

  @Test
  fun anotherLoopbackAddressAtTheSamePortIsNot() {
    assertFalse(OwnSockets.same(at("127.0.0.2", 41000), at("127.0.0.1", 41000)))
    assertFalse(OwnSockets.same(at("::1", 41000), at("127.0.0.1", 41000)))
  }

  @Test
  fun anIPv4AddressInsideAnIPv6OneIsTheSame() {
    val mapped = java.net.InetSocketAddress(java.net.Inet6Address.getByAddress(null, byteArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, -1, 127, 0, 0, 1), null as java.net.NetworkInterface?), 41000)
    assertTrue(OwnSockets.same(mapped, at("127.0.0.1", 41000)))
    assertTrue(OwnSockets.same(at("127.0.0.1", 41000), mapped))
    val mappedOther = java.net.InetSocketAddress(java.net.Inet6Address.getByAddress(null, byteArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, -1, 127, 0, 0, 2), null as java.net.NetworkInterface?), 41000)
    assertFalse(OwnSockets.same(mappedOther, at("127.0.0.1", 41000)))
  }

  @Test
  fun anotherPortIsNot() {
    assertFalse(OwnSockets.same(at("127.0.0.1", 41001), at("127.0.0.1", 41000)))
  }

  private fun sockaddrIn(port: Int, ip: ByteArray, family: Int = OwnSockets.AF_INET, bigEndianFamily: Boolean = false): ByteArray {
    val buf = ByteArray(16)
    if (bigEndianFamily) {
      buf[0] = ((family ushr 8) and 0xff).toByte()
      buf[1] = (family and 0xff).toByte()
    } else {
      buf[0] = (family and 0xff).toByte()
      buf[1] = ((family ushr 8) and 0xff).toByte()
    }
    buf[2] = ((port ushr 8) and 0xff).toByte()
    buf[3] = (port and 0xff).toByte()
    ip.copyInto(buf, 4)
    return buf
  }

  private fun sockaddrIn6(port: Int, ip6: ByteArray, family: Int = OwnSockets.AF_INET6, bigEndianFamily: Boolean = false): ByteArray {
    val buf = ByteArray(28)
    if (bigEndianFamily) {
      buf[0] = ((family ushr 8) and 0xff).toByte()
      buf[1] = (family and 0xff).toByte()
    } else {
      buf[0] = (family and 0xff).toByte()
      buf[1] = ((family ushr 8) and 0xff).toByte()
    }
    buf[2] = ((port ushr 8) and 0xff).toByte()
    buf[3] = (port and 0xff).toByte()
    ip6.copyInto(buf, 8)
    return buf
  }

  @Test
  fun parsesSockaddrInAndSockaddrIn6Buffers() {
    val v4 = OwnSockets.parseSockaddr(sockaddrIn(28687, byteArrayOf(127, 0, 0, 1)), 16, bigEndianFamily = false)
    assertEquals(at("127.0.0.1", 28687), v4)
    // High-bit port (> 32767) is read as unsigned 16-bit big-endian.
    val highPort = OwnSockets.parseSockaddr(sockaddrIn(54321, byteArrayOf(127, 0, 0, 1)), 16, bigEndianFamily = false)
    assertEquals(at("127.0.0.1", 54321), highPort)
    // Big-endian family encoding also parses cleanly when requested.
    val v4Be = OwnSockets.parseSockaddr(sockaddrIn(28687, byteArrayOf(127, 0, 0, 1), bigEndianFamily = true), 16, bigEndianFamily = true)
    assertEquals(at("127.0.0.1", 28687), v4Be)

    // IPv6 loopback ::1.
    val v6Loop = byteArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1)
    val parsedV6 = OwnSockets.parseSockaddr(sockaddrIn6(41000, v6Loop), 28, bigEndianFamily = false)
    assertEquals(at("::1", 41000), parsedV6)
    assertTrue(OwnSockets.same(parsedV6!!, at("::1", 41000)))
    assertFalse(OwnSockets.same(parsedV6, at("127.0.0.1", 41000)))

    // IPv4-mapped IPv6 ::ffff:127.0.0.1 matches plain 127.0.0.1.
    val mapped = byteArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, -1, 127, 0, 0, 1)
    val parsedMapped = OwnSockets.parseSockaddr(sockaddrIn6(41000, mapped), 28, bigEndianFamily = false)
    assertTrue(OwnSockets.same(parsedMapped!!, at("127.0.0.1", 41000)))
    val mappedOther = byteArrayOf(0, 0, 0, 0, 0, 0, 0, 0, 0, 0, -1, -1, 127, 0, 0, 2)
    val parsedMappedOther = OwnSockets.parseSockaddr(sockaddrIn6(41000, mappedOther), 28, bigEndianFamily = false)
    assertFalse(OwnSockets.same(parsedMappedOther!!, at("127.0.0.1", 41000)))

    // Non-IP families and truncated lengths return null.
    assertNull(OwnSockets.parseSockaddr(sockaddrIn(28687, byteArrayOf(127, 0, 0, 1), family = 1), 16, bigEndianFamily = false))
    assertNull(OwnSockets.parseSockaddr(sockaddrIn(28687, byteArrayOf(127, 0, 0, 1)), 7, bigEndianFamily = false))
    assertNull(OwnSockets.parseSockaddr(sockaddrIn6(41000, v6Loop), 23, bigEndianFamily = false))
    assertNull(OwnSockets.parseSockaddr(ByteArray(1), 1, bigEndianFamily = false))
    assertNull(OwnSockets.parseSockaddr(ByteArray(16), 32, bigEndianFamily = false))
  }
}

class CameraOfferTest {
  @Test
  fun theAppsOwnPageOnADeviceWithACamera() {
    assertTrue(Bridge.offersCamera(murmurPage = false, feature = true, cameras = 1))
  }

  @Test
  fun neverMurmursOwnPage() {
    assertFalse(Bridge.offersCamera(murmurPage = true, feature = true, cameras = 2))
  }

  @Test
  fun notOnADeviceWithoutOne() {
    assertFalse(Bridge.offersCamera(murmurPage = false, feature = false, cameras = 0))
    // An emulator whose system says it has a camera but that has none to show.
    assertFalse(Bridge.offersCamera(murmurPage = false, feature = true, cameras = 0))
  }
}

class RatingTest {
  @Test
  fun aCardCameUpOnlyIfItCoveredTheWindowAndStayed() {
    assertTrue(ratingCameUp(covered = true, ms = RATING_GLANCE_MS))
    // Play covers the window for a moment even when it shows nothing.
    assertFalse(ratingCameUp(covered = true, ms = 300))
    assertFalse(ratingCameUp(covered = false, ms = 9000))
  }
}
