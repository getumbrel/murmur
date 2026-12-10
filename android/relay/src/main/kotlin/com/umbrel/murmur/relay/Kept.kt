// The app, kept on the device, so Murmur opens when its server can't be
// reached: with no connection, or while its computer restarts. It's what Murmur's
// service worker does in a browser (public/sw.js), done here in the relay so
// it holds whatever becomes of a worker in the app's web view. Only the app
// itself is kept, never anything of anyone's; what it shows then is what the
// page kept (src/state/kept.ts).
//
// A build is kept whole or not at all: every file first, the page last, so a
// kept page always has all it needs. The newest whole build is the one used.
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
      if (!PATH_REGEX.matches(path) || path.contains("..")) return false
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
    if (version != null && types != null) Manifest(version, types) else null
  }

  /** The build kept whole, if there is one. */
  val version: String? get() = manifest?.version

  private fun folder(version: String): File = File(root, version)

  private fun place(path: String, version: String): File = File(folder(version), sha256(path))

  /** Whether a path is one of the kept build's own files (the page aside). */
  fun has(path: String): Boolean = path != PAGE && manifest?.types?.containsKey(path) == true

  fun file(path: String): Item? {
    val manifest = manifest ?: return null
    val type = manifest.types[path] ?: return null
    val data = try {
      place(path, manifest.version).readBytes()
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
      if (known[path] == null) return@filter true
      val target = place(path, build.version)
      if (!target.exists()) return@filter true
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

  /** Makes a build the kept one, once all of it is here (its page last), and lets earlier builds go. */
  fun finish(build: Build, types: Map<String, String>): Boolean = synchronized(writeLock) {
    if (forgotten.get()) return false
    // Files stored on an earlier, interrupted try keep the type they came with then.
    val known = noted(build.version) + types
    val next = Manifest(build.version, known)
    Storage.write(File(root, "current.json"), json(buildJsonObject {
      put("version", build.version)
      put("types", typesJson(known))
    }))
    manifest = next
    for (name in root.list() ?: emptyArray()) {
      if (name != build.version && name != "current.json") File(root, name).deleteRecursively()
    }
    true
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

/** Fetches a build's files from its Murmur into the store, a few at a time. */
internal class Keeper(private val pool: ExecutorService) {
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

  private fun ask(dial: Dialer, path: String, cookies: String?, timeoutMs: Long = 8_000): Answer? = try {
    Ask.send(dial, "GET", path, cookies = cookies, timeoutMs = timeoutMs)
  } catch (_: DialException) {
    null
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
    if (store.isForgotten || store.version == build.version) return

    val types = LinkedHashMap<String, String>()
    val missing = store.missing(build)
    var totalBytes = store.storedSize(build, missing.toSet())
    if (totalBytes > Build.MAX_TOTAL_BYTES) return
    // A few at a time: a phone on a slow connection shouldn't be asked for 150 files at once.
    for (batch in missing.chunked(6)) {
      if (store.isForgotten) return
      val asked = ArrayList<Pair<String, Future<Answer?>>>(batch.size)
      try {
        for (path in batch) {
          asked.add(path to pool.submit<Answer?> { ask(dial, path, cookies, 30_000) })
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
        val answer = runCatching { future.get() }.getOrNull()
        val type = answer?.head?.get("Content-Type")
        val expectedHash = build.hashes[path]
        val hashOk = expectedHash == null || (answer != null && KeptStore.sha256(answer.body) == expectedHash)
        val sizeOk = answer != null && totalBytes + answer.body.size <= Build.MAX_TOTAL_BYTES
        // Whatever stops it (the connection dropping, a digest mismatch, a sign-in page answering in a file's place) leaves it for next time.
        if (answer == null || !theApps(answer, path.endsWith(".html")) || (type ?: "").lowercase().contains("text/html") && !path.endsWith(".html") || !hashOk || !sizeOk) {
          failed = true
          continue
        }
        totalBytes += answer.body.size
        types[path] = type ?: "application/octet-stream"
        try {
          if (!store.store(path, answer.body, build.version)) {
            failed = true
            continue
          }
        } catch (_: IOException) {
          failed = true
          continue
        }
      }
      store.note(types, build.version)
      if (failed || store.isForgotten) return
    }
    if (store.isForgotten) return
    val page = ask(dial, KeptStore.PAGE, cookies) ?: return
    if (!theApps(page, true) || totalBytes + page.body.size > Build.MAX_TOTAL_BYTES) return
    val pageHash = build.hashes[KeptStore.PAGE]
    if (pageHash != null && KeptStore.sha256(page.body) != pageHash) return
    types[KeptStore.PAGE] = page.head["Content-Type"] ?: "text/html; charset=utf-8"
    try {
      if (store.store(KeptStore.PAGE, page.body, build.version)) {
        store.finish(build, types)
      }
    } catch (_: IOException) {
    }
  }

  companion object {
    /** A page just opened asks once; the next few don't ask again. */
    @Volatile
    var pauseMs: Long = 30_000

    /** Murmur's own answer, not a sign-in page it was sent to or an error (sw.js's `theApps`). */
    private fun theApps(answer: Answer, html: Boolean): Boolean {
      if (answer.status != 200) return false
      return !html || (answer.head["Content-Type"] ?: "").lowercase().contains("text/html")
    }
  }
}

/** Whether more than `ms` has gone by since `at` (a `System.nanoTime()`), or there was no `at` at all. */
internal fun longerThan(at: Long?, ms: Long): Boolean = at == null || System.nanoTime() - at > ms * 1_000_000
