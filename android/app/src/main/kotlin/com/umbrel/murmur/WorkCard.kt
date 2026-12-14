// One standard notification. The system owns the collapsed view and the heads-up, so
// allow for the narrower of them, including the room for both pictures and the bell.

package com.umbrel.murmur

import android.app.Notification
import android.content.Context
import android.graphics.Paint
import android.graphics.Typeface
import android.os.Build
import android.text.BidiFormatter
import android.text.TextPaint
import android.text.style.TextAppearanceSpan
import android.text.format.DateFormat
import android.util.TypedValue
import androidx.core.app.NotificationCompat
import java.util.Date

// In the narrower row the command starts after the app icon. Leave
// the expander its column at the other end. The bell shares the title.
// The picture costs another 48 dp plus its gutter. Keep a tenth free.
internal fun commandRoom(width: Int, modern: Boolean, picture: Boolean): Float {
  val margins = if (modern) 88 + 76 else 68 + 72
  return (minOf(width, 450) - margins - if (picture) 64 else 0) * .9f
}

internal fun fits(width: Int, scale: Float, words: Float, label: Float, modern: Boolean = true) =
  width >= 360 && scale <= 1.15f && words > 0 && words <= commandRoom(width, modern, false) &&
    label <= (minOf(width, 411) - 144) / 2

// Use the framework's notification family, including its font scaling.
// On releases without a device override use the public Material style.
@Suppress("DiscouragedApi")
private fun Context.template(suffix: String, fallback: Int): TextPaint {
  val style = resources.getIdentifier("TextAppearance.DeviceDefault.Notification$suffix", "style", "android")
  return TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
    density = resources.displayMetrics.density
    TextAppearanceSpan(this@template, if (style == 0) fallback else style).updateMeasureState(this)
  }
}

private fun Context.bodyWidth(text: String) =
  template("", android.R.style.TextAppearance_Material_Notification).measureText(text) / resources.displayMetrics.density

// The call has its own portrait column. From Android 16 the
// clock moves up and the line can go as far as the end margin.
internal fun Context.caption(words: Saying): String? {
  val paint = template("", android.R.style.TextAppearance_Material_Notification)
  val margins = if (Build.VERSION.SDK_INT >= 36) 88 + 32 else 96 + 72
  val room = (minOf(450, resources.configuration.smallestScreenWidthDp) - margins) * .9f
  return words.fit { paint.measureText(it) / paint.density <= room }
}

internal fun Context.callClock(name: String, state: String? = null): Boolean {
  val title = template(".Title", android.R.style.TextAppearance_Material_Notification_Title)
  val info = template(".Info", android.R.style.TextAppearance_Material_Notification_Info)
  val extra = state?.let { " · $it" }.orEmpty()
  val pixels = title.measureText(name) + info.measureText(" · ${getString(R.string.app_name)}$extra · 00:00:00")
  // CallStyle starts the name after the caller picture, at 96 dp.
  return pixels / resources.displayMetrics.density <= (minOf(450, resources.configuration.smallestScreenWidthDp) - 96 - 72) * .9f
}

internal fun Context.offers(work: Work): List<Press> {
  val ask = work.ask ?: return work.actions
  if (!ask.answers || work.actions.isEmpty()) return emptyList()
  val config = resources.configuration
  val paint = template(".Title", android.R.style.TextAppearance_Material_Notification_Title)
  val label = work.actions.maxOf { paint.measureText(getString(it.label)) } / resources.displayMetrics.density
  return if (fits(config.smallestScreenWidthDp, config.fontScale, bodyWidth(ask.words), label,
      Build.VERSION.SDK_INT >= 36)) work.actions else emptyList()
}

// Reserve the icon column only when both lines will still fit. Android
// gives the collapsed title and text just one line each.
internal fun Context.room(text: String, reserve: Int = if (resources.configuration.fontScale <= 1.15f) 220 else 252): Boolean {
  val metrics = resources.displayMetrics
  val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    typeface = Typeface.DEFAULT_BOLD
    textSize = TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 15f, metrics)
  }
  return paint.measureText(text) / metrics.density <= minOf(411, resources.configuration.smallestScreenWidthDp) - reserve
}

internal fun Context.publicCard(title: String, agent: Agent? = null, pose: Pose = Pose.Idle, line: String? = null) =
  NotificationCompat.Builder(this, Notifier.AGENTS)
    .setSmallIcon(R.drawable.ic_note)
    .setContentTitle(title)
    .setContentText(line)
    .setLocalOnly(true)
    .setShowWhen(false)
    .apply { if (agent != null && room(title) && room(line.orEmpty())) setLargeIcon(agent.icon(pose)) }
    .build()

