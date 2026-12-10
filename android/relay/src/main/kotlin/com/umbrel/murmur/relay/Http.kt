// HTTP/1.1 as the relay needs it: the head of a message, read and rewritten,
// and just enough of a body's framing to know where it ends. Bodies themselves
// are never parsed, only passed along.
// The twin of ios/MurmurKit/Sources/MurmurKit/HTTP.swift.

package com.umbrel.murmur.relay

import java.io.ByteArrayOutputStream

/** The head of a request or a response: its first line and its headers, in order, repeats kept. */
public class HttpHead(public var startLine: String, headers: List<Header> = emptyList()) {
  public val headers: MutableList<Header> = headers.toMutableList()

  public data class Header(val name: String, val value: String)

  /** Another head with the same lines, to change without changing this one. */
  public fun copy(): HttpHead = HttpHead(startLine, headers)

  override fun equals(other: Any?): Boolean = other is HttpHead && other.startLine == startLine && other.headers == headers
  override fun hashCode(): Int = startLine.hashCode() * 31 + headers.hashCode()
  override fun toString(): String = (listOf(startLine) + headers.map { "${it.name}: ${it.value}" }).joinToString("\n")

  public sealed class Parsed {
    /** A whole head, and whatever came after it. */
    public class Head(public val head: HttpHead, public val rest: ByteArray) : Parsed() {
      override fun equals(other: Any?): Boolean = other is Head && other.head == head && other.rest.contentEquals(rest)
      override fun hashCode(): Int = head.hashCode() * 31 + rest.contentHashCode()
    }
    /** Not all here yet. */
    public data object Incomplete : Parsed()
    /** Not HTTP, or longer than `LIMIT`. */
    public data object Malformed : Parsed()
  }

  /**
   * The head as it goes on the wire. A head is read as ISO-8859-1, one character to a byte, and written the same way,
   * so whatever bytes a header held go on exactly as they came.
   */
  public val serialized: ByteArray
    get() {
      val text = StringBuilder(startLine).append("\r\n")
      for (header in headers) text.append(header.name).append(": ").append(header.value).append("\r\n")
      return text.append("\r\n").toString().toByteArray(Charsets.ISO_8859_1)
    }

  // ── Headers ───────────────────────────────────────────────────────────────

  /** The first header of that name. */
  public operator fun get(name: String): String? = headers.firstOrNull { it.name.equals(name, ignoreCase = true) }?.value

  public fun all(name: String): List<String> = headers.filter { it.name.equals(name, ignoreCase = true) }.map { it.value }

  /** Replaces every header of that name with one, where the first stood (or at the end). */
  public fun set(name: String, value: String) {
    val first = headers.indexOfFirst { it.name.equals(name, ignoreCase = true) }
    if (first < 0) {
      headers.add(Header(name, value))
      return
    }
    headers[first] = Header(headers[first].name, value)
    val kept = headers.filterIndexed { index, header -> index == first || !header.name.equals(name, ignoreCase = true) }
    headers.clear()
    headers.addAll(kept)
  }

  public fun remove(name: String) {
    headers.removeAll { it.name.equals(name, ignoreCase = true) }
  }

  /** Whether a comma-separated header (Connection, Transfer-Encoding) lists a word. */
  public fun lists(name: String, word: String): Boolean =
    all(name).any { value -> value.split(',').any { it.trimSpaces().equals(word, ignoreCase = true) } }

  // ── A request's first line ────────────────────────────────────────────────

  private val words: List<String> get() = startLine.split(' ').filter { it.isNotEmpty() }

  public val method: String get() = words.firstOrNull() ?: ""

  /** What a request asks for: its path and query, as sent. */
  public val target: String get() = words.getOrNull(1) ?: "/"

  /** The target's path, without its query. */
  public val path: String get() = target.substringBefore('?')

  // ── A response's first line ───────────────────────────────────────────────

  public val status: Int get() = words.getOrNull(1)?.toIntOrNull() ?: 0

