// A notification can outlive the process. Keep the order separately from the short-lived
// address and button on the phone. Neither the tag Android sees nor the order contains words.

package com.umbrel.murmur

import android.content.Context
import com.umbrel.murmur.relay.Seal
import kotlinx.serialization.json.*
import java.util.Base64
import java.util.UUID

internal const val FRESH = 15 * 60_000L
internal const val TELLING = 5_000L
/** A note waits for its phone for a day at most (server/notifications.ts). The rest is for a clock that's off. */
internal const val KEPT = 7 * 24 * 60 * 60_000L

internal enum class Change { Ignore, Save, Remove, Quiet, Alert }
internal enum class Delivery { Live, End, Reply, Dismissed }
internal enum class Registration { Asked, Confirmed, Withdrawn }
internal enum class Answer { Open, Pending, Answered, Stale }

internal class Order(
  var rev: Long = 0, var last: Delivery = Delivery.End, val heard: MutableSet<String> = mutableSetOf(),
  var question: String? = null, var answer: Answer = Answer.Stale,
  var settledWait: String? = null, var bare: Boolean = false,
) {
  /** A reply is the last picture of its turn. Even a matching withdrawal delivered
   * after it must leave it alone. Equal revisions otherwise mean a replay. */
  fun accept(next: Long, kind: Delivery): Boolean {
    if (next <= rev) return false
    rev = next
    if (kind == Delivery.End && last == Delivery.Reply) return false
    last = kind
    if (kind == Delivery.Reply) {
      // A withdrawal can be just a change of address. Only a reply
      // tells us the turn is over.
      heard.clear()
      bare = false
    }
    return true
  }

  fun alert(work: Work): Boolean {
    if (work.state != State.Asking) {
      bare = false
      return false
    }
    if (work.rev > 0) select(work.q)
    return announce(work.q)
  }

  fun select(mark: String?) {
    if (mark != null && question != mark) {
      question = mark
      answer = Answer.Open
    }
  }

  fun announce(mark: String?): Boolean {
    if (mark == null) {
      val first = !bare
      bare = true
      return first
    }
    val announced = bare
    bare = false
    return heard.add(mark) && !announced
  }

  fun json() = buildJsonObject {
    put("rev", rev)
    put("last", last.name)
    put("heard", JsonArray(heard.map(::JsonPrimitive)))
    put("question", question)
    put("answer", answer.name)
    put("settledWait", settledWait)
    put("bare", bare)
  }

  companion object {
    fun read(value: JsonObject) = Order(value.time("rev") ?: 0, Delivery.valueOf(value.text("last")!!),
      (value["heard"] as JsonArray).mapTo(mutableSetOf()) { it.jsonPrimitive.content },
      value.text("question"), if (value.text("answer") == "Gone") Answer.Stale else Answer.valueOf(value.text("answer")!!),
      value.text("settledWait"),
      value["bare"] == JsonPrimitive(true))
  }
}

internal data class Subscription(
  val target: Target, val device: String, val state: Registration,
  val awaiting: Boolean = state == Registration.Asked,
) {
  fun body() = buildJsonObject {
    put("device", device)
    put("tag", target.tag)
    put("hermes", target.hermes)
    put("knows", 2)
  }
}

