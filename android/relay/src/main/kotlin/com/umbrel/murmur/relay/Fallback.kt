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

  /** The public relays are in use. */
  public var using: Boolean = false
    private set

  /** One of ours is home right now; since when none has been. */
  private var ourHome = false
  private var lostSince: Long? = now
  /** Since when ours have answered every time they were asked (while the public ones are in use). */
  private var answeringSince: Long? = null
  /** When it last went back, until that has lasted; and how long ours must answer before going back. */
  private var backAt: Long? = null
  private var patience = UP_MS
  /** What asking found when it was last due to fall back: a reason to, and a public relay that answered. */
  private var confirmed = false
  /** Since when ours have answered at every look while it was due, with none of them home (they're turning it away). */
  private var refusedSince: Long? = null

  /** The relays the endpoint is at home on now. */
  public fun home(relays: List<String>, at: Long) {
    ourHome = relays.any { isOurs(it, ours) }
    if (ourHome) {
      lostSince = null
      refusedSince = null
    } else if (lostSince == null) {
      lostSince = at
    }
  }

  /** Whether any of ours answered just now, while the public ones are in use. */
  public fun answered(yes: Boolean, at: Long) {
    answeringSince = if (yes) answeringSince ?: at else null
  }

  /** It would fall back now, if asking the relays says it's ours that are out of reach and not the network. */
  public fun due(at: Long): Boolean {
    val lost = lostSince ?: return false
    return !using && at - lost >= DOWN_MS
  }

  /** What asking found, when it was due: whether any of ours answered, and whether any public one did. */
  public fun checked(ours: Boolean, anyPublic: Boolean, at: Long) {
    val since = if (ours) refusedSince ?: at else null
    refusedSince = since
    // None of ours answers; or they do, and have at every look for two minutes, and none has become home.
    confirmed = anyPublic && (since == null || at - since >= DOWN_MS)
  }

  /** What to do now, if anything. */
  public fun step(at: Long): Step? {
    val back = backAt
    if (!using && back != null && ourHome && at - back >= HELD_MS) {
      backAt = null
      patience = UP_MS
    }
    // (Asked afresh each time: nothing answering is a network that's down, which is no reason, and still counts as lost.)
    val fallBack = confirmed && due(at)
    confirmed = false
    if (fallBack) {
      using = true
      answeringSince = null
      refusedSince = null
      // Going back didn't last (ours stopped answering, or answer but still won't carry it): it waits longer next time.
      if (backAt != null) patience = minOf(patience * 2, UP_MOST_MS)
      backAt = null
      return Step.FALL_BACK
    }
    val since = answeringSince
    if (using && since != null && at - since >= patience) {
      using = false
      answeringSince = null
      backAt = at
      // Ours have as long again to become home before it falls back once more.
      lostSince = if (ourHome) null else at
      refusedSince = null
      return Step.GO_BACK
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

    /** Whether any of these relays answers its probe (`/ping`, which the library asks too), soon. Blocking. */
    public fun answering(relays: List<String> = Gate.RELAYS): Boolean = relays.any { answers(it) }

    private fun answers(relay: String): Boolean = runCatching {
      val connection = URI("${relay.trimEnd('/')}/ping").toURL().openConnection() as HttpURLConnection
      try {
        connection.connectTimeout = 5_000
        connection.readTimeout = 5_000
        connection.useCaches = false
        connection.responseCode == 200
      } finally {
        connection.disconnect()
      }
    }.getOrDefault(false)
  }
}
