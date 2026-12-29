// The window: Murmur in a web view, the app's own page rising over it and
// going back down, a bar while the window is on someone else's page (a sign-in
// in front of Murmur), and a cover in Murmur's colour for the moments a page
// hasn't drawn yet. What's in it comes from the model (Model.kt); this only
// draws it. The twin of ios/Murmur/MurmurApp.swift's Window.
//
// Rotating, folding, resizing, dark mode, the text size and bold text, the
// language, a keyboard plugged in: all of it is taken here as it comes
// (android:configChanges), so the window isn't made again and a page and
// what's typed in it stay as they are. It is made again when the person
// swipes the app away and comes back, or Android ends the process while it's
// in the background: the page then opens afresh, as at any launch.

package com.umbrel.murmur

import android.Manifest
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Typeface
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.provider.Settings
import android.text.TextUtils
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup.LayoutParams.MATCH_PARENT
import android.view.ViewGroup.LayoutParams.WRAP_CONTENT
import android.view.animation.PathInterpolator
import android.webkit.WebView
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.graphics.drawable.toDrawable
import androidx.core.net.toUri
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.doOnPreDraw
import androidx.core.view.isVisible
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import androidx.window.layout.WindowLayoutInfo
import com.google.android.play.core.review.ReviewManagerFactory
import com.umbrel.murmur.relay.Push
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

class MainActivity : ComponentActivity() {
  val model: Model get() = application.model

  /** The window's layout as androidx.window last said: where a fold is (Shape.kt). */
  var layout: WindowLayoutInfo? = null
    private set

  /** While developing: a fold to pretend the window has ("vertical" or "horizontal"), from the `fold` extra. */
  var pretend: String? = null
    private set

  lateinit var colors: Colors
    private set
  lateinit var chooser: Files.Chooser
    private set

  /** The window is on someone else's page: a sign-in a page sent it to, say. */
  val elsewhere: Boolean get() = model.shown.value.elsewhere != null

  private lateinit var root: FrameLayout
  private lateinit var murmurFrame: FrameLayout
  private lateinit var ownFrame: FrameLayout
  private lateinit var bar: Bar
  private lateinit var cover: Cover
  private var murmurView: PageView? = null
  private var lastFrame: Bitmap? = null
  private var ownView: PageView? = null
  /** The app's own page on its way down. */
  private var leaving: PageView? = null
  private val ownFade by lazy { Fade(ownFrame) }
  private var shown: Shown? = null
  private val webView by lazy { webViewVersion(this) }
  /** A Custom Tab is up over the window. */
  private var tabbed = false

  /** The system's questions, one at a time: a second never goes up over the first. */
  private class Question(val permission: String, val answered: (granted: Boolean, asked: Boolean) -> Unit) {
    var launched = false
  }
  private val questions = ArrayDeque<Question>()
  private var asking: Question? = null
  private val ask = registerForActivityResult(ActivityResultContracts.RequestPermission()) { granted ->
    val answered = asking
    asking = null
    answered?.answered?.invoke(granted, answered.launched)
    nextQuestion()
  }
  /** Murmur's page is on screen (murmurOnScreen), as last seen: what the notifications question's timing goes by. */
  private var onScreen = false
  /** Murmur's page has said its own screens are up (`settled` on the bridge): not its loading mark, not its welcome. */
  private var settled = false
  /** The notifications question, a moment after Murmur has settled on screen. */
  private val notifications = Runnable { if (murmurOnScreen()) askNotifications() }
  /**
   * A Murmur from before this app (its page never said `whole()`, so it never says `settled` either) is asked a while
   * after it's on screen, past its welcome. One that knows the app is waited for, however long its loading takes.
   */
  private val unsaid = Runnable { if (!settled && murmurView?.whole != true && murmurOnScreen()) askNotifications() }
  /** Murmur's page is at its welcome (`/welcome` and under: the agents gathering, the first-run steps). */
  private var welcome = false

  /** Firebase renewed this device's push token: Murmur's page signs up again. This window's, while it's on the screen. */
  private val tokenRefreshed = { notificationsChanged() }