internal class Card(
  val murmur: String, val slot: String, val login: String?, val order: Order = Order(),
  var place: String? = null, @Volatile var subscription: Subscription? = null,
  var work: Work? = null, @Volatile var expires: Long = 0, @Volatile var receipt: String? = null,
  var call: String? = null,
) {
  @Volatile var leaving: Subscription? = null
  var generation = 0L
  var draw = 0L
  var waking = false
  var needsRead = false
  // A fingerprint of the last pair of buttons. No key or words in the book.
  var posted: String? = null
  val attemptId get() = attempt?.id
  private data class Attempt(val id: String, val action: Press, val source: Work?, val call: String?,
    val deadline: Long, val rev: Long = source?.rev ?: 0L) {
    val key = source?.ask?.key
    val wait = source?.wait?.id
  }
  @Volatile private var attempt: Attempt? = null
  val pending get() = attempt?.action
  val pressed get() = attempt?.source
  val sending get() = attempt?.id == receipt && receipt != null

  /** Nothing is going on, and nothing older than its last news can still be on its way. */
  fun spent(now: Long) = work == null && subscription == null && leaving == null && attempt == null &&
    !waking && order.rev < now - KEPT

  // Leaving the window can expose a question for the first time. A
  // redraw stripped of its mark must never make a second sound.
  fun announce() = work?.let { (it.q != null || order.rev == 0L) && order.alert(it) } == true

  fun interrupt() {
    attempt = null
    if (order.answer == Answer.Pending) order.answer = Answer.Open
    plain()
  }

  fun change(sub: Subscription?) {
    subscription = sub
    if (sub?.state == Registration.Asked) plain()
  }

  fun confirm(sub: Subscription): Boolean {
    if (subscription !== sub || sub.state != Registration.Asked) return false
    subscription = sub.copy(state = Registration.Confirmed)
    return true
  }

  fun replace(next: Work?, deadline: Long = 0, owner: String? = null) {
    posted = null
    receipt = next?.let { UUID.randomUUID().toString() }
    work = next
    expires = deadline
    call = owner
    place = next?.target?.place
  }

  fun plain(): Change {
    needsRead = true
    val old = work ?: return Change.Save
    replace(old.plain().copy(q = null), expires, call)
    return Change.Quiet
  }

  // The short withdrawal has no identity to display. It only ever
  // addresses an existing slot. Keep a reply that has already landed.
  fun withdrawal(body: JsonObject): Change {
    val tag = body.text("tag") ?: return Change.Ignore
    val hermes = body.text("hermes") ?: return Change.Ignore
    if (body.text("state") != "gone" || digest(murmur, hermes, tag) != slot) return Change.Ignore
    return retire(body.time("rev") ?: return plain())
  }

  private fun retire(rev: Long): Change {
    if (rev <= order.rev) return Change.Ignore
    if (!order.accept(rev, Delivery.End)) return Change.Save
    val sub = subscription
    if (sub?.state == Registration.Confirmed && !sub.awaiting) change(null)
    waking = false
    needsRead = false
    replace(null)
    return Change.Remove
  }

  /** Any publisher can advance the number. Only a matching question
   * can add detail below it, and never over an explicit withdrawal. */
  fun update(next: Work, now: Long, viewed: Boolean, route: String?, delivery: Boolean = false,
    read: Boolean = false): Change {
    val old = work
    if (next.rev == 0L) {
      if (old != null || order.rev > 0 || next.ended) return plain()
      replace(next.plain(), minOf(now + FRESH, next.until ?: Long.MAX_VALUE), route)
      needsRead = true
      return Change.Quiet
    }
    if (next.ended) return retire(next.rev)
    val same = old?.state == State.Asking && next.state == State.Asking && old.target == next.target &&
      next.q != null && next.q == old.q
    val fills = same && old?.rev == order.rev && old.ask == null && next.ask != null
    val newer = next.rev > order.rev
    if (!newer && !fills) {
      if (next.rev < order.rev || order.last != Delivery.Live || old == null) return Change.Ignore
      if (!read) {
        if (old.state != next.state || old.target != next.target ||
          next.state == State.Asking && (!same || next.ask != null && next.ask != old.ask) ||
          next.state == State.Waiting && (old.wait != next.wait || old.until != next.until)) return plain()
        return Change.Ignore
      }
    }
    if (newer) order.accept(next.rev, Delivery.Live)
    val sub = subscription
    if (delivery && sub?.state == Registration.Confirmed && sub.awaiting) subscription = sub.copy(awaiting = false)
    waking = next.state == State.Waiting
    val deadline = minOf(next.until ?: Long.MAX_VALUE, order.rev + FRESH, now + FRESH)
    if (deadline <= now) {
      replace(null)
      return Change.Remove
    }
    val conflict = same && old?.ask != null && next.ask != null && old.ask.words != next.ask.words
    val chosen = when {
      fills && !newer -> old!!.copy(agent = next.agent, ask = next.ask)
      same && next.ask == null && old?.ask != null -> old.copy(rev = next.rev)
      else -> next
    }
    if (viewed) order.select(chosen.q)
    val alert = !viewed && order.alert(chosen)
    val settled = chosen.q != null && chosen.q == order.question && order.answer in setOf(Answer.Answered, Answer.Stale) ||
      chosen.wait != null && digest(chosen.wait.id) == order.settledWait
    val uncertain = conflict || sub?.state == Registration.Asked || chosen.incomplete || chosen.agent.name.isBlank()
    val keep = same && !needsRead && !uncertain && !settled && old?.ask == chosen.ask && chosen.ask != null
    if (keep) {
      if (chosen.rev != old?.rev) replace(chosen, deadline, route ?: call)
      else {
        work = chosen
        if (route != null) call = route
        expires = deadline
      }
      return Change.Quiet
    }
    needsRead = uncertain
    val picture = when {
      conflict -> chosen.plain().copy(q = null)
      uncertain -> chosen.plain()
      settled -> chosen.copy(ask = chosen.ask?.copy(answers = false), wait = null)
      else -> chosen
    }
    replace(picture, deadline, route)
    return if (alert) Change.Alert else Change.Quiet
  }

  /** A claim does not own the picture. A newer selection may already
   * have replaced it by the time the answer comes back. */
  fun claim(ticket: String, action: Press, now: Long, source: Work? = work): Request? {
    val current = source ?: return null
    if (receipt != ticket || attempt != null || expires <= now) return null
    val request = current.request(action, now) ?: return null
    posted = null
    needsRead = false
    attempt = Attempt(ticket, action, current, call, minOf(expires, now + TELLING))
    if (current.ask != null) order.answer = Answer.Pending
    return request
  }

  fun maySend(ticket: String, action: Press, now: Long) = attempt?.let {
    it.id == ticket && receipt == ticket && action == it.action && now < it.deadline && now < expires
  } == true

  fun matches(call: String, action: String, key: String, id: String?) = attempt?.let {
    it.id == id && it.call == call && it.action.name.lowercase() == action && it.key == key
  } == true

  fun settle(ticket: String, result: String?, now: Long, hasLive: Boolean = false): Boolean {
    val press = attempt?.takeIf { it.id == ticket } ?: return false
    attempt = null
    if (press.key != null && press.key.questionMark() == order.question) order.answer = when (result) {
      "accepted" -> Answer.Answered
      "stale" -> Answer.Stale
      else -> Answer.Open
    }
    if (press.wait != null && result in setOf("cancelled", "accepted", "tooLate"))
      order.settledWait = digest(press.wait)
    val current = work ?: return true
    if (order.rev > press.rev && result != null) {
      // A later decision already owns the row. Only retire answers
      // belonging to this press, never those of its successor.
      if (current.ask?.key == press.key && press.key != null || current.wait?.id == press.wait && press.wait != null) plain()
    } else if (order.rev > press.rev || hasLive) plain()
    else {
      val feedback = current.after(press.action, result)
      if (now >= expires) replace(null)
      else replace(feedback ?: current.plain(), now + 60_000)
      needsRead = true
    }
    return true
  }

  fun finish(ticket: String, original: Work, reply: JsonObject?, now: Long, viewed: Boolean): Change {
    val live = original.live(reply)
    val number = (reply?.get("live") as? JsonObject)?.time("rev")
    val matched = settle(ticket, reply?.text("result"), now, number != null)
    if (live == null && number != null && order.accept(number, Delivery.Live)) return plain()
    if (live != null) {
      val change = update(live, now, viewed, null, read = true)
      if (change != Change.Ignore) return change
    }
    return if (matched) Change.Quiet else Change.Ignore
  }

  // Never write an offer. A cold process asks for a fresh selection.
  fun json() = buildJsonObject {
    put("version", VERSION)
    put("murmur", murmur)
    put("slot", slot)
    put("login", login)
    put("generation", generation)
    put("order", order.json())
    put("place", place)
    put("waking", waking)
    posted?.let { put("posted", it) }
    subscription?.let { put("subscription", it.record()) }
    leaving?.let { put("leaving", it.record()) }
    work?.let {
      put("work", it.plain().copy(q = null).record())
      put("call", call)
      put("expires", expires)
    }
    attempt?.let {
      put("attempt", it.id)
      put("pending", it.action.name)
    }
  }

  companion object {
    private const val VERSION = 4

    fun read(value: JsonObject): Card = with(value) {
      // Keep the previous format’s floor and withdrawal address. Its
      // receipt, saved answers and unconfirmed delivery cannot be used.
      require(time("version") in 3L..VERSION.toLong())
      val order = Order.read(getValue("order").jsonObject)
      val card = Card(text("murmur")!!, text("slot")!!, text("login")!!, order, text("place"))
      card.generation = getValue("generation").jsonPrimitive.long
      card.waking = get("waking") == JsonPrimitive(true) || text("waking") != null
      card.subscription = get("subscription")?.jsonObject?.subscription()
      card.leaving = get("leaving")?.jsonObject?.subscription()
      get("work")?.jsonObject?.work()?.let {
        card.replace(it.copy(q = null), time("expires")!!, text("call"))
        card.needsRead = true
        card.posted = text("posted")
      }
      text("attempt")?.let {
        card.attempt = Attempt(it, Press.valueOf(text("pending")!!), null, null, 0, order.rev)
      }
      card
    }
  }
}

