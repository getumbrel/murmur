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

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout

class Ways<C : Any>(
  /** Where connections are made, so one carries on being made for the next request when the one that asked gives up. */
  private val scope: CoroutineScope,
  /** Lets a connection go. */
  private val close: (C) -> Unit,
) {
  private val lock = Mutex()
  private val made = HashMap<String, C>()
  private val making = HashMap<String, CompletableDeferred<C>>()
  /** Counts up at each rest: a connection that was being made before it isn't kept after it. */
  private var rests = 0

  /**
   * The connection to a Murmur: the one made before, the one being made now, or a new one made with `connect`. Within
   * `timeoutMs` all told, waiting included; a connection still being made when it runs out carries on, for the next.
   */
  suspend fun get(id: String, timeoutMs: Long, connect: suspend () -> C): C = withTimeout(timeoutMs) {
    while (true) {
      var mine = false
      val pending = lock.withLock {
        made[id]?.let { return@withTimeout it }
        making[id] ?: CompletableDeferred<C>().also { started ->
          mine = true
          making[id] = started
          val rest = rests
          scope.launch {
            val outcome = runCatching { withTimeout(timeoutMs) { connect() } }
            val kept = lock.withLock {
              if (making[id] === started) making.remove(id)
              val connection = outcome.getOrNull()
              if (connection != null && rest == rests) {
                made[id] = connection
                true
              } else {
                false
              }
            }
            val connection = outcome.getOrNull()
            when {
              connection == null -> started.completeExceptionally(outcome.exceptionOrNull() ?: IllegalStateException())
              kept -> started.complete(connection)
              else -> {
                // Made after everything was let go: let go of it too.
                close(connection)
                started.completeExceptionally(IllegalStateException("Let go while it was being made"))
              }
            }
          }
        }
      }
      try {
        return@withTimeout pending.await()
      } catch (ran: TimeoutCancellationException) {
        // This request's own time: it's over. Someone else's, whose connection this one was waiting on: that says
        // nothing of the Murmur, only of how long they'd wait, so this request makes its own.
        ensureActive()
        if (mine) throw ran
      }
    }
    @Suppress("UNREACHABLE_CODE")
    error("unreachable")
  }

  /** Leave a live connection to iroh as it moves between networks. Only a fresh handshake counts as an answer. */
  suspend fun preconnect(
    id: String,
    current: () -> Boolean,
    closed: (C) -> Boolean,
    connect: suspend () -> C,
  ): Boolean {
    if (!current()) return false
    val existing = lock.withLock { made[id] }
    if (existing != null && (!closed(existing) || !drop(id, existing))) return false
    if (!current()) return false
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

  /** Lets every connection go, and any being made now once it's made. */
  suspend fun rest() {
    val all = lock.withLock {
      rests++
      making.clear()
      made.values.toList().also { made.clear() }
    }
    all.forEach(close)
  }
}
