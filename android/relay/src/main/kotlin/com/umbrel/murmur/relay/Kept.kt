// The app, kept on the device, so Murmur opens when its server can't be
// reached: with no connection, or while its computer restarts. It's what Murmur's
// service worker does in a browser (public/sw.js), done here in the relay so
// it holds whatever becomes of a worker in the app's web view. Only the app
// itself is kept, never anything of anyone's; what it shows then is what the
// page kept (src/state/kept.ts).
//
// A build is kept whole or not at all: every file first, the page last, so a
// kept page always has all it needs. The newest whole build is the one used.
// The one before it stays until the next page opens, since the page on screen
// may be from it, with parts it hasn't asked for yet.
//
// On disk, in one Murmur's folder (`kept/<Server.id>/`):
//
//   current.json        {"version": "<build>", "types": {"<path>": "<content type>", …}}: the build kept whole
//   <build>/<sha256>    each file, named by the lowercase hex SHA-256 of its path ("/assets/app-1.js")
//   <build>/types.json  {"<path>": "<content type>", …}: what a build still being fetched has so far
//
// The twin of ios/MurmurKit/Sources/MurmurKit/Kept.swift.

package com.umbrel.murmur.relay

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.nio.file.AtomicMoveNotSupportedException
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.GZIPInputStream

