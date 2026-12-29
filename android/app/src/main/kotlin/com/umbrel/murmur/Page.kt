// The web view a page lives in, and everything a page asks of the device
// around it: where a link goes, a page from elsewhere it sends the window to, the microphone,
// a file to save or pick, a window it opens, a tap you can feel.
// The twin of ios/Murmur/WebScreen.swift.

package com.umbrel.murmur

import android.annotation.SuppressLint
import android.app.AlertDialog
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.hardware.camera2.CameraManager
import android.net.Uri
import android.os.Message
import android.provider.Settings
import android.util.Log
import android.webkit.CookieManager
import android.webkit.JavascriptInterface
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.core.net.toUri
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ProfileStore
import androidx.webkit.ScriptHandler
import androidx.webkit.ServiceWorkerClientCompat
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.umbrel.murmur.relay.Loopback
import com.umbrel.murmur.relay.Relay
import org.json.JSONObject
import java.io.ByteArrayInputStream
import java.security.MessageDigest
import java.util.UUID

// (androidx.webkit's features are checked once, as `modern` here and `supported` in Profiles, which lint can't follow.)
@SuppressLint("SetJavaScriptEnabled", "ViewConstructor", "RequiresFeature")
class PageView(private val window: MainActivity, val page: Page) : WebView(window) {
  private val model = window.model
  private val relay = model.relay

