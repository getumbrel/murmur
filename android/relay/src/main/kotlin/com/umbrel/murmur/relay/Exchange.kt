// One request from the page, and its answer: from the kept app, from the
// app's own page, or from the person's Murmur, passed along as it comes.
// The twin of ios/MurmurKit/Sources/MurmurKit/Exchange.swift.
//
// An exchange runs on one of the relay's threads from the request's first byte
// to the answer's last. While Murmur's answer is read back, a second thread
// passes the rest of the request (or, after an upgrade, whatever the page
// says) on to Murmur, and a timer may open the kept page if Murmur is slow.
// Whichever of "Murmur answered", "the kept page opens" and "Murmur couldn't
// be reached" comes first starts the one answer that goes down (`claim`), and
// the others let go.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.JsonElement
import java.io.ByteArrayOutputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.concurrent.ScheduledFuture

/** @param headRead Called once the request's head has all arrived: the page may take its time from then on. */
internal class Exchange(val relay: Relay, private val down: Wire, private val headRead: () -> Unit = {}) {
  /** Guards `up`, `answered` and `over`, which the exchange's thread, the one passing the request on and a timer all touch. */
  private val lock = Any()
  private var up: Wire? = null
  /** An answer is on its way down, from somewhere: nothing else may start one. */
  private var answered = false
  private var over = false
  /** The kept page's turn, if Murmur is slow. */
  @Volatile
  private var patience: ScheduledFuture<*>? = null

  // The exchange's own thread alone writes these, before any other thread is involved.
  @Volatile
  var request: HttpHead = HttpHead("GET / HTTP/1.1")
    private set
  /** What came after the request's head: the start of its body. */
  private var pending = EMPTY
  /** The request is its head alone: nothing more is read from whoever sent it. */
  private var headOnly = false

  /** Whether the connection comes from the app's own process (`Relay.admits`), set before `run`; null when nobody asks. */
  @Volatile
  var ours: Boolean? = null

  /** Runs the whole exchange, on the calling thread. */
  fun run() {
    try {
      readRequest()
    } catch (_: Exception) {
      // Whatever went wrong, the page gets no answer rather than a half one.
    } finally {
      // Nothing answered and nothing will: let the page go.
      if (claim()) close()
    }
  }

  /** Lets both sides go at once. */
  fun close() {
    val up = synchronized(lock) {
      over = true
      this.up
    }
    patience?.cancel(false)
    down.cancel()
    up?.cancel()
  }

  /** Takes the one turn to answer. False when an answer has started already, or the page has gone. */
  private fun claim(): Boolean = synchronized(lock) {
    if (answered || over) {
      false
    } else {
      answered = true
      true
    }
  }

  private val isOver: Boolean get() = synchronized(lock) { over }

  /** The answer is all down: say so to the page, and let Murmur go. */
  private fun end() {
    val up = synchronized(lock) {
      over = true
      this.up
    }
    patience?.cancel(false)
    down.finish()
    up?.cancel()
  }

  private fun readRequest() {
    var buffer = EMPTY
    while (true) {
      val data = down.read()
      buffer += data
      when (val parsed = HttpHead.parse(buffer)) {
        is HttpHead.Parsed.Head -> {
          request = parsed.head
          pending = parsed.rest
          headRead()
          return route()
        }
        HttpHead.Parsed.Incomplete -> if (data.isEmpty()) return close()
        HttpHead.Parsed.Malformed -> return respond(400, "Bad Request")
      }
    }
  }

  // ── Answers of the relay's own ────────────────────────────────────────────

  /** @param claimed The turn to answer was taken already, by whoever is calling. */
  fun respond(
    status: Int, reason: String, type: String = "text/plain; charset=utf-8", headers: List<HttpHead.Header> = emptyList(),
    body: ByteArray = EMPTY, claimed: Boolean = false,
  ) {
    if (!claimed && !claim()) return
    val head = HttpHead.response(status, reason, headers)
    head.set("Content-Type", type)
    head.set("Content-Length", body.size.toString())
    if (head["Cache-Control"] == null) head.set("Cache-Control", "no-store")
    head.set("X-Content-Type-Options", "nosniff")
    head.set("Connection", "close")
    val sent = if (request.method == "HEAD" || body.isEmpty()) {
      down.write(head.serialized)
    } else if (body.size < READ_SIZE) {
      down.write(head.serialized + body)
    } else {
      down.write(head.serialized) && down.write(body)
    }
    if (sent) end() else close()
  }

