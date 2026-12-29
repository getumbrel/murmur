// What the window is showing, and the relay behind it.
// The twin of ios/Murmur/AppModel.swift.

package com.umbrel.murmur

import android.app.Application
import android.app.UiModeManager
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Point
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Settings
import android.view.WindowManager
import android.util.Log
import androidx.core.content.edit
import androidx.core.content.getSystemService
import com.umbrel.murmur.relay.Gate
import com.umbrel.murmur.relay.Push
import com.umbrel.murmur.relay.Relay
import com.umbrel.murmur.relay.Server
import com.umbrel.murmur.relay.ShellFiles
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import org.json.JSONObject
import java.io.File
import java.io.IOException

/** A page the window can be on: the app's own (the Murmurs this device knows), or one of the person's Murmurs. */
data class Page(
  val kind: Kind,
  /** Where in it to open: a path, with its query. */
  val path: String,
  /** Changes to open the same page afresh. */
  val turn: Int = 0,
) {
  sealed interface Kind {
    data object Shell : Kind

    /** By the Murmur's id, which never changes. */
    data class Murmur(val id: String) : Kind
  }

  /**
   * The web view's storage for this page (Profiles, in Page.kt): the same one every time for the same Murmur. Each has
   * its own, so one Murmur's chats, drafts and sign-in never meet another's, though all are at the same local address.
   */
  val profile: String
    get() = when (kind) {
      Kind.Shell -> "shell"
      is Kind.Murmur -> kind.id
    }
}

/** Whose page the window is on, when it isn't Murmur's: a sign-in somewhere a page sent it, say. */
data class Elsewhere(val host: String, val secure: Boolean)

/** A place Murmur's page is asked to go to by itself. Each time it's asked is its own (`turn`), the same place again included. */
data class Going(val path: String, val turn: Int)

/** Everything the window draws from. */
data class Shown(
  /** The person's Murmur, once this device has one. */
  val murmur: Page? = null,
  /** The app's own page, while it's up: before there's a Murmur, or over it, opened from Murmur's Settings. */
  val own: Page? = null,
  /** Murmur's colour is still over the page, until the page has drawn. */
  val covered: Boolean = true,
  /**
   * When that wait began, in milliseconds since 1970. It's the clock the cover's mark rises by, and Murmur's own splash
   * after it (the bridge's `coveredSince`), so the one becomes the other wherever the rise has got to.
   */
  val coveredSince: Long = launched,
  /** Over Murmur, the app's own page rises once it has drawn, not before: a page coming up empty is a blank moment. */
  val ownUp: Boolean = true,
  /**
   * The Murmur under the app's own page is one just chosen there: the page gives way to it, where from over a Murmur
   * that was already open it goes back down.
   */
  val chosen: Boolean = false,
  val elsewhere: Elsewhere? = null,
  /** Counts up when Murmur's page should be loaded again where it is. */
  val again: Int = 0,
  /** Where Murmur's page is asked to go, until it says whether it does (`went`). */
  val going: Going? = null,
  /** The page's own choice of light or dark (Settings › Appearance). Null follows the device. */
  val theme: String? = null,
  /** The pages (by their storage) that lay themselves out by the window's shape, so are given the whole window. */
  val whole: Set<String> = emptySet(),
  /** The app is off the screen and nothing needs its pages to run: they rest. */
  val asleep: Boolean = false,
)

/**
 * A phone or a tablet: one with a hinge is a phone, always; otherwise a tablet when the smaller side of the largest
 * window it can give is 600 dp or more.
 */
fun kind(hinge: Boolean, widthPx: Int, heightPx: Int, density: Float): String =
  if (!hinge && minOf(widthPx, heightPx) / density >= 600) "tablet" else "phone"

/**
 * What a Murmur's Settings lists this device as: the name the person gave it ("Pixel 9", "Craig’s phone"), else its
 * maker and model ("Samsung Galaxy S25"), else what it is ("Android phone"). A name that's a build's own word for itself
 * (an emulator's "sdk_gphone64_arm64") is no name to show anyone.
 */
fun deviceName(given: String?, maker: String, model: String, kind: String): String {
  val machine = Regex("^[A-Za-z0-9]+(_[A-Za-z0-9]+)+$")
  fun usable(name: String?) = name?.trim()?.takeIf { it.isNotEmpty() && !machine.matches(it) }
  usable(given)?.let { return it }
  val made = usable(model)
  if (made != null) {
    val by = maker.trim().replaceFirstChar { it.titlecase() }
    return if (by.isEmpty() || by.equals("unknown", true) || made.startsWith(by, ignoreCase = true)) made else "$by $made"
  }
  return "Android $kind"
}

