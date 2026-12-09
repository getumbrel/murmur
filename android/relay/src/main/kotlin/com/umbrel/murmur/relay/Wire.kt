// Connections, as the relay uses them: dial a Murmur, read and write in turn,
// and ask one small thing of a server and read its whole answer.
//
// Everything is plain blocking sockets and threads (java.net and javax.net.ssl),
// which Android has as they are, so nothing here needs the Android SDK. A
// thread that reads waits for bytes; another thread letting go of the
// connection is what wakes it.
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
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ThreadFactory
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.SNIHostName
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLException
import javax.net.ssl.SSLSocket

/** Why a Murmur couldn't be dialed. */
public enum class DialError {
  /** Nothing answered: it's off, somewhere else, or the address is wrong. */
  UNREACHABLE,

  /** The app isn't allowed onto the local network (`LocalNetwork`), or the system refused the connection. */
  DENIED,

  /** Something answered, with a certificate that isn't to be trusted: not the authority remembered for an Umbrel, or none the device knows. */
  UNTRUSTED,
}

/** @param unresolved The name couldn't be looked up at all, which is different from an address that doesn't answer. */
internal class DialException(val error: DialError, cause: Throwable? = null, val unresolved: Boolean = false) : Exception(error.name, cause)

/**
 * One end of a conversation. It's a connection on the network, or a stream the app's carrier opened to a Murmur from
 * anywhere (Anywhere.kt). One thread reads at a time and one writes at a time; the two may be different threads.
 */
internal interface Wire {
  /** The next bytes, waiting for them. Empty means the other side is done, or it broke. Never throws. */
  fun read(): ByteArray

  /** Writes, and says whether it went. Waiting for it is what holds a fast side back for a slow one. */
  fun write(bytes: ByteArray): Boolean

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
    if (closed.get()) return false
    return try {
      output.write(bytes)
      output.flush()
      true
    } catch (_: IOException) {
      false
    }
  }

  override fun finish() {
    if (!closed.compareAndSet(false, true)) return
    try {
      output.flush()
      // (TLS says it's done as it closes.)
      if (socket !is SSLSocket) socket.shutdownOutput()
    } catch (_: IOException) {
    }
    quietly { socket.close() }
  }

  override fun cancel() {
    if (closed.compareAndSet(false, true)) quietly { socket.close() }
  }
}

/** A stream the app's carrier opened, as a wire. Whatever the app's library throws is the stream ending. */
internal class CarriedWire(private val carried: Carried) : Wire {
  private val closed = AtomicBoolean()

  override fun read(): ByteArray {
    if (closed.get()) return EMPTY
    return try {
      carried.read()
    } catch (_: Exception) {
      EMPTY
    }
  }

  override fun write(bytes: ByteArray): Boolean {
    if (closed.get()) return false
    return try {
      carried.write(bytes)
      true
    } catch (_: Exception) {
      false
    }
  }

  override fun finish() {
    if (closed.compareAndSet(false, true)) quietly { carried.finish() }
  }

  override fun cancel() {
    if (closed.compareAndSet(false, true)) quietly { carried.cancel() }
  }
}

internal inline fun quietly(block: () -> Unit) {
  try {
    block()
  } catch (_: Exception) {
  }
}

/**
 * A connection to a Murmur, and the address its requests should name (its own on the home network, or the one it knows
 * itself by from anywhere). `address` is where a dial on the network got to, which a carried stream has none of.
 */
internal class Dialed(val wire: Wire, val upstream: Upstream, val address: InetAddress? = null)

/** A way to open a connection to a Murmur. Gives up after `timeoutMs`, with a `DialException`. */
internal fun interface Dialer {
  fun dial(timeoutMs: Long): Dialed
}

/** Threads that don't keep the process alive by themselves, named for what they do. */
internal fun threads(name: String): ThreadFactory {
  val count = AtomicInteger()
  return ThreadFactory { work -> Thread(work, "$name-${count.incrementAndGet()}").apply { isDaemon = true } }
}

/** What the parts that work without a relay share: a clock for giving up, and threads to look names up on. */
internal object Background {
  val timer: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor(threads("murmur-timer"))
  val lookups: ExecutorService = Executors.newCachedThreadPool(threads("murmur-lookup"))
}

internal fun now(): Long = System.nanoTime() / 1_000_000

/**
 * Whether the device lets the app onto the network it's on. From Android 17 an app needs the person's permission before
 * it reaches any address on the local network, and a connection it isn't allowed doesn't fail, it waits until it gives up.
 * So the relay asks first, before every dial to a home address (`Hope.isLocal`, by its name or by where the name leads),
 * instead of telling from the error.
 */
public object LocalNetwork {
  /**
   * The app answers. With `ask`, it may put the system's question to the person first and wait for their answer: that's
   * only when the person has just asked the app to look (finding a Murmur, or an address they typed). Called on a relay
   * thread.
   */
  @Volatile
  public var allowed: (ask: Boolean) -> Boolean = { true }

  /** The app's answer, and no if the app's answer was to throw. */
  internal fun allows(ask: Boolean): Boolean = try {
    allowed(ask)
  } catch (_: Exception) {
    false
  }
}

