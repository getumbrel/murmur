// The call's one private line. Keep it apart from Call, which also goes to
// the writer of the question card. Only the microphone service needs the words.

package com.umbrel.murmur

import kotlinx.serialization.json.JsonObject
import java.text.BreakIterator

internal class Saying(private val yours: Boolean, private val text: String) {
  fun fit(fits: (String) -> Boolean): String? {
    if (fits(text)) return text
    // Expanded CallStyle can wrap and push both controls down.
    // Keep the start of the agent's phrase and the end of yours.
    var part = text
    while (' ' in part) {
      part = if (yours) part.substringAfter(' ') else part.substringBeforeLast(' ')
      val line = if (yours) "… $part" else "$part…"
      if (fits(line)) return line
    }
    // One word alone can be wider than the line, as can a sentence
    // without spaces. Keep each letter or emoji whole.
    val letters = BreakIterator.getCharacterInstance()
    letters.setText(part)
    var at = if (yours) letters.first() else letters.last()
    val end = if (yours) part.length else 0
    while (at != end && at != BreakIterator.DONE) {
      val line = if (yours) "…" + part.substring(at) else part.substring(0, at) + "…"
      if (fits(line)) return line
      at = if (yours) letters.next() else letters.previous()
    }
    return null
  }
}

internal fun JsonObject.saying(): Saying? {
  val line = get("saying") as? JsonObject ?: return null
  val by = line.text("by") ?: return null
  if (by != "you" && by != "agent") return null
  val text = line.text("text") ?: return null
  if (text.any { it.isISOControl() || it == '\u2028' || it == '\u2029' }) return null
  val letters = BreakIterator.getCharacterInstance()
  letters.setText(text)
  val end = letters.next(44)
  if (end != BreakIterator.DONE && end < text.length) return null
  return Saying(by == "you", text)
}

// Only changes to the words wait. One wake reads the latest report,
// even if the voice stops growing just before the second is up.
internal class CallWords {
  var latest: Saying? = null
    private set
  private var next = 0L

  fun change(words: Saying?, wordsOnly: Boolean, now: Long): Long {
    latest = words
    if (words != null && wordsOnly && now < next) return next - now
    return 0
  }

  fun clear() {
    latest = null
    next = 0
  }

  fun shown(now: Long) {
    next = if (latest == null) 0 else now + 1000
  }
}

internal fun callLine(state: String, question: String?, words: String?, step: String?, showDetail: Boolean) =
  if (showDetail) question ?: words ?: step ?: state else state
