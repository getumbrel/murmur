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
import java.math.BigInteger
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.SocketTimeoutException
import java.security.KeyPairGenerator
import java.security.KeyStore
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.Signature
import java.security.cert.CertificateFactory
import java.security.cert.X509Certificate
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Collections
import java.util.UUID
import java.util.concurrent.atomic.AtomicInteger
import javax.net.ssl.KeyManagerFactory
import javax.net.ssl.SSLContext
import kotlin.concurrent.thread
import kotlin.test.fail

fun header(name: String, value: String): HttpHead.Header = HttpHead.Header(name, value)

/** What a stand-in Murmur answers with. */
data class Reply(val status: Int, val headers: List<HttpHead.Header> = emptyList(), val body: String = "")

val LOCALHOST: InetAddress = InetAddress.getByAddress(byteArrayOf(127, 0, 0, 1))

/** A stand-in for someone's Murmur: answers each request with whatever the test hands back, and remembers what it was sent. */
internal class Upstairs(identity: Identity? = null, port: Int? = null) {
  private val listener: ServerSocket = identity?.server?.serverSocketFactory?.createServerSocket() ?: ServerSocket()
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

  val upstream: Upstream get() = Upstream(false, "127.0.0.1", port)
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
    send(head("POST", target, listOf(header("Content-Type", "application/json"))), json.toString().toByteArray())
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
    LocalNetwork.allowed = { true }
    Names.system = { InetAddress.getAllByName(it).toList() }
    Names.forget()
  }

  /** Whatever is on this computer's port 80 (a pretend Umbrel, while developing) is nobody's authority here. */
  fun noUmbrelHere() {
    Trust.port = 9
    teardown { Trust.port = 80 }
  }

  fun folder(): File {
    val folder = File(System.getProperty("java.io.tmpdir"), "murmur-tests-${UUID.randomUUID()}")
    teardown { folder.deleteRecursively() }
    return folder
  }

  /** A relay on its own storage, connected to a stand-in Murmur if one is given. */
  internal fun relay(
    to: Upstairs? = null, shell: File? = null, guarded: Boolean = true, storage: File = folder(), app: Relay.App = Relay.App("android", "phone", "1.0"),
  ): Relay {
    if (Trust.port == 80) noUmbrelHere()
    val relay = Relay(app, shell?.let { DirectoryShell(it) }, storage, guarded)
    relay.start()
    teardown { relay.close() }
    if (to != null) relay.connect(Found(to.upstream, Where.NETWORK, false))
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

// ── Certificates, made here with the JDK alone ───────────────────────────────

/** Just enough DER to write a certificate. */
object Der {
  fun tlv(tag: Int, content: ByteArray): ByteArray {
    val length = content.size
    val head = when {
      length < 0x80 -> byteArrayOf(length.toByte())
      length < 0x100 -> byteArrayOf(0x81.toByte(), length.toByte())
      else -> byteArrayOf(0x82.toByte(), (length shr 8).toByte(), length.toByte())
    }
    return byteArrayOf(tag.toByte()) + head + content
  }

  fun seq(vararg parts: ByteArray): ByteArray = tlv(0x30, parts.fold(EMPTY) { all, part -> all + part })
  fun set(vararg parts: ByteArray): ByteArray = tlv(0x31, parts.fold(EMPTY) { all, part -> all + part })
  fun int(value: BigInteger): ByteArray = tlv(0x02, value.toByteArray())
  fun bool(value: Boolean): ByteArray = tlv(0x01, byteArrayOf(if (value) 0xff.toByte() else 0))
  fun octets(value: ByteArray): ByteArray = tlv(0x04, value)
  fun bits(value: ByteArray, unused: Int = 0): ByteArray = tlv(0x03, byteArrayOf(unused.toByte()) + value)
  fun utf8(text: String): ByteArray = tlv(0x0C, text.toByteArray())
  fun explicit(number: Int, content: ByteArray): ByteArray = tlv(0xA0 + number, content)

  fun oid(dotted: String): ByteArray {
    val parts = dotted.split('.').map { it.toLong() }
    val out = ByteArrayOutputStream()
    out.write((parts[0] * 40 + parts[1]).toInt())
    for (part in parts.drop(2)) {
      val groups = ArrayList<Int>()
      var value = part
      do {
        groups.add((value and 0x7f).toInt())
        value = value shr 7
      } while (value > 0)
      for (i in groups.indices.reversed()) out.write(groups[i] or if (i > 0) 0x80 else 0)
    }
    return tlv(0x06, out.toByteArray())
  }

  fun time(at: Instant): ByteArray {
    val year = at.atZone(ZoneOffset.UTC).year
    return if (year in 1950..2049) tlv(0x17, DateTimeFormatter.ofPattern("yyMMddHHmmss'Z'").withZone(ZoneOffset.UTC).format(at).toByteArray())
    else tlv(0x18, DateTimeFormatter.ofPattern("yyyyMMddHHmmss'Z'").withZone(ZoneOffset.UTC).format(at).toByteArray())
  }

  fun name(common: String): ByteArray = seq(set(seq(oid("2.5.4.10"), utf8("Umbrel"))), set(seq(oid("2.5.4.3"), utf8(common))))
}

/** A server's certificate, the chain it sends, and TLS that answers with it. */
class Identity(val chain: List<X509Certificate>, val key: PrivateKey) {
  val server: SSLContext by lazy {
    val store = KeyStore.getInstance("PKCS12").apply {
      load(null, null)
      setKeyEntry("server", key, "test".toCharArray(), chain.toTypedArray())
    }
    val keys = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm()).apply { init(store, "test".toCharArray()) }
    SSLContext.getInstance("TLS").apply { init(keys.keyManagers, null, null) }
  }
}

