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
import android.util.Log
import com.umbrel.murmur.relay.Carried
import com.umbrel.murmur.relay.Carrier
import com.umbrel.murmur.relay.Fallback
import com.umbrel.murmur.relay.Gate
import com.umbrel.murmur.relay.Remote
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
import computer.iroh.SecretKey
import computer.iroh.SendStream
import computer.iroh.WatchHandle
import computer.iroh.presetN0
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import java.io.File
import java.util.concurrent.CompletableFuture

class Away(private val context: Context, storage: File) : Carrier {
  private val keyFile = File(storage, "device.key")
  /** Where streams are let go of, off the thread that let go, and where connections are made. */
  private val tidy = CoroutineScope(SupervisorJob() + Dispatchers.IO)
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
    // The id is kept beside the key, so the app knows it at launch without loading iroh's library.
    val idFile = File(storage, "device.id")
    val kept = runCatching { idFile.readText().trim() }.getOrNull()?.takeIf { keyFile.exists() && isId(it) }
    if (kept != null) {
      ready.complete(kept)
      Log.i(TAG, "This device’s key was read in ${(System.nanoTime() - started) / 1_000_000} ms")
    } else {
      Thread({
        val made = try {
          loaded {
            val key = runCatching { SecretKey.fromBytes(keyFile.readBytes()) }.getOrNull() ?: SecretKey.generate().also {
              // The app's alone, in its own folder, which Android keeps from every other app and encrypts until the phone is
              // first unlocked. It never leaves the device: only its public half is told.
              keep(keyFile, it.toBytes())
            }
            val made = key.use { secret -> secret.`public`().use { it.toString() } }
            keep(idFile, made.toByteArray())
            made
          }
        } catch (e: Throwable) {
          // Without the library there's no way to a Murmur: only what's kept of one opens.
          Log.e(TAG, "No way to a Murmur: ${e.javaClass.simpleName}")
          ""
        }
        Log.i(TAG, "This device’s key was made in ${(System.nanoTime() - started) / 1_000_000} ms, off the main thread")
        ready.complete(made)
      }, "murmur-key").start()
    }
  }

  /** (Waits for it the first time, on whatever thread asks: the relay's, or a page made once it's known.) */
  override val id: String get() = ready.get()

  /** It has a key, so it can carry: false only when iroh's library couldn't be loaded. */
  val able: Boolean get() = id.isNotEmpty()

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

  /** Lets every connection go: the app has been off the screen a while, with no call going on. */
  fun rest() {
    tidy.launch { link.rest() }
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
        val stream = if (connection.closeReason() != null) null else runCatching { withTimeout(4_000) { connection.openBi() } }.getOrNull()
        if (stream != null) return@withTimeout Stream(stream)
        ways.drop(remote.id, connection)
      }
      throw IllegalStateException("No stream")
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
      val key = loaded { keyFile.readBytes() }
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
      val rule = Fallback(now = System.currentTimeMillis())
      watching = endpoint.watchHomeRelay(object : HomeRelayCallback {
        override suspend fun onChange(relayUrls: List<String>) {
          synchronized(rule) { rule.home(relayUrls, System.currentTimeMillis()) }
        }
      })
      minding = tidy.launch {
        while (isActive) {
          delay(Fallback.EVERY_MS)
          // (Held up a call with the app away, say: nothing's asked, and nothing changes, until it's back on screen.)
          if (away()) continue
          if (synchronized(rule) { rule.using }) {
            val answering = Fallback.answering()
            synchronized(rule) { rule.answered(answering, System.currentTimeMillis()) }
          } else if (synchronized(rule) { rule.due(System.currentTimeMillis()) }) {
            val ours = async { Fallback.answering() }
            val anyPublic = Fallback.answering(publicRelays.ifEmpty { listOf(Fallback.A_PUBLIC_RELAY) })
            val own = ours.await()
            synchronized(rule) { rule.checked(own, anyPublic, System.currentTimeMillis()) }
          }
          val step = synchronized(rule) { rule.step(System.currentTimeMillis()) } ?: continue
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

    suspend fun rest() {
      ways.rest()
      binding.withLock {
        minding?.cancel()
        minding = null
        watching?.let {
          quietly { it.stop() }
          it.close()
        }
        watching = null
        // (`shutdown` ends it; `close` only frees what Kotlin held of it.)
        endpoint?.let {
          quietly { it.shutdown() }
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

    init {
      stream.use {
        send = it.send()
        recv = it.recv()
      }
    }

    override fun read(): ByteArray = runBlocking { recv.read(READ_SIZE) }

    override fun write(bytes: ByteArray) {
      runBlocking { send.writeAll(bytes) }
    }

    override fun finish() {
      runBlocking { quietly { send.finish() } }
    }

    override fun cancel() {
      tidy.launch {
        quietly { send.reset(0uL) }
        quietly { recv.stop(0uL) }
        send.close()
        recv.close()
      }
    }
  }

  private companion object {
    /** What both ends call what they speak to each other (server/anywhere.ts). */
    val ALPN = "murmur/1".toByteArray()
    const val READ_SIZE = 64u * 1024u

    fun isId(text: String): Boolean = text.length == 64 && text.all { it in '0'..'9' || it in 'a'..'f' }

    private fun keep(file: File, bytes: ByteArray) {
      val part = File(file.parentFile, ".${file.name}.part")
      part.writeBytes(bytes)
      part.setReadable(false, false)
      part.setReadable(true, true)
      part.renameTo(file)
    }
  }

  /** iroh's library, told about the app before its first use (it reaches the device's DNS settings through it). */
  private fun <T> loaded(work: () -> T): T {
    IrohAndroid.installAndroidContext(context.applicationContext)
    return work()
  }
}
