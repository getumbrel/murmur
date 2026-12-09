// The way to a Murmur from anywhere (relay's Anywhere.kt, docs/ANYWHERE.md).
// The twin of ios/Murmur/Away.swift.
//
// This device has a key of its own, made once and kept. Murmur's server has
// one too. The library that connects two keys (iroh) carries the relay's
// requests between them when Murmur's address at home can't be reached:
// directly where the two networks allow it, through one of its makers' relay
// servers where they don't, and encrypted from this device to Murmur's server
// either way. The server only lets in the devices it knows, by their keys.
//
// The relay's carrier is blocking and iroh's calls suspend, so each one is
// waited for on the relay thread that asked (never the main thread), with a
// time limit.

package com.umbrel.murmur

import android.content.Context
import android.util.Log
import com.umbrel.murmur.relay.Carried
import com.umbrel.murmur.relay.Carrier
import com.umbrel.murmur.relay.Remote
import computer.iroh.BiStream
import computer.iroh.Connection
import computer.iroh.Endpoint
import computer.iroh.EndpointAddr
import computer.iroh.EndpointId
import computer.iroh.EndpointOptions
import computer.iroh.IrohAndroid
import computer.iroh.RecvStream
import computer.iroh.SecretKey
import computer.iroh.SendStream
import computer.iroh.presetN0
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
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
          // Without the library there's no way from anywhere, and home is the only way: Murmur still opens.
          Log.e(TAG, "No way from anywhere: ${e.javaClass.simpleName}")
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
        val stream = runCatching { withTimeout(4_000) { connection.openBi() } }.getOrNull()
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
      // The library's own preset: its makers' relay servers, and their lookup of where a key is now.
      val key = loaded { keyFile.readBytes() }
      val made = Endpoint.bind(EndpointOptions(preset = presetN0(), secretKey = key, alpns = listOf(ALPN)))
      Log.i(TAG, "The way from anywhere is up")
      endpoint = made
      made
    }

    suspend fun rest() {
      ways.rest()
      binding.withLock {
        // (`shutdown` ends it; `close` only frees what Kotlin held of it.)
        endpoint?.let {
          quietly { it.shutdown() }
          it.close()
          Log.i(TAG, "The way from anywhere let its connections go")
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
