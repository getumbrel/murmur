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
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ScheduledFuture

/**
 * @param setTimeout Updates the local socket's read timeout (0 for streaming/upgraded exchanges).
 * @param checkOurs Lazily asks whether this connection belongs to the app's own process (`Relay.admits`), only after the launch secret is verified.
 */
internal class Exchange(
  val relay: Relay,
  private val down: Wire,
  private val setTimeout: (Int) -> Unit = {},
  private val checkOurs: (() -> Boolean)? = null,
) {
  /** Guards `up`, `answered`, `over`, and `dialingThread`, which the exchange's thread, the one passing the request on and a timer all touch. */
  private val lock = Any()
  /** Serializes writes to `down` between 1xx informational heads and the final response head, without holding `lock` across blocking I/O. */
  private val writeLock = Any()
  private var up: Wire? = null
  private var dialingThread: Thread? = null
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
  /** An unauthenticated OAuth/SSO return from another browser: stripped of incoming/outgoing credentials. */
  private var strangerReturn = false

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
    val (up, dialing) = synchronized(lock) {
      over = true
      this.up to this.dialingThread
    }
    patience?.cancel(false)
    if (dialing != null && dialing !== Thread.currentThread()) dialing.interrupt()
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
    val (up, dialing) = synchronized(lock) {
      over = true
      this.up to this.dialingThread
    }
    patience?.cancel(false)
    if (dialing != null && dialing !== Thread.currentThread()) dialing.interrupt()
    down.finish()
    up?.cancel()
  }

  private fun readRequest() {
    val buffer = ByteArrayOutputStream()
    while (true) {
      val data = down.read()
      if (data.isNotEmpty()) buffer.write(data)
      when (val parsed = HttpHead.parse(buffer.toByteArray())) {
        is HttpHead.Parsed.Head -> {
          request = parsed.head
          pending = parsed.rest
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
    val sent = synchronized(writeLock) {
      if (request.method == "HEAD" || body.isEmpty()) {
        down.write(head.serialized)
      } else if (body.size < READ_SIZE) {
        down.write(head.serialized + body)
      } else {
        down.write(head.serialized) && down.write(body)
      }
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
    if (request["Transfer-Encoding"] != null) {
      respond(400, "Bad Request")
      return null
    }
    val rawLength = request["Content-Length"]?.trimSpaces()
    val length = if (rawLength == null) {
      0
    } else {
      if (rawLength.isEmpty() || !rawLength.all { it in '0'..'9' }) {
        respond(400, "Bad Request")
        return null
      }
      val parsed = rawLength.toLongOrNull()
      if (parsed == null || parsed > limit) {
        respond(413, "Content Too Large")
        return null
      }
      parsed.toInt()
    }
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

  private val isUpgrade: Boolean get() = request.lists("Connection", "upgrade") || request["Upgrade"] != null

  /**
   * Whether the page asking is the one at this address: the web view says where a request comes from (`Sec-Fetch-Site`),
   * and where it doesn't, a request from another page names it (`Origin`). Fails closed when neither is present.
   */
  private val isOwnPages: Boolean
    get() {
      val site = request["Sec-Fetch-Site"]?.lowercase()
      val origin = request["Origin"]?.lowercase()
      if (site != null) {
        if (site != "same-origin" && site != "none") return false
        return origin == null || origin == local
      }
      if (origin != null) return origin == local
      return false
    }

  private fun route() {
    // Ambiguous framing on a request is refused before anything else (RFC 9112 §6.3).
    if (request["Transfer-Encoding"] != null && request["Content-Length"] != null) return respond(400, "Bad Request")
    // The name the page was asked by must be this device's own: no other site can point its name here and be let in.
    val hosts = request.all("Host")
    if (hosts.size != 1 || hosts[0].lowercase() !in relay.authorities()) return respond(403, "Forbidden")
    if (path == "/__app/enter") return enter()
    val carries = Cookies.pairs(request["Cookie"]).any { it.first == Relay.COOKIE && same(it.second, relay.secret) }
    // Check process ownership lazily, ONLY after the request proves it carries the launch cookie (prevents unauthenticated local DoS).
    if (carries && checkOurs != null && relay.admission.mode != Admission.Mode.OFF) {
      if (!relay.admission.cookie(checkOurs.invoke())) return close()
    }
    if (relay.isGuarded && !carries && !isReturn) return respond(403, "Forbidden")
    if (relay.isGuarded && !carries) {
      // A stranger's return is its address and nothing more: no upgrade, no body to carry a second request in behind it.
      if (isUpgrade || pending.isNotEmpty() || request["Content-Length"] != null || request["Transfer-Encoding"] != null) {
        return respond(403, "Forbidden")
      }
      strangerReturn = true
      headOnly = true
    }
    // A cookie goes to every port of this device, so a page from another one, shown in the window for a while, carries
    // it too. Whatever changes something, any protocol upgrade, and every call of the app's own, has to come from Murmur's own page.
    if (relay.isGuarded && (request.method != "GET" && request.method != "HEAD" || isUpgrade || path.startsWith("/__app/api/")) && !isOwnPages) {
      return respond(403, "Forbidden")
    }

    if (isApp) {
      setTimeout(Relay.bodyTimeoutMs.toInt())
      return shell()
    }
    // No Murmur yet: every screen is the app's own first one.
    val server = relay.server
      ?: return if (isPage) respond(302, "Found", headers = listOf(HttpHead.Header("Location", "/__app/"))) else respond(503, "Service Unavailable")
    val kept = relay.kept
    if (request.method == "GET" && !isLive && kept != null && kept.has(path)) {
      val file = kept.file(path)
      if (file != null) return serve(file)
    }
    if (!isReturn) return proxy(server)
    relay.onReturn?.invoke(false)
    try {
      bringBack(server)
    } finally {
      relay.onReturn?.invoke(true)
    }
  }

  /** The app's web view arriving (`Relay.entry`): it shows the key only it was given, and leaves with the cookie. */
  private fun enter() {
    val query = Query.parse(request.target.substringAfter('?', "")) ?: emptyList()
    val value = { name: String -> query.firstOrNull { it.first == name }?.second ?: "" }
    val to = value("to")
    if (request.method != "GET" || !same(value("key"), relay.secret) || !to.startsWith("/") || to.startsWith("//") || to.contains('\\')) {
      return respond(403, "Forbidden")
    }
    // In strict mode, even with the launch secret, only this process may enter.
    if (checkOurs != null && relay.admission.mode == Admission.Mode.STRICT) {
      if (!relay.admission.stranger(checkOurs.invoke(), isReturn = false)) return close()
    }
    // As a URL may hold it, so nothing in it can end the header and start another.
    val target = Query.encode(to, "!$&'()*+,-./:;=?@_~#%")
    respond(302, "Found", headers = listOf(
      HttpHead.Header("Location", target),
      HttpHead.Header("Set-Cookie", "${Relay.COOKIE}=${relay.secret}; Path=/; HttpOnly; SameSite=Lax"),
    ))
  }

  // ── To Murmur and back ────────────────────────────────────────────────────

  private val local: String get() = "http://${(request["Host"] ?: "").lowercase()}"

  /** The page's cookies for Murmur: all but the one that's for the relay. Null when there are none. */
  private val cookies: String?
    get() = Cookies.header(Cookies.pairs(request["Cookie"]).filter { it.first != Relay.COOKIE }).ifEmpty { null }

  /** The request as Murmur should get it, naming the address it knows itself by (Anywhere.kt). */
  private fun addressed(upstream: Upstream, upgrade: Boolean): HttpHead {
    val outgoing = request.copy()
    outgoing.set("Host", upstream.authority)
    if (strangerReturn) {
      // Unauthenticated OAuth/SSO returns from another browser carry no credentials or origin claims upstream.
      outgoing.remove("Cookie")
      outgoing.remove("Origin")
      outgoing.remove("Referer")
      outgoing.remove("X-Murmur-Hermes")
    } else {
      // Murmur checks that a request comes from its own page (server/http.ts): it does.
      val origin = outgoing["Origin"]
      if (origin != null && origin.lowercase() == local) outgoing.set("Origin", upstream.origin)
      val referer = outgoing["Referer"]
      if (referer != null && referer.regionMatches(0, local, 0, local.length, ignoreCase = true) && (referer.length == local.length || referer[local.length] in "/?#")) {
        outgoing.set("Referer", upstream.origin + referer.substring(local.length))
      }
      val cookies = cookies
      if (cookies == null) outgoing.remove("Cookie") else outgoing.set("Cookie", cookies)
    }
    // One request to a stream: where each answer ends is then never in doubt.
    if (!upgrade) {
      outgoing.set("Connection", "close")
      outgoing.remove("Upgrade")
    }
    outgoing.remove("Keep-Alive")
    outgoing.remove("Proxy-Connection")
    return outgoing
  }

  private fun proxy(server: Server) {
    setTimeout(0)
    val page = isPage
    val keptPage = if (page) relay.kept?.page else null
    val upgrade = request.lists("Connection", "upgrade")

    val since = relay.lastAnswer
    if (page) relay.noteAsked(server.id, cookies)
    val away = { _: DialError ->
      if (claim()) {
        relay.noteFailed(server.id, since)
        // Why, for the app's own page to say when it stands in here.
        if (page && keptPage == null) relay.noteReach(server.id, Relay.Reach.UNREACHABLE)
        when {
          keptPage != null -> serve(keptPage, kept = true, claimed = true)
          // As a browser sees a server that's away: no answer at all.
          !page -> close()
          else -> shellPage(claimed = true)
        }
      }
    }
    if (relay.hopeless && keptPage != null) return away(DialError.UNREACHABLE)
    val dial = relay.dial(server) ?: return away(DialError.UNREACHABLE)
    if ((relay.justFailed || relay.hopeless) && !page) return close()
    if (keptPage != null) patience = relay.after(relay.patienceMs) { away(DialError.UNREACHABLE) }

    val dialed = try {
      reach(dial) ?: return
    } catch (e: DialException) {
      return away(e.error)
    }
    val wire = dialed.wire
    val sent = wire.write(addressed(dialed.upstream, upgrade).serialized + pending)
    val sentBodyBytes = pending.size.toLong()
    pending = EMPTY
    if (!sent) return away(DialError.UNREACHABLE)
    val chunked = request["Transfer-Encoding"] != null
    val contentLength = request["Content-Length"]?.trimSpaces()?.toLongOrNull() ?: 0L
    if (!headOnly && (upgrade || chunked || contentLength > sentBodyBytes)) {
      try {
        relay.pool.execute { pumpUp(wire, upgrade) }
      } catch (_: RejectedExecutionException) {
        return close()
      }
    }
    readAnswer(server, wire, page, keptPage, dialed.upstream, away)
  }

  /**
   * A sign-in coming back. The person's browser asks for it once and shows them whatever becomes of that, so it isn't let
   * go when Murmur can't be reached, as the page's own requests are: the app was off the screen until now, and what
   * connection it had may be gone, or go as the app comes back. It's passed on as soon as there is one that holds, within
   * `Relay.returnPatienceMs`. (Murmur may get it twice that way. Hermes takes the first.)
   */
  private fun bringBack(server: Server) {
    val until = now() + Relay.returnPatienceMs
    while (true) {
      try {
        val dialed = relay.dial(server)?.let { reach(it) ?: return }
        if (dialed != null && dialed.wire.write(addressed(dialed.upstream, upgrade = false).serialized)) {
          var away = false
          readAnswer(server, dialed.wire, page = false, keptPage = null, dialed.upstream) { away = true }
          if (!away) return
        }
        dialed?.wire?.cancel()
      } catch (_: DialException) {
        // Not yet.
      }
      if (now() >= until) return close()
      Thread.sleep(RETURN_PAUSE_MS)
    }
  }

  /** Opens a stream to Murmur, which `close` lets go of. Null when this was answered or let go meanwhile. Throws when Murmur can't be reached. */
  private fun reach(dial: Dialer): Dialed? {
    val proceed = synchronized(lock) {
      if (answered || over) false
      else {
        dialingThread = Thread.currentThread()
        true
      }
    }
    if (!proceed) return null
    val dialed = try {
      dial.dial(Dial.PATIENCE_MS)
    } finally {
      synchronized(lock) { dialingThread = null }
      Thread.interrupted()
    }
    val taken = synchronized(lock) {
      if (answered || over) {
        false
      } else {
        up = dialed.wire
        true
      }
    }
    if (!taken) dialed.wire.cancel()
    return dialed.takeIf { taken }
  }

  /** The request's body, and after an upgrade whatever the page says: on to Murmur as it comes. On a thread of its own. */
  private fun pumpUp(up: Wire, upgrade: Boolean) {
    while (true) {
      val data = down.read()
      if (isOver) return
      if (data.isEmpty()) {
        // After an upgrade, either side closing ends the tunnel; on a normal HTTP request, TCP half-close only ends the request body.
        if (upgrade) close() else up.finishWrite()
        return
      }
      if (!up.write(data)) return close()
    }
  }

  private fun readAnswer(server: Server, up: Wire, page: Boolean, keptPage: KeptStore.Item?, upstream: Upstream, away: (DialError) -> Unit) {
    val buffer = ByteArrayOutputStream()
    var ended = false
    while (true) {
      when (val parsed = HttpHead.parse(buffer.toByteArray())) {
        HttpHead.Parsed.Incomplete -> {
          if (ended) return away(DialError.UNREACHABLE)
          val data = up.read()
          if (synchronized(lock) { answered || over }) return
          ended = data.isEmpty()
          if (data.isNotEmpty()) buffer.write(data)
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
          if (head.status == 101 || head.status >= 200) relay.answered(server.id)
          if (request.method == "POST" && head.status in 200..299 &&
            (path == "/murmur/login" || path == "/murmur/logout")) {
            relay.onSessionChange?.invoke(server.id)
          }
          // Something in front of Murmur saying it's away isn't Murmur (sw.js).
          if (keptPage != null && head.status in listOf(502, 503, 504)) {
            if (claim()) serve(keptPage, kept = true, claimed = true)
            return
          }
          // "Early hints" and the like: passed on, and the real answer follows. Serialized by `writeLock` (never `lock`,
          // so `close()` can cancel the socket without blocking on a stalled write).
          if (head.status in 100 until 200 && head.status != 101) {
            val passed = synchronized(writeLock) {
              if (synchronized(lock) { answered || over }) false else down.write(head.serialized)
            }
            if (!passed) return
            buffer.reset()
            if (parsed.rest.isNotEmpty()) buffer.write(parsed.rest)
            continue
          }
          if (!claim()) return
          if (page && head.status in 200 until 400) {
            // The two have grown apart: the app's own page says which to update, in Murmur's place (kept or not: a kept
            // app would only fail in ways nobody could explain).
            val apart = relay.apart(head)
            if (apart != null) {
              relay.noteReach(server.id, apart)
              up.cancel()
              return shellPage(claimed = true)
            }
          }
          // Sent on to another port of this device, the page would take the relay's cookie there (Loopback). (Murmur's own
          // address is the local one to the page, whatever it is: that's rewritten below.)
          val pointed = head["Location"]?.takeIf { !isUpstreams(it, upstream) }?.let { raw ->
            val cleaned = raw.trim { c -> c.code <= 0x20 }.filterNot { c -> c == '\t' || c == '\r' || c == '\n' }.replace('\\', '/')
            if (cleaned.startsWith("//")) "http:$cleaned" else cleaned
          }
          if (pointed != null && Loopback.isOther(pointed, relay.origin)) {
            up.cancel()
            return respond(403, "Forbidden", claimed = true)
          }
          if (page && head.status in 200 until 400) relay.noteReach(server.id, null)
          val tracker = if (head.status == 101) null else BodyTracker(BodyFraming.response(head, request.method))
          val wroteHead = synchronized(writeLock) { down.write(rewritten(head, upstream, stripCookies = strangerReturn)) }
          if (!wroteHead) return close()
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
      if (tracker?.malformed == true) return close()
      val last = ended || tracker?.finished == true
      if (data.isNotEmpty() && !down.write(data)) return close()
      if (isOver) return
      if (last) return end()
      data = up.read()
      ended = data.isEmpty()
    }
  }

  /** The answer's head, as the page at its local address should see it. */
  private fun rewritten(head: HttpHead, upstream: Upstream, stripCookies: Boolean = false): ByteArray {
    val out = head.copy()
    out.remove("Set-Cookie")
    if (!stripCookies) {
      for (line in head.all("Set-Cookie")) {
        val cookie = Cookies.parse(line) ?: continue
        // Never allow upstream to overwrite or clear the relay's own admission cookie.
        if (cookie.name.equals(Relay.COOKIE, ignoreCase = true)) continue
        // Only a secure page may hold these, and the page here is plain http on this device. Murmur sets none; one from
        // something else on the way is nothing the page could use.
        val lowerName = cookie.name.lowercase()
        if (lowerName.startsWith("__host-") || lowerName.startsWith("__secure-")) continue
        // The cookie is for the address the page is at, which isn't Murmur's own name and isn't https.
        val attributes = cookie.attributes.filter { attr ->
          val attrName = attr.substringBefore('=').trimSpaces().lowercase()
          attrName != "domain" && attrName != "secure" && attrName != "partitioned"
        }
        out.headers.add(HttpHead.Header("Set-Cookie", (listOf("${cookie.name}=${cookie.value}") + attributes).joinToString("; ")))
      }
    }
    // A redirect to Murmur's own address stays on the local one. Any other goes where it says.
    val location = head["Location"]
    if (location != null && isUpstreams(location, upstream)) out.set("Location", local + location.substring(upstream.origin.length))
    if (head.status != 101) {
      out.set("Connection", "close")
      out.remove("Keep-Alive")
    }
    // Promises about Murmur's own address that mean nothing at this one, and internal relay timing markers.
    out.remove("Strict-Transport-Security")
    out.remove("Alt-Svc")
    if (out.all("Server-Timing") != listOf("murmur-in")) out.remove("Server-Timing")
    return out.serialized
  }

  internal companion object {
    /** Between one try to pass a sign-in on and the next. */
    private const val RETURN_PAUSE_MS = 250L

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
