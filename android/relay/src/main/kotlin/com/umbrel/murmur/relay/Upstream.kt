// An address a page is served from: the one a Murmur's server knows itself by, which every request sent to it names.
// The twin of ios/MurmurKit/Sources/MurmurKit/Upstream.swift.

package com.umbrel.murmur.relay

import java.net.IDN
import java.net.InetAddress

/** An origin: scheme, host and port, never a path (Murmur's app is always at the root). */
public class Upstream(public val secure: Boolean, host: String, public val port: Int) {
  /** As it goes in a URL: a name, an IPv4 address, or an IPv6 address in brackets. */
  public val host: String = host.lowercase()

  public val scheme: String get() = if (secure) "https" else "http"
  private val defaultPort: Boolean get() = port == (if (secure) 443 else 80)

  /** What goes in a Host header: the port only when it isn't the scheme's own. */
  public val authority: String get() = if (defaultPort) host else "$host:$port"

  public val origin: String get() = "$scheme://$authority"

  /** The host without IPv6 brackets, for dialing. */
  internal val dialHost: String get() = if (host.startsWith("[")) host.substring(1, host.length - 1) else host

  override fun equals(other: Any?): Boolean =
    other is Upstream && other.secure == secure && other.host == host && other.port == port

  override fun hashCode(): Int = (host.hashCode() * 31 + port) * 31 + secure.hashCode()

  override fun toString(): String = origin

  public companion object {
    /** "http://umbrel.local:18793". Parses only what `origin` writes: a scheme, a host and maybe a port. Null otherwise. */
    public fun parse(origin: String): Upstream? {
      val separator = origin.indexOf("://")
      if (separator <= 0) return null
      val scheme = origin.substring(0, separator).lowercase()
      if (scheme != "http" && scheme != "https") return null
      val rest = origin.substring(separator + 3)
      val end = rest.indexOfFirst { it == '/' || it == '?' || it == '#' }.let { if (it < 0) rest.length else it }
      // Nothing after the host but a lone slash: no path, no query, no fragment.
      val after = rest.substring(end)
      if (after.isNotEmpty() && after != "/") return null
      val authority = HostPort.parse(rest.substring(0, end)) ?: return null
      val port = authority.port ?: if (scheme == "https") 443 else 80
      if (port !in 1..65535) return null
      return Upstream(scheme == "https", authority.host, port)
    }
  }
}

/** A host and maybe a port, as they're written after "//": no one's name and password, nothing that isn't an address. */
internal class HostPort(val host: String, val port: Int?) {
  companion object {
    fun parse(text: String): HostPort? {
      if (text.isEmpty() || text.contains('@')) return null
      val host: String
      val port: String?
      if (text.startsWith("[")) {
        val close = text.indexOf(']')
        if (close < 0) return null
        host = text.substring(0, close + 1)
        val tail = text.substring(close + 1)
        port = if (tail.isEmpty()) null else if (tail.startsWith(":")) tail.substring(1) else return null
      } else {
        val colon = text.indexOf(':')
        host = if (colon < 0) text else text.substring(0, colon)
        port = if (colon < 0) null else text.substring(colon + 1)
      }
      if (host.isEmpty() || host == "[]") return null
      val inside = if (host.startsWith("[")) host.substring(1, host.length - 1) else host
      // An IPv6 address only inside brackets, and only brackets around one.
      val allowed = if (host.startsWith("[")) inside.all { it.isAsciiLetterOrDigit() || it in ":." } else inside.all { it.isAsciiLetterOrDigit() || it in "-._" }
      if (!allowed) return null
      if (port != null && port.any { it !in '0'..'9' }) return null
      // An empty port is no port, as in a URL. One too long to be a number is no address.
      val number = if (port.isNullOrEmpty()) null else port.toIntOrNull() ?: return null
      return HostPort(host, number)
    }
  }
}

internal fun Char.isAsciiLetterOrDigit(): Boolean = this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9'

/**
 * This device's own addresses, other than the relay's. The relay's cookie goes to every port of this device (a cookie
 * isn't kept to a port), so the app's web views never ask any other port here for anything: whatever listens there
 * could be any app, and would be handed the cookie.
 */
public object Loopback {
  /**
   * Whether a URL is somewhere on this device that isn't the relay itself: a loopback address (127.0.0.0/8, [::1]),
   * `localhost` or a name under it, or the unspecified address (0.0.0.0, [::]), at any port or spelling but exactly the
   * relay's origin. Anything that isn't http(s) or ws(s), or isn't on this device, is no business of this.
   */
  public fun isOther(url: String, relayOrigin: String): Boolean {
    // (As a browser reads one: strip ASCII tabs and newlines anywhere, normalize backslashes to slashes,
    // and accept any number of slashes before the host.)
    val text = url.trim { it.code <= 0x20 }.filterNot { it == '\t' || it == '\r' || it == '\n' }.replace('\\', '/')
    val separator = text.indexOf(':')
    if (separator <= 0) return false
    val scheme = text.substring(0, separator).lowercase()
    if (scheme !in listOf("http", "https", "ws", "wss")) return false
    var authority = text.substring(separator + 1).trimStart('/').takeWhile { it != '/' && it != '?' && it != '#' }
    authority = authority.substringAfterLast('@')
    val rawHost: String
    val port: String
    if (authority.startsWith("[")) {
      val close = authority.indexOf(']')
      if (close < 0) return true
      rawHost = authority.substring(0, close + 1)
      port = authority.substring(close + 1).removePrefix(":")
    } else {
      rawHost = authority.substringBefore(':')
      port = if (authority.contains(':')) authority.substringAfter(':') else ""
    }
    val host = if (rawHost.startsWith("[")) {
      val inside = rawHost.substring(1, rawHost.length - 1)
      val decoded = Query.decode(inside) ?: return true
      // Strip any IPv6 zone identifier (%eth0 / %25eth0) before checking loopback.
      "[" + decoded.substringBefore('%') + "]"
    } else {
      val decoded = Query.decode(rawHost) ?: return true
      try {
        IDN.toASCII(decoded, IDN.ALLOW_UNASSIGNED)
      } catch (_: Exception) {
        return true
      }
    }
    if (!isDevice(host)) return false
    // The relay's own origin, written exactly as the relay writes it, and nothing like it.
    val web = when (scheme) {
      "ws" -> "http"
      "wss" -> "https"
      else -> scheme
    }
    return "$web://$rawHost:${port.ifEmpty { if (web == "https") "443" else "80" }}" != relayOrigin
  }