  /**
   * Back: the page's while it says so (what's open on it closes, then it goes back through its screens: src/lib/back.ts),
   * then the app's own page down, then the system's (home), so predictive back shows where it leads. A page from before it
   * knew of Back, or from elsewhere, goes back as in a browser.
   */
  private val back = object : OnBackPressedCallback(false) {
    override fun handleOnBackPressed() {
      val page = top() ?: return
      if (page.takesBack) page.back { leave() } else leave()
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    Log.d(TAG, "The window is made at ${sinceLaunch()} ms")
    val splash = installSplashScreen()
    super.onCreate(savedInstanceState)
    WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG)
    chooser = Files.Chooser(this)
    colors = Colors.of(themed())

    root = FrameLayout(this)
    murmurFrame = FrameLayout(this)
    ownFrame = FrameLayout(this)
    bar = Bar(this) { model.showOwn() }
    cover = Cover(this)
    root.addView(murmurFrame, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    root.addView(bar, FrameLayout.LayoutParams(MATCH_PARENT, WRAP_CONTENT, Gravity.TOP))
    root.addView(ownFrame, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    root.addView(cover, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT))
    setContentView(root)
    restyle()

    ViewCompat.setOnApplyWindowInsetsListener(root) { _, insets ->
      val edges = insets.getInsets(EDGES)
      bar.setPadding(edges.left, edges.top, edges.right, 0)
      // The page's column, which the cover's mark is centred in: an older web view's page is kept inside the bars too (fit).
      cover.column = if (webView < 144) edges else Insets.of(edges.left, 0, edges.right, 0)
      insets
    }
    ViewCompat.setOnApplyWindowInsetsListener(murmurFrame) { frame, insets -> fit(frame, insets, shown?.murmur, shown?.elsewhere != null) }
    ViewCompat.setOnApplyWindowInsetsListener(ownFrame) { frame, insets -> fit(frame, insets, shown?.own, false) }

    // Android's own splash is Murmur's colour alone (Theme.Murmur.Starting), and the system takes it down as the cover's
    // first frame draws: the same colour, with the mark on the wait's clock. (Not handed to the window to take down: that
    // waits on the main thread, busy making the first web view, and the splash would stand over the cover meanwhile.)
    splash.setKeepOnScreenCondition { false }
    // Made again while the process lived on (recreated or reopened from Recents): the pages open afresh, under the cover.
    if (model.shown.value.let { !it.covered && (it.murmur != null || it.own != null) }) model.windowMade()

    onBackPressedDispatcher.addCallback(this, back)
    // Only an intent that's new: made again after the process was ended, or opened from Recents, the window gets the one
    // that first opened it, which has been acted on already (a code used, a New chat opened).
    if (savedInstanceState == null && intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY == 0) take(intent)
    // The pages are made once the cover's first frame is on its way: the first web view a process makes ties up the main
    // thread for a moment (a second or more on a busy device), and the cover, the mark rising in it, is on screen meanwhile.
    model.shown.value.let { if (it.covered) cover.show(it.coveredSince, fade = false, waiting = it.murmur != null) }
    root.doOnPreDraw {
      Log.d(TAG, "The window's first frame at ${sinceLaunch()} ms")
      root.post {
        lifecycleScope.launch {
          repeatOnLifecycle(Lifecycle.State.CREATED) { model.shown.collect { render(it) } }
        }
      }
    }
    lifecycleScope.launch {
      repeatOnLifecycle(Lifecycle.State.STARTED) {
        Shape.layouts(this@MainActivity).collect { info ->
          layout = info
          // While developing: what androidx.window reports, as it reports it.
          if (BuildConfig.DEBUG) {
            Log.d(TAG, "Window layout: " + info.displayFeatures.joinToString { feature ->
              val fold = feature as? androidx.window.layout.FoldingFeature
              if (fold == null) "${feature.javaClass.simpleName} ${feature.bounds}"
              else "fold ${fold.bounds} ${fold.orientation} ${fold.state} separating=${fold.isSeparating} occlusion=${fold.occlusionType}"
            }.ifEmpty { "no features" })
          }
          pages().forEach { it.reshape() }
          cover.shape(info, pretend)
        }
      }
    }
  }

  override fun onNewIntent(intent: Intent) {
    super.onNewIntent(intent)
    take(intent)
  }

  /** A code to pair with, a tapped notification, or (while developing) a fold to pretend. */
  private fun take(intent: Intent) {
    if (BuildConfig.DEBUG) {
      intent.getStringExtra("fold")?.let { axis ->
        pretend = axis.takeIf { it == "vertical" || it == "horizontal" }
        pages().forEach { it.reshape() }
        cover.shape(layout, pretend)
      }
    }
    val data = intent.data
    when {
      intent.action == Intent.ACTION_VIEW && data?.scheme?.lowercase() == "murmur" -> model.take(data)
      // A notification: the chat it's about, in the Murmur that sent it (Notifications.kt). Reject forged third-party intents.
      intent.action == Notifier.OPEN -> {
        if (!Notifier.isOwnOpen(this, intent)) return
        Working.open(intent.identifier ?: return) { murmur, path ->
          if (!isDestroyed && model.relay.servers.any { it.id == murmur }) model.open(Push.place(path), murmur)
        }
      }
    }
  }

  override fun onStart() {
    super.onStart()
    model.foreground()
    standIn()
    Notifier.onTokenRefreshed = tokenRefreshed
    // Notifications may have been turned on or off in Settings meanwhile: Murmur's page looks again.
    notificationsChanged()
    // A question that came up while the window was away is put now.
    nextQuestion()
    // Back from a Custom Tab: the windows the page was holding for it are gone too.
    if (tabbed) {
      tabbed = false
      pages().forEach { it.closeWindows() }
    }
  }

  /**
   * Murmur's page as it was last seen, over the window until it has drawn again: a web view back on the screen draws
   * nothing at first, for as long as the device takes, and there would only be the window's own colour. (With the cover
   * up, that has the picture.)
   */
  private fun standIn() {
    val view = murmurView.takeIf { murmurOnScreen() } ?: return
    val frame = lastFrame?.toDrawable(resources) ?: return
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.VISUAL_STATE_CALLBACK)) return
    val done = { if (root.foreground === frame) root.foreground = null }
    root.foreground = frame
    WebViewCompat.postVisualStateCallback(view, 0) { done() }
    root.postDelayed(done, 5_000)
  }

  // Just for this trip away, in memory: the window shows its last frame until the
  // page has drawn again, or a new one has if Android ended its renderer.
  override fun onPause() {
    super.onPause()
    onRatingShown?.let { tell ->
      ratingShown = true
      tell()
    }
    lastFrame = null
    keepFrame()
    // And again while it can still be seen: a sign-in opens just as the page starts to say so, and a slow phone takes a
    // while to draw that. (Once the window has stopped there's nothing left to take.)
    for (later in listOf(500L, 1500L)) root.postDelayed({ if (lifecycle.currentState == Lifecycle.State.STARTED) keepFrame() }, later)
  }

  private fun keepFrame() {
    val view = murmurView ?: return
    if (!settled || !murmurOnScreen() || !root.isLaidOut || isFinishing) return
    val path = view.path
    val scale = minOf(1f, 2400f / maxOf(root.width, root.height))
    try {
      val frame = Bitmap.createBitmap((root.width * scale).roundToInt(), (root.height * scale).roundToInt(), Bitmap.Config.ARGB_8888)
      PixelCopy.request(window, frame, { result ->
        if (result == PixelCopy.SUCCESS && view === murmurView && path == view.path && !isDestroyed &&
          !lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)) lastFrame = frame
      }, root.handler)
    } catch (_: IllegalArgumentException) {
      // The window is already gone.
    }
  }

  override fun onResume() {
    super.onResume()
    // A renderer's loss may only be reported as the app comes back.
    val frame = lastFrame ?: return
    root.postDelayed({ if (lastFrame === frame) lastFrame = null }, 500)
  }

  override fun onStop() {
    super.onStop()
    model.callRequested = null
    // (Not a newer window's: Back, then straight back in, starts the new one before this one stops.)
    if (Notifier.onTokenRefreshed === tokenRefreshed) Notifier.onTokenRefreshed = null
    model.background()
  }

  override fun onDestroy() {
    super.onDestroy()
    // Whatever was waiting on the person's answer has its answer: no, as nobody can be asked now.
    val waiting = listOfNotNull(asking) + questions
    asking = null
    questions.clear()
    waiting.forEach { it.answered(false, false) }
    listOfNotNull(murmurView, ownView, leaving).forEach { it.destroy() }
  }

  override fun onConfigurationChanged(newConfig: Configuration) {
    super.onConfigurationChanged(newConfig)
    // Light or dark, the text size: the window isn't made again, so it's told. (Its last frame was of how it was before.)
    lastFrame = null
    root.foreground = null
    restyle()
    pages().forEach { it.rescale() }
    ViewCompat.requestApplyInsets(root)
  }

  // ── Drawing what the model says ───────────────────────────────────────────

  private fun pages(): List<PageView> = listOfNotNull(murmurView, ownView)

  private fun top(): PageView? = ownView ?: murmurView

  private fun render(next: Shown) {
    val before = shown
    shown = next
    // Each page is a web view of its own, with storage of its own: a different Murmur is a different one.
    if (next.murmur != before?.murmur) {
      lastFrame = null
      // The last picture is for the page it's of, built again where it was: not for a chat a notification opens meanwhile.
      if (next.murmur?.kind != before?.murmur?.kind || next.murmur?.path != murmurView?.path) cover.foreground = null
      murmurView?.let { gone(it) }
      murmurView = next.murmur?.let { page -> PageView(this, page).also { murmurFrame.addView(it, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)) } }
    }
    if (before != null && next.again != before.again) murmurView?.loadAgain()
    if (next.own != before?.own) {
      own(next, before)
      if (chromeDark != null && chromeDark != ownView) chromeDark = null
      bars()
    }
    else if (next.ownUp && before?.ownUp == false) rise()
    if (next.theme != before?.theme) restyle()
    bar.show(next.elsewhere)
    if (next.covered != before?.covered) cover(next, before == null)
    else if (next.covered && (next.murmur != null) != (before?.murmur != null)) cover.waiting(next.murmur != null)
    // The notifications question waits until Murmur itself is on screen (screen).
    if (next.murmur != before?.murmur) settled = false
    screen()
    if (before != null && next.asleep != before.asleep) {
      // Resting, not stopped: their timers run on, so a reply on its way finishes arriving.
      pages().forEach { if (next.asleep) it.onPause() else it.onResume() }
    }
    if (before != null && next.going != null && next.going != before.going) murmurView?.open(next.going)
    if (before == null || next.elsewhere != before.elsewhere || next.whole != before.whole || next.murmur != before.murmur || next.own != before.own) {
      ViewCompat.requestApplyInsets(root)
    }
    clear()
    updateBack()
  }

  /** What a forgotten Murmur kept here goes, once no web view is using it (a destroyed one lets go a moment later). */
  private fun clear(tries: Int = 1) {
    if (model.forgotten.isEmpty()) return
    Profiles.clear(model, listOfNotNull(murmurView, ownView, leaving).map { it.page.profile }.toSet()) { pages().forEach { it.loadAgain() } }
    if (model.forgotten.isNotEmpty() && tries > 0) root.postDelayed({ clear(tries - 1) }, 1_000)
  }

  /**
   * The app's own page comes up over Murmur once it has drawn, and goes back down, leaving Murmur where it was. To a
   * Murmur just chosen on it, it gives way, and is simply gone if the cover is over it by then. With animations off it
   * comes and goes at once.
   */
  private fun own(next: Shown, before: Shown?) {
    ownFrame.animate().cancel()
    ownFade.cancel()
    leaving?.let { gone(it) }
    leaving = null
    ownFrame.translationY = 0f
    ownFrame.translationZ = 0f
    ownFrame.alpha = 1f
    val page = next.own
    val old = ownView
    val still = !ValueAnimator.areAnimatorsEnabled()
    if (page == null) {
      ownView = null
      if (old == null) return
      // (One that never came up, nor had anything to come up over, just goes.)
      if (next.murmur == null || next.covered || before?.ownUp == false || !root.isLaidOut) return gone(old)
      leaving = old
      val done = {
        leaving?.let { gone(it) }
        leaving = null
        ownFrame.translationY = 0f
        ownFrame.alpha = 1f
      }
      if (next.chosen || still) ownFade.to(0f, FADE_MS, done)
      else ownFrame.animate().translationY(root.height.toFloat()).setDuration(SLIDE_MS).setInterpolator(EASE).withEndAction(done).start()
      return
    }
    ownView = PageView(this, page).also { ownFrame.addView(it, FrameLayout.LayoutParams(MATCH_PARENT, MATCH_PARENT)) }
    old?.let { gone(it) }
    // It waits behind Murmur until it has drawn (rise). Not below the screen, or see-through: Android never draws what
    // can't be seen there, so the page could never say that it had. (With no Murmur there, it's the only page there is.)
    if (!next.ownUp) ownFrame.translationZ = -1f
  }

  /** The app's own page has drawn: up it comes over Murmur, or with animations off it fades in. */
  private fun rise() {
    ownFrame.translationZ = 0f
    if (!root.isLaidOut) return
    if (ValueAnimator.areAnimatorsEnabled()) {
      ownFrame.translationY = root.height.toFloat()
      ownFrame.animate().translationY(0f).setDuration(SLIDE_MS).setInterpolator(EASE).start()
    } else {
      ownFrame.alpha = 0f
      ownFade.to(1f, FADE_MS)
    }
  }

  private fun gone(view: PageView) {
    (view.parent as? FrameLayout)?.removeView(view)
    view.destroy()
  }

  /** Murmur's colour over the page, on the wait's clock, or lifting from it. At the window's first frame it's there already. */
  private fun cover(next: Shown, first: Boolean) {
    if (!next.covered) return cover.lift()
    cover.show(next.coveredSince, fade = !first && cover.foreground == null, waiting = next.murmur != null)
    // Nothing to type into under it: a keyboard left up (a sign-in's password, just sent) goes down with it.
    currentFocus?.clearFocus()
    WindowInsetsControllerCompat(window, root).hide(WindowInsetsCompat.Type.ime())
  }

  private fun ownOverMurmur() = shown?.let { it.own != null && it.murmur != null } == true

  fun updateBack() {
    back.isEnabled = ownOverMurmur() || top()?.let { it.takesBack || it.canGoBack() } == true
  }

  /** Back, once the page itself has nothing to do with it. */
  private fun leave() {
    val page = top()
    if (ownOverMurmur()) model.leaveOwn()
    else if (page?.canGoBack() == true) page.goBack()
    else {
      back.isEnabled = false
      onBackPressedDispatcher.onBackPressed()
      updateBack()
    }
  }

  /**
   * Where a page sits. From WebView 144 the web view tells the page where the bars, the cutout and the keyboard are
   * (env(safe-area-inset-*), and the visual viewport), which is what Murmur's page lays itself out by: it gets the
   * whole window. An older web view is kept inside the bars and above the keyboard here instead, so nothing of the page
   * is ever under them. A page that hasn't said it lays itself out by the window's shape keeps between the sides
   * (a cutout, or the navigation bar in landscape), and a page under the bar starts below it. Whatever is padded for
   * here, the web view isn't told of again.
   */
  private fun fit(frame: View, insets: WindowInsetsCompat, page: Page?, under: Boolean): WindowInsetsCompat {
    val edges = insets.getInsets(EDGES)
    val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
    val whole = page != null && page.profile in shown?.whole.orEmpty()
    val top = if (under) edges.top + dp(BAR_DP) else 0
    val padded = if (webView < 144) {
      Insets.of(edges.left, maxOf(top, edges.top), edges.right, if (webView < 139) maxOf(edges.bottom, keyboard.bottom) else edges.bottom)
    } else {
      Insets.of(if (whole) 0 else edges.left, top, if (whole) 0 else edges.right, 0)
    }
    frame.setPadding(padded.left, padded.top, padded.right, padded.bottom)
    val told = WindowInsetsCompat.Builder(insets)
    for (type in listOf(
      WindowInsetsCompat.Type.statusBars(), WindowInsetsCompat.Type.navigationBars(), WindowInsetsCompat.Type.captionBar(),
      WindowInsetsCompat.Type.displayCutout(), WindowInsetsCompat.Type.ime(),
    )) {
      told.setInsets(type, Insets.max(Insets.subtract(insets.getInsets(type), padded), Insets.NONE))
    }
    return told.build()
  }

  /**
   * Light or dark, as the page chose (or the device, if it didn't): the window, the cover, the bar and the system
   * bars' icons. On Android 12 and later the system follows the page's choice for this app (Model.follow), so the
   * resources are already right; below that they're read in the page's choice.
   */
  private fun restyle() {
    val themed = themed()
    colors = Colors.of(themed)
    val dark = themed.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES
    val style = if (dark) SystemBarStyle.dark(Color.TRANSPARENT) else SystemBarStyle.light(Color.TRANSPARENT, Color.TRANSPARENT)
    enableEdgeToEdge(style, style)
    window.isNavigationBarContrastEnforced = false
    // (Once more after Android has taken the change in too: it sets the bars' icons back to what the window's theme
    // said when the window was made, which is the wrong half of the time.)
    themeDark = dark
    window.decorView.post { bars() }
    window.setBackgroundDrawable(colors.background.toDrawable())
    root.setBackgroundColor(colors.background)
    cover.setBackgroundColor(colors.background)
    cover.paint(themed)
    bar.paint(colors)
    listOfNotNull(murmurView, ownView, leaving).forEach { it.setBackgroundColor(if (it == chromeDark) Color.BLACK else colors.background) }
  }

  /** The theme is dark (restyle): the system bars' icons are light. */
  private var themeDark = false

  /** The app's own page that says what's behind the system bars is dark (`data-chrome`: the scanner's camera). */
  private var chromeDark: PageView? = null

  /** The system bars' icons: light over a dark theme, and over whatever the app's own page says is dark while it's up. */
  private fun bars() {
    val dark = themeDark || chromeDark != null && chromeDark == ownView
    WindowInsetsControllerCompat(window, window.decorView).run {
      isAppearanceLightStatusBars = !dark
      isAppearanceLightNavigationBars = !dark
    }
  }

  /**
   * The app's own page says what's behind the bars is dark, or no longer. The web view's own background goes dark with
   * it: a frame the web view draws before the page's own (coming back to the scanner from the home screen) is then the
   * scanner's black, not a flash of Murmur's light colour.
   */
  fun chrome(view: PageView, dark: Boolean) {
    if (dark) chromeDark = view else if (chromeDark == view) chromeDark = null
    view.setBackgroundColor(if (dark) Color.BLACK else colors.background)
    bars()
  }

  private fun themed(): Context {
    val theme = model.shown.value.theme
    if (theme == null || Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) return this
    val config = Configuration(resources.configuration)
    val night = if (theme == "dark") Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
    config.uiMode = config.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv() or night
    return createConfigurationContext(config)
  }

  private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

  // ── What the pages ask of the window ──────────────────────────────────────

  /** A page's renderer went away: it's built again where it was. */
  fun releaseMicrophone(view: PageView) {
    if (view !== murmurView) return
    val path = view.path
    murmurView = null
    gone(view)
    model.reopen(view.page, path)
  }

  fun rebuild(view: PageView) {
    if (view === murmurView && murmurOnScreen()) {
      // Its last frame stays until the new page has drawn. (It may be over the window already: standIn.)
      val frame = root.foreground ?: lastFrame?.toDrawable(resources)
      root.foreground = null
      cover.foreground = frame
    }
    model.reopen(view.page, view.path)
  }

  /** Google Play's page for this app, where it's updated (Bridge.updatable). */
  fun openStore() {
    try {
      startActivity(Intent(Intent.ACTION_VIEW, "market://details?id=$packageName".toUri()).setPackage(Bridge.PLAY))
    } catch (_: ActivityNotFoundException) {
      openOutside("https://play.google.com/store/apps/details?id=$packageName".toUri())
    }
  }

  /** A rating is being asked for, and whether this window has stepped back since: Google Play's card is a window over it. */
  private var rating = false
  private var ratingShown = false

  /**
   * Asks for a rating (the bridge's `rate`): Google Play's own card, over the app. Murmur's page decides when
   * (src/features/whats-new/rate.ts: after the news, read to the end, and never twice once the person chose to rate).
   * Play decides whether the card comes up at all (it keeps count), and doesn't say which it chose. So the window
   * watches for what a card does, which is to pause it and stay a while (`ratingCameUp`): when Play is done and
   * nothing like that happened, it opens Murmur's page in Play instead, since the person pressed Rate Murmur and
   * something has to come of it. `done` is called once, as the window is covered or as Play is opened.
   */
  fun rate(done: () -> Unit) {
    if (rating) return
    rating = true
    ratingShown = false
    var told = false
    val tell = { if (!told) { told = true; done() } }
    fun canShow() = !isFinishing && !isDestroyed && lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
    val end = { shown: Boolean ->
      rating = false
      onRatingShown = null
      if (!shown && canShow()) openStore()
      tell()
    }
    val reviews = ReviewManagerFactory.create(this)
    reviews.requestReviewFlow().addOnCompleteListener { request ->
      if (!request.isSuccessful || !canShow()) return@addOnCompleteListener end(false)
      onRatingShown = tell
      val began = SystemClock.elapsedRealtime()
      reviews.launchReviewFlow(this, request.result).addOnCompleteListener {
        end(ratingCameUp(ratingShown, SystemClock.elapsedRealtime() - began))
      }
    }
  }

  private var onRatingShown: (() -> Unit)? = null

  /** A link to another site, over the app, in the browser's Custom Tab: light or dark as the app is, with its title. */
  fun openTab(uri: Uri) {
    if (model.relay.comesBack(uri.toString())) SigningIn.begins(this)
    if (CustomTabsClient.getPackageName(this, null) == null) return openOutside(uri)
    val scheme = when (model.shown.value.theme) {
      "dark" -> CustomTabsIntent.COLOR_SCHEME_DARK
      "light" -> CustomTabsIntent.COLOR_SCHEME_LIGHT
      else -> CustomTabsIntent.COLOR_SCHEME_SYSTEM
    }
    try {
      CustomTabsIntent.Builder().setShowTitle(true).setColorScheme(scheme).build().launchUrl(this, uri)
      tabbed = true
    } catch (_: ActivityNotFoundException) {
      openOutside(uri)
    }
  }

  /** Something for another app: a browser, the phone, a mail app, a map. Quietly nothing if no app takes it. */
  fun openOutside(uri: Uri) {
    try {
      startActivity(Intent(Intent.ACTION_VIEW, uri))
    } catch (_: ActivityNotFoundException) {
    }
  }

  private fun question(permission: String, answered: (granted: Boolean, asked: Boolean) -> Unit) {
    if (isDestroyed) return answered(false, false)
    questions.addLast(Question(permission, answered))
    nextQuestion()
  }

  /** The next question, while the window is on screen: one asked while it's away waits for it to come back (onStart). */
  private fun nextQuestion() {
    if (asking != null || !lifecycle.currentState.isAtLeast(Lifecycle.State.STARTED)) return
    val next = questions.removeFirstOrNull() ?: return
    asking = next
    next.launched = true
    ask.launch(next.permission)
  }

  /** The camera for the app's own page: Android asks the person when they first open the scanner. */
  fun camera(answer: (Boolean) -> Unit) {
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) return answer(true)
    question(Manifest.permission.CAMERA) { granted, _ -> answer(granted) }
  }

  /** The microphone for the page: Android asks the person at the first call or dictation. */
  fun microphone(answer: (Boolean) -> Unit) {
    if (ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) return answer(true)
    question(Manifest.permission.RECORD_AUDIO) { granted, _ -> answer(granted) }
  }

  /**
   * Murmur is the page on screen: drawn, with nothing over it, and past its welcome (the notifications question waits
   * while the agents gather and through the first-run steps).
   */
  private fun murmurOnScreen(): Boolean {
    val shown = shown ?: return false
    return shown.murmur != null && shown.own == null && !shown.covered && shown.elsewhere == null && !welcome
  }

  /** Where Murmur's page is (its path), as it moves: in at its welcome, or out of it. */
  fun murmurAt(path: String, moved: Boolean) {
    if (moved) lastFrame = null
    val was = welcome
    welcome = path == "/welcome" || path.startsWith("/welcome/")
    if (welcome != was) Log.d(TAG, if (welcome) "Murmur's page is at its welcome" else "Murmur's page has left its welcome")
    screen()
  }

  /** Murmur's page says its own screens are up: the moment for the notifications question, once it's on screen. */
  fun settled(page: Page) {
    if (page != shown?.murmur || settled) return
    Log.d(TAG, "Murmur's page has settled")
    settled = true
    onScreen = false
    screen()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) callIfReady()
  }

  private fun callIfReady() {
    val page = model.callRequested ?: return
    if (page != shown?.murmur || !hasWindowFocus()) return
    if (welcome || shown?.elsewhere != null || getSystemService(KeyguardManager::class.java).isDeviceLocked) {
      model.callRequested = null
      return
    }
    if (!settled || !murmurOnScreen() || page.profile != model.relay.server?.id) return
    model.callRequested = null
    murmurView?.callAgent()
  }

  /**
   * Whenever Murmur's page comes on screen (drawn, nothing over it, past its welcome): settled, the notifications
   * question comes a moment later; not yet, a Murmur from before this app (one that hasn't said `whole()`) is asked
   * anyway a while later, since it never will say. Gone from the screen again before then, it waits for the next time. It's asked once, ever (askNotifications).
   */
  private fun screen() {
    callIfReady()
    val now = murmurOnScreen()
    if (now == onScreen) return
    onScreen = now
    root.removeCallbacks(notifications)
    root.removeCallbacks(unsaid)
    if (!now) return
    if (settled) root.postDelayed(notifications, QUIET_MS) else if (murmurView?.whole != true) root.postDelayed(unsaid, UNSAID_MS)
  }

  /**
   * Notifications, asked once, at the first open, so nothing interrupts later: it's the quiet one a call off the screen
   * shows (CallService). Then, once it's answered, the local network (askLocalNetwork). Whatever the answers, neither is
   * ever asked again by the app.
   */
  private fun askNotifications(userInitiated: Boolean = false) {
    if (isDestroyed) return
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      val granted = ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED
      val canAsk = !granted && (!model.askedNotifications || (userInitiated && shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS)))
      if (canAsk) {
        Log.d(TAG, "The notifications question")
        askingNotifications = true
        return question(Manifest.permission.POST_NOTIFICATIONS) { _, asked ->
          if (asked) model.askedNotifications = true
          askingNotifications = false
          val waiting = heard.toList()
          heard.clear()
          waiting.forEach { it() }
          notificationsChanged()
          askLocalNetwork()
        }
      }
      if (granted && !model.askedNotifications) model.askedNotifications = true
    }
    askLocalNetwork()
  }

  /** The notifications question is up, or waiting its turn. */
  private var askingNotifications = false
  /** What waits on its answer: the page's `request` (Notifications.kt). */
  private val heard = ArrayList<() -> Unit>()

  /**
   * The page's `request`: the question, if it hasn't been put (or if Android still allows asking again after a first
   * refusal, when the person asks for it), and then `done`.
   */
  fun requestNotifications(done: () -> Unit) {
    if (askingNotifications) {
      heard += done
      return
    }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
      ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED &&
      (!model.askedNotifications || shouldShowRequestPermissionRationale(Manifest.permission.POST_NOTIFICATIONS))
    ) {
      heard += done
      askNotifications(userInitiated = true)
      if (!askingNotifications) {
        heard.remove(done)
        done()
      }
      return
    }
    done()
  }

  /** What the device says about notifications may have changed: Murmur's page looks again (`murmur:notifications`). */
  private fun notificationsChanged() {
    if (Notifier.available) murmurView?.tell("murmur:notifications")
  }

  /**
   * The local network (Leave, in Network.kt), asked once, by itself, after the notifications question: the way to a
   * Murmur at home can then go straight across the home network. Nothing waits on it, and a no changes nothing.
   */
  private fun askLocalNetwork() {
    if (Build.VERSION.SDK_INT < 37 || model.askedLocalNetwork || isDestroyed) return
    if (Leave.granted(this)) {
      model.askedLocalNetwork = true
      return
    }
    Log.d(TAG, "The local network question")
    question(Leave.PERMISSION) { _, asked ->
      if (asked) model.askedLocalNetwork = true
    }
  }

  /** The window's colours, from the page's own tokens (res/values/colors.xml). */
  data class Colors(val background: Int, val ink: Int, val ink2: Int, val line: Int) {
    companion object {
      fun of(context: Context) = Colors(
        context.getColor(R.color.background), context.getColor(R.color.ink), context.getColor(R.color.ink_2), context.getColor(R.color.line),
      )
    }
  }

  private companion object {
    const val BAR_DP = 56
    const val SLIDE_MS = 400L
    /** The app's own page giving way to a Murmur just chosen on it. */
    const val FADE_MS = 240L
    /** How long after Murmur has settled on screen the notifications question waits: a beat, so it never lands mid-motion. */
    const val QUIET_MS = 1_500L
    /** How long a Murmur that never says it has settled is on screen before the notifications question comes anyway. */
    const val UNSAID_MS = 8_000L
    /** Murmur's own curve for sheets (--ease-sheet): quick away, slow to settle. */
    val EASE = PathInterpolator(0.32f, 0.72f, 0f, 1f)
    val EDGES = WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
  }
}

