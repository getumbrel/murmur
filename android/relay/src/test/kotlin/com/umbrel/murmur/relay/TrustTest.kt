package com.umbrel.murmur.relay

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import org.junit.jupiter.api.Assumptions.assumeTrue
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TrustTest : Quick() {
  @Test
  fun readsACertificateOutOfItsPEM() {
    assertNull(Trust.certificate("nonsense"))
    assertNull(Trust.certificate("-----BEGIN CERTIFICATE-----\naGVsbG8=\n-----END CERTIFICATE-----"))
    // (New here: and one that is, as an Umbrel writes it.)
    val authority = Authority.make()
    assertContentEquals(authority.certificate, Trust.certificate(authority.pem))
  }

  @Test
  fun anUmbrelIsReachedOverItsOwnHTTPSAndNothingElseIsTakenForIt() {
    val theirs = Authority.make()
    val another = Authority.make()
    val umbrel = Upstairs(identity = theirs.issue())
    umbrel.answer { request ->
      if (request.path == "/manifest.webmanifest") Reply(200, listOf(header("Content-Type", "application/manifest+json")), "{\"name\":\"Murmur\"}")
      else Reply(302, listOf(header("Location", "https://umbrel.local:2000/app-auth?origin=host&app=murmur&path=%2F")))
    }
    // Its own page, where it says what its authority is.
    val itself = Upstairs()
    itself.answer { request ->
      if (request.path == "/trpc/system.localHttpsIdentity") {
        Reply(200, listOf(header("Content-Type", "application/json")), buildJsonObject {
          putJsonObject("result") { putJsonObject("data") { put("id", "x"); put("caCertificate", theirs.pem) } }
        }.toString())
      } else {
        Reply(404)
      }
    }
    noUmbrelHere()
    Trust.port = itself.port
    val secure = Upstream(true, "127.0.0.1", umbrel.port)

    // The device's own trust knows nothing of it, so the authority is asked for, and holds.
    assertEquals(Probe.Result.Murmur(Found(secure, Where.UMBREL, true, theirs.certificate)), Probe.look(secure, 3_000))

    // Through the relay, trusting that authority alone.
    val relay = relay()
    relay.connect(Found(secure, Where.UMBREL, true, theirs.certificate))
    val page = Page(relay)
    assertEquals(302, page.get("/murmur/session", listOf(header("Origin", "http://${page.host}")))?.status)
    assertEquals(secure.origin, umbrel.requests.lastOrNull()?.get("Origin"))
    assertContentEquals(theirs.certificate, relay.server?.anchor)

    // Something else answering at its address, with a certificate from any other authority, is not their Umbrel.
    val asked = umbrel.requests.size
    relay.connect(Found(secure, Where.UMBREL, true, another.certificate))
    assertNull(page.get("/murmur/session"))
    assertEquals(asked, umbrel.requests.size)
    // The app's own page stands in, and knows it's not that nothing answered.
    assertEquals(503, page.open("/")?.status)
    assertEquals("identity-changed", page.get("/__app/api/state")?.json.string("reach"))
    // Choosing it again is how the person says the new certificate is theirs: the authority is asked for afresh.
    assertEquals(true, page.post("/__app/api/connect", json("origin" to secure.origin))?.json.boolean("ok"))
    assertContentEquals(theirs.certificate, relay.server?.anchor)
    assertEquals(302, page.get("/murmur/session")?.status)
    assertTrue(page.get("/__app/api/state")?.json.isNull("reach"))

    // And without an authority at all, it's a certificate the device doesn't trust.
    Trust.port = 9
    assertEquals(Probe.Result.Unreachable, Probe.look(secure, 2_000))
  }

  /**
   * Against an Umbrel on this network, when one is named: `MURMUR_LIVE_UMBREL=umbrel.local ./gradlew test --tests '*Live*'`.
   * It signs in to nothing: it only asks what a signed-out phone would.
   */
  @Test
  fun liveAnUmbrelOnThisNetworkIsFoundAtItsHTTPS() {
    val host = System.getenv("MURMUR_LIVE_UMBREL")
    assumeTrue(host != null, "No Umbrel named")
    val result = assertIs<Probe.Result.Murmur>(Probe.look(Upstream(false, host!!, Address.UMBREL_PORT)))
    val found = result.found
    assertEquals(Upstream(true, host, Address.UMBREL_PORT), found.upstream)
    assertEquals(Where.UMBREL, found.where)
    assertTrue(found.signIn)
    assertTrue(found.anchor != null)
    // Its sign-in is where umbrelOS sends a signed-out phone, over HTTPS now.
    val relay = relay()
    relay.connect(found)
    val screen = Page(relay).open("/")
    assertEquals(302, screen?.status)
    assertTrue(screen?.head?.get("Location")?.startsWith("https://$host:2000/app-auth?") == true, screen?.head?.get("Location") ?: "")
  }

  // ── New here: `Trust.holds`, which the app also uses for the sign-in page ──

  @Test
  fun aCertificateFromTheAuthorityHoldsAndNothingElseDoes() {
    val theirs = Authority.make()
    val another = Authority.make()
    assertTrue(Trust.holds(theirs.issue().chain, theirs.certificate))
    // Without the authority sent along, and reached by any name.
    assertTrue(Trust.holds(theirs.issue(name = "192.168.1.20").chain.take(1), theirs.certificate))
    // Another Umbrel's.
    assertFalse(Trust.holds(another.issue().chain, theirs.certificate))
    // Another's, sent along with this one's authority to look the part.
    assertFalse(Trust.holds(listOf(another.issue().chain[0], theirs.x509), theirs.certificate))
    // Out of its dates, either way.
    assertFalse(Trust.holds(theirs.issue(from = Instant.parse("2020-01-01T00:00:00Z"), until = Instant.parse("2021-01-01T00:00:00Z")).chain, theirs.certificate))
    assertFalse(Trust.holds(theirs.issue(from = Instant.now().plusSeconds(86_400), until = Instant.now().plusSeconds(2 * 86_400)).chain, theirs.certificate))
    // For something other than a server.
    assertFalse(Trust.holds(theirs.issue(uses = listOf(Authority.CLIENT_AUTH)).chain, theirs.certificate))
    // Saying nothing of what it's for is a server's as much as anything.
    assertTrue(Trust.holds(theirs.issue(uses = null).chain, theirs.certificate))
    // Nothing, and an authority that isn't one.
    assertFalse(Trust.holds(emptyList(), theirs.certificate))
    assertFalse(Trust.holds(theirs.issue().chain, "nonsense".toByteArray()))
  }
}