private fun Target.record() = buildJsonObject {
  put("hermes", hermes)
  put("tag", tag)
  put("path", path)
}

private fun JsonObject.target() = Target(text("hermes")!!, text("tag")!!, text("path")!!)

private fun Subscription.record() = buildJsonObject {
  put("target", target.record())
  put("device", device)
  put("state", state.name)
  put("awaiting", awaiting)
}

private fun JsonObject.subscription() = Subscription(getValue("target").jsonObject.target(), text("device")!!,
  Registration.valueOf(text("state")!!), get("awaiting") == JsonPrimitive(true))

private fun Work.record() = buildJsonObject {
  put("target", target.record())
  put("rev", rev)
  put("name", agent.name)
  put("seed", agent.seed)
  put("hue", agent.hue)
  put("agent", agent.id)
  put("title", title)
  put("state", state.name)
  put("since", since)
  put("q", q)
  put("until", until)
}

private fun JsonObject.work(): Work {
  val agent = Agent(text("agent")!!, getValue("name").jsonPrimitive.content, getValue("hue").jsonPrimitive.double, text("seed")!!)
  return Work(agent, getValue("target").jsonObject.target(), time("rev") ?: 0, text("title"), time("since")!!,
    State.valueOf(text("state")!!), null, time("until"), null, q = text("q"))
}

/** Seal the address, the order and the claim before posting or sending. */
// The edit extension loses commit's success bit. Do not send a press when
// its claim could not be made durable.
@android.annotation.SuppressLint("UseKtx")
internal class CardBook(context: Context, private val seal: Seal = KeystoreSeal("murmur.cards")) {
  private val prefs = context.getSharedPreferences("cards", Context.MODE_PRIVATE)

  fun load(lost: (String) -> Unit) = buildMap {
    for ((slot, raw) in prefs.all) {
      val card = runCatching {
        val bytes = Base64.getDecoder().decode(raw as String)
        Card.read(seal.open(bytes)!!.decodeToString().json()!!)
      }.getOrNull()
      if (card != null && card.slot == slot) put(slot, card) else lost(slot)
    }
  }

  fun save(card: Card) {
    val bytes = seal.close(card.json().toString().encodeToByteArray())
    check(prefs.edit().putString(card.slot, Base64.getEncoder().encodeToString(bytes)).commit())
  }

  fun remove(slots: List<String>) {
    val edit = prefs.edit()
    for (slot in slots) edit.remove(slot)
    check(edit.commit())
  }
}
