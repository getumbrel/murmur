// Notifications, sent by Murmur's server, so they reach a phone whose tabs are
// closed and a computer that's asleep: the server notices what agents do
// (watch.ts) and tells the person's devices. The app only says which devices
// want telling, and where the person is.
//
//   GET    /murmur/notifications              ?device=<id> → {key, known, native}
//   POST   /murmur/notifications/devices      {subscription, previous?} → {device}: this browser, by Web Push
//                                             (previous: the endpoint a renewed subscription replaces)
//                                             {native: true} → {device}: the desktop app, which shows them itself
//   DELETE /murmur/notifications/devices/:id  → {ok}
//   POST   /murmur/notifications/shown        {endpoint, id?} → {missed}: this browser showed note `id`;
//                                             the others it was sent and hasn't shown (see Catching up)
//   POST   /murmur/presence                   {tab, device?, hermes?, active, here?, viewing?} or {tab, gone: true} → 204
//   POST   /murmur/notifications/activities   {address, tag, hermes?} → {ok}: a Live Activity on a phone, showing
//                                             an agent at work in one chat or group (its note's tag)
//   DELETE /murmur/notifications/activities   {address} → {ok}
//
// Who's told: nobody, when someone active is already looking at that chat;
// else the devices the person is at, if they're at any (and, when they're not
// active anywhere, the others too once they've gone, unless they're back in
// Murmur first); else every device. A question still open when the person goes
// away is told then to every device that hasn't heard it. Active is a tab in
// front, in a focused window, touched in the last two minutes (opening it from
// a notification counts), or one with a call going. At a device is a tab there
// touched in the last two minutes, in front or not, or with a reply coming in
// on screen in front of them then, or a call (the app decides both, and says
// so as they change: src/features/notifications/presence.ts).
//
// A Live Activity is told how its agent is doing at its address (the
// forwarder's, push/): asking when it asks before acting, working when it goes
// on after the answer, done when it finishes, with a reply or without (and
// then it's forgotten). Only the word: Apple carries it in the clear, and the
// phone has the rest. It's told whoever's looking, and the note for the same
// moment goes as above.
//
// Devices and Murmur's push keys are kept in DATA_DIR/notifications.json; the
// notes a device hasn't shown yet, and Live Activities, only in memory.

import type http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { chatTag, groupTag, type Note } from '../shared/notes.ts'
import { writeAtomicSync } from './atomic-file.ts'
import { dataDir } from './config.ts'
import { hermesById, knownTargets, onDrop } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, secure, sendJson } from './http.ts'
import { watchHermes, type Moment } from './watch.ts'
import { generateVapidKeys, sendPush, validPushKey, validVapidKeys, vapidAuthorization, type PushOptions, type PushResult, type Subscription, type VapidKeys } from './web-push.ts'

/** A note as the desktop app shows it, with the Hermes it's from (for where clicking goes). */
export type NativeNote = Note & { hermes: string }

/** How an agent at work is doing, as a Live Activity is told it. */
export type ActivityState = 'working' | 'asking' | 'done'

export type NotifyOptions = {
  /** Shows a note on this computer: the desktop app, which embeds the server. */
  notify?: (note: NativeNote) => void
  /** Where devices and keys are kept. Default: DATA_DIR/notifications.json. */
  file?: () => string
  /** Watches one Hermes (watch.ts); tests pass their own. */
  watch?: (hermes: Hermes, tell: (moment: Moment) => void) => { stop(): void }
  /** Sends one push (web-push.ts); tests pass their own. */
  push?: (subscription: Subscription, payload: string, keys: VapidKeys, options: PushOptions) => Promise<PushResult>
  /** Tells one Live Activity its state (sendState); tests pass their own. */
  update?: (address: string, state: ActivityState, keys: VapidKeys) => Promise<PushResult>
}

type Device = Subscription & { id: string; /** Where its links open. */ origin: string; since: number }
/** A question told, as kept across restarts: by Hermes and its key, whom it was told to, and when. */
type ToldAsk = { key: string; told: string[]; everyone: boolean; at: number }
type Stored = { vapid?: VapidKeys; devices?: Device[]; native?: boolean; asked?: ToldAsk[] }
type Tab = { device?: string; hermes?: string; active: boolean; here: boolean; viewing?: string; at: number }
/** A question told and not yet answered: who was told it, and whether that was every device. */
type Ask = { note: Note; hermes: string; told: Set<string>; everyone: boolean }
/** A note told only where the person was, away from Murmur there, for the others once they've gone: who was told it. */
/**
 * `watched`: the tabs that had it on screen as it arrived, so it was told to nobody. A tab says so every 20 seconds, and
 * a phone's app put away is stopped before it can say it left: until one of them is heard from again, on screen is only
 * what it last said.
 */
