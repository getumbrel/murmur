// Notifications with the app closed: the Kotlin twin of ios/MurmurKit's Push.swift.
//
// Murmur's server encrypts each note for one device and posts it to that device's push address, as it does for a
// browser (server/web-push.ts). A web view has no push of its own, so the app signs up the way a browser does: a key
// pair and a secret for each Murmur, and an address at a small forwarder (push/) that hands the ciphertext to Google.
// On the phone, the app finds the keys by the id in the address and opens the note here. The forwarder and Google only
// ever carry ciphertext.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.math.BigInteger
import java.net.HttpURLConnection
import java.net.URI
import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.SecureRandom
import java.security.interfaces.ECPrivateKey
import java.security.interfaces.ECPublicKey
import java.security.spec.ECGenParameterSpec
import java.security.spec.ECParameterSpec
import java.security.spec.ECPoint
import java.security.spec.ECPrivateKeySpec
import java.security.spec.ECPublicKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

public object Push {
  /** Why a body couldn't be opened. */
  public enum class Failure {
    /** Not a body Murmur's server would send. */
    MALFORMED,

    /** More than one record, or a record that says more follow: Murmur sends one, and a guess here would show the wrong thing. */
    UNSUPPORTED,

    /** Not for these keys, or changed on the way. */
    UNREADABLE,
  }

  public class Unopened(public val why: Failure) : Exception(why.name)

  /**
   * RFC 8291 (`aes128gcm`, RFC 8188): the inverse of `encrypt` in server/web-push.ts. A body is a header (the salt, the
   * record size, and the sender's one-time public key as the key id), then one record sealed with a key both sides can
   * work out. `receiver` is this device's public key (65 bytes, uncompressed), which goes into the key's derivation.
   */
  public fun decrypt(body: ByteArray, privateKey: ByteArray, receiver: ByteArray, auth: ByteArray): ByteArray {
    if (body.size < 21) throw Unopened(Failure.MALFORMED)
    val salt = body.copyOfRange(0, 16)
    val recordSize = body.copyOfRange(16, 20).fold(0L) { n, b -> n shl 8 or (b.toLong() and 0xff) }
    val idLength = body[20].toInt() and 0xff
    // The key id is the sender's key, uncompressed: anything else isn't Web Push.
    if (idLength != 65 || body.size < 21 + idLength + 16 + 1 || recordSize < 18) throw Unopened(Failure.MALFORMED)
    val record = body.copyOfRange(21 + idLength, body.size)
    if (record.size > recordSize) throw Unopened(Failure.UNSUPPORTED)
    val sender = body.copyOfRange(21, 21 + idLength)

    val shared = try {
      KeyAgreement.getInstance("ECDH").run {
        init(Keys.private(privateKey))
        doPhase(Keys.public(sender), true)
        generateSecret()
      }
    } catch (_: Exception) {
      throw Unopened(Failure.MALFORMED)
    }
    val ikm = hkdf(shared, auth, "WebPush: info\u0000".toByteArray() + receiver + sender, 32)
    val key = hkdf(ikm, salt, "Content-Encoding: aes128gcm\u0000".toByteArray(), 16)
    val nonce = hkdf(ikm, salt, "Content-Encoding: nonce\u0000".toByteArray(), 12)

    val opened = try {
      Cipher.getInstance("AES/GCM/NoPadding").run {
        init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        doFinal(record)
      }
    } catch (_: Exception) {
      throw Unopened(Failure.UNREADABLE)
    }
    // The padding: zeros after a delimiter, which is 2 for the last record.
    val end = opened.indexOfLast { it.toInt() != 0 }
    if (end < 0) throw Unopened(Failure.MALFORMED)
    if (opened[end].toInt() != 2) throw Unopened(if (opened[end].toInt() == 1) Failure.UNSUPPORTED else Failure.MALFORMED)
    return opened.copyOfRange(0, end)
  }

