// The page, a sealed message and a button can all change the same notification. Give
// them one writer off the main thread. Only the trip to Murmur happens outside that queue.

package com.umbrel.murmur

import android.annotation.SuppressLint
import android.app.NotificationManager
import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.core.content.getSystemService
import com.umbrel.murmur.relay.Push
import kotlinx.serialization.json.*
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

internal object Working {
  private const val REGISTER = "/murmur/notifications/activities"
  private val writer = Executors.newSingleThreadScheduledExecutor { Thread(it, "Murmur cards") }
  private val registrations = Executors.newSingleThreadExecutor { Thread(it, "Murmur registrations") }
  private val answers = Executors.newCachedThreadPool { Thread(it, "Murmur answer") }
  private val main = Handler(Looper.getMainLooper())
  private lateinit var app: MurmurApp
  private lateinit var book: CardBook
  private val manager get() = app.getSystemService<NotificationManager>()!!
  private val cards = mutableMapOf<String, Card>()
  private var looking: Pair<String, String?>? = null
  private var page: String? = null
  private var pageGeneration = 0L
  private val hidden = mutableSetOf<String>()
  private var device: String? = null
  private var targets = emptyMap<Target, Boolean>()
  private var callSlot: String? = null
  private var owner: String? = null
  private var callKey: String? = null
  private val reading = mutableSetOf<Card>()
  private val now get() = System.currentTimeMillis()

  private fun write(block: () -> Unit) {
    writer.execute {
      try {
        block()
      } catch (e: Exception) {
        android.util.Log.w(TAG, "Couldn’t update a card (${e.javaClass.simpleName})")
      }
    }
  }

  // Firebase may release the process as soon as its callback returns.
  fun delivered() {
    try {
      writer.submit {}.get(5, TimeUnit.SECONDS)
    } catch (_: Exception) {
      // The writer can still finish. Don't hold the messaging service longer.
    }
  }

  fun start(context: MurmurApp) {
    app = context
    book = CardBook(app)
    androidx.core.content.ContextCompat.registerReceiver(app, object : android.content.BroadcastReceiver() {
      override fun onReceive(context: Context, intent: android.content.Intent) = refresh()
    }, android.content.IntentFilter().apply {
      addAction(android.content.Intent.ACTION_TIME_CHANGED)
      addAction(android.content.Intent.ACTION_TIMEZONE_CHANGED)
    }, androidx.core.content.ContextCompat.RECEIVER_NOT_EXPORTED)
    write {
      val active = activeSlots()
      cards += book.load { remove(listOf(it)) }
      // Every chat that ever had a note leaves a card. If they all stayed in the book, each
      // start would open and check more of them than the last, and a tapped note waits for
      // that. (This run still knows them: a note just tapped has left the shade already.)
      val (spent, kept) = cards.values.partition { it.slot !in active && it.spent(now) }
      remove(spent.map { it.slot })
      for (slot in active - cards.keys) manager.cancel(slot, Notifier.NOTE)
      val who = once(::loginFor)
      for (card in kept) if (verified(card, who)) restore(card, card.slot in active)
    }
  }

  private fun activeSlots() = manager.activeNotifications.filter { it.id == Notifier.NOTE }.mapNotNull { it.tag }.toSet()

  private fun restore(card: Card, visible: Boolean) {
    if (card.pending != null) card.interrupt()
    if (card.work != null) {
      // A dead document cannot receive an answer. The numbered
      // selection still has its own signed route to Murmur.
      card.call = null
      if (!visible || card.expires <= now) clear(card)
      else {
        // Android may have started us to deliver a press. Redraw plain,
        // but let that broadcast prove which row was on screen at launch.
        val posted = card.posted
        val receipt = card.receipt
        draw(card)
        if (receipt == card.receipt) card.posted = posted
      }
    }
    (card.leaving ?: card.subscription?.takeIf { it.state == Registration.Asked })?.let { register(card, it) }
    main.post { write { inquire(card) } }
  }

