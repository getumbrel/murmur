// Reaching a Murmur from anywhere.
//
// At home the relay dials Murmur at its address on the home network. Away
// from home there is no such address, so Murmur's server and this device each
// hold a key, and a library that connects two keys carries the same bytes
// between them: directly where the networks allow, through a relay server of
// its makers' where they don't, encrypted end to end either way
// (docs/ANYWHERE.md). Murmur's server only lets in the devices it knows.
//
// The library isn't part of this one, which needs nothing but Kotlin's own and
// builds and tests on a computer as it is. The app brings it, as a `Carrier`,
// and the relay asks nothing more of it than a stream of bytes each way.
// The twin of ios/MurmurKit/Sources/MurmurKit/Anywhere.swift.

package com.umbrel.murmur.relay

import java.io.IOException
import java.net.URI

/** Where a Murmur is from anywhere: what its server says of itself at home (`GET /murmur/anywhere`), or what a code carried. */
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

/** The way to a Murmur from anywhere, which the app brings. */
public interface Carrier {
  /** This device's own id, which a Murmur's server knows it by. */
  public val id: String

  /** Opens a stream to that Murmur: one request and its answer, or a connection that stays open. Gives up after `timeoutMs`. */
  @Throws(IOException::class)
  public fun open(remote: Remote, timeoutMs: Long): Carried
}

/**
 * The code a Murmur shows for a phone that can't find it by itself (Settings › Anywhere › Add a phone):
 * `murmur://anywhere/<base32>` with the server's id and a secret that works once, for ten minutes.
 */
public class Code private constructor(
  /** The server it leads to. Its port isn't known until the server has answered. */
  public val remote: Remote,
  /** What the server is handed back, whole. */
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
      val bytes = base32(text) ?: return null
      if (bytes.size != 43 || bytes[0].toInt() != 1) return null
      // A hint that isn't a relay's address is no hint.
      if (relay != null && runCatching { URI(relay).scheme }.getOrNull() != "https") relay = null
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
