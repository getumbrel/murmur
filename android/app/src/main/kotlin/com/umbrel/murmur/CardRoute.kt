// A card has its own destination even when the window has another Murmur open.
// Check both the pairing and that page's sign-in again just before a request.

package com.umbrel.murmur

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import kotlinx.serialization.json.*
import java.util.concurrent.FutureTask
import java.util.concurrent.TimeUnit

internal fun login(murmur: String, added: Long, cookies: String?): String? {
  val accounts = cookies.orEmpty().split(';').map { it.trim() }.filter { it.startsWith("murmur_session=") }
  if (accounts.size > 1) return null
  return digest(murmur, added.toString(), accounts.singleOrNull().orEmpty())
}

/** Answers for one walk through the cards. Each is a trip to the main thread, busiest
 * just as the app opens, so it's made once. One that didn't come is asked for again. */
internal fun once(ask: (String) -> String?): (String) -> String? {
  val answers = mutableMapOf<String, String?>()
  return { murmur -> answers.getOrPut(murmur) { ask(murmur) } }
}

/** The final check, after waiting for the carrier and reading that profile.
 * A request never borrows the profile of the frontmost page. */
internal fun Card.send(
  target: Target, request: Request, method: String, owner: String?, cookies: String?, left: Long, valid: () -> Boolean,
  deliver: (String, String, String, String, String?, String, Long) -> String?,
): JsonObject? {
  if (left <= 0 || owner == null || owner != login || cookies == null || target.slot(murmur) != slot || !valid()) return null
  val body = if (method == "GET") null else request.body.toString()
  return deliver(murmur, target.hermes, request.path, method, body, cookies, left)?.json()
}

internal class CardRoute(private val context: Context, private val murmur: String) {
  private val end = SystemClock.elapsedRealtime() + 3_200
  private val relay get() = context.model.relay

  fun signInOnMain(): Pair<String?, String?> {
    val server = relay.servers.find { it.id == murmur }
    val cookies = Profiles.cookiesFor(relay, murmur)
    val owner = if (server == null || cookies == null) null else login(murmur, server.added, cookies)
    return owner to cookies
  }

  private fun signIn(): Pair<String?, String?> {
    val read = FutureTask { signInOnMain() }
    Handler(Looper.getMainLooper()).post(read)
    return read.get(1500, TimeUnit.MILLISECONDS)
  }

  fun owner() = runCatching { signIn().first }.getOrNull()

  fun send(card: Card, target: Target, request: Request, method: String = "POST", valid: () -> Boolean): JsonObject? {
    return try {
      context.model.carrier.ready.get(1500, TimeUnit.MILLISECONDS)
      val (owner, cookies) = signIn()
      val left = end - SystemClock.elapsedRealtime()
      card.send(target, request, method, owner, cookies, left, valid, relay::card)
    } catch (_: Exception) {
      null
    }
  }
}