  private fun remove(slots: List<String>) {
    if (runCatching { book.remove(slots) }.isFailure)
      writer.schedule({ write { remove(slots - cards.keys) } }, 3, TimeUnit.SECONDS)
  }

  private fun save(card: Card): Boolean {
    if (runCatching { book.save(card) }.isSuccess) return true
    manager.cancel(card.slot, Notifier.NOTE)
    card.interrupt()
    retryOwner(card)
    return false
  }

  private fun known(murmur: String) = BuildConfig.DEBUG && murmur == "example" ||
    app.model.relay.servers.any { it.id == murmur }

  private fun current(card: Card) = known(card.murmur) && card.generation == Notifier.generation(card.murmur)

  private fun loginFor(murmur: String) = if (BuildConfig.DEBUG && murmur == "example") "example"
    else CardRoute(app, murmur).owner()

  // A busy cookie store tells us nothing about ownership. Hide the
  // picture until it answers, keeping the floor and the original address.
  private fun verified(card: Card, who: (String) -> String? = ::loginFor): Boolean {
    if (cards[card.slot] !== card) return false
    if (!current(card)) {
      drop(card)
      return false
    }
    val owner = who(card.murmur)
    if (owner == null) {
      hide(card)
      return false
    }
    if (owner != card.login || !current(card)) {
      drop(card)
      return false
    }
    return true
  }

  private fun hide(card: Card) {
    manager.cancel(card.slot, Notifier.NOTE)
    main.post { CallService.privacy(card.murmur, card.generation, true) }
    card.plain()
    if (save(card) && card.work != null && current(card))
      Notifier.showNote(app, card.slot, null, null, false, false)
    retryOwner(card)
  }

  private fun retryOwner(card: Card) {
    if (hidden.add(card.slot)) writer.schedule({ write {
      if (hidden.remove(card.slot) && verified(card) && save(card)) {
        main.post { CallService.privacy(card.murmur, card.generation, false) }
        if (card.work != null) draw(card)
        inquire(card)
      }
    } }, 3, TimeUnit.SECONDS)
  }

  fun unknown(murmur: String, generation: Long) = write {
    main.post { CallService.privacy(murmur, generation, true) }
    cards.values.filter { it.murmur == murmur && it.generation == generation }.forEach(::doubt)
  }

  private fun card(murmur: String, slot: String): Card? {
    val session = Notifier.generation(murmur)
    if (!known(murmur)) return null
    cards[slot]?.let { return it.takeIf(::verified) }
    val login = loginFor(murmur) ?: return null
    if (session != Notifier.generation(murmur)) return null
    return Card(murmur, slot, login).also {
      it.generation = session
      cards[slot] = it
    }
  }

  fun open(slot: String, show: (String, String) -> Unit) = write {
    val card = cards[slot] ?: return@write
    val path = card.place ?: return@write
    if (verified(card)) {
      main.post { if (current(card)) show(card.murmur, path) }
      if (card.work?.state in setOf(State.Unreachable, State.Stale)) clear(card)
    }
  }

  fun dismissed(ticket: String) = write {
    val card = cards.values.singleOrNull { it.receipt == ticket } ?: return@write
    // Android can deliver the delete intent for its own timeout before
    // our expiry runs. The row is over, but its wake is still owed.
    if (card.waking && now >= card.expires) return@write clear(card)
    card.order.last = Delivery.Dismissed
    clear(card)
    withdraw(card)
  }

  fun forget(murmur: String, generation: Long = Long.MAX_VALUE, retired: () -> Unit = {}) = write {
    if (page == murmur && pageGeneration < generation) reset()
    if (looking?.first == murmur) looking = null
    val old = cards.values.filter { it.murmur == murmur && it.generation < generation }
    old.forEach { drop(it, erase = false) }
    retired()
    remove(old.map { it.slot })
  }

  private fun drop(card: Card, erase: Boolean = true) {
    card.replace(null)
    card.change(null)
    cards.remove(card.slot)
    if (card.slot == callSlot) { callSlot = null; owner = null; callKey = null }
    hidden.remove(card.slot)
    manager.cancel(card.slot, Notifier.NOTE)
    if (erase) remove(listOf(card.slot))
  }

