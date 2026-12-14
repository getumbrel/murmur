// What a page and an opened message can tell the phone. Only the deadline in a push is in
// seconds. The key and the wait id travel back exactly as they came, never made from the words.

package com.umbrel.murmur

import com.umbrel.murmur.relay.Push
import kotlinx.serialization.json.*
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.util.Base64

internal fun String.json() = runCatching { Json.parseToJsonElement(this) as? JsonObject }.getOrNull()
internal fun JsonObject.text(key: String) = (get(key) as? JsonPrimitive)?.takeIf { it.isString }?.content?.takeIf { it.isNotBlank() }
internal fun JsonObject.time(key: String) = (get(key) as? JsonPrimitive)?.takeUnless { it.isString }?.longOrNull?.takeIf { it in 1..9007199254740991L }
internal fun digest(vararg parts: String): String {
  val bytes = JsonArray(parts.map(::JsonPrimitive)).toString().encodeToByteArray()
  return Base64.getUrlEncoder().withoutPadding().encodeToString(MessageDigest.getInstance("SHA-256").digest(bytes))
}

internal data class Agent(val id: String, val name: String, val hue: Double, val seed: String) {
  fun icon(pose: Pose) = Buddy(seed).icon(hue, pose)
}

internal fun JsonObject.agent(): Agent? {
  // An ordinary note gives just the name. Its link supplies the local
  // id, which must still match the tag and Hermes before use.
  text("agent")?.let { name ->
    val path = text("href")?.takeIf { it.startsWith("/chat/") } ?: return null
    val id = runCatching { URLDecoder.decode(path.split('/')[2], "UTF-8") }.getOrNull() ?: return null
    return Agent(id, name.take(100), 278.0, id)
  }
  val who = get("agent") as? JsonObject ?: return null
  val id = who.text("id") ?: return null
  val name = who.text("name") ?: return null
  val hue = (who["hue"] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull?.takeIf { it.isFinite() } ?: return null
  return Agent(id, name.take(100), hue % 360, who.text("seed")?.take(200) ?: id)
}

internal data class Target(val hermes: String, val tag: String, val path: String) {
  val chat get() = tag.removePrefix(PREFIX)
  val place get() = "$path?hermes=$hermes"
  fun slot(murmur: String) = digest(murmur, hermes, tag)

  companion object {
    const val PREFIX = "murmur:chat:"
    private val routine = Regex("cron_[0-9a-z]+_[0-9]{8}_[0-9]{6}", RegexOption.IGNORE_CASE)
    private val server = Regex("[a-zA-Z0-9_-]{1,64}")
    private fun part(value: String) = URLEncoder.encode(value, "UTF-8").replace("+", "%20").replace("%7E", "~")
      .replace("%21", "!").replace("%27", "'").replace("%28", "(").replace("%29", ")")

    fun group(note: Push.Note): Boolean {
      val id = note.tag?.takeIf { it.startsWith("murmur:group:") }?.removePrefix("murmur:group:") ?: return false
      if (id.isBlank() || id == "." || id == "..") return false
      val path = "/group/${part(id)}"
      return note.href == path || server.matches(note.hermes.orEmpty()) && note.href == "$path?hermes=${note.hermes}"
    }

    fun read(hermes: String?, tag: String?, href: String?, profile: String?, call: Boolean = false, note: Boolean = false): Target? {
      if (hermes == null || !server.matches(hermes) || tag == null || !tag.startsWith(PREFIX)) return null
      val chat = tag.removePrefix(PREFIX)
      if (chat.isBlank() || chat.length > 256 || (!note && routine.matches(chat))) return null
      val agent = profile ?: runCatching { URLDecoder.decode(href?.split('/')?.get(2), "UTF-8") }.getOrNull() ?: return null
      if (agent.isBlank() || '~' in agent && agent.substringBefore('~') != hermes) return null
      val local = agent.removePrefix("$hermes~")
      if (local.isBlank() || listOf(local, chat).any { it == "." || it == ".." || it != it.trim() }) return null
      val target = Target(hermes, tag, "/chat/${part(local)}/${part(chat)}")
      val page = "/chat/${part(agent)}/${part(chat)}"
      if (Push.place(target.path) != target.path || !(call && href == null ||
          href == page || href == target.path || href == target.place)) return null
      return target
    }
  }
}

internal data class Question(val key: String, val words: String, val answers: Boolean)

// A short mark can travel without the decision. It can identify a refresh,
// but only a matching key in the private selection can supply an answer.
private val decisionKey = Regex("[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]")
internal val shortMark = Regex("[A-Za-z0-9_-]{21}[AQgw]")
internal fun String.questionMark(): String? {
  if (!decisionKey.matches(this)) return null
  val bytes = MessageDigest.getInstance("SHA-256").digest("murmur-live-q-1 $this".encodeToByteArray())
  return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes.copyOf(16))
}