type Held = { note: Note; hermes: string; told: Set<string>; at: number; watched?: Set<string> }
/** A note as one device was sent it. */
type Sent = { id: string; note: Note; hermes: string; ask: boolean; at: number; until: number }
/** A Live Activity: where it's told, about which chat or group (and Hermes, where there are several), until when. */
type Activity = { address: string; tag: string; hermes?: string; until: number }

export const NATIVE = 'desktop'
/** A tab not heard from in this long has gone, or its computer is asleep (it says every 20 seconds while the person's there). */
export const TAB_TTL_MS = 50_000
const SWEEP_MS = 15_000
/** More than anyone signs up; past it, the device signed up longest ago makes room. */
const MAX_DEVICES = 24
/** Upper bound on tracked presence tabs so stale/flooded tab ids cannot grow memory without limit. */
const MAX_TABS = 256
/** A question is worth an hour; a finished reply, a day. */
const TTL = { ask: 60 * 60, note: 24 * 60 * 60 }
/** The most a device catching up is shown at once. */
const CATCH_UP = 8
/** More Live Activities than one person has going, on one chat and in all; past either, the oldest makes room. */
const MAX_ACTIVITIES = { tag: 8, all: 64 }
/** As long as iOS lets one run. */
const ACTIVITY_MS = 8 * 60 * 60 * 1000

const deviceId = (endpoint: string) => createHash('sha256').update(endpoint).digest('base64url').slice(0, 22)
const base64url = (value: unknown, bytes: number) => typeof value === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(value) && Buffer.from(value, 'base64url').length === bytes

function isBlockedIpv4(ip: string) {
  const [a, b] = ip.split('.').map(Number)
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  )
}

function parseIpv6Words(ip: string): number[] | null {
  let text = ip
  let ipv4Tail: number[] | null = null
  const lastColon = text.lastIndexOf(':')
  if (lastColon >= 0 && text.slice(lastColon + 1).includes('.')) {
    const tail = text.slice(lastColon + 1)
    if (isIP(tail) !== 4) return null
    const octets = tail.split('.').map(Number)
    ipv4Tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]]
    text = text.slice(0, lastColon)
    if (text.endsWith(':')) text += '0'
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parsePart = (part: string) => {
    if (!part) return []
    const groups = part.split(':')
    if (groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null
    return groups.map((g) => parseInt(g, 16))
  }
  const left = parsePart(halves[0])
  const right = halves.length === 2 ? parsePart(halves[1]) : null
  if (!left || (halves.length === 2 && !right)) return null
  const target = ipv4Tail ? 6 : 8
  if (halves.length === 1) {
    if (left.length !== target) return null
    return ipv4Tail ? [...left, ...ipv4Tail] : left
  }
  const missing = target - left.length - right!.length
  if (missing < 1) return null
  const words = [...left, ...Array<number>(missing).fill(0), ...right!]
  return ipv4Tail ? [...words, ...ipv4Tail] : words
}

function isBlockedIpv6(ip: string) {
  const words = parseIpv6Words(ip)
  if (!words) return true
  const zeroPrefix = words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0
  if (zeroPrefix && words[4] === 0 && words[5] === 0 && words[6] === 0 && (words[7] === 0 || words[7] === 1)) return true
  // IPv4-mapped (::ffff:0:0/96) or NAT64 (64:ff9b::/96).
  if (
    (zeroPrefix && words[4] === 0 && words[5] === 0xffff) ||
    (words[0] === 0x0064 && words[1] === 0xff9b && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0)
  ) {
    return isBlockedIpv4(`${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`)
  }
  // ULA (fc00::/7), link-local (fe80::/10), multicast (ff00::/8).
  return (words[0] & 0xfe00) === 0xfc00 || (words[0] & 0xffc0) === 0xfe80 || (words[0] & 0xff00) === 0xff00
}