/** An authority made for the test, the way each Umbrel makes its own, which issues server certificates. */
class Authority private constructor(private val key: PrivateKey, val x509: X509Certificate, private val subject: ByteArray) {
  /** Its own certificate, DER. */
  val certificate: ByteArray get() = x509.encoded
  val pem: String get() = "-----BEGIN CERTIFICATE-----\n" + Base64.getMimeEncoder(64, "\n".toByteArray()).encodeToString(certificate) + "\n-----END CERTIFICATE-----\n"

  /**
   * A server certificate from it.
   * @param uses What it's for (extended key usage); null for no say.
   */
  fun issue(
    name: String = "umbrel.local", from: Instant = Instant.now().minusSeconds(3600), until: Instant = Instant.now().plusSeconds(86_400),
    uses: List<String>? = listOf(SERVER_AUTH),
  ): Identity {
    val pair = ec()
    val extensions = mutableListOf(
      extension("2.5.29.19", Der.seq()),
      extension("2.5.29.15", Der.bits(byteArrayOf(0x80.toByte()), unused = 7), critical = true),
      extension("2.5.29.17", Der.seq(Der.tlv(0x82, name.toByteArray()), Der.tlv(0x87, byteArrayOf(127, 0, 0, 1)))),
    )
    if (uses != null) extensions.add(extension("2.5.29.37", Der.seq(*uses.map { Der.oid(it) }.toTypedArray())))
    val leaf = sign(key, subject, Der.name(name), pair.public.encoded, from, until, extensions)
    return Identity(listOf(leaf, x509), pair.private)
  }

  companion object {
    const val SERVER_AUTH = "1.3.6.1.5.5.7.3.1"
    const val CLIENT_AUTH = "1.3.6.1.5.5.7.3.2"

    fun make(name: String = "Test Local HTTPS CA"): Authority {
      val pair = ec()
      val subject = Der.name(name)
      val certificate = sign(
        pair.private, subject, subject, pair.public.encoded, Instant.now().minusSeconds(3600), Instant.now().plusSeconds(2 * 86_400),
        listOf(extension("2.5.29.19", Der.seq(Der.bool(true)), critical = true), extension("2.5.29.15", Der.bits(byteArrayOf(0x06), unused = 1), critical = true)),
      )
      return Authority(pair.private, certificate, subject)
    }

    private fun ec() = KeyPairGenerator.getInstance("EC").apply { initialize(256) }.generateKeyPair()

    private fun extension(oid: String, value: ByteArray, critical: Boolean = false): ByteArray =
      if (critical) Der.seq(Der.oid(oid), Der.bool(true), Der.octets(value)) else Der.seq(Der.oid(oid), Der.octets(value))

    private fun sign(
      signer: PrivateKey, issuer: ByteArray, subject: ByteArray, publicKey: ByteArray, from: Instant, until: Instant, extensions: List<ByteArray>,
    ): X509Certificate {
      val algorithm = Der.seq(Der.oid("1.2.840.10045.4.3.2"))
      val tbs = Der.seq(
        Der.explicit(0, Der.int(BigInteger.valueOf(2))),
        Der.int(BigInteger(63, SecureRandom()).add(BigInteger.ONE)),
        algorithm,
        issuer,
        Der.seq(Der.time(from), Der.time(until)),
        subject,
        publicKey,
        Der.explicit(3, Der.seq(*extensions.toTypedArray())),
      )
      val signature = Signature.getInstance("SHA256withECDSA").apply {
        initSign(signer)
        update(tbs)
      }.sign()
      val der = Der.seq(tbs, algorithm, Der.bits(signature))
      return CertificateFactory.getInstance("X.509").generateCertificate(der.inputStream()) as X509Certificate
    }
  }
}