class Model(private val app: Application) {
  val version: String = BuildConfig.VERSION_NAME

  private val prefs = app.getSharedPreferences("murmur", Context.MODE_PRIVATE)
  private val screen = Regex("/(?:agents|settings(?:/[^/]+)?|(?:agent|chats|made|group|project)/[^/]+|chat/[^/]+(?:/[^/]+){0,2})?")

  // The screen, saved as it changes, also survives Android ending the whole process. No sign-ins or one-time actions.
  private fun lastPath(id: String, fallback: String = "/") = prefs.getString("place.$id", null) ?: fallback

  fun remember(page: Page, path: String) {
    if (page != state.value.murmur || !screen.matches(path)) return
    prefs.edit { putString("place.${page.profile}", path) }
  }

  private val main = Handler(Looper.getMainLooper())

  val relay: Relay

  /** The way to a Murmur (Away.kt). */
  val carrier: Away

  /** What the pages share and save (Files.kt). */
  val files: Files

  private val state: MutableStateFlow<Shown>
  val shown: StateFlow<Shown>

  /** Only while the shortcut's window comes forward and its page loads. A page built in its place meanwhile makes the call. */
  var callRequested: Page? = null

  /** Storage of Murmurs this device has forgotten, removed once nothing is showing them (Profiles). */
  val forgotten: MutableSet<String> = prefs.getStringSet("forgotten", null).orEmpty().toMutableSet()

  /** The notifications question has been put, at the first open (MainActivity). It's never put again. */
  var askedNotifications: Boolean
    get() = prefs.getBoolean("askedNotifications", false)
    set(value) = prefs.edit { putBoolean("askedNotifications", value) }

  /** The local network question has been put, after the notifications one (MainActivity). It's never put again. */
  var askedLocalNetwork: Boolean
    get() = prefs.getBoolean("askedLocalNetwork", false)
    set(value) = prefs.edit { putBoolean("askedLocalNetwork", value) }

  /** How Murmur's page looks (its theme and text size, as it set them on itself), for the app's own page to match. */
  var look: Map<String, String> = prefs.getString("look", null)?.let { read(it) }.orEmpty()
    set(value) {
      if (value == field) return
      field = value
      prefs.edit { putString("look", JSONObject(value).toString()) }
      val theme = theme(value["theme"])
      if (theme == state.value.theme) return
      update { it.copy(theme = theme) }
      follow(theme)
    }

  private var turn = 0
  /** Murmur's page as it is now: when it began loading, and whether it has drawn (or never will). */
  private var began = launched
  private var drawn = false
  /** Murmur's page has painted something real (its first contentful paint), so showing it anyway shows something. */
  private var painted = false
  /** The app's own page is done with, and goes once the cover is over it (leaveOwn). */
  private var leaving = false
  /** Counts the times the cover has gone up, so a moment later it's known whether it's still the same wait. */
  private var coverings = 0
  /** The app is off the screen. */
  private var away = false
  /**
   * The app's windows that are on the screen. Usually one, but a new window is up before the one it replaces has stopped
   * (Back, then straight back in): only when the last one stops is the app off the screen.
   */
  private var windows = 0