  fun respond(json: JsonElement, status: Int = 200, claimed: Boolean = false) {
    respond(status, reason(status), "application/json; charset=utf-8", body = json.toString().toByteArray(Charsets.UTF_8), claimed = claimed)
  }

  private fun serve(file: KeptStore.Item, kept: Boolean = false, claimed: Boolean = false) {
    var headers = listOf(HttpHead.Header("Cache-Control", if (request.path.startsWith("/assets/")) "public, max-age=31536000, immutable" else "no-cache"))
    // The page knows from its first moment that it's on its own (src/lib/keep-app.ts, `openedKept`).
    if (kept) headers = listOf(HttpHead.Header("Cache-Control", "no-store"), HttpHead.Header("Server-Timing", "murmur-kept"))
    headers = headers + HttpHead.Header("Content-Security-Policy", "frame-ancestors 'none'")
    respond(200, "OK", file.type, headers, file.data, claimed)
  }

  /** The rest of a request's body, for the app's own API: small, and all of it. Null when it was answered or let go instead. */
  fun readBody(limit: Int = 64 * 1024): ByteArray? {
    // (A length that isn't a number is none.)
    val length = (request["Content-Length"]?.toIntOrNull() ?: 0).coerceAtLeast(0)
    if (length > limit) {
      respond(413, "Content Too Large")
      return null
    }
    val body = ByteArrayOutputStream()
    body.write(pending)
    while (body.size() < length) {
      val data = down.read()
      if (data.isEmpty()) {
        close()
        return null
      }
      body.write(data)
    }
    return body.toByteArray().copyOf(length)
  }

  /** The request's body for one of the app's own calls (`Call.body`): by its length, as it arrives. */
  fun stream(limit: Long, into: OutputStream): Boolean {
    val length = request["Content-Length"]?.trimSpaces()?.toLongOrNull()
    if (length == null || length < 0 || request["Transfer-Encoding"] != null) {
      respond(400, "Bad Request")
      return false
    }
    if (length > limit) {
      respond(413, "Content Too Large")
      return false
    }
    var left = length
    var data = pending
    pending = EMPTY
    while (left > 0) {
      if (data.isEmpty()) {
        data = down.read()
        if (data.isEmpty()) {
          respond(400, "Bad Request")
          return false
        }
      }
      val take = minOf(left, data.size.toLong()).toInt()
      into.write(data, 0, take)
      left -= take
      data = EMPTY
    }
    return true
  }

  // ── Where a request goes ──────────────────────────────────────────────────

  private val path: String get() = request.path
  private val isApp: Boolean get() = path == "/__app" || path.startsWith("/__app/")
  /** Hermes and Murmur's own server: never answered from the device (sw.js). */
  private val isLive: Boolean get() = path == "/hermes" || path.startsWith("/hermes/") || path == "/murmur" || path.startsWith("/murmur/")

  /** A screen of the app (they're all one page), not a file or a call. */
  private val isPage: Boolean
    get() {
      if (request.method != "GET" || isLive) return false
      val named = lastSegment(path).contains('.')
      val mode = request["Sec-Fetch-Mode"]
      if (mode != null) return mode == "navigate" && !named
      return (request["Accept"] ?: "").contains("text/html") && !named
    }

  /**
   * Where an app's sign-in, or a single sign-on to Hermes, comes back: often in another browser, without the app's cookie.
   * Murmur's server keeps both public for the same reason (server/oauth-return.ts, server/sso.ts) and accepts only what it
   * started. Exactly those two and nothing deeper, as the server reads them: whatever else is asked this way is refused here,
   * before the sign-in the relay holds for the person could be lent to it.
   */
  private val isReturn: Boolean
    get() {
      if (request.method != "GET") return false
      if (path == "/murmur/sign-in/return") return true
      val prefix = "/hermes/api/mcp/oauth/callback/"
      if (!path.startsWith(prefix)) return false
      val app = path.substring(prefix.length)
      return app.isNotEmpty() && app[0].isAsciiLetterOrDigit() && app.all { it.isAsciiLetterOrDigit() || it in "._-" }
    }