  /** Through androidx.webkit, limited to the relay's origin; or, on a web view without it, the older way (Bridge.post). */
  private val modern = WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT) &&
    WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
  private val token = if (modern) null else UUID.randomUUID().toString()
  private val rules = setOf(relay.origin)
  private var core: ScriptHandler? = null
  private var shaped: ScriptHandler? = null

  /**
   * The page on screen has said it lays itself out by the window's shape (`whole()`): a Murmur that knows this app, and
   * so says `settled` itself when its own screens are up.
   */
  var whole = false
    private set
  /** The page has said the next Back is its own: something's open on it, or there's a screen to go back to. */
  var takesBack = false
    private set
  /** When the wait for the page now loading began (Model.loading), in milliseconds since 1970. */
  private var since = 0L
  private var retries = 0
  private var scale = Bridge.textScale(resources.configuration.fontScale)
  private var fold: Fold? = null
  /** Windows the page opened, which nobody sees: what they're sent to opens in a Custom Tab instead. */
  private val windows = ArrayList<WebView>()
  /** Active JS alert/confirm dialogs opened by this view, dismissed cleanly on destroy(). */
  private val dialogs = ArrayList<AlertDialog>()
  /** The page's scripts are in place and it's loading (`begin`). (Declared before `init`, which may set it.) */
  private var begun = false
  private var gone = false

  init {
    // Before anything else touches it: which storage is this page's, and guard ServiceWorker loopback fetches.
    Profiles.attach(this, page.profile)
    installServiceWorkerGuard(relay.origin)
    setUp(this, model.version)
    overScrollMode = OVER_SCROLL_NEVER
    isVerticalScrollBarEnabled = false
    isHorizontalScrollBarEnabled = false
    setBackgroundColor(window.colors.background)
    if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) WebSettingsCompat.setAlgorithmicDarkeningAllowed(settings, false)
    webViewClient = Client()
    webChromeClient = Chrome()
    setDownloadListener { url, _, disposition, mime, _ -> download(url, disposition, mime) }
    addOnLayoutChangeListener { _, _, _, _, _, _, _, _, _ -> reshape() }

    if (modern) {
      WebViewCompat.addWebMessageListener(this, Bridge.NAME, rules) { _, message, origin, main, reply ->
        if (main && origin(origin) == relay.origin) received(message.data, reply)
      }
    } else {
      addJavascriptInterface(Fallback(), Bridge.NAME)
    }
    // A page that never says it has drawn (it couldn't load at all) still gets shown.
    postDelayed({ if (!gone) model.late(page) }, 5_000)
    // The bridge tells the page this device's id from its first moment: at the very first launch, that waits for the key
    // to be made (Away.ready), behind the splash.
    if (model.carrier.ready.isDone) begin() else model.carrier.ready.thenRun { post { if (!gone) begin() } }
  }

  private fun begin() {
    begun = true
    since = model.loading(page)
    if (modern) {
      core = WebViewCompat.addDocumentStartJavaScript(this, coreScript(), rules)
      for (script in scripts()) WebViewCompat.addDocumentStartJavaScript(this, script, rules)
      shaped = WebViewCompat.addDocumentStartJavaScript(this, Shape.script(fold), rules)
    }
    // The relay answers only to its own web view, which carries the cookie that says so, new each launch. It's put in
    // the page's storage first and the page opened directly, with no hop through the relay's way in (Relay.entry), which
    // hands the cookie over in a redirect. The way in is still there for when it can't be put.
    Profiles.cookies(this).setCookie(relay.origin, Profiles.relayCookie(relay)) { set ->
      if (!gone) loadUrl(if (set) relay.origin + page.path else relay.entry(page.path))
    }
  }

  private val isMurmur: Boolean get() = page.kind is Page.Kind.Murmur

  private fun coreScript(): String {
    // Where its person opens it in a browser, as Murmur itself said when it let this device in. Nothing when it couldn't say.
    val address = if (isMurmur) relay.server?.address else null
    // The app's own page has storage of its own, so it's told how Murmur looks.
    val look = if (isMurmur) emptyMap() else model.look
    // The camera, for scanning a code: the app's own page alone, on a device that has one.
    val camera = Bridge.offersCamera(isMurmur, context.packageManager.hasSystemFeature(PackageManager.FEATURE_CAMERA_ANY), cameras())
    return Bridge.core(token, model.version, model.carrier.id, address, look, scale, if (isMurmur) since else null, camera, Bridge.updatable(context), isMurmur && Notifier.available)
  }

  /**
   * Murmur's page is about to load here again: reloaded, or back from a sign-in. It's told when the wait for it began,
   * so its own splash carries on from the mark the cover has been drawing over it (MainActivity's Cover).
   */
  private fun began() {
    if (!isMurmur || !begun) return
    since = model.loading(page)
    if (modern) {
      core?.remove()
      core = WebViewCompat.addDocumentStartJavaScript(this, coreScript(), rules)
    }
  }

  /** How many cameras the device has now (a tablet's plugged-in one included). Listing them needs no permission. */
  private fun cameras(): Int = try {
    context.getSystemService(CameraManager::class.java)?.cameraIdList?.size ?: 0
  } catch (_: Exception) {
    0
  }

  private fun scripts(): List<String> =
    listOfNotNull(Bridge.share(token), Bridge.save(token), Bridge.listening(token))

  private fun isLocal(url: String?): Boolean = url != null && origin(url.toUri()) == relay.origin

  /** Runs on the page now, only if it's the relay's (not a sign-in the window is on for a while). */
  private fun evaluate(script: String, answer: ValueCallback<String>? = null) {
    if (isLocal(url)) evaluateJavascript("if (location.origin === ${Bridge.quoted(relay.origin)}) { $script }", answer)
  }

  // ── What the window tells the page ────────────────────────────────────────

  /** Something happened that the page listens for on window: `murmur:notifications`, say. */
  fun tell(event: String) {
    evaluate(Bridge.event(event))
  }

  fun callAgent() {
    if (isMurmur && currentDocument()) evaluate(Bridge.CALL_AGENT)
  }

  /** Murmur's page goes to a place by itself, if it can: not while it's loading, nor one from before it knew how. */
  fun open(going: Going) {
    evaluate(Bridge.open(going.path)) { if (!gone) model.went(going, it == "true") }
    // A renderer that's gone, or gone quiet, never answers.
    postDelayed({ if (!gone) model.went(going, false) }, 2_000)
  }

  /** Back, for the page. `unused` runs when it had no use for it after all. */
  fun back(unused: () -> Unit) {
    evaluate(Bridge.BACK) { if (!gone && it != "true") unused() }
  }

  /** The page, loaded again where it is: its sign-in ran out, and loading is what leads back through signing in. */
  fun loadAgain() {
    if (!isLocal(url)) return
    began()
    reload()
  }

  /** The device's text size changed. */
  fun rescale() {
    val now = Bridge.textScale(resources.configuration.fontScale)
    if (now == scale) return
    scale = now
    evaluate(Bridge.rescale(scale))
    if (modern && begun) {
      core?.remove()
      core = WebViewCompat.addDocumentStartJavaScript(this, coreScript(), rules)
    }
  }

  /** The fold, measured in this web view's own frame, each time the window's layout or the view's place changes. */
  fun reshape() {
    val now = Shape.read(window.layout, this, window.pretend)
    if (now == fold) return
    fold = now
    evaluate(Shape.script(now))
    if (modern && begun) {
      shaped?.remove()
      shaped = WebViewCompat.addDocumentStartJavaScript(this, Shape.script(now), rules)
    }
  }

  /** The person came back from a Custom Tab: the windows the page was holding are gone too, which is how the page knows. */
  fun closeWindows() {
    windows.forEach { it.destroy() }
    windows.clear()
  }

  private var document = Any()
  private var generation = Notifier.generation(page.profile)
  private var callSince: Long? = null

  internal fun microphoneAnswer(request: PermissionRequest): (Boolean) -> Unit {
    val source = document
    val started = callSince
    return { granted ->
      if (granted && currentDocument() && source === document && started == callSince)
        request.grant(arrayOf(PermissionRequest.RESOURCE_AUDIO_CAPTURE))
      else quietly { request.deny() }
    }
  }

  private fun currentDocument() = !gone && generation == Notifier.generation(page.profile)

  private fun left() {
    if (CallService.left(document)) model.listeningIn = false
    document = Any()
    callSince = null
    generation = Notifier.generation(page.profile)
    Working.left(page.profile)
  }

  override fun destroy() {
    if (gone) return
    gone = true
    dialogs.toList().forEach { quietly { it.dismiss() } }
    dialogs.clear()
    closeWindows()
    // A page that goes away mid-call never says it let the microphone go.
    if (isMurmur) left()
    super.destroy()
  }

  // ── What the page says ────────────────────────────────────────────────────

  private fun received(data: String?, reply: JavaScriptReplyProxy?) {
    // Said just before its window let it go (Back, then straight back in): there's nothing left to tell.
    if (gone) return
    val message = runCatching { JSONObject(data.orEmpty()) }.getOrNull() ?: return
    when (message.optString("type")) {
      "ready" -> {
        Log.d(TAG, "Page drew at ${sinceLaunch()} ms")
        // A Murmur from before it knew a window's shape keeps to the safe area's sides, as a page in a browser does.
        if (!whole) model.whole(page.profile, false)
        // Shown once what it has drawn is in the web view's next frame: the page says so as soon as it's in its document,
        // and on a busy device the web view can take most of a second more to show it.
        if (WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) {
          WebViewCompat.postVisualStateCallback(this, 0) {
            if (!gone) {
              Log.d(TAG, "Page ready to draw at ${sinceLaunch()} ms")
              model.shown(page)
            }
          }
        } else {
          model.shown(page)
        }
      }
      // The app's own page has painted anything at all: with no Murmur waited on, the cover (the colour alone) can go.
      "painted" -> if (!isMurmur) model.painted(page)
      // Murmur's page has painted something real (its mark, some words): worth showing, if it's slow to say it has drawn.
      "contentful" -> if (isMurmur) model.painted(page)
      // The app's own page says what's behind the system bars (`data-chrome`): "dark" over the scanner's camera.
      "chrome" -> if (!isMurmur) window.chrome(this, message.optString("value") == "dark")
      // Murmur's own screens are up (not its loading mark, not its welcome): the moment for the notifications question.
      "settled" -> if (isMurmur) window.settled(page)
      "whole" -> {
        if (BuildConfig.DEBUG && !whole && isMurmur) Log.d(TAG, "Murmur's page knows the app (whole): it will say settled itself")
        whole = true
        model.whole(page.profile, true)
      }
      "back" -> {
        takesBack = message.optBoolean("value")
        window.updateBack()
      }
      // Murmur's own page says how it looks. The app's own page was told, and doesn't say.
      "look" -> if (isMurmur) {
        val value = message.optJSONObject("value") ?: return
        model.look = value.keys().asSequence().associateWith { value.optString(it) }
      }
      // A tap you can feel, by what it means (Haptics.kt).
      "haptic" -> Haptics.play(this, message.optString("kind"))
      // App info, where what Murmur may use is changed.
      "settings" -> try {
        window.startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", context.packageName, null)))
      } catch (_: ActivityNotFoundException) {
      }
      // Google Play's page for this app, where it's updated (offered only when Play installed it, Bridge.updatable).
      "update" -> if (Bridge.updatable(context)) window.openStore()
      // Google Play's own question, or its page when the question doesn't come (MainActivity.rate). The page is told either way.
      "rate" -> if (isMurmur && Bridge.updatable(context)) window.rate { tell("murmur:rate") }
      "call" -> if (isMurmur && currentDocument()) {
        val now = message.optJSONObject("now")?.toString()?.json()
        val call = now?.let(Call::read)
        callSince = call?.since
        val source = document
        CallService.changed(source, page.profile, call, generation, now?.saying()) { action, key, attempt ->
          if (currentDocument() && document === source && call != null) evaluate(Bridge.pressed(action, key, call.since, attempt))
        }
      }
      "callResult" -> if (isMurmur && currentDocument()) {
        val result = message.optJSONObject("result")?.toString()?.json() ?: return
        CallService.result(document, result)
      }
      "working" -> if (isMurmur && currentDocument() && Notifier.available) {
        val now = message.optJSONArray("now") ?: return
        val device = message.opt("device") as? String
        Working.page(page.profile, device, List(now.length()) { now.optString(it) }, message.optBoolean("cached"), generation)
      }
      "listening" -> if (isMurmur && currentDocument()) {
        val active = message.optBoolean("value")
        val source = document
        if (active) CallService.capture(source, page.profile, generation) {
          if (!gone && document === source) {
            model.listeningIn = false
            window.releaseMicrophone(this)
          }
        }
        if (active || CallService.owns(source)) model.listeningIn = active
      }
      "share" -> {
        val ok = Files.sheet(window, message.optString("batch"), message.optString("title"), message.optString("text"), message.optString("url"))
        val id = message.optString("id")
        if (reply != null) reply.postMessage(JSONObject().put("id", id).put("ok", ok).toString()) else evaluate(Bridge.answer(id, ok))
      }
      // Notifications with the app closed (Notifications.kt): what the page asks, answered when the app knows.
      "notifications" -> {
        val kind = page.kind as? Page.Kind.Murmur ?: return
        if (!Notifier.available || !currentDocument()) return
        val id = message.optString("id")
        val key = message.optString("key").takeIf { message.has("key") }
        Notifier.answer(window, message.optString("call"), key, kind.id) { value ->
          if (!currentDocument()) return@answer
          val answer = JSONObject().put("id", id).put("value", value ?: JSONObject.NULL).toString()
          if (reply != null) reply.postMessage(answer) else evaluate(Bridge.reply(answer))
        }
      }
      "unsaved" -> model.files.said(false)
      // An `<a download>` at the relay's address, with the name the page gave it (Bridge.save).
      "download" -> {
        val address = message.optString("url")
        if (isLocal(address)) model.files.download(address, null, null, Profiles.cookies(this).getCookie(address), message.optString("name"))
      }
    }
  }

  /** The older way in: an object every frame can see, which only acts for the window's own page, with its secret. */
  private inner class Fallback {
    @JavascriptInterface
    fun postMessage(secret: String?, data: String?) {
      val expected = token ?: return
      if (secret == null || data == null) return
      if (!MessageDigest.isEqual(secret.toByteArray(Charsets.UTF_8), expected.toByteArray(Charsets.UTF_8))) return
      post { if (!gone && isLocal(url)) received(data, null) }
    }
  }

  // ── A file to save ────────────────────────────────────────────────────────

  private fun download(url: String, disposition: String?, mime: String?) {
    val uri = url.toUri()
    when {
      // The page's own script reads these and hands them over (Bridge.save); one that got past it can't be read here.
      uri.scheme == "blob" || uri.scheme == "data" -> model.files.said(false)
      isLocal(url) -> model.files.download(url, disposition, mime, Profiles.cookies(this).getCookie(url))
      // From anywhere else, the person's browser saves it.
      else -> window.openOutside(uri)
    }
  }

  // ── Where a page may go ───────────────────────────────────────────────────

  private inner class Client : WebViewClient() {
    /** Nothing on this device but the relay is ever asked for anything (relay's Loopback): it would be handed the cookie. */
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = refusal(request)

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
      // Not even a frame goes to another port of this device, nor any page however it got there.
      if (Loopback.isOther(request.url.toString(), relay.origin)) return true
      // A frame inside the page (something an agent made) goes where it likes.
      if (!request.isForMainFrame) return false
      val uri = request.url
      val scheme = uri.scheme?.lowercase()
      if (scheme != "http" && scheme != "https") {
        if (scheme in listOf("about", "blob", "data")) return false
        // mailto:, tel:, sms:, geo: are the device's to open. Anything else (an intent: link) is never fired from a page.
        if (scheme in listOf("mailto", "tel", "sms", "geo")) window.openOutside(uri)
        return true
      }
      val rest = (uri.encodedPath ?: "/") + (uri.encodedQuery?.let { "?$it" } ?: "") + (uri.encodedFragment?.let { "#$it" } ?: "")

      if (isLocal(uri.toString())) {
        // The way in (Relay.entry) belongs to whichever page is being opened.
        if (uri.path == "/__app/enter") return false
        // The app's own page and the person's Murmur each have a web view of their own. Going from one to the other swaps them.
        val own = uri.path == "/__app" || uri.path?.startsWith("/__app/") == true
        if (isMurmur && own) {
          model.showOwn(rest)
          return true
        }
        if (!isMurmur && !own && relay.server != null) {
          model.leaveOwn(rest)
          return true
        }
        // (A place further down the page it's on is no new page.)
        val within = uri.fragment != null && url?.toUri()?.let { it.path == uri.path && it.query == uri.query } == true
        if (!within) began()
        return false
      }

      // On someone else's page already (a sign-in on its way through): it stays in the window, a link tapped there
      // included. (The iPhone sends a tapped link to Safari's view even here. Kept in the window, a sign-in that goes
      // through a chain of pages, a single sign-on's, comes back to Murmur at the end.)
      if (isMurmur && window.elsewhere) return false
      // A link someone tapped leaves the app's window (from Murmur's page or the app's own page); a page sending
      // Murmur's window on (a sign-in on its way) stays in it.
      if (request.hasGesture() && !request.isRedirect) {
        window.openTab(uri)
        return true
      }
      return !isMurmur
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: Bitmap?) {
      whole = false
      takesBack = false
      // A new page from the start (a reload, a sign-in on its way): whatever had the microphone has gone with the old one.
      if (isMurmur) left()
      moved(url)
      if (!modern && isLocal(url)) {
        val bundle = (listOf(coreScript()) + scripts() + Shape.script(fold)).joinToString("\n")
        view.evaluateJavascript("if (location.origin === ${Bridge.quoted(relay.origin)}) {\n$bundle\n}", null)
      }
    }

    /** Someone else's page is about to show (a sign-in): once it's ready to draw, it lifts the cover. */
    override fun onPageCommitVisible(view: WebView, url: String?) {
      if (gone || !isMurmur || isLocal(url)) return
      if (WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) {
        WebViewCompat.postVisualStateCallback(view, 0) { if (!gone) model.elsewhereShown() }
      } else {
        model.elsewhereShown()
      }
    }

    override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
      moved(url)
      window.updateBack()
    }

    override fun onPageFinished(view: WebView, url: String?) {
      retries = 0
      // A page with no #root (an error the relay answered with) never says it has drawn: a moment after loading is the
      // next best thing. Any page of Murmur's says so through the bridge, whatever its age, however long it takes.
      if (!gone && isLocal(url)) view.evaluateJavascript("!document.getElementById('root')") { none ->
        if (!gone && none == "true") postDelayed({ if (!gone) model.shown(page) }, 600)
      }
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
      // The relay may be a beat behind the window: the page is asked for again, a little later each time.
      if (gone || !request.isForMainFrame || !isLocal(request.url.toString()) || retries >= 5) return
      retries++
      val address = request.url.toString()
      postDelayed({
        if (gone) return@postDelayed
        began()
        view.loadUrl(address)
      }, 300L * retries)
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
      if (request.isForMainFrame) Log.w(TAG, "A page answered ${response.statusCode}")
    }

    /** Android ended the page's renderer: it's built again where it was. */
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
      Log.w(TAG, "A page's renderer went away (crashed: ${detail.didCrash()})")
      if (isMurmur) left()
      window.rebuild(this@PageView)
      return true
    }
  }

  /** Whose page the window is on, kept in step however it got there. Only Murmur's page ever leaves for someone else's. */
  private fun moved(url: String?) {
    val uri = url?.toUri() ?: return
    if (!isMurmur || (uri.scheme != "http" && uri.scheme != "https")) return
    model.moved(if (isLocal(url)) null else uri.host?.let { Elsewhere(it, uri.scheme == "https") })
    Working.looking(page.profile, if (isLocal(url)) (uri.encodedPath ?: "/") + (uri.encodedQuery?.let { "?$it" } ?: "") else null)
    if (isLocal(url)) {
      val here = uri.encodedPath ?: "/"
      val there = here + (uri.encodedQuery?.let { "?$it" } ?: "") + (uri.encodedFragment?.let { "#$it" } ?: "")
      // (Not every change to its history is a move: the page keeps things in there too, such as how far it was scrolled.)
      window.murmurAt(uri.path ?: "/", moved = there != path)
      if (here.startsWith("/__app/")) return
      path = there
      model.remember(page, here)
    }
  }

  /** An empty "Forbidden" for a request to another port of this device; null lets anything else go as it would. (On the web view's own thread.) */
  private fun refusal(request: WebResourceRequest): WebResourceResponse? {
    if (!Loopback.isOther(request.url.toString(), relay.origin)) return null
    if (BuildConfig.DEBUG) Log.d(TAG, "Refused a request to another port of this device")
    return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
  }

  /** Remember it while the view is alive. Once its renderer is gone we can't ask it for its URL. */
  var path: String = page.path
    private set

  // ── What the page asks for ────────────────────────────────────────────────

  private inner class Chrome : WebChromeClient() {
    /**
     * A new tab or window. There are none here: what it's sent to opens over the app, in a Custom Tab. The page still
     * gets a window to hold (a sign-in is often opened empty at the tap and sent on its way a moment later, and the page
     * that opened it asks whether it's still there), so it's a web view nobody sees, kept until the page closes it or
     * the person comes back.
     */
    override fun onCreateWindow(view: WebView, isDialog: Boolean, isUserGesture: Boolean, resultMsg: Message): Boolean {
      if (!isUserGesture || gone || windows.size >= MAX_WINDOWS) return false
      val opened = WebView(context)
      Profiles.attach(opened, page.profile)
      setUp(opened, model.version)
      opened.webViewClient = object : WebViewClient() {
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = refusal(request)

        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
          if (Loopback.isOther(request.url.toString(), relay.origin)) return true
          if (!request.isForMainFrame) return false
          val scheme = request.url.scheme?.lowercase()
          // The empty page it starts as, which the opener may write a word or two on.
          if (scheme == "about" || scheme == "blob" || scheme == "data") return false
          // Never send the app's local address out to an external Custom Tab.
          if (isLocal(request.url.toString())) return true
          if (scheme == "http" || scheme == "https") window.openTab(request.url)
          else if (scheme in listOf("mailto", "tel", "sms", "geo")) window.openOutside(request.url)
          return true
        }

        // A window nobody sees isn't worth building again: it's let go of, as if the page had closed it.
        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
          windows.remove(view)
          view.destroy()
          return true
        }
      }
      // The page closing the window it opened (`win.close()`) is told to the window's own client, not the opener's.
      opened.webChromeClient = object : WebChromeClient() {
        override fun onCloseWindow(window: WebView) {
          windows.remove(window)
          window.destroy()
        }
      }
      windows.add(opened)
      (resultMsg.obj as WebViewTransport).webView = opened
      resultMsg.sendToTarget()
      return true
    }

    /**
     * Only Murmur's own page, only the microphone; only the app's own page, only the camera. Android asks the person the
     * first time, and once is enough. (The iPhone also asks that it's the main frame. Android doesn't say which frame
     * asked; Murmur's agents' frames are sandboxed, with an origin of their own, so they're refused by the origin anyway,
     * and the app's own page has none.)
     */
    override fun onPermissionRequest(request: PermissionRequest) {
      val own = origin(request.origin) == relay.origin
      fun only(resource: String) = request.resources.isNotEmpty() && request.resources.all { it == resource }
      // The microphone for Murmur's own page (a call, dictation); the camera for the app's own page (scanning a code).
      // Never the other way round, never both at once, never for anything else.
      val audio = own && isMurmur && only(PermissionRequest.RESOURCE_AUDIO_CAPTURE)
      val video = own && !isMurmur && only(PermissionRequest.RESOURCE_VIDEO_CAPTURE)
      Log.d(TAG, "Page asked for ${request.resources.joinToString()}: ${if (audio || video) "its own" else "refused"}")
      when {
        audio -> window.microphone(microphoneAnswer(request))
        video -> window.camera { granted -> if (granted) request.grant(arrayOf(PermissionRequest.RESOURCE_VIDEO_CAPTURE)) else request.deny() }
        else -> request.deny()
      }
    }

    override fun onShowFileChooser(view: WebView, answer: ValueCallback<Array<Uri>>, params: FileChooserParams): Boolean {
      window.chooser.choose(params, answer)
      return true
    }

    // An alert or a confirm from the page is a plain one of the system's, naming who asked.
    private fun dialogTitle(url: String?): String? =
      if (isLocal(url)) context.getString(R.string.app_name) else url?.toUri()?.host?.takeIf { it.isNotEmpty() }

    override fun onJsAlert(view: WebView, url: String?, message: String?, result: android.webkit.JsResult): Boolean {
      if (gone || window.isFinishing || window.isDestroyed) {
        result.cancel()
        return true
      }
      var settled = false
      val builder = AlertDialog.Builder(window)
        .setMessage(message)
        .setPositiveButton(android.R.string.ok) { _, _ -> if (!settled) { settled = true; result.confirm() } }
        .setOnCancelListener { if (!settled) { settled = true; result.confirm() } }
      dialogTitle(url)?.let { builder.setTitle(it) }
      val dialog = builder.create()
      dialog.setOnDismissListener {
        dialogs.remove(dialog)
        if (!settled) { settled = true; result.cancel() }
      }
      dialogs.add(dialog)
      dialog.show()
      return true
    }

    override fun onJsConfirm(view: WebView, url: String?, message: String?, result: android.webkit.JsResult): Boolean {
      if (gone || window.isFinishing || window.isDestroyed) {
        result.cancel()
        return true
      }
      var settled = false
      val builder = AlertDialog.Builder(window)
        .setMessage(message)
        .setNegativeButton(android.R.string.cancel) { _, _ -> if (!settled) { settled = true; result.cancel() } }
        .setPositiveButton(android.R.string.ok) { _, _ -> if (!settled) { settled = true; result.confirm() } }
        .setOnCancelListener { if (!settled) { settled = true; result.cancel() } }
      dialogTitle(url)?.let { builder.setTitle(it) }
      val dialog = builder.create()
      dialog.setOnDismissListener {
        dialogs.remove(dialog)
        if (!settled) { settled = true; result.cancel() }
      }
      dialogs.add(dialog)
      dialog.show()
      return true
    }
  }

  companion object {
    private const val MAX_WINDOWS = 4

    @Volatile
    private var swGuardedOrigin: String? = null

    /** Applies the same loopback-isolation check to ServiceWorker subresource fetches. */
    private fun installServiceWorkerGuard(relayOrigin: String) {
      if (swGuardedOrigin == relayOrigin) return
      if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) return
      try {
        ServiceWorkerControllerCompat.getInstance().setServiceWorkerClient(object : ServiceWorkerClientCompat() {
          override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? {
            if (!Loopback.isOther(request.url.toString(), relayOrigin)) return null
            if (BuildConfig.DEBUG) Log.d(TAG, "Refused a service worker request to another port of this device")
            return WebResourceResponse("text/plain", "utf-8", 403, "Forbidden", mapOf("Cache-Control" to "no-store"), ByteArrayInputStream(ByteArray(0)))
          }
        })
        swGuardedOrigin = relayOrigin
      } catch (e: Exception) {
        Log.w(TAG, "Couldn’t install service worker guard (${e.javaClass.simpleName})")
      }
    }

    /** What every web view here is, the windows nobody sees included. */
    private fun setUp(web: WebView, version: String) {
      with(web.settings) {
        javaScriptEnabled = true
        domStorageEnabled = true
        // An agent's voice on a call starts by itself, as a phone call's does.
        mediaPlaybackRequiresUserGesture = false
        // The page follows the device's text size itself (Bridge.textScale), so the web view doesn't scale it again.
        textZoom = 100
        setSupportZoom(false)
        builtInZoomControls = false
        displayZoomControls = false
        allowFileAccess = false
        allowContentAccess = false
        setSupportMultipleWindows(true)
        javaScriptCanOpenWindowsAutomatically = false
        safeBrowsingEnabled = false
        userAgentString = WebSettings.getDefaultUserAgent(web.context) + " MurmurApp/$version"
      }
    }
  }
}