  init {
    val storage = File(app.filesDir, "Murmur")
    relay = Relay(Relay.App("android", device(app), version, name(app)), assets(app), storage)
    relay.gate = Gate.ADDRESS
    // Assign `relay.carrier` before `carrier.ready` completes so the first page load never races against a null carrier.
    carrier = Away(app, storage) { relay.carrier = it }
    for (known in relay.servers) unforget(known.id)
    Network.watch(app, relay) { back ->
      main.post {
        if (relay.online() == false) carrier.stopPreconnecting()
        else if (windows > 0 || listeningIn) connect(if (back) Away.There.GOES else Away.There.MOVED)
      }
    }
    files = Files(app, relay)
    relay.own = files::take
    // Only this app's own process is served, once its web view is seen to connect from here (relay's `Relay.admits`).
    relay.admits = { socket -> checked(socket) }
    relay.onAdmission = { strict ->
      if (strict) Log.i(TAG, "The web view connects from this process: only this process reaches the relay from now on")
      else Log.w(TAG, "The web view connects from another process: the relay goes by its cookie alone this launch")
    }
    val first = relay.server
    state = MutableStateFlow(
      Shown(
        murmur = first?.let { Page(Page.Kind.Murmur(it.id), lastPath(it.id)) },
        own = if (first == null) Page(Page.Kind.Shell, "/__app/") else null,
        theme = theme(look["theme"]),
        whole = prefs.getStringSet("whole", null).orEmpty(),
      ),
    )
    shown = state.asStateFlow()
    unstick()
    relay.onServerChange = { server -> main.post { changed(server) } }
    relay.onSessionChange = Notifier::forget
    relay.onForgotten = { id -> main.post { forgot(id) } }
    relay.onReturn = { over -> main.post { if (over) SigningIn.over(app) else SigningIn.returns(app) } }
    // A request carried while the app is off the screen woke the carrier: it rests again a while later.
    carrier.opened = {
      main.post {
        if (away && !listeningIn && !main.hasCallbacks(rest)) {
          Log.d(TAG, "The carrier was used off the screen: it rests again in a while")
          restLater()
        }
      }
    }
    // Android doesn't take a sleeping app's listening socket back the way iOS does, so the relay is started once and
    // stays up for as long as the process lives: there's no stopping and starting it on every trip off the screen.
    listen()
    Files.tidy(app)
  }

  /** How long the process check takes, while developing: logged every 200 connections. */
  private var checks = 0
  private var checkNanos = 0L
  private var checkMost = 0L

  private fun checked(socket: java.net.Socket): Boolean {
    if (!BuildConfig.DEBUG) return OwnSockets.connects(socket)
    val started = System.nanoTime()
    val ours = OwnSockets.connects(socket)
    val took = System.nanoTime() - started
    synchronized(this) {
      checks++
      checkNanos += took
      checkMost = maxOf(checkMost, took)
      if (checks % 200 == 0) {
        val fds = java.io.File("/proc/self/fd").list()?.size ?: -1
        Log.d(TAG, "Process check, the last 200 connections: ${checkNanos / 200 / 1000} µs on average, ${checkMost / 1000} µs at most, $fds open files now")
        checkNanos = 0
        checkMost = 0
      }
    }
    if (!ours) Log.d(TAG, "A connection from outside this process")
    return ours
  }

  /** Starts the relay, if it isn't listening. True if it is now. */
  private fun listen(): Boolean {
    if (relay.port != 0) return true
    return try {
      relay.start()
      Log.i(TAG, "Listening at ${sinceLaunch()} ms")
      // Browser storage is filed by address: at another port the page has none of its kept chats or drafts this time.
      if (relay.port != Relay.PORT) Log.w(TAG, "Listening at another port than usual: the page’s storage there is new")
      true
    } catch (_: IOException) {
      Log.e(TAG, "No port to listen on")
      false
    }
  }

  // ── Which page ────────────────────────────────────────────────────────────

  private fun next(kind: Page.Kind, path: String): Page = Page(kind, path, ++turn)

  /** Every change to what's shown comes through here: a different page of Murmur's is a new wait, and hasn't drawn. */
  private fun update(change: (Shown) -> Shown) {
    val before = state.value.murmur
    state.update { was -> change(was).let { if (it.murmur == was.murmur) it else it.copy(going = null) } }
    val now = state.value.murmur
    if (now != before) {
      callRequested = if (callRequested != null && now?.kind == before?.kind) now else null
      drawn = false
      painted = false
      began = System.currentTimeMillis()
    }
  }

  /**
   * Brings up the app's own page: the Murmurs this device knows, and connecting to another. Murmur stays as it is
   * underneath. A second tap finds it on its way. Asked for as it leaves, it comes back.
   */
  fun showOwn(path: String = "/__app/") {
    if (state.value.own == null || leaving) bringOwn(path)
  }

  private fun bringOwn(path: String) {
    callRequested = null
    leaving = false
    update { it.copy(own = next(Page.Kind.Shell, path), ownUp = if (it.own == null) it.murmur == null else it.ownUp, chosen = false) }
  }

  fun callAgent() {
    leaveOwn()
    val shown = state.value
    val server = relay.server
    callRequested = shown.murmur?.takeIf { shown.elsewhere == null && server != null && it.kind == Page.Kind.Murmur(server.id) }
  }