  private fun reset() {
    page = null
    device = null
    targets = emptyMap()
  }

  fun left(murmur: String) = write {
    if (looking?.first == murmur) looking = null
    // Android may destroy the view after Home. The confirmed subscription
    // still belongs to this installation until a fresh list retires it.
    if (page == murmur) reset()
    reconcile()
  }

  fun page(murmur: String, id: String?, list: List<String>, cached: Boolean, generation: Long) = write {
    if (!known(murmur) || generation != Notifier.generation(murmur) || cached && page != murmur) return@write
    page = murmur
    pageGeneration = generation
    device = id?.takeIf { it.isNotBlank() }
    val reports = if (cached) emptyList() else list.mapNotNull { line ->
      val value = line.json() ?: return@mapNotNull null
      Work.read(value, false) ?: run {
        val tag = value.text("tag")
        val hermes = value.text("hermes")
        val rev = value.time("rev")
        if (tag != null && hermes != null && rev != null)
          cards[digest(murmur, hermes, tag)]?.order?.accept(rev, Delivery.Live)
        null
      }
    }
    val complete = !cached && reports.size == list.size
    if (complete) targets = reports.filterNot { it.ended }.associate { it.target to ('~' !in it.agent.id) }
    for (card in cards.values.filter { it.murmur == murmur }) {
      val sub = card.subscription
      val over = complete && !card.waking && (sub?.target ?: card.work?.target)?.let { it !in targets } == true
      if (sub != null && (sub.device != device || over)) withdraw(card)
      // With Murmur open only the page hears that a turn is over. Ask, so the next one there has a clock of its own.
      else if (over && card.call == null) {
        card.plain()
        inquire(card)
      }
      if (!cached && !complete) doubt(card)
    }
    for (work in reports) {
      val slot = work.target.slot(murmur)
      if (slot !in cards && (work.ended || device == null)) continue
      val card = card(murmur, slot) ?: continue
      apply(card, work)
    }
    if (Notifier.inFront) hideViewed() else publish()
  }

  fun looking(murmur: String, path: String?) = write {
    looking = murmur to path
    if (Notifier.inFront) hideViewed()
  }

  // A tapped note comes right after, in the same turn of the main thread
  // (MainActivity.take). It goes before the walk through every card.
  fun front() {
    write(::hideViewed)
    main.post {
      write { reconcile() }
      connected()
    }
  }

  fun connected() = write {
    caughtUp()
    val who = once(::loginFor)
    for (card in cards.values.toList()) if (card.needsRead && verified(card, who)) inquire(card)
  }

  /**
   * Murmur is open, in front of the person: what its notes say is there to be read, so they go, as a messenger's do. A
   * card for work still going, or waiting on them, stays, and so does another Murmur's note, which isn't what's open.
   */
  fun caughtUp() = write {
    // (With no way out at all, the words on a note may be the only ones here: they stay until it's back.)
    if (!Notifier.inFront || app.model.relay.online() == false) return@write
    for (card in cards.values) if (card.work == null && open(card.murmur)) manager.cancel(card.slot, Notifier.NOTE)
  }

  private fun open(murmur: String) = murmur == app.model.relay.server?.id

  fun away() = write {
    callSlot?.let { cards[it] }?.let { card ->
      val work = card.work
      if (work != null && (device == null || card.murmur != page || work.target !in targets) && verified(card))
        draw(card, card.announce())
    }
    publish()
  }

  private fun viewed(murmur: String, target: Target): Boolean {
    if (!Notifier.inFront || looking?.first != murmur) return false
    val path = looking?.second ?: return false
    val qualified = target.path.replaceFirst("/chat/", "/chat/${target.hermes}~")
    if (path == target.place || path == qualified) return true
    if (path != target.path || page != murmur) return false
    // A short path names the first Hermes only. Never apply it to the
    // other agent with an identical profile and conversation id.
    return targets[target] == true
  }

