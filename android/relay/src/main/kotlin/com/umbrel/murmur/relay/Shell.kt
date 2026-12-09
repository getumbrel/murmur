// The app's own page, and the little it asks of the relay.
//
// Before a Murmur is chosen, and when the chosen one can't be reached with
// nothing kept, there is no Murmur to show. The page that stands in is built
// from the web app's own parts (src/features/native/, `npm run android:shell`),
// bundled with the app and served here under /__app/. It finds a Murmur, or
// takes an address, through these calls:
//
//   GET  /__app/api/state    → {app, server, reach}: reach is why the page is here in Murmur's place
//                              ("unreachable", "local-network-denied", "identity-changed"), or null
//   POST /__app/api/find     → {found, denied}: Murmurs on this network
//   POST /__app/api/probe    {address} → {found} or 422 {error}
//   POST /__app/api/connect  {origin}  → {ok} or 422 {error}: this device's Murmur from now on
//   POST /__app/api/forget   → {ok}
//
// Any other /__app/api/<name> is the app's to answer, if it wants it (`Relay.own`).
//
// A page opened at /__app/ asks to change which Murmur this device opens;
// the page at any other address is Murmur's, or this one standing in for it.
// The twin of ios/MurmurKit/Sources/MurmurKit/Shell.swift.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import kotlinx.serialization.json.putJsonObject
import java.io.File
import java.io.IOException
import java.io.OutputStream

/** The app's own built page (index.html and its assets), wherever the app keeps it. */
public fun interface ShellFiles {
  /**
   * The file at that path ("/index.html", "/assets/app-1.js"), or null when there's none. The relay has already
   * percent-decoded the path and refused any with a ".." in it.
   */
  public fun open(path: String): ByteArray?
}

/** The app's own page in a folder, as on a computer. Nothing outside the folder is ever read, by any path. */
public class DirectoryShell(root: File) : ShellFiles {
  private val root: File = root.canonicalFile

  override fun open(path: String): ByteArray? {
    val file = try {
      File(root, path.trimStart('/')).canonicalFile
    } catch (_: IOException) {
      return null
    }
    if (!file.path.startsWith(root.path + File.separator) || !file.isFile) return null
    return try {
      file.readBytes()
    } catch (_: IOException) {
      null
    }
  }
}

/**
 * One of the app's own calls under /__app/api/ that the relay doesn't answer itself, handed to `Relay.own`.
 * It's answered once, with `respond`, before `own` returns.
 */
public class Call internal constructor(
  private val exchange: Exchange,
  public val method: String,
  /** What follows /__app/api/, percent-decoded. It may hold slashes. */
  public val name: String,
  /** The target's query, each part percent-decoded, in order. */
  public val query: List<Pair<String, String>>,
) {
  /** The first header of that name. */
  public fun header(name: String): String? = exchange.request[name]

  /**
   * The request's body, by its Content-Length, written into `into` as it arrives. False when it's longer than `limit`
   * (and 413 has been answered), or has no length or ends early (and 400 has been answered).
   */
  public fun body(limit: Long, into: OutputStream): Boolean = exchange.stream(limit, into)

  public fun respond(json: JsonElement, status: Int = 200) {
    exchange.respond(json, status)
  }

  public fun respond(status: Int, reason: String) {
    exchange.respond(status, reason)
  }
}

private val TYPES = mapOf(
  "html" to "text/html; charset=utf-8", "js" to "text/javascript; charset=utf-8", "css" to "text/css; charset=utf-8",
  "svg" to "image/svg+xml", "png" to "image/png", "webp" to "image/webp", "woff2" to "font/woff2", "json" to "application/json",
)

private const val API = "/__app/api/"

internal fun Exchange.shell() {
  val path = request.path
  if (path.startsWith(API)) return call(path.substring(API.length))
  if (request.method != "GET" && request.method != "HEAD") return respond(405, "Method Not Allowed")
  val rest = path.substring("/__app".length)
  // One of the page's own files, or the page itself for anything else.
  if (rest.startsWith("/assets/") || lastSegment(rest).contains('.')) {
    val file = shellFile(rest) ?: return respond(404, "Not Found")
    val cache = if (rest.startsWith("/assets/")) "public, max-age=31536000, immutable" else "no-cache"
    return respond(200, "OK", file.type, listOf(HttpHead.Header("Cache-Control", cache)), file.data)
  }
  shellPage()
}

/**
 * The app's own page, at whatever address was asked for.
 * @param claimed The turn to answer was taken already, by whoever is calling.
 */
internal fun Exchange.shellPage(claimed: Boolean = false) {
  val page = shellFile("/index.html")
    ?: return respond(503, "Service Unavailable", body = "Murmur’s own page hasn’t been built yet: npm run android:shell".toByteArray(), claimed = claimed)
  respond(200, "OK", page.type, listOf(HttpHead.Header("Content-Security-Policy", "frame-ancestors 'none'")), page.data, claimed)
}