/**
 * Shown over a page that isn't Murmur's: one a page sent the window to on its way somewhere (a sign-in). It says whose
 * page this is, as a Custom Tab's bar does, and offers the way back: the close brings up the app's own page.
 */
@SuppressLint("ViewConstructor")
private class Bar(context: Context, cancel: () -> Unit) : FrameLayout(context) {
  private val close = ImageButton(context)
  private val lock = ImageView(context)
  private val host = TextView(context)
  private val hairline = View(context)
  private val group = LinearLayout(context)

  init {
    val density = resources.displayMetrics.density
    fun dp(value: Int) = (value * density).toInt()
    visibility = GONE
    close.setImageResource(R.drawable.ic_close)
    close.contentDescription = context.getString(R.string.cancel)
    val ripple = TypedValue()
    context.theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, ripple, true)
    close.setBackgroundResource(ripple.resourceId)
    close.setOnClickListener { cancel() }
    lock.setImageResource(R.drawable.ic_lock)
    lock.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    host.setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
    host.typeface = Typeface.create(Typeface.DEFAULT, 500, false)
    host.maxLines = 1
    host.ellipsize = TextUtils.TruncateAt.MIDDLE
    host.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO

    group.gravity = Gravity.CENTER_VERTICAL
    group.isFocusable = true
    group.addView(lock, LinearLayout.LayoutParams(dp(14), dp(14)).apply { marginEnd = dp(6) })
    group.addView(host, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f))

    val row = LinearLayout(context)
    row.gravity = Gravity.CENTER_VERTICAL
    row.addView(close, LinearLayout.LayoutParams(dp(48), dp(48)).apply { marginStart = dp(4); marginEnd = dp(8) })
    row.addView(group, LinearLayout.LayoutParams(0, WRAP_CONTENT, 1f).apply { marginEnd = dp(16) })
    addView(row, LayoutParams(MATCH_PARENT, dp(56)))
    addView(hairline, LayoutParams(MATCH_PARENT, 1, Gravity.BOTTOM))
  }

  fun show(elsewhere: Elsewhere?) {
    if (elsewhere == null) {
      if (isVisible) animate().alpha(0f).setDuration(200).withEndAction { isVisible = false }.start()
      return
    }
    host.text = elsewhere.host
    lock.isVisible = elsewhere.secure
    group.contentDescription = context.getString(R.string.signing_in_at, elsewhere.host)
    // (It may still be on its way out: asked for again by then, it stays.)
    if (!isVisible) {
      alpha = 0f
      isVisible = true
    }
    animate().alpha(1f).setDuration(200).start()
  }

  fun paint(colors: MainActivity.Colors) {
    setBackgroundColor(colors.background)
    host.setTextColor(colors.ink)
    close.imageTintList = ColorStateList.valueOf(colors.ink)
    lock.imageTintList = ColorStateList.valueOf(colors.ink2)
    hairline.setBackgroundColor(colors.line)
  }
}