  /**
   * Whether the page asking is the one at this address: the web view says where a request comes from (`Sec-Fetch-Site`),
   * and where it doesn't, a request from another page names it (`Origin`).
   */
  private val isOwnPages: Boolean
    get() {
      val site = request["Sec-Fetch-Site"]
      if (site != null) return site.lowercase() == "same-origin" || site.lowercase() == "none"
      val origin = request["Origin"] ?: return true
      return origin.lowercase() == local
    }

  private fun route() {
    // The name the page was asked by must be this device's own: no other site can point its name here and be let in.
    val host = request["Host"]
    if (host == null || host.lowercase() !in relay.authorities()) return respond(403, "Forbidden")
    // From outside the app's process, once that's known to be where the web view isn't: no answer at all (Relay.admits).
    val ours = ours
    if (ours != null && !relay.admission.stranger(ours, isReturn)) return close()
    if (path == "/__app/enter") return enter()
    val carries = Cookies.pairs(request["Cookie"]).any { it.first == Relay.COOKIE && same(it.second, relay.secret) }
    if (carries && ours != null && !relay.admission.cookie(ours)) return close()
    if (relay.isGuarded && !carries && !isReturn) return respond(403, "Forbidden")
    if (relay.isGuarded && !carries) {
      // A stranger's return is its address and nothing more: no body to carry a second request in behind it.
      if (pending.isNotEmpty() || request["Content-Length"] != null || request["Transfer-Encoding"] != null) return respond(403, "Forbidden")
      headOnly = true
    }
    // A cookie goes to every port of this device, so a page from another one, shown in the window for a while, carries
    // it too. Whatever changes something, and every call of the app's own, has to come from Murmur's own page.
    if (relay.isGuarded && (request.method != "GET" && request.method != "HEAD" || path.startsWith("/__app/api/")) && !isOwnPages) {
      return respond(403, "Forbidden")
    }

    if (isApp) return shell()
    // No Murmur yet: every screen is the app's own first one.
    val server = relay.server
      ?: return if (isPage) respond(302, "Found", headers = listOf(HttpHead.Header("Location", "/__app/"))) else respond(503, "Service Unavailable")
    val kept = relay.kept
    if (request.method == "GET" && !isLive && kept != null && kept.has(path)) {
      val file = kept.file(path)
      if (file != null) return serve(file)
    }
    proxy(server)
  }

  /** The app's web view arriving (`Relay.entry`): it shows the key only it was given, and leaves with the cookie. */
  private fun enter() {
    val query = Query.parse(request.target.substringAfter('?', "")) ?: emptyList()
    val value = { name: String -> query.firstOrNull { it.first == name }?.second ?: "" }
    val to = value("to")
    if (request.method != "GET" || !same(value("key"), relay.secret) || !to.startsWith("/") || to.startsWith("//") || to.contains('\\')) {
      return respond(403, "Forbidden")
    }
    // As a URL may hold it, so nothing in it can end the header and start another.
    val target = Query.encode(to, "!$&'()*+,-./:;=?@_~#%")
    respond(302, "Found", headers = listOf(
      HttpHead.Header("Location", target),
      HttpHead.Header("Set-Cookie", "${Relay.COOKIE}=${relay.secret}; Path=/; HttpOnly; SameSite=Lax"),
    ))
  }

  // ── To Murmur and back ────────────────────────────────────────────────────

  private val local: String get() = "http://${request["Host"] ?: ""}"

  /** The request as Murmur should get it, and the cookies it carries. */
  private class Addressed(val head: HttpHead, val cookies: String)

  /** The request as Murmur should get it, naming the address it knows itself by (Anywhere.kt). */
  private fun addressed(upstream: Upstream, upgrade: Boolean): Addressed {
    val outgoing = request.copy()
    outgoing.set("Host", upstream.authority)
    // Murmur checks that a request comes from its own page (server/http.ts): it does.
    val origin = outgoing["Origin"]
    if (origin != null && origin.lowercase() == local) outgoing.set("Origin", upstream.origin)
    val referer = outgoing["Referer"]
    if (referer != null && referer.lowercase().startsWith(local)) outgoing.set("Referer", upstream.origin + referer.substring(local.length))
    val cookies = Cookies.pairs(outgoing["Cookie"]).filter { it.first != Relay.COOKIE }
    val cookieHeader = Cookies.header(cookies)
    if (cookies.isEmpty()) outgoing.remove("Cookie") else outgoing.set("Cookie", cookieHeader)
    // One request to a stream: where each answer ends is then never in doubt.
    if (!upgrade) outgoing.set("Connection", "close")
    outgoing.remove("Keep-Alive")
    outgoing.remove("Proxy-Connection")
    return Addressed(outgoing, cookieHeader)
  }