  private fun hideViewed() {
    for (card in cards.values.toList()) {
      val target = card.work?.target ?: card.subscription?.target ?: continue
      if (viewed(card.murmur, target)) {
        manager.cancel(card.slot, Notifier.NOTE)
        withdraw(card)
      }
    }
  }

  private fun publish() {
    val murmur = page ?: return
    if (pageGeneration != Notifier.generation(murmur)) return
    val id = device ?: return
    if (Notifier.permission(app, true) != "granted") return
    val who = once(::loginFor)
    for (target in targets.keys) {
      val card = cards[target.slot(murmur)] ?: continue
      if (!verified(card, who) || card.work == null || card.expires <= now) continue
      val alert = card.announce()
      if (card.subscription == null) {
        val asked = Subscription(target, id, Registration.Asked)
        card.change(asked)
        draw(card, alert)
        if (card.leaving == null) register(card, asked)
        inquire(card)
      } else draw(card, alert)
    }
  }

  private fun withdraw(card: Card) {
    val sub = card.subscription ?: return
    card.change(null)
    if (card.work != null) {
      card.plain()
      if (!Notifier.inFront) draw(card)
      inquire(card)
    }
    if (card.leaving != null) {
      save(card)
      return
    }
    val leaving = sub.copy(state = Registration.Withdrawn)
    card.leaving = leaving
    save(card)
    register(card, leaving)
  }

  private fun register(card: Card, sub: Subscription, retry: Int = 0) {
    val cancel = sub.state == Registration.Withdrawn
    registrations.execute {
      val method = if (cancel) "DELETE" else "POST"
      val result = CardRoute(app, card.murmur).send(card, sub.target, Request(REGISTER, sub.body()), method) {
        current(card) && (if (cancel) card.leaving === sub else card.subscription === sub)
      }
      write {
        if (cards[card.slot] !== card || !current(card)) return@write
        if ((if (cancel) card.leaving else card.subscription) !== sub) return@write
        val refused = result?.get("refused") == JsonPrimitive(true)
        if (!refused && result?.get("ok") != JsonPrimitive(true)) return@write retry(card, sub, retry)
        if (cancel) {
          card.leaving = null
          save(card)
          card.subscription?.let { register(card, it) }
        } else {
          if (refused) card.change(null) else card.confirm(sub)
          save(card)
          if (verified(card)) doubt(card)
        }
      }
    }
  }

  private fun retry(card: Card, sub: Subscription, count: Int) {
    writer.schedule({
      if (cards[card.slot] === card && (card.leaving === sub || card.subscription === sub))
        register(card, sub, count + 1)
    }, 15L shl count.coerceAtMost(4), TimeUnit.SECONDS)
  }

  private fun inquire(card: Card, source: Work? = null) {
    val old = card.work ?: source ?: return
    if (!card.needsRead || cards[card.slot] !== card || !current(card) || card.murmur == "example" && BuildConfig.DEBUG || !reading.add(card)) return
    val request = Request("/murmur/notifications/live", buildJsonObject {
      put("tag", old.target.tag)
      put("hermes", old.target.hermes)
    })
    val receipt = card.receipt
    answers.execute {
      val reply = CardRoute(app, card.murmur).send(card, old.target, request) { current(card) }
      write {
        reading.remove(card)
        if (cards[card.slot] !== card || !current(card) || card.order.last == Delivery.Dismissed) return@write
        val live = old.selection(reply)
        val again = receipt != card.receipt && card.needsRead
        if (live != null) {
          val change = card.update(live, now, viewed(card.murmur, old.target), null, read = true)
          // An earlier read can still raise the floor, but it cannot
          // vouch for a later registration or a new doubt.
          present(card, if (again && card.work != null) card.plain() else change,
            read = true, looking = viewed(card.murmur, old.target))
        } else if (reply?.text("hermes") == old.target.hermes && reply.text("tag") == old.target.tag) {
          val rev = (reply["live"] as? JsonObject)?.time("rev")
          if (rev != null && card.order.accept(rev, Delivery.Live)) present(card, card.plain(), read = true)
        }
        if (again) inquire(card)
      }
    }
  }

