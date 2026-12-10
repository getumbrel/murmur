// Files going in and out of the page: what it shares, what it saves, and
// what the person picks to send. A web view does none of these by itself,
// and a browser does all three, so the app does them the way the device does
// for any app: the share sheet, Downloads, and the system's own picker.

package com.umbrel.murmur

import android.app.Activity
import android.content.ClipData
import android.content.ContentValues
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Log
import android.webkit.MimeTypeMap
import android.webkit.URLUtil
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.FileProvider
import com.umbrel.murmur.relay.Call
import com.umbrel.murmur.relay.Relay
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.io.File
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.Proxy
import java.net.URI
import java.util.concurrent.Executors

/**
 * The app's own calls under /__app/api/ (relay's `Relay.own`). Only a request with the relay's cookie, from Murmur's own
 * page (relay's Exchange, `isOwnPages`), reaches them, and the app's web views never ask any other port of this device
 * for anything, so the cookie isn't handed to whatever listens there (relay's `Loopback`):
 *
 *   PUT /__app/api/share?batch=<id>&name=<name>&type=<type>   a file to share, kept until the sheet has it
 *   PUT /__app/api/save?name=<name>&type=<type>               a file to put in Downloads
 */
class Files(private val context: Context, private val relay: Relay) {
  private val main = Handler(Looper.getMainLooper())
  private val fetching = Executors.newFixedThreadPool(4) { work ->
    Thread(work, "murmur-download").apply { isDaemon = true }
  }

  /** Runs on the relay's thread for the call, which waits while the file arrives. */
  fun take(call: Call): Boolean {
    if (call.method != "PUT") return false
    when (call.name) {
      "share" -> share(call)
      "save" -> save(call)
      else -> return false
    }
    return true
  }

  private fun share(call: Call) {
    val batch = call.query.firstOrNull { it.first == "batch" }?.second.orEmpty()
    if (!isBatch(batch)) return call.respond(400, "Bad Request")
    val folder = File(context.cacheDir, "$SHARED/$batch").apply { mkdirs() }
    val file = try {
      unused(folder, name(call))
    } catch (_: IOException) {
      return call.respond(500, "Internal Server Error")
    }
    val taken = try {
      file.outputStream().use { call.body(LIMIT, it) }
    } catch (_: IOException) {
      call.respond(500, "Internal Server Error")
      false
    }
    if (!taken) {
      file.delete()
      return
    }
    call.respond(buildJsonObject { put("ok", true) })
  }

  private fun save(call: Call) {
    val name = name(call)
    var answered = false
    val saved = downloads(name, type(call, name)) { out ->
      call.body(LIMIT, out).also { answered = !it }
    }
    if (!answered) {
      if (saved) call.respond(buildJsonObject { put("ok", true) }) else call.respond(500, "Internal Server Error")
    }
    said(saved)
  }

  /**
   * A download at the relay's own address (an `<a download>`, or a page that answered as an attachment): fetched here,
   * through the relay, with the cookies the page has, the app's own among them. It's streamed into Downloads, under the
   * name the page gave it when it gave one (what the person saw), else the answer's own.
   *
   * Those cookies are the relay's secret and the person's sign-ins, so the address is checked here, at the fetch, to be
   * the relay's, and a redirect is never followed: it would carry them wherever it points. Anything but the file
   * itself is "Couldn’t save that file".
   */
  fun download(url: String, disposition: String?, mime: String?, cookies: String?, given: String? = null) {
    if (!isRelays(url, relay.origin)) return said(false)
    fetching.execute {
      val saved = try {
        // Straight to the relay, never through a proxy the Wi-Fi names; and a download that stalls doesn't hold up the next.
        val connection = URI(url).toURL().openConnection(Proxy.NO_PROXY) as HttpURLConnection
        connection.instanceFollowRedirects = false
        connection.connectTimeout = 10_000
        connection.readTimeout = 30_000
        val ours = "${Relay.COOKIE}=${relay.secret}"
        connection.setRequestProperty("Cookie", if (cookies?.contains(ours) == true) cookies else listOfNotNull(ours, cookies).joinToString("; "))
        try {
          if (connection.responseCode != 200) throw IOException("Not saved")
          if (connection.contentLengthLong > LIMIT) throw IOException("Too large")
          val type = (connection.contentType ?: mime)?.substringBefore(';')?.trim()?.ifEmpty { null }
          val theirs = URLUtil.guessFileName(url, connection.getHeaderField("Content-Disposition") ?: disposition, type)
          val name = fileName(downloadName(given, theirs), extension(type))
          downloads(name, type ?: typeOf(name)) { out ->
            connection.inputStream.use { input ->
              val buffer = ByteArray(64 * 1024)
              var total = 0L
              while (true) {
                val count = input.read(buffer)
                if (count < 0) break
                total += count
                if (total > LIMIT) return@downloads false
                out.write(buffer, 0, count)
              }
            }
            true
          }
        } finally {
          connection.disconnect()
        }
      } catch (_: IOException) {
        false
      }
      said(saved)
    }
  }