  /** The app's own page is done with. Back to the Murmur that was there, as it was, or on to the one just chosen. */
  fun leaveOwn(path: String = "/") {
    val server = relay.server ?: return
    if (state.value.own == null || leaving) return
    val kind = Page.Kind.Murmur(server.id)
    if (state.value.murmur?.kind != kind) update { it.copy(elsewhere = null, chosen = true, murmur = next(kind, path)) }
    // The one just chosen has been loading under this page since it was (changed), so it's usually there. If it hasn't
    // drawn yet, the cover takes the rest of the wait on the clock of that loading, and this page goes once it's under it.
    val murmur = state.value.murmur
    if (murmur == null || drawn || state.value.elsewhere != null) {
      Log.d(TAG, "The app's own page gives way to Murmur")
      return update { it.copy(own = null) }
    }
    Log.d(TAG, "Murmur hasn't drawn yet: the cover takes the rest of its wait, ${System.currentTimeMillis() - began} ms in")
    cover(began)
    leaving = true
    main.postDelayed({ if (leaving && state.value.murmur == murmur) left() }, UNDER_MS)
  }

  private fun left() {
    leaving = false
    update { it.copy(own = null) }
  }

  /**
   * A code from a Murmur's Settings (Anywhere › Add a device), opened from a link or scanned: the app's own page takes it
   * from there, as if it had been pasted in.
   */
  fun take(code: Uri) {
    if (code.scheme?.lowercase() != "murmur" || code.host?.lowercase() != "anywhere") return
    bringOwn("/__app/?code=" + Uri.encode(code.toString()))
  }

  /**
   * Opens a place in Murmur from outside it: the launcher's New chat or a tapped notification. The page that's there goes
   * to it by itself, at once. Only when there's none, or it can't (`went`), is one loaded there, under the cover.
   */
  fun open(path: String, id: String? = null) {
    val normalized = path.substringBefore('?').substringBefore('#').lowercase()
    if (normalized == "/__app" || normalized.startsWith("/__app/")) return
    if (id != null && !relay.choose(id)) return
    val server = relay.server ?: return
    val going = Going(Push.place(path), ++turn)
    unforget(server.id)
    val now = state.value
    val there = drawn && !now.covered && now.elsewhere == null && now.murmur?.kind == Page.Kind.Murmur(server.id) && now.murmur !in lost
    callRequested = null
    if (!there) return anew(Page.Kind.Murmur(server.id), going.path)
    leaveOwn()
    update { it.copy(going = going) }
  }

  /** Whether Murmur's page went where it was asked to. If it didn't, it's loaded anew there. */
  fun went(going: Going, did: Boolean) {
    val page = state.value.murmur
    if (going != state.value.going || page == null) return
    if (did) update { it.copy(going = null) } else anew(page.kind, going.path)
  }

  private fun anew(kind: Page.Kind, path: String) {
    cover()
    leaving = false
    update { it.copy(elsewhere = null, murmur = next(kind, path), own = null) }
  }

  /**
   * A new window, its pages opened afresh: the process lived on while the person was away from it (swiped from Recents,
   * say) and is back. The cover goes up over them as at a launch, and the app's own page, over Murmur, rises once drawn.
   */
  fun windowMade() {
    cover()
    update {
      it.copy(
        murmur = it.murmur?.let { page -> next(page.kind, it.going?.path ?: lastPath(page.profile, page.path)) },
        own = it.own?.let { page -> next(page.kind, page.path) },
        ownUp = it.own == null || it.murmur == null,
      )
    }
  }

  /** When pages' renderers went away lately, by the page's storage. */
  private val ended = HashMap<String, ArrayDeque<Long>>()

  /** Pages that lost theirs with the app off the screen, and where each of them was. */
  private val lost = LinkedHashMap<Page, String>()

  /**
   * The page's renderer was ended by Android: it's built again where it was. A page that ends its renderer again and
   * again (more than three times in a minute) isn't: Murmur's page gives way to the app's own, where opening Murmur
   * again is the person's choice; the app's own page, over Murmur, just goes.
   *
   * With the app off the screen it's Android that's short of memory, not the page that's at fault, and the next renderer
   * would be the first to go again: the page is built once the app is back (foreground).
   */
  fun reopen(page: Page, path: String) {
    if (state.value.asleep) {
      lost[page] = path
      return
    }
    // (The clock that counts a phone's sleep: by one that doesn't, a whole night can pass for less than a minute.)
    val now = SystemClock.elapsedRealtime()
    val times = ended.getOrPut(page.profile) { ArrayDeque() }
    times.addLast(now)
    while (now - times.first() > 60_000) times.removeFirst()
    val again = times.size <= REBUILDS
    if (!again) Log.w(TAG, "A page keeps ending its renderer: it isn't built again")
    build(page, path, again)
  }

