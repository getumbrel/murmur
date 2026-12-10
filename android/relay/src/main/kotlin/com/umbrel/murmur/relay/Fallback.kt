// When none of Murmur's own relays can be reached (docs/ANYWHERE.md, "When
// Murmur's relays are out of reach"). The twin of server/anywhere-fallback.ts
// and ios/MurmurKit/Sources/MurmurKit/Fallback.swift.
//
// The library moves between Murmur's three relays by itself, so one failing
// is nothing to do here. All three failing at once is: then, after a while,
// the library's makers' public relays are added to the ones the endpoint may
// use, and once Murmur's own answer again, steadily, they're taken away.
// They're never simply in the list: the library picks the quickest, so every
// phone would be on them every day, and they're for hobby use.
//
// A phone with no internet at all has none of Murmur's relays at home either.
// So before it falls back it asks, and falls back only when a public relay
// answers and either none of Murmur's own does, or they've answered at every
// look for two minutes and still none has become home (they're up, but turning
// this one away). When nothing answers, the network is down, and it asks again
// next time.
//
// The app keeps to the same rule as Murmur's server (app's Away.kt), though it
// needn't for the two to meet: a Murmur on any relay is found by its id.

package com.umbrel.murmur.relay

import java.net.HttpURLConnection
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CountDownLatch
import java.util.concurrent.atomic.AtomicBoolean

/**
 * The rule, with no clock or network of its own: it's told what the endpoint's home is, what asking the relays found,
 * and the time (ms), and says what to do. It starts with nothing home yet, as an endpoint does. Not for more than
 * one thread at a time.
 */
public class Fallback(private val ours: List<String> = Gate.RELAYS, now: Long) {
  public enum class Step {
    /** Add the public relays. */
    FALL_BACK,
    /** Take them away again. */
    GO_BACK,
  }

  private enum class Reason {
    /** None of Murmur's own relays answered `/ping`. */
    UNREACHABLE,
    /** Murmur's relays answered `/ping`, yet none accepted this device as home (gate refusal). */
    REFUSED,
  }

  /** The public relays are in use. */
  public var using: Boolean = false
    private set

  /** Monotonic elapsed clock derived from caller timestamps, resilient to backward wall-clock jumps. */
  private var lastAt: Long = now
  private var clock: Long = 0L

  /** One of ours is home right now; since when it has stayed home continuously; since when none has been. */
  private var ourHome = false
  private var ourHomeSince: Long? = null
  private var lostSince: Long? = 0L
  /** Since when ours have answered every time they were asked (while the public ones are in use). */
  private var answeringSince: Long? = null
  /** When it last went back, until that has lasted; and how long ours must answer before going back. */
  private var backAt: Long? = null
  private var patience = UP_MS
  /** What asking found when it was last due to fall back: a reason to, and a public relay that answered. */
  private var confirmedReason: Reason? = null
  /** Why the public relays are currently in use. */
  private var activeReason: Reason? = null
  /** Since when ours have answered at every look while it was due, with none of them home (they're turning it away). */
  private var refusedSince: Long? = null

  private fun tick(at: Long): Long {
    if (at > lastAt) clock += at - lastAt
    lastAt = at
    return clock
  }

  private fun peek(at: Long): Long = if (at > lastAt) clock + (at - lastAt) else clock

  /** The relays the endpoint is at home on now. */
  public fun home(relays: List<String>, at: Long) {
    val t = tick(at)
    val wasHome = ourHome
    ourHome = relays.any { isOurs(it, ours) }
    if (ourHome) {
      if (!wasHome) ourHomeSince = t
      lostSince = null
      refusedSince = null
    } else {
      ourHomeSince = null
      if (lostSince == null) lostSince = t
    }
  }

  /** Whether any of ours answered just now, while the public ones are in use. */
  public fun answered(yes: Boolean, at: Long) {
    val t = tick(at)
    answeringSince = if (yes) answeringSince ?: t else null
  }

  /** It would fall back now, if asking the relays says it's ours that are out of reach and not the network. */
  public fun due(at: Long): Boolean {
    val lost = lostSince ?: return false
    return !using && peek(at) - lost >= DOWN_MS
  }

  /** What asking found, when it was due: whether any of ours answered, and whether any public one did. */
  public fun checked(ours: Boolean, anyPublic: Boolean, at: Long) {
    val t = tick(at)
    val since = if (ours) refusedSince ?: t else null
    refusedSince = since
    // None of ours answers; or they do, and have at every look for two minutes, and none has become home.
    confirmedReason = when {
      anyPublic && !ours -> Reason.UNREACHABLE
      anyPublic && since != null && t - since >= DOWN_MS -> Reason.REFUSED
      else -> null
    }
  }

