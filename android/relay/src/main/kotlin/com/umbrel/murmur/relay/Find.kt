// Finding a Murmur to open: telling whether an address is one, and looking
// for one on the network this device is on.
// The twin of ios/MurmurKit/Sources/MurmurKit/Find.swift.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import java.net.InetAddress
import java.util.Collections
import java.util.concurrent.ExecutorCompletionService
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean

/** Where a Murmur runs, as far as the words on screen care. */
public enum class Where(public val raw: String) {
  /** On an Umbrel, behind umbrelOS's own sign-in. */
  UMBREL("umbrel"),

  /** Anywhere else. */
  NETWORK("network"),

  /** One a code led to, reached from anywhere and never by an address on a network (Anywhere.kt). */
  ANYWHERE("anywhere");

  internal companion object {
    fun of(raw: String?): Where? = entries.firstOrNull { it.raw == raw }
  }
}

/** A Murmur that answered. */
public class Found(
  public val upstream: Upstream,
  public val where: Where,
  /** It asks for a sign-in before it opens: umbrelOS's, or Murmur's own password. */
  public val signIn: Boolean,
  /** The one authority whose certificates it's trusted by: an Umbrel's own (Trust.kt), DER. Null for the device's usual trust. */
  public val anchor: ByteArray? = null,
  /** Where it is from anywhere, when a code led to it. */
  public val remote: Remote? = null,
) {
  public val origin: String get() = upstream.origin

  /** What to show for it: the name people know it by, with its port only when that says something. */
  public val host: String
    get() = if (upstream.port in setOf(80, 443, Address.UMBREL_PORT, Address.STANDALONE_PORT)) upstream.host else upstream.authority

  override fun equals(other: Any?): Boolean =
    other is Found && other.upstream == upstream && other.where == where && other.signIn == signIn &&
      (other.anchor?.contentEquals(anchor) ?: (anchor == null)) && other.remote == remote

  override fun hashCode(): Int = ((upstream.hashCode() * 31 + where.hashCode()) * 31 + signIn.hashCode()) * 31 + (anchor?.contentHashCode() ?: 0)

  override fun toString(): String = "Found(${upstream.origin}, $where, signIn=$signIn, anchor=${anchor != null}, remote=$remote)"
}

public object Probe {
  public sealed class Result {
    public data class Murmur(val found: Found) : Result()

    /** A Hermes dashboard itself: what Murmur talks to, not Murmur. */
    public data object Hermes : Result()

    /** Something answered that's neither. */
    public data object Other : Result()

    public data object Unreachable : Result()

    public data object Denied : Result()
  }

  /** A few looks at once: finding asks several places, and each place a few things in turn. */
  internal val pool: ExecutorService = Executors.newFixedThreadPool(8, threads("murmur-find"))

  /**
   * Whether a Murmur answers at that origin. Sends it nothing of anyone's.
   * A Murmur on an Umbrel is found at its HTTPS, trusted by the Umbrel's own authority, wherever that works.
   * At a home address it's looked at only if the app is allowed onto the local network already (`LocalNetwork`): nobody
   * is asked here.
   */
  public fun look(upstream: Upstream, timeoutMs: Long = 4_000): Result {
    val first = examine(upstream, null, timeoutMs)
    if (upstream.secure) {
      // An https address the device doesn't trust may be an Umbrel's own: asked again on the authority it names.
      if (first != Result.Unreachable) return first
      val anchor = Trust.authority(upstream.host) ?: return first
      return examine(upstream, anchor, timeoutMs)
    }
    if (first !is Result.Murmur || first.found.where != Where.UMBREL) return first
    val anchor = Trust.authority(upstream.host) ?: return first
    // The same port answers both ways on umbrelOS. If its HTTPS doesn't hold up, plain is what there is.
    val better = examine(Upstream(true, upstream.host, upstream.port), anchor, timeoutMs)
    return if (better is Result.Murmur) better else first
  }

