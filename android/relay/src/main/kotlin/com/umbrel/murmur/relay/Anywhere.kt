// Reaching a Murmur.
//
// A Murmur has no address a phone can count on: at home it's on one network,
// away it's on none the phone can see. So Murmur's server and this device
// each hold a key, and a library that connects two keys carries the bytes
// between them: straight across the home network when both are on it,
// directly across the internet where the networks allow, through a relay
// server where they don't, encrypted end to end every way (docs/ANYWHERE.md).
// Murmur's server only lets in the devices it knows, and a device comes to be
// one by showing it a code (Settings › Devices › Add a device).
//
// The library isn't part of this one, which needs nothing but Kotlin's own and
// builds and tests on a computer as it is. The app brings it, as a `Carrier`
// (app's Away.kt), and the relay asks nothing more of it than a stream of
// bytes each way.
// The twin of ios/MurmurKit/Sources/MurmurKit/Anywhere.swift.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URI
import java.security.MessageDigest

/** Where a Murmur is: what its code carried, and what it said when it took the code. */
public class Remote(id: String, relay: String? = null, port: Int) {
  /** The server's own id, 64 hex characters. It never changes. */
  public val id: String = id.lowercase()
  /** The relay server it's usually reached through, as a hint. Found again without it. */
  public val relay: String? = relay
  /** Murmur's own port on its machine, for the address a request names (`Host: localhost:<port>`). */
  public val port: Int = port

  /** The address every request sent this way names: the server's own, as it sees itself. */
  internal val upstream: Upstream get() = Upstream(false, "localhost", port)

  override fun equals(other: Any?): Boolean = other is Remote && other.id == id && other.relay == relay && other.port == port
  override fun hashCode(): Int = (id.hashCode() * 31 + relay.hashCode()) * 31 + port
  override fun toString(): String = "Remote(id=$id, relay=$relay, port=$port)"

  internal companion object {
    fun isID(text: String): Boolean = text.length == 64 && text.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }
  }
}

/**
 * One stream of bytes each way, to a Murmur's server. Blocking: each call waits until it's done, and `read` and `write`
 * may be called at the same time from different threads.
 */
public interface Carried {
  /** The next bytes. Empty once the other side has said all it will. */
  @Throws(IOException::class)
  public fun read(): ByteArray

  @Throws(IOException::class)
  public fun write(bytes: ByteArray)

  /** Says there's no more to come from this side. */
  public fun finish()

  /** Lets go of it at once, both ways. A `read` waiting on it returns or throws. */
  public fun cancel()
}

/** The way to a Murmur, which the app brings. */
public interface Carrier {
  /** This device's own id, which a Murmur's server knows it by. */
  public val id: String

  /** Opens a stream to that Murmur: one request and its answer, or a connection that stays open. Gives up after `timeoutMs`. */
  @Throws(IOException::class)
  public fun open(remote: Remote, timeoutMs: Long): Carried
}

/**
 * Murmur's own relays, and the gate they ask who to let in.
 *
 * Umbrel runs the relay servers Murmur's app and server meet through when they can't reach each other directly. They're
 * for Murmur, so each asks a gate about whoever connects, and the gate knows only who a Murmur has vouched for
 * (server/vouch.ts, gate/README.md). A device its Murmur knows is vouched for by that Murmur. One with only a code
 * isn't known yet, so it shows the gate a scramble of the code, which its Murmur left there when it made it, and is
 * let in for the few minutes it takes to be known. The gate can't turn the scramble back into the code.
 */
public object Gate {
  /** The relays, nearest first by the library's own measure. */
  @JvmField public val RELAYS: List<String> = listOf("https://murmur-relay-fra.umbrel.com/", "https://murmur-relay-nyc.umbrel.com/", "https://murmur-relay-sgp.umbrel.com/")

  /** Where a device with a new code says so. */
  public const val ADDRESS: String = "https://murmur-gate.umbrel.com"

  /** The relays by the short names a code calls them (`MURMUR://ANYWHERE/…/FRA`), lowercase. */
  @JvmField public val NAMED: Map<String, String> = mapOf("fra" to RELAYS[0], "nyc" to RELAYS[1], "sgp" to RELAYS[2])

  /** How long the gate is waited for before the code is tried anyway. */
  internal const val PATIENCE_MS = 4_000

  /** Whether a relay a code names is one of Murmur's own: nobody else's has a gate to tell. */
  internal fun runs(relay: String?): Boolean {
    if (relay == null) return true
    val host = runCatching { URI(relay).host }.getOrNull()?.lowercase()?.removeSuffix(".") ?: return false
    return RELAYS.any { URI(it).host?.lowercase()?.removeSuffix(".") == host }
  }

