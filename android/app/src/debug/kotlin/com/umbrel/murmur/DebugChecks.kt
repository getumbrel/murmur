// Checks that need Android's actual builders, type metrics and pixels. Run through
// DebugLive's checks in a debug installation. The release app has no such receiver.

package com.umbrel.murmur

import android.app.Notification
import android.content.Context
import android.os.Build
import androidx.core.app.NotificationCompat

internal fun checkCards(context: Context): String {
  val ticket = java.util.UUID.randomUUID().toString()
  for (api in listOf(29, 30, 31, 35, 37)) for (press in Press.entries) {
    val builder = NotificationCompat.Builder(context, Notifier.AGENTS).setSmallIcon(R.drawable.ic_note)
    builder.buttons(context, listOf(press), ticket, api)
    val actions = builder.build().actions.orEmpty()
    if (api < 31 && press != Press.Mute) check(actions.isEmpty())
    else {
      check(actions.single().title == context.getString(press.label))
      if (Build.VERSION.SDK_INT >= 31) check(actions.single().isAuthenticationRequired == (press != Press.Mute))
    }
  }
  val agent = Agent("default", "Hermes", 278.0, "default")
  val target = Target("home", "murmur:chat:example", "/chat/default/example")
  val now = System.currentTimeMillis()
  val agentWork = Work(agent, target, now, "Private title", now - 10_000, State.Asking,
    Question(digest("first"), "pwd", true), null, null)
  val card = Card("example", target.slot("example"), "profile")
  fun build(work: Work, alert: Boolean): Notification {
    card.replace(work, now + FRESH)
    val n = checkNotNull(context.notification(card, alert, now))
    check(n.flags and Notification.FLAG_LOCAL_ONLY != 0 && n.visibility == Notification.VISIBILITY_PRIVATE)
    check((n.flags and Notification.FLAG_ONLY_ALERT_ONCE == 0) == alert)
    val public = checkNotNull(n.publicVersion)
    val countdownFits = work.state != State.Waiting || context.room(context.getString(R.string.again,
      android.text.format.DateFormat.getTimeFormat(context).format(java.util.Date(work.until!!))), 124)
    val feedbackFits = work.state != State.Stale || context.room(context.getString(R.string.changed), 136)
    if (countdownFits && feedbackFits && context.room(public.extras.getString(Notification.EXTRA_TITLE).orEmpty()) &&
      context.room(public.extras.getString(Notification.EXTRA_TEXT).orEmpty())) check(public.getLargeIcon() != null)
    check(public.actions.isNullOrEmpty())
    val text = listOf(Notification.EXTRA_TITLE, Notification.EXTRA_TEXT, Notification.EXTRA_SUB_TEXT).mapNotNull { public.extras.getCharSequence(it) }.joinToString()
    check(("Hermes" in text || !feedbackFits && "Open Murmur" in text && "to check" in text) && "Private" !in text && "pwd" !in text && "reference" !in text)
    check(digest("first") !in n.extras.toString())
    return n
  }
  val answers = build(agentWork, true).actions.orEmpty()
  if (context.resources.configuration.fontScale > 1.15f || Build.VERSION.SDK_INT < 31) check(answers.isEmpty())
  else if (context.resources.configuration.smallestScreenWidthDp >= 360)
    check(answers.map { it.title.toString() } == listOf(context.getString(R.string.deny), context.getString(R.string.allow)))
  val wide = agentWork.copy(q = digest("second").questionMark(), ask = Question(digest("second"), "W".repeat(40), true))
  check(build(wide, false).actions.isNullOrEmpty())
  val wait = agentWork.copy(state = State.Waiting, ask = null, until = now + 60_000, wait = Wait("example", false))
  val legacy = build(wait, false)
  if (Build.VERSION.SDK_INT >= 31) check(legacy.actions.single().title == context.getString(R.string.cancel_wait))
  check(card.claim(card.receipt!!, Press.Cancel, now) != null)
  val telling = checkNotNull(context.notification(card, false, now))
  check(telling.actions.isNullOrEmpty() && telling.timeoutAfter in 1L..TELLING)
  for (seed in listOf("default", "atlas", "芽🌱", "willow", "owl", "fern")) {
    val frames = mutableSetOf<Int>()
    for (dressed in listOf(false, true)) for (pose in Pose.entries) {
      val icon = Buddy(seed).icon(278.0, pose, dressed)
      val side = 192
      val pixels = IntArray(side * side)
      icon.getPixels(pixels, 0, side, 0, 0, side, side)
      check(frames.add(pixels.contentHashCode()))
      for (i in 0 until side) {
        check((pixels[i] or pixels[pixels.lastIndex - i] or pixels[i * side] or pixels[i * side + side - 1]) ushr 24 == 0)
      }
      check(pixels.count { it ushr 24 > 158 } > 9500)
      check(pixels.maxOf { it ushr 24 } == if (pose == Pose.Asleep) 217 else 255)
    }
  }
  return "Passed action gates 29/30/31/35/37, public and private, Telling, 96 bitmaps. Answers shown: ${answers.size}"
}