/**
 * What's on screen until the page has drawn: Murmur's colour, and for a slow start the mark, rising in where the page's
 * own splash draws it (src/ui/splash.tsx and `.splash` in src/styles.css: across the page's column, 47% of the way
 * down, or on one page of a folding phone part open), so one becomes the other. The twin of MurmurApp.swift's Cover.
 */
@SuppressLint("ViewConstructor")
private class Cover(context: Context) : FrameLayout(context) {
  private val mark = ImageView(context)
  private val fade = Fade(this)
  /** When the wait began, in milliseconds since 1970: the clock the mark rises by (Model's `coveredSince`). */
  private var since = 0L
  /** Animations are off: the mark fades in, as the page's does with reduced motion, rather than rising. */
  private var still = false
  /** A Murmur is being waited on: only then is the mark drawn. */
  private var waiting = true

  /** The page's column: the window but for the sides that aren't the page's (a cutout, the navigation bar in landscape). */
  var column: Insets = Insets.NONE
    set(value) {
      if (value == field) return
      field = value
      requestLayout()
    }

  /** The window's layout as androidx.window last said, and (while developing) a fold to pretend: where a fold is. */
  private var layoutInfo: WindowLayoutInfo? = null
  private var pretend: String? = null

  fun shape(info: WindowLayoutInfo?, pretend: String?) {
    layoutInfo = info
    this.pretend = pretend
    requestLayout()
  }

