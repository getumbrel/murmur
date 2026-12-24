package com.umbrel.murmur.relay

import java.io.File
import java.nio.file.Files
import java.nio.file.attribute.PosixFilePermissions
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import kotlin.test.AfterTest
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNotEquals
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** The same cases as the iPhone's (ios/MurmurKit/Tests/MurmurKitTests/PushTests.swift), with the same vectors, so the two can't drift apart. */
class PushTest {
  // RFC 8291, Appendix A: the user agent's keys, and the message the application server sent it.
  private val rfcPrivate = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94"
  private val rfcPublic = "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4"
  private val rfcAuth = "BTBZMqHH6r4Tts7J_aSIgg"
  private val rfcBody = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN"

  // Made by Murmur's own server code (`encrypt` in server/web-push.ts, with a fixed salt and sender key): the same
  // vector the iPhone's tests open, and how it was made is written there.
  private val servedPrivate = "t6592OIXwiF_Me2Q4Qih2Y_IsPHC5na5LTdHWV3Bu6U"
  private val servedP256dh = "BGz6gOPZ6MFOyh-ZunieaLT6nu4B6NC_nuQS5_lm8LluAWySviaLs6hNCeEe-uF09GvElf0DgopqPUWR569Z4_Y"
  private val servedAuth = "PmnF1hqqJ0tl_3TP-x51rQ"
  private val servedBody =
    "A1s6KJtcU-kAgRZVvt2twQAAEABBBDw-wa9wu4ZD5bsnrjUadeLBpYfkaK5071m0xINtyGgWFGwVSXfCNI3roDD4rft0kXQHe-FvXwJqsccVMnZ4Bmt0BWU-IsqSOa76SV5NGIEtG2y_TLVHMYykLpKDMeDNZodkl_5plN7QaXdc3Pxv1puOKi5b-LCImZ9_SYBaYiLZH8HfHRdOD2HPzchZRvHk2G0YBeTUtu0nr433jWE1kOJPaDg5nUKeM_lAvFfcpEh5PPt1Bj4BLzgz5SHur0EPxb5oDFyOGFHvcgYG-2tq9MLkReqpjR2YnVXrlM1MiMzytihNuXAtOJwQW2eZA_7IxPdG1wjZ65k--NDrARWm8FNARnelOQ6v0-ik7qnTub2aZzGEEJz47hJgWL6ZsmDAYWzalC_mBikcHZHHlH4DNotTERpZ0kpAE5G1OmwU5ukStX4cKb57Tba6Z4ZoiIjbnwoOlHg1cb0C_n9yBUVlnt02dL3aSk8cgS86djmr_JPiCul4GSHz9-6JZiw-06rNIgdB9_s6WUTMemv9Uo6KzjxT5NGze3gAM_eF6d3_w0ypMx5IP_co2yFM0-iB9WIvwkoz4ko09m1_6g_sDV2Xu9lZVng543Uc9OihUBFqpSQXw_dLHwB7RAwg63jXRyj31nc0DUdG1-S6oH5kXTLpkK1wz2LSSdoBLKJUcR3SqW6okscMkrD_hqwrYHdF2hI"
  private val servedPayload =
    """{"notification":{"title":"Basil","body":"Chickpea and spinach stew with lemon: 25 minutes, one pot.","tag":"murmur:chat:20261208_101500_ab12cd","renotify":true,"timestamp":1765190100000,"navigate":"https://murmur.example/chat/basil/20261208_101500_ab12cd?hermes=h1","icon":"https://murmur.example/icon-192.png","badge":"https://murmur.example/badge-96.png","data":{"id":"n0tE1d000000","href":"/chat/basil/20261208_101500_ab12cd","hermes":"h1"}}}"""

  private fun bytes(text: String) = assertNotNull(Push.unb64(text))
  private val served = Subscription("murmur-1", "k", servedPrivate, servedP256dh, servedAuth)

  private val folders = mutableListOf<File>()

  @AfterTest
  fun tidy() = folders.forEach { it.deleteRecursively() }

  private fun folder() = Files.createTempDirectory("murmur-push").toFile().also { folders += it }