/** Where pushes go: a public https address with no embedded credentials, not too long. */
export function pushAddress(value: unknown) {
  if (typeof value !== 'string' || value.length > 2048 || !URL.canParse(value)) return undefined
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password) return undefined
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (!host) return undefined
  const family = isIP(host)
  if (family === 4) return isBlockedIpv4(host) ? undefined : value
  if (family === 6) return isBlockedIpv6(host) ? undefined : value
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return undefined
  return value
}

/** An http(s) origin where notification links may open. */
function validOrigin(value: unknown) {
  const raw = text(value, 512)
  if (!raw || !URL.canParse(raw)) return undefined
  const url = new URL(raw)
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.origin : undefined
}

/** A subscription a browser could have made: an https push service, and its keys. */
function subscriptionOf(raw: unknown): Subscription | null {
  const s = raw as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | null
  const endpoint = pushAddress(s?.endpoint)
  if (!s || !endpoint) return null
  if (!base64url(s.keys?.p256dh, 65) || !base64url(s.keys?.auth, 16) || !validPushKey(s.keys!.p256dh as string)) return null
  return { endpoint, keys: { p256dh: s.keys!.p256dh as string, auth: s.keys!.auth as string } }
}

const text = (value: unknown, max: number) => (typeof value === 'string' && value && value.length <= max ? value : undefined)

/** A chat's or group's tag, as notes carry it. */
function tagOf(value: unknown) {
  const tag = text(value, 512)
  return tag && [chatTag(''), groupTag('')].some((start) => tag.length > start.length && tag.startsWith(start)) ? tag : undefined
}

