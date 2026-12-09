// The relay: the person's own Murmur, on a local address.
//
// A web view only gives a page the microphone, the clipboard and sharing in a
// secure context, and at home most Murmurs are plain http
// (http://umbrel.local). A page from this device itself is always secure. So
// the app's web view opens http://127.0.0.1:<port>, and the relay passes
// every request on to the Murmur the person chose, byte for byte, changing
// only the names in a few headers. Murmur's server sees what a browser at its
// own address would send, and its page behaves exactly as it does in one:
// cookies, uploads, streamed replies and the live connection included. It is
// the desktop app's arrangement (desktop/main.ts), with the server at the
// other end of the network instead of inside the app.
//
// The relay also keeps the app itself on the device and opens it when Murmur
// doesn't answer (Kept.kt), and serves the app's own first-run page and its
// small API under /__app/ (Shell.kt).
//
// Nothing else on the device may use it: every request must carry a cookie
// only the app's own web view has, new each launch, the way the desktop app's
// server wants its header (server/app.ts, `requireHeader`). On Android the app
// can also say whether a connection comes from its own process (`admits`), so a
// cookie that ended up elsewhere on the device isn't enough.
//
// The twin of ios/MurmurKit/Sources/MurmurKit/Relay.swift, with threads where
// it has a queue: each connection has a thread of its own (Exchange.kt), and
// what the relay remembers is behind one lock, held only to read or change it.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.Base64
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * The Murmur this device opens. Saved as `murmur.json` in the relay's storage:
 *
 *     {"upstream": {"secure": false, "host": "umbrel.local", "port": 18793}, "where": "umbrel",
 *      "cookies": {"UMBREL_APP_SESSION": "…"}, "anchor": "<base64 DER>", "remote": {"id": "<64 hex>", "relay": "https://…", "port": 18793},
 *      "away": true, "address": "192.168.1.20"}
 *
 * `anchor`, `remote` (and its `relay`), `away` and `address` are left out when there are none. It's the iPhone app's
 * shape (ios/MurmurKit/Sources/MurmurKit/Relay.swift), and `address` is this one's alone.
 */