  private fun build(page: Page, path: String, again: Boolean) {
    if (page == state.value.murmur && again) cover()
    update {
      when {
        page == it.murmur && again -> it.copy(murmur = next(page.kind, it.going?.path ?: path))
        page == it.murmur -> it.copy(covered = false, elsewhere = null, murmur = null, own = it.own ?: next(Page.Kind.Shell, "/__app/"))
        page == it.own && again -> it.copy(own = next(page.kind, path))
        page == it.own && it.murmur != null -> it.copy(own = null)
        else -> it
      }
    }
  }

  private fun changed(server: Server?) {
    carrier.stopPreconnecting()
    Working.caughtUp()
    if (server == null) {
      // The last one forgotten: nothing to show but the app's own page, which is where it was forgotten.
      update { it.copy(murmur = null, elsewhere = null, own = it.own ?: next(Page.Kind.Shell, "/__app/"), ownUp = true) }
      return
    }
    unforget(server.id)
    // A Murmur chosen on the app's own page starts loading under it at once, so it's there, or nearly, by the time that
    // page is done with (leaveOwn).
    if (state.value.own != null && state.value.murmur?.kind != Page.Kind.Murmur(server.id)) {
      update { it.copy(elsewhere = null, chosen = true, murmur = next(Page.Kind.Murmur(server.id), "/")) }
    }
  }

  /** A Murmur was re-paired or opened: clear any pending deletion/wipe marker for its WebView profile. */
  private fun unforget(id: String) {
    Profiles.unforget(id)
    if (forgotten.remove(id)) prefs.edit { putStringSet("forgotten", forgotten.toSet()) }
  }

  /**
   * A Murmur forgotten takes what this device kept of it along: its chats as last seen, its drafts, its sign-in. (Opening
   * another of the Murmurs this device knows takes nothing from the one that was open.)
   */
  private fun forgot(id: String) {
    prefs.edit { remove("place.$id") }
    // onSessionChange already retired its notifications and keys.
    val page = Page(Page.Kind.Murmur(id), "/")
    forgotten.add(page.profile)
    prefs.edit { putStringSet("forgotten", forgotten.toSet()) }
    whole(page.profile, false)
    update {
      when {
        it.murmur?.kind != page.kind -> it
        // Let go of from under the person (that Murmur removed this device: Relay.wasRemoved), not on the app's own page:
        // that page comes up in its place and says so, and any other Murmur this device knows loads under it (changed).
        it.own == null -> {
          leaving = false
          it.copy(murmur = null, elsewhere = null, own = next(Page.Kind.Shell, "/__app/"), ownUp = true, chosen = false)
        }
        else -> it.copy(murmur = null, elsewhere = null)
      }
    }
  }

  /** A forgotten Murmur's storage is gone (Profiles). */
  fun cleared(profile: String) {
    forgotten.remove(profile)
    prefs.edit { putStringSet("forgotten", forgotten.toSet()) }
  }

  // ── What the pages say ────────────────────────────────────────────────────

  /** Murmur's page is about to load in its window. Says when the wait for it began: the clock its splash keeps. */
  fun loading(page: Page): Long {
    if (page != state.value.murmur) return System.currentTimeMillis()
    began = if (state.value.covered) state.value.coveredSince else System.currentTimeMillis()
    return began
  }

  /** A page is on screen as far as it's going to be: it has drawn, or it never will. */
  fun shown(page: Page) {
    val now = state.value
    when (page.kind) {
      is Page.Kind.Murmur -> {
        if (page != now.murmur) return
        drawn = true
        if (leaving) left()
        uncover()
      }
      Page.Kind.Shell -> {
        if (page != now.own) return
        update { it.copy(ownUp = true) }
        // (Over Murmur, the cover isn't this page's to lift.)
        if (now.murmur == null) uncover()
      }
    }
  }

  /**
   * The app's own page has painted anything at all. With no Murmur chosen the cover is Murmur's colour alone, which is
   * what the page paints first, so it goes now, and the page's opening (the flock rising) is seen from its first frame.
   */
  fun painted(page: Page) {
    val now = state.value
    if (page == now.murmur) painted = true
    if (page != now.own || now.murmur != null) return
    uncover()
  }