  internal fun example(work: Work) = write {
    if (BuildConfig.DEBUG) card("example", work.target.slot("example"))?.let { apply(it, work) }
  }

  fun push(murmur: String, source: String, session: Long = Notifier.generation(murmur), binding: String? = null) = write {
    if (session != Notifier.generation(murmur)) return@write
    val value = source.json()
    val tag = value?.text("tag")
    val hermes = value?.text("hermes")
    if (tag == null || hermes == null) return@write unknown(murmur, session)
    val slot = digest(murmur, hermes, tag)
    val sample = BuildConfig.DEBUG && murmur == "example"
    val card = cards[slot] ?: if (sample && value.text("state") != "gone") card(murmur, slot) ?: return@write else return@write
    if (!current(card) || !sample && binding != digest(card.login!!, session.toString())) return@write
    if (value.text("state") == "gone") return@write present(card, card.withdrawal(value))
    val work = Work.read(value, true)
    if (work == null) {
      val rev = value.time("rev")
      if (rev != null) card.order.accept(rev, Delivery.Live)
      return@write doubt(card)
    }
    if (!sample && slot != callSlot && card.subscription?.target != work.target) {
      if (work.rev > card.order.rev) {
        card.order.accept(work.rev, Delivery.Live)
        doubt(card)
      }
      return@write
    }
    apply(card, work, delivery = true)
  }

  fun onCall(murmur: String, next: Call?, ticket: String, generation: Long) = write {
    if (generation != Notifier.generation(murmur) || next == null && owner != ticket) return@write
    val previous = callSlot?.let(cards::get)
    val old = owner
    callSlot = next?.target?.slot(murmur)
    owner = ticket.takeIf { next != null }
    val question = next?.question()
    callKey = question?.ask?.takeIf { it.answers }?.key
    if (previous != null && previous.slot != callSlot && previous.call == old) {
      if (next == null && previous.subscription == null && previous.pending == null) clear(previous) else doubt(previous)
    }
    val slot = callSlot ?: return@write
    if (question != null) card(murmur, slot)?.let { apply(it, question, ticket) }
    else cards[slot]?.let { doubt(it) }
  }

  private fun doubt(card: Card) = present(card, card.plain())

  private fun apply(card: Card, work: Work, route: String? = null, delivery: Boolean = false) {
    val looking = viewed(card.murmur, work.target) || Notifier.inFront && (route != null || card.subscription == null && work.target in targets)
    val change = card.update(work, now, looking, route, delivery)
    present(card, change, looking = looking)
    if (card.work == null && !work.ended && card.needsRead) inquire(card, work)
  }

  private fun present(card: Card, change: Change, read: Boolean = false, looking: Boolean = false) {
    if (change == Change.Ignore) return
    if (change == Change.Remove) return clear(card)
    if (!verified(card)) return
    if (read && !card.needsRead) main.post { CallService.privacy(card.murmur, card.generation, false) }
    syncCall(card)
    if (looking || change == Change.Save || card.work == null) {
      if (looking) manager.cancel(card.slot, Notifier.NOTE)
      save(card)
    } else draw(card, change == Change.Alert)
    if (!read) inquire(card)
  }