export function createNotifications(options: NotifyOptions = {}) {
  const file = options.file ?? (() => join(dataDir(), 'notifications.json'))
  const watch = options.watch ?? watchHermes
  const push = options.push ?? sendPush
  const update = options.update ?? sendState
  /** Replaced (startNotifications) or shut down: what was still on its way changes nothing. */
  let stopped = false

  // ── Keeping ───────────────────────────────────────────────────────────────

  let stored: Stored = {}
  try {
    stored = JSON.parse(readFileSync(file(), 'utf8')) as Stored
  } catch {
    // None yet.
  }
  stored.devices = (stored.devices ?? []).filter((d) => d && typeof d.id === 'string' && subscriptionOf(d) && validOrigin(d.origin))
  stored.asked = (Array.isArray(stored.asked) ? stored.asked : []).filter(
    (a) => a && typeof a.key === 'string' && Array.isArray(a.told) && typeof a.at === 'number',
  )

  /** Atomic, owner-only: the private key signs Murmur's pushes. */
  function save() {
    if (stopped) return
    const path = file()
    try {
      writeAtomicSync(path, JSON.stringify(stored, null, 2) + '\n', 0o600)
    } catch (error) {
      console.warn(`Murmur: couldn’t save notification settings to ${path} (${(error as Error).message}).`)
    }
  }

  function vapid(): VapidKeys {
    if (!validVapidKeys(stored.vapid)) {
      stored.vapid = generateVapidKeys()
      save()
    }
    return stored.vapid
  }

  const devices = () => stored.devices!
  const native = () => Boolean(options.notify && stored.native)
  const anyDevice = () => devices().length > 0 || native()

  // ── Where the person is ───────────────────────────────────────────────────

  const tabs = new Map<string, Tab>()
  /** Questions told and not yet answered, by Hermes and Hermes's own key for them. */
  const asks = new Map<string, Ask>()

  /**
   * Who each open question was told to, kept across a restart of Murmur's
   * server: its watcher tells a question still waiting when it first looks,
   * and a phone told it before mustn't buzz again. Only once the watcher
   * says it's still waiting does one count as open (it may have been
   * answered while Murmur was down); unconfirmed, it's let go after the hour
   * a question is worth.
   */
  function toldBefore(key: string): ToldAsk | undefined {
    const fresh = Date.now() - TTL.ask * 1000
    const kept = stored.asked!.filter((a) => a.at > fresh)
    if (kept.length !== stored.asked!.length) stored.asked = kept
    return kept.find((a) => a.key === key)
  }
  function keepAsked(key: string, ask: Ask | undefined) {
    const others = stored.asked!.filter((a) => a.key !== key)
    const at = toldBefore(key)?.at ?? Date.now()
    stored.asked = ask ? [...others, { key, told: [...ask.told], everyone: ask.everyone, at }].slice(-200) : others
    save()
  }
  /** Replies told only where the person was, away from Murmur there, by Hermes and chat or group: the newest for each. */
  const held = new Map<string, Held>()
  let wasHere = false

  function liveTabs() {
    const cutoff = Date.now() - TAB_TTL_MS
    for (const [id, tab] of tabs) if (tab.at < cutoff) tabs.delete(id)
    return [...tabs.values()]
  }

  /**
   * Someone just went away: questions still open, and replies held, are told to
   * the devices that haven't heard them. Never again where they have: a phone
   * buzzing twice for one question is one Chrome may call spam.
   */
  function settle() {
    const here = liveTabs().some((t) => t.here)
    if (wasHere && !here) {
      for (const [key, ask] of asks) {
        if (ask.everyone) continue
        ask.everyone = true
        const to = everyDevice().filter((t) => !ask.told.has(targetId(t)))
        for (const t of to) ask.told.add(targetId(t))
        keepAsked(key, ask)
        send(ask.note, ask.hermes, to, true)
      }
      const fresh = Date.now() - TTL.note * 1000
      for (const { note, hermes, told, at } of held.values()) {
        if (at > fresh) send(note, hermes, everyDevice().filter((t) => !told.has(targetId(t))), false)
      }
      held.clear()
    }
    wasHere = here
    // A reply that arrived with its chat on screen, and no tab that had it there was heard from again before it was
    // given up on (TAB_TTL_MS): nobody was looking after all. It's told now, as it would have been.
    for (const [key, kept] of held) {
      if (!kept.watched || [...kept.watched].some((id) => tabs.has(id))) continue
      held.delete(key)
      if (kept.at > Date.now() - TTL.note * 1000) tell(kept.note, kept.hermes)
    }
  }

  // ── Telling ───────────────────────────────────────────────────────────────

  type Target = { kind: 'push'; device: Device } | { kind: 'native' }
  const targetId = (target: Target) => (target.kind === 'native' ? NATIVE : target.device.id)
  /** Pushes a push service turned away in a row, by device. */
  const refusals = new Map<string, number>()

  const everyDevice = (): Target[] => [
    ...devices().map((device): Target => ({ kind: 'push', device })),
    ...(native() ? [{ kind: 'native' } as const] : []),
  ]

  /** A note about this chat or group, from this Hermes. */
  const about = (tag: string, hermes: string | undefined) => (note: Note, from: string) => note.tag === tag && (!hermes || from === hermes)

  /** Who hears a note now: undefined when someone's looking at it already. */
  function audience(note: Note, hermes: string): { to: Target[]; everyone: boolean } | undefined {
    const live = liveTabs()
    if (live.some((t) => t.active && t.viewing && about(t.viewing, t.hermes)(note, hermes))) return undefined
    const at = new Set(live.filter((t) => t.here).map((t) => t.device))
    if (!at.size) return { to: everyDevice(), everyone: true }
    return { to: everyDevice().filter((t) => at.has(targetId(t))), everyone: false }
  }

  function send(note: Note, hermes: string, to: Target[], ask: boolean) {
    for (const target of to) {
      if (target.kind === 'native') {
        try {
          options.notify?.({ ...note, hermes })
        } catch (error) {
          console.warn(`Murmur: couldn’t show a notification (${(error as Error).message}).`)
        }
        continue
      }
      const { device } = target
      const ttl = ask ? TTL.ask : TTL.note
      let payload: string
      let keys: VapidKeys
      try {
        payload = payloadFor(note, hermes, device.origin, keep(device.id, note, hermes, ask))
        keys = vapid()
      } catch (error) {
        console.warn(`Murmur: couldn’t prepare a push for a device (${(error as Error).message}).`)
        continue
      }
      void push(device, payload, keys, {
        ttl,
        // Every note is shown, and is about something the person started: worth
        // waking a phone for. At `normal`, Android holds it while the phone dozes.
        // No Topic: a push service keeps only a few while a phone is away.
        urgency: 'high',
      }).then((result) => {
        if (stopped) return
        // Turned away for Murmur's key: a subscription made for keys Murmur no longer has.
        const refused = result.status === 401 || result.status === 403
        const strikes = refused ? (refusals.get(device.id) ?? 0) + 1 : 0
        refusals.set(device.id, strikes)
        // Gone (unsubscribed, or expired), or turned away every time: the browser subscribes again when it's next opened.
        if (result.gone || strikes >= 3) forget(device.id)
        else if (result.status < 200 || result.status >= 300) console.warn(`Murmur: a push to ${new URL(device.endpoint).host} failed (${result.status || 'unreachable'}).`)
      })
    }
  }

  function hear(hermes: string, moment: Moment) {
    if (moment.kind === 'ended') return tellActivities('done', hermes, moment.tag)
    if (moment.kind === 'answered') {
      const key = `${hermes}\n${moment.key}`
      const answered = asks.get(key)
      asks.delete(key)
      if (toldBefore(key)) keepAsked(key, undefined)
      if (answered) unsee((sent) => sent.note === answered.note)
      if (answered && moment.going) tellActivities('working', hermes, answered.note.tag)
      return
    }
    const ask = moment.kind === 'ask'
    tellActivities(ask ? 'asking' : 'done', hermes, moment.note.tag)
    let heard = audience(moment.note, hermes)
    if (ask) {
      const key = `${hermes}\n${moment.key}`
      // Told already (before a restart, or by a watcher that looked again): only where it hasn't been.
      const before = asks.get(key) ?? toldBefore(key)
      const told = new Set<string>(before ? [...before.told] : [])
      if (heard) heard = { ...heard, to: heard.to.filter((t) => !told.has(targetId(t))) }
      for (const t of heard?.to ?? []) told.add(targetId(t))
      const now: Ask = { note: moment.note, hermes, told, everyone: (before?.everyone ?? false) || (heard?.everyone ?? false) }
      asks.set(key, now)
      keepAsked(key, now)
    }
    if (ask) {
      held.delete(`${hermes}\n${moment.note.tag}`)
      if (heard) send(moment.note, hermes, heard.to, true)
    } else tell(moment.note, hermes, heard)
  }

  /** A reply, told to whoever hears it now, and kept for whoever may yet need to (settle). */
  function tell(note: Note, hermes: string, heard = audience(note, hermes)) {
    const key = `${hermes}\n${note.tag}`
    held.delete(key)
    if (!heard) {
      // On screen, as far as its tabs last said: kept until one of them says anything again.
      const watched = new Set([...tabs].filter(([, t]) => t.active && t.viewing && about(t.viewing, t.hermes)(note, hermes)).map(([id]) => id))
      held.set(key, { note, hermes, told: new Set(), at: Date.now(), watched })
      return
    }
    // Held while they're at a device but not in Murmur: they may miss it there. Not one looked at.
    if (!heard.everyone && !liveTabs().some((t) => t.active)) {
      held.set(key, { note, hermes, told: new Set(heard.to.map(targetId)), at: Date.now() })
    }
    send(note, hermes, heard.to, false)
  }

  // ── Catching up ───────────────────────────────────────────────────────────
  //
  // Chrome on Android keeps one push waiting at a time (while the phone dozes,
  // in a burst, coming back online) and drops any that land meanwhile, though
  // the push service took them. So what each device is sent is kept until it
  // says it's shown it, and whichever push gets through brings the rest
  // (public/sw.js).

  /** What each device was sent and hasn't shown, newest per chat or group, oldest first: by device, then tag. */
  const unshown = new Map<string, Map<string, Sent>>()

  function keep(device: string, note: Note, hermes: string, ask: boolean): Sent {
    const now = Date.now()
    const kept = unshown.get(device) ?? new Map<string, Sent>()
    for (const [tag, old] of kept) if (old.until <= now || tag === note.tag) kept.delete(tag)
    const ttl = ask ? TTL.ask : TTL.note
    const sent = { id: randomBytes(9).toString('base64url'), note, hermes, ask, at: now, until: now + ttl * 1000 }
    unshown.set(device, kept.set(note.tag, sent))
    return sent
  }

  /** Notes no device needs showing any more: a question answered, a chat looked at. */
  function unsee(done: (sent: Sent) => boolean) {
    for (const kept of unshown.values()) for (const [tag, sent] of kept) if (done(sent)) kept.delete(tag)
  }

  /** A device showed note `id`: the others it hasn't, handed over once. */
  function catchUp(device: string, id: string | undefined) {
    const kept = unshown.get(device)
    unshown.delete(device)
    const now = Date.now()
    return [...(kept?.values() ?? [])].filter((sent) => sent.id !== id && sent.until > now).slice(-CATCH_UP)
  }

  // ── Live Activities ───────────────────────────────────────────────────────
  //
  // The app keeps one right itself while it's in front; once it's not, only
  // Apple's push service can change it, at the activity's own address.

  /** By address, oldest first. */
  const activities = new Map<string, Activity>()
  /** Serializes APNs updates per activity address so a late 'asking' never overwrites a newer 'done'. */
  const activityQueues = new Map<string, { inFlight: boolean; pending?: { activity: Activity; state: ActivityState } }>()

  function liveActivities() {
    const now = Date.now()
    for (const [address, activity] of activities) if (activity.until <= now) activities.delete(address)
    return [...activities.values()]
  }

  function track(activity: Activity) {
    activities.delete(activity.address)
    const same = liveActivities().filter((a) => a.tag === activity.tag)
    for (const old of same.slice(0, -(MAX_ACTIVITIES.tag - 1))) activities.delete(old.address)
    for (const old of [...activities.values()].slice(0, -(MAX_ACTIVITIES.all - 1))) activities.delete(old.address)
    activities.set(activity.address, activity)
    reconcile()
  }

  function sendActivity(activity: Activity, state: ActivityState) {
    const address = activity.address
    let queue = activityQueues.get(address)
    if (queue?.inFlight) {
      // Coalesce while a previous update is in flight; 'done' supersedes any earlier pending state.
      if (queue.pending?.state !== 'done' || state === 'done') {
        queue.pending = { activity, state }
      }
      return
    }
    if (!queue) {
      queue = { inFlight: false }
      activityQueues.set(address, queue)
    }
    queue.inFlight = true
    const run = (item: { activity: Activity; state: ActivityState }) => {
      void update(item.activity.address, item.state, vapid())
        .catch((): PushResult => ({ status: 0, gone: false }))
        .then((result) => {
          if (stopped) {
            activityQueues.delete(address)
            return
          }
          // Ended on the phone, or the app's gone: nothing reaches it again.
          if (result.gone && activities.get(address) === item.activity) {
            activities.delete(address)
            reconcile()
            activityQueues.delete(address)
            return
          }
          const next = queue!.pending
          queue!.pending = undefined
          if (next) {
            run(next)
          } else {
            queue!.inFlight = false
            activityQueues.delete(address)
          }
        })
    }
    run({ activity, state })
  }

  /** Each Live Activity on this chat or group, from this Hermes, is told `state`; done, they're forgotten. */
  function tellActivities(state: ActivityState, hermes: string, tag: string) {
    let removed = false
    for (const activity of liveActivities()) {
      if (activity.tag !== tag || (activity.hermes && activity.hermes !== hermes)) continue
      if (state === 'done') {
        activities.delete(activity.address)
        removed = true
      }
      sendActivity(activity, state)
    }
    if (removed) reconcile()
  }

  // ── Watching ──────────────────────────────────────────────────────────────

  const watchers = new Map<string, { hermes: Hermes; stop(): void }>()

  /** One watcher per Hermes while any device or Live Activity wants telling; a Hermes whose address or sign-in changed is watched afresh. */
  function reconcile() {
    if (stopped) return
    const wanted = new Map<string, Hermes>()
    if (anyDevice() || liveActivities().length) {
      for (const target of knownTargets()) {
        const hermes = hermesById(target.id)
        if (hermes) wanted.set(target.id, hermes)
      }
    }
    for (const [id, watcher] of watchers) {
      if (wanted.get(id) === watcher.hermes) continue
      watcher.stop()
      watchers.delete(id)
      for (const key of asks.keys()) if (key.startsWith(`${id}\n`)) asks.delete(key)
      if (stored.asked!.some((a) => a.key.startsWith(`${id}\n`))) {
        stored.asked = stored.asked!.filter((a) => !a.key.startsWith(`${id}\n`))
        save()
      }
      for (const key of held.keys()) if (key.startsWith(`${id}\n`)) held.delete(key)
    }
    for (const [id, hermes] of wanted) {
      if (watchers.has(id)) continue
      const watcher = watch(hermes, (moment) => hear(id, moment))
      watchers.set(id, { hermes, stop: watcher.stop })
    }
  }

  const stopDrop = onDrop(() => queueMicrotask(reconcile))
  const sweep = setInterval(() => {
    settle()
    reconcile()
  }, SWEEP_MS)
  sweep.unref?.()
  reconcile()

  // ── Devices ───────────────────────────────────────────────────────────────

  /** A browser's subscription, in place of the one it renewed (`previous`, its endpoint) if it says. */
  function remember(subscription: Subscription, origin: string, previous?: string) {
    const id = deviceId(subscription.endpoint)
    const replaced = previous ? deviceId(previous) : undefined
    const prior = devices()
    const others = prior
      .filter((d) => d.id !== id && d.id !== replaced)
      .sort((a, b) => a.since - b.since)
      .slice(-(MAX_DEVICES - 1))
    stored.devices = [...others, { id, ...subscription, origin, since: Date.now() }]
    const keptIds = new Set(stored.devices.map((d) => d.id))
    for (const old of prior) {
      if (!keptIds.has(old.id)) {
        refusals.delete(old.id)
        unshown.delete(old.id)
      }
    }
    if (replaced && !keptIds.has(replaced)) {
      refusals.delete(replaced)
      unshown.delete(replaced)
    }
    save()
    reconcile()
    return id
  }

  function forget(id: string) {
    if (id === NATIVE) stored.native = false
    else stored.devices = devices().filter((d) => d.id !== id)
    refusals.delete(id)
    unshown.delete(id)
    save()
    reconcile()
  }

  // ── The API ───────────────────────────────────────────────────────────────

  const reply = (res: http.ServerResponse, status: number, body: unknown) => (sendJson(res, status, body), true)

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
    if (path === '/murmur/presence') {
      if (req.method !== 'POST') return false
      const body = (await readJson(req, 4096).catch(() => ({}))) as Record<string, unknown>
      const tab = text(body.tab, 64)
      if (!tab) return reply(res, 422, { error: 'Say which tab.' })
      // Heard from, so its page was running: what arrived with a chat on its screen was seen there.
      for (const [key, kept] of held) if (kept.watched?.has(tab)) held.delete(key)
      if (body.gone === true) tabs.delete(tab)
      else {
        const active = body.active === true
        const seen: Tab = {
          device: text(body.device, 64),
          hermes: text(body.hermes, 64),
          active,
          // An app from before `here` says only whether it's active.
          here: active || body.here === true,
          viewing: text(body.viewing, 512),
          at: Date.now(),
        }
        tabs.delete(tab)
        tabs.set(tab, seen)
        if (tabs.size > MAX_TABS) {
          liveTabs()
          while (tabs.size > MAX_TABS) {
            const oldest = tabs.keys().next().value
            if (oldest === undefined) break
            tabs.delete(oldest)
          }
        }
        if (seen.active && seen.viewing) {
          const looked = about(seen.viewing, seen.hermes)
          unsee((sent) => looked(sent.note, sent.hermes))
        }
        // Back in Murmur: what came in meanwhile is there to see.
        if (seen.active) held.clear()
      }
      settle()
      res.writeHead(204, { 'cache-control': 'no-store' }).end()
      return true
    }

    if (path === '/murmur/notifications' && req.method === 'GET') {
      const asked = new URL(req.url ?? '/', 'http://x').searchParams.get('device')
      const known = asked === NATIVE ? native() : devices().some((d) => d.id === asked)
      return reply(res, 200, { key: vapid().publicKey, known, native: Boolean(options.notify) })
    }

    if (path === '/murmur/notifications/devices' && req.method === 'POST') {
      const body = (await readJson(req, 8192).catch(() => ({}))) as { subscription?: unknown; previous?: unknown; native?: unknown }
      if (body.native === true) {
        if (!options.notify) return reply(res, 404, { error: 'not_found' })
        stored.native = true
        save()
        reconcile()
        return reply(res, 200, { device: NATIVE })
      }
      const subscription = subscriptionOf(body.subscription)
      if (!subscription) return reply(res, 422, { error: 'That isn’t a push subscription.' })
      const origin = validOrigin(req.headers.origin) ?? validOrigin(`${secure(req) ? 'https' : 'http'}://${req.headers.host ?? ''}`)
      if (!origin) return reply(res, 422, { error: 'Say where this page is.' })
      return reply(res, 200, { device: remember(subscription, origin, text(body.previous, 2048)) })
    }

    if (path === '/murmur/notifications/shown' && req.method === 'POST') {
      const body = (await readJson(req, 4096).catch(() => ({}))) as { endpoint?: unknown; id?: unknown }
      const endpoint = text(body.endpoint, 2048)
      if (!endpoint) return reply(res, 422, { error: 'Say which device.' })
      const device = devices().find((d) => d.id === deviceId(endpoint))
      const missed = device ? catchUp(device.id, text(body.id, 64)) : []
      return reply(res, 200, { missed: missed.map((sent) => notificationFor(sent.note, sent.hermes, device!.origin, sent)) })
    }

    if (path === '/murmur/notifications/activities' && (req.method === 'POST' || req.method === 'DELETE')) {
      const body = (await readJson(req, 4096).catch(() => ({}))) as { address?: unknown; tag?: unknown; hermes?: unknown }
      const address = pushAddress(body.address)
      if (!address) return reply(res, 422, { error: 'That isn’t a push address.' })
      if (req.method === 'DELETE') {
        activities.delete(address)
        reconcile()
      } else {
        const tag = tagOf(body.tag)
        if (!tag) return reply(res, 422, { error: 'Say which chat.' })
        track({ address, tag, hermes: text(body.hermes, 64), until: Date.now() + ACTIVITY_MS })
      }
      return reply(res, 200, { ok: true })
    }

    const one = /^\/murmur\/notifications\/devices\/([A-Za-z0-9_-]{1,64})$/.exec(path)
    if (one && req.method === 'DELETE') {
      forget(one[1])
      return reply(res, 200, { ok: true })
    }
    return false
  }

  return {
    handle,
    stop() {
      stopped = true
      stopDrop()
      clearInterval(sweep)
      for (const watcher of watchers.values()) watcher.stop()
      watchers.clear()
    },
  }
}