  /**
   * A page hasn't said it has drawn in the moment it's given (Page's timer): it's shown anyway. Except Murmur's page
   * while it hasn't painted anything at all: that would only take the cover's mark away for an empty page, so the cover
   * waits on, until it paints or a long while has gone by.
   */
  fun late(page: Page, since: Long = System.currentTimeMillis()) {
    if (page == state.value.murmur && !painted && System.currentTimeMillis() - since < STUCK_MS) {
      main.postDelayed({ late(page, since) }, 1_000)
      return
    }
    shown(page)
  }

  /** Puts Murmur's colour over its page while it loads, on the clock of that wait. */
  fun cover(since: Long = System.currentTimeMillis()) {
    if (state.value.covered) return
    update { it.copy(covered = true, coveredSince = since) }
    unstick()
  }

  /** The cover is never stuck: a page that never says it has drawn (it couldn't load) is shown anyway after a moment. */
  private fun unstick() {
    val wait = ++coverings
    val since = System.currentTimeMillis()
    lateally(wait, since, SHOWN_MS)
  }

  /** The cover's own moment: shown anyway, but not onto a Murmur page that hasn't painted at all (late), within reason. */
  private fun lateally(wait: Int, since: Long, delay: Long) {
    main.postDelayed({
      val now = state.value
      if (wait != coverings || !now.covered) return@postDelayed
      if (now.murmur != null && !painted && System.currentTimeMillis() - since < STUCK_MS) return@postDelayed lateally(wait, since, 1_000)
      Log.w(TAG, "The page never said it drew: shown anyway")
      now.murmur?.let { shown(it) } ?: now.own?.let { shown(it) }
      uncover()
    }, delay)
  }

  private fun uncover() {
    if (!state.value.covered) return
    Log.i(TAG, "Page shown at ${sinceLaunch()} ms")
    update { it.copy(covered = false) }
  }

  /** Whose page the window is on: null back at the local address. */
  fun moved(elsewhere: Elsewhere?) {
    if (state.value.elsewhere == elsewhere) return
    update { it.copy(elsewhere = elsewhere) }
  }

  /** Someone else's page (a sign-in a page sent the window to) is on screen: nothing of Murmur's to wait for, so the cover lifts. */
  fun elsewhereShown() {
    if (state.value.elsewhere == null) return
    if (leaving) left()
    uncover()
  }

  fun whole(profile: String, yes: Boolean) {
    val whole = if (yes) state.value.whole + profile else state.value.whole - profile
    if (whole == state.value.whole) return
    prefs.edit { putStringSet("whole", whole) }
    update { it.copy(whole = whole) }
  }

  /**
   * The page has the microphone: a call, or a message being spoken. With the app off the screen it goes on, so a
   * foreground service keeps the process (CallService), the pages keep running and the carrier stays up.
   */
  var listeningIn: Boolean = false
    set(value) {
      if (value == field) return
      field = value
      Log.d(TAG, "Page ${if (value) "has" else "let go of"} the microphone")
      if (value) {
        CallService.start(app, inForeground = !away)
        main.removeCallbacks(rest)
      } else {
        CallService.stop()
        if (away) {
          carrier.stopPreconnecting()
          restLater()
        }
      }
      update { it.copy(asleep = away && !value) }
    }

  // ── Coming and going ──────────────────────────────────────────────────────

  private val rest = Runnable {
    Log.d(TAG, "The carrier rests")
    carrier.rest()
  }

  /** When the carrier is due its rest, by the clock that counts a phone's sleep. */
  private var restsAt = Long.MAX_VALUE

  /** The handler's clock stops while the phone sleeps, so it may not get to it. Then the carrier starts anew when the app is back. */
  private fun restLater() {
    restsAt = SystemClock.elapsedRealtime() + REST_MS
    main.postDelayed(rest, REST_MS)
  }

  /** A connection that works, ready for the page (Away.preconnect). A call keeps the one it's going over. */
  private fun connect(there: Away.There) = carrier.preconnect(relay, if (listeningIn) Away.There.STAYS else there)