  @Test
  fun opensTheRfcsOwnExample() {
    val opened = Push.decrypt(bytes(rfcBody), bytes(rfcPrivate), bytes(rfcPublic), bytes(rfcAuth))
    assertEquals("When I grow up, I want to be a watermelon", opened.decodeToString())
  }

  @Test
  fun opensWhatMurmursServerSends() {
    val opened = served.decrypt(bytes(servedBody))
    assertEquals(servedPayload, opened.decodeToString())
    val note = assertNotNull(Push.Note.of(opened))
    assertEquals("Basil", note.title)
    assertEquals("Chickpea and spinach stew with lemon: 25 minutes, one pot.", note.body)
    assertEquals("murmur:chat:20261208_101500_ab12cd", note.tag)
    assertEquals("/chat/basil/20261208_101500_ab12cd", note.href)
    assertEquals("h1", note.hermes)
    assertEquals(1765190100000, note.at)
    // A tap opens the chat on the Hermes it's from, as the browser's notification does.
    assertEquals("/chat/basil/20261208_101500_ab12cd?hermes=h1", Push.place(note))
  }

  @Test
  fun refusesWhatWasChangedOrCutShort() {
    val private = bytes(servedPrivate)
    val public = bytes(servedP256dh)
    val auth = bytes(servedAuth)
    val body = bytes(servedBody)
    fun why(body: ByteArray, auth: ByteArray = bytes(servedAuth), private: ByteArray = bytes(servedPrivate)) =
      assertFailsWith<Push.Unopened> { Push.decrypt(body, private, public, auth) }.why

    // Any byte of the record changed, the tag included.
    for (at in listOf(21 + 65, 21 + 65 + 40, body.size - 1)) {
      assertEquals(Push.Failure.UNREADABLE, why(body.copyOf().also { it[at] = (it[at].toInt() xor 1).toByte() }), "byte $at")
    }
    // A different salt, or a different sender's key, is a different key altogether.
    why(body.copyOf().also { it[3] = (it[3].toInt() xor 1).toByte() })
    val other = Keys.make().second
    assertEquals(Push.Failure.UNREADABLE, why(body.copyOf().also { other.copyInto(it, 21) }))
    // Someone else's keys.
    why(body, private = Keys.make().first)
    why(body, auth = ByteArray(16) { 7 })
    // Cut short anywhere: the header, the key, the record.
    for (length in listOf(0, 10, 20, 21, 60, 86, 100, body.size - 1)) why(body.copyOf(length))
    // A key id that isn't a P-256 key.
    assertEquals(Push.Failure.MALFORMED, why(body.copyOf().also { it[20] = 64 }))
    // The key pair, the secret and the body as given open it.
    assertContentEquals(servedPayload.toByteArray(), Push.decrypt(body, private, public, auth))
  }

  @Test
  fun refusesMoreThanOneRecord() {
    // A record size smaller than what follows says another record comes after it.
    val body = bytes(servedBody).also { byteArrayOf(0, 0, 0, 100).copyInto(it, 16) }
    assertEquals(Push.Failure.UNSUPPORTED, assertFailsWith<Push.Unopened> { served.decrypt(body) }.why)
  }

  @Test
  fun aTapOnlyOpensMurmursOwnPaths() {
    assertEquals("/chat/basil/1", Push.place("/chat/basil/1"))
    assertEquals("/group/g?x=1", Push.place("/group/g?x=1"))
    for (elsewhere in listOf(
      null, "", "chat/basil", "//evil.example/x", "https://evil.example/", "javascript:alert(1)", "/\\evil.example",
      "/__app", "/__app/", "/__app/api/forget", "/%5f%5fapp/api/forget", "/murmur", "/murmur/logout", "/hermes", "/hermes/api/sessions",
      "/chat/a\r\nb", "/chat/a\u0000b", "/chat/a\u007fb", "/chat/a%0d%0ab",
    )) {
      assertEquals("/", Push.place(elsewhere), elsewhere.toString())
    }
    fun note(href: String?, hermes: String?) = Push.Note("t", "", null, href, hermes, null)
    assertEquals("/group/g?x=1&hermes=k3f9", Push.place(note("/group/g?x=1", "k3f9")))
    assertEquals("/chat/a/1?hermes=h1#end", Push.place(note("/chat/a/1#end", "h1")))
    // A Hermes id that isn't one, or a place that isn't Murmur's, opens without it.
    assertEquals("/chat/a/1", Push.place(note("/chat/a/1", "h1&x=2")))
    assertEquals("/", Push.place(note("//evil.example", "h1")))
    assertEquals("/", Push.place(note(null, "h1")))
  }