  public companion object {
    /** The longest head read before giving up on it. */
    public const val LIMIT: Int = 64 * 1024

    private val END = "\r\n\r\n".toByteArray(Charsets.ISO_8859_1)

    public fun parse(data: ByteArray): Parsed {
      val end = data.indexOf(END)
      if (end < 0) return if (data.size > LIMIT) Parsed.Malformed else Parsed.Incomplete
      if (end > LIMIT) return Parsed.Malformed
      val lines = String(data, 0, end, Charsets.ISO_8859_1).split("\r\n")
      // Bare CR or LF inside a head is how one parser disagrees with another about where headers end.
      if (lines.any { it.contains('\r') || it.contains('\n') }) return Parsed.Malformed
      val startLine = lines.first()
      if (startLine.any { it.code < 0x20 || it.code == 0x7f }) return Parsed.Malformed
      if (startLine.split(' ').count { it.isNotEmpty() } < 2) return Parsed.Malformed
      val headers = ArrayList<Header>()
      var hosts = 0
      var contentLength: Long? = null
      for (line in lines.drop(1)) {
        val colon = line.indexOf(':')
        if (colon <= 0) return Parsed.Malformed
        val name = line.substring(0, colon)
        // A space before the colon or a control byte is how request smuggling starts; nothing honest sends one.
        if (name.any { it.isUnicodeWhitespace() || it.code < 0x21 || it.code >= 0x7f }) return Parsed.Malformed
        val value = line.substring(colon + 1).trimSpaces()
        if (name.equals("Host", ignoreCase = true) && ++hosts > 1) return Parsed.Malformed
        if (name.equals("Content-Length", ignoreCase = true)) {
          val parts = value.split(',').map { it.trimSpaces() }
          if (parts.isEmpty()) return Parsed.Malformed
          for (part in parts) {
            if (part.isEmpty() || !part.all { it in '0'..'9' }) return Parsed.Malformed
            val parsed = part.toLongOrNull() ?: return Parsed.Malformed
            if (contentLength != null && contentLength != parsed) return Parsed.Malformed
            contentLength = parsed
          }
        }
        headers.add(Header(name, value))
      }
      return Parsed.Head(HttpHead(startLine, headers), data.copyOfRange(end + END.size, data.size))
    }

    public fun response(status: Int, reason: String, headers: List<Header> = emptyList()): HttpHead =
      HttpHead("HTTP/1.1 $status $reason", headers)
  }
}

/** Spaces and tabs off both ends: what HTTP calls whitespace around a value (and the other spaces Unicode has). */
internal fun String.trimSpaces(): String = trim { it == '\t' || Character.getType(it) == Character.SPACE_SEPARATOR.toInt() }

/** Any kind of space or line break, as Unicode counts them. */
internal fun Char.isUnicodeWhitespace(): Boolean = isWhitespace() || this == '\u0085'

/** Where `needle` first starts in this array, or -1. */
internal fun ByteArray.indexOf(needle: ByteArray, from: Int = 0): Int {
  if (needle.isEmpty()) return from
  var i = from
  val last = size - needle.size
  outer@ while (i <= last) {
    for (j in needle.indices) if (this[i + j] != needle[j]) { i++; continue@outer }
    return i
  }
  return -1
}

// ── Where a body ends ───────────────────────────────────────────────────────

/** How a message says where its body ends. */
public sealed class BodyFraming {
  public data object None : BodyFraming()
  public data class Length(val length: Long) : BodyFraming()
  public data object Chunked : BodyFraming()
  /** No length given: the body is everything until the connection closes. */
  public data object UntilClose : BodyFraming()