/**
 * Looking up names. Sometimes the system can't find a name it found a minute ago (`umbrel.local` with a VPN as the
 * phone's main connection, or on an Android that doesn't look up `.local` names at all), though the Umbrel is right
 * there. So what a name led to is remembered, and used when the system has no answer.
 */
public object Names {
  /** How the system is asked. */
  @Volatile
  public var system: (String) -> List<InetAddress> = { InetAddress.getAllByName(it).toList() }

  private val remembered = ConcurrentHashMap<String, List<InetAddress>>()

  /** The addresses a name stands for, IPv4 first. What it last stood for when the system can't say; it throws when there's nothing. */
  public fun resolve(host: String): List<InetAddress> {
    if (isLiteral(host)) return InetAddress.getAllByName(host).toList()
    val name = host.lowercase()
    val found = try {
      system(host)
    } catch (e: Exception) {
      return remembered[name] ?: throw e as? UnknownHostException ?: UnknownHostException(host).apply { initCause(e) }
    }
    if (found.isEmpty()) return remembered[name] ?: throw UnknownHostException(host)
    val ordered = ipv4First(found)
    remembered[name] = ordered
    return ordered
  }

  /** What the app's browsing found a name leads to (`Browsed.Host`), for when the system can't look it up. */
  public fun learn(host: String, address: InetAddress) {
    remembered.merge(host.lowercase(), listOf(address)) { old, new -> ipv4First((new + old).distinct()) }
  }

  /** What a name was last known to lead to, if anything. */
  internal fun recall(host: String): List<InetAddress>? = remembered[host.lowercase()]

  /** Forgets every name, as a new start of the app would. */
  internal fun forget() {
    remembered.clear()
  }

  private fun ipv4First(addresses: List<InetAddress>): List<InetAddress> = addresses.sortedBy { it !is Inet4Address }

  /** An address written as one, which needs no looking up. */
  internal fun isLiteral(host: String): Boolean =
    host.contains(':') || host.split('.').let { parts -> parts.size == 4 && parts.all { it.isNotEmpty() && it.all { c -> c in '0'..'9' } } }
}

internal object Dial {
  /** How long a Murmur gets to pick up. */
  const val PATIENCE_MS: Long = 10_000

  /**
   * The way to a Murmur at an address on the network.
   * @param via An address to connect to instead of looking the name up (`Server.address`). The name is still what
   *   the requests and the certificate's check go by.
   */
  fun to(upstream: Upstream, anchor: ByteArray? = null, via: String? = null): Dialer = Dialer { timeout ->
    val (wire, address) = open(upstream, anchor, timeout, via)
    Dialed(wire, upstream, address)
  }

  /** The way to a Murmur from anywhere, by the app's carrier. */
  fun to(remote: Remote, carrier: Carrier): Dialer = Dialer { timeout ->
    val stream = try {
      carrier.open(remote, timeout)
    } catch (e: Exception) {
      throw DialException(DialError.UNREACHABLE, e)
    }
    Dialed(CarriedWire(stream), remote.upstream)
  }

  /**
   * Opens a connection to a Murmur, within `timeoutMs` all told (finding the name, connecting, and the TLS handshake),
   * and says which address it reached.
   * @param anchor The one authority whose certificates are accepted (an Umbrel's own, Trust.kt). Without it, the device's usual trust.
   */
  fun open(upstream: Upstream, anchor: ByteArray? = null, timeoutMs: Long = PATIENCE_MS, via: String? = null): Pair<Wire, InetAddress> {
    // Not allowed onto the local network: no connection is tried, since one would only wait out its time.
    val home = Hope.isLocal(upstream.host)
    if (home && !LocalNetwork.allows(false)) throw DialException(DialError.DENIED)
    val deadline = now() + timeoutMs
    var last: Exception? = null
    val found = try {
      if (via != null) InetAddress.getAllByName(via).toList() else lookup(upstream.dialHost, timeoutMs)
    } catch (e: UnknownHostException) {
      throw DialException(DialError.UNREACHABLE, e, unresolved = true)
    } catch (e: IOException) {
      throw failure(e)
    }
    // A name that doesn't look like a home's may still lead to one (`nas.lan`): the address decides too, before any socket.
    val addresses = if (home || found.none { Hope.isLocal(it) } || LocalNetwork.allows(false)) found else found.filter { !Hope.isLocal(it) }
    if (addresses.isEmpty()) throw DialException(DialError.DENIED)
    // Each address the name has, IPv4 first, until one picks up.
    for (address in addresses) {
      val left = deadline - now()
      if (left <= 0) break
      val socket = Socket()
      try {
        socket.tcpNoDelay = true
        socket.connect(InetSocketAddress(address, upstream.port), left.toInt().coerceAtLeast(1))
        if (!upstream.secure) return SocketWire(socket) to address
        return SocketWire(handshake(socket, upstream, anchor, (deadline - now()).coerceAtLeast(1))) to address
      } catch (e: SSLException) {
        quietly { socket.close() }
        throw DialException(DialError.UNTRUSTED, e)
      } catch (e: IOException) {
        quietly { socket.close() }
        last = e
      } catch (e: IllegalArgumentException) {
        // A port out of range.
        quietly { socket.close() }
        last = e
      }
    }
    throw failure(last)
  }

