// The relay: the person's own Murmur, on a local address.
//
// A Murmur is reached by a key, not at an address (Anywhere.kt), and a web
// view needs an address to open. A page from this device itself is also
// always a secure one, with the microphone, the clipboard and sharing. So the
// app's web view opens http://127.0.0.1:<port>, and the relay passes every
// request on to the Murmur the person chose, byte for byte, changing only the
// names in a few headers. Murmur's server sees what a browser at its own
// address would send, and its page behaves exactly as it does in one:
// cookies, uploads, streamed replies and the live connection included. It is
// the desktop app's arrangement (desktop/main.ts), with the server somewhere
// else instead of inside the app.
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
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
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
import java.util.concurrent.Semaphore
import java.util.concurrent.SynchronousQueue
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit

/** A Murmur this device knows: one whose code it was shown, and that lets it in. */
public class Server(
  /** Where it is, by its key. */
  public val remote: Remote,
  /**
   * Where its person opens it in a browser ("http://umbrel.local:18793"), as it said when it took the code. The relay
   * never calls it there: it's for show, and for what the page works out from where Murmur lives. Null when it couldn't say.
   */
  public val address: String? = null,
  /** When this device was let in, in milliseconds since 1970. */
  public val added: Long = System.currentTimeMillis(),
  /** The last time a page asked, it didn't answer within the usual wait. */
  public val away: Boolean? = null,
) {
  /** What the app knows it by, and files what's its under: its key's own id (64 hex). It never changes. */
  public val id: String get() = remote.id

  /** What to show for it: where it lives, without the port people never say ("umbrel.local"). */
  public val name: String? get() = address?.let { Upstream.parse(it)?.host }

  internal fun copy(remote: Remote = this.remote, address: String? = this.address, away: Boolean? = this.away): Server =
    Server(remote, address, added, away)

  override fun equals(other: Any?): Boolean =
    other is Server && other.remote == remote && other.address == address && other.added == added && other.away == away

  override fun hashCode(): Int = (remote.hashCode() * 31 + address.hashCode()) * 31 + added.hashCode()

  override fun toString(): String = "Server($remote, address=$address, added=$added, away=$away)"

  internal fun json(): JsonObject = buildJsonObject {
    putJsonObject("remote") {
      put("id", remote.id)
      if (remote.relay != null) put("relay", remote.relay)
      put("port", remote.port)
    }
    if (address != null) put("address", address)
    put("added", added)
    if (away != null) put("away", away)
  }

  internal companion object {
    fun read(json: JsonObject): Server? {
      val value = json["remote"] as? JsonObject ?: return null
      val id = value.string("id")?.takeIf { Remote.isID(it) } ?: return null
      val relay = if (value["relay"].isMissing()) null else value.string("relay") ?: return null
      val port = value.port("port")?.takeIf { it > 0 } ?: return null
      val address = if (json["address"].isMissing()) null else json.string("address") ?: return null
      val added = (json["added"] as? JsonPrimitive)?.takeIf { !it.isString }?.longOrNull ?: return null
      val away = if (json["away"].isMissing()) null else json.boolean("away") ?: return null
      return Server(Remote(id, relay, port), address, added, away)
    }
  }
}