  private fun proxy(server: Server) {
    val page = isPage
    val keptPage = if (page) relay.kept?.page else null
    val upgrade = request.lists("Connection", "upgrade")

    val away = { _: DialError ->
      if (claim()) {
        relay.noteFailed()
        // Why, for the app's own page to say when it stands in here.
        if (page && keptPage == null) relay.reach = Relay.Reach.UNREACHABLE
        when {
          keptPage != null -> serve(keptPage, kept = true, claimed = true)
          // As a browser sees a server that's away: no answer at all.
          !page -> close()
          else -> shellPage(claimed = true)
        }
      }
    }
    val dial = relay.dial(server) ?: return away(DialError.UNREACHABLE)
    if ((relay.justFailed || relay.hopeless) && !page) return close()
    if (keptPage != null) patience = relay.after(relay.patienceMs) { away(DialError.UNREACHABLE) }

    val dialed = try {
      dial.dial(Dial.PATIENCE_MS)
    } catch (e: DialException) {
      return away(e.error)
    }
    val wire = dialed.wire
    val taken = synchronized(lock) {
      if (answered || over) {
        false
      } else {
        up = wire
        true
      }
    }
    if (!taken) return wire.cancel()
    val outgoing = addressed(dialed.upstream, upgrade)
    val sent = wire.write(outgoing.head.serialized + pending)
    pending = EMPTY
    if (!sent) return away(DialError.UNREACHABLE)
    if (!headOnly) relay.pool.execute { pumpUp(wire) }
    readAnswer(server, wire, page, keptPage, dialed.upstream, outgoing.cookies, away)
  }

  /** The request's body, and after an upgrade whatever the page says: on to Murmur as it comes. On a thread of its own. */
  private fun pumpUp(up: Wire) {
    while (true) {
      val data = down.read()
      if (isOver) return
      // The page went away (a fetch given up on, a tab closed): so does its request.
      if (data.isEmpty() || !up.write(data)) return close()
    }
  }

  private fun readAnswer(server: Server, up: Wire, page: Boolean, keptPage: KeptStore.Item?, upstream: Upstream, cookies: String, away: (DialError) -> Unit) {
    var buffer = EMPTY
    var ended = false
    while (true) {
      when (val parsed = HttpHead.parse(buffer)) {
        HttpHead.Parsed.Incomplete -> {
          if (ended) return away(DialError.UNREACHABLE)
          val data = up.read()
          if (synchronized(lock) { answered || over }) return
          ended = data.isEmpty()
          buffer += data
        }
        HttpHead.Parsed.Malformed -> return away(DialError.UNREACHABLE)
        is HttpHead.Parsed.Head -> {
          val head = parsed.head
          // Anywhere's own answers are never a page of Murmur's, and are never shown as one (server/anywhere.ts, `MARK`).
          if (head[Relay.MARK] != null) {
            up.cancel()
            // This device was removed in that Murmur's Settings: it's let go of, and the app's own page says so, here too
            // for a screen (the app brings that page up over everything anyway).
            if (Relay.isRemoval(head)) {
              relay.wasRemoved(server.id)
              if (claim()) if (page) shellPage(claimed = true) else close()
              return
            }
            // Anything else of its own (the door shut for a minute after wrong codes, say) is Murmur out of reach for now.
            return away(DialError.UNREACHABLE)
          }
          // Something in front of Murmur saying it's away isn't Murmur (sw.js).
          if (keptPage != null && head.status in listOf(502, 503, 504)) {
            if (claim()) serve(keptPage, kept = true, claimed = true)
            return
          }
          // "Early hints" and the like: passed on, and the real answer follows. (Held to the lock, so the kept page
          // can't start down in the middle of it.)
          if (head.status in 100 until 200 && head.status != 101) {
            val passed = synchronized(lock) { if (answered || over) null else down.write(head.serialized) }
            if (passed == null) return
            buffer = parsed.rest
            continue
          }
          if (!claim()) return
          if (page && head.status in 200 until 400) {
            // The two have grown apart: the app's own page says which to update, in Murmur's place (kept or not: a kept
            // app would only fail in ways nobody could explain).
            val apart = relay.apart(head)
            if (apart != null) {
              relay.reach = apart
              up.cancel()
              return shellPage(claimed = true)
            }
          }
          // Sent on to another port of this device, the page would take the relay's cookie there (Loopback). (Murmur's own
          // address is the local one to the page, whatever it is: that's rewritten below.)
          val pointed = head["Location"]?.takeIf { !isUpstreams(it, upstream) }?.let { if (it.startsWith("//")) "http:$it" else it }
          if (pointed != null && Loopback.isOther(pointed, relay.origin)) {
            up.cancel()
            return respond(403, "Forbidden", claimed = true)
          }
          if (page && head.status in 200 until 400) relay.noteReached(cookies.ifEmpty { null })
          val tracker = if (head.status == 101) null else BodyTracker(BodyFraming.response(head, request.method))
          if (!down.write(rewritten(head, upstream))) return close()
          return pass(up, parsed.rest, tracker)
        }
      }
    }
  }