/** The last part of a path that has something in it. */
internal fun lastSegment(path: String): String = path.split('/').lastOrNull { it.isNotEmpty() } ?: ""

private fun Exchange.shellFile(path: String): KeptStore.Item? {
  val shell = relay.shell ?: return null
  val decoded = Query.decode(path) ?: return null
  // Nothing above the page's own folder, however it's spelled.
  if (decoded.split('/', '\\').any { it == ".." } || decoded.contains('\u0000')) return null
  val data = try {
    shell.open(decoded)
  } catch (_: Exception) {
    null
  } ?: return null
  val extension = lastSegment(decoded).substringAfterLast('.', "").lowercase()
  return KeptStore.Item(TYPES[extension] ?: "application/octet-stream", data)
}

// ── The API ───────────────────────────────────────────────────────────────

private fun json(found: Found): JsonObject = buildJsonObject {
  put("origin", found.origin)
  put("host", found.host)
  put("where", found.where.raw)
  put("signIn", found.signIn)
}

private fun error(result: Probe.Result?): String = when (result) {
  null -> "invalid"
  Probe.Result.Hermes -> "hermes"
  Probe.Result.Other -> "not-murmur"
  Probe.Result.Denied -> "local-network-denied"
  Probe.Result.Unreachable, is Probe.Result.Murmur -> "unreachable"
}

private fun field(body: ByteArray, name: String): String {
  val value = runCatching { (Json.parseToJsonElement(body.decodeToString()) as? JsonObject)?.get(name) as? JsonPrimitive }.getOrNull()
  return if (value != null && value.isString) value.content else ""
}

private fun Exchange.call(name: String) {
  val relay = relay
  when (request.method to name) {
    "GET" to "state" -> {
      val server = relay.server
      respond(buildJsonObject {
        putJsonObject("app") {
          put("platform", relay.app.platform)
          put("device", relay.app.device)
          put("version", relay.app.version)
        }
        if (server == null) {
          put("server", JsonNull)
        } else {
          // (`anywhere`: it can be reached away from home too, and the page may say so.)
          putJsonObject("server") {
            put("origin", server.upstream.origin)
            put("host", server.host)
            put("where", server.where.raw)
            put("anywhere", server.remote != null && relay.carrier != null)
          }
        }
        put("reach", relay.reach?.raw?.let { JsonPrimitive(it) } ?: JsonNull)
      })
    }

    "POST" to "find" -> {
      val result = Discovery.find()
      respond(buildJsonObject {
        putJsonArray("found") { for (found in result.found) add(json(found)) }
        put("denied", result.denied)
      })
    }

    "POST" to "probe" -> {
      val body = readBody() ?: return
      val address = field(body, "address")
      // A code from a Murmur's Settings (Anywhere › Add a phone) instead of an address: it's shown to that Murmur, once.
      val code = Code.parse(address)
      if (code != null) {
        return when (val result = relay.introduce(code)) {
          is Introduced.Led -> respond(buildJsonObject { put("found", json(result.found)) })
          is Introduced.Failed -> respond(buildJsonObject { put("error", result.error.raw) }, 422)
        }
      }
      val result = Probe.look(address)
      if (result is Probe.Result.Murmur) return respond(buildJsonObject { put("found", json(result.found)) })
      respond(buildJsonObject { put("error", error(result)) }, 422)
    }

    "POST" to "connect" -> {
      val body = readBody() ?: return
      val upstream = Upstream.parse(field(body, "origin")) ?: return respond(buildJsonObject { put("error", "invalid") }, 422)
      // One a code just led to has already let this device in: there's nothing more to ask it.
      val introduced = relay.takeIntroduced(upstream.origin)
      if (introduced != null) {
        relay.connect(introduced)
        return respond(buildJsonObject { put("ok", true) })
      }
      // Looked at again, so what's saved is what answers now.
      val result = Probe.look(upstream)
      if (result !is Probe.Result.Murmur) return respond(buildJsonObject { put("error", error(result)) }, 422)
      relay.connect(result.found)
      respond(buildJsonObject { put("ok", true) })
    }

    "POST" to "forget" -> {
      relay.forget()
      respond(buildJsonObject { put("ok", true) })
    }

    else -> {
      val own = relay.own
      val decoded = Query.decode(name)
      if (own != null && decoded != null) {
        val call = Call(this, request.method, decoded, Query.parse(request.target.substringAfter('?', "")) ?: emptyList())
        val taken = try {
          own(call)
        } catch (_: Exception) {
          respond(500, "Internal Server Error")
          true
        }
        if (taken) return
      }
      respond(404, "Not Found")
    }
  }
}