  fun note(
    murmur: String, note: Push.Note?, rev: Long?, kind: String?, q: String?, named: Agent?,
    session: Long = Notifier.generation(murmur), binding: String? = null, legacyAsk: Boolean = false,
  ) = write {
    if (session != Notifier.generation(murmur)) return@write
    val target = note?.let { Target.read(it.hermes, it.tag, it.href, null, note = true) }
    val slot = target?.slot(murmur) ?: digest(murmur, note?.hermes.orEmpty(), note?.tag.orEmpty())
    val card = card(murmur, slot) ?: return@write
    if (binding != null && binding != digest(card.login!!, session.toString())) return@write
    val agent = named?.takeIf { target != null && Target.read(target.hermes, target.tag, target.place, it.id) == target }
    val asking = kind == "ask" || legacyAsk
    val mark = q?.takeIf(shortMark::matches)
    val prior = card.work?.takeIf { it.target == target }
    if (asking && target != null) {
      val local = java.net.URLDecoder.decode(target.path.split('/')[2], "UTF-8")
      val who = agent ?: prior?.agent ?: Agent(local, "", 0.0, local)
      val bare = Work(who, target, rev ?: 0, null, prior?.since ?: now, State.Asking, null, null, null, q = mark)
      if (rev != null) {
        // The ordinary envelope identifies the question but never
        // certifies its controls. Keep its mark for private detail.
        return@write apply(card, bare)
      }
      val change = card.update(bare, now, false, null)
      return@write present(card, if (card.order.announce(mark)) Change.Alert else change)
    }
    if (kind != "reply" && !asking || rev == null || target == null && note?.tag?.startsWith(Target.PREFIX) == true) {
      if (rev != null) card.order.accept(rev, Delivery.Live)
      if (card.work != null) return@write doubt(card)
    } else if (!card.order.accept(rev, if (asking) Delivery.Live else Delivery.Reply)) return@write
    val alert = !asking || card.order.announce(mark)
    card.replace(null)
    syncCall(card)
    card.place = target?.place ?: note?.let(Push::place) ?: "/"
    // A group asks in its own words. It has no live selection.
    val privateNote = note?.takeIf { !asking || Target.group(it) }
    if (save(card) && current(card)) Notifier.showNote(app, slot, privateNote,
      agent?.takeIf { kind == "reply" || kind == "ask" }, asking, alert, passing = Notifier.inFront && open(murmur))
  }

  private fun syncCall(card: Card) {
    if (card.slot != callSlot) return
    val ticket = owner
    val asking = card.work?.state == State.Asking && !card.sending && !card.needsRead
    // Registration takes the offer away. A later signed read can
    // return that very selection. Its press still belongs to the call.
    if (asking && callKey != null && card.work?.ask?.key == callKey) card.call = ticket
    main.post { CallService.question(ticket, asking) }
  }

  private fun clear(card: Card) {
    card.replace(null)
    card.draw++
    syncCall(card)
    manager.cancel(card.slot, Notifier.NOTE)
    save(card)
  }

  @SuppressLint("MissingPermission")
  private fun draw(card: Card, alert: Boolean = false, verifyPost: Boolean = true) {
    if (!current(card)) return
    if (card.expires <= now || card.work == null || card.work?.until?.let { it <= now } == true) return clear(card)
    syncCall(card)
    Notifier.channels(app)
    if (card.work!!.agent.name.isEmpty()) {
      if (!save(card)) return
      Notifier.showNote(app, card.slot, null, null, true, alert)
      return expire(card)
    }
    val notification = app.notification(card, alert, now) ?: return clear(card)
    if (!save(card)) return
    try {
      notification.extras.putLong("murmur.draw", ++card.draw)
      manager.notify(card.slot, Notifier.NOTE, notification)
      if (verifyPost) checkPosted(card, notification)
      expire(card)
    } catch (_: SecurityException) {
      clear(card)
    }
  }

  // Android can silently shed a burst of replacements. The old receipt
  // already fails at the receiver, but its buttons may still be visible.
  // Check the row once. Never resurrect one the person has dismissed,
  // nor clear the answer that has come in place of work that's over.
  private fun checkPosted(card: Card, sent: android.app.Notification) {
    val number = card.draw
    fun stale(): Boolean {
      if (cards[card.slot] !== card || card.work == null || card.draw != number || !current(card)) return false
      val posted = manager.activeNotifications.firstOrNull { it.tag == card.slot && it.id == Notifier.NOTE }
        ?.notification ?: return false
      return posted.extras.getLong("murmur.draw") != number || posted.deleteIntent != sent.deleteIntent ||
        posted.actions.orEmpty().map { it.actionIntent } != sent.actions.orEmpty().map { it.actionIntent } ||
        listOf("android.title", "android.text", "android.bigText").any {
          posted.extras.getCharSequence(it)?.toString() != sent.extras.getCharSequence(it)?.toString()
        }
    }
    writer.schedule({ write {
      if (stale() && verified(card) && stale()) draw(card, verifyPost = false)
    } }, 500, TimeUnit.MILLISECONDS)
  }