/**
 * What a push carries: the notification, for Murmur's service worker to show
 * (public/sw.js). Not in the declarative form Safari 18.4 and later can show
 * by itself: one Safari shows loads its link when tapped, a fresh start even
 * with Murmur open, where the worker's opens the chat in the window already
 * there. Its link names the Hermes it's from, so it opens there.
 */
export function payloadFor(note: Note, hermes: string, origin: string, sent: { id: string; at: number; ask?: boolean }) {
  return JSON.stringify({ notification: notificationFor(note, hermes, origin, sent) })
}

/**
 * A note as a notification: what a push carries, and what a device catching
 * up is handed. A question says so: caught up, it still buzzes, as it needs the person.
 */
function notificationFor(note: Note, hermes: string, origin: string, sent: { id: string; at: number; ask?: boolean }) {
  const link = new URL(note.href, origin)
  link.searchParams.set('hermes', hermes)
  return {
    title: note.title,
    body: note.body,
    tag: note.tag,
    renotify: true,
    timestamp: sent.at,
    navigate: link.href,
    icon: new URL('/icon-192.png', origin).href,
    badge: new URL('/badge-96.png', origin).href,
    data: { id: sent.id, href: note.href, hermes, ...(sent.ask && { ask: true }) },
  }
}

/** A state older than this is no longer news. */
const STATE_TTL = 300