internal fun String.command() = length in 1..90 && all { it in ' '..'~' } &&
  first() != ' ' && last() != ' ' && "  " !in this && split(' ').all { it.length <= 40 } &&
  !endsWith('?') && !endsWith("...")

private fun JsonObject.question(): Question? {
  val ask = get("ask") as? JsonObject ?: return null
  val key = ask.text("key").orEmpty()
  val words = ask.text("words") ?: return null
  val offered = ask["answers"] == JsonArray(listOf(JsonPrimitive("once"), JsonPrimitive("deny")))
  return Question(key, words, offered && key.questionMark() != null && words.command())
}

internal enum class Press(val label: Int) {
  Deny(R.string.deny), Allow(R.string.allow), Try(R.string.try_now), Cancel(R.string.cancel_wait),
  Mute(R.string.mute), Unmute(R.string.unmute);

  val decision get() = this != Mute
  fun supported(api: Int) = !decision || api >= 31
  fun permitted(api: Int, locked: Boolean, keyguard: Boolean) = !decision || supported(api) && !locked && !keyguard
}

internal data class Call(
  val agent: Agent, val state: String, val since: Long, val muted: Boolean, val doing: String?, val ask: Question?,
  val target: Target?, val rev: Long?, val q: String? = null,
) {
  val control get() = if (muted) Press.Unmute else Press.Mute
  val pose get() = when {
    ask != null -> Pose.Waiting
    state == "listening" -> Pose.Listening
    state == "thinking" -> Pose.Thinking
    state == "speaking" -> Pose.Speaking
    else -> Pose.Idle
  }

  fun question(): Work? {
    if (target == null || ask == null) return null
    return Work(agent, target, rev ?: 0, null, since, State.Asking, ask.takeIf { rev != null && q != null && it.key.questionMark() == q }, null, null, q = q)
  }

  companion object {
    fun read(value: JsonObject): Call? {
      val state = value.text("state")?.takeIf { it in setOf("connecting", "listening", "thinking", "speaking") } ?: return null
      val muted = (value["muted"] as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull ?: return null
      val agent = value.agent() ?: return null
      val target = Target.read(value.text("hermes"), value.text("tag"), value.text("href"), agent.id, call = true)
      return Call(agent, state, value.time("since") ?: return null, muted,
        value.text("doing")?.takeIf { state == "thinking" }, value.question()?.takeIf { state == "thinking" },
        target?.takeIf { "rev" !in value || value.time("rev") != null }, value.time("rev"),
        value.text("q")?.takeIf { it == value.question()?.key?.questionMark() })
    }
  }
}

/** Keep the original call's identity even when call(null) arrives before
 * the microphone is released. A timer from it must never end its successor. */
internal data class Ending(val ticket: String, val since: Long) {
  fun matches(current: String, start: Long?) = current == ticket && start == since

  companion object { const val LIMIT = 2_000L }
}

internal enum class State { Working, Asking, Waiting, Done, Gone, Telling, Unreachable, Stale }
internal data class Wait(val id: String, val now: Boolean)
internal data class Request(val path: String, val body: JsonObject)

internal data class Work(
  val agent: Agent, val target: Target, val rev: Long, val title: String?, val since: Long,
  val state: State, val ask: Question?, val until: Long?, val wait: Wait?,
  val q: String? = ask?.key?.questionMark(),
) {
  val freshUntil get() = if (rev == 0L) Long.MAX_VALUE else rev + FRESH
  val incomplete get() = state == State.Waiting && (until == null || wait == null) ||
    state == State.Asking && (ask == null || q == null)
  fun plain() = copy(ask = null, wait = null)
  val ended get() = state == State.Done || state == State.Gone
  val actions get() = when {
    rev <= 0 -> emptyList()
    state == State.Asking && ask?.answers == true && q != null && ask.key.questionMark() == q && ask.words.command() -> listOf(Press.Deny, Press.Allow)
    state == State.Waiting && wait != null && until != null -> if (wait.now) listOf(Press.Try, Press.Cancel) else listOf(Press.Cancel)
    else -> emptyList()
  }
  val pose get() = when (state) {
    State.Asking -> Pose.Waiting
    State.Waiting, State.Unreachable -> Pose.Asleep
    State.Done -> Pose.Done
    else -> Pose.Working
  }

  fun request(action: Press, now: Long): Request? {
    if (action !in actions || until != null && until <= now) return null
    if (ask != null) return Request("/murmur/notifications/answers", buildJsonObject {
      put("tag", target.tag)
      put("hermes", target.hermes)
      put("key", ask.key)
      put("choice", if (action == Press.Allow) "once" else "deny")
    })
    val route = if (action == Press.Try) "now" else "cancel"
    return Request("/murmur/ask-again/$route", buildJsonObject {
      put("chat", target.chat)
      put("id", wait!!.id)
    })
  }

  // The answer travels over the private connection. Its live part omits
  // the address already known to this press. Never accept a redirect here.
  fun live(reply: JsonObject?): Work? {
    val item = reply?.get("live") as? JsonObject ?: return null
    return read(buildJsonObject {
      put("agent", buildJsonObject {
        put("id", agent.id)
        put("name", agent.name.ifEmpty { agent.id })
        put("seed", agent.seed)
        put("hue", agent.hue)
      })
      put("href", target.place)
      put("hermes", target.hermes)
      put("tag", target.tag)
      put("title", title)
      put("since", item.time("since") ?: if (state == State.Waiting && item.text("state") == "working") item.time("rev") else since)
      for (field in listOf("rev", "q", "state", "detail", "until")) item[field]?.let { put(field, it) }
    }, true)?.copy(agent = agent)
  }

  fun selection(reply: JsonObject?): Work? {
    if (reply?.text("hermes") != target.hermes || reply.text("tag") != target.tag) return null
    return live(reply)
  }

  fun after(action: Press, result: String?): Work? {
    val state = when {
      result == "cancelled" && action == Press.Cancel -> return null
      result == "accepted" && action != Press.Cancel -> return null
      result == "stale" || result == "tooLate" -> State.Stale
      else -> State.Unreachable
    }
    return copy(state = state, ask = null, until = null, wait = null, q = null)
  }

  companion object {
    fun read(value: JsonObject, pushed: Boolean): Work? {
      val agent = value.agent() ?: return null
      val target = Target.read(value.text("hermes"), value.text("tag"), value.text("href"), agent.id) ?: return null
      val rev = value.time("rev") ?: if (pushed || "rev" in value) return null else 0L
      val since = value.time("since") ?: return null
      val state = when (value.text("state")) {
        "working" -> State.Working
        "asking" -> State.Asking
        "waiting" -> State.Waiting
        "done" -> State.Done
        "gone" -> State.Gone
        else -> return null
      }
      val until = value.time("until")?.takeIf { state == State.Waiting }?.let {
        if (pushed) it * 1000 else it
      }
      val detail = if (!pushed) value else (value["detail"] as? JsonObject)?.takeIf { it["v"] == JsonPrimitive(1) }
      val held = detail?.get("wait") as? JsonObject
      val id = held?.text("id")?.takeIf { Regex("[a-zA-Z0-9_-]{22,128}").matches(it) }
      val wait = if (state == State.Waiting && id != null && ("now" !in held || held["now"] == JsonPrimitive(false)))
        Wait(id, "now" !in held) else null
      val ask = detail?.question()?.takeIf { state == State.Asking }
      val mark = if (state != State.Asking || rev == 0L) null
        else value.text("q")?.takeIf(shortMark::matches)
      val offer = ask?.takeIf { mark != null && it.key.questionMark() == mark }
      val identity = mark?.takeUnless { detail?.containsKey("ask") == true && offer == null }
      return Work(agent, target, rev, value.text("title"), since, state, offer, until,
        wait?.takeIf { rev > 0 }, q = identity)
    }
  }
}
