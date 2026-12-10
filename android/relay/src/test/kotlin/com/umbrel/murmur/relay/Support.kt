package com.umbrel.murmur.relay

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import org.junit.jupiter.api.AfterEach
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.util.Collections
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import kotlin.test.fail

fun header(name: String, value: String): HttpHead.Header = HttpHead.Header(name, value)

/** The stand-in Murmur's id, which a code for it carries. */
val MURMUR_ID: String = "c3".repeat(32)

/** The carrier `relay(to=…)` gave it: where each Murmur is, to take one away or bring it back. */
internal val Relay.direct: DirectCarrier get() = carrier as DirectCarrier

/** What a stand-in Murmur answers with. */
data class Reply(val status: Int, val headers: List<HttpHead.Header> = emptyList(), val body: String = "")

val LOCALHOST: InetAddress = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))

/** A stand-in for someone's Murmur: answers each request with whatever the test hands back, and remembers what it was sent. */
internal class Upstairs(port: Int? = null) {
  private val listener: ServerSocket = ServerSocket()
  @Volatile
  private var handler: (HttpHead, ByteArray, Wire) -> Unit = { _, _, wire -> wire.finish() }
  private val seen = ArrayList<Pair<HttpHead, ByteArray>>()
  /** Connections a handler left open, kept from being collected while the test runs. */
  private val held: MutableList<Socket> = Collections.synchronizedList(ArrayList())
  /** How many connections it has taken. */
  val accepted = AtomicInteger()
  val port: Int

  init {
    listener.reuseAddress = true
    listener.bind(InetSocketAddress(LOCALHOST, port ?: 0))
    this.port = listener.localPort
    thread(isDaemon = true, name = "test-upstairs") {
      while (true) {
        val socket = try {
          listener.accept()
        } catch (_: IOException) {
          break
        }
        accepted.incrementAndGet()
        held.add(socket)
        thread(isDaemon = true, name = "test-upstairs-connection") { serve(socket) }
      }
    }
  }

  /** Where it's dialed, on this computer. */
  val upstream: Upstream get() = Upstream(false, "127.0.0.1", port)
  /** The address it knows itself by, which every request sent to it names: its own port on its own machine. */
  val own: Upstream get() = Upstream(false, "localhost", port)
  val requests: List<HttpHead> get() = synchronized(seen) { seen.map { it.first } }
  val bodies: List<ByteArray> get() = synchronized(seen) { seen.map { it.second } }

  fun stop() {
    listener.close()
  }

  fun answerRaw(handler: (request: HttpHead, body: ByteArray, wire: Wire) -> Unit) {
    this.handler = handler
  }

  /** Answers with a whole response. */
  fun answer(respond: (HttpHead) -> Reply) {
    answerRaw { request, _, wire ->
      val reply = respond(request)
      wire.write(response(reply.status, reply.headers, reply.body.toByteArray()))
      wire.finish()
    }
  }

  private fun serve(socket: Socket) {
    val wire = try {
      SocketWire(socket)
    } catch (_: IOException) {
      return
    }
    var buffer = EMPTY
    while (true) {
      val data = wire.read()
      buffer += data
      val parsed = HttpHead.parse(buffer)
      if (parsed is HttpHead.Parsed.Head) {
        val length = parsed.head["Content-Length"]?.toIntOrNull() ?: 0
        val body = ByteArrayOutputStream().apply { write(parsed.rest) }
        while (body.size() < length) {
          val more = wire.read()
          if (more.isEmpty()) return wire.cancel()
          body.write(more)
        }
        synchronized(seen) { seen.add(parsed.head to body.toByteArray()) }
        return handler(parsed.head, body.toByteArray(), wire)
      }
      if (data.isEmpty()) return wire.cancel()
    }
  }

  companion object {
    fun response(status: Int, headers: List<HttpHead.Header> = emptyList(), body: ByteArray = EMPTY): ByteArray {
      val head = HttpHead.response(status, "Test", headers)
      if (head["Content-Length"] == null && head["Transfer-Encoding"] == null) head.set("Content-Length", body.size.toString())
      return head.serialized + body
    }
  }
}

/** What a page would do, by hand: one request to the relay, and everything it says back. */
internal class Page(val relay: Relay) {
  val host: String get() = "127.0.0.1:${relay.port}"

  fun head(method: String, target: String, headers: List<HttpHead.Header> = emptyList(), cookie: Boolean = true, host: String? = null): HttpHead {
    val head = HttpHead("$method $target HTTP/1.1", listOf(header("Host", host ?: this.host)))
    val cookies = headers.filter { it.name == "Cookie" }.map { it.value }.toMutableList()
    if (cookie) cookies.add("${Relay.COOKIE}=${relay.secret}")
    head.headers.addAll(headers.filter { it.name != "Cookie" })
    if (cookies.isNotEmpty()) head.set("Cookie", cookies.joinToString("; "))
    return head
  }

