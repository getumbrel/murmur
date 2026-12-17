// Connections, as the relay uses them: a stream to a Murmur that the app's
// carrier opened (Anywhere.kt), or a connection on this device (the page's
// own, to the relay), read and written in turn; and asking one small thing of
// a Murmur and reading its whole answer.
//
// Everything is plain blocking sockets and threads (java.net), which Android
// has as they are, so nothing here needs the Android SDK. A thread that reads
// waits for bytes; another thread letting go of the connection is what wakes it.
// The twin of ios/MurmurKit/Sources/MurmurKit/Wire.swift.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.Inet4Address
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/** Why a Murmur couldn't be dialed. */
public enum class DialError {
  /** Nothing answered: it's off, or this device has no way out. */
  UNREACHABLE,
}

internal class DialException(val error: DialError, cause: Throwable? = null) : Exception(error.name, cause)

/**
 * One end of a conversation. It's a connection on this device, or a stream the app's carrier opened to a Murmur
 * (Anywhere.kt). One thread reads at a time and one writes at a time; the two may be different threads.
 */
internal interface Wire {
  /** The next bytes, waiting for them. Empty means the other side is done, or it broke. Never throws. */
  fun read(): ByteArray

  /** Writes, and says whether it went. Waiting for it is what holds a fast side back for a slow one. */
  fun write(bytes: ByteArray): Boolean

  /** Says there's no more to come from this side, while keeping the read side open. */
  fun finishWrite()

  /** Says there's no more to come, lets what's written go out, then lets go. */
  fun finish()

  /** Lets go at once. A thread waiting in `read` or `write` on it is woken. */
  fun cancel()
}

/** How much is read at a time. */
internal const val READ_SIZE = 64 * 1024

internal class SocketWire(private val socket: Socket) : Wire {
  private val input = socket.getInputStream()
  private val output = socket.getOutputStream()
  /** One reader at a time, so one buffer. */
  private val buffer = ByteArray(READ_SIZE)
  private val closed = AtomicBoolean()
  private val writeClosed = AtomicBoolean()

  override fun read(): ByteArray {
    if (closed.get()) return EMPTY
    return try {
      val count = input.read(buffer)
      if (count <= 0) EMPTY else buffer.copyOf(count)
    } catch (_: IOException) {
      EMPTY
    }
  }

  override fun write(bytes: ByteArray): Boolean {
    if (closed.get() || writeClosed.get()) return false
    return try {
      output.write(bytes)
      output.flush()
      true
    } catch (_: IOException) {
      false
    }
  }

  override fun finishWrite() {
    if (!writeClosed.compareAndSet(false, true) || closed.get()) return
    quietly {
      output.flush()
      socket.shutdownOutput()
    }
  }

  override fun finish() {
    if (!closed.compareAndSet(false, true)) return
    writeClosed.set(true)
    try {
      output.flush()
      socket.shutdownOutput()
    } catch (_: IOException) {
    }
    quietly { socket.close() }
  }

  override fun cancel() {
    writeClosed.set(true)
    if (closed.compareAndSet(false, true)) quietly { socket.close() }
  }
}

/** A stream the app's carrier opened, as a wire. Whatever the app's library throws is the stream ending. */
internal class CarriedWire(private val carried: Carried) : Wire {
  private val closed = AtomicBoolean()
  private val writeClosed = AtomicBoolean()

  override fun read(): ByteArray {
    if (closed.get()) return EMPTY
    return try {
      carried.read()
    } catch (_: Exception) {
      EMPTY
    }
  }

  override fun write(bytes: ByteArray): Boolean {
    if (closed.get() || writeClosed.get()) return false
    return try {
      carried.write(bytes)
      true
    } catch (_: Exception) {
      false
    }
  }

  override fun finishWrite() {
    if (!writeClosed.compareAndSet(false, true) || closed.get()) return
    quietly { carried.finish() }
  }

  override fun finish() {
    writeClosed.set(true)
    if (closed.compareAndSet(false, true)) quietly { carried.finish() }
  }

  override fun cancel() {
    writeClosed.set(true)
    if (closed.compareAndSet(false, true)) quietly { carried.cancel() }
  }
}

internal inline fun quietly(block: () -> Unit) {
  try {
    block()
  } catch (_: Exception) {
  }
}

/** A stream to a Murmur, and the address its requests should name: the one it knows itself by. */
internal class Dialed(val wire: Wire, val upstream: Upstream, val answered: (() -> Unit)? = null)

/** A way to open a stream to a Murmur. Gives up after `timeoutMs`, with a `DialException`. */
internal fun interface Dialer {
  fun dial(timeoutMs: Long): Dialed
}

/** Threads that don't keep the process alive by themselves, named for what they do. */
internal fun threads(name: String): ThreadFactory {
  val count = AtomicInteger()
  return ThreadFactory { work -> Thread(work, "$name-${count.incrementAndGet()}").apply { isDaemon = true } }
}

/** What the parts that work without a relay share: a clock for giving up. */
internal object Background {
  val timer: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor(threads("murmur-timer"))
}

internal fun now(): Long = System.nanoTime() / 1_000_000

internal object Dial {
  /** How long a Murmur gets to pick up. */
  const val PATIENCE_MS: Long = 10_000

  /** The way to a Murmur, by the app's carrier. */
  fun to(remote: Remote, carrier: Carrier, answered: (() -> Unit)? = null): Dialer = Dialer { timeout ->
    val stream = try {
      carrier.open(remote, timeout)
    } catch (e: Exception) {
      throw DialException(DialError.UNREACHABLE, e)
    }
    Dialed(CarriedWire(stream), remote.upstream, answered)
  }

