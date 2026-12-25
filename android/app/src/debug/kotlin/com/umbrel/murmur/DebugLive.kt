// Only adb in a debug build. The example identity is never a real Murmur. Send the same
// revision or key twice to exercise a replay after the process has been stopped.

package com.umbrel.murmur

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import com.umbrel.murmur.relay.Push
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

class DebugLive : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val state = intent.getStringExtra("state") ?: return
    val app = context.applicationContext
    if (state == "checks") {
      resultData = checkCards(app)
      return
    }
    if (state == "press") {
      val manager = app.getSystemService(android.app.NotificationManager::class.java)
      val item = manager.activeNotifications.single { it.id == Notifier.NOTE }
      val action = item.notification.actions[intent.getIntExtra("index", 0)]
      action.actionIntent.send()
      resultData = "Sent ${action.title}"
      return
    }
    if (state == "inspect") {
      val manager = app.getSystemService(android.app.NotificationManager::class.java)
      resultData = manager.activeNotifications.filter { it.id in 1..2 }.joinToString { item ->
        val note = item.notification
        val actions = note.actions.orEmpty().map {
          if (android.os.Build.VERSION.SDK_INT >= 31) it.isAuthenticationRequired else false
        }
        val text = if (item.id == Notifier.NOTE) note.extras.getCharSequence(android.app.Notification.EXTRA_TEXT) else null
        "id=${item.id} title=${note.extras.getCharSequence(android.app.Notification.EXTRA_TITLE)} auth=$actions text=$text local=${note.flags and android.app.Notification.FLAG_LOCAL_ONLY != 0} " +
          "publicButtons=${note.publicVersion?.actions?.size ?: 0} alertOnce=${note.flags and android.app.Notification.FLAG_ONLY_ALERT_ONCE != 0}"
      }
      return
    }
    // The same two heights on an otherwise stock notification, for
    // comparison with the system's animation when actions arrive.
    if (state == "stock" || state == "stockAsk") {
      Notifier.channels(app)
      val manager = app.getSystemService(android.app.NotificationManager::class.java)
      val stock = android.app.Notification.Builder(app, Notifier.AGENTS)
        .setSmallIcon(R.drawable.ic_note).setOngoing(true).setLocalOnly(true)
        .setContentTitle("Hermes").setContentText("pwd").setOnlyAlertOnce(true)
      if (state == "stockAsk") for (press in listOf(Press.Deny, Press.Allow))
        stock.addAction(android.app.Notification.Action.Builder(null as android.graphics.drawable.Icon?,
          app.getString(press.label), app.button(press.name, "sample")).build())
      if (androidx.core.content.ContextCompat.checkSelfPermission(app, android.Manifest.permission.POST_NOTIFICATIONS)
        == android.content.pm.PackageManager.PERMISSION_GRANTED) manager.notify(3, stock.build())
      return
    }
    if (state == "poses") {
      val seed = intent.getStringExtra("seed") ?: "default"
      for (pose in Pose.entries) {
        val image = Buddy(seed).icon(intent.getIntExtra("hue", 278).toDouble(), pose, intent.getBooleanExtra("dressed", christmas()))
        File(app.cacheDir, "${pose.name}.png").outputStream().use { image.compress(Bitmap.CompressFormat.PNG, 100, it) }
      }
      return
    }
    val now = System.currentTimeMillis()
    val rev = intent.getLongExtra("rev", now)
    val agent = JSONObject().put("id", "default").put("seed", "default").put("name", intent.getStringExtra("name") ?: "Hermes").put("hue", 278)
    val tag = "murmur:chat:example"
    val href = "/chat/default/example"
    val item = JSONObject().put("agent", agent).put("since", since).put("state", state)
      .put("tag", tag).put("hermes", "home").put("href", href).put("rev", rev)
    val key = intent.getStringExtra("key") ?: digest("sample", rev.toString())
    val legacy = intent.getBooleanExtra("old", false)
    val limit = intent.getStringExtra("limit")
    val words = if (limit != null) {
      val test = Work(Agent("default", "Hermes", 278.0, "default"), Target("home", tag, href),
        rev, null, since, State.Asking, Question(key, "pwd", true), null, null)
      fun sample(n: Int) = "rm -rf /tmp/" + "a".repeat(n) + "Z"
      val size = (1..40).first { count ->
        app.offers(test.copy(ask = Question(key, sample(count), true))).isEmpty()
      }
      sample(if (limit == "inside") size - 1 else size)
    } else intent.getStringExtra("words") ?: if (state == "open") "Delete 214 old photos from Downloads" else "pwd"
    val ask = JSONObject().put("key", key).put("words", words)
    if (!legacy && state in listOf("asking", "open", "bare")) item.put("q", key.questionMark())
    if (legacy) {
      item.remove("rev")
      ask.remove("key")
    }
    if (state != "open") ask.put("answers", JSONArray(listOf("once", "deny")))
    if (intent.getBooleanExtra("call", false)) {
      if (state == "ended") { CallService.left(source); return }
      if (state == "doing") item.put("state", "thinking").put("doing", "Searching the web")
      if (state == "asking" || state == "open") item.put("state", "thinking").put("ask", ask)
      if (state == "muted") item.put("state", "listening")
      item.put("muted", state == "muted")
      CallService.changed(source, "example", Call.read(item.toString().json()!!)) { action, decision, attempt ->
        if (decision != null && intent.getBooleanExtra("silent", false)) return@changed
        if (decision != null) CallService.result(source,
          """{"action":"$action","key":"$decision","result":"accepted","since":$since,"attempt":"$attempt"}""".json()!!)
        val next = when (action) {
          "end" -> "ended"
          "mute" -> "muted"
          "unmute" -> "listening"
          else -> "speaking"
        }
        onReceive(app, intent.putExtra("state", next))
      }
      if (!CallService.isRunning) CallService.start(app, Notifier.inFront)
      return
    }
    if (state == "clear") {
      app.getSystemService(android.app.NotificationManager::class.java).cancel(3)
      return Working.forget("example")
    }
    if (state == "bare") item.put("state", "asking")
    if (state == "reply" || state == "note") {
      Working.note("example", Push.Note("Hermes", "Here’s the plan for Lisbon.", tag, href, "home", now),
        rev, if (legacy) null else if (state == "note") "ask" else "reply", key.questionMark(),
        Agent("default", "Hermes", 278.0, "default"))
      return
    }
    item.put("title", "Plan the Lisbon trip")
    val detail = JSONObject().put("v", 1)
    if (state == "asking" || state == "open") item.put("state", "asking").put("detail", detail.put("ask", ask))
    if (state == "waiting" || state == "legacy") {
      val wait = JSONObject().put("id", "example123456789abcdef")
      if (state == "legacy") wait.put("now", false)
      item.put("state", "waiting").put("until", now / 1000 + intent.getIntExtra("seconds", 702)).put("detail", detail.put("wait", wait))
    }
    val feedback = listOf(State.Telling, State.Unreachable, State.Stale).find { it.name.equals(state, true) }
    if (feedback != null) {
      val work = Work.read(item.put("state", "working").toString().json()!!, true)!!
      return Working.example(work.copy(state = feedback))
    }
    if (legacy) {
      item.remove("detail")
      if (state == "asking") item.put("ask", ask)
      if (state == "waiting") item.put("until", now + 702000).put("wait", detail.get("wait"))
      val local = Work.read(item.toString().json()!!, false) ?: return
      Working.example(local)
    } else Working.push("example", item.toString())
  }

  companion object {
    private val source = Any()
    private val since = System.currentTimeMillis() - 134_000L
  }
}