/** An origin as the relay writes them: scheme, host, and the port only when it isn't the scheme's own. */
fun origin(uri: Uri): String? {
  val scheme = uri.scheme?.lowercase() ?: return null
  val host = uri.host?.lowercase()?.ifEmpty { null } ?: return null
  val named = if (host.contains(':') && !host.startsWith("[")) "[$host]" else host
  val standard = if (scheme == "https") 443 else 80
  return if (uri.port == -1 || uri.port == standard) "$scheme://$named" else "$scheme://$named:${uri.port}"
}

/**
 * Each page's storage, apart from every other's, as on iPhone: every Murmur is at the same local address, so without
 * this one Murmur's kept chats would meet another's. Where the web view can't keep profiles, all Murmurs share one
 * storage, and it's wiped whenever one of them is forgotten.
 */
@SuppressLint("RequiresFeature")
object Profiles {
  private val supported: Boolean get() = WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)

  fun attach(web: WebView, name: String) {
    if (supported) WebViewCompat.setProfile(web, name)
  }

  /** The cookies of the page's own storage. */
  fun cookies(web: WebView): CookieManager = if (supported) WebViewCompat.getProfile(web).cookieManager else CookieManager.getInstance()

  /** A press can start the process with no window. Never borrow the open page's sign-in. */
  fun cookiesFor(relay: Relay, murmur: String): String? {
    val manager = if (supported) ProfileStore.getInstance().getProfile(murmur)?.cookieManager
      else null
    return manager?.let { it.getCookie(relay.origin).orEmpty() }
  }

  /** The cookie that says a request is the app's own web view's (relay's `Relay.COOKIE`). */
  fun relayCookie(relay: Relay): String = "${Relay.COOKIE}=${relay.secret}; Path=/; HttpOnly; SameSite=Lax"

  /** A previously forgotten Murmur was paired again: never wipe or delete its live profile. */
  fun unforget(profile: String) {
    wiped.remove(profile)
  }

  /**
   * Removes the storage of every Murmur this device has forgotten that no page is using now. Called once the new page is
   * there. Without profiles that's everything every page kept, the app's own cookie included: it's put back, then
   * `refreshed` is told, so a page that asked for something in between can ask again.
   */
  fun clear(model: Model, using: Set<String>, refreshed: () -> Unit) {
    val known = model.relay.servers.map { it.id }.toSet()
    for (name in model.forgotten.toList()) {
      if (name in known) {
        wiped.remove(name)
        model.cleared(name)
      }
    }
    if (!supported) {
      val names = model.forgotten.filter { it !in using }
      if (names.isEmpty()) return
      WebStorage.getInstance().deleteAllData()
      val cookies = CookieManager.getInstance()
      cookies.removeAllCookies { cookies.setCookie(model.relay.origin, relayCookie(model.relay)) { refreshed() } }
      names.forEach { model.cleared(it) }
      return
    }
    for (name in model.forgotten.toList()) {
      if (name in using) continue
      try {
        ProfileStore.getInstance().deleteProfile(name)
        wiped.remove(name)
        model.cleared(name)
        Log.i(TAG, "A forgotten Murmur’s storage is gone")
      } catch (_: IllegalArgumentException) {
        // There was nothing kept.
        wiped.remove(name)
        model.cleared(name)
      } catch (_: IllegalStateException) {
        // A web view holds on to a profile it has used for as long as the process lives. What's in it is wiped now,
        // and the profile itself goes at the next launch, before any web view is made.
        if (wiped.add(name)) {
          ProfileStore.getInstance().getProfile(name)?.let {
            it.webStorage.deleteAllData()
            it.cookieManager.removeAllCookies(null)
          }
          Log.i(TAG, "A forgotten Murmur’s storage is wiped, and goes at the next launch")
        }
      }
    }
  }

  private val wiped = HashSet<String>()
}

/** The web view's major version, which says what it does for the page by itself (MainActivity's insets). */
fun webViewVersion(context: Context): Int =
  WebViewCompat.getCurrentWebViewPackage(context)?.versionName?.substringBefore('.')?.toIntOrNull() ?: 0