  /**
   * Opens a plain connection to an address, within `timeoutMs` all told: this device's own, or a Murmur run beside the
   * relay while it's worked on (Direct.kt).
   */
  fun socket(upstream: Upstream, timeoutMs: Long = PATIENCE_MS): Socket {
    val deadline = now() + timeoutMs
    var last: Exception? = null
    val found = try {
      InetAddress.getAllByName(upstream.dialHost).sortedBy { it !is Inet4Address }
    } catch (e: IOException) {
      throw DialException(DialError.UNREACHABLE, e)
    }
    // Each address the name has, IPv4 first, until one picks up.
    for (address in found) {
      val left = deadline - now()
      if (left <= 0) break
      val socket = Socket()
      try {
        socket.tcpNoDelay = true
        socket.connect(InetSocketAddress(address, upstream.port), left.toInt().coerceAtLeast(1))
        return socket
      } catch (e: IOException) {
        quietly { socket.close() }
        last = e
      } catch (e: IllegalArgumentException) {
        // A port out of range.
        quietly { socket.close() }
        last = e
      }
    }
    throw DialException(DialError.UNREACHABLE, last)
  }
}

/** A whole answer to one small request. */
internal class Answer(val head: HttpHead, val body: ByteArray) {
  val status: Int get() = head.status
  val json: JsonObject? get() = runCatching { Json.parseToJsonElement(body.decodeToString()) as? JsonObject }.getOrNull()
  val isJSON: Boolean get() = (head["Content-Type"] ?: "").lowercase().contains("json")
}

internal object Ask {
  /** The biggest answer read whole: more than any file of Murmur's own. */
  const val LIMIT: Int = 48 * 1024 * 1024

  /**
   * Asks a Murmur for one thing and reads the whole answer, all within `timeoutMs`. A `body` is sent as JSON. Redirects
   * aren't followed: where one points is the answer. Throws a `DialException` when there's no answer.
   */
  fun send(dial: Dialer, method: String, target: String, body: ByteArray? = null, cookies: String? = null, timeoutMs: Long = 8_000, hermes: String? = null, gzip: Boolean = false): Answer {
    if (method.isEmpty() || method.any { it.isUnicodeWhitespace() || it.code < 0x21 || it.code >= 0x7f }) {
      throw DialException(DialError.UNREACHABLE)
    }
    if (target.isEmpty() || !target.startsWith("/") || target.any { it.isUnicodeWhitespace() || it.code < 0x21 || it.code >= 0x7f }) {
      throw DialException(DialError.UNREACHABLE)
    }
    val deadline = now() + timeoutMs
    val dialed = dial.dial(timeoutMs)
    val up = dialed.wire
    val late = AtomicBoolean()
    val watch = Background.timer.schedule({
      late.set(true)
      up.cancel()
    }, (deadline - now()).coerceAtLeast(0), TimeUnit.MILLISECONDS)
    try {
      val upstream = dialed.upstream
      val request = HttpHead("$method $target HTTP/1.1")
      request.set("Host", upstream.authority)
      request.set("Accept", "*/*")
      request.set("Accept-Encoding", if (gzip) "gzip" else "identity")
      request.set("User-Agent", "Murmur")
      if (hermes != null) {
        require(hermes.matches(Regex("[a-zA-Z0-9_-]{1,64}")))
        request.set("X-Murmur-Hermes", hermes)
      }
      if (!cookies.isNullOrEmpty()) request.set("Cookie", cookies)
      if (body != null) {
        request.set("Content-Type", "application/json")
        request.set("Content-Length", body.size.toString())
        // (Murmur's server takes a change only from its own address.)
        request.set("Origin", upstream.origin)
      }
      request.set("Connection", "close")
      if (!up.write(request.serialized + (body ?: EMPTY))) throw DialException(DialError.UNREACHABLE)

      val buffer = ByteArrayOutputStream()
      var head: HttpHead? = null
      var framing: BodyFraming? = null
      var tracker: BodyTracker? = null
      val answer = ByteArrayOutputStream()
      while (true) {
        val data = up.read()
        if (late.get()) throw DialException(DialError.UNREACHABLE)
        val ended = data.isEmpty()
        if (head == null) {
          if (data.isNotEmpty()) buffer.write(data)
          while (head == null) {
            when (val parsed = HttpHead.parse(buffer.toByteArray())) {
              is HttpHead.Parsed.Head -> {
                if (parsed.head.status in 100 until 200 && parsed.head.status != 101) {
                  buffer.reset()
                  if (parsed.rest.isNotEmpty()) buffer.write(parsed.rest)
                  continue
                }
                if (parsed.head[Relay.MARK] == null) dialed.answered?.invoke()
                head = parsed.head
                val f = BodyFraming.response(parsed.head, method)
                framing = f
                tracker = BodyTracker(f).also { answer.write(it.consume(parsed.rest)) }
              }
              HttpHead.Parsed.Malformed -> throw DialException(DialError.UNREACHABLE)
              HttpHead.Parsed.Incomplete -> break
            }
          }
        } else {
          if (data.isNotEmpty()) answer.write(tracker!!.consume(data))
        }
        if (answer.size() > LIMIT || tracker?.malformed == true) throw DialException(DialError.UNREACHABLE)
        if (head != null) {
          if (tracker!!.finished) return Answer(head, answer.toByteArray())
          if (ended) {
            if (framing is BodyFraming.UntilClose) return Answer(head, answer.toByteArray())
            throw DialException(DialError.UNREACHABLE)
          }
        }
        if (ended) throw DialException(DialError.UNREACHABLE)
      }
    } finally {
      watch.cancel(false)
      up.cancel()
    }
  }
}