  /** What to do now, if anything. */
  public fun step(at: Long): Step? {
    val t = tick(at)
    val back = backAt
    val homeSince = ourHomeSince
    if (!using && back != null && homeSince != null && t - maxOf(back, homeSince) >= HELD_MS) {
      backAt = null
      patience = UP_MS
    }
    // (Asked afresh each time: nothing answering is a network that's down, which is no reason, and still counts as lost.)
    val reason = confirmedReason
    confirmedReason = null
    if (reason != null && due(at)) {
      using = true
      activeReason = reason
      answeringSince = null
      refusedSince = null
      // Going back didn't last (ours stopped answering, or answer but still won't carry it): it waits longer next time.
      if (backAt != null) patience = minOf(patience * 2, UP_MOST_MS)
      backAt = null
      return Step.FALL_BACK
    }
    val since = answeringSince
    if (using && since != null) {
      // When fallback was triggered by gate refusal (/ping already returned 200 OK while refusing home),
      // don't churn back every few minutes on `/ping` alone; recover promptly once one of ours becomes home,
      // or probe again only after the maximum wait (`UP_MOST_MS`).
      val required = if (activeReason == Reason.REFUSED && !ourHome) UP_MOST_MS else patience
      if (t - since >= required) {
        using = false
        activeReason = null
        answeringSince = null
        backAt = t
        ourHomeSince = if (ourHome) t else null
        // Ours have as long again to become home before it falls back once more.
        lostSince = if (ourHome) null else t
        refusedSince = null
        return Step.GO_BACK
      }
    }
    return null
  }

  public companion object {
    /** How long none of Murmur's own relays is home before the public ones are added. */
    public const val DOWN_MS: Long = 2 * 60_000L
    /** How long Murmur's own must answer, every time they're asked, before the public ones are let go. */
    public const val UP_MS: Long = 3 * 60_000L
    /** The most that wait grows to, each time going back didn't last. */
    public const val UP_MOST_MS: Long = 60 * 60_000L
    /** How long Murmur's own have to stay home after going back for it to have lasted. */
    public const val HELD_MS: Long = 10 * 60_000L
    /** How often to look, and, when it's about to fall back or while the public ones are in use, to ask whether relays answer. */
    public const val EVERY_MS: Long = 30_000L

    /** Whether a relay is one of `ours`, by its host, without the dot the library sometimes ends one with. */
    internal fun isOurs(relay: String, ours: List<String>): Boolean {
      fun host(url: String) = runCatching { URI(url).host }.getOrNull()?.lowercase()?.removeSuffix(".")
      val mine = host(relay) ?: return false
      return ours.any { host(it) == mine }
    }

    /** A public relay that's well known, where the library's own list of them can't be had. */
    public const val A_PUBLIC_RELAY: String = "https://euc1-1.relay.n0.iroh.link./"

    /** Whether any of these relays answers its probe (`/ping`, which the library asks too), soon. Concurrent and cancellable. */
    public fun answering(relays: List<String> = Gate.RELAYS): Boolean {
      if (relays.isEmpty()) return false
      if (relays.size == 1) return answers(relays[0], null)
      val found = AtomicBoolean(false)
      val active = ConcurrentHashMap.newKeySet<HttpURLConnection>()
      val remaining = CountDownLatch(relays.size)
      val ready = CountDownLatch(1)
      val workers = relays.map { relay ->
        Thread({
          try {
            if (!found.get() && answers(relay, active)) {
              if (found.compareAndSet(false, true)) {
                ready.countDown()
                active.forEach { quietly { it.disconnect() } }
              }
            }
          } finally {
            remaining.countDown()
            if (remaining.count == 0L) ready.countDown()
          }
        }, "murmur-probe").apply {
          isDaemon = true
          start()
        }
      }
      try {
        ready.await()
      } catch (_: InterruptedException) {
        found.set(false)
        active.forEach { quietly { it.disconnect() } }
        workers.forEach { it.interrupt() }
        Thread.currentThread().interrupt()
        return false
      }
      return found.get()
    }

    internal fun answers(relay: String, active: MutableSet<HttpURLConnection>? = null): Boolean = runCatching {
      val uri = URI(relay)
      if (!uri.scheme.equals("https", ignoreCase = true) || uri.host.isNullOrEmpty()) return false
      val connection = URI("${relay.trimEnd('/')}/ping").toURL().openConnection() as HttpURLConnection
      active?.add(connection)
      try {
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 5_000
        connection.readTimeout = 5_000
        connection.useCaches = false
        connection.responseCode == 200
      } finally {
        active?.remove(connection)
        connection.disconnect()
      }
    }.getOrDefault(false)
  }
}