  @Test
  fun aNoteThatIsntOneIsNothing() {
    assertNull(Push.Note.of("{}".toByteArray()))
    assertNull(Push.Note.of("not json".toByteArray()))
    assertNull(Push.Note.of("""{"notification":{"body":"no title"}}""".toByteArray()))
    assertNull(Push.Note.of("""{"notification":{"title":7}}""".toByteArray()))
    assertEquals("", Push.Note.of("""{"notification":{"title":"Wren"}}""".toByteArray())?.body)
  }

  @Test
  fun aNewSignInCannotInheritTheOldKeysEvenIfCleanupNeverRan() {
    val file = File(folder(), "subscriptions")
    val before = Subscriptions(file)
    val legacy = before.subscription("one", "key").first
    val first = before.subscription("one", "key", "first").first
    assertNull(before.subscription(legacy))
    val after = Subscriptions(file)
    assertEquals("first", after.subscription(first)?.owner)
    val second = after.subscription("one", "key", "second").first
    assertNull(after.subscription(first))
    assertEquals(second, Subscriptions(file).subscription("one", "key", "second").first)
  }

  @Test
  fun subscriptionsAreKeptAndFound() {
    val file = File(folder(), "Push/subscriptions.json")
    val store = Subscriptions(file)

    val (id, made) = store.subscription("http://umbrel.local:18793", "push-key-1")
    assertTrue(id.length in 1..32 && id.all { it.isLetterOrDigit() || it == '-' || it == '_' })
    assertEquals(65, bytes(made.p256dh).size)
    assertEquals(4, bytes(made.p256dh)[0].toInt())
    assertEquals(32, bytes(made.privateKey).size)
    assertEquals(16, bytes(made.auth).size)

    // The same each time it's asked for, and from another reader of the same file.
    assertEquals(id, store.subscription("http://umbrel.local:18793", "push-key-1").first)
    val other = Subscriptions(file)
    assertEquals(made, other.subscription(id))

    // What it makes is what a browser's subscription is: Murmur's server encrypts for it, and it opens.
    assertContentEquals("hello".toByteArray(), made.decrypt(encrypt("hello".toByteArray(), made)))

    // A new push key: a new subscription, in place of the old.
    val (renewed, _) = store.subscription("http://umbrel.local:18793", "push-key-2")
    assertNotEquals(id, renewed)
    assertNull(other.subscription(id))

    // Another Murmur's are its own; forgetting one leaves the other, and says which keys went.
    val (elsewhere, _) = store.subscription("http://studio.local:3000", "k")
    assertEquals(setOf(renewed), store.forget("http://umbrel.local:18793"))
    assertEquals(emptySet(), store.forget("http://umbrel.local:18793"))
    assertNull(other.subscription(renewed))
    assertNotNull(other.subscription(elsewhere))
    assertEquals(setOf(elsewhere), other.all?.keys)

    // What the forwarder hands Google is opened with the subscription its key id names; anything else is nothing.
    val mine = assertNotNull(other.subscription(elsewhere))
    // After a downgrade this decoder has the keys but no note to display.
    // Notifications uses its generic fallback in that case.
    val live = Push.b64(encrypt("""{"live":{"state":"gone","tag":"murmur:chat:c"}}""".toByteArray(), mine))
    assertNull(Push.note(mapOf("m" to live, "k" to elsewhere), store))
    val note = Push.b64(encrypt(servedPayload.toByteArray(), mine))
    assertEquals(Push.Opened(assertNotNull(Push.Note.of(servedPayload.toByteArray())), "http://studio.local:3000"), Push.note(mapOf("m" to note, "k" to elsewhere), store))
    assertNull(Push.note(mapOf("m" to note, "k" to renewed), store))
    assertNull(Push.note(mapOf("m" to "not base64!", "k" to elsewhere), store))
    assertNull(Push.note(mapOf("k" to elsewhere), store))
    assertNull(Push.note(mapOf("m" to Push.b64(encrypt(servedPayload.toByteArray(), made)), "k" to elsewhere), store))

    // Only the app reads it.
    assertEquals("rw-------", PosixFilePermissions.toString(Files.getPosixFilePermissions(file.toPath())))
  }