  /** Why it didn't open: the system said no (which asking first should have caught), or nothing answered. */
  private fun failure(error: Exception?): DialException {
    val said = generateSequence(error as Throwable?) { it.cause }.mapNotNull { it.message }.joinToString(" ")
    val refused = listOf("EPERM", "EACCES", "Operation not permitted", "Permission denied").any { said.contains(it) }
    return DialException(if (refused) DialError.DENIED else DialError.UNREACHABLE, error)
  }

  /** The addresses a name stands for (`Names`), given up on with the rest of the dial. */
  private fun lookup(host: String, timeoutMs: Long): List<InetAddress> {
    if (Names.isLiteral(host)) return InetAddress.getAllByName(host).toList()
    val asked = Background.lookups.submit<List<InetAddress>> { Names.resolve(host) }
    return try {
      asked.get(timeoutMs, TimeUnit.MILLISECONDS)
    } catch (_: TimeoutException) {
      asked.cancel(true)
      // The system taking too long to say is the system having no answer.
      Names.recall(host) ?: throw UnknownHostException(host)
    } catch (e: ExecutionException) {
      throw e.cause as? IOException ?: IOException(e.cause)
    } catch (e: InterruptedException) {
      Thread.currentThread().interrupt()
      throw IOException(e)
    }
  }

  private fun handshake(socket: Socket, upstream: Upstream, anchor: ByteArray?, timeoutMs: Long): SSLSocket {
    val context = if (anchor != null) Trust.context(anchor) else SSLContext.getDefault()
    val tls = context.socketFactory.createSocket(socket, upstream.dialHost, upstream.port, true) as SSLSocket
    val parameters = tls.sslParameters
    // Without an authority of its own, the certificate must be for the name that was dialed, as a browser would have it.
    // With one, the name isn't part of it (Trust.kt).
    if (anchor == null) parameters.endpointIdentificationAlgorithm = "HTTPS"
    if (!Names.isLiteral(upstream.dialHost)) {
      try {
        parameters.serverNames = listOf(SNIHostName(upstream.dialHost))
      } catch (_: IllegalArgumentException) {
        // A name TLS can't carry: the server picks its own certificate.
      }
    }
    tls.sslParameters = parameters
    tls.soTimeout = timeoutMs.coerceIn(1, Int.MAX_VALUE.toLong()).toInt()
    tls.startHandshake()
    tls.soTimeout = 0
    return tls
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

  /** Asks a Murmur for one thing and reads the whole answer. Redirects aren't followed: where one points is the answer. */
  fun get(upstream: Upstream, target: String, anchor: ByteArray? = null, cookies: String? = null, timeoutMs: Long = 8_000): Answer =
    send(Dial.to(upstream, anchor), "GET", target, cookies = cookies, timeoutMs = timeoutMs)

  /** Asks by whatever way is given, all within `timeoutMs`. A `body` is sent as JSON. Throws a `DialException` when there's no answer. */
  fun send(dial: Dialer, method: String, target: String, body: ByteArray? = null, cookies: String? = null, timeoutMs: Long = 8_000): Answer {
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
      // As it is on disk: a kept file is stored once and served to whatever asks.
      request.set("Accept-Encoding", "identity")
      request.set("User-Agent", "Murmur")
      if (!cookies.isNullOrEmpty()) request.set("Cookie", cookies)
      if (body != null) {
        request.set("Content-Type", "application/json")
        request.set("Content-Length", body.size.toString())
        // (Murmur's server takes a change only from its own address.)
        request.set("Origin", upstream.origin)
      }
      request.set("Connection", "close")
      up.write(request.serialized + (body ?: EMPTY))

      var buffer = EMPTY
      var head: HttpHead? = null
      var tracker: BodyTracker? = null
      val answer = ByteArrayOutputStream()
      while (true) {
        val data = up.read()
        if (late.get()) throw DialException(DialError.UNREACHABLE)
        val ended = data.isEmpty()
        if (head == null) {
          buffer += data
          when (val parsed = HttpHead.parse(buffer)) {
            is HttpHead.Parsed.Head -> {
              head = parsed.head
              tracker = BodyTracker(BodyFraming.response(parsed.head, method)).also { answer.write(it.consume(parsed.rest)) }
            }
            HttpHead.Parsed.Malformed -> throw DialException(DialError.UNREACHABLE)
            HttpHead.Parsed.Incomplete -> {}
          }
        } else {
          answer.write(tracker!!.consume(data))
        }
        if (answer.size() > LIMIT || tracker?.malformed == true) throw DialException(DialError.UNREACHABLE)
        if (head != null && (tracker!!.finished || ended)) return Answer(head, answer.toByteArray())
        if (ended) throw DialException(DialError.UNREACHABLE)
      }
    } finally {
      watch.cancel(false)
      up.cancel()
    }
  }
}