  private fun expire(card: Card) {
    val ticket = card.receipt ?: return
    writer.schedule({
      if (card.receipt == ticket && card.expires <= now) write {
        if (card.receipt == ticket && card.expires <= now) clear(card)
      }
    }, (card.expires - now).coerceAtLeast(1), TimeUnit.MILLISECONDS)
  }

  fun refresh() = write { reconcile(redraw = true) }

  private fun reconcile(redraw: Boolean = false) {
    val active = activeSlots()
    val who = once(::loginFor)
    for (card in cards.values.toList()) {
      if (!verified(card, who) || card.work == null) continue
      if (card.expires <= now || card.work?.until?.let { it <= now } == true) clear(card)
      else if (redraw && card.slot in active) draw(card)
    }
  }

  fun pressed(id: String, action: Press, selection: JsonObject, unlocked: Boolean, done: () -> Unit) = write {
    val card = cards[selection.text("slot")] ?: return@write done()
    val ticket = card.receipt ?: return@write done()
    if (!verified(card) || card.pending != null) return@write done()
    val screen = app.screen()
    val work = card.pressedWork(id, selection, screen)
    if (work == null || !unlocked || !action.allowed(app) || action !in app.offers(work)) {
      doubt(card)
      return@write done()
    }
    val request = card.claim(ticket, action, now, work) ?: return@write done()
    draw(card)
    writer.schedule({ write {
      if (card.attemptId == ticket) {
        settle(card, ticket, work, null)
        done()
      }
    } }, TELLING - 1_500, TimeUnit.MILLISECONDS)
    if (!card.maySend(ticket, action, now)) return@write done()
    val onCall = card.call
    if (onCall != null) {
      main.post {
        val login = if (BuildConfig.DEBUG && card.murmur == "example") "example"
          else runCatching { CardRoute(app, card.murmur).signInOnMain().first }.getOrNull()
        if (current(card) && card.login == login && action.allowed(app) && screen == app.screen() && action in app.offers(work) &&
          card.maySend(ticket, action, now))
          CallService.answer(onCall, work.target, work.ask?.key, action, ticket)
      }
      done()
      return@write
    }
    answers.execute {
      val result = if (BuildConfig.DEBUG && card.murmur == "example") {
        Thread.sleep(1200)
        val cancel = action == Press.Cancel
        buildJsonObject {
          put("result", if (cancel) "cancelled" else "accepted")
          putJsonObject("live") {
            put("state", if (cancel) "gone" else "working")
            put("rev", now)
          }
        }
      } else CardRoute(app, card.murmur).send(card, work.target, request) {
        current(card) && action.allowed(app) && screen == app.screen() && action in app.offers(work) && card.maySend(ticket, action, now)
      }
      write {
        settle(card, ticket, work, result)
        done()
      }
    }
  }

  fun outcome(call: String, action: String, key: String, attempt: String, reply: JsonObject) = write {
    val card = cards.values.singleOrNull { it.matches(call, action, key, attempt) }
    if (card != null) return@write settle(card, attempt, card.pressed ?: return@write, reply)
    // A receipt can time out before the owning call returns its selection.
    // Never use an unmatched echo to finish a different attempt.
    if (call != owner) return@write
    val current = cards[callSlot] ?: return@write
    val live = current.work?.live(reply) ?: return@write
    apply(current, live)
  }

  private fun settle(card: Card, ticket: String, original: Work, reply: JsonObject?) {
    if (cards[card.slot] !== card || !current(card)) return
    present(card, card.finish(ticket, original, reply, now, viewed(card.murmur, original.target)))
  }
}
