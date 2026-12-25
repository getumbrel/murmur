// The carrier's connections, one to each Murmur (Away.kt), kept apart from
// iroh so it can be tested on its own.
//
// A connection made before carries every request after it. While one is
// being made, every request for the same Murmur waits for that one rather
// than making its own, and no request ever waits behind a connection to
// another Murmur, nor longer than its own time limit. The lock is only held
// to read and change what's kept, never while connecting, as the iPhone's
// carrier (an actor) never holds anything across a wait either.

package com.umbrel.murmur

import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.async
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.job
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout

class Ways<C : Any>(
  /** Where connections are made, so one carries on being made for the next request when the one that asked gives up. */
  private val scope: CoroutineScope,
  /** Lets a connection go. */
  private val close: (C) -> Unit,
) {
  private val lock = Mutex()
  private val made = HashMap<String, C>()
  private val making = HashMap<String, Deferred<C>>()

  /**
   * The connection to a Murmur: the one made before, the one being made now, or a new one made with `connect`. Within
   * `timeoutMs` all told, waiting included; a connection still being made when it runs out carries on, for the next.
   */
  suspend fun get(id: String, timeoutMs: Long, connect: suspend () -> C): C = withTimeout(timeoutMs) {
    while (true) {
      var mine = false
      val pending = lock.withLock {
        made[id]?.let { return@withTimeout it }
        making[id] ?: scope.async { make(id, timeoutMs, connect) }.also {
          mine = true
          making[id] = it
        }
      }
      try {
        return@withTimeout pending.await()
      } catch (over: CancellationException) {
        // This request's own time: it's over.
        ensureActive()
        if (mine && over is TimeoutCancellationException) throw over
        // Someone else's, whose connection this one was waiting on: that says nothing of the Murmur, only of how long
        // they'd wait, so this request makes its own. Or it was called off as everything was let go of: this request
        // has the next one.
      }
    }
    @Suppress("UNREACHABLE_CODE")
    error("unreachable")
  }

  private suspend fun make(id: String, timeoutMs: Long, connect: suspend () -> C): C {
    val self = currentCoroutineContext().job
    var arrived: C? = null
    try {
      return withTimeout(timeoutMs) { connect().also { arrived = it } }
    } finally {
      withContext(NonCancellable) {
        val kept = lock.withLock { making.remove(id, self).also { mine -> if (mine) arrived?.let { made[id] = it } } }
        // It arrived as everything was let go of: so is it.
        if (!kept) arrived?.let(close)
      }
    }
  }

  /**
   * Has a connection ready before anything needs it: the one that's there while it's still `good`, or one made after
   * everything was let go of (`rest`), what was being made included. True when it's a new one: only a fresh handshake
   * counts as an answer.
   */
  suspend fun preconnect(
    id: String,
    current: () -> Boolean,
    good: suspend (C) -> Boolean,
    rest: suspend () -> Unit,
    connect: suspend () -> C,
  ): Boolean {
    if (!current()) return false
    val existing = lock.withLock { made[id] }
    if (existing != null && good(existing)) return false
    // (Finding out can take a moment. By then the phone may be offline, or a request may have replaced it.)
    if (!current()) return false
    if (lock.withLock { made[id] === existing }) rest()
    get(id, 10_000, connect)
    return current()
  }

  /** A connection that turned out to be no good: it's let go, and the next request makes another. */
  suspend fun drop(id: String, connection: C): Boolean {
    // (Only by whoever finds it still kept: two requests may both have found it no good.)
    val mine = lock.withLock { made[id] === connection && made.remove(id) != null }
    if (mine) close(connection)
    return mine
  }

  /** Lets every connection go, and calls off any being made now. */
  suspend fun rest() {
    val all = lock.withLock {
      making.values.forEach { it.cancel() }
      making.clear()
      made.values.toList().also { made.clear() }
    }
    all.forEach(close)
  }
}
