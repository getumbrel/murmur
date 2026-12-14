// Android keeps an immutable intent for each selection. A decision needs both its
// authentication gate and an unlocked phone when the receiver actually hands it on.

package com.umbrel.murmur

import android.app.KeyguardManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.content.getSystemService
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

// Include the settings that affect the template even when the command would
// still fit. Android can reflow a posted row without starting the process.
internal fun Context.screen() = with(resources.configuration) {
  digest(screenWidthDp.toString(), screenHeightDp.toString(), smallestScreenWidthDp.toString(),
    densityDpi.toString(), fontScale.toString(), locales.toLanguageTags(), layoutDirection.toString(),
    if (Build.VERSION.SDK_INT >= 31) fontWeightAdjustment.toString() else "")
}

// Extras alone never distinguish PendingIntents. Bind the identifier to the
// whole selection, including the original sign-in and a fresh receipt.
internal fun Card.fingerprint(selection: JsonObject) =
  digest(slot, login.orEmpty(), generation.toString(), selection.toString())

internal fun Card.buttonsFor(work: Work, screen: String) = buildJsonObject {
  put("slot", slot)
  put("receipt", receipt)
  put("screen", screen)
  put("rev", work.rev)
  work.ask?.let { put("key", it.key); put("words", it.words) }
  work.wait?.let { put("id", it.id); put("now", it.now); put("until", work.until) }
}

// Only a press supplies this detail. Never put it back on the card.
internal fun Card.pressedWork(id: String, selection: JsonObject, screen: String): Work? {
  val current = work ?: return null
  if (id != posted || fingerprint(selection) != id || selection.text("screen") != screen ||
    current.target.slot(murmur) != slot || selection.text("slot") != slot ||
    selection.time("rev") != order.rev || current.rev != order.rev || order.last != Delivery.Live ||
    subscription?.state == Registration.Asked || pending != null) return null
  return when (current.state) {
    State.Asking -> {
      val key = selection.text("key") ?: return null
      val mark = key.questionMark() ?: return null
      if (order.question != mark || order.answer != Answer.Open) return null
      current.copy(ask = Question(key, selection.text("words") ?: return null, true), q = mark)
    }
    State.Waiting -> {
      val held = selection.text("id") ?: return null
      if (order.settledWait == digest(held) || current.until != selection.time("until")) return null
      current.copy(wait = Wait(held, selection["now"] == JsonPrimitive(true)))
    }
    else -> null
  }
}

internal fun Context.button(action: String, ticket: String, selection: JsonObject? = null) = PendingIntent.getBroadcast(
  this, 0, Intent(this, CardPress::class.java).setAction(action).setIdentifier(ticket).apply {
    if (selection != null) putExtra("selection", selection.toString())
  }, PendingIntent.FLAG_IMMUTABLE,
)

internal fun Press.allowed(context: Context): Boolean {
  if (!decision) return true
  val guard = context.getSystemService<KeyguardManager>() ?: return false
  return permitted(Build.VERSION.SDK_INT, guard.isDeviceLocked, guard.isKeyguardLocked)
}

internal fun NotificationCompat.Builder.buttons(
  context: Context, actions: List<Press>, ticket: String, api: Int = Build.VERSION.SDK_INT, selection: JsonObject? = null,
) {
  for (press in actions) {
    if (!press.supported(api)) continue
    addAction(NotificationCompat.Action.Builder(null, context.getString(press.label), context.button(press.name, ticket, selection))
      .setAuthenticationRequired(press.decision).setAllowGeneratedReplies(false).build())
  }
}

internal fun NotificationCompat.Builder.live(context: Context, asking: Boolean) {
  if (NotificationManagerCompat.from(context).canPostPromotedNotifications()) setRequestPromotedOngoing(true)
  if (asking) setShortCriticalText(context.getString(R.string.asking_chip))
}

class CardPress : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val ticket = intent.identifier ?: return
    if (intent.action == "dismiss") return Working.dismissed(ticket)
    if (intent.action == "end") return CallService.end(ticket)
    val press = Press.entries.find { it.name == intent.action } ?: return
    if (press == Press.Mute || press == Press.Unmute) return CallService.control(ticket, press)
    val selection = intent.getStringExtra("selection")?.json() ?: return
    val unlocked = press.allowed(context)
    val pending = goAsync()
    val finished = java.util.concurrent.atomic.AtomicBoolean()
    val timeout = Runnable { if (finished.compareAndSet(false, true)) pending.finish() }
    val main = android.os.Handler(android.os.Looper.getMainLooper())
    main.postDelayed(timeout, 8_000)
    Working.pressed(ticket, press, selection, unlocked) {
      main.removeCallbacks(timeout)
      timeout.run()
    }
  }
}