/** What a build of the web app is made of, from `/murmur/shell.json` (with per-file SHA-256) or `const SHELL = {…}` in sw.js. */
internal data class Build(
  val version: String,
  val files: List<String>,
  /** Expected lowercase hex SHA-256 per path (including `/index.html` when present), from `/murmur/shell.json`. */
  val hashes: Map<String, String> = emptyMap(),
) {
  companion object {
    const val MAX_FILES: Int = 500
    const val MAX_TOTAL_BYTES: Long = 100L * 1024 * 1024
    private const val MAX_VERSION = 128
    private val PATH_REGEX = Regex("^/[A-Za-z0-9._/@~+-]+$")
    private val SHA256_REGEX = Regex("^[0-9a-fA-F]{64}$")

    /** Reads `/murmur/shell.json` (`{ version, files: [{ path, sha256 }] }`). Null if invalid. */
    fun readManifest(text: String): Build? {
      val json = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull() ?: return null
      val version = (json["version"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
      if (!validVersion(version)) return null
      val entries = json["files"] as? JsonArray ?: return null
      if (entries.size > MAX_FILES) return null
      val files = ArrayList<String>(entries.size)
      val hashes = LinkedHashMap<String, String>(entries.size)
      for (entry in entries) {
        val obj = entry as? JsonObject ?: return null
        val path = (obj["path"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        val sha256 = (obj["sha256"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
        if (!validPath(path) || !SHA256_REGEX.matches(sha256)) return null
        if (hashes.put(path, sha256.lowercase()) != null) return null
        if (path != KeptStore.PAGE) files.add(path)
      }
      return Build(version, files, hashes)
    }

    /** Reads it out of the worker's source. Null for a server from before the app was kept, or a development build. */
    fun read(worker: String): Build? {
      val start = worker.indexOf("const SHELL = {")
      if (start < 0) return null
      val from = start + "const SHELL = ".length
      val line = worker.substring(from).takeWhile { it != '\n' && it != '\r' }
      val json = runCatching { Json.parseToJsonElement(line) as? JsonObject }.getOrNull() ?: return null
      val version = (json["version"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
      val files = (json["files"] as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null } ?: return null
      if (!validVersion(version)) return null
      if (files.size > MAX_FILES || !files.all(::validPath)) return null
      return Build(version, files)
    }

    internal fun validVersion(version: String): Boolean =
      version.isNotEmpty() && version.length <= MAX_VERSION && version.all { it in 'a'..'z' || it in 'A'..'Z' || it in '0'..'9' || it == '-' || it == '_' }

    internal fun validPath(path: String): Boolean {
      if (!PATH_REGEX.matches(path) || path.startsWith("//") || path.startsWith("/./") || path.contains("..")) return false
      val lower = path.lowercase()
      for (prefix in listOf("/murmur", "/hermes", "/__app")) {
        if (lower == prefix || lower.startsWith("$prefix/")) return false
      }
      return true
    }
  }
}

/** Where the relay's own files go: written whole and swapped in, so a file is never seen half written. */
public object Storage {
  /**
   * Writes a file whole: beside it first, then moved into its place. Only this app may read it. (An Android app's own
   * folder is private to it already, and encrypted until the phone is first unlocked; this narrows it on file systems
   * that say who may read what.)
   */
  public fun write(file: File, bytes: ByteArray) {
    val folder = file.absoluteFile.parentFile
    folder?.mkdirs()
    val temporary = File.createTempFile(".${file.name}.", ".part", folder)
    try {
      ownerOnly(temporary)
      temporary.writeBytes(bytes)
      try {
        Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
      } catch (_: AtomicMoveNotSupportedException) {
        Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.REPLACE_EXISTING)
      }
    } catch (e: IOException) {
      temporary.delete()
      throw e
    }
  }

  public fun ownerOnly(file: File) {
    file.setReadable(false, false)
    file.setReadable(true, true)
    file.setWritable(false, false)
    file.setWritable(true, true)
  }
}

/** The kept builds of one Murmur. Its files are each written whole, so threads may read while one keeps a build. */
internal class KeptStore(private val root: File) {
  /** A file, and what it is. */
  class Item(val type: String, val data: ByteArray)

  private class Manifest(val version: String, /** Each file's path, and its content type. */ val types: Map<String, String>)

  private val writeLock = Any()
  private val forgotten = AtomicBoolean(false)

  /** Stable key for per-store cooldown tracking. */
  val key: String get() = root.absolutePath

  val isForgotten: Boolean get() = forgotten.get()

  @Volatile
  private var manifest: Manifest? = read(File(root, "current.json"))?.let { json ->
    val version = (json["version"] as? JsonPrimitive)?.takeIf { it.isString }?.content
    val types = (json["types"] as? JsonObject)?.let { strings(it) }
    if (version != null && Build.validVersion(version) && types != null) Manifest(version, types) else null
  }

  /** The build this one took the place of, while a page from it may still be on screen. */
  @Volatile
  private var earlier: Manifest? = null

  /** The build kept whole, if there is one. */
  val version: String? get() = manifest?.version

  private fun folder(version: String): File = File(root, version)

  private fun place(path: String, version: String): File = File(folder(version), sha256(path))

  /** Whether a path is one of the kept build's own files (the page aside), or of the one before it. */
  fun has(path: String): Boolean = path != PAGE && listOfNotNull(manifest, earlier).any { path in it.types }

  fun file(path: String): Item? = listOfNotNull(manifest, earlier).firstNotNullOfOrNull { file(path, it) }

  private fun file(path: String, manifest: Manifest): Item? {
    val type = manifest.types[path] ?: return null
    val file = place(path, manifest.version)
    if (file.length() > Ask.LIMIT) return null
    val data = try {
      file.readBytes()
    } catch (_: IOException) {
      return null
    }
    return Item(type, data)
  }

  val page: Item? get() = file(PAGE)

  // ── Keeping a build ───────────────────────────────────────────────────────

  /** The files of a build still to fetch (or whose stored type/digest is missing or mismatched). */
  fun missing(build: Build): List<String> {
    val known = noted(build.version)
    return build.files.filter { path ->
      if (!validType(path, known[path] ?: return@filter true)) return@filter true
      val target = place(path, build.version)
      if (!target.isFile || target.length() > Ask.LIMIT) return@filter true
      val expected = build.hashes[path] ?: return@filter false
      runCatching { sha256(target.readBytes()) == expected }.getOrDefault(false).not()
    }
  }

  /** Total bytes already stored for files of `build` that are not missing. */
  fun storedSize(build: Build, missing: Set<String>): Long =
    build.files.filter { it !in missing }.sumOf { place(it, build.version).length() }

  fun store(path: String, data: ByteArray, version: String): Boolean = synchronized(writeLock) {
    if (forgotten.get()) return false
    folder(version).mkdirs()
    Storage.write(place(path, version), data)
    true
  }

  /** Makes a build the kept one, once all of it is here (its page last), and lets all but the one before it go. */
  fun finish(build: Build, types: Map<String, String>): Boolean = synchronized(writeLock) {
    if (forgotten.get()) return false
    // Files stored on an earlier, interrupted try keep the type they came with then.
    val paths = build.files.toSet()
    val known = noted(build.version).filterKeys { it in paths } + types
    val next = Manifest(build.version, known)
    Storage.write(File(root, "current.json"), json(buildJsonObject {
      put("version", build.version)
      put("types", typesJson(known))
    }))
    earlier = manifest
    manifest = next
    tidy()
    true
  }

  /** A page has opened since the kept build came in, so none is left from the one before it: that goes too. */
  fun settle() {
    synchronized(writeLock) {
      earlier = null
      tidy()
    }
  }

  private fun tidy() {
    val needed = setOf("current.json", manifest?.version, earlier?.version)
    for (name in root.list() ?: emptyArray()) {
      if (name !in needed) File(root, name).deleteRecursively()
    }
  }

  /**
   * Remembers the types of what's stored so far, for a build that's interrupted before it's whole. Added to what earlier
   * tries remembered: the next try fetches only what's missing, and knows only those types.
   */
  fun note(types: Map<String, String>, version: String) {
    synchronized(writeLock) {
      if (forgotten.get() || types.isEmpty() || !folder(version).isDirectory) return
      try {
        Storage.write(File(folder(version), "types.json"), json(typesJson(noted(version) + types)))
      } catch (_: IOException) {
        // Not remembered: those files are fetched again next time.
      }
    }
  }

  private fun noted(version: String): Map<String, String> = read(File(folder(version), "types.json"))?.let { strings(it) } ?: emptyMap()

  fun forget() {
    forgotten.set(true)
    synchronized(writeLock) {
      root.deleteRecursively()
      manifest = null
      earlier = null
    }
  }

  companion object {
    const val PAGE = "/index.html"

    internal fun sha256(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).hex()

    private fun sha256(path: String): String = sha256(path.toByteArray(Charsets.UTF_8))

    private fun read(file: File): JsonObject? =
      runCatching { Json.parseToJsonElement(file.readText()) as? JsonObject }.getOrNull()

    private fun strings(json: JsonObject): Map<String, String>? =
      json.mapValues { (_, value) -> (value as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null }

    private fun typesJson(types: Map<String, String>): JsonObject = buildJsonObject { for ((path, type) in types) put(path, type) }

    private fun json(value: JsonObject): ByteArray = value.toString().toByteArray(Charsets.UTF_8)
  }
}

/**
 * Fetches a build's files from its Murmur into the store, a few at a time.
 *
 * @param apart Whether an answer says this app and its Murmur have grown apart (`Relay.apart`): a page that says so isn't kept.
 */
internal class Keeper(private val pool: ExecutorService, private val apart: (HttpHead) -> Boolean = { false }) {
  private val running = HashSet<String>()
  private val lookedAt = HashMap<String, Long>()

  /** Clears per-store cooldown when a Murmur is forgotten. */
  fun forget(storeKey: String) {
    synchronized(this) { lookedAt.remove(storeKey) }
  }

  /** Looks at what build the Murmur is serving and keeps it, unless it's kept already. Waits until it's done. */
  fun keep(dial: Dialer, cookies: String?, store: KeptStore) {
    val key = store.key
    synchronized(this) {
      if (store.isForgotten || key in running || !longerThan(lookedAt[key], pauseMs)) return
      running.add(key)
      lookedAt[key] = System.nanoTime()
    }
    try {
      run(dial, cookies, store)
    } finally {
      synchronized(this) { running.remove(key) }
    }
  }

  private fun ask(dial: Dialer, path: String, cookies: String?, timeoutMs: Long = 8_000, gzip: Boolean = false): Answer? = try {
    Ask.send(dial, "GET", path, cookies = cookies, timeoutMs = timeoutMs, gzip = gzip)
  } catch (_: DialException) {
    null
  }

  private fun file(dial: Dialer, path: String, cookies: String?, store: KeptStore, build: Build): KeptStore.Item? {
    if (store.isForgotten) return null
    val expected = build.hashes[path]
    // Check the bytes themselves. A name can stay the same across builds, and a file on disk can have changed.
    if (expected != null) {
      val previous = store.file(path)
      if (previous != null && validType(path, previous.type) && KeptStore.sha256(previous.data) == expected) return previous
    }
    val gzip = path.substringAfterLast('.') in compressible
    val answer = ask(dial, path, cookies, if (path == KeptStore.PAGE) 8_000 else 30_000, gzip) ?: return null
    val type = answer.head["Content-Type"] ?: "application/octet-stream"
    if (answer.status != 200 || !validType(path, type) || apart(answer.head)) return null
    val data = when (answer.head.all("Content-Encoding").map { it.lowercase() }) {
      emptyList<String>(), listOf("identity") -> answer.body
      listOf("gzip") -> {
        if (!gzip) return null
        unpack(answer.body) ?: return null
      }
      else -> return null
    }
    if (expected != null && KeptStore.sha256(data) != expected) return null
    return KeptStore.Item(type, data)
  }

  private fun run(dial: Dialer, cookies: String?, store: KeptStore) {
    if (store.isForgotten) return
    val manifest = ask(dial, "/murmur/shell.json", cookies)
    val build = if (manifest != null && manifest.status == 200 && manifest.isJSON) {
      Build.readManifest(manifest.body.decodeToString()) ?: return
    } else {
      val worker = ask(dial, "/sw.js", cookies) ?: return
      if (worker.status != 200) return
      Build.read(worker.body.decodeToString()) ?: return
    }
    if (store.isForgotten) return
    if (store.version == build.version) return store.settle()

    val types = LinkedHashMap<String, String>()
    val missing = store.missing(build)
    var totalBytes = store.storedSize(build, missing.toSet())
    if (totalBytes > Build.MAX_TOTAL_BYTES) return
    // A few at a time: a phone on a slow connection shouldn't be asked for 150 files at once.
    for (batch in missing.chunked(6)) {
      if (store.isForgotten) return
      val asked = ArrayList<Pair<String, Future<KeptStore.Item?>>>(batch.size)
      try {
        for (path in batch) {
          asked.add(path to pool.submit<KeptStore.Item?> { file(dial, path, cookies, store, build) })
        }
      } catch (_: RejectedExecutionException) {
        asked.forEach { it.second.cancel(true) }
        store.note(types, build.version)
        return
      }
      var failed = false
      for ((path, future) in asked) {
        if (failed || store.isForgotten) {
          future.cancel(true)
          continue
        }
        val item = runCatching { future.get() }.getOrNull()
        if (item == null || totalBytes + item.data.size > Build.MAX_TOTAL_BYTES) {
          failed = true
          continue
        }
        try {
          if (!store.store(path, item.data, build.version)) {
            failed = true
            continue
          }
          totalBytes += item.data.size
          types[path] = item.type
        } catch (_: IOException) {
          failed = true
        }
      }
      store.note(types, build.version)
      if (failed || store.isForgotten) return
    }
    if (store.isForgotten) return
    val page = file(dial, KeptStore.PAGE, cookies, store, build) ?: return
    if (totalBytes + page.data.size > Build.MAX_TOTAL_BYTES) return
    types[KeptStore.PAGE] = page.type
    try {
      if (store.store(KeptStore.PAGE, page.data, build.version)) {
        store.finish(build, types)
      }
    } catch (_: IOException) {
    }
  }

  companion object {
    /** A page just opened asks once; the next few don't ask again. */
    @Volatile
    var pauseMs: Long = 30_000

    private val compressible = setOf("html", "js", "mjs", "css", "svg", "json", "webmanifest", "txt", "xml", "wasm")

    /** Ask bounds what arrived. Bound what goes on disk separately, even without a digest. */
    internal fun unpack(bytes: ByteArray, limit: Int = Ask.LIMIT): ByteArray? = try {
      GZIPInputStream(bytes.inputStream()).use { input ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(READ_SIZE)
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          if (n > limit - out.size()) return null
          out.write(buffer, 0, n)
        }
        out.toByteArray()
      }
    } catch (_: IOException) {
      null
    }
  }
}

private fun validType(path: String, type: String): Boolean =
  type.substringBefore(';').trim().equals("text/html", ignoreCase = true) == path.endsWith(".html")

/** Whether more than `ms` has gone by since `at` (a `System.nanoTime()`), or there was no `at` at all. */
internal fun longerThan(at: Long?, ms: Long): Boolean = at == null || System.nanoTime() - at > ms * 1_000_000