internal fun Context.notification(card: Card, alert: Boolean, now: Long): Notification? {
  val work = card.work ?: return null
  val remaining = card.expires - now
  if (remaining <= 0) return null
  val state = if (card.sending) State.Telling else work.state
  val name = BidiFormatter.getInstance().unicodeWrap(work.agent.name)
  var title = when (state) {
    State.Working -> getString(R.string.working, name)
    State.Asking -> getString(R.string.asking, name)
    State.Waiting -> name
    State.Telling -> getString(R.string.telling, name)
    State.Unreachable -> getString(R.string.unreachable, name)
    State.Stale -> name
    State.Done, State.Gone -> return null
  }
  val asking = state == State.Asking
  val waiting = state == State.Waiting
  val clock = work.until?.let { BidiFormatter.getInstance().unicodeWrap(DateFormat.getTimeFormat(this).format(Date(it))) }
  var line = when {
    asking -> work.ask?.words
    waiting -> clock?.let { getString(R.string.again, it) }
    state == State.Stale -> getString(R.string.changed)
    else -> work.title
  }
  // The title competes with the chevron and a recent bell. The second
  // line gets that space back. Give up the clock and picture first.
  var expandedLine: String? = null
  var split = false
  val running = (state == State.Working || waiting && clock != null) && room(title, 252) &&
    resources.configuration.fontScale <= 1.15f
  when (state) {
    State.Working, State.Asking -> if (!room(title, 192)) {
      split = true
      if (!asking || offers(work).isEmpty()) {
        title = name
        line = getString(if (asking) R.string.asking_first else R.string.at_work)
      } else title = getString(R.string.asking_first)
    }
    State.Telling, State.Unreachable -> if (!room(title, 180)) {
      split = true
      // On recent releases the bell sits beside the first line,
      // even with the picture removed. Move “reach” down with the name.
      val at = if (android.os.Build.VERSION.SDK_INT >= 36 && state == State.Unreachable &&
        !room(title.substringBeforeLast(' '), 206)) title.indexOf(' ') + 1 else title.indexOf(name)
      line = title.substring(at)
      title = title.take(at).trim()
    }
    State.Waiting -> if (line != null && !room(line, 124)) {
      // One line below the name when collapsed. Keep the whole
      // time there and put the sentence back when expanded.
      expandedLine = getString(R.string.asking_again) + "\n" + clock
      line = clock
    }
    State.Stale -> if (line != null && !room(line, 136)) {
      // The redacted template cannot expand. Use both lines for the
      // sentence there. Expansion restores the name over the sentence.
      expandedLine = line.replace(" to ", "\nto ")
      title = expandedLine.substringBefore('\n')
      line = expandedLine.substringAfter('\n')
    }
  }
  val ongoing = waiting || state == State.Working || asking || state == State.Telling
  val picture = if (asking && !split && work.ask != null)
    bodyWidth(work.ask.words) <= commandRoom(resources.configuration.smallestScreenWidthDp, Build.VERSION.SDK_INT >= 36, true)
  else room(line.orEmpty())
  val builder = NotificationCompat.Builder(this, Notifier.AGENTS)
    .setSmallIcon(R.drawable.ic_note)
    .apply { if (expandedLine == null && room(title, if (asking) 192 else 220) && picture) setLargeIcon(work.agent.icon(work.pose)) }
    .setColor(if (asking) oklch(0.8, 0.15, 75.0).color() else getColor(R.color.accent))
    .setContentTitle(title)
    .setContentIntent(Notifier.tap(this, card.slot))
    .setCategory(NotificationCompat.CATEGORY_STATUS)
    .setOngoing(ongoing)
    // A cold tap still needs the sealed route when Application starts.
    // Working.open retires feedback after resolving its destination.
    .setDeleteIntent(button("dismiss", card.receipt!!))
    .setSilent(!alert)
    .setOnlyAlertOnce(!alert)
    // The question is new even when the turn started minutes ago. Android can
    // suppress a heads-up with an old timestamp. Keep since for the return to work.
    .setWhen(if (asking) now else work.until ?: work.since.coerceAtMost(now))
    .setShowWhen(running)
    .setUsesChronometer(running)
    .setChronometerCountDown(waiting)
    .setTimeoutAfter(if (state == State.Telling) minOf(TELLING, remaining) else remaining)
    .setLocalOnly(true)
    .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
    .setPublicVersion(when (state) {
      State.Waiting, State.Stale -> publicCard(title, work.agent.takeIf { expandedLine == null }, work.pose, line)
      State.Asking -> publicCard(name, work.agent, work.pose, getString(R.string.asking_first))
      State.Working -> publicCard(name, work.agent, work.pose, getString(R.string.at_work))
      State.Telling, State.Unreachable -> publicCard(title, work.agent, work.pose, line.takeIf { split })
    })
  if (line != null) {
    val expanded = NotificationCompat.BigTextStyle()
    if (asking && split && work.ask != null && title == name)
      expanded.bigText("$line\n${work.ask.words}")
    else {
      if (expandedLine != null) expanded.setBigContentTitle(name)
      expanded.bigText(expandedLine ?: line)
    }
    builder.setContentText(line).setStyle(expanded)
  }
  if (state == State.Working || asking) builder.live(this, asking)
  val actions = offers(work)
  card.posted = null
  if (card.pending == null && card.login != null && actions.isNotEmpty()) {
    val selection = card.buttonsFor(work, screen())
    val id = card.fingerprint(selection)
    card.posted = id
    builder.buttons(this, actions, id, selection = selection)
  }
  return builder.build()
}