  /** A window is on the screen (its onStart). */
  fun foreground() {
    windows++
    away = false
    Notifier.inFront = true
    main.removeCallbacks(rest)
    if (windows == 1) connect(if (SystemClock.elapsedRealtime() < restsAt) Away.There.ASKED else Away.There.GOES)
    restsAt = Long.MAX_VALUE
    if (listeningIn && !CallService.isRunning) CallService.start(app, inForeground = true)
    // Every port it tries was taken at launch: tried again, and the pages opened afresh at the address it has now.
    if (relay.port == 0 && listen()) {
      update { it.copy(murmur = it.murmur?.let { page -> next(page.kind, page.path) }, own = it.own?.let { page -> next(page.kind, page.path) }) }
    }
    lost.forEach { (page, path) -> build(page, path, again = true) }
    lost.clear()
    update { it.copy(asleep = false) }
    // The live cards (Working.kt) learn the app is on the screen.
    Working.front()
  }

  /**
   * A window has left the screen (its onStop). Once none is left, the pages rest, and so does the carrier a little later,
   * unless a call is going on.
   */
  fun background() {
    windows = maxOf(0, windows - 1)
    if (windows > 0) return
    away = true
    Notifier.inFront = false
    // And that it's off it.
    Working.away()
    Log.d(TAG, "Off the screen${if (listeningIn) ", with the microphone" else ""}")
    if (listeningIn) return
    carrier.stopPreconnecting()
    restLater()
    update { it.copy(asleep = true) }
  }

  /**
   * The page's choice of light or dark, for the whole app: on Android 12 and later the system's own setting for this
   * app, so the page's `prefers-color-scheme`, the system bars and the window all agree with it. (Below that the window
   * follows it by itself, MainActivity.)
   */
  private fun follow(theme: String?) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    val mode = when (theme) {
      "light" -> UiModeManager.MODE_NIGHT_NO
      "dark" -> UiModeManager.MODE_NIGHT_YES
      else -> UiModeManager.MODE_NIGHT_AUTO
    }
    app.getSystemService<UiModeManager>()?.setApplicationNightMode(mode)
  }

  private companion object {
    /** How long after the app leaves the screen its carrier lets its connections go. */
    const val REST_MS = 30_000L

    /** How many times in a minute a page is built again after its renderer went away. */
    const val REBUILDS = 3

    /** How long the cover takes to come up over the app's own page, which then goes from under it (MainActivity's cover). */
    const val UNDER_MS = 260L

    /** How long a page has to say it has drawn before it's shown anyway. */
    const val SHOWN_MS = 5_000L

    /** How long the cover waits on a Murmur page that hasn't painted anything at all, before it goes anyway. */
    const val STUCK_MS = 20_000L

    fun theme(value: String?): String? = value?.takeIf { it == "light" || it == "dark" }

    fun read(json: String): Map<String, String>? = runCatching {
      val value = JSONObject(json)
      value.keys().asSequence().associateWith { value.getString(it) }
    }.getOrNull()

    /**
     * The kind of device, in the page's words, decided once from the device itself rather than from whatever window the
     * app happens to start in: a phone that folds is still a phone to the person holding it, opened or not, and a tablet
     * is a tablet even when the app starts in half its screen.
     */
    fun device(context: Context): String {
      val hinge = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && context.packageManager.hasSystemFeature(PackageManager.FEATURE_SENSOR_HINGE_ANGLE)
      val (width, height) = largest(context)
      return kind(hinge, width, height, context.resources.displayMetrics.density)
    }

    /** The largest window the device can give, in pixels: the whole screen, whatever the app's own window is now. */
    private fun largest(context: Context): Pair<Int, Int> {
      val windows = context.getSystemService<WindowManager>() ?: return 0 to 0
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val bounds = windows.maximumWindowMetrics.bounds
        return bounds.width() to bounds.height()
      }
      val size = Point()
      @Suppress("DEPRECATION")
      windows.defaultDisplay.getRealSize(size)
      return size.x to size.y
    }

    /** What a Murmur's Settings lists this device as (deviceName). */
    fun name(context: Context): String =
      deviceName(Settings.Global.getString(context.contentResolver, Settings.Global.DEVICE_NAME), Build.MANUFACTURER ?: "", Build.MODEL ?: "", device(context))

    /** The app's own page, as `npm run android:shell` built it into the app's assets. */
    fun assets(context: Context): ShellFiles = ShellFiles { path ->
      try {
        context.assets.open("shell$path").use { it.readBytes() }
      } catch (_: IOException) {
        null
      }
    }
  }
}
