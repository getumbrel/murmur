// A call goes on when the app leaves the screen, as a phone call does.
//
// While the page has the microphone, this service runs in the foreground
// with the microphone as its reason, under the system’s call card. That's what
// lets the process, its microphone and the agent's voice carry on with the
// app away: Android stops a background app's recording unless a service like
// this one was started while the app was on screen (which listening always
// begins as), and keeps a process with one from being frozen or ended. From
// Android 17, an app targeting it also has its background playback silenced
// without one (developer.android.com/about/versions/17/changes/bg-audio:
// a foreground service started while visible is what's needed). The page says
// whose call it is and answers the buttons. Dictation has no call, just the
// quiet line. Both stop the moment the page lets the microphone go.
//
// A page can take the microphone and let it go again within moments (a call
// hung up while the permission was asked). Android ends the whole app if a
// service started this way is stopped before it has gone into the
// foreground, so it always goes into the foreground first, and stops itself,
// once it has, if it's no longer wanted. Nothing else ever stops it.

package com.umbrel.murmur

import kotlinx.serialization.json.JsonObject
import java.util.UUID
import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.Person
import androidx.core.app.ServiceCompat
import androidx.core.graphics.drawable.IconCompat
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService

class CallService : Service() {
  /** The latest start this service has taken: stopping by it leaves a start that's still on its way to go ahead. */
  private var latest = 0
  /** Whether `startForeground` succeeded for this service instance. */
  private var foregrounded = false

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onCreate() {
    super.onCreate()
    running = this
  }