/**
 * Tells one Live Activity its state, as a push is sent (sendPush, signed with
 * Murmur's key) but in the clear: iOS reads it, not the app. So only the word.
 * Never throws.
 */
export async function sendState(address: string, state: ActivityState, keys: VapidKeys): Promise<PushResult> {
  try {
    const res = await fetch(address, {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: vapidAuthorization(address, keys), 'content-type': 'application/json', ttl: String(STATE_TTL) },
      body: JSON.stringify({ state }),
      signal: AbortSignal.timeout(15_000),
    })
    if (res.status >= 200 && res.status < 300) await res.arrayBuffer().catch(() => {})
    else await res.body?.cancel().catch(() => {})
    // 404 and 410: the activity ended on the phone, or the app was removed.
    return { status: res.status, gone: res.status === 404 || res.status === 410 }
  } catch {
    return { status: 0, gone: false }
  }
}

// ── Murmur's own ────────────────────────────────────────────────────────────

let notifications: ReturnType<typeof createNotifications> | null = null
let started: NotifyOptions = {}

/** Called once the server's settings are known: watches again for the devices that want telling. */
export function startNotifications(options: NotifyOptions = started) {
  notifications?.stop()
  started = options
  notifications = createNotifications(options)
}

export function stopNotifications() {
  notifications?.stop()
  notifications = null
}

export async function handleNotifications(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (path !== '/murmur/presence' && path !== '/murmur/notifications' && !path.startsWith('/murmur/notifications/')) return false
  if (!notifications) startNotifications()
  return notifications!.handle(req, res, path)
}