  public companion object {
    /** A response's framing (RFC 9112 §6.3), given the method that asked for it. */
    public fun response(head: HttpHead, method: String): BodyFraming {
      val status = head.status
      if (method == "HEAD" || status / 100 == 1 || status == 204 || status == 304) return None
      // Transfer-Encoding always overrides Content-Length (RFC 9112 §6.3).
      val transfer = head.all("Transfer-Encoding")
      if (transfer.isNotEmpty()) {
        val codings = transfer.flatMap { it.split(',') }.map { it.trimSpaces().lowercase() }.filter { it.isNotEmpty() }
        return if (codings.lastOrNull() == "chunked") Chunked else UntilClose
      }
      val lengths = head.all("Content-Length").flatMap { it.split(',') }.map { it.trimSpaces() }
      if (lengths.isNotEmpty()) {
        val parsed = lengths.map { if (it.isNotEmpty() && it.all { c -> c in '0'..'9' }) it.toLongOrNull() else null }
        if (parsed.all { it != null } && parsed.distinct().size == 1) {
          val length = parsed.first()!!
          return if (length == 0L) None else Length(length)
        }
        return UntilClose
      }
      return UntilClose
    }
  }
}

/** Follows a body as it goes by and says when it has ended. Optionally hands back the body itself, unchunked. */
public class BodyTracker(framing: BodyFraming) {
  private sealed class Chunk {
    class Size(val line: StringBuilder) : Chunk()
    class Data(val left: Long) : Chunk()
    /** The CR LF after a chunk's data: how many of the two are still to come. */
    class DataEnd(val left: Int) : Chunk()
    /** After the last chunk: trailers, up to an empty line. Holds the current line. */
    class Trailer(val line: StringBuilder) : Chunk()
  }

  private var remaining: Long? = null
  private var chunk: Chunk? = null
  private var trailerBytes: Int = 0
  public var finished: Boolean = false
    private set
  public var malformed: Boolean = false
    private set

  private companion object {
    const val TRAILER_LINE_LIMIT = 8 * 1024
    const val TRAILER_TOTAL_LIMIT = 64 * 1024
  }

  init {
    when (framing) {
      BodyFraming.None -> finished = true
      is BodyFraming.Length -> remaining = framing.length
      BodyFraming.Chunked -> chunk = Chunk.Size(StringBuilder())
      BodyFraming.UntilClose -> {}
    }
  }

  /** Takes the next bytes of the body. Returns the body's own bytes among them (chunk framing removed). */
  public fun consume(data: ByteArray): ByteArray {
    if (finished) return EMPTY
    val left = remaining
    if (left != null) {
      val taken = minOf(left, data.size.toLong()).toInt()
      remaining = left - taken
      finished = remaining == 0L
      return if (taken == data.size) data else data.copyOf(taken)
    }
    if (chunk == null) return data
    val body = ByteArrayOutputStream()
    var index = 0
    while (index < data.size && !finished) {
      when (val state = chunk!!) {
        is Chunk.Size -> {
          val byte = data[index++].toInt() and 0xff
          if (byte == 0x0A) {
            // "1a;ext=1\r": strict hex size, up to any extension, ended with CRLF.
            val raw = state.line.toString()
            if (!raw.endsWith('\r')) {
              malformed = true
              finished = true
              return body.toByteArray()
            }
            val hex = raw.dropLast(1).substringBefore(';').trimSpaces()
            val size = if (hex.isNotEmpty() && hex.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) hex.toLongOrNull(16) else null
            if (size == null || size < 0) {
              malformed = true
              finished = true
              return body.toByteArray()
            }
            chunk = if (size == 0L) Chunk.Trailer(StringBuilder()) else Chunk.Data(size)
          } else {
            state.line.append(byte.toChar())
            if (state.line.length > 1024) {
              malformed = true
              finished = true
              return body.toByteArray()
            }
          }
        }
        is Chunk.Data -> {
          val take = minOf(state.left, (data.size - index).toLong()).toInt()
          body.write(data, index, take)
          index += take
          chunk = if (state.left == take.toLong()) Chunk.DataEnd(2) else Chunk.Data(state.left - take)
        }
        is Chunk.DataEnd -> {
          val byte = data[index++].toInt() and 0xff
          val expected = if (state.left == 2) 0x0D else 0x0A
          if (byte != expected) {
            malformed = true
            finished = true
            return body.toByteArray()
          }
          chunk = if (state.left == 1) Chunk.Size(StringBuilder()) else Chunk.DataEnd(1)
        }
        is Chunk.Trailer -> {
          val byte = data[index++].toInt() and 0xff
          trailerBytes++
          if (trailerBytes > TRAILER_TOTAL_LIMIT) {
            malformed = true
            finished = true
            return body.toByteArray()
          }
          if (byte == 0x0A) {
            val raw = state.line.toString()
            if (!raw.endsWith('\r')) {
              malformed = true
              finished = true
              return body.toByteArray()
            }
            if (raw.length == 1) finished = true else chunk = Chunk.Trailer(StringBuilder())
          } else {
            state.line.append(byte.toChar())
            if (state.line.length > TRAILER_LINE_LIMIT) {
              malformed = true
              finished = true
              return body.toByteArray()
            }
          }
        }
      }
    }
    return body.toByteArray()
  }
}

