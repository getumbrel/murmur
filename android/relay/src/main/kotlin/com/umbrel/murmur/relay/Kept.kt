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
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.concurrent.ExecutorService
import java.util.concurrent.Future

/** What a build of the web app is made of, as its service worker lists it (`const SHELL = {…}` in sw.js, written by vite.config.ts). */
internal data class Build(val version: String, val files: List<String>) {
  companion object {
    /** Reads it out of the worker's source. Null for a server from before the app was kept, or a development build. */
    fun read(worker: String): Build? {
      val start = worker.indexOf("const SHELL = {")
      if (start < 0) return null
      val from = start + "const SHELL = ".length
      val line = worker.substring(from).takeWhile { it != '\n' && it != '\r' }
      val json = runCatching { Json.parseToJsonElement(line) as? JsonObject }.getOrNull() ?: return null
      val version = (json["version"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: return null
      val files = (json["files"] as? JsonArray)?.map { (it as? JsonPrimitive)?.takeIf { p -> p.isString }?.content ?: return null } ?: return null
      if (version.isEmpty() || !version.all { it.isLetter() || it.isNumber() || it == '-' || it == '_' }) return null
      if (!files.all { it.startsWith("/") && !it.contains("..") }) return null
      return Build(version, files)
    }

    private fun Char.isNumber(): Boolean = Character.getType(this).toByte().let {
      it == Character.DECIMAL_DIGIT_NUMBER || it == Character.LETTER_NUMBER || it == Character.OTHER_NUMBER
    }
  }
}

/** Where the relay's own files go: written whole and swapped in, so a file is never seen half written. */
internal object Storage {
  /**
   * Writes a file whole: beside it first, then moved into its place. Only this app may read it. (An Android app's own
   * folder is private to it already, and encrypted until the phone is first unlocked; this narrows it on file systems
   * that say who may read what.)
   */
  fun write(file: File, bytes: ByteArray) {
    val folder = file.absoluteFile.parentFile
    val temporary = File.createTempFile(".${file.name}.", ".part", folder)
    try {
      temporary.writeBytes(bytes)
      ownerOnly(temporary)
      Files.move(temporary.toPath(), file.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING)
    } catch (e: IOException) {
      temporary.delete()
      throw e
    }
  }

  fun ownerOnly(file: File) {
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

  /** The files of a build still to fetch. */
  fun missing(build: Build): List<String> = build.files.filter { !place(it, build.version).exists() }

  fun store(path: String, data: ByteArray, version: String) {
    folder(version).mkdirs()
    Storage.write(place(path, version), data)
  }

  /** Makes a build the kept one, once all of it is here (its page last), and lets earlier builds go. */
  fun finish(build: Build, types: Map<String, String>) {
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
  }

  /**
   * Remembers the types of what's stored so far, for a build that's interrupted before it's whole. Added to what earlier
   * tries remembered: the next try fetches only what's missing, and knows only those types.
   */
  fun note(types: Map<String, String>, version: String) {
    if (!folder(version).isDirectory) return
    try {
      Storage.write(File(folder(version), "types.json"), json(typesJson(noted(version) + types)))
    } catch (_: IOException) {
      // Not remembered: those files are fetched again next time.
    }
  }

  private fun noted(version: String): Map<String, String> = read(File(folder(version), "types.json"))?.let { strings(it) } ?: emptyMap()

  fun forget() {
    root.deleteRecursively()
    manifest = null
  }

  companion object {
    const val PAGE = "/index.html"

    private fun sha256(path: String): String = MessageDigest.getInstance("SHA-256").digest(path.toByteArray(Charsets.UTF_8)).hex()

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
  private var running = false
  private var lookedAt: Long? = null

  /** Looks at what build the Murmur is serving and keeps it, unless it's kept already. Waits until it's done. */
  fun keep(dial: Dialer, cookies: String?, store: KeptStore) {
    synchronized(this) {
      if (running || !longerThan(lookedAt, pauseMs)) return
      running = true
      lookedAt = System.nanoTime()
    }
    try {
      run(dial, cookies, store)
    } finally {
      synchronized(this) { running = false }
    }
  }

  private fun ask(dial: Dialer, path: String, cookies: String?, timeoutMs: Long = 8_000): Answer? = try {
    Ask.send(dial, "GET", path, cookies = cookies, timeoutMs = timeoutMs)
  } catch (_: DialException) {
    null
  }

  private fun run(dial: Dialer, cookies: String?, store: KeptStore) {
    val worker = ask(dial, "/sw.js", cookies) ?: return
    if (worker.status != 200) return
    val build = Build.read(worker.body.decodeToString()) ?: return
    if (store.version == build.version) return

    val types = LinkedHashMap<String, String>()
    val missing = store.missing(build)
    // A few at a time: a phone on a slow connection shouldn't be asked for 150 files at once.
    for (batch in missing.chunked(6)) {
      val asked: List<Pair<String, Future<Answer?>>> = batch.map { path -> path to pool.submit<Answer?> { ask(dial, path, cookies, 30_000) } }
      for ((path, future) in asked) {
        val answer = runCatching { future.get() }.getOrNull()
        val type = answer?.head?.get("Content-Type")
        // Whatever stops it (the connection dropping, a sign-in page answering in a file's place) leaves it for next time.
        if (answer == null || !theApps(answer, path.endsWith(".html")) || (type ?: "").lowercase().contains("text/html") && !path.endsWith(".html")) {
          store.note(types, build.version)
          return
        }
        types[path] = type ?: "application/octet-stream"
        try {
          store.store(path, answer.body, build.version)
        } catch (_: IOException) {
          return
        }
      }
      store.note(types, build.version)
    }
    val page = ask(dial, KeptStore.PAGE, cookies) ?: return
    if (!theApps(page, true)) return
    types[KeptStore.PAGE] = page.head["Content-Type"] ?: "text/html; charset=utf-8"
    try {
      store.store(KeptStore.PAGE, page.body, build.version)
      store.finish(build, types)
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