  /** HKDF-SHA256 (RFC 5869), for up to one block of output, which is all Web Push asks for. */
  internal fun hkdf(ikm: ByteArray, salt: ByteArray, info: ByteArray, length: Int): ByteArray {
    require(length in 1..32) { "HKDF length must be in 1..32, got $length" }
    val prk = Mac.getInstance("HmacSHA256").run {
      init(SecretKeySpec(if (salt.isEmpty()) ByteArray(32) else salt, "HmacSHA256"))
      doFinal(ikm)
    }
    return Mac.getInstance("HmacSHA256").run {
      init(SecretKeySpec(prk, "HmacSHA256"))
      update(info)
      doFinal(byteArrayOf(1))
    }.copyOf(length)
  }

  // ── What a note says ──────────────────────────────────────────────────────

  /** A note as Murmur's server sends it (`payloadFor` in server/notifications.ts): what's shown, and where a tap goes. */
  public data class Note(
    val title: String,
    val body: String,
    /** One per chat or group, so one chat's notes go together, a newer in place of an older. */
    val tag: String?,
    /** Where a tap goes, as its own Hermes writes it. */
    val href: String?,
    /** The Hermes it's from. */
    val hermes: String?,
    /** When it was sent, in milliseconds since 1970. */
    val at: Long?,
  ) {
    public companion object {
      /** The note in what Murmur's server sent, or null when it isn't one. */
      public fun of(payload: ByteArray): Note? {
        val note = try {
          Json.parseToJsonElement(payload.decodeToString()).jsonObject["notification"] as? JsonObject
        } catch (_: Exception) {
          null
        } ?: return null
        val title = note.text("title")?.takeIf { it.isNotEmpty() } ?: return null
        val data = note["data"] as? JsonObject
        return Note(
          title = title,
          body = note.text("body") ?: "",
          tag = note.text("tag"),
          href = data?.text("href"),
          hermes = data?.text("hermes"),
          at = (note["timestamp"] as? JsonPrimitive)?.takeIf { !it.isString }?.content?.toDoubleOrNull()?.toLong(),
        )
      }

      private fun JsonObject.text(key: String): String? = (this[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
    }
  }

  /** What a note carries, opened: the note, and which Murmur sent it. */
  public data class Opened(val note: Note, val murmur: String)

  /**
   * What a message from the forwarder carries (push/fcm.ts: `m`, the body as Murmur's server sent it, base64url; `k`,
   * the key id in the address it was sent to), opened with that subscription. Null when it isn't one, or can't be opened.
   */
  public fun note(data: Map<String, String>, subscriptions: Subscriptions): Opened? {
    val subscription = data["k"]?.let { subscriptions.subscription(it) } ?: return null
    return note(data, subscription)
  }

  /** Opens a message from the forwarder using an already-loaded subscription. */
  public fun note(data: Map<String, String>, subscription: Subscription): Opened? {
    val body = data["m"]?.let { unb64(it) } ?: return null
    val note = try {
      Note.of(subscription.decrypt(body))
    } catch (_: Unopened) {
      null
    } ?: return null
    return Opened(note, subscription.murmur)
  }

  /** Where a tap may open: a path of Murmur's own (never `//`, another host, control bytes, or internal/API routes). Anything else is Murmur's home. */
  public fun place(href: String?): String {
    if (href == null || !href.startsWith("/") || href.startsWith("//") || href.contains('\\') || href.length > 2048) return "/"
    if (href.any { it.code < 0x20 || it.code == 0x7f }) return "/"
    val rawPath = href.substringBefore('?').substringBefore('#').lowercase()
    val decoded = Query.decode(rawPath)?.lowercase() ?: return "/"
    if (decoded.startsWith("//") || decoded.contains('\\') || decoded.any { it.code < 0x20 || it.code == 0x7f }) return "/"
    for (blocked in listOf("/__app", "/murmur", "/hermes")) {
      if (rawPath == blocked || rawPath.startsWith("$blocked/") || decoded == blocked || decoded.startsWith("$blocked/")) return "/"
    }
    return href
  }

  /**
   * Where a tap opens, with the Hermes it's from, as the link a browser's notification opens does (`navigate`, with
   * `?hermes=`): a Murmur with more than one Hermes opens the chat on the right one.
   */
  public fun place(note: Note): String {
    val path = place(note.href)
    val hermes = note.hermes?.takeIf { it.isNotEmpty() && it.all { c -> c.isLetterOrDigit() && c.code < 128 } } ?: return path
    if (path == "/" && note.href != "/") return path
    val supplied = path.substringAfter('?', "").substringBefore('#').split('&').filter { it.startsWith("hermes=") }
    if (supplied.isNotEmpty()) return if (supplied.singleOrNull() == "hermes=$hermes") path else "/"
    val hash = path.indexOf('#').let { if (it < 0) path.length else it }
    val (before, after) = path.substring(0, hash) to path.substring(hash)
    return before + (if ('?' in before) "&" else "?") + "hermes=" + hermes + after
  }

  /**
   * Leaves an address at the forwarder, whose keys this device no longer has (push/README.md, "Leaving"). It turns away
   * what's still sent there, so the Murmur sending it forgets this device. True once the forwarder has said it will.
   */
  public fun leave(address: String): Boolean = try {
    val connection = URI(address).toURL().openConnection() as HttpURLConnection
    try {
      connection.requestMethod = "DELETE"
      connection.instanceFollowRedirects = false
      connection.connectTimeout = PATIENCE_MS
      connection.readTimeout = PATIENCE_MS
      connection.responseCode == 204
    } finally {
      connection.disconnect()
    }
  } catch (_: Exception) {
    false
  }

  private const val PATIENCE_MS = 10_000

  internal fun b64(data: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(data)

  /** Base64url, with or without its padding (as Murmur's server and a push payload write it). Null when it isn't. */
  public fun unb64(text: String): ByteArray? =
    if (!text.all { it.isLetterOrDigit() && it.code < 128 || it == '-' || it == '_' || it == '=' }) null
    else try {
      Base64.getUrlDecoder().decode(text.trimEnd('='))
    } catch (_: IllegalArgumentException) {
      null
    }
}

/** P-256 keys from and to the raw forms a browser's subscription uses. */
internal object Keys {
  val curve: ECParameterSpec by lazy {
    (KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair().public as ECPublicKey).params
  }

  fun private(scalar: ByteArray): ECPrivateKey =
    KeyFactory.getInstance("EC").generatePrivate(ECPrivateKeySpec(BigInteger(1, scalar), curve)) as ECPrivateKey

  /** A public key from its 65 bytes (0x04, x, y). */
  fun public(point: ByteArray): ECPublicKey {
    require(point.size == 65 && point[0].toInt() == 4) { "Not an uncompressed P-256 point" }
    val spec = ECPublicKeySpec(ECPoint(BigInteger(1, point.copyOfRange(1, 33)), BigInteger(1, point.copyOfRange(33, 65))), curve)
    return KeyFactory.getInstance("EC").generatePublic(spec) as ECPublicKey
  }

  /** A new key pair: the private scalar (32 bytes) and the public point (65 bytes). */
  fun make(): Pair<ByteArray, ByteArray> {
    val pair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()
    return fixed((pair.private as ECPrivateKey).s) to point(pair.public as ECPublicKey)
  }

  fun point(key: ECPublicKey): ByteArray = byteArrayOf(4) + fixed(key.w.affineX) + fixed(key.w.affineY)

  /** A number as exactly 32 bytes, big-endian. */
  private fun fixed(n: BigInteger): ByteArray {
    val bytes = n.toByteArray().let { if (it.size > 32) it.copyOfRange(it.size - 32, it.size) else it }
    return ByteArray(32 - bytes.size) + bytes
  }
}

// ── Subscriptions ───────────────────────────────────────────────────────────

/** What a browser's push subscription has: a P-256 key pair and a secret, for one Murmur and the push key it was made for. */
public data class Subscription(
  /** Which Murmur it's for: the id the app knows it by (`Server.id`). */
  val murmur: String,
  /** Murmur's push key (its VAPID public key) it was made for: a different one means a different subscription. */
  val key: String,
  /** The private key's raw scalar, base64url. */
  val privateKey: String,
  /** The public key as a browser hands it over (`p256dh`): 65 bytes, uncompressed, base64url. */
  val p256dh: String,
  /** The secret, base64url. */
  val auth: String,
  val owner: String? = null,
) {
  public fun decrypt(body: ByteArray): ByteArray {
    val private = Push.unb64(privateKey)
    val public = Push.unb64(p256dh)
    val secret = Push.unb64(auth)
    if (private == null || public == null || secret == null || secret.size != 16) throw Push.Unopened(Push.Failure.UNREADABLE)
    return Push.decrypt(body, private, public, secret)
  }

  internal fun json(): JsonObject = buildJsonObject {
    put("murmur", murmur)
    put("key", key)
    put("privateKey", privateKey)
    put("p256dh", p256dh)
    put("auth", auth)
    owner?.let { put("owner", it) }
  }

  public companion object {
    public fun make(murmur: String, key: String, random: SecureRandom = SecureRandom()): Subscription {
      val (private, public) = Keys.make()
      return Subscription(murmur, key, Push.b64(private), Push.b64(public), Push.b64(ByteArray(16).also(random::nextBytes)))
    }

    internal fun of(json: JsonObject): Subscription? {
      fun text(key: String) = (json[key] as? JsonPrimitive)?.takeIf { it.isString }?.content
      return Subscription(text("murmur") ?: return null, text("key") ?: return null, text("privateKey") ?: return null, text("p256dh") ?: return null, text("auth") ?: return null, text("owner"))
    }
  }
}

/**
 * How the file of subscriptions is kept on disk: the app seals it with a key of Android's Keystore, which never leaves
 * it, so the private keys are never written down in the clear. Plain, for tests and the relay on a computer.
 */
public interface Seal {
  public fun close(plain: ByteArray): ByteArray

  /** Null when it can't be opened (the key it was sealed with is gone): as good as no file. */
  public fun open(sealed: ByteArray): ByteArray?

  public companion object {
    public val NONE: Seal = object : Seal {
      override fun close(plain: ByteArray) = plain
      override fun open(sealed: ByteArray) = sealed
    }
  }
}

/** This device's subscriptions, by key id, in one file only the app reads. */
public class Subscriptions(private val file: File, private val seal: Seal = Seal.NONE) {
  private val lock = Any()
  private val random = SecureRandom()

  /** Null when the file can't be read: as good as none for making new ones, but not the same as there being none. */
  private fun read(): Map<String, Subscription>? {
    if (!file.exists()) return emptyMap()
    return try {
      val plain = seal.open(file.readBytes()) ?: return null
      Json.parseToJsonElement(plain.decodeToString()).jsonObject.mapNotNull { (id, value) -> (value as? JsonObject)?.let(Subscription::of)?.let { id to it } }.toMap()
    } catch (_: Exception) {
      null
    }
  }

  private fun write(all: Map<String, Subscription>) {
    val json = JsonObject(all.mapValues { it.value.json() }).toString().toByteArray()
    Storage.write(file, seal.close(json))
  }

  /** Every one this device has, or null when they can't be read just now: keys that aren't among them then may still be its own. */
  public val all: Map<String, Subscription>? get() = synchronized(lock) { read() }

  public fun subscription(id: String): Subscription? = synchronized(lock) { read()?.get(id) }

  /**
   * This Murmur's subscription for that push key, made the first time it's asked for. One made for an older key goes:
   * Murmur no longer sends with it.
   */
  public fun subscription(murmur: String, key: String, owner: String? = null): Pair<String, Subscription> = synchronized(lock) {
    val all = read().orEmpty()
    all.entries.firstOrNull { it.value.murmur == murmur && it.value.key == key && it.value.owner == owner }?.let { return it.key to it.value }
    val id = Push.b64(ByteArray(16).also(random::nextBytes))
    val made = Subscription.make(murmur, key, random).copy(owner = owner)
    write(all.filterValues { it.murmur != murmur } + (id to made))
    id to made
  }

  /**
   * A Murmur forgotten takes its subscriptions along: what it sends from then on can't be opened. Returns the ids of the
   * keys that went, for the addresses they were in.
   */
  public fun forget(murmur: String): Set<String> = synchronized(lock) {
    val all = read().orEmpty()
    val kept = all.filterValues { it.murmur != murmur }
    if (kept.size != all.size) write(kept)
    all.keys - kept.keys
  }
}