  /** A host that is this device, however it's written. */
  internal fun isDevice(written: String): Boolean {
    val host = written.lowercase().trimEnd('.')
    if (host == "localhost" || host.endsWith(".localhost")) return true
    val inside = if (host.startsWith("[") && host.endsWith("]")) host.substring(1, host.length - 1) else host
    if (!isLiteral(inside)) return false
    val address = numeric(inside) ?: return false
    return address.isLoopbackAddress || address.isAnyLocalAddress
  }

  /** Whether a host is a loopback, link-local, private (RFC 1918 / ULA / CGNAT), or non-public literal address. */
  internal fun isPrivateOrLocal(written: String): Boolean {
    if (isDevice(written)) return true
    val host = written.lowercase().trimEnd('.')
    val inside = if (host.startsWith("[") && host.endsWith("]")) host.substring(1, host.length - 1) else host
    if (!isLiteral(inside)) return false
    val address = numeric(inside) ?: return true
    if (address.isLoopbackAddress || address.isAnyLocalAddress || address.isLinkLocalAddress || address.isSiteLocalAddress || address.isMulticastAddress) {
      return true
    }
    val bytes = address.address
    return when (bytes.size) {
      4 -> isPrivateIPv4(bytes[0].toInt() and 0xff, bytes[1].toInt() and 0xff, bytes[2].toInt() and 0xff)
      16 -> {
        val b0 = bytes[0].toInt() and 0xff
        val b1 = bytes[1].toInt() and 0xff
        // IPv6 ULA (fc00::/7), link-local (fe80::/10), site-local (fec0::/10), multicast (ff00::/8).
        if ((b0 and 0xfe) == 0xfc || (b0 == 0xfe && (b1 and 0xc0) in listOf(0x80, 0xc0)) || b0 == 0xff) return true
        val mapped = (0 until 10).all { bytes[it].toInt() == 0 } && (bytes[10].toInt() and 0xff) == 0xff && (bytes[11].toInt() and 0xff) == 0xff
        mapped && isPrivateIPv4(bytes[12].toInt() and 0xff, bytes[13].toInt() and 0xff, bytes[14].toInt() and 0xff)
      }
      else -> false
    }
  }

  private fun isPrivateIPv4(b0: Int, b1: Int, b2: Int): Boolean =
    b0 == 0 ||
      b0 == 10 ||
      (b0 == 100 && (b1 and 0xc0) == 64) ||
      b0 == 127 ||
      (b0 == 169 && b1 == 254) ||
      (b0 == 172 && (b1 and 0xf0) == 16) ||
      (b0 == 192 && b1 == 168) ||
      (b0 == 192 && b1 == 0 && b2 == 0) ||
      (b0 == 198 && (b1 and 0xfe) == 18) ||
      b0 >= 224

  private fun isLiteral(inside: String): Boolean = when {
    inside.contains(':') -> inside.all { it in '0'..'9' || it in 'a'..'f' || it in ":." }
    else -> inside.isNotEmpty() && inside.split('.').let { parts -> parts.size <= 4 && parts.all { part -> part.isNotEmpty() && isNumber(part) } }
  }

  /** An address written as numbers: IPv6, or IPv4 in any of the ways a URL may write it (127.1, 0x7f000001, 2130706433). */
  private fun numeric(text: String): InetAddress? {
    if (text.contains(':')) return runCatching { InetAddress.getByName(text) }.getOrNull()
    val parts = text.split('.').map { part ->
      when {
        part.startsWith("0x") -> part.substring(2).ifEmpty { "0" }.toLongOrNull(16)
        part.length > 1 && part.startsWith("0") -> part.substring(1).toLongOrNull(8)
        else -> part.toLongOrNull()
      } ?: return null
    }
    // The last part fills whatever the ones before it leave.
    val head = parts.dropLast(1)
    if (head.any { it > 255 }) return null
    val last = parts.last()
    if (last >= 1L shl (8 * (4 - head.size))) return null
    var value = last
    head.forEachIndexed { index, part -> value += part shl (8 * (3 - index)) }
    val bytes = ByteArray(4) { ((value shr (8 * (3 - it))) and 0xff).toByte() }
    return InetAddress.getByAddress(bytes)
  }

  private fun isNumber(part: String): Boolean =
    if (part.startsWith("0x")) part.drop(2).all { it in '0'..'9' || it in 'a'..'f' } else part.all { it in '0'..'9' }
}