  @Test
  fun aSealedFileNeverHoldsAKeyInTheClear() {
    val file = File(folder(), "subscriptions.json")
    // A stand-in for the Keystore's: a byte flipped, so the file on disk isn't the JSON.
    var opens = true
    val seal = object : Seal {
      override fun close(plain: ByteArray) = plain.map { (it.toInt() xor 0x5a).toByte() }.toByteArray()
      override fun open(sealed: ByteArray) = if (opens) close(sealed) else null
    }
    val store = Subscriptions(file, seal)
    val (id, made) = store.subscription("murmur-1", "k")
    val written = file.readBytes().decodeToString()
    assertTrue(made.privateKey !in written && made.auth !in written && "murmur-1" !in written)
    assertEquals(made, Subscriptions(file, seal).subscription(id))
    // The Keystore's key gone (the app's data cleared from under it, say): as if there were none, and a new one is made.
    opens = false
    assertNull(store.subscription(id))
    // Though which it had can't be said, so none sent to them is taken for a stranger's.
    assertNull(store.all)
    assertNotEquals(id, store.subscription("murmur-1", "k").first)
  }

  @Test
  fun anAddressWithNoKeysLeftIsLeft() {
    assertEquals(emptyMap(), Subscriptions(File(folder(), "none")).all)
    val forwarder = Upstairs()
    var says = 204
    forwarder.answer { Reply(says, emptyList(), "") }
    try {
      val address = "${forwarder.upstream.origin}/fcm/token:of-this-device/key"
      assertTrue(Push.leave(address))
      assertEquals("DELETE /fcm/token:of-this-device/key HTTP/1.1", forwarder.requests.single().startLine)
      // One from before this, which doesn't know how.
      says = 404
      assertFalse(Push.leave(address))
    } finally {
      forwarder.stop()
    }
    assertFalse(Push.leave("${forwarder.upstream.origin}/fcm/token/key"))
    assertFalse(Push.leave("null/fcm/token/key"))
  }

  @Test
  fun hkdfGuardsSingleBlockLength() {
    assertFailsWith<IllegalArgumentException> { Push.hkdf(ByteArray(32), ByteArray(16), ByteArray(4), 0) }
    assertFailsWith<IllegalArgumentException> { Push.hkdf(ByteArray(32), ByteArray(16), ByteArray(4), 33) }
  }

  /** RFC 8291's sending side, as server/web-push.ts does it, for keys made here. */
  private fun encrypt(payload: ByteArray, to: Subscription): ByteArray {
    val receiver = bytes(to.p256dh)
    val (senderPrivate, sender) = Keys.make()
    val shared = KeyAgreement.getInstance("ECDH").run {
      init(Keys.private(senderPrivate))
      doPhase(Keys.public(receiver), true)
      generateSecret()
    }
    val salt = ByteArray(16).also(SecureRandom()::nextBytes)
    val ikm = Push.hkdf(shared, bytes(to.auth), "WebPush: info\u0000".toByteArray() + receiver + sender, 32)
    val key = Push.hkdf(ikm, salt, "Content-Encoding: aes128gcm\u0000".toByteArray(), 16)
    val nonce = Push.hkdf(ikm, salt, "Content-Encoding: nonce\u0000".toByteArray(), 12)
    val sealed = Cipher.getInstance("AES/GCM/NoPadding").run {
      init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
      doFinal(payload + byteArrayOf(2))
    }
    return salt + byteArrayOf(0, 0, 0x10, 0, 65) + sender + sealed
  }
}