  init {
    mark.importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    val density = resources.displayMetrics.density
    addView(mark, LayoutParams((MARK_W * density).roundToInt(), (MARK_H * density).roundToInt()))
    contentDescription = context.getString(R.string.loading)
    // (Never in the way of a tap: it's on its way out the moment there's something to tap.)
    isClickable = false
  }

  /** The mark in light or dark (`cover_mark`): its shadow is darker on a dark page, as the page's own is. */
  fun paint(themed: Context) {
    mark.setImageDrawable(themed.getDrawable(R.drawable.cover_mark))
  }

  override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
    val width = right - left
    val height = bottom - top
    val pageHeight = height - column.top - column.bottom
    val density = resources.displayMetrics.density
    // The fold, while a folding phone is part open, measured in this view as the page measures it in its own (Shape),
    // now that this view has its size: the mark stands on one page, never across it, where the page's loading mark
    // stands (`.splash` in src/styles.css).
    val fold = Shape.read(layoutInfo, this, pretend)
    // Like a book, centred on the right-hand page; like a laptop, a touch above the middle of the half that stands.
    val x = if (fold?.axis == "vertical") ((fold.start + fold.size) * density + width - column.right).toFloat() / 2 else column.left + (width - column.left - column.right) / 2f
    val y = if (fold?.axis == "horizontal") column.top + (fold.start * density).toFloat() * 0.47f else column.top + pageHeight * 0.47f
    val markLeft = (x - mark.layoutParams.width / 2f).roundToInt()
    val markTop = (y - mark.layoutParams.height / 2f).roundToInt()
    mark.layout(markLeft, markTop, markLeft + mark.layoutParams.width, markTop + mark.layoutParams.height)
  }

  /**
   * Up over the page, on the clock of a wait that began `since`. Fades in over what's there, unless it's the first frame.
   * The mark is there only while a Murmur is being `waiting` on: with none chosen yet the cover is the colour alone, out
   * of which the app's own page has the mark form.
   */
  fun show(since: Long, fade: Boolean, waiting: Boolean) {
    this.since = since
    this.waiting = waiting
    still = !ValueAnimator.areAnimatorsEnabled()
    visibility = VISIBLE
    if (fade) {
      if (this.fade.idle) alpha = 0f
      this.fade.to(1f, COVER_MS)
    } else {
      this.fade.cancel()
      alpha = 1f
    }
    tick()
  }

  fun lift() {
    fade.to(0f, COVER_MS) {
      visibility = GONE
      foreground = null
    }
  }

  /** A Murmur came to be waited on under the cover, or stopped being: the mark comes in on the same clock, or goes. */
  fun waiting(now: Boolean) {
    if (now == waiting) return
    waiting = now
    tick()
  }

  /**
   * The mark where the clock says, worked out afresh each frame: nothing for the first 0.35 seconds, then a rise over 0.7
   * on Murmur's curve (or with animations off a fade over 0.15, easing out), as `.splash-mark` in src/styles.css has
   * it. A wait already under way (a Murmur that began loading under the app's own page) is picked up where it is.
   */
  private fun tick() {
    mark.animate().cancel()
    if (visibility != VISIBLE) return
    if (!waiting) {
      mark.alpha = 0f
      return
    }
    val waited = System.currentTimeMillis() - since - DELAY_MS
    val rise = if (still) FADE_MS else RISE_MS
    // A rise still to come is handed to Android's animator, timed by the same clock, curve and numbers, so it goes on
    // while the main thread is busy making a web view. (Only at the usual animation speed, which it would scale.)
    if (!still && waited < 0 && Settings.Global.getFloat(context.contentResolver, Settings.Global.ANIMATOR_DURATION_SCALE, 1f) == 1f) {
      mark.alpha = 0f
      mark.scaleX = 0.94f
      mark.scaleY = 0.94f
      mark.translationY = 8 * resources.displayMetrics.density
      mark.animate().alpha(1f).scaleX(1f).scaleY(1f).translationY(0f).setStartDelay(-waited).setDuration(RISE_MS).setInterpolator(CURVE).start()
      return
    }
    val done = (if (still) FADE else CURVE).getInterpolation((waited.toFloat() / rise).coerceIn(0f, 1f))
    mark.alpha = done
    val scale = if (still) 1f else 0.94f + 0.06f * done
    mark.scaleX = scale
    mark.scaleY = scale
    mark.translationY = if (still) 0f else (1 - done) * 8 * resources.displayMetrics.density
    if (waited < rise) postOnAnimation { tick() }
  }

  private companion object {
    /** How long the cover takes to come or go. */
    const val COVER_MS = 240L
    /**
     * The mark's size: the page's, 69 by 48 (MurmurMark at size 48), with 4 around it for the shadow under its feet.
     * `cover_mark` is the page's own drawing of it (src/ui/brand.tsx), taken in Chrome at each density, light and dark.
     */
    const val MARK_W = 77f
    const val MARK_H = 56f
    const val DELAY_MS = 350L
    const val RISE_MS = 700L
    const val FADE_MS = 150L
    val CURVE = PathInterpolator(0.16f, 1f, 0.3f, 1f)
    val FADE = PathInterpolator(0f, 0f, 0.58f, 1f)
  }
}

