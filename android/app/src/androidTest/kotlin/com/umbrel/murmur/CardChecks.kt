// Run on an empty debug installation with the microphone and notifications
// granted. Both destinations live on this device, with different cookies.
package com.umbrel.murmur

import android.app.*
import android.content.Intent
import android.content.res.Configuration
import android.graphics.BitmapFactory
import android.graphics.drawable.BitmapDrawable
import android.os.Bundle
import android.webkit.WebView
import android.widget.FrameLayout
import com.umbrel.murmur.relay.*
import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.*
import kotlin.concurrent.thread

class CardChecks : Instrumentation() {
  private val app get() = targetContext.applicationContext as MurmurApp
  private val relay get() = app.model.relay
  private val manager get() = app.getSystemService(NotificationManager::class.java)
  private val key = "GaacFopSvkYJZUPwOkndbtxDH6PlNs3R2Xr8DtqE480"
  private val target = Target("home", "murmur:chat:same", "/chat/default/same")
  private val agent = Agent("default", "Hermes", 278.0, "default")
  private val t get() = System.currentTimeMillis()
  private lateinit var window: MainActivity
  private fun record(message: String) = sendStatus(0, Bundle().apply { putString("stream", "$message\n") })
  private fun <T> ui(action: () -> T): T {
    val task = FutureTask(action)
    runOnMainSync(task)
    return task.get()
  }
  private fun until(label: String, timeout: Long = 12_000, ready: () -> Boolean) {
    val end = t + timeout
    while (!ready()) {
      check(t < end) { label }
      Thread.sleep(100)
    }
  }

  private var restart: String? = null
  private var locks = false
  private var shortcuts = false

  override fun onCreate(arguments: Bundle?) {
    restart = arguments?.getString("restart")
    locks = arguments?.getString("locks") == "yes"
    shortcuts = arguments?.getString("shortcuts") == "yes"
    super.onCreate(arguments)
    start()
  }