  /** What a device shows for a code: its letters, scrambled. */
  internal fun proof(code: Code): String =
    MessageDigest.getInstance("SHA-256").digest("murmur-gate-proof:${code.text}".toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }

  /**
   * Shows the gate at `address` this code's scramble, so Murmur's relays let this device through to the Murmur that
   * made it. Whatever the gate says, the code is tried next: its Murmur may be reachable without a relay, and says no
   * for itself.
   */
  internal fun claim(address: String, code: Code, phone: String) {
    if (!runs(code.remote.relay)) return
    val body = buildJsonObject {
      put("murmur", code.remote.id)
      put("phone", phone)
      put("proof", proof(code))
    }.toString().toByteArray(Charsets.UTF_8)
    try {
      val connection = URI("${address.trimEnd('/')}/claim").toURL().openConnection() as HttpURLConnection
      try {
        connection.requestMethod = "POST"
        connection.instanceFollowRedirects = false
        connection.connectTimeout = PATIENCE_MS
        connection.readTimeout = PATIENCE_MS
        connection.doOutput = true
        connection.setRequestProperty("Content-Type", "application/json")
        connection.outputStream.use { it.write(body) }
        connection.responseCode
      } finally {
        connection.disconnect()
      }
    } catch (_: Exception) {
    }
  }
}

/**
 * The code a Murmur shows to let a phone in (Settings › Devices › Add a device):
 * `murmur://anywhere/<base32>` with the server's id and a secret that works once, for ten minutes, then maybe where to
 * start looking: one of Murmur's own relays by name (`MURMUR://ANYWHERE/<BASE32>/FRA`, the compact form, all in
 * capitals) or anyone else's (`?r=<URL>`). Read in any case.
 */
public class Code private constructor(
  /** The server it leads to. Its port isn't known until the server has answered. */
  public val remote: Remote,
  /** What the server is handed back: the 69 letters, lowercase. */
  public val text: String,
) {
  override fun equals(other: Any?): Boolean = other is Code && other.remote == remote && other.text == text
  override fun hashCode(): Int = remote.hashCode() * 31 + text.hashCode()

  public companion object {
    /** Reads one as it was scanned or pasted. Null when it isn't one. */
    public fun parse(typed: String): Code? {
      var text = typed.trim()
      var relay: String? = null
      val query = text.indexOf('?')
      if (query >= 0) {
        relay = Query.parse(text.substring(query + 1))?.firstOrNull { it.first == "r" }?.second
        text = text.substring(0, query)
      }
      for (prefix in listOf("murmur://anywhere/", "murmur:anywhere/")) {
        if (text.lowercase().startsWith(prefix)) text = text.substring(prefix.length)
      }
      text = text.lowercase()
      // One of Murmur's own relays, by name.
      val slash = text.indexOf('/')
      if (slash >= 0) {
        if (relay != null) return null
        relay = Gate.NAMED[text.substring(slash + 1)] ?: return null
        text = text.substring(0, slash)
      }
      val bytes = base32(text) ?: return null
      if (bytes.size != 43 || bytes[0].toInt() != 1) return null
      // A hint that isn't a public https relay origin is no hint.
      if (relay != null) {
        val parsed = Upstream.parse(relay)
        if (parsed == null || !parsed.secure || Loopback.isPrivateOrLocal(parsed.host)) relay = null
      }
      return Code(Remote(bytes.copyOfRange(1, 33).hex(), relay, 0), text)
    }

    /** RFC 4648 base32, lowercase, no padding. */
    internal fun base32(text: String): ByteArray? {
      val alphabet = "abcdefghijklmnopqrstuvwxyz234567"
      val bytes = java.io.ByteArrayOutputStream()
      var bits = 0
      var value = 0
      for (character in text) {
        val index = alphabet.indexOf(character)
        if (index < 0) return null
        value = (value shl 5) or index
        bits += 5
        if (bits >= 8) {
          bits -= 8
          bytes.write((value shr bits) and 0xff)
          value = value and ((1 shl bits) - 1)
        }
      }
      // What's left over must be padding bits, not half a byte of something.
      if (bits >= 5 || value != 0) return null
      return bytes.toByteArray()
    }
  }
}

/** Lowercase hex, two characters a byte. */
internal fun ByteArray.hex(): String {
  val digits = "0123456789abcdef"
  val out = StringBuilder(size * 2)
  for (byte in this) {
    val value = byte.toInt() and 0xff
    out.append(digits[value shr 4]).append(digits[value and 0xf])
  }
  return out.toString()
}