  fun connect(): Socket = Socket(LOCALHOST, relay.port).apply { tcpNoDelay = true }

  /** Sends a request and reads until the relay hangs up. Null when it hangs up without answering, or never does. */
  fun send(head: HttpHead, body: ByteArray = EMPTY, timeoutMs: Long = 5_000): Answer? {
    val raw = sendRaw(head, body, timeoutMs) ?: return null
    val parsed = HttpHead.parse(raw) as? HttpHead.Parsed.Head ?: return null
    return Answer(parsed.head, BodyTracker(BodyFraming.response(parsed.head, "GET")).consume(parsed.rest))
  }

  /** Every byte the relay says back, until it hangs up. Null if it hadn't within the time. */
  fun sendRaw(head: HttpHead, body: ByteArray = EMPTY, timeoutMs: Long = 5_000): ByteArray? {
    val request = head.copy()
    if (body.isNotEmpty()) request.set("Content-Length", body.size.toString())
    val deadline = System.currentTimeMillis() + timeoutMs
    return try {
      connect().use { socket ->
        socket.getOutputStream().apply {
          write(request.serialized + body)
          flush()
        }
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(65536)
        val input = socket.getInputStream()
        while (true) {
          val left = deadline - System.currentTimeMillis()
          if (left <= 0) return null
          socket.soTimeout = left.toInt()
          val count = try {
            input.read(buffer)
          } catch (_: SocketTimeoutException) {
            return null
          } catch (_: IOException) {
            -1
          }
          if (count < 0) break
          out.write(buffer, 0, count)
        }
        out.toByteArray()
      }
    } catch (_: IOException) {
      null
    }
  }

  fun get(target: String, headers: List<HttpHead.Header> = emptyList(), cookie: Boolean = true): Answer? = send(head("GET", target, headers, cookie))

  /** A screen of the app, as a web view asks for one. */
  fun open(target: String, headers: List<HttpHead.Header> = emptyList()): Answer? =
    get(target, listOf(header("Sec-Fetch-Mode", "navigate"), header("Accept", "text/html")) + headers)

  fun post(target: String, json: JsonObject): Answer? =
    send(head("POST", target, listOf(header("Content-Type", "application/json"), header("Origin", "http://$host"), header("Sec-Fetch-Site", "same-origin"))), json.toString().toByteArray())
}

internal val Answer.text: String get() = body.decodeToString()

fun JsonObject?.string(name: String): String? = (this?.get(name) as? JsonPrimitive)?.takeIf { it.isString }?.content
fun JsonObject?.boolean(name: String): Boolean? = (this?.get(name) as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
fun JsonObject?.obj(name: String): JsonObject? = this?.get(name) as? JsonObject
fun JsonObject?.isNull(name: String): Boolean = this?.get(name) is JsonNull
fun json(vararg pairs: Pair<String, String>): JsonObject = JsonObject(pairs.associate { it.first to JsonPrimitive(it.second) as JsonElement })

/** Each test's own relay, folders and settings, put back as they were after it. */
open class Harness {
  private val teardowns = ArrayList<() -> Unit>()

  fun teardown(block: () -> Unit) {
    teardowns.add(block)
  }

  @AfterEach
  fun putBack() {
    for (block in teardowns.asReversed()) {
      try {
        block()
      } catch (_: Exception) {
      }
    }
    teardowns.clear()
  }

  /** The app's own page, as a folder: `<!doctype html>own`, and one file of its own. */
  fun ownPage(): File {
    val folder = folder()
    File(folder, "assets").mkdirs()
    File(folder, "index.html").writeText("<!doctype html>own")
    File(folder, "assets/own-1.js").writeText("own()")
    return folder
  }

  fun folder(): File {
    val folder = File(System.getProperty("java.io.tmpdir"), "murmur-tests-${UUID.randomUUID()}")
    teardown { folder.deleteRecursively() }
    return folder
  }

  /**
   * A relay on its own storage, with a carrier that reaches Murmurs on this computer (`relay.direct`), and opening a
   * stand-in Murmur, by `id`, if one is given.
   */
  internal fun relay(
    to: Upstairs? = null, id: String = MURMUR_ID, shell: File? = null, guarded: Boolean = true, storage: File = folder(),
    app: Relay.App = Relay.App("android", "phone", "1.0"),
  ): Relay {
    val relay = Relay(app, shell?.let { DirectoryShell(it) }, storage, guarded)
    val carrier = DirectCarrier()
    relay.carrier = carrier
    relay.start()
    teardown { relay.close() }
    if (to != null) {
      carrier.place(id, to.upstream)
      relay.open(Server(Remote(id, port = to.port)))
    }
    return relay
  }

  fun eventually(what: String, seconds: Double = 5.0, condition: () -> Boolean) {
    val deadline = System.currentTimeMillis() + (seconds * 1000).toLong()
    while (System.currentTimeMillis() < deadline) {
      if (condition()) return
      Thread.sleep(50)
    }
    fail("never happened: $what")
  }
}
