// The way to a Murmur (relay's Anywhere.kt, docs/ANYWHERE.md).
// The twin of ios/Murmur/Away.swift.
//
// This device has a key of its own, made once and kept. Murmur's server has
// one too. The library that connects two keys (iroh) carries every one of the
// relay's requests between them: straight across the home network when both
// are on it, directly where the two networks allow it, through one of its
// makers' relay servers where they don't, and encrypted from this device to Murmur's server
// either way. The server only lets in the devices it knows, by their keys.
//
// The relay's carrier is blocking and iroh's calls suspend, so each one is
// waited for on the relay thread that asked (never the main thread), with a
// time limit.

package com.umbrel.murmur

import android.app.ActivityManager
import android.content.Context
import android.os.SystemClock
import android.util.Log
import com.umbrel.murmur.relay.Carried
import com.umbrel.murmur.relay.Carrier
import com.umbrel.murmur.relay.Fallback
import com.umbrel.murmur.relay.Gate
import com.umbrel.murmur.relay.Relay
import com.umbrel.murmur.relay.Remote
import com.umbrel.murmur.relay.Seal
import com.umbrel.murmur.relay.Storage
import computer.iroh.BiStream
import computer.iroh.Connection
import computer.iroh.Endpoint
import computer.iroh.EndpointAddr
import computer.iroh.EndpointId
import computer.iroh.EndpointOptions
import computer.iroh.HomeRelayCallback
import computer.iroh.IrohAndroid
import computer.iroh.RecvStream
import computer.iroh.RelayConfig
import computer.iroh.RelayMode
import computer.iroh.RelayStatus
import computer.iroh.SecretKey
import computer.iroh.SendStream
import computer.iroh.WatchHandle
import computer.iroh.presetN0
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineExceptionHandler
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.runInterruptible
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import java.io.File
import java.io.IOException
import java.util.concurrent.CompletableFuture
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class Away(private val context: Context, storage: File, onReady: ((Away) -> Unit)? = null) : Carrier {
  private val legacyKeyFile = File(storage, "device.key")
  private val legacyIdFile = File(storage, "device.id")
  private val keyDir = File(context.noBackupFilesDir, "Murmur")
  private val keyFile = File(keyDir, "device.key")
  private val idFile = File(keyDir, "device.id")
  private val seal: Seal = KeystoreSeal("murmur.device")
  private val keyLock = Any()
  /** The key and the id, once they've been opened or made. Each endpoint needs the key, and the Keystore is asked just once. */
  private var secret: Pair<ByteArray, String>? = null
  private val currentId = AtomicReference<String?>(null)
  /** Where streams are let go of, off the thread that let go, and where connections are made. Nothing that fails there ends the app. */
  private val tidy = CoroutineScope(
    SupervisorJob() + Dispatchers.IO + CoroutineExceptionHandler { _, e -> Log.w(TAG, "The way to a Murmur: ${e.javaClass.simpleName}") },
  )
  private val link = Link()

  /**
   * This device's id, the public half of its key (64 hex characters), once it's known: at once from the second launch on
   * (it's kept beside the key), and on a thread of its own the first time, since loading iroh's library and making a key
   * takes a few hundred milliseconds that the launch shouldn't wait for. Empty when the library couldn't be loaded.
   */
  val ready: CompletableFuture<String> = CompletableFuture()

  init {
    val started = System.nanoTime()
    storage.mkdirs()
    keyDir.mkdirs()
    // The id is kept beside the sealed key in noBackupFilesDir, so the app knows it at launch without loading iroh's library.
    val kept = runCatching { idFile.readText().trim() }.getOrNull()?.takeIf { keyFile.exists() && isId(it) && !legacyKeyFile.exists() }
    if (kept != null) {
      currentId.set(kept)
      onReady?.invoke(this)
      ready.complete(kept)
      Log.i(TAG, "This device’s key was read in ${(System.nanoTime() - started) / 1_000_000} ms")
    } else {
      Thread({
        val made = try {
          loaded { loadOrMakeKey().second }
        } catch (e: Throwable) {
          // Without the library there's no way to a Murmur: only what's kept of one opens.
          Log.e(TAG, "No way to a Murmur: ${e.javaClass.simpleName}")
          ""
        }
        Log.i(TAG, "This device’s key was made in ${(System.nanoTime() - started) / 1_000_000} ms, off the main thread")
        if (made.isNotEmpty()) onReady?.invoke(this)
        ready.complete(made)
      }, "murmur-key").start()
    }
  }

  /**
   * Loads the sealed device key from `noBackupFilesDir/Murmur/device.key`, migrating any legacy plaintext copy from
   * `filesDir/Murmur/device.key` (and deleting the plaintext copy once sealed), or generating a fresh key if none
   * exists or the stored key is corrupt/unreadable. Must be called inside `loaded { ... }`.
   */
  private fun loadOrMakeKey(): Pair<ByteArray, String> = synchronized(keyLock) {
    secret ?: openOrMakeKey().also { secret = it }
  }

  private fun openOrMakeKey(): Pair<ByteArray, String> {
    keyDir.mkdirs()
    if (keyFile.exists()) {
      // With a new key this would be a device no Murmur knows, and the Keystore may only have no answer just now: it's asked again first.
      val opened = (1..KEY_TRIES).firstNotNullOfOrNull { turn ->
        if (turn > 1) Thread.sleep(KEY_PAUSE_MS)
        runCatching { seal.open(keyFile.readBytes()) }.getOrNull()
      }
      val validId = opened?.let { raw -> runCatching { SecretKey.fromBytes(raw).use { s -> s.`public`().use { it.toString() } } }.getOrNull() }
      if (opened != null && validId != null && isId(validId)) {
        if (legacyKeyFile.exists()) runCatching { legacyKeyFile.delete() }
        if (legacyIdFile.exists()) runCatching { legacyIdFile.delete() }
        if (!idFile.exists()) runCatching { Storage.write(idFile, validId.toByteArray(Charsets.UTF_8)) }
        currentId.set(validId)
        return opened to validId
      }
      Log.w(TAG, "This device’s sealed key couldn’t be opened; recovering")
    }
    if (legacyKeyFile.exists()) {
      val legacy = runCatching { legacyKeyFile.readBytes() }.getOrNull()
      val validId = legacy?.let { raw -> runCatching { SecretKey.fromBytes(raw).use { s -> s.`public`().use { it.toString() } } }.getOrNull() }
      if (legacy != null && validId != null && isId(validId)) {
        Storage.write(keyFile, seal.close(legacy))
        Storage.write(idFile, validId.toByteArray(Charsets.UTF_8))
        runCatching { legacyKeyFile.delete() }
        runCatching { legacyIdFile.delete() }
        currentId.set(validId)
        Log.i(TAG, "Migrated this device’s key into Keystore-sealed storage")
        return legacy to validId
      }
      runCatching { legacyKeyFile.delete() }
      runCatching { legacyIdFile.delete() }
    }
    if (keyFile.exists()) runCatching { keyFile.delete() }
    if (idFile.exists()) runCatching { idFile.delete() }
    val (raw, madeId) = SecretKey.generate().use { secret ->
      secret.toBytes() to secret.`public`().use { it.toString() }
    }
    Storage.write(keyFile, seal.close(raw))
    Storage.write(idFile, madeId.toByteArray(Charsets.UTF_8))
    currentId.set(madeId)
    return raw to madeId
  }

  /** (Waits for it the first time, on whatever thread asks: the relay's, or a page made once it's known.) */
  override val id: String get() = currentId.get() ?: ready.get()

  /**
   * Told on the relay's thread each time a request has tried to go this way, carried or not (either way the endpoint may
   * be up again): the model rests the carrier again after a while.
   */
  @Volatile
  var opened: (() -> Unit)? = null

  override fun open(remote: Remote, timeoutMs: Long): Carried = try {
    runBlocking { link.open(remote, timeoutMs) }
  } finally {
    opened?.invoke()
  }

  /** What becomes of a connection that's there already when the app wants one that works (`preconnect`). */
  enum class There {
    /** It's left as it is: a call goes over it, and ends with it. */
    STAYS,

    /** It stays if Murmur answers over it. With a file on its way up it's given longer, as that begins again over another. */
    ASKED,

    /** The same, but with no more time for a file: the phone is on another network, and a way that led over the last one won't be back. */
    MOVED,

    /** It goes. Murmur gave it up while the phone slept, or it went with the network it was made on. */
    GOES,
  }

  private var preconnecting: Job? = null
  private var resting: Job? = null

  /** Writes under way. One that's asked about by then is a file's on its way up: anything small is taken at once. */
  private val writing = AtomicInteger()

  /**
   * Has a connection that works ready for the page: the app is back on the screen, or the phone on another network.
   *
   * On Android iroh hears of neither. It goes on sending the way it did, for 15 seconds, before it tries another, and a
   * phone's sleep stops its clock. So the connection that's there is asked for an answer, and one that has none to give
   * is let go of for a new one, endpoint and all: a new one starts out from the network the phone is on now.
   */
  fun preconnect(relay: Relay, there: There) {
    val remote = relay.server?.remote ?: return
    if (relay.online() != true) return
    // (The latest counts: one that's being made may have set out from the network before.)
    stopPreconnecting()
    val resting = resting
    preconnecting = tidy.launch {
      try {
        resting?.join()
        link.preconnect(remote, relay, there)
      } catch (_: Exception) {
        // The page still gets its own try.
      }
    }
  }

  fun stopPreconnecting() {
    preconnecting?.cancel()
    preconnecting = null
  }

  /** Lets every connection go: the app has been off the screen a while, with no call going on. */
  fun rest() {
    resting = tidy.launch { link.rest() }
  }

  /**
   * The endpoint and its connections (Ways). Each request waits only for the connection to its own Murmur, and never
   * longer than its own time limit; the endpoint's lock is held only while it's made or let go of.
   */
  private inner class Link {
    private val binding = Mutex()
    private var endpoint: Endpoint? = null
    private val ways = Ways<Connection>(tidy) { close(it) }

    suspend fun open(remote: Remote, timeoutMs: Long): Carried = withTimeout(timeoutMs) {
      // A connection made before carries every request after it: a new stream is all each one costs. One that turns out
      // to be gone is let go of, and the second time round a new one is made.
      repeat(2) {
        val connection = ways.get(remote.id, timeoutMs) { connect(remote) }
        // One its Murmur has since closed (a code it wouldn't take ends the call) would open a stream that leads nowhere.
        if (connection.closeReason() != null) {
          ways.drop(remote.id, connection)
          return@repeat
        }
        val stream = try {
          withTimeout(4_000) { connection.openBi() }
        } catch (_: TimeoutCancellationException) {
          // Outer timeout/cancellation must propagate without dropping a healthy shared QUIC connection.
          ensureActive()
          null
        } catch (e: CancellationException) {
          throw e
        } catch (_: Exception) {
          null
        }
        if (stream != null) return@withTimeout Stream(stream)
        ways.drop(remote.id, connection)
      }
      throw IllegalStateException("No stream")
    }

    suspend fun preconnect(remote: Remote, relay: Relay, there: There) {
      val made = ways.preconnect(
        remote.id,
        current = { relay.online() == true && relay.server?.remote == remote },
        good = {
          it.closeReason() == null && when (there) {
            There.STAYS -> true
            There.ASKED -> works(it, relay, if (writing.get() > 0) ASK_FOR_A_FILE_MS else ASK_MS)
            There.MOVED -> works(it, relay, ASK_MS)
            There.GOES -> false
          }
        },
        rest = ::rest,
        connect = { connect(remote) },
      )
      if (made) relay.connected(remote.id)
    }

    /**
     * Whether Murmur answers over a connection, `within` a while or the second after it. On a slow network its answer can
     * take longer than that behind a file, which shows in how much goes back and forth meanwhile.
     */
    private suspend fun works(connection: Connection, relay: Relay, within: Long): Boolean {
      suspend fun answers(ms: Long) = runInterruptible { relay.answers(ms) }
      fun carried() = runCatching { connection.paths().find { it.isSelected }?.stats }.getOrNull()?.let { it.udpTxDatagrams + it.udpRxDatagrams } ?: 0uL
      if (answers(within)) return true
      val before = carried()
      return answers(ASK_MS) || carried() > before + A_FILE_A_SECOND
    }

    private suspend fun connect(remote: Remote): Connection {
      val endpoint = bound()
      return EndpointId.fromString(remote.id).use { id ->
        EndpointAddr(id, remote.relay, emptyList()).use { address -> endpoint.connect(address, ALPN) }
      }
    }

    private suspend fun bound(): Endpoint = binding.withLock {
      endpoint?.takeIf { !it.isClosed() }?.let { return@withLock it }
      endpoint?.close()
      // Murmur's own relays (`Gate`), with the library's makers' lookup of where a key is now.
      val (key, _) = loaded { loadOrMakeKey() }
      val made = Endpoint.bind(EndpointOptions(preset = presetN0(), secretKey = key, alpns = listOf(ALPN), relayMode = RelayMode.customFromUrls(Gate.RELAYS)))
      Log.i(TAG, "The way to a Murmur is up")
      endpoint = made
      mind(made)
      made
    }

    // ── None of Murmur's own relays answering (the relay's Fallback) ──
    // The library's makers' public relays are added to the endpoint's as it runs, and taken away again once Murmur's
    // own answer: the endpoint and its connections stay as they are. A Murmur on the public ones is found by its id
    // whatever this does; it keeps this side to the same rule as Murmur's. Before falling back it asks whether it's
    // Murmur's relays that are out of reach or the network, and it asks nothing while the app is in the background.

    private var watching: WatchHandle? = null
    private var minding: Job? = null

    /** Anew for each endpoint, which starts out on Murmur's own relays only. Called holding `binding`. */
    private suspend fun mind(endpoint: Endpoint) {
      minding?.cancel()
      watching?.let {
        quietly { it.stop() }
        it.close()
      }
      val rule = Fallback(now = SystemClock.elapsedRealtime())
      watching = endpoint.watchHomeRelay(object : HomeRelayCallback {
        override suspend fun onChange(statuses: List<RelayStatus>) {
          val home = statuses.filter { it.isConnected }.map { it.url }
          synchronized(rule) { rule.home(home, SystemClock.elapsedRealtime()) }
        }
      })
      minding = tidy.launch {
        while (isActive) {
          delay(Fallback.EVERY_MS)
          // (Held up a call with the app away, say: nothing's asked, and nothing changes, until it's back on screen.)
          if (away()) continue
          if (synchronized(rule) { rule.using }) {
            val answering = runInterruptible(Dispatchers.IO) { Fallback.answering() }
            synchronized(rule) { rule.answered(answering, SystemClock.elapsedRealtime()) }
          } else if (synchronized(rule) { rule.due(SystemClock.elapsedRealtime()) }) {
            val ours = async { runInterruptible(Dispatchers.IO) { Fallback.answering() } }
            val pub = async { runInterruptible(Dispatchers.IO) { Fallback.answering(publicRelays.ifEmpty { listOf(Fallback.A_PUBLIC_RELAY) }) } }
            val own = ours.await()
            val anyPublic = pub.await()
            synchronized(rule) { rule.checked(own, anyPublic, SystemClock.elapsedRealtime()) }
          }
          val step = synchronized(rule) { rule.step(SystemClock.elapsedRealtime()) } ?: continue
          binding.withLock {
            // (Not for an endpoint that has been let go of while Murmur's relays were being asked.)
            if (this@Link.endpoint !== endpoint) return@launch
            if (step == Fallback.Step.FALL_BACK) {
              Log.i(TAG, "None of Murmur’s relays can be reached: the public ones as well, until they can")
              for (url in publicRelays) quietly { endpoint.insertRelay(RelayConfig(url)) }
            } else {
              Log.i(TAG, "Murmur’s relays answer again: the public ones are let go")
              for (url in publicRelays) quietly { endpoint.removeRelay(url) }
            }
          }
        }
      }
    }

    /** The app has no screen showing: Android ranks it below the one in front. */
    private fun away(): Boolean =
      ActivityManager.RunningAppProcessInfo().also { ActivityManager.getMyMemoryState(it) }.importance >
        ActivityManager.RunningAppProcessInfo.IMPORTANCE_FOREGROUND

    private val publicRelays: List<String> by lazy { RelayMode.defaultMode().use { mode -> mode.relayMap().use { it.urls() } } }

    /** Lets every connection go, and the endpoint with them, so the next one starts from nothing. Once begun it's done to the end. */
    suspend fun rest() = withContext(NonCancellable) {
      binding.withLock {
        minding?.cancel()
        minding = null
        watching?.let {
          quietly { it.stop() }
          it.close()
        }
        watching = null
        ways.rest()
        // Freed once the goodbyes are out, which ends it there and then. Its `shutdown` waits for Murmur to hear them, for
        // seconds where it can't, and keeps its line to the relay server meanwhile. The next endpoint has the same key,
        // that server sends what comes for a key down one line only, and the old one would take it back.
        endpoint?.let {
          delay(GOODBYES_MS)
          it.close()
          Log.i(TAG, "The way to a Murmur let its connections go")
        }
        endpoint = null
      }
    }

    private fun close(connection: Connection) {
      quietly { connection.close(0L, ByteArray(0)) }
      connection.close()
    }
  }

  /** One request and its answer, or a connection that stays open: a stream each way. */
  private inner class Stream(stream: BiStream) : Carried {
    private val send: SendStream
    private val recv: RecvStream
    private val lock = Any()
    private var activeReads = 0
    private var activeWrites = 0
    private var readDone = false
    private var writeDone = false
    private var cancelled = false
    private var closed = false
    /** Ends a read or a write that's waiting. iroh keeps its half of the stream to itself meanwhile, `stop` and `reset` included. */
    private val waiting = Job()

    init {
      stream.use {
        send = it.send()
        recv = it.recv()
      }
    }

    private fun shouldCloseLocked(): Boolean {
      if (closed || activeReads > 0 || activeWrites > 0) return false
      if (!cancelled && !(readDone && writeDone)) return false
      closed = true
      return true
    }

    private fun closeHandles() {
      quietly { send.close() }
      quietly { recv.close() }
    }

    override fun read(): ByteArray {
      synchronized(lock) {
        if (cancelled || closed || readDone) return ByteArray(0)
        activeReads++
      }
      try {
        val bytes = runBlocking(waiting) { recv.read(READ_SIZE) }
        if (bytes.isEmpty()) synchronized(lock) { readDone = true }
        return bytes
      } catch (e: Throwable) {
        synchronized(lock) { readDone = true }
        throw e
      } finally {
        val closeNow = synchronized(lock) {
          activeReads--
          shouldCloseLocked()
        }
        if (closeNow) closeHandles()
      }
    }

    override fun write(bytes: ByteArray) {
      synchronized(lock) {
        if (cancelled || closed || writeDone) throw IOException("Stream closed")
        activeWrites++
      }
      writing.incrementAndGet()
      try {
        runBlocking(waiting) { send.writeAll(bytes) }
      } catch (e: Throwable) {
        synchronized(lock) { writeDone = true }
        throw e
      } finally {
        writing.decrementAndGet()
        val closeNow = synchronized(lock) {
          activeWrites--
          shouldCloseLocked()
        }
        if (closeNow) closeHandles()
      }
    }

    override fun finish() {
      synchronized(lock) {
        if (cancelled || closed || writeDone) return
        activeWrites++
      }
      try {
        runBlocking { quietly { send.finish() } }
      } finally {
        val closeNow = synchronized(lock) {
          writeDone = true
          activeWrites--
          shouldCloseLocked()
        }
        if (closeNow) closeHandles()
      }
    }

    override fun cancel() {
      val first = synchronized(lock) {
        if (cancelled) false
        else {
          cancelled = true
          true
        }
      }
      if (!first) return
      waiting.cancel()
      tidy.launch {
        synchronized(lock) {
          if (closed) return@launch
          activeWrites++
          activeReads++
        }
        try {
          quietly { send.reset(0uL) }
          quietly { recv.stop(0uL) }
        } finally {
          val closeNow = synchronized(lock) {
            activeWrites--
            activeReads--
            shouldCloseLocked()
          }
          if (closeNow) closeHandles()
        }
      }
    }
  }

  private companion object {
    /** What both ends call what they speak to each other (server/anywhere.ts). */
    val ALPN = "murmur/1".toByteArray()
    const val READ_SIZE = 64u * 1024u

    /** How often the Keystore is asked for this device's key before a new one is made, and how long apart. */
    const val KEY_TRIES = 3
    const val KEY_PAUSE_MS = 500L

    /** How long the goodbyes to each Murmur have to go out before the endpoint that sends them is gone. */
    const val GOODBYES_MS = 50L

    /** How long Murmur has to answer over a connection from before the app was away or the network changed: this, twice. */
    const val ASK_MS = 1_000L

    /** Or the first time this, with a file on its way up. */
    const val ASK_FOR_A_FILE_MS = 4_000L

    /** The packets a file takes each second, both ways, at 60 KB of it or more. Where Murmur hears nothing back, it and the phone still send two dozen. */
    const val A_FILE_A_SECOND = 50uL

    fun isId(text: String): Boolean = text.length == 64 && text.all { it in '0'..'9' || it in 'a'..'f' }
  }

  /** iroh's library, told about the app before its first use (it reaches the device's DNS settings through it). */
  private fun <T> loaded(work: () -> T): T {
    IrohAndroid.installAndroidContext(context.applicationContext)
    return work()
  }
}