private fun kotlinx.serialization.json.JsonElement?.isMissing(): Boolean = this == null || this is JsonNull
private fun JsonObject.string(name: String): String? = (this[name] as? JsonPrimitive)?.takeIf { it.isString }?.content
private fun JsonObject.boolean(name: String): Boolean? = (this[name] as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
internal fun JsonObject.port(name: String): Int? = (this[name] as? JsonPrimitive)?.takeIf { !it.isString }?.intOrNull?.takeIf { it in 0..65535 }

/** "0.18.2" against "0.19.0": which of two versions came first, part by part. One that isn't numbers ("dev") is never old. */
internal object Version {
  fun parts(text: String): List<Int>? {
    val parts = text.split('-')[0].split('.').map { it.toIntOrNull()?.takeIf { part -> part >= 0 } }
    return if (parts.isEmpty() || parts.any { it == null }) null else parts.filterNotNull()
  }

  fun older(version: String?, than: String?): Boolean {
    val a = version?.let { parts(it) } ?: return false
    val b = than?.let { parts(it) } ?: return false
    for (i in 0 until maxOf(a.size, b.size)) {
      val x = a.getOrElse(i) { 0 }
      val y = b.getOrElse(i) { 0 }
      if (x != y) return x < y
    }
    return false
  }
}

/** Why a code didn't lead to a Murmur. */
internal enum class CodeError(val raw: String) {
  /** The Murmur answered and wouldn't take it: used already, or more than ten minutes old. */
  REFUSED("code"),

  /** The Murmur has had too many wrong codes and takes none for a minute: this one wasn't so much as looked at. */
  BUSY("busy"),

  /** Nothing answered: the Murmur is off, or this device has no connection. */
  UNREACHABLE("unreachable"),
}

/** What showing a code to a Murmur came to. */
internal sealed class Paired {
  class Led(val server: Server) : Paired()
  class Failed(val error: CodeError) : Paired()
}

/**
 * @param shell The app's own built page (index.html and its assets), served under /__app/.
 * @param storage Where the Murmurs this device knows, and the kept copy of each one's app, live: a folder of the app's own.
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
   * @param name What a Murmur's Settings › Devices lists this device as: its own name, where the device has one.
   */
  public data class App(val platform: String, val device: String, val version: String, val name: String = device)

  /** Why the app's own page is standing in for Murmur. */
  internal enum class Reach(val raw: String) {
    UNREACHABLE("unreachable"),

    /** Murmur is newer than this app can work with (it says the oldest app it takes: `Murmur-App-Floor`). */
    APP_TOO_OLD("app-too-old"),

    /** Murmur is older than this app needs (`Relay.murmurFloor`). */
    MURMUR_TOO_OLD("murmur-too-old"),
  }

  public companion object {
    /** The cookie every request must carry. */
    public const val COOKIE: String = "murmur_app"

    /** The port the page's address is built on. Browser storage is filed by address, so it has to stay put. */
    public const val PORT: Int = 28687

    /** The oldest Murmur this app works with, by the version it says on every page (`Murmur-Version`). */
    @Volatile
    internal var murmurFloor: String = "0.18.0"

    /**
     * How long a page waits on Murmur before the kept one opens instead. Android's web view runs Murmur's service worker too,
     * which keeps a page of its own and has an update one opening later: this one opens before the worker gives up (sw.js's
     * PATIENCE).
     */
    @Volatile
    internal var patienceMs: Long = 2_500

    /** How long after a page opens the app is looked at for keeping: once the page has what it needs for its first screen (src/lib/keep-app.ts). */
    @Volatile
    internal var keepAfterMs: Long = 2_000

    /** How long a connection to the relay gets to send its request's head. */
    @Volatile
    internal var headTimeoutMs: Long = 30_000

    /** How long an `/__app/api/` request gets between body reads before it's let go. */
    @Volatile
    internal var bodyTimeoutMs: Long = 30_000

    /** How long a sign-in that came back is held for a Murmur that can't be reached yet. */
    @Volatile
    internal var returnPatienceMs: Long = 60_000

    /** The most local connections served at once, capping thread and memory use against local DoS. */
    internal const val MAX_CONNECTIONS: Int = 128

    /**
     * How long the Murmur a code names gets to answer it. That first answer comes by a relay, and a relay connection that
     * has gone quiet on the way takes iroh up to 20 s to notice and make again: time enough for that to happen twice.
     */
    internal const val PAIR_PATIENCE_MS: Long = 60_000

    private val LOOPBACK: InetAddress = InetAddress.getByAddress("localhost", byteArrayOf(127, 0, 0, 1))

    /** The header Anywhere puts on every answer it gives itself, never on one of Murmur's own (server/anywhere.ts, `MARK`). */
    internal const val MARK: String = "Murmur-Anywhere"

    /**
     * Whether an answer is a Murmur saying it no longer knows this device: Anywhere's own refusal, which only it marks. A
     * 403 of Murmur's own pages, or of Hermes, is never marked.
     */
    internal fun isRemoval(head: HttpHead): Boolean = head.status == 403 && head[MARK]?.trim()?.lowercase() == "unknown"
  }

  public val secret: String = ByteArray(24).also { SecureRandom().nextBytes(it) }.let { Base64.getUrlEncoder().withoutPadding().encodeToString(it) }

  /** The port it's listening on, once started. */
  @Volatile
  public var port: Int = 0
    private set

  /**
   * Called when the Murmur this device opens changes: a code was taken, another it knows was chosen, or it was forgotten
   * (null with none left). On one of the relay's threads, one call at a time, in order: the app moves to its main thread itself.
   */
  @Volatile
  public var onServerChange: ((Server?) -> Unit)? = null

  /**
   * Called when a Murmur is forgotten, with its id: what the app holds for it can go. Told before the change of Murmur
   * that may follow it, on the same thread and in the same order as `onServerChange`.
   */
  @Volatile
  public var onForgotten: ((String) -> Unit)? = null

  /** Invalidate any pending decisions before the page can use a new sign-in.
   * Called on the exchange thread. The listener must not wait on the relay. */
  @Volatile
  public var onSessionChange: ((String) -> Unit)? = null

  /** The way to a Murmur, which the app brings (Anywhere.kt). Set before `start`. Without it no Murmur can be reached. */
  @Volatile
  public var carrier: Carrier? = null

  /**
   * The gate Murmur's own relays ask who to let in (`Gate`), told of each new code before its Murmur is called. Null
   * where the carrier doesn't go through those relays (the tests, a Murmur at a plain address). Set before `start`.
   */
  @Volatile
  public var gate: String? = null

  /** Whether the device has any connection at all right now, or null when that isn't known (and then a Murmur is always waited for). */
  @Volatile
  public var online: () -> Boolean? = { null }

  /**
   * The app's own calls: asked for any `/__app/api/<name>` the relay doesn't answer itself, before it says 404. True if it
   * took the call (and answered it). Only the app's own web view reaches it, as with everything else. It runs on the
   * exchange's thread, and may wait.
   */
  @Volatile
  public var own: ((Call) -> Boolean)? = null

  /**
   * Whether a connection comes from the app's own process: asked lazily once a request carries the app's cookie (or
   * `/__app/enter` with the launch secret), never on unauthenticated traffic. A cookie is sent to every port of this
   * device, so it can end up somewhere else on the phone; where the web view connects from inside the app's process,
   * this makes a cookie taken elsewhere worth nothing.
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

  /** Told as a sign-in comes back from the person's browser, and again once it's over: passed on to Murmur, or given up. On the exchange's thread. */
  @Volatile
  public var onReturn: ((over: Boolean) -> Unit)? = null

  /** Whether the page at `address` is a sign-in that comes back here (`isReturn`): it names where to, as every one does. */
  public fun comesBack(address: String): Boolean =
    Query.parse(address.substringBefore('#').substringAfter('?', ""))?.any { (name, value) -> name == "redirect_uri" && value.startsWith("$origin/") } == true

  /** Active local connections cap; prevents unauthenticated local apps from exhausting threads. */
  private val connections = Semaphore(MAX_CONNECTIONS)

  /** Bounded worker pool: enough for MAX_CONNECTIONS exchanges + pumpUp threads + keeper/background work, shrinking to 0 when idle. */
  internal val pool: ExecutorService = ThreadPoolExecutor(
    0, MAX_CONNECTIONS * 2 + 32, 60L, TimeUnit.SECONDS, SynchronousQueue(), threads("murmur-relay"),
  )
  private val timer = Executors.newSingleThreadScheduledExecutor(threads("murmur-relay-timer"))
  private val keeper = Keeper(pool) { apart(it) != null }
  private val exchanges: MutableSet<Exchange> = ConcurrentHashMap.newKeySet()
  private val listening = Any()
  private var listener: ServerSocket? = null

  // Behind `lock`:
  private val lock = Any()
  /** Every Murmur this device knows, oldest first. */
  private val known = ArrayList<Server>()
  /** The one it opens, by its id. */
  private var current: String? = null
  private val stores = HashMap<String, KeptStore>()
  private var keptStore: KeptStore?
  private var reachNow: Reach? = null
  /**
   * A Murmur that no longer knows this device (it was removed in that Murmur's Settings), let go of here: the app's own
   * page says so, once, until a Murmur is opened or added. Kept in memory only.
   */
  private var removedNow: Server? = null
  private var failedAt: Long? = null
  private var answers = 0L
  internal val lastAnswer: Long get() = synchronized(lock) { answers }
  /**
   * The cookies the page's last screen went to Murmur with (its sign-in to Murmur among them), for what the app asks of
   * Murmur on its own behalf (`forget`).
   */
  private var pageCookies: String? = null
  /** When a page was last asked of this Murmur, until Murmur answers: what's kept of it is looked at then. */
  private var askedAt: Long? = null

  /** One writer of `murmurs.json` at a time, each writing what's latest. */
  private val saving = Any()

  init {
    storage.mkdirs()
    // What a build from before a device could know several Murmurs saved: the one it opened at an address, and the
    // sign-in it held for it. None of it is any use now, and the held sign-in isn't left lying here.
    val earlier = File(storage, "murmur.json")
    if (earlier.exists()) {
      earlier.delete()
      if (!file.exists()) File(storage, "kept").deleteRecursively()
    }
    val saved = runCatching { Json.parseToJsonElement(file.readText()) as? JsonObject }.getOrNull()
    (saved?.get("murmurs") as? JsonArray)?.forEach { entry ->
      val server = (entry as? JsonObject)?.let { Server.read(it) } ?: return@forEach
      if (known.none { it.id == server.id }) known.add(server)
    }
    current = (saved?.get("current") as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { id -> known.any { it.id == id } }
      ?: known.firstOrNull()?.id
    keptStore = current?.let { store(it) }
  }

  // ── The Murmurs this device knows ─────────────────────────────────────────

  private val file: File get() = File(storage, "murmurs.json")

  /** Behind `lock`: returns the live KeptStore for `id`, so forgetting marks the exact instance any Keeper holds. */
  private fun store(id: String): KeptStore = stores.getOrPut(id) { KeptStore(File(File(storage, "kept"), id)) }

  /** The Murmur this device opens. Behind `lock`. */
  private val saved: Server? get() = known.firstOrNull { it.id == current }

  /** The Murmur this device opens. */
  public val server: Server? get() = synchronized(lock) { saved }

  /** Every Murmur this device knows, oldest first. */
  public val servers: List<Server> get() = synchronized(lock) { known.toList() }

  internal val kept: KeptStore? get() = synchronized(lock) { keptStore }

  internal var reach: Reach?
    get() = synchronized(lock) { reachNow }
    set(value) = synchronized(lock) { reachNow = value }

  /** The Murmur that last removed this device, let go of here, until a Murmur is opened or added. */
  internal val removed: Server? get() = synchronized(lock) { removedNow }

  /** Opens another of the Murmurs this device knows, from the app's side. False when it isn't one. */
  public fun choose(id: String): Boolean = turn(id)

  /** The page's address. */
  public val origin: String get() = "http://127.0.0.1:$port"

  /**
   * The way in for the app's own web view: an address that gives it the cookie and sends it on to a path.
   * Opening it is the web view's first request, so nothing waits on a cookie being set from outside first.
   */
  public fun entry(to: String): String = "$origin/__app/enter?key=$secret&to=${Query.encode(to, "-._~/?:@!$'()*,;")}"

  private fun save() {
    synchronized(saving) {
      val (all, opens) = synchronized(lock) { known.toList() to current }
      if (all.isEmpty()) {
        file.delete()
        return
      }
      val json = buildJsonObject {
        put("current", opens?.let { JsonPrimitive(it) } ?: JsonNull)
        putJsonArray("murmurs") { for (server in all) add(server.json()) }
      }
      // The app's alone (Storage.write).
      try {
        Storage.write(file, json.toString().toByteArray(Charsets.UTF_8))
      } catch (_: IOException) {
      }
    }
  }

  /** A Murmur took this device's code, or is chosen from the ones it knows: it's the one this device opens. */
  internal fun open(server: Server) {
    synchronized(lock) {
      val index = known.indexOfFirst { it.id == server.id }
      if (index >= 0) {
        // The same Murmur again keeps what it had (its place among the others, when it was added, its app) and takes what it says now.
        val was = known[index]
        known[index] = was.copy(remote = server.remote, address = server.address ?: was.address)
      } else {
        known.add(server)
      }
    }
    turn(server.id)
  }

  /** Opens another of the Murmurs this device knows. False when it isn't one. */
  internal fun turn(id: String): Boolean {
    synchronized(lock) {
      if (known.none { it.id == id }) return false
      if (current != id) {
        pageCookies = null
        askedAt = null
      }
      removedNow = null
      current = id
      keptStore = store(id)
      reachNow = null
      clearFailure()
    }
    save()
    announce()
    return true
  }

  /**
   * Forgets a Murmur (the one this device opens, unless told which): what's kept of it goes, and it's told this device is
   * no longer one to let in, if it can be reached to hear it. Another the device knows, if there is one, is opened in its place.
   */
  internal fun forget(id: String? = null) {
    synchronized(lock) { removedNow = null }
    letGo(id, tell = true)
  }

  /**
   * The Murmur that answered says it no longer knows this device (`Murmur-Anywhere: unknown`, server/anywhere.ts): it was
   * removed there, by whoever. It's let go of here as forgetting does, all that's kept of it included, without telling it
   * (it knows), and the app's own page says so. Nothing for a Murmur this device doesn't know (any longer).
   */
  internal fun wasRemoved(id: String) {
    synchronized(lock) { removedNow = known.firstOrNull { it.id == id } ?: return }
    letGo(id, tell = false)
  }

  private fun letGo(id: String?, tell: Boolean) {
    val target: Server
    val cookies: String?
    val wasCurrent: Boolean
    val droppedStore: KeptStore?
    synchronized(lock) {
      val server = known.firstOrNull { it.id == (id ?: current) } ?: return
      target = server
      wasCurrent = server.id == current
      // (Asked as the page is signed in, when it's the one that was open.)
      cookies = if (wasCurrent) pageCookies else null
      known.removeAll { it.id == server.id }
      droppedStore = stores.remove(server.id)
      if (wasCurrent) {
        current = known.lastOrNull()?.id
        keptStore = current?.let { store(it) }
        reachNow = null
        clearFailure()
        pageCookies = null
        askedAt = null
      }
    }
    val carrier = carrier
    if (tell && carrier != null) {
      // Not waited on: forgetting works with no way out too.
      try {
        pool.execute {
          try {
            Ask.send(Dial.to(target.remote, carrier), "DELETE", "/murmur/anywhere/phones/${carrier.id}", "{}".toByteArray(), cookies)
          } catch (_: Exception) {
          }
        }
      } catch (_: RejectedExecutionException) {
      }
    }
    val toForget = droppedStore ?: KeptStore(File(File(storage, "kept"), target.id))
    toForget.forget()
    keeper.forget(toForget.key)
    save()
    val gone = target.id
    onSessionChange?.invoke(gone)
    onForgotten?.let { told -> tell { told(gone) } }
    if (wasCurrent) announce()
  }

  private fun announce() {
    val server = synchronized(lock) { saved }
    val tell = onServerChange ?: return
    tell { tell(server) }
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
        Thread({ accept(socket) }, "murmur-relay-accept").apply { isDaemon = true }.start()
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
      if (!connections.tryAcquire()) {
        quietly { socket.close() }
        continue
      }
      val check = admits
      val checkOurs: (() -> Boolean)? = check?.let { fn ->
        { try { fn(socket) } catch (_: Throwable) { false } }
      }
      val exchange = try {
        socket.tcpNoDelay = true
        // A connection that says nothing isn't kept waiting on for long: each one holds a thread.
        socket.soTimeout = headTimeoutMs.toInt()
        Exchange(this, SocketWire(socket), { ms -> quietly { socket.soTimeout = ms } }, checkOurs)
      } catch (_: IOException) {
        connections.release()
        quietly { socket.close() }
        continue
      }
      exchanges.add(exchange)
      try {
        pool.execute {
          try {
            exchange.run()
          } finally {
            exchanges.remove(exchange)
            connections.release()
          }
        }
      } catch (_: RejectedExecutionException) {
        exchanges.remove(exchange)
        connections.release()
        quietly { socket.close() }
        if (pool.isShutdown) return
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

  /** Notes whether `serverId` answered the last time a page asked. Saved only when that changes. */
  private fun note(serverId: String, away: Boolean?) {
    val changed = synchronized(lock) {
      if (current != serverId) return
      val index = known.indexOfFirst { it.id == serverId }
      if (index < 0 || known[index].away == away) {
        false
      } else {
        known[index] = known[index].copy(away = away)
        true
      }
    }
    if (changed) save()
  }

  /** An older request can still fail after the next one got through. */
  private fun clearFailure() {
    answers++
    failedAt = null
  }

  public fun networkBack(): Unit = synchronized(lock) { clearFailure() }

  /** A fresh handshake with this Murmur ends the wait for the rest of the page. */
  public fun connected(serverId: String) {
    synchronized(lock) {
      if (serverId == current) clearFailure()
    }
  }

  /** A page is asked of this Murmur, with the cookies it has for it. */
  internal fun noteAsked(serverId: String, cookies: String?) {
    synchronized(lock) {
      if (serverId != current) return
      askedAt = System.nanoTime()
      if (cookies != null) pageCookies = cookies
    }
  }

  /**
   * An answer from this Murmur, to a page or to anything else, ends that wait too. The first since a page was asked also
   * has the app looked at for keeping, whichever page opened. Were it only Murmur's own page that did, a phone whose
   * Murmur is always a little late would open the same kept one from then on, whatever Murmur has been updated to.
   */
  internal fun answered(serverId: String) {
    val asked: Long
    val server: Server
    val kept: KeptStore
    val cookies: String?
    synchronized(lock) {
      if (serverId != current) return
      clearFailure()
      asked = askedAt ?: return
      askedAt = null
      server = saved ?: return
      kept = keptStore ?: return
      cookies = pageCookies
    }
    // In time for the usual wait: the next page is given that again. Any later, and waiting longer would only hold it up.
    if (!longerThan(asked, Relay.patienceMs)) note(serverId, away = null)
    val dial = dial(server) ?: return
    after(keepAfterMs) { keeper.keep(dial, cookies, kept) }
  }

  /** Whether the Murmur this device opens answers within `timeoutMs`, over whatever connection the carrier has to it. Waits for it. */
  public fun answers(timeoutMs: Long): Boolean {
    val dial = server?.let { dial(it) } ?: return false
    return try {
      Ask.send(dial, "GET", "/murmur/session", timeoutMs = timeoutMs)
      true
    } catch (_: DialException) {
      false
    }
  }

  internal fun noteFailed(serverId: String, since: Long) {
    synchronized(lock) {
      if (current != serverId || answers != since) return
      failedAt = System.nanoTime()
    }
    note(serverId, away = true)
  }

  internal fun noteReach(serverId: String, value: Reach?) {
    synchronized(lock) {
      if (current == serverId) reachNow = value
    }
  }

  /** A device with no connection at all can't reach anything: its kept page opens at once. */
  internal val hopeless: Boolean
    get() = try {
      online() == false
    } catch (_: Exception) {
      false
    }

  /**
   * How long a screen waits on Murmur before the kept one opens. Shorter when it was away the last time:
   * it likely still is, and the page saying so beats an empty screen. It takes the page's place the moment it's back.
   */
  internal val patienceMs: Long get() = if (hopeless) 0 else if (server?.away == true) minOf(1_000, Relay.patienceMs) else Relay.patienceMs

  /**
   * Whether a page Murmur answered with says the two have grown apart: Murmur says its own version and the oldest app it
   * works with on every page, and the app knows the oldest Murmur it works with. The app's own page then stands in, to say
   * which of the two to update. (A Murmur that says neither is taken as it is.)
   */
  internal fun apart(head: HttpHead): Reach? {
    if (Version.older(app.version, head["Murmur-App-Floor"])) return Reach.APP_TOO_OLD
    if (Version.older(head["Murmur-Version"], murmurFloor)) return Reach.MURMUR_TOO_OLD
    return null
  }

  // ── The way to a Murmur ───────────────────────────────────────────────────

  /** The way to a Murmur: by its key, whichever network either is on. Null with no carrier to take it (the app always brings one). */
  internal fun dial(server: Server): Dialer? = carrier?.let { Dial.to(server.remote, it) { answered(server.id) } }

  /** The phone can answer a card while another Murmur is on screen. Dial the one that sent
   * it, with just that page's cookies, without changing which one the window is showing. */
  public fun card(id: String, hermes: String?, path: String, method: String, body: String?, cookies: String?, timeoutMs: Long): String? {
    val server = servers.firstOrNull { it.id == id } ?: return null
    val dial = dial(server) ?: return null
    val pairs = Cookies.pairs(cookies).filterNot { it.first.equals(COOKIE, ignoreCase = true) }
    val answer = Ask.send(dial, method, path, body?.encodeToByteArray(), Cookies.header(pairs), timeoutMs, hermes)
    if (isRemoval(answer.head)) wasRemoved(id)
    // This address was rejected before registration. A missing device
    // cannot be removed again. Transport failures still need a retry.
    if (path == "/murmur/notifications/activities" && answer.status == 422) return """{"refused":true}"""
    return if (answer.status in 200..299) answer.body.decodeToString() else null
  }

  /**
   * Shows a code to the Murmur it names. If the Murmur takes it, this device is one it lets in from then on, and the
   * Murmur is the one this device opens. Waits for the answer.
   */
  internal fun pair(code: Code): Paired {
    val carrier = carrier ?: return Paired.Failed(CodeError.UNREACHABLE)
    val body = buildJsonObject {
      put("code", code.text)
      put("name", app.name)
    }.toString().toByteArray(Charsets.UTF_8)
    gate?.let { Gate.claim(it, code, carrier.id) }
    val answer = try {
      Ask.send(Dial.to(code.remote, carrier), "POST", "/murmur/anywhere/pair", body, timeoutMs = PAIR_PATIENCE_MS)
    } catch (_: DialException) {
      return Paired.Failed(CodeError.UNREACHABLE)
    }
    if (answer.status == 429) return Paired.Failed(CodeError.BUSY)
    val json = answer.json
    val port = json?.port("port")
    if (answer.status != 200 || json == null || port == null || port <= 0) return Paired.Failed(CodeError.REFUSED)
    // Where it says it's opened in a browser: only ever shown, and only if it's an address at all.
    val address = (json["address"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.let { Upstream.parse(it)?.origin }
    val server = Server(Remote(code.remote.id, code.remote.relay, port), address)
    onSessionChange?.invoke(server.id)
    open(server)
    return Paired.Led(server)
  }
}