  private fun examine(upstream: Upstream, anchor: ByteArray?, timeoutMs: Long): Result {
    val ask = { target: String ->
      try {
        Ask.get(upstream, target, anchor, timeoutMs = timeoutMs)
      } catch (_: DialException) {
        null
      }
    }
    // The smallest thing Murmur's server answers (server/access.ts).
    val answer = try {
      Ask.get(upstream, "/murmur/session", anchor, timeoutMs = timeoutMs)
    } catch (e: DialException) {
      return if (e.error == DialError.DENIED) Result.Denied else Result.Unreachable
    }
    val json = answer.json
    val required = (json?.get("required") as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
    val signedIn = (json?.get("signedIn") as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
    if (answer.status == 200 && answer.isJSON && required != null && signedIn != null) {
      return Result.Murmur(Found(upstream, if (anchor == null) Where.NETWORK else Where.UMBREL, required, anchor))
    }
    // Something in front of it wants a sign-in first. umbrelOS's sends people to its own page, naming the app.
    val location = answer.head["Location"] ?: ""
    val umbrel = answer.status in 300 until 400 && location.contains("/app-auth") && location.contains("app=murmur")
    if (umbrel || answer.status in listOf(301, 302, 303, 307, 308, 401, 403)) {
      // Sign-in proxies let an installed app's manifest through (umbrel/murmur/docker-compose.yml), and it says whose it is.
      val manifest = ask("/manifest.webmanifest")
      val name = manifest?.json?.get("name") as? JsonPrimitive
      if (manifest != null && manifest.status == 200 && name != null && name.isString && name.content == "Murmur") {
        return Result.Murmur(Found(upstream, if (umbrel) Where.UMBREL else Where.NETWORK, true, anchor))
      }
      if (umbrel) return Result.Murmur(Found(upstream, Where.UMBREL, true, anchor))
    }
    val status = ask("/api/status")
    if (status != null && status.status == 200 && status.isJSON && status.json?.containsKey("gateway_state") == true) return Result.Hermes
    return Result.Other
  }

  /**
   * What someone typed, tried at each place it could mean. Null when it isn't an address.
   * The first Murmur to answer is the answer: the other places aren't waited for.
   * The person just asked for this, so if any of the places is on the local network, the app is asked first whether it
   * may go there (`LocalNetwork`, which may ask the person). If not, those places are `Denied` without a look.
   */
  public fun look(typed: String): Result? {
    val candidates = Address.candidates(typed)
    if (candidates.isEmpty()) return null
    val local = candidates.map { it.host }.distinct().filter { leadsHome(it) }.toSet()
    val allowed = local.isEmpty() || LocalNetwork.allows(true)
    val looks = ExecutorCompletionService<Result>(pool)
    val futures = candidates.map { upstream ->
      looks.submit { if (!allowed && upstream.host in local) Result.Denied else look(upstream) }
    }
    val results = ArrayList<Result>()
    repeat(futures.size) {
      val result = runCatching { looks.take().get() }.getOrDefault(Result.Unreachable)
      if (result is Result.Murmur) {
        futures.forEach { it.cancel(false) }
        return result
      }
      results.add(result)
    }
    // No Murmur anywhere: the most telling thing that did answer.
    for (telling in listOf(Result.Hermes, Result.Other, Result.Denied)) if (telling in results) return telling
    return Result.Unreachable
  }

  /**
   * Whether a name someone typed is on the local network: by the name itself, or by where it leads. A home's own names
   * (`nas.lan`, `fritz.box`) look like any other until they're looked up, which goes to the network's DNS and needs no
   * permission. A `.local` or single-label name is local on its face, and looking it up would need the permission itself.
   */
  private fun leadsHome(host: String): Boolean {
    if (Hope.isLocal(host)) return true
    if (Names.isLiteral(host) || host.startsWith("[")) return false
    val asked = Background.lookups.submit<List<InetAddress>> { Names.resolve(host) }
    val addresses = try {
      asked.get(LOOKUP_MS, TimeUnit.MILLISECONDS)
    } catch (_: Exception) {
      asked.cancel(true)
      // No answer is no address: the look itself will say it couldn't reach it.
      return false
    }
    return addresses.any { Hope.isLocal(it) }
  }

  /** How long a typed name gets to be looked up before the look. */
  private const val LOOKUP_MS: Long = 2_000
}

/**
 * Umbrels saying they're here: umbrelOS advertises `_umbrel._tcp` over mDNS, and resolving one gives the name to reach it
 * by. Browsing is the platform's, so the app brings it.
 */
public fun interface Browser {
  /** Every Umbrel heard from within `seconds`. */
  public fun umbrels(seconds: Double): Browsed
}

public data class Browsed(
  val hosts: List<Host>,
  /** The system wouldn't let the app look: its local-network permission is off. */
  val denied: Boolean,
) {
  /**
   * An Umbrel, by name ("umbrel.local", lowercase, without the dot that ends it), and the address the name resolved to,
   * when the browsing found that too (`Names.learn`).
   */
  public data class Host(val name: String, val address: InetAddress? = null)
}

public object Discovery {
  public class Result(
    public val found: List<Found>,
    /** Nothing was found, and the app isn't allowed onto the local network, so there was nowhere at home to look. */
    public val denied: Boolean,
  )

  /** More places to look (comma-separated addresses): for development. `MURMUR_FIND` where there's an environment to set it in. */
  @Volatile
  public var extra: List<Upstream> = places(System.getenv("MURMUR_FIND") ?: "")

  /** How the app browses for Umbrels. Without one, only the usual name and `extra` are tried. */
  @Volatile
  public var browser: Browser = Browser { Browsed(emptyList(), false) }

  /** Addresses as `MURMUR_FIND` lists them: each one's likeliest place. */
  public fun places(list: String): List<Upstream> = list.split(',').flatMap { Address.candidates(it).take(1) }

  /**
   * Looks for Murmurs on this network: on every Umbrel that says it's here, and on the name most Umbrels go by.
   * It answers with whatever it has when the time is up: one slow or sleeping device doesn't keep the rest waiting.
   * The person just asked for this, so the app is asked first whether it may look on the local network (`LocalNetwork`,
   * which may ask the person). If not, only the addresses in `extra` that aren't at home are looked at, and if they
   * find nothing it says why.
   */
  public fun find(seconds: Double = 3.5): Result {
    // Asked first, and the time starts after: the person may take a while to answer the system's question.
    val allowed = LocalNetwork.allows(true)
    val deadline = now() + (seconds * 1000).toLong()
    val results = Collections.synchronizedList(ArrayList<Probe.Result>())
    val browseDenied = AtomicBoolean()
    val looks = Collections.synchronizedList(ArrayList<Future<*>>())
    val at = { host: String -> Upstream(false, host, Address.UMBREL_PORT) }
    val extra = extra
    val patience = (minOf(seconds, 2.5) * 1000).toLong()
    val look = { candidates: List<Upstream> ->
      for (upstream in candidates) looks.add(Probe.pool.submit { results.add(Probe.look(upstream, patience)) })
    }
    // Browsing is always on the local network, and so is the usual name.
    if (!allowed) {
      look(extra.filter { !Hope.isLocal(it.host) })
      for (each in synchronized(looks) { looks.toList() }) await(each, deadline)
      val found = found(synchronized(results) { results.toList() })
      // (Something found elsewhere is simply found: the page has a Murmur to show.)
      return Result(found, found.isEmpty())
    }
    val first = if (at("umbrel.local") in extra) extra else extra + at("umbrel.local")
    // The usual name is tried while Umbrels are still answering the call, so the common case isn't kept waiting.
    look(first)
    val search = Probe.pool.submit {
      val browsed = try {
        browser.umbrels(minOf(seconds, 1.5))
      } catch (_: Exception) {
        Browsed(emptyList(), false)
      }
      if (browsed.denied) browseDenied.set(true)
      // Where the browsing found each one, for when the system can't look the name up.
      for (host in browsed.hosts) host.address?.let { Names.learn(host.name, it) }
      look(browsed.hosts.map { at(it.name) }.distinct().filter { it !in first })
    }
    await(search, deadline)
    for (each in synchronized(looks) { looks.toList() }) await(each, deadline)

    val seen = synchronized(results) { results.toList() }
    val found = found(seen)
    return Result(found, found.isEmpty() && (browseDenied.get() || Probe.Result.Denied in seen))
  }

  /** Each Murmur that answered, once, in the same order each time, whichever answered first. */
  private fun found(results: List<Probe.Result>): List<Found> {
    val found = ArrayList<Found>()
    for (result in results) if (result is Probe.Result.Murmur && result.found !in found) found.add(result.found)
    found.sortBy { it.upstream.origin }
    return found
  }

  private fun await(future: Future<*>, deadline: Long) {
    val left = deadline - now()
    if (left <= 0) return
    try {
      future.get(left, TimeUnit.MILLISECONDS)
    } catch (_: InterruptedException) {
      Thread.currentThread().interrupt()
    } catch (_: Exception) {
      // Not done in time, or it broke: what it found isn't waited for.
    }
  }
}