internal val EMPTY = ByteArray(0)

// ── A target's query ────────────────────────────────────────────────────────

internal object Query {
  /** The name and value of each part, percent-decoded ("+" is left as it is). Null when one is wrongly encoded. */
  fun parse(query: String): List<Pair<String, String>>? =
    query.split('&').filter { it.isNotEmpty() }.map { part ->
      val equals = part.indexOf('=')
      val name = decode(if (equals < 0) part else part.substring(0, equals)) ?: return null
      val value = if (equals < 0) "" else decode(part.substring(equals + 1)) ?: return null
      name to value
    }

  /** Percent-decoded as UTF-8. Null when a % isn't followed by two hex digits, or the bytes aren't UTF-8. */
  fun decode(text: String): String? {
    if (!text.contains('%')) return text
    val bytes = java.io.ByteArrayOutputStream()
    var i = 0
    while (i < text.length) {
      if (text[i] == '%') {
        if (i + 2 >= text.length) return null
        val high = "0123456789abcdef".indexOf(text[i + 1].lowercaseChar())
        val low = "0123456789abcdef".indexOf(text[i + 2].lowercaseChar())
        if (high < 0 || low < 0) return null
        bytes.write(high * 16 + low)
        i += 3
      } else {
        val next = text.indexOf('%', i).let { if (it < 0) text.length else it }
        bytes.write(text.substring(i, next).toByteArray(Charsets.UTF_8))
        i = next
      }
    }
    val decoder = Charsets.UTF_8.newDecoder()
    return runCatching { decoder.decode(java.nio.ByteBuffer.wrap(bytes.toByteArray())).toString() }.getOrNull()
  }

  /** Percent-encoded as UTF-8, leaving the characters in `allowed` (and ASCII letters and digits) as they are. */
  fun encode(text: String, allowed: String): String {
    val out = StringBuilder()
    for (byte in text.toByteArray(Charsets.UTF_8)) {
      val c = (byte.toInt() and 0xff).toChar()
      if (c.code < 0x80 && (c.isAsciiLetterOrDigit() || c in allowed)) out.append(c)
      else out.append('%').append("0123456789ABCDEF"[c.code shr 4]).append("0123456789ABCDEF"[c.code and 0xf])
    }
    return out.toString()
  }
}

// ── Cookies ─────────────────────────────────────────────────────────────────

internal data class SetCookie(val name: String, val value: String, val attributes: List<String>)

internal object Cookies {
  /** The pairs of a Cookie header, in order. */
  fun pairs(header: String?): List<Pair<String, String>> =
    (header ?: "").split(';').filter { it.isNotEmpty() }.mapNotNull { part ->
      val pair = part.trimSpaces()
      val equals = pair.indexOf('=')
      if (equals < 0) null else pair.substring(0, equals) to pair.substring(equals + 1)
    }

  fun header(pairs: List<Pair<String, String>>): String = pairs.joinToString("; ") { "${it.first}=${it.second}" }

  /** The name and value a Set-Cookie line sets, and its attributes after them. */
  fun parse(line: String): SetCookie? {
    val parts = line.split(';').map { it.trimSpaces() }
    val first = parts.first()
    val equals = first.indexOf('=')
    if (equals <= 0) return null
    return SetCookie(first.substring(0, equals), first.substring(equals + 1), parts.drop(1).filter { it.isNotEmpty() })
  }
}