  override fun onStart() {
    try {
      waitForIdleSync()
      check(BuildConfig.DEBUG && !Notifier.available && relay.servers.isEmpty())
      if (!locks) until("phone unlocked", 30_000) { Press.Allow.allowed(app) }
      window = startActivitySync(Intent(app, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) as MainActivity
      app.model.carrier.ready.get(20, TimeUnit.SECONDS)
      if (shortcuts) {
        ratingWhileAway()
        shortcut()
        opening()
        replaced()
        finish(Activity.RESULT_OK, Bundle().apply { putString("stream", "Passed") })
        return
      }
      restart?.let {
        registration(it)
        finish(Activity.RESULT_OK, Bundle().apply { putString("stream", "Passed") })
        return
      }
      Working.forget("example")
      Working.delivered()
      if (!locks) {
        // The launch cover can time out while the first renderer is
        // still starting. Let the page finish before timing either wait.
        val own = MainActivity::class.java.getDeclaredField("ownView").apply { isAccessible = true }
        until("first page ready", 60_000) {
          val view = ui { own.get(window) as? PageView }
          view != null && view.js("document.readyState === 'complete' && !!document.body?.innerText.trim()") == "true"
        }
        record("First page ready")
        resize()
        pixels()
        owners()
      }
      destinations()
      if (!locks) page()
      finish(Activity.RESULT_OK, Bundle().apply { putString("stream", "Passed") })
    } catch (failure: Throwable) {
      finish(Activity.RESULT_CANCELED, Bundle().apply { putString("stream", failure.stackTraceToString()) })
    }
  }

  private fun ratingWhileAway() {
    val store = addMonitor(android.content.IntentFilter(Intent.ACTION_VIEW).apply {
      addDataScheme("market")
      addDataScheme("https")
    }, null, true)
    val done = CountDownLatch(1)
    ui {
      window.rate { done.countDown() }
      callActivityOnPause(window)
    }
    check(done.await(10, TimeUnit.SECONDS))
    check(store.hits == 0)
    removeMonitor(store)
    ui { callActivityOnResume(window) }
  }

  private fun shortcut() = ui {
    val model = app.model
    model.callAgent()
    check(model.callRequested == null)
    @Suppress("UNCHECKED_CAST")
    val known = Relay::class.java.getDeclaredField("known").apply { isAccessible = true }.get(relay) as MutableList<Server>
    val first = "a".repeat(64)
    val second = "b".repeat(64)
    for (id in listOf(first, second)) known.add(Server(Remote(id, port = 12345)))
    model.open("/", first)
    model.showOwn()
    check(relay.choose(second))
    // The shortcut arrives before the window hears about the choice.
    check(model.shown.value.murmur?.profile == first)
    model.callAgent()
    check(model.callRequested?.profile == second && model.callRequested == model.shown.value.murmur)
    model.showOwn()
    check(model.callRequested == null)
    model.moved(Elsewhere("example.org", true))
    model.callAgent()
    check(model.callRequested == null)
  }

  private fun opening() = ui {
    val model = app.model
    model.moved(null)
    model.leaveOwn()
    val page = checkNotNull(model.shown.value.murmur)
    model.open("/new")
    check(model.shown.value.murmur != page) { "a page still on its way is loaded anew" }
    val there = checkNotNull(model.shown.value.murmur)
    model.shown(there)
    model.showOwn()
    model.open("/chat/default/a")
    check(model.shown.value.run { murmur == there && own == null && !covered && going?.path == "/chat/default/a" })
    model.went(checkNotNull(model.shown.value.going), true)
    check(model.shown.value.run { murmur == there && going == null })
    model.open("/chat/default/b")
    val going = checkNotNull(model.shown.value.going)
    model.went(going, false)
    val anew = model.shown.value
    check(anew.murmur != there && anew.murmur?.path == "/chat/default/b" && anew.covered && anew.going == null)
    // The wait for its answer runs out too: that's no second time.
    model.went(going, false)
    check(model.shown.value == anew)
  }

  // The page a call was asked of can be gone before it's there to call.
  private fun replaced() = ui {
    val model = app.model
    val page = checkNotNull(model.shown.value.murmur)
    fun calls() = model.callRequested != null && model.callRequested == model.shown.value.murmur
    // Android ended its renderer with the app off the screen.
    model.background()
    model.reopen(page, "/chat/default/a")
    model.callAgent()
    model.foreground()
    check(model.shown.value.murmur != page && calls())
    // Its window was closed, and there's a new one.
    model.windowMade()
    check(calls())
    // A notification tapped meanwhile is asked for last.
    model.open("/chat/default/b")
    check(model.callRequested == null)
  }

  // Run with -e restart before, kill this process when the wait is
  // posted and run again with -e restart after on the same installation.
  private fun registration(phase: String) {
    val id = "example"
    val slot = target.slot(id)
    fun saved() = CardBook(app).load { error("lost record") }[slot]
    if (phase == "before") {
      val now = t
      val fields = """"agent":{"name":"Hermes","id":"default","hue":278},"tag":"${target.tag}",
        "href":"${target.path}","hermes":"home","since":$now"""
      Working.page(id, "pending", listOf("""{$fields,"state":"working","rev":$now}"""), false, Notifier.generation(id))
      Working.away()
      until("requested") { saved()?.subscription?.state == Registration.Asked }
      Working.push(id, """{$fields,"state":"waiting","until":${now/1000+600},"rev":${now+1},
        "detail":{"v":1,"wait":{"id":"AAAAAAAAAAAAAAAAAAAAAA"}}}""")
    } else check(phase == "after")
    until("stored wait") { saved()?.work?.state == State.Waiting && note(id) != null }
    val cold = saved()!!
    check(cold.subscription?.state == Registration.Asked && cold.work!!.wait == null)
    check(note(id)!!.actions.isNullOrEmpty())
    record("$phase pid ${android.os.Process.myPid()} requested wait ${cold.order.rev}, no controls")
    if (phase == "before") Thread.sleep(30_000)
    else {
      Working.push(id, """{"state":"gone","tag":"${target.tag}","hermes":"home","rev":${cold.order.rev+1}}""")
      until("withdrawal") { note(id) == null && saved()?.order?.rev == cold.order.rev + 1 }
    }
  }

  // Let a posted intent arrive before Android's configuration callback.
  // The receiver must retire its own buttons even in that window.
  @Suppress("DEPRECATION")
  private fun resize() {
    val resources = app.resources
    val saved = Configuration(resources.configuration)
    check(Press.Allow.allowed(app)) { "Resize needs an unlocked phone" }
    val time = t
    val offer = Work(agent, target, time, null, time, State.Asking, Question(key, "pwd", true), null, null)
    Working.example(offer)
    until("resize offer") { note("example")?.actions?.size == 2 }
    val button = note("example")!!.actions.last().actionIntent
    try {
      ui { resources.updateConfiguration(Configuration(saved).apply { fontScale = 2f }, null) }
      check(app.offers(offer).isEmpty())
      button.send()
      until("Refused press left the posted answers in place") { note("example")?.actions?.size.let { it == null || it == 0 } }
      val plain = checkNotNull(note("example"))
      check(plain.extras.getCharSequence(Notification.EXTRA_TITLE)?.contains("Telling") == false)
      record("Resize refused the posted intent and removed the buttons")
    } finally {
      ui { resources.updateConfiguration(saved, null) }
      Working.forget("example")
      Working.delivered()
    }
  }

  private fun pixels() {
    // Independent stills of the approved default face, including its edges.
    // The two test phones rasterize the glow and some edge pixels differently.
    val directory = if (android.os.Build.VERSION.SDK_INT == 35) "android35/" else ""
    for (pose in Pose.entries) {
      val expected = context.assets.open("${directory}default-${pose.name}.png").use { BitmapFactory.decodeStream(it) }
      check(expected.sameAs(Buddy(agent.seed).icon(agent.hue, pose, dressed = false))) { pose.name }
    }
    val start = t
    val ask = Work(agent, target, start, "Lisbon", start, State.Asking, Question(key, "pwd", true), null, null)
    val card = Card("example", "sample", "login")
    for (scale in listOf(1f, 1.15f, 1.16f, 2f)) {
      val ctx = app.createConfigurationContext(Configuration(app.resources.configuration).apply {
        fontScale = scale
        smallestScreenWidthDp = 360
      })
      card.replace(ask, start + FRESH)
      val built = ctx.notification(card, true, start)!!
      check(built.actions.orEmpty().size == if (scale <= 1.15f) 2 else 0) { "font $scale" }
      for ((state, pose) in mapOf(State.Working to Pose.Working, State.Asking to Pose.Waiting,
          State.Waiting to Pose.Asleep, State.Stale to Pose.Working, State.Unreachable to Pose.Asleep,
          State.Telling to Pose.Working)) {
        card.replace(ask.copy(state = state, until = start + 9000), start + 9000)
        val public = ctx.notification(card, false, start)!!.publicVersion
        val title = public.extras.getCharSequence(Notification.EXTRA_TITLE).toString()
        val line = public.extras.getCharSequence(Notification.EXTRA_TEXT)?.toString().orEmpty()
        val short = state == State.Stale && "$title $line" == ctx.getString(R.string.changed)
        check(("Hermes" in title + line || short) && "pwd" !in line && "Lisbon" !in line && public.actions.isNullOrEmpty())
        if (state == State.Unreachable && scale == 2f && android.os.Build.VERSION.SDK_INT >= 36)
          check(title == "Couldn’t" && line == "reach Hermes") { "$title / $line" }
        val icon = public.getLargeIcon()
        if (icon != null) {
          val drawn = icon.loadDrawable(ctx) as BitmapDrawable
          val reference = agent.icon(pose)
          val system = Notification.Builder(ctx, Notifier.AGENTS).setLargeIcon(reference).build()
          val expected = system.getLargeIcon().loadDrawable(ctx) as BitmapDrawable
          check(drawn.bitmap.sameAs(expected.bitmap)) { "Wrong pose for $state at $scale" }
        } else check(short || !ctx.room(title) || !ctx.room(line) || state == State.Waiting && scale > 1.15f) {
          "Missing public face at $scale for $state"
        }
      }
    }
    record("Eight matching faces, actual public poses and action counts at 100, 115, 116 and 200 percent")
  }

  private fun owners() {
    val one = Any()
    val two = Any()
    val id = "example"
    val session = Notifier.generation(id)
    val ended = mutableListOf<Any>()
    val call = Call(agent, "listening", t, false, null, null, target, null)
    fun take(source: Any) {
      CallService.capture(source, id, session) { ended.add(source) }
      CallService.changed(source, id, call) { _, _, _ -> }
    }
    ui {
      take(one)
      CallService.start(app, false)
      check(ended == listOf(one))
      ended.clear()
      take(one)
      val refused = object : android.content.ContextWrapper(app) {
        override fun startForegroundService(service: Intent): android.content.ComponentName? =
          throw IllegalStateException("Launch refused")
      }
      CallService.start(refused)
      check(ended == listOf(one))
      ended.clear()
      take(one)
      // An unattached service cannot publish its initial notification.
      check(CallService().onStartCommand(null, 0, 1) == Service.START_NOT_STICKY)
      check(ended == listOf(one))
      take(one)
      CallService.start(app)
      CallService.changed(one, id, null) { _, _, _ -> }
      check(ended.size == 2)
      take(one)
      take(two)
      check(ended.size == 3 && !CallService.left(one))
      CallService.retire(id, session)
      check(CallService.owns(two))
      CallService.retire(id, session + 1)
      check(ended.last() === two && !CallService.owns(two))
      take(one)
      val ticket = CallService::class.java.getDeclaredField("ticket").apply { isAccessible = true }.get(null) as String
      CallService.end(ticket)
      CallService.changed(one, id, call.copy(since = call.since + 1)) { _, _, _ -> }
    }
    Thread.sleep(Ending.LIMIT + 200)
    ui {
      check(CallService.owns(one))
      CallService.retire(id, session + 1)
    }
    record("Same page redial survived the old end timer")
    record("Failed launch and foreground presentation, null while recording, owner transfer and retirement")
  }

  private fun PageView.js(code: String): String {
    val answer = CompletableFuture<String>()
    ui { evaluateJavascript(code) { answer.complete(it) } }
    return try {
      answer.get(20, TimeUnit.SECONDS)
    } catch (timeout: java.util.concurrent.TimeoutException) {
      throw AssertionError("Page did not answer ${code.trim().take(48)}", timeout)
    }
  }

  // Go through the actual page bridge and read back what Android posted.
  private fun captions(view: PageView) {
    fun posted() = manager.activeNotifications.singleOrNull { it.id == 1 }?.notification
    fun Notification.line() = extras.getCharSequence(Notification.EXTRA_TEXT)?.toString()
    view.js("""
      window.ring = {agent:{name:'Hermes',id:'default',hue:278},state:'listening',since:$t,muted:false}
      window.say = text => murmurNative.call({...ring,saying:{by:'you',text}})
      say('First')
    """)
    until("first words") { posted()?.line() == "First" }
    val before = posted()!!
    view.js("for(let n=1;n<=20;n++) say('Word '+n)")
    until("last words") { posted()?.line() == "Word 20" }
    val after = posted()!!
    check(after.publicVersion.line() == "Listening" && after.publicVersion.actions.isNullOrEmpty())
    check(after.tickerText == null && after.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0)
    check(after.flags and Notification.FLAG_LOCAL_ONLY != 0 && after.visibility == Notification.VISIBILITY_PRIVATE)
    check(after.actions.map { it.actionIntent } == before.actions.map { it.actionIntent })
    view.js("say('Later'); murmurNative.call({...ring, muted:true})")
    until("words cleared") { posted()?.line() == "Muted" }
    Thread.sleep(1100)
    check(posted()?.line() == "Muted")
    record("Last words, private line, quiet update, same controls and cleared on mute")
  }

  private fun page() {
    val id = "example"
    fun attach() = ui {
      val view = PageView(window, Page(Page.Kind.Murmur(id), "/__app/"))
      fun field(name: String) = MainActivity::class.java.getDeclaredField(name).apply { isAccessible = true }
      field("murmurView").set(window, view)
      (field("murmurFrame").get(window) as FrameLayout).addView(view)
      view
    }
    fun call(): PageView {
      val view = attach()
      until("page bridge", 30_000) { view.js("typeof window.murmurNative?.call") == "\"function\"" }
      record("Page bridge ready")
      val now = t
      view.js("""
        window.presses = []
        window.addEventListener('murmur:call', e => window.presses.push(e.detail))
        window.murmurNative.call({agent:{name:'Hermes',id:'default',hue:278},
          state:'thinking',since:$now,muted:false,hermes:'home',tag:'murmur:chat:same',rev:$now,q:'xgAqDuzF89gvhelM5ebOVw',
          ask:{key:'$key',words:'pwd',answers:['once','deny']}})
        navigator.mediaDevices.getUserMedia({audio:true}).then(s=>window.hold=s); true
      """)
      until("capture owner") { ui { app.model.listeningIn && CallService.isRunning } }
      return view
    }
    val view = call()
    val audio = app.getSystemService(android.media.AudioManager::class.java)
    until("microphone recording") { audio.activeRecordingConfigurations.isNotEmpty() }
    var denied = false
    val permission = ui { view.microphoneAnswer(object : android.webkit.PermissionRequest() {
      override fun getOrigin() = android.net.Uri.parse(relay.origin)
      override fun getResources() = arrayOf(RESOURCE_AUDIO_CAPTURE)
      override fun grant(resources: Array<String>) = error("A stale permission was granted")
      override fun deny() { denied = true }
    }) }
    Working.away()
    until("call selection") { note(id)?.actions?.size == 2 }
    Working.unknown(id, Notifier.generation(id))
    until("call awaiting detail") { note(id)?.actions.isNullOrEmpty() }
    Working.push(id, """{"agent":{"id":"default","name":"Hermes","hue":278},"hermes":"home","tag":"${target.tag}",
      "href":"${target.path}","rev":$t,"since":$t,"state":"asking","q":"${key.questionMark()}",
      "detail":{"v":1,"ask":{"key":"$key","words":"pwd","answers":["once","deny"]}}}""")
    until("same call selection after refresh") { note(id)?.actions?.size == 2 }
    note(id)!!.actions.last().actionIntent.send()
    until("real press") { view.js("presses.length") == "1" }
    check(view.js("presses[0].key==='$key' && !!presses[0].attempt") == "true")
    view.js("murmurNative.callResult({...presses[0],attempt:'old',result:'accepted'})")
    Working.delivered()
    check(CardBook(app).load { error("unreadable") }[target.slot(id)]?.pending == Press.Allow)
    view.js("murmurNative.callResult({...presses[0],result:'accepted',live:{state:'working',rev:$t}})")
    until("call echo") { note(id)?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.contains("Telling") == false }
    val writes = java.util.concurrent.atomic.AtomicInteger()
    val prefs = app.getSharedPreferences("sign-ins", android.content.Context.MODE_PRIVATE)
    val next = Notifier.generation(id) + 1
    Notifier.forget(id) { value ->
      if (writes.incrementAndGet() == 1) false else prefs.edit().putLong(digest(id), value).commit()
    }
    until("retire without navigation") { ui { !app.model.listeningIn } && note(id) == null && !CallService.isRunning }
    until("microphone released") { audio.activeRecordingConfigurations.isEmpty() }
    record("Microphone released")
    check(Notifier.generation(id) == next)
    until("durable retirement") { writes.get() == 2 && prefs.getLong(digest(id), 0) == next }
    record("PageView, real recording, wrong and right echo, immediate sign-out and retried generation write")
    call()
    ui { permission(true) }
    check(denied && ui { app.model.listeningIn })
    record("Delayed microphone grant refused without ending the successor")
    ui {
      val service = CallService::class.java.getDeclaredField("running").apply { isAccessible = true }.get(null) as CallService
      service.onTaskRemoved(null)
    }
    until("removed task") { ui { !app.model.listeningIn && !CallService.isRunning } }
    record("Task removal closed the successor")
    val last = call()
    captions(last)
    ui { check(last.webViewRenderProcess!!.terminate()) }
    until("renderer loss") { ui { !app.model.listeningIn && !CallService.isRunning } }
    record("Renderer loss released the new owner")
  }

  private fun note(id: String) = manager.activeNotifications.singleOrNull { it.tag == target.slot(id) }?.notification

  private class Endpoint(val id: String) : AutoCloseable {
    val socket = ServerSocket(0, 5, InetAddress.getByName("127.0.0.1"))
    val requests = CopyOnWriteArrayList<String>()
    @Volatile var answer = """{"ok":true}"""
    @Volatile var delay = 0L
    @Volatile var live = "{}"
    val presses get() = requests.filter { it.startsWith("POST /murmur/notifications/answers") || it.startsWith("POST /murmur/ask-again/") }
    val refusals = ConcurrentLinkedQueue<Int>()

    init {
      thread(isDaemon = true) {
        while (true) {
          val connection = runCatching { socket.accept() }.getOrNull() ?: break
          connection.use {
            val input = it.getInputStream().bufferedReader()
            val head = generateSequence { input.readLine() }.takeWhile { line -> line.isNotEmpty() }.toList()
            val length = head.find { line -> line.startsWith("Content-Length:", true) }?.substringAfter(':')?.trim()?.toInt() ?: 0
            val body = StringBuilder()
            repeat(length) { body.append(input.read().toChar()) }
            val line = head.first()
            val status = if (line.startsWith("DELETE ")) refusals.poll() ?: 200 else 200
            val reply = when {
              "/live " in line -> live
              "/activities " in line -> """{"ok":true}"""
              else -> answer
            }
            requests.add(head.joinToString("\n") + "\n" + body)
            Thread.sleep(delay)
            try {
              it.getOutputStream().write("HTTP/1.1 $status OK\r\nContent-Length: ${reply.length}\r\nConnection: close\r\n\r\n$reply".toByteArray())
            } catch (_: java.io.IOException) {
              // The timeout case closes its side before the reply.
            }
          }
        }
      }
    }
    override fun close() = socket.close()
  }

  private fun deadlines(end: Endpoint) {
    val binding = checkNotNull(Notifier.binding(end.id))
    val start = t
    val targets = listOf("soon", "later").map { Target("home", "murmur:chat:$it", "/chat/default/$it") }
    fun row(where: Target) = manager.activeNotifications.singleOrNull { it.tag == where.slot(end.id) }?.notification
    fun saved(where: Target) = CardBook(app).load { error("lost address") }[where.slot(end.id)]
    fun report(where: Target, state: String, rev: Long? = null, more: String = "") =
      """{"agent":{"name":"Hermes","id":"default","hue":278},"hermes":"home","tag":"${where.tag}",
        "href":"${where.path}","since":$start,"state":"$state"${rev?.let { ",\"rev\":$it" }.orEmpty()}$more}"""
    // Let the initial, unnumbered page register before starting either clock.
    Working.page(end.id, "device", targets.map { report(it, "working") }, false, Notifier.generation(end.id))
    Working.away()
    until("two registrations", 35_000) { targets.all { saved(it)?.subscription?.state == Registration.Confirmed } }
    val armed = t
    for ((index, where) in targets.withIndex()) {
      val until = armed / 1000 + if (index == 0) 8 else 40_000
      val detail = ""","until":$until,"detail":{"v":1,"wait":{"id":"${"W".repeat(22)}"}}"""
      Working.push(end.id, report(where, "waiting", if (index == 0) armed else armed - FRESH + 8000, detail), binding = binding)
    }
    until("both waits") { targets.all { row(it)?.actions?.size == 2 } }
    until("time and silence") { targets.all { row(it) == null && saved(it)?.work == null } }
    for (where in targets) {
      check(saved(where)?.subscription?.state == Registration.Confirmed)
      Working.push(end.id, report(where, "working", t), binding = binding)
    }
    until("two registered wakes") { targets.all { row(it) != null && saved(it)?.work?.state == State.Working } }
    // The answer can come right after a redraw, before the end of its card. It stays.
    val over = targets.last()
    Working.push(end.id, report(over, "working", t), binding = binding)
    Working.note(end.id, Push.Note("Hermes", "Done", over.tag, over.path, "home", t), t + 5, "reply", null, null, binding = binding)
    until("the answer") { row(over)?.extras?.getString(Notification.EXTRA_TEXT) == "Done" }
    Thread.sleep(800)
    check(row(over) != null) { "The answer went with its card" }
    val where = targets.first()
    val mark = key.questionMark()
    val rev = t + 10
    val bare = Push.Note("Hermes", "Private", where.tag, where.path, "home", t)
    Working.note(end.id, bare, rev, "ask", mark, null, binding = binding)
    until("first alert") { row(where)?.flags?.and(Notification.FLAG_ONLY_ALERT_ONCE) == 0 }
    val detail = ""","q":"$mark","detail":{"v":1,"ask":{"key":"$key","words":"pwd","answers":["once","deny"]}}"""
    Working.push(end.id, report(where, "asking", rev - 1, detail), binding = binding)
    until("quiet completion") { row(where)?.actions?.size == 2 }
    check(row(where)!!.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0)
    val original = row(where)!!.actions.last().actionIntent
    Working.note(end.id, bare, rev + 1, "ask", mark, null, binding = binding)
    until("ordinary refresh kept both answers") {
      row(where)?.let { it.actions?.size == 2 && it.actions.last().actionIntent != original &&
        it.extras.getString(Notification.EXTRA_TEXT) == "pwd" && it.flags and Notification.FLAG_ONLY_ALERT_ONCE != 0 } == true
    }
    Working.note(end.id, bare, rev + 2, "ask", null, null, binding = binding)
    until("missing mark withdrew both answers") { row(where)?.actions.isNullOrEmpty() }
    Working.push(end.id, """{"state":"gone","tag":"${where.tag}","hermes":"home","rev":${rev+3}}""", binding = binding)
    // Cancellation can reach the shade before the writer seals the floor.
    until("short withdrawal and stored revision") { row(where) == null && saved(where)?.order?.rev == rev + 3 }
    record("Both deadlines hid the row and kept its wake, one alert across note and detail, short withdrawal")
    Working.forget(end.id)
    Working.delivered()
  }

  // An optional longer run. The operator changes the guard on an empty
  // virtual phone. The test never sets a credential or unlocks a phone.
  private fun lockedAndStale(end: Endpoint) {
    val guard = app.getSystemService(KeyguardManager::class.java)
    val signal = java.io.File(app.cacheDir, "guard")
    fun pause(step: String, ready: () -> Boolean) {
      signal.writeText(step)
      val limit = t + 40_000
      while (!ready()) { check(t < limit) { step }; Thread.sleep(100) }
    }
    for (secure in listOf(false, true)) {
      pause(if (secure) "pin" else "swipe") { guard.isKeyguardLocked && guard.isDeviceLocked == secure }
      note(end.id)!!.actions.last().actionIntent.send()
      Thread.sleep(1400)
      Working.delivered()
      check(end.presses.isEmpty() && note(end.id)!!.actions.size == 2)
      record("Locked, secure=$secure, no submissions")
      pause(if (secure) "clear" else "dismiss") { !guard.isKeyguardLocked }
    }
    end.answer = """{"result":"stale"}"""
    end.live = "{}"
    fun stale(count: Int) {
      note(end.id)!!.actions.last().actionIntent.send()
      until("check message") {
        note(end.id)?.extras?.getCharSequence(Notification.EXTRA_TEXT)?.toString() == app.getString(R.string.changed)
      }
      check(end.presses.size == count && note(end.id)!!.actions.isNullOrEmpty())
    }
    stale(1)
    val opened = CompletableFuture<Pair<String, String>>()
    Working.open(target.slot(end.id)) { id, path -> opened.complete(id to path) }
    check(opened.get(4, TimeUnit.SECONDS) == (end.id to target.place))
    until("removed on open") { note(end.id) == null }
    val next = digest("new")
    val rev = t
    Working.push(end.id, """{"agent":{"name":"Hermes","id":"default","hue":278},"hermes":"home","tag":"${target.tag}",
      "href":"${target.path}","since":$rev,"rev":$rev,"state":"asking","q":"${next.questionMark()}",
      "detail":{"v":1,"ask":{"key":"$next","words":"date","answers":["once","deny"]}}}""", binding = Notifier.binding(end.id))
    until("new question") { note(end.id)?.actions?.size == 2 }
    stale(2)
    Thread.sleep(1200)
    val reads = end.requests.count { "/notifications/live " in it }
    Working.connected()
    until("read after reconnect") { end.requests.count { "/notifications/live " in it } > reads }
    val start = t
    Thread.sleep(55_000)
    check(note(end.id) != null)
    until("check message expired") { note(end.id) == null }
    check(end.presses.size == 2)
    record("Stale without live cleared on open and after ${t-start} ms, reconnect read without another press")
  }

  private fun destinations() {
    val old = relay.carrier
    val direct = DirectCarrier()
    relay.carrier = direct
    @Suppress("UNCHECKED_CAST")
    val known = Relay::class.java.getDeclaredField("known").apply { isAccessible = true }.get(relay) as MutableList<Server>
    check(known.isEmpty())
    Endpoint("a".repeat(64)).use { first ->
      Endpoint("b".repeat(64)).use { second ->
        try {
          for (end in listOf(first, second)) {
            direct.place(end.id, Upstream(false, "127.0.0.1", end.socket.localPort))
            known.add(Server(Remote(end.id, port = end.socket.localPort)))
            val cookie = "murmur_session=${end.id.take(3)}"
            ui {
              val web = WebView(window)
              Profiles.attach(web, end.id)
              Profiles.cookies(web).setCookie(relay.origin, cookie)
              web.destroy()
            }
            until("profile") { ui { Profiles.cookiesFor(relay, end.id)?.contains(cookie) == true } }
            val item = """{"agent":{"name":"Hermes","id":"default","hue":278},"hermes":"home","tag":"${target.tag}",
              "href":"${target.path}","since":$t,"rev":$t,"state":"asking","q":"xgAqDuzF89gvhelM5ebOVw","ask":{"key":"$key","words":"pwd","answers":["once","deny"]}}"""
            Working.forget(end.id)
            Working.delivered()
            check(Notifier.permission(app, true) == "granted")
            checkNotNull(Notifier.binding(end.id))
            if (!locks && end === first) deadlines(end)
            end.live = """{"tag":"${target.tag}","hermes":"home","live":{"state":"asking","rev":${t+10},"q":"${key.questionMark()}",
              "detail":{"v":1,"ask":{"key":"$key","words":"pwd","answers":["once","deny"]}}}}"""
            Working.page(end.id, "device", listOf(item), false, Notifier.generation(end.id))
            Working.away()
            Working.delivered()
            Thread.sleep(1100)
            val stored = CardBook(app).load { error("unreadable") }[target.slot(end.id)]
            record("Registration ${stored?.subscription?.state} with ${end.requests.size} requests and ${note(end.id)?.actions?.size} controls")
            until("registered") { note(end.id)?.actions?.size == 2 }
            if (locks) return lockedAndStale(end)
          }
          val storage = CardBook(app)
          fun saved(end: Endpoint) = storage.load { error("unreadable") }.getValue(target.slot(end.id))
          first.live = "{}"
          second.live = "{}"
          val before = saved(first).order.rev
          // Keep the main queue busy beyond the profile read deadline.
          ui {
            Working.refresh()
            Thread.sleep(1750)
          }
          until("cookie timeout") {
            note(first.id)?.let { it.actions.isNullOrEmpty() &&
              it.extras.getCharSequence(Notification.EXTRA_TITLE) == app.getString(R.string.app_name) } == true
          }
          check(saved(first).order.rev == before)
          until("retry after timeout") {
            note(first.id)?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.contains("Hermes") == true
          }
          check(note(first.id)!!.actions.isNullOrEmpty())
          val binding = checkNotNull(Notifier.binding(first.id))
          fun push(end: Endpoint, detail: String, state: String = "asking", identity: String = key) {
            val item = """{"agent":{"name":"Hermes","id":"default","hue":278},"hermes":"home","tag":"${target.tag}",
              "href":"${target.path}","since":$t,"rev":$t,"state":"$state","q":"${identity.questionMark()}",
              "until":${t/1000+300},"detail":{"v":1,$detail}}"""
            Working.push(end.id, item, binding = binding)
            Working.delivered()
          }
          fun offer() = push(first, """"ask":{"key":"$key","words":"pwd","answers":["once","deny"]}""")
          offer()
          until("fresh offer") { note(first.id)?.actions?.size == 2 }
          val field = Working::class.java.getDeclaredField("book").apply { isAccessible = true }
          val book = field.get(Working)
          val failed = CardBook(app, object : Seal {
            override fun close(plain: ByteArray): ByteArray = error("No write")
            override fun open(sealed: ByteArray): ByteArray? = null
          })
          try {
            field.set(Working, failed)
            note(first.id)!!.actions.first().actionIntent.send()
            until("press without persistence") { note(first.id) == null }
            check(first.presses.isEmpty())
          } finally {
            field.set(Working, book)
          }
          record("Delayed cookie kept the floor, failed persistence sent nothing")
          offer()
          until("new receipt") { note(first.id)?.actions?.size == 2 }
          val one = note(first.id)!!
          val two = note(second.id)!!
          first.answer = """{"result":"stale","live":{"state":"working","rev":$t}}"""
          one.actions.first().actionIntent.send()
          one.actions.last().actionIntent.send()
          until("one answer") { first.presses.size == 1 }
          until("live working") { CardBook(app).load { error("lost") }[target.slot(first.id)]?.work?.state == State.Working }
          check(first.presses.last().contains(key) && first.presses.last().contains("murmur_session=aaa"))
          check(first.presses.size == 1 && second.presses.isEmpty())
          check(second.requests.first().contains("murmur_session=bbb"))
          val id = "W".repeat(22)
          val at = (t / 1000 + 180) * 1000
          first.live = """{"tag":"${target.tag}","hermes":"home","live":{"state":"waiting","until":${at/1000},
            "rev":${t+1000},"detail":{"v":1,"wait":{"id":"$id","now":false}}}}"""
          push(first, """"wait":{"id":"$id"}""", "waiting")
          until("warm wait") { note(first.id)?.actions?.size == 2 }
          val cold = saved(first)
          check(cold.work!!.actions.isEmpty() && cold.work!!.wait == null)
          // Re-enter the same path as process startup with the sealed book.
          val cardsField = Working::class.java.getDeclaredField("cards").apply { isAccessible = true }
          @Suppress("UNCHECKED_CAST")
          val active = cardsField.get(Working) as MutableMap<String, Card>
          val queue = Working::class.java.getDeclaredField("writer").apply { isAccessible = true }.get(Working) as ExecutorService
          queue.submit {
            active[cold.slot] = cold
            Working::class.java.getDeclaredMethod("restore", Card::class.java, Boolean::class.javaPrimitiveType)
              .apply { isAccessible = true }.invoke(Working, cold, true)
          }.get()
          until("verified wait and stored clock") {
            note(first.id)?.actions?.size == 1 && saved(first).work?.until == at
          }
          check(first.requests.any { it.startsWith("POST /murmur/notifications/live ") && it.contains(target.tag) })
          Thread.sleep(1100)
          first.answer = """{"result":"cancelled","live":{"state":"gone","rev":$t}}"""
          note(first.id)!!.actions.single().actionIntent.send()
          until("cancelled") { note(first.id) == null }
          check(first.presses.last().contains(id) && first.presses.last().contains("/ask-again/cancel"))
          first.live = "{}"
          first.refusals.addAll(listOf(503, 422))
          fun register(device: String) {
            val report = """{"agent":{"name":"Hermes","id":"default","hue":278},"hermes":"home","tag":"${target.tag}",
              "href":"${target.path}","since":$t,"state":"working","rev":$t}"""
            Working.page(first.id, device, listOf(report), false, Notifier.generation(first.id))
            Working.away()
          }
          register("old")
          until("old registration") { saved(first).subscription?.state == Registration.Confirmed }
          register("new")
          until("pending withdrawal") { saved(first).leaving != null }
          Thread.sleep(15_500)
          until("replacement registration") { saved(first).subscription?.let { it.device == "new" && it.state == Registration.Confirmed } == true }
          check(first.requests.count { it.startsWith("DELETE ") } >= 2)
          record("Failed DELETE retried and refused, then successor registered")
          val nextKey = digest("next")
          push(first, """"ask":{"key":"$nextKey","words":"date","answers":["once","deny"]}""", identity = nextKey)
          until("visible before sign out") { note(first.id)?.actions?.size == 2 }
          val count = first.presses.size
          record("Cold read changed time and withdrew early Try, Cancel dispatched the original id")
          val stale = Notifier.generation(first.id)
          relay.onSessionChange!!.invoke(first.id)
          until("sign out") { note(first.id) == null }
          one.actions.last().actionIntent.send()
          check(Notifier.generation(first.id) > stale && note(second.id) != null)
          second.delay = 4500
          two.actions.first().actionIntent.send()
          until("scheduled fallback") {
            note(second.id)?.extras?.getCharSequence(Notification.EXTRA_TITLE)?.startsWith("Couldn’t") == true
          }
          check(second.requests.count { it.startsWith("POST /murmur/notifications/answers") } == 1)
          check(first.presses.size == count)
          known.removeAll { it.id == first.id }
          relay.javaClass.declaredMethods.single { it.name.startsWith("wasRemoved") }.invoke(relay, second.id)
          until("removed") { note(second.id) == null }
          record("Two profiles with one conversation id, one dispatch, stale to working, timeout, sign-out and removal")
        } finally {
          known.clear()
          relay.carrier = old
        }
      }
    }
  }
}