public class Server(
  public val upstream: Upstream,
  public val where: Where,
  /** Sign-in cookies from whatever sits in front of Murmur (umbrelOS's), kept here and sent along, never shown to the page. */
  public val cookies: Map<String, String> = emptyMap(),
  /** The one authority whose certificates it's trusted by: an Umbrel's own (Trust.kt), DER. Null for the device's usual trust. */
  public val anchor: ByteArray? = null,
  /** Where it is from anywhere, once its server has said (Anywhere.kt). Missing in what earlier builds saved. */
  public val remote: Remote? = null,
  /** It didn't answer the last time a page asked. Missing in what earlier builds saved. */
  public val away: Boolean? = null,
  /**
   * Where its name last led (an IP address, no port), for when the name can't be looked up. Used only for an Umbrel known
   * by its own certificate (`anchor`), which whatever answers there must show, and never for a name that was looked up and
   * didn't answer. Missing in what earlier builds saved, and for an address that's an IP already.
   */
  public val address: String? = null,
) {
  /** What to show for it (see `Found.host`). */
  public val host: String get() = Found(upstream, where, false).host

  internal fun copy(
    where: Where = this.where, cookies: Map<String, String> = this.cookies, anchor: ByteArray? = this.anchor,
    remote: Remote? = this.remote, away: Boolean? = this.away, address: String? = this.address,
  ): Server = Server(upstream, where, cookies, anchor, remote, away, address)

  override fun equals(other: Any?): Boolean =
    other is Server && other.upstream == upstream && other.where == where && other.cookies == cookies &&
      (other.anchor?.contentEquals(anchor) ?: (anchor == null)) && other.remote == remote && other.away == away &&
      other.address == address

  override fun hashCode(): Int = (upstream.hashCode() * 31 + where.hashCode()) * 31 + cookies.hashCode()

  override fun toString(): String = "Server(${upstream.origin}, $where, cookies=${cookies.keys}, anchor=${anchor != null}, remote=$remote, away=$away, address=$address)"

  internal fun json(): JsonObject = buildJsonObject {
    putJsonObject("upstream") {
      put("secure", upstream.secure)
      put("host", upstream.host)
      put("port", upstream.port)
    }
    put("where", where.raw)
    putJsonObject("cookies") { for ((name, value) in cookies) put(name, value) }
    if (anchor != null) put("anchor", Base64.getEncoder().encodeToString(anchor))
    if (remote != null) {
      putJsonObject("remote") {
        put("id", remote.id)
        if (remote.relay != null) put("relay", remote.relay)
        put("port", remote.port)
      }
    }
    if (away != null) put("away", away)
    if (address != null) put("address", address)
  }

  internal companion object {
    fun read(json: JsonObject): Server? {
      val upstream = json["upstream"] as? JsonObject ?: return null
      val secure = upstream.boolean("secure") ?: return null
      val host = upstream.string("host") ?: return null
      val port = upstream.port("port") ?: return null
      val where = Where.of(json.string("where")) ?: return null
      val cookies = (json["cookies"] as? JsonObject)?.mapValues { (_, value) -> (value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null }
        ?: return null
      val anchor = if (json["anchor"].isMissing()) null else json.string("anchor")?.let { runCatching { Base64.getDecoder().decode(it) }.getOrNull() } ?: return null
      val remote = if (json["remote"].isMissing()) {
        null
      } else {
        val value = json["remote"] as? JsonObject ?: return null
        Remote(value.string("id") ?: return null, if (value["relay"].isMissing()) null else value.string("relay") ?: return null, value.port("port") ?: return null)
      }
      val away = if (json["away"].isMissing()) null else json.boolean("away") ?: return null
      val address = if (json["address"].isMissing()) null else json.string("address")?.takeIf { Names.isLiteral(it) } ?: return null
      return Server(Upstream(secure, host, port), where, cookies, anchor, remote, away, address)
    }
  }
}

private fun kotlinx.serialization.json.JsonElement?.isMissing(): Boolean = this == null || this is kotlinx.serialization.json.JsonNull
private fun JsonObject.string(name: String): String? = (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.content
private fun JsonObject.boolean(name: String): Boolean? = (this[name] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
internal fun JsonObject.port(name: String): Int? = (this[name] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it in 0..65535 }

/** What the device's connection says about whether a Murmur could answer at all. */
internal object Hope {
  /**
   * A name or address that only means something on the network it's on: a home's. By the name alone. This device's own
   * (loopback) isn't, nor is Tailscale's (`100.64.0.0/10`, which is also carrier-grade NAT's, and `.ts.net` names).
   * Where a name leads is `isLocal(address)`'s to say.
   */
  fun isLocal(host: String): Boolean {
    val name = host.lowercase()
    if (name == "localhost" || name.startsWith("127.") || name == "[::1]") return false
    if (name.endsWith(".ts.net")) return false
    if (name.endsWith(".local") || !name.contains('.') && !name.contains(':')) return true
    val pieces = name.split('.').filter { it.isNotEmpty() }
    val parts = pieces.mapNotNull { piece -> piece.toIntOrNull()?.takeIf { it in 0..255 } }
    if (parts.size != 4 || pieces.size != 4) return name.startsWith("[fe80:") || name.startsWith("[fd") || name.startsWith("[fc")
    return parts[0] == 10 || parts[0] == 192 && parts[1] == 168 || parts[0] == 172 && parts[1] in 16..31 || parts[0] == 169 && parts[1] == 254
  }

  /**
   * An address on a home's network, whatever name led to it (`nas.lan`, `murmur.home.arpa`, `fritz.box` look like any
   * other name): a private IPv4 address, a link-local one, or a unique-local IPv6 one. Never this device's own, and never
   * Tailscale's 100.64.0.0/10, which isn't private in this sense.
   */
  fun isLocal(address: InetAddress): Boolean {
    if (address.isLoopbackAddress) return false
    if (address.isSiteLocalAddress || address.isLinkLocalAddress) return true
    val bytes = address.address
    return bytes.size == 16 && bytes[0].toInt() and 0xfe == 0xfc
  }

  /** Whether there's no point waiting on it: a Murmur at a home address, and a device with no Wi-Fi, cable or VPN to be at home through. */
  fun none(host: String, wifi: Boolean, wired: Boolean, other: Boolean): Boolean = isLocal(host) && !wifi && !wired && !other
}

/**
 * What the device is connected by, as the app's network callback last said. `other` is anything that may lead home
 * besides Wi-Fi and a cable: a VPN (Tailscale), for one.
 */
public data class Network(val wifi: Boolean, val wired: Boolean, val other: Boolean)

/** Why a code didn't lead to a Murmur. */
internal enum class CodeError(val raw: String) {
  /** The Murmur answered and wouldn't take it: used already, or more than ten minutes old. */
  REFUSED("code"),

  /** Nothing answered: the Murmur is off, or this device has no connection. */
  UNREACHABLE("unreachable"),
}

/** What showing a code to a Murmur came to. */
internal sealed class Introduced {
  class Led(val found: Found) : Introduced()
  class Failed(val error: CodeError) : Introduced()
}

/**
 * @param shell The app's own built page (index.html and its assets), served under /__app/.
 * @param storage Where the chosen Murmur and the kept copy of its app live: a folder of the app's own.
 * @param guarded False only for development on a computer, where a browser stands in for the app's web view.
 * @param firstPort The first port to try (`PORT`, unless something else on this computer has it).
 */
public class Relay(
  public val app: App,
  internal val shell: ShellFiles?,
  private val storage: File,
  private val guarded: Boolean = true,
  private val firstPort: Int = PORT,
) {
  /**
   * The app, as the page and a Murmur are told of it.
   * @param device The kind of device it's on, in the page's words ("phone", "tablet").
   * @param name What a Murmur's Settings › Anywhere lists this device as: its own name, where the device has one.
   */
  public data class App(val platform: String, val device: String, val version: String, val name: String = device)

  /** Why the app's own page is standing in for Murmur. */
  internal enum class Reach(val raw: String) {
    UNREACHABLE("unreachable"),
    DENIED("local-network-denied"),

    /** An Umbrel answered with a certificate from another authority than the one remembered for it (Trust.kt). */
    CHANGED("identity-changed");

    companion object {
      fun of(error: DialError): Reach = when (error) {
        DialError.UNREACHABLE -> UNREACHABLE
        DialError.DENIED -> DENIED
        DialError.UNTRUSTED -> CHANGED
      }
    }
  }

  public companion object {
    /** The cookie every request must carry. */
    public const val COOKIE: String = "murmur_app"

    /** The port the page's address is built on. Browser storage is filed by address, so it has to stay put. */
    public const val PORT: Int = 28687

    /** How long a page waits on Murmur before the kept one opens instead (sw.js's PATIENCE). */
    @Volatile
    internal var patienceMs: Long = 3_000

    /** How long after a page opens the app is looked at for keeping: once the page has what it needs for its first screen (src/lib/keep-app.ts). */
    @Volatile
    internal var keepAfterMs: Long = 2_000

    /** How long home gets to answer when there's another way: on the same Wi-Fi it answers in a few milliseconds. */
    @Volatile
    internal var homePatienceMs: Long = 1_500

    /** How often home is tried again while the other way is in use. */
    @Volatile
    internal var homeAgainMs: Long = 20_000

    /** How long a connection to the relay gets to send its request's head. */
    @Volatile
    internal var headTimeoutMs: Long = 30_000

    private val LOOPBACK: InetAddress = InetAddress.getByAddress("localhost", byteArrayOf(127, 0, 0, 1))
  }

  public val secret: String = ByteArray(24).also { SecureRandom().nextBytes(it) }.let { Base64.getUrlEncoder().withoutPadding().encodeToString(it) }

  /** The port it's listening on, once started. */
  @Volatile
  public var port: Int = 0
    private set

  /**
   * Called when the page's API connects this device to a Murmur, or forgets it, and when the Murmur's way from anywhere
   * is learned. On one of the relay's threads, one call at a time, in order: the app moves to its main thread itself.
   */
  @Volatile
  public var onServerChange: ((Server?) -> Unit)? = null

  /**
   * Called when what sits in front of Murmur (umbrelOS's sign-in) stops letting the page's calls through: its session ran
   * out. Opening the page again is what takes the person to its sign-in. On one of the relay's threads: the app moves to
   * its main thread itself.
   */
  @Volatile
  public var onSignedOut: (() -> Unit)? = null

  /** The way to a Murmur from anywhere, which the app brings (Anywhere.kt). Set before `start`. Without it, home is the only way. */
  @Volatile
  public var carrier: Carrier? = null

  /** What the device is connected by right now, or null when that isn't known (and then a Murmur is always waited for). */
  @Volatile
  public var network: () -> Network? = { null }

  /**
   * The app's own calls: asked for any `/__app/api/<name>` the relay doesn't answer itself, before it says 404. True if it
   * took the call (and answered it). Only the app's own web view reaches it, as with everything else. It runs on the
   * exchange's thread, and may wait.
   */
  @Volatile
  public var own: ((Call) -> Boolean)? = null

  /**
   * Whether a connection comes from the app's own process: asked once for each accepted connection, before anything of
   * it is read. A cookie is sent to every port of this device, so it can end up somewhere else on the phone; where the
   * web view connects from inside the app's process, this makes a cookie taken elsewhere worth nothing.
   *
   * What's decided from it (`Admission`): the first request of the launch that carries the app's cookie (which only the
   * app's own web view has at that moment) says whether the web view connects from this process. If it does, every
   * connection from anywhere else is let go without a word from then on, the right cookie or not, except a sign-in coming
   * back from the person's browser (`isReturn`). If it doesn't, the check is off for the rest of the launch and the cookie
   * alone decides, as before. False, or throwing, is "not this process". Null (the computer's stand-in, the tests)
   * checks nothing.
   */
  @Volatile
  public var admits: ((Socket) -> Boolean)? = null

  /** Told once a launch, on a relay thread, which way `admits` was decided: true if only this process is served. */
  @Volatile
  public var onAdmission: ((strict: Boolean) -> Unit)? = null

  internal val admission = Admission { strict -> onAdmission?.invoke(strict) }

  /** Each connection's thread, and the threads that pass a request on and keep the app. */
  internal val pool: ExecutorService = Executors.newCachedThreadPool(threads("murmur-relay"))
  private val timer = Executors.newSingleThreadScheduledExecutor(threads("murmur-relay-timer"))
  private val keeper = Keeper(pool)
  private val exchanges: MutableSet<Exchange> = ConcurrentHashMap.newKeySet()
  private val listening = Any()
  private var listener: ServerSocket? = null

  // Behind `lock`:
  private val lock = Any()
  private var saved: Server?
  private var keptStore: KeptStore?
  private var reachNow: Reach? = null
  private var failedAt: Long? = null
  private var signedOutAt: Long? = null
  /** Murmur's address at home didn't answer and the way from anywhere is being used. Home is tried again quietly, now and then. */
  private var out = false
  private var triedHomeAt: Long? = null
  private var learnedAt: Long? = null
  /** Murmurs a code has just led to, by the address the page was given for them, until the person opens one (Shell.kt). */
  private val introduced = HashMap<String, Found>()

  /** One writer of `murmur.json` at a time, each writing what's latest. */
  private val saving = Any()

  init {
    storage.mkdirs()
    saved = runCatching { Json.parseToJsonElement(file.readText()) as? JsonObject }.getOrNull()?.let { Server.read(it) }
    keptStore = saved?.let { store(it) }
  }

  // ── The chosen Murmur ─────────────────────────────────────────────────────

  private val file: File get() = File(storage, "murmur.json")

  private fun store(server: Server): KeptStore = KeptStore(File(File(storage, "kept"), server.upstream.key))

  public val server: Server? get() = synchronized(lock) { saved }

  internal val kept: KeptStore? get() = synchronized(lock) { keptStore }

  internal var reach: Reach?
    get() = synchronized(lock) { reachNow }
    set(value) = synchronized(lock) { reachNow = value }

  /** The page's address. */
  public val origin: String get() = "http://127.0.0.1:$port"

  /**
   * The way in for the app's own web view: an address that gives it the cookie and sends it on to a path.
   * Opening it is the web view's first request, so nothing waits on a cookie being set from outside first.
   */
  public fun entry(to: String): String = "$origin/__app/enter?key=$secret&to=${Query.encode(to, "-._~/?:@!$'()*,;")}"

  private fun save() {
    synchronized(saving) {
      val server = synchronized(lock) { saved }
      if (server == null) {
        file.delete()
        return
      }
      // Sign-in cookies are in here: the app's alone (Storage.write).
      try {
        Storage.write(file, server.json().toString().toByteArray(Charsets.UTF_8))
      } catch (_: IOException) {
      }
    }
  }

  internal fun connect(found: Found) {
    synchronized(lock) {
      val current = saved
      // The same Murmur again keeps what it had: its sign-in, and its app.
      if (current?.upstream != found.upstream) {
        val next = Server(found.upstream, found.where, anchor = found.anchor, remote = found.remote)
        saved = next
        keptStore = store(next)
      } else {
        // Choosing it again is also how a person says an Umbrel's new certificate (umbrelOS's Reset certificate) is theirs.
        saved = current.copy(where = found.where, anchor = found.anchor, remote = found.remote ?: current.remote)
      }
      out = false
      triedHomeAt = null
      learnedAt = null
      reachNow = null
      failedAt = null
    }
    save()
    announce()
  }

  internal fun forget() {
    val gone = synchronized(lock) {
      val gone = keptStore
      saved = null
      keptStore = null
      reachNow = null
      gone
    }
    gone?.forget()
    save()
    announce()
  }

  private fun announce() {
    val server = synchronized(lock) { saved }
    val tell = onServerChange ?: return
    tell { tell(server) }
  }

  /** Takes the sign-in cookies a person got from what sits in front of Murmur (umbrelOS's sign-in page), for the relay to send along. */
  public fun adopt(cookies: Map<String, String>) {
    synchronized(lock) {
      val current = saved
      if (current == null || cookies.isEmpty()) return
      saved = current.copy(cookies = current.cookies + cookies)
      reachNow = null
      failedAt = null
    }
    save()
  }

  /** The network changed: home may be in reach again, or gone. The app calls this from its network callback. */
  public fun networkChanged() {
    synchronized(lock) { triedHomeAt = null }
  }

  // ── Listening ─────────────────────────────────────────────────────────────

  /** Starts listening on this device alone (127.0.0.1, never any other address). The usual port, or one of the next few if something has it. */
  public fun start() {
    synchronized(listening) {
      if (listener != null) return
      var last: IOException? = null
      for (candidate in firstPort..firstPort + 4) {
        val socket = ServerSocket()
        try {
          socket.reuseAddress = true
          socket.bind(InetSocketAddress(LOOPBACK, candidate))
        } catch (e: IOException) {
          quietly { socket.close() }
          last = e
          continue
        }
        listener = socket
        port = candidate
        pool.execute { accept(socket) }
        return
      }
      throw last ?: IOException("No port to listen on")
    }
  }

  /**
   * Stops listening and lets every connection go. `start` opens it again. (The app never stops it: Android doesn't take a
   * sleeping app's socket back, so it stays up for as long as the process lives. This and `close` are for the tests and
   * the computer's stand-in, dev/Main.kt.)
   */
  public fun stop() {
    synchronized(listening) {
      quietly { listener?.close() }
      listener = null
    }
    for (exchange in exchanges.toList()) exchange.close()
  }

  /** Stops, and lets the relay's threads go too. It can't be started again. */
  public fun close() {
    stop()
    pool.shutdownNow()
    timer.shutdownNow()
  }

  /** Where it's listening, for the tests. */
  internal val listeningAt: InetSocketAddress? get() = synchronized(listening) { listener?.localSocketAddress as? InetSocketAddress }

  private fun accept(listener: ServerSocket) {
    while (true) {
      val socket = try {
        listener.accept()
      } catch (_: IOException) {
        return
      }
      val exchange = try {
        socket.tcpNoDelay = true
        // A connection that says nothing isn't kept waiting on for long: each one holds a thread. Once its request's head
        // is in, it may be as slow as it likes (an upload, a live connection).
        socket.soTimeout = headTimeoutMs.toInt()
        Exchange(this, SocketWire(socket)) { quietly { socket.soTimeout = 0 } }
      } catch (_: IOException) {
        quietly { socket.close() }
        continue
      }
      exchanges.add(exchange)
      try {
        pool.execute {
          try {
            // Who's at the other end, before a byte of it is read.
            exchange.ours = admits?.let { check -> try { check(socket) } catch (_: Throwable) { false } }
            exchange.run()
          } finally {
            exchanges.remove(exchange)
          }
        }
      } catch (_: RejectedExecutionException) {
        exchanges.remove(exchange)
        quietly { socket.close() }
        return
      }
    }
  }

  /** Runs `work` on a relay thread after `ms`. */
  internal fun after(ms: Long, work: () -> Unit): ScheduledFuture<*>? = try {
    timer.schedule({
      try {
        pool.execute(work)
      } catch (_: RejectedExecutionException) {
      }
    }, ms, TimeUnit.MILLISECONDS)
  } catch (_: RejectedExecutionException) {
    null
  }

  /** What's to be said to the app, one thing at a time and in order, off the thread that has it to say. */
  private val telling = ArrayDeque<() -> Unit>()
  private var isTelling = false

  private fun tell(work: () -> Unit) {
    synchronized(telling) {
      telling.addLast(work)
      if (isTelling) return
      isTelling = true
    }
    try {
      pool.execute {
        while (true) {
          val next = synchronized(telling) {
            telling.removeFirstOrNull().also { if (it == null) isTelling = false }
          } ?: return@execute
          try {
            next()
          } catch (_: Exception) {
          }
        }
      }
    } catch (_: RejectedExecutionException) {
      synchronized(telling) { isTelling = false }
    }
  }

  // ── What an exchange asks of the relay ────────────────────────────────────

  internal val isGuarded: Boolean get() = guarded

  internal fun authorities(): List<String> = listOf("127.0.0.1:$port", "localhost:$port")

  /** Whether Murmur failed to answer a moment ago: the rest of a page's requests needn't each wait to find out. */
  internal val justFailed: Boolean get() = synchronized(lock) { failedAt != null && !longerThan(failedAt, 1_500) }

  internal fun noteFailed() {
    val changed = synchronized(lock) {
      failedAt = System.nanoTime()
      val current = saved
      if (current != null && current.away != true) {
        saved = current.copy(away = true)
        true
      } else {
        false
      }
    }
    if (changed) save()
  }

  /**
   * A phone on mobile data alone can't be on the network a home's Murmur is on: its kept page opens at once.
   * (Unless there's a way to it from anywhere.)
   */
  internal val hopeless: Boolean
    get() {
      val saved = server ?: return false
      if (saved.remote != null && carrier != null) return false
      val network = try {
        network()
      } catch (_: Exception) {
        null
      } ?: return false
      return Hope.none(saved.upstream.host, network.wifi, network.wired, network.other)
    }

  /**
   * How long a screen waits on Murmur before the kept one opens. Shorter when it was away the last time:
   * it likely still is, and the page saying so beats an empty screen. It takes the page's place the moment it's back.
   */
  internal val patienceMs: Long get() = if (hopeless) 0 else if (server?.away == true) minOf(1_000, Relay.patienceMs) else Relay.patienceMs

  /**
   * Murmur answered a page: it's in reach, and its app is worth keeping.
   * @param home It answered at its own address on the home network, where it can be asked how to reach it from anywhere.
   */
  internal fun noteReached(cookies: String?, home: Boolean) {
    var changed = false
    val (server, kept) = synchronized(lock) {
      reachNow = null
      failedAt = null
      val current = saved
      if (current?.away == true) {
        saved = current.copy(away = null)
        changed = true
      }
      saved to keptStore
    }
    if (changed) save()
    if (server == null || kept == null) return
    val dial = dial(server)
    after(keepAfterMs) { keeper.keep(dial, cookies, kept) }
    if (home) learn(server, cookies)
  }

  // ── Home, or anywhere ─────────────────────────────────────────────────────

  /**
   * The way to a Murmur right now: its address on the home network, and where its server has said how, from anywhere.
   * Home comes first and stays the way while it answers. When it doesn't, the other way takes over at once and home is
   * tried again quietly, so walking back in the door moves the phone back onto the Wi-Fi without anyone noticing.
   */
  internal fun dial(server: Server): Dialer {
    val home = home(server)
    val remote = server.remote
    val carrier = carrier
    if (remote == null || carrier == null) return home
    val anywhere = Dial.to(remote, carrier)
    // One a code led to has no address at home at all.
    if (server.where == Where.ANYWHERE) return anywhere
    return Dialer { timeout ->
      if (synchronized(lock) { out }) {
        tryHome(home)
        return@Dialer try {
          anywhere.dial(timeout)
        } catch (_: DialException) {
          // (Both ways gone is how it looks with no connection at all: home's answer is the one to give.)
          home.dial(timeout)
        }
      }
      try {
        home.dial(minOf(timeout, homePatienceMs))
      } catch (e: DialException) {
        // (Something else answering at home's address, as at a friend's with an Umbrel of their own, is home out of reach
        // too: the other way is Murmur itself, known by its key. If there's no getting there, home's answer stands.)
        val other = try {
          anywhere.dial(timeout)
        } catch (_: DialException) {
          throw e
        }
        synchronized(lock) {
          out = true
          triedHomeAt = System.nanoTime()
        }
        other
      }
    }
  }

  /**
   * Murmur at its address on the home network. When its name can't be looked up at all, it's dialed where the name last
   * led (`Server.address`), but only for an Umbrel known by its own certificate: whatever answers at that address on
   * another network then has to prove it's the same Umbrel before anything is sent. A Murmur over plain http has only
   * what its name led to in this run of the app (`Names`), which is the network the phone was on a moment ago. Where the
   * name led this time is remembered either way.
   */
  private fun home(server: Server): Dialer {
    val named = Dial.to(server.upstream, server.anchor)
    if (Names.isLiteral(server.upstream.dialHost)) return named
    return Dialer { timeout ->
      val dialed = try {
        named.dial(timeout)
      } catch (e: DialException) {
        val address = server.address
        if (!e.unresolved || address == null || server.anchor == null) throw e
        return@Dialer Dial.to(server.upstream, server.anchor, via = address).dial(timeout)
      }
      val address = dialed.address?.hostAddress
      if (address != null) {
        val changed = synchronized(lock) {
          val current = saved
          if (current == null || current.upstream != server.upstream || current.address == address) {
            false
          } else {
            saved = current.copy(address = address)
            true
          }
        }
        if (changed) save()
      }
      dialed
    }
  }

  private fun tryHome(home: Dialer) {
    synchronized(lock) {
      if (!longerThan(triedHomeAt, homeAgainMs)) return
      triedHomeAt = System.nanoTime()
    }
    try {
      pool.execute {
        try {
          home.dial(homePatienceMs).wire.cancel()
          synchronized(lock) { out = false }
        } catch (_: DialException) {
        }
      }
    } catch (_: RejectedExecutionException) {
    }
  }

  /** Shows a code to the Murmur it names. If the Murmur takes it, this device is one it lets in from then on. Waits for the answer. */
  internal fun introduce(code: Code): Introduced {
    val carrier = carrier ?: return Introduced.Failed(CodeError.UNREACHABLE)
    val body = buildJsonObject {
      put("code", code.text)
      put("name", app.name)
    }.toString().toByteArray(Charsets.UTF_8)
    val answer = try {
      Ask.send(Dial.to(code.remote, carrier), "POST", "/murmur/anywhere/pair", body, timeoutMs = 20_000)
    } catch (_: DialException) {
      return Introduced.Failed(CodeError.UNREACHABLE)
    }
    val port = answer.json?.port("port")
    if (answer.status != 200 || port == null || port <= 0) return Introduced.Failed(CodeError.REFUSED)
    // It has no address on any network. This one is made of its id, so the page and what's kept for it have a name to go by.
    val found = Found(
      Upstream(false, "${code.remote.id.take(20)}.anywhere", port), Where.ANYWHERE, false,
      remote = Remote(code.remote.id, code.remote.relay, port),
    )
    synchronized(lock) { introduced[found.origin] = found }
    return Introduced.Led(found)
  }

  /** The Murmur a code just led to at that address, if one did: the person is opening it, so the rest are let go. */
  internal fun takeIntroduced(origin: String): Found? = synchronized(lock) {
    introduced[origin]?.also { introduced.clear() }
  }

  /**
   * At home, a Murmur is asked how it's reached from anywhere, and told this device is one to let in (`POST /murmur/anywhere/phones`).
   * Once a day is plenty: neither answer changes. A Murmur from before it could be reached this way says nothing, and nothing is kept.
   */
  private fun learn(server: Server, cookies: String?) {
    val carrier = carrier ?: return
    if (server.where == Where.ANYWHERE) return
    synchronized(lock) {
      if (!longerThan(learnedAt, 24 * 60 * 60 * 1_000L)) return
      learnedAt = System.nanoTime()
    }
    val body = buildJsonObject {
      put("id", carrier.id)
      put("name", app.name)
    }.toString().toByteArray(Charsets.UTF_8)
    val gate = Cookies.header(server.cookies.toSortedMap().map { it.key to it.value } + Cookies.pairs(cookies).filter { server.cookies[it.first] == null })
    // The way every other request goes home, so where the name last led helps here too.
    val dial = home(server)
    try {
      pool.execute {
        val answer = try {
          Ask.send(dial, "POST", "/murmur/anywhere/phones", body, gate)
        } catch (_: DialException) {
          return@execute
        }
        val json = answer.json ?: return@execute
        val available = (json["available"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
        val on = (json["on"] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
        val id = (json["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val port = json.port("port")
        if (answer.status != 200 || !answer.isJSON || available != true || on != true || id == null || !Remote.isID(id) || port == null) return@execute
        val relay = (json["relay"] as? JsonPrimitive)?.takeIf { it.isString }?.content
        val remote = Remote(id, relay, port)
        val changed = synchronized(lock) {
          val current = saved
          if (current == null || current.upstream != server.upstream || current.remote == remote) {
            false
          } else {
            saved = current.copy(remote = remote)
            true
          }
        }
        if (changed) {
          save()
          announce()
        }
      }
    } catch (_: RejectedExecutionException) {
    }
  }

  /** One of the page's calls was sent to a sign-in page somewhere else instead of answered. Said once, not for every call that follows. */
  internal fun noteSignedOut() {
    synchronized(lock) {
      if (!longerThan(signedOutAt, 5_000)) return
      signedOutAt = System.nanoTime()
    }
    val tell = onSignedOut ?: return
    tell { tell() }
  }

  /** A cookie that only a secure page may hold can't live in the web view at a plain local address: the relay holds it instead. */
  internal fun hold(name: String, value: String?) {
    synchronized(lock) {
      val current = saved ?: return
      saved = current.copy(cookies = if (value != null) current.cookies + (name to value) else current.cookies - name)
    }
    save()
  }
}