/**
 * A fade that runs whatever Android's animation scale says: with animations off, what would move fades instead, as on
 * Murmur's own page, rather than jumping. Worked out from the clock each frame, easing out.
 */
private class Fade(private val view: View) {
  private var run = 0
  /** Not fading now. */
  var idle = true
    private set

  fun cancel() {
    run++
    idle = true
  }

  fun to(alpha: Float, ms: Long, then: (() -> Unit)? = null) {
    val mine = ++run
    idle = false
    val from = view.alpha
    val start = SystemClock.uptimeMillis()
    fun step() {
      if (mine != run) return
      val done = ((SystemClock.uptimeMillis() - start).toFloat() / ms).coerceIn(0f, 1f)
      view.alpha = from + (alpha - from) * EASE_OUT.getInterpolation(done)
      if (done < 1f) return view.postOnAnimation { step() }
      idle = true
      then?.invoke()
    }
    step()
  }

  private companion object {
    val EASE_OUT = PathInterpolator(0f, 0f, 0.58f, 1f)
  }
}

/** The least a rating card stays up: nobody reads and answers one faster. */
const val RATING_GLANCE_MS = 1500L

/**
 * Whether Google Play's rating card really came up. Play covers the window for a moment even when it has decided to
 * show nothing, so being covered isn't enough: a card stays until the person answers it.
 */
fun ratingCameUp(covered: Boolean, ms: Long) = covered && ms >= RATING_GLANCE_MS