  /**
   * Passes the answer down as it comes, until it says it's over or Murmur hangs up.
   * @param tracker Follows the answer's body to its end. Null after an upgrade, which ends when either side hangs up.
   */
  private fun pass(up: Wire, first: ByteArray, tracker: BodyTracker?) {
    var data = first
    var ended = false
    while (true) {
      if (isOver) return
      tracker?.consume(data)
      val last = ended || tracker?.finished == true
      if (data.isNotEmpty() && !down.write(data)) return close()
      if (isOver) return
      if (last) return end()
      data = up.read()
      ended = data.isEmpty()
    }
  }

  /** The answer's head, as the page at its local address should see it. */
  private fun rewritten(head: HttpHead, upstream: Upstream): ByteArray {
    val out = head.copy()
    out.remove("Set-Cookie")
    for (line in head.all("Set-Cookie")) {
      val cookie = Cookies.parse(line) ?: continue
      // Only a secure page may hold these, and the page here is plain http on this device. Murmur sets none; one from
      // something else on the way is nothing the page could use.
      if (cookie.name.startsWith("__Host-") || cookie.name.startsWith("__Secure-")) continue
      // The cookie is for the address the page is at, which isn't Murmur's own name and isn't https.
      val attributes = cookie.attributes.filter { !it.lowercase().startsWith("domain=") && it.lowercase() != "secure" }
      out.headers.add(HttpHead.Header("Set-Cookie", (listOf("${cookie.name}=${cookie.value}") + attributes).joinToString("; ")))
    }
    // A redirect to Murmur's own address stays on the local one. Any other goes where it says.
    val location = head["Location"]
    if (location != null && isUpstreams(location, upstream)) out.set("Location", local + location.substring(upstream.origin.length))
    if (head.status != 101) {
      out.set("Connection", "close")
      out.remove("Keep-Alive")
    }
    // Promises about Murmur's own address that mean nothing at this one.
    out.remove("Strict-Transport-Security")
    out.remove("Alt-Svc")
    return out.serialized
  }

  internal companion object {
    /** Whether two secrets are the same, taking as long whichever way it comes out. */
    fun same(a: String, b: String): Boolean = MessageDigest.isEqual(a.toByteArray(Charsets.UTF_8), b.toByteArray(Charsets.UTF_8))

    /** Whether a redirect leads to Murmur's own address: its origin exactly, then the end or a path. */
    private fun isUpstreams(location: String, upstream: Upstream): Boolean {
      val origin = upstream.origin
      return location.regionMatches(0, origin, 0, origin.length, ignoreCase = true) && (location.length == origin.length || location[origin.length] in "/?#")
    }

    private fun reason(status: Int): String = when (status) {
      200 -> "OK"
      201 -> "Created"
      202 -> "Accepted"
      204 -> "No Content"
      400 -> "Bad Request"
      403 -> "Forbidden"
      404 -> "Not Found"
      409 -> "Conflict"
      413 -> "Content Too Large"
      422 -> "Unprocessable Content"
      500 -> "Internal Server Error"
      503 -> "Service Unavailable"
      else -> if (status in 200 until 300) "OK" else "Unprocessable Content"
    }
  }
}