  /** A file into the device's Downloads (no permission needed for the app's own), under its name or Android's "name (1)". */
  private fun downloads(name: String, type: String, fill: (OutputStream) -> Boolean): Boolean {
    val resolver = context.contentResolver
    val values = ContentValues().apply {
      put(MediaStore.Downloads.DISPLAY_NAME, name)
      put(MediaStore.Downloads.MIME_TYPE, type)
      put(MediaStore.Downloads.IS_PENDING, 1)
    }
    val item = try {
      resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
    } catch (_: Exception) {
      null
    } ?: return false
    return try {
      val filled = resolver.openOutputStream(item)?.use(fill) ?: false
      if (filled) {
        resolver.update(item, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) }, null, null)
      } else {
        resolver.delete(item, null, null)
      }
      filled
    } catch (e: Exception) {
      Log.w(TAG, "A file wasn’t saved: ${e.javaClass.simpleName}")
      quietly { resolver.delete(item, null, null) }
      false
    }
  }

  /** Said in a toast, as Android says it of anything saved. */
  fun said(saved: Boolean) {
    main.post { Toast.makeText(context, if (saved) R.string.saved else R.string.not_saved, Toast.LENGTH_SHORT).show() }
  }

  private fun name(call: Call): String {
    val given = call.query.firstOrNull { it.first == "name" }?.second
    return fileName(given, extension(call.query.firstOrNull { it.first == "type" }?.second))
  }

  private fun type(call: Call, name: String): String =
    call.query.firstOrNull { it.first == "type" }?.second?.substringBefore(';')?.trim()?.ifEmpty { null } ?: typeOf(name)

  companion object {
    private const val SHARED = "shared"
    private const val CAMERA = "camera"
    /** The most a page can hand over in one file. */
    private const val LIMIT = 512L * 1024 * 1024

    /** Whether an address is the relay's own (its origin exactly, and nobody's name and password in it). */
    fun isRelays(url: String, origin: String): Boolean {
      val uri = runCatching { URI(url) }.getOrNull() ?: return false
      if (uri.scheme?.lowercase() != "http" || uri.rawUserInfo != null || uri.host == null) return false
      val port = if (uri.port == -1) 80 else uri.port
      return "http://${uri.host.lowercase()}:$port" == origin
    }

    /** The name a download is saved under: the one the page gave it, where it gave one, else the answer's own. */
    fun downloadName(given: String?, theirs: String): String = given?.takeIf { it.isNotBlank() } ?: theirs

    /** A batch's name is the page's `crypto.randomUUID()`: nothing that could lead out of its folder. */
    fun isBatch(text: String): Boolean = text.length == 36 && text.all { it in '0'..'9' || it in 'a'..'f' || it == '-' }

    /**
     * A name a file can have on the device: what the page called it, without folders or characters a file system
     * refuses, and with an extension for its type when it has none. "Download" when nothing's left of it.
     */
    fun fileName(given: String?, extension: String?): String {
      val last = given.orEmpty().substringAfterLast('/').substringAfterLast('\\')
      var name = last.filter { it >= ' ' && it != '\u007f' && it !in "<>:\"|?*" }.trim().trim('.').trim()
      if (name.isEmpty()) name = "Download"
      if (!name.contains('.') && !extension.isNullOrEmpty()) name = "$name.$extension"
      if (name.length > 120) {
        val dot = name.lastIndexOf('.').takeIf { it > 0 && name.length - it <= 12 }
        name = if (dot == null) name.take(120) else name.take(120 - (name.length - dot)) + name.substring(dot)
      }
      return name
    }

    private fun extension(type: String?): String? =
      type?.substringBefore(';')?.trim()?.lowercase()?.let { MimeTypeMap.getSingleton().getExtensionFromMimeType(it) }

    private fun typeOf(name: String): String =
      MimeTypeMap.getSingleton().getMimeTypeFromExtension(name.substringAfterLast('.', "").lowercase()) ?: "application/octet-stream"

    private val naming = Any()

    /** The name in that folder, or "name (2).ext" when it's taken, as two files of the same name may be shared together. */
    private fun unused(folder: File, name: String): File = synchronized(naming) {
      var file = File(folder, name)
      var count = 2
      while (!file.createNewFile()) {
        if (count > 10_000) throw IOException("Too many files")
        val dot = name.lastIndexOf('.').takeIf { it > 0 } ?: name.length
        file = File(folder, "${name.substring(0, dot)} ($count)${name.substring(dot)}")
        count++
      }
      file
    }

    /** What was shared, or photographed for the page, more than a day ago: the other app has long had it. */
    fun tidy(context: Context) {
      val day = System.currentTimeMillis() - 24 * 60 * 60 * 1000L
      for (folder in listOf(SHARED, CAMERA)) {
        File(context.cacheDir, folder).listFiles()?.filter { it.lastModified() < day }?.forEach { it.deleteRecursively() }
      }
    }

    /**
     * The system's share sheet, with what the page shared: its files (as one batch), or its words and link.
     * False when the sheet couldn't be put up.
     */
    fun sheet(activity: Activity, batch: String, title: String, text: String, url: String): Boolean {
      val files = if (isBatch(batch)) File(activity.cacheDir, "$SHARED/$batch").listFiles()?.sortedBy { it.lastModified() }.orEmpty() else emptyList()
      val uris = files.map { FileProvider.getUriForFile(activity, "${activity.packageName}.files", it) }
      val types = files.map { typeOf(it.name) }.distinct()
      val intent = when {
        uris.size > 1 -> Intent(Intent.ACTION_SEND_MULTIPLE).putParcelableArrayListExtra(Intent.EXTRA_STREAM, ArrayList(uris))
        uris.size == 1 -> Intent(Intent.ACTION_SEND).putExtra(Intent.EXTRA_STREAM, uris[0])
        else -> Intent(Intent.ACTION_SEND)
      }
      intent.type = when {
        uris.isEmpty() -> "text/plain"
        types.size == 1 -> types[0]
        types.map { it.substringBefore('/') }.distinct().size == 1 -> types[0].substringBefore('/') + "/*"
        else -> "*/*"
      }
      val words = listOf(text, url).filter { it.isNotBlank() }.joinToString("\n")
      if (words.isNotEmpty()) intent.putExtra(Intent.EXTRA_TEXT, words)
      if (title.isNotBlank()) {
        intent.putExtra(Intent.EXTRA_SUBJECT, title)
        intent.putExtra(Intent.EXTRA_TITLE, title)
      }
      if (uris.isNotEmpty()) {
        intent.clipData = ClipData.newRawUri(null, uris[0]).apply { uris.drop(1).forEach { addItem(ClipData.Item(it)) } }
        intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      return try {
        activity.startActivity(Intent.createChooser(intent, null))
        true
      } catch (_: Exception) {
        false
      }
    }
  }

  /**
   * The system's picker for an `<input type="file">`: several at once where the page takes several, and a camera app
   * offered alongside where it takes pictures (through a file of the app's own, so the app never needs the camera
   * permission itself). The page always gets an answer, nothing when the person backs out.
   */
  class Chooser(private val activity: ComponentActivity) {
    private var waiting: ValueCallback<Array<Uri>>? = null
    private var photo: File? = null
    private val launcher = activity.registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
      val answer = waiting ?: return@registerForActivityResult
      waiting = null
      val data = result.data
      val picked = data?.clipData?.let { clip -> (0 until clip.itemCount).map { clip.getItemAt(it).uri } }
        ?: data?.data?.let { listOf(it) }
      val taken = photo?.takeIf { it.length() > 0 }?.let { FileProvider.getUriForFile(activity, "${activity.packageName}.files", it) }
      photo = null
      answer.onReceiveValue(if (result.resultCode != Activity.RESULT_OK) null else picked?.toTypedArray() ?: taken?.let { arrayOf(it) })
    }

    fun choose(params: WebChromeClient.FileChooserParams, answer: ValueCallback<Array<Uri>>) {
      waiting?.onReceiveValue(null)
      waiting = answer
      val types = params.acceptTypes.flatMap { it.split(',') }.map { it.trim().lowercase() }.filter { it.isNotEmpty() }
        .map { if (it.startsWith('.')) MimeTypeMap.getSingleton().getMimeTypeFromExtension(it.drop(1)) ?: "*/*" else it }.distinct()
      val pick = Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE)
      pick.type = types.singleOrNull() ?: "*/*"
      if (types.size > 1) pick.putExtra(Intent.EXTRA_MIME_TYPES, types.toTypedArray())
      if (params.mode == WebChromeClient.FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
      val chooser = Intent.createChooser(pick, null)
      if (types.isEmpty() || types.any { it.startsWith("image/") || it == "*/*" }) {
        val file = File(activity.cacheDir, "$CAMERA/photo-${System.currentTimeMillis()}.jpg").apply { parentFile?.mkdirs() }
        val uri = FileProvider.getUriForFile(activity, "${activity.packageName}.files", file)
        photo = file
        val camera = Intent(MediaStore.ACTION_IMAGE_CAPTURE).putExtra(MediaStore.EXTRA_OUTPUT, uri)
          .addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION or Intent.FLAG_GRANT_READ_URI_PERMISSION)
        camera.clipData = ClipData.newRawUri(null, uri)
        chooser.putExtra(Intent.EXTRA_INITIAL_INTENTS, arrayOf(camera))
      }
      try {
        launcher.launch(chooser)
      } catch (_: Exception) {
        waiting = null
        answer.onReceiveValue(null)
      }
    }
  }
}