  override fun onDestroy() {
    foregrounded = false
    if (running === this) running = null
    super.onDestroy()
  }

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    latest = startId
    try {
      present()
      foregrounded = true
    } catch (e: Exception) {
      Log.w(TAG, "Couldn’t keep the call going off screen: ${e.javaClass.simpleName}")
      release()
      stopSelf(startId)
      return START_NOT_STICKY
    }
    // The page let the microphone go while this was on its way.
    if (!wanted) finish()
    return START_NOT_STICKY
  }

  /** CallStyle must stay attached to this service on every change. The microphone as a reason is Android 11's. */
  private fun present() {
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE else 0
    main.removeCallbacks(trailing)
    ServiceCompat.startForeground(this, ID, card(this), type)
    words.shown(SystemClock.uptimeMillis())
  }

  override fun onTaskRemoved(rootIntent: Intent?) {
    release()
    super.onTaskRemoved(rootIntent)
  }

  private fun refresh() {
    if (foregrounded) try {
      present()
    } catch (_: Exception) {
      release()
    }
  }

  /** Out of the foreground, notification and all, and stopped: unless another start is already on its way. */
  private fun finish() {
    if (!foregrounded) return
    ServiceCompat.stopForeground(this, ServiceCompat.STOP_FOREGROUND_REMOVE)
    foregrounded = false
    stopSelfResult(latest)
  }

  companion object {
    private const val CHANNEL = "calls"
    private const val ID = 1

    private val main = Handler(Looper.getMainLooper())
    private val words = CallWords()
    private val trailing = Runnable { running?.refresh() }
    private var now: Call? = null
    private var ticket = ""
    private var ending: Ending? = null
    private var page: Any? = null
    private var murmur = ""
    private var close: (() -> Unit)? = null
    private var tell: ((String, String?, String) -> Unit)? = null
    private var generation = 0L
    private var endingAttempt: String? = null
    private var hidden = false
    private var asking = false

    internal fun privacy(from: String, session: Long, hide: Boolean) {
      if (murmur != from || generation != session || hidden == hide) return
      hidden = hide
      if (hide) words.clear()
      running?.refresh()
    }

    internal fun question(id: String?, active: Boolean) {
      if (ticket != id || asking == active) return
      asking = active
      if (active) words.clear()
      running?.refresh()
    }

    internal fun owns(source: Any) = page === source

    internal fun retire(from: String, next: Long) {
      if (from == murmur && generation < next) release()
    }

    private fun current() = generation == Notifier.generation(murmur)

    /** A page owns the microphone even when it has no call (dictation). */
    internal fun capture(source: Any, from: String, session: Long, stopCapture: () -> Unit) {
      if (session != Notifier.generation(from)) return stopCapture()
      if (page != null && page !== source) release()
      page = source
      murmur = from
      generation = session
      close = stopCapture
    }

    internal fun changed(
      source: Any, from: String, call: Call?, session: Long = Notifier.generation(from),
      saying: Saying? = null, send: (String, String?, String) -> Unit,
    ) {
      if (session != Notifier.generation(from)) return
      val previous = now
      if (page === source && call?.rev != null && previous?.rev != null && previous.since == call.since &&
        previous.target == call.target && call.rev < previous.rev) return
      if (call == null && page !== source) return
      if (call == null && now != null && wanted) return release()
      if (page != null && page !== source) release()
      if (page === source && call != null && previous != null && call.since < previous.since) return
      val wordsOnly = page === source && previous == call && call != null && (saying != null || words.latest != null)
      generation = session
      if (call != null && (page !== source || now?.since != call.since)) {
        ticket = java.util.UUID.randomUUID().toString()
        ending = null
        endingAttempt = null
        asking = false
        hidden = false
      }
      page = source
      murmur = from
      if (previous?.target != call?.target) asking = false
      now = call
      tell = if (call == null) null else send
      // A new phrase alone must never reopen or withdraw a selection.
      if (!wordsOnly) Working.onCall(from, call, ticket, generation)
      else if (hidden || asking) return
      val line = saying?.takeIf { call != null && call.ask == null && !hidden }
      val delay = words.change(line, wordsOnly, SystemClock.uptimeMillis())
      main.removeCallbacks(trailing)
      if (delay > 0) main.postDelayed(trailing, delay) else running?.refresh()
    }

    internal fun left(source: Any): Boolean {
      if (source !== page) return false
      Working.onCall(murmur, null, ticket, generation)
      page = null
      now = null
      tell = null
      close = null
      stop()
      return true
    }

    private fun release() {
      val source = page
      val finish = close
      if (source != null) left(source) else stop()
      finish?.invoke()
    }

    internal fun end(id: String) {
      if (now == null || id != ticket || ending != null) return
      val request = Ending(id, now!!.since)
      ending = request
      main.postDelayed({
        if (ending === request && ticket == request.ticket) release()
      }, Ending.LIMIT)
      val attempt = UUID.randomUUID().toString()
      endingAttempt = attempt
      tell?.invoke("end", null, attempt)
    }

    internal fun control(id: String, press: Press) {
      val context = running ?: return
      if (current() && ticket == id && ending == null && press == now?.control && press.allowed(context))
        tell?.invoke(press.name.lowercase(), null, UUID.randomUUID().toString())
    }

    internal fun answer(id: String, target: Target, key: String?, action: Press, attempt: String) {
      if (!current() || now?.target != target || now?.question()?.actions?.contains(action) != true) return
      if (ticket != id || ending != null || key == null || key != now?.ask?.key || now?.ask?.answers != true) return
      tell?.invoke(action.name.lowercase(), key, attempt)
    }

    internal fun result(source: Any, reply: JsonObject) {
      if (source !== page || !current()) return
      val attempt = reply.text("attempt") ?: return
      val action = reply.text("action")
      val result = reply.text("result")
      val since = reply.time("since")
      val key = reply.text("key")
      if (key?.questionMark() != null && (action == "allow" || action == "deny") && since != null && since == now?.since &&
        result in setOf("accepted", "stale", "unreachable")) Working.outcome(ticket, action, key, attempt, reply)
      if (attempt == endingAttempt && action == "end" && result == "released" && ending?.matches(ticket, since) == true) {
        // A normal last-track stop has already disarmed the timeout. If
        // capture outlives the page's acknowledgement, close its owner too.
        release()
      }
    }

    private fun card(context: Context): Notification {
      channel(context)
      val call = now
      val question = asking && !hidden
      val back = PendingIntent.getActivity(
        context, 0, Intent(context, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE,
      )
      val builder = NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(R.drawable.ic_listening)
        .setContentIntent(back)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setLocalOnly(true)
        .setSilent(true)
        .setCategory(NotificationCompat.CATEGORY_CALL)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      // Dictation and older pages still use the microphone, with no call to hang up.
      if (call == null) return builder.setContentTitle(context.getString(R.string.listening)).build()
      val name = if (hidden) context.getString(R.string.app_name) else android.text.BidiFormatter.getInstance().unicodeWrap(call.agent.name)
      val state = when {
        call.muted -> context.getString(R.string.muted)
        else -> context.getString(when (call.state) {
          "listening" -> R.string.hearing
          "speaking" -> R.string.speaking
          "thinking" -> R.string.thinking
          else -> R.string.connecting
        })
      }
      val caption = words.latest?.takeUnless { question || hidden }?.let { context.caption(it) }
      val askingFirst = if (question) context.getString(R.string.asking_first) else null
      val step = call.doing?.takeIf { call.ask == null && context.room(it) }
      val line = callLine(state, askingFirst, caption, step, !hidden)
      val pose = if (question) Pose.Waiting else call.copy(ask = null).pose
      val person = Person.Builder().setName(name).apply {
        if (!hidden) setIcon(IconCompat.createWithBitmap(call.agent.icon(pose)))
      }.build()
      // Before Live Updates, the timer shares the caller’s only title
      // line with the app name even when the rest of the row is empty.
      val clock = Build.VERSION.SDK_INT >= 36 || context.callClock(name)
      if (caption != null && (Build.VERSION.SDK_INT >= 36 || context.callClock(name, state)))
        builder.setSubText(state)
      builder.setContentTitle(name).setContentText(line)
        .setWhen(call.since).setShowWhen(clock).setUsesChronometer(clock)
        .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
        .setPublicVersion(context.publicCard(name, call.agent.takeUnless { hidden }, pose, state))
      val end = context.button("end", ticket)
      builder.setStyle(NotificationCompat.CallStyle.forOngoingCall(person, end))
      builder.live(context, question)
      builder.buttons(context, listOf(call.control), ticket)
      return builder.build()
    }

    /** The page has the microphone. Only the main thread reads or writes it. */
    private var wanted = false

    /** The service while it's there, which only the main thread sets (and lets go of in onDestroy). */
    @SuppressLint("StaticFieldLeak")
    private var running: CallService? = null

    val isRunning: Boolean get() = running != null

    fun start(context: Context, inForeground: Boolean = true) {
      if (!inForeground || ContextCompat.checkSelfPermission(context, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED)
        return release()
      wanted = true
      try {
        channel(context)
        if (context.startForegroundService(Intent(context, CallService::class.java)) == null) release()
      } catch (e: Exception) {
        release()
        Log.w(TAG, "Couldn’t start keeping the call: ${e.javaClass.simpleName}")
      }
    }

    /** The page let the microphone go. The service stops itself: now if it's in the foreground already, else as soon as it is. */
    fun stop() {
      ending = null
      main.removeCallbacks(trailing)
      words.clear()
      wanted = false
      running?.finish()
    }

    /** Calls are quiet. A question uses the same channel as when the agent asks off a call. */
    private fun channel(context: Context) {
      val manager = context.getSystemService<NotificationManager>() ?: return
      if (manager.getNotificationChannel(CHANNEL) != null) return
      manager.createNotificationChannel(
        NotificationChannel(CHANNEL, context.getString(R.string.calls), NotificationManager.IMPORTANCE_LOW).apply { setShowBadge(false) },
      )
    }
  }
}
