// Notifications, sent by Murmur's server, so they reach a phone whose tabs are
// closed and a computer that's asleep: the server notices what agents do
// (watch.ts) and tells the person's devices. The app only says which devices
// want telling, and where the person is.
//
// Each address sends in order, keeping the newest pending state. Android
// notes share that queue and yield to a newer question or countdown.
// Replacing or dropping a registration cancels its work except a final end.
//
//   GET    /murmur/notifications              ?device=<id>&phone=<id> → {key, known, native, muted?}
//   POST   /murmur/notifications/devices      {subscription, previous?, phone?, muted?} → {device, muted}: this browser, by Web Push
//                                             (previous: the endpoint a renewed subscription replaces;
//                                             phone: the id Anywhere knows Murmur's own app by, there;
//                                             muted: the agents it leaves out, by profile, for each Hermes's id)
//                                             {native: true, muted?} → {device, muted}: the desktop app, which shows them itself
//   PUT    /murmur/notifications/devices/:id  {muted} → {ok}
//   DELETE /murmur/notifications/devices/:id  → {ok}
//   POST   /murmur/notifications/shown        {endpoint, id?} → {missed}: this browser showed note `id`;
//                                             the others it was sent and hasn't shown (see Catching up)
//   POST   /murmur/presence                   {tab, device?, hermes?, active, here?, viewing?} or {tab, gone: true} → 204
//   POST   /murmur/notifications/activities   {address, tag, hermes?, knows?, key?} or {device, tag, hermes?, knows?} → {ok}
//   DELETE /murmur/notifications/activities   {address} or {device, tag, hermes?} → {ok}
//   POST   /murmur/notifications/live         {tag, hermes} → {tag, hermes, live?}: the page's numbered selection
//   POST   /murmur/notifications/answers      {tag, hermes?, key, choice} → {result, live?}: once or deny, for this question only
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
// Whom from: every agent but the ones a device leaves out (Settings,
// Notifications), and a group until everyone of yours in it is. Two people may
// share a Murmur, each with a phone and agents of their own. So a tab on a
// device that leaves an agent out doesn't say where the person its notes are
// for is, unless the chat they're about is on its screen. Nor does one where
// notifications are off, once any device leaves somebody out.
//
// A Live Activity is told how its agent is doing at its address (the
// forwarder's, push/): asking when it asks before acting, working when it goes
// on after the answer, done when it finishes, with a reply or without (and
// then it's forgotten). A phone that knows waits gets waiting and the time, then gone if withdrawn.
// Apple sees the state, numbers and short question digest. The widget opens the
// rest with the key the phone gave us for this activity. Android gets it all
// together by the same sealed route as its notes, only where it signed up.
// An answer is checked against Hermes afresh, even if we just sent the ask.
//
// A phone is one device, however often it signed up: one that left Murmur and
// came back has new keys at the same address, and whatever was sent for the
// old ones it could only show as something it can't read, beside the note
// itself. One forgotten in Settings › Devices isn't told anything more.
//
// Devices and Murmur's push keys are kept in DATA_DIR/notifications.json; the
// notes a device hasn't shown yet, and Live Activities, only in memory.

import type http from 'node:http'
import { createHash, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import { join } from 'node:path'
import { questionTag } from '../shared/live.ts'
import type { LiveAgent, LiveAsk, LiveContent, LiveDetail, LiveMessage, LiveSelection, LiveState, LiveWithdrawal } from '../shared/live.ts'
import { sealLive } from './live-seal.ts'
import { chatHref, chatTag, groupTag, type Note } from '../shared/notes.ts'
import { readKept, writeAtomicSync } from './atomic-file.ts'
import { dataDir } from './config.ts'
import { hermesById, knownTargets, onDrop, requestTarget } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, reply, secure } from './http.ts'
import { ipv6Words } from './ipv6.ts'
import { answerOnce, selectionOnce, watchHermes, type Delivery, type Tell, type WatchDeps, type Moment } from './watch.ts'
import { onWrist } from './wrist.ts'
import { generateVapidKeys, sendPush, validPushKey, validVapidKeys, vapidAuthorization, type PushOptions, type PushResult, type Subscription, type VapidKeys } from './web-push.ts'

/** A note as the desktop app shows it, with the Hermes it's from (for where clicking goes). */
export type NativeNote = Note & { hermes: string }

/** How an agent at work is doing, as a Live Activity is told it. */
export type ActivityState = LiveState
type Watcher = Pick<ReturnType<typeof watchHermes>, 'stop'> & Partial<Pick<ReturnType<typeof watchHermes>, 'answer' | 'identity' | 'selection'>>
type News = { originalEnd?: boolean; rev?: number; retry?: boolean; replay?: boolean; state: ActivityState; hermes: string; detail?: LiveDetail; until?: number }

// Only the scheduler knows the row and its words. Keep them there,
// bringing the check and the write into the same section as the send.
export type WaitCheck = {
  latest: () => Promise<boolean | undefined>
  held: () => boolean
  install: () => boolean | undefined
  release: () => void
}

type Turn = NonNullable<Awaited<ReturnType<NonNullable<Watcher['selection']>>>>
type Wait = { until: number; detail: LiveDetail; check?: WaitCheck }

export type NotifyOptions = {
  /** Shows a note on this computer: the desktop app, which embeds the server. */
  notify?: (note: NativeNote) => void
  /** Where devices and keys are kept. Default: DATA_DIR/notifications.json. */
  file?: () => string
  /** Watches one Hermes (watch.ts); tests pass their own. */
  watch?: (hermes: Hermes, tell: Tell, changedChat?: (id: string) => void, observed?: WatchDeps['observed']) => Watcher
  /** Recheck a kept question when its conversation changes. */
  keepingWait?: (hermes: string, chat: string) => boolean | undefined
  /** Sends one push (web-push.ts); tests pass their own. */
  push?: (subscription: Subscription, payload: string, keys: VapidKeys, options: PushOptions) => Promise<PushResult>
  /** Tells one Live Activity its state (sendState); tests pass their own. */
  update?: (address: string, state: ActivityState, keys: VapidKeys, extra?: Omit<LiveContent, 'state'>, signal?: AbortSignal) => Promise<PushResult>
}

/** The agents a device leaves out, by profile, for each Hermes's id: these, not the ones it hears from, so a new agent is heard. */
type Muted = Record<string, string[]>
type Device = Subscription & {
  id: string
  knows?: 2
  /** Where its links open. */
  origin: string
  since: number
  /** Murmur's own app on a phone: the id Anywhere knows it by (anywhere.ts). */
  phone?: string
  muted?: Muted
}
/** A question told, as kept across restarts: by Hermes and its key, whom it was told to, and when. */
type ToldAsk = { key: string; decision: string; confirmed?: string[]; told: string[]; everyone: boolean; at: number }
type Route = { device: string; tag: string; hermes: string; closing?: boolean }
type Stored = { waiting?: { digest: string; expires: number }[]; routes?: Route[]; rev?: number; vapid?: VapidKeys; devices?: Device[]; native?: boolean; nativeMuted?: Muted; asked?: ToldAsk[] }
type Tab = { device?: string; hermes?: string; active: boolean; here: boolean; viewing?: string; at: number }
/** A question told and not yet answered: who was told it, and whether that was every device. */
type Ask = { note: Note; decision: string; ask?: LiveAsk; hermes: string; told: Set<string>; everyone: boolean }
/**
 * A note told only where the person was, away from Murmur there, for the others once they've gone: who was told it.
 * `watched`: the tabs that had it on screen as it arrived, so it was told to nobody. A tab says so every 20 seconds, and
 * a phone's app put away is stopped before it can say it left: until one of them is heard from again, on screen is only
 * what it last said.
 */
type Held = { note: Note; hermes: string; told: Set<string>; at: number; watched?: Set<string> }
/** A note as one device was sent it. */
type Sent = { id: string; q?: string; rev?: number; note: Note; hermes: string; ask: boolean; at: number; until: number }
/** A Live Activity: where it's told, about which chat or group (and Hermes, where there are several), until when. */
type Activity = {
  address: string
  tag: string
  hermes?: string
  expires: number
  device?: string
  key?: Buffer
  rich: boolean
  controller: AbortController
  asking?: boolean
  waiting?: boolean
  followed?: boolean
  terminal?: boolean
  restored?: boolean
  numbered?: boolean
  owed?: News
  waitId?: string
  old?: boolean
  restarted?: number
  last?: Pick<LiveMessage, 'agent' | 'title' | 'since'> & { profile: string }
  since: number
}

const NATIVE = 'desktop'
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

/** An address of Murmur's own apps (push/forwarder.ts): the phone's token at Apple or Google, then which of its keys. */
const APP_ADDRESS = /^(\/apns\/[0-9a-fA-F]{64,200}|\/fcm\/[\w:-]{64,1024})\/[\w-]{1,32}$/

/** Where a phone is, whichever of its keys the address is for. A browser's address says nothing of the kind. */
function phoneAt(endpoint: string) {
  const { origin, pathname } = new URL(endpoint)
  const phone = APP_ADDRESS.exec(pathname)?.[1]
  // Apple's token is hex, in either case; Google's means what it says.
  return phone && origin + (phone.startsWith('/apns/') ? phone.toLowerCase() : phone)
}

const samePhone = (a: Device, b: Device) => {
  const at = phoneAt(a.endpoint)
  return (!!at && at === phoneAt(b.endpoint)) || (!!a.phone && a.phone === b.phone)
}

/** The devices with this one signed up: in place of itself, and of an earlier address of the same phone's. */
const signedUp = (devices: Device[], device: Device) => [...devices.filter((d) => d.id !== device.id && !samePhone(d, device)), device]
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

function isBlockedIpv6(ip: string) {
  const words = ipv6Words(ip)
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

/** The agents a device's page says it leaves out. Undefined when it doesn't say, or not so it can be read. */
function mutedOf(value: unknown): Muted | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const all = Object.entries(value)
  const names = (list: unknown): list is string[] => Array.isArray(list) && list.every((name) => text(name, 128))
  return all.every(([hermes, list]) => text(hermes, 64) && names(list)) ? Object.fromEntries(all) : undefined
}

/** A phone's id, as Anywhere writes it: 64 hex characters. */
const phoneId = (value: unknown) => (typeof value === 'string' && /^[0-9a-f]{64}$/i.test(value) ? value.toLowerCase() : undefined)

/** A chat's or group's tag, as notes carry it. */
function tagOf(value: unknown) {
  const tag = text(value, 512)
  return tag && [chatTag(''), groupTag('')].some((start) => tag.length > start.length && tag.startsWith(start)) ? tag : undefined
}

const linkTo = (profile: string, id: string, hermes: string) =>
  `${chatHref({ profile, id })}?hermes=${encodeURIComponent(hermes)}`

export function createNotifications(options: NotifyOptions = {}) {
  const file = options.file ?? (() => join(dataDir(), 'notifications.json'))
  const watch = options.watch ?? watchHermes
  const push = options.push ?? sendPush
  const update = options.update ?? sendState
  /** Replaced (startNotifications) or shut down: what was still on its way changes nothing. */
  let stopped = false

  // ── Keeping ───────────────────────────────────────────────────────────────

  const stored = readKept<Stored>(file()) ?? {}
  stored.devices = (stored.devices ?? [])
    .filter((d) => d && typeof d.id === 'string' && subscriptionOf(d) && validOrigin(d.origin))
    .sort((a, b) => a.since - b.since)
    .reduce(signedUp, [])
  stored.asked = (Array.isArray(stored.asked) ? stored.asked : []).filter(
    (a) => a && typeof a.key === 'string' && Array.isArray(a.told) && typeof a.at === 'number',
  )

  /** Atomic, owner-only: the private key signs Murmur's pushes. */
  function save() {
    if (stopped) return
    const path = file()
    try {
      writeAtomicSync(path, JSON.stringify(stored, null, 2) + '\n', 0o600)
      return true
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

  // A phone can hear the pushes in either order. Number them here, before
  // a lookup, a queue or a held reply can delay one. Only the highest number
  // goes to disk, so even a restart with the clock set back can't reuse one.
  let floor = stored.rev ?? 0
  const revisions = new Map<string, number>()
  function revision(hermes: string, tag: string) {
    // Bound the names we remember just as a restart would.
    if (revisions.size >= 1024) {
      floor = stored.rev ?? floor
      revisions.clear()
    }
    const key = `${hermes}\n${tag}`
    const rev = Math.max(Date.now(), (revisions.get(key) ?? floor) + 1)
    revisions.set(key, rev)
    if (rev > (stored.rev ?? 0)) {
      const previous = stored.rev
      stored.rev = rev
      if (!save()) {
        stored.rev = previous
        return
      }
    }
    return rev
  }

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
    const previous = toldBefore(key)
    const at = previous?.at ?? Date.now()
    const confirmed = previous?.decision === ask?.decision ? previous?.confirmed : undefined
    stored.asked = ask ? [...others, { key, decision: ask.decision, confirmed, told: [...ask.told], everyone: ask.everyone, at }].slice(-200) : others
    save()
  }
  // Audience membership includes attempts. Only a successful push of this
  // exact question to this device makes another delivery quiet.
  function delivery(hermes: string, tag: string, device: string, q?: string, confirm = false) {
    if (!q) return false
    const entry = stored.asked!.find((a) => {
      const open = asks.get(a.key)
      return open?.hermes === hermes && open.note.tag === tag && questionTag(a.decision) === q
    })
    if (!entry) return false
    if (entry.confirmed?.includes(device)) return true
    if (confirm) {
      entry.confirmed = [...(entry.confirmed ?? []), device]
      save()
    }
    return false
  }

  /** Replies told only where the person was, away from Murmur there, by Hermes and chat or group: the newest for each. */
  const held = new Map<string, Held>()

  function liveTabs() {
    const cutoff = Date.now() - TAB_TTL_MS
    for (const [id, tab] of tabs) if (tab.at < cutoff) tabs.delete(id)
    return [...tabs.values()]
  }

  // Presence can release a note long after the turn that made it.
  // Leave it in its own collection until the sender can decide. A tab
  // may have returned or a newer note replaced it during that read.
  const releasing = new Set<Note>()
  function releaseNote(note: Note, hermes: string, finish: (result: Delivery) => void, ask?: Ask) {
    if (!ask || !note.tag.startsWith(chatTag('')) || !watchers.get(hermes)?.selection) return finish('sent')
    if (releasing.has(note)) return
    releasing.add(note)
    void ordered(hermes, note.tag, async () => {
      const now = await fresh(hermes, note.tag)
      releasing.delete(note)
      if (!now) return finish('retry')
      const matches = now.turn.state === 'asking' && now.turn.ask?.key === ask.ask?.key
      finish(matches && !now.wait ? 'sent' : 'stale')
    })
  }

  /** Tell the devices that haven't heard yet, once the person leaves. */
  function settle() {
    const away = (note: Note, hermes: string) => !tabsFor(note, hermes).some((t) => t.here)
    for (const [key, ask] of asks) {
      if (ask.everyone || !away(ask.note, ask.hermes)) continue
      releaseNote(ask.note, ask.hermes, (result) => {
        if (result !== 'sent' || asks.get(key) !== ask || !away(ask.note, ask.hermes)) return
        const to = everyDevice().filter((t) => !ask.told.has(targetId(t)))
        ask.everyone = true
        for (const t of to) ask.told.add(targetId(t))
        keepAsked(key, ask)
        send(ask.note, ask.hermes, to, true)
      }, ask)
    }
    for (const [key, kept] of held) {
      const { note, hermes, told, at, watched } = kept
      const ready = () => away(note, hermes) || (watched && ![...watched].some((id) => tabs.has(id)))
      if (!ready()) continue
      if (at <= Date.now() - TTL.note * 1000) {
        held.delete(key)
        continue
      }
      releaseNote(note, hermes, (result) => {
        if (result === 'retry' || held.get(key) !== kept || !ready()) return
        held.delete(key)
        if (result === 'stale') return
        if (away(note, hermes)) send(note, hermes, everyDevice().filter((t) => !told.has(targetId(t))), false)
        else tell(note, hermes)
      })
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

  /** The agents a device leaves out. */
  const mutedOn = (id: string) => (id === NATIVE ? stored.nativeMuted : devices().find((d) => d.id === id)?.muted)

  /** Whether a device hears from a note's agent, or from anyone in its group. */
  function hears(id: string, note: Note, hermes: string) {
    const muted = mutedOn(id)?.[hermes]
    return !muted || !note.from.length || note.from.some((agent) => !muted.includes(agent))
  }

  /** A note about this chat or group, from this Hermes. */
  const about = (tag: string, hermes: string | undefined) => (note: Note, from: string) => note.tag === tag && (!hermes || from === hermes)

  /**
   * The tabs that say where the person a note is for is: any on a device that hears from its agent, and one that shows
   * the chat. Where notifications are off, nothing says whom the device would hear from. A tab there counts as well,
   * until some device leaves somebody out: then it may be another person's, and told twice is better than not at all.
   */
  function tabsFor(note: Note, hermes: string) {
    const known = everyDevice().map(targetId)
    const shared = known.some((id) => Object.values(mutedOn(id) ?? {}).some((agents) => agents.length))
    const theirs = (device: string | undefined) => (device && known.includes(device) ? hears(device, note, hermes) : !shared)
    return liveTabs().filter((t) => theirs(t.device) || (t.viewing && about(t.viewing, t.hermes)(note, hermes)))
  }

  /** Who hears a note now: undefined when someone's looking at it already. */
  function audience(note: Note, hermes: string): { to: Target[]; everyone: boolean } | undefined {
    const live = tabsFor(note, hermes)
    if (live.some((t) => t.active && t.viewing && about(t.viewing, t.hermes)(note, hermes))) return undefined
    const at = new Set(live.filter((t) => t.here).map((t) => t.device))
    if (!at.size) return { to: everyDevice(), everyone: true }
    return { to: everyDevice().filter((t) => at.has(targetId(t))), everyone: false }
  }

  // A held reply may be released long after this registration has ended.
  const questions = new WeakMap<Note, string>()
  const noteRevisions = new WeakMap<Note, number>()
  const superseded = new WeakMap<Note, Set<string>>()
  function suppress(note: Note, device: string) {
    const ids = superseded.get(note) ?? new Set<string>()
    ids.add(device)
    superseded.set(note, ids)
  }

  function send(note: Note, hermes: string, to: Target[], ask: boolean, fallback = false) {
    // A delayed reply may have reached the wrist while it was held.
    if (!ask && onWrist(hermes, note)) return
    for (const target of to) {
      if (!hears(targetId(target), note, hermes)) continue
      if (target.kind === 'native') {
        try {
          options.notify?.({ ...note, hermes })
        } catch (error) {
          console.warn(`Murmur: couldn’t show a notification (${(error as Error).message}).`)
        }
        continue
      }
      const { device } = target
      const rev = device.knows === 2 ? noteRevisions.get(note) : undefined
      if (device.knows === 2 && !rev) continue
      const address = deviceAddress(device.id, note.tag, hermes)
      const activity = activities.get(address)
      if (!ask && (activity?.waiting || activity?.asking || superseded.get(note)?.has(device.id))) continue
      const queue = activityQueues.get(address)
      // Ordinary browser subscriptions keep their existing fan-out. A later
      // registration waits for all those requests before starting live work.
      if (queue && (!queue.ordinary || queue.pending || activity || queue.ordinary.controller.signal.aborted)) {
        queue.after = (sent) => {
          if (devices().includes(device) && (!ask || !sent)) send(note, hermes, [target], ask, true)
        }
        continue
      }
      if (ask && !fallback && activity) continue
      const ttl = ask ? TTL.ask : TTL.note
      let payload: string
      let keys: VapidKeys
      try {
        payload = payloadFor(note, hermes, device.origin, keep(device.id, note, hermes, ask, rev))
        keys = vapid()
      } catch (error) {
        console.warn(`Murmur: couldn’t prepare a push for a device (${(error as Error).message}).`)
        continue
      }
      const ordinary = queue?.ordinary ?? { controller: new AbortController(), count: 0 }
      const sending: Queue = queue ?? { ordinary }
      ordinary.count++
      activityQueues.set(address, sending)
      void push(device, payload, keys, {
        signal: ordinary.controller.signal,
        ttl,
        // Every note is shown, and is about something the person started: worth
        // waking a phone for. At `normal`, Android holds it while the phone dozes.
        // No Topic: a push service keeps only a few while a phone is away.
        urgency: 'high',
      }).then((result) => {
        if (stopped || ordinary.controller.signal.aborted || !devices().includes(device)) return
        if (ask && result.status >= 200 && result.status < 300) delivery(hermes, note.tag, device.id, questions.get(note), true)
        // Turned away for Murmur's key: a subscription made for keys Murmur no longer has.
        const refused = result.status === 401 || result.status === 403
        const strikes = refused ? (refusals.get(device.id) ?? 0) + 1 : 0
        refusals.set(device.id, strikes)
        // Gone (unsubscribed, or expired), or turned away every time: the browser subscribes again when it's next opened.
        if (result.gone || strikes >= 3) forget(device.id)
        else if (result.status < 200 || result.status >= 300) console.warn(`Murmur: a push to ${new URL(device.endpoint).host} failed (${result.status || 'unreachable'}).`)
      }).catch(() => {}).finally(() => {
        if (--ordinary.count === 0) advance(address, sending, false)
      })
    }
  }

  const requestKey = (hermes: string, tag: string, outer: string) => hermes + '\n' + JSON.stringify([tag, outer])

  // The watcher names the runtime and start it saw. The scheduler
  // names its wait. Check ownership before numbering or retiring anything.
  const turns = new Map<string, string>()
  function hear(hermes: string, moment: Moment, turn?: string): Delivery {
    const destination = hermes + '\n' + ('note' in moment ? moment.note.tag : moment.tag)
    if (moment.kind === 'ask') {
      if (turn) turns.set(destination, turn)
      changes.delete(destination)
      waits.delete(destination)
    } else if (moment.kind === 'ended' || moment.kind === 'note') {
      const current = turns.get(destination)
      if (moment.kind === 'ended' && !turn && (current || [...activities.values()].some((a) =>
        a.hermes === hermes && a.tag === moment.tag && a.rich && !old(a) && a.asking))) {
        // A legacy end has no authority over a numbered question. Behind
        // an outstanding wait probe only a refusal can release that word.
        for (const a of liveActivities()) {
          if (a.device || a.tag !== moment.tag || (a.hermes && a.hermes !== hermes)) continue
          if (!a.numbered || old(a) || activityQueues.get(a.address)?.active?.news.state === 'waiting')
            sendActivity(a, { state: 'done', hermes, originalEnd: true })
        }
        return 'stale'
      }
      if (current && current !== turn) return 'stale'
      if (moment.kind === 'note' && !turn && [...activities.values()].some((a) =>
        a.hermes === hermes && a.tag === moment.note.tag && a.waitId && a.restarted)) return 'stale'
      turns.delete(destination)
    }
    if (moment.kind === 'ended') {
      tellActivities('done', hermes, moment.tag)
      return 'sent'
    }
    if (moment.kind === 'answered') {
      const key = requestKey(hermes, moment.tag, moment.key)
      const answered = asks.get(key)
      if ((answered ?? toldBefore(key))?.decision !== moment.decision) return 'stale'
      asks.delete(key)
      // The runtime belonged to this decision. The answer may come
      // from a replacement runtime on the same conversation.
      turns.delete(destination)
      if (toldBefore(key)) keepAsked(key, undefined)
      if (answered) unsee((sent) => sent.note === answered.note)
      for (const a of activities.values()) {
        if (a.hermes === hermes && a.tag === moment.tag && a.owed?.detail?.ask?.key === moment.decision) a.owed = undefined
      }
      if (answered && moment.going) tellActivities('working', hermes, answered.note.tag)
      return 'sent'
    }
    const ask = moment.kind === 'ask'
    const detail = ask && moment.ask ? { v: 1 as const, ask: moment.ask } : undefined
    const tag = moment.note.tag
    if (!ask && [...asks.values()].some((a) => a.hermes === hermes && a.note.tag === tag)) return 'stale'
    const key = ask ? requestKey(hermes, tag, moment.key) : ''
    const previous = asks.get(key)
    const before = previous ?? toldBefore(key)
    const decision = ask ? moment.ask?.key ?? moment.key : ''
    const refresh = !!before && before.decision !== decision
    if (refresh && previous) unsee((sent) => sent.note === previous.note)
    tellActivities(ask ? 'asking' : 'done', hermes, tag, detail, refresh, !ask, !!before)
    // A reply wins over its end. Keep its original number even when it
    // goes out later, or as the ordinary fallback for a failed live ask.
    const note = { ...moment.note }
    if (detail?.ask?.key) questions.set(note, questionTag(detail.ask.key))
    const rev = revision(hermes, note.tag)
    if (rev) noteRevisions.set(note, rev)
    let heard = audience(note, hermes)
    if (ask) {
      const told = new Set<string>(before ? [...before.told] : [])
      if (heard) heard = { ...heard, to: heard.to.filter((t) => !told.has(targetId(t))) }
      for (const t of heard?.to ?? []) told.add(targetId(t))
      const now: Ask = { note, decision, ask: moment.ask, hermes, told, everyone: (before?.everyone ?? false) || (heard?.everyone ?? false) }
      asks.set(key, now)
      keepAsked(key, now)
    }
    if (ask) {
      held.delete(`${hermes}\n${moment.note.tag}`)
      if (heard) send(note, hermes, heard.to, true)
    } else tell(note, hermes, heard)
    return 'sent'
  }

  /** A reply, told to whoever hears it now, and kept for whoever may yet need to (settle). */
  function tell(note: Note, hermes: string, heard = audience(note, hermes)) {
    const key = `${hermes}\n${note.tag}`
    held.delete(key)
    // The person sees or hears this reply. A watch has no subscription
    // of its own and mustn't change the audience for any other chat.
    if (onWrist(hermes, note)) return
    for (const a of activities.values()) {
      if (a.device && a.hermes === hermes && a.tag === note.tag && (a.waiting || a.asking)) suppress(note, a.device)
    }
    if (!heard) {
      // On screen, as far as its tabs last said: kept until one of them says anything again.
      const watched = new Set([...tabs].filter(([, t]) => t.active && t.viewing && about(t.viewing, t.hermes)(note, hermes)).map(([id]) => id))
      held.set(key, { note, hermes, told: new Set(), at: Date.now(), watched })
      return
    }
    // Held while they're at a device but not in Murmur: they may miss it there. Not one looked at.
    if (!heard.everyone && !tabsFor(note, hermes).some((t) => t.active)) {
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

  /** What each device was sent and hasn't shown, newest per chat or group, oldest first: by device, then Hermes and tag. */
  const unshown = new Map<string, Map<string, Sent>>()

  function keep(device: string, note: Note, hermes: string, ask: boolean, rev?: number): Sent {
    const now = Date.now()
    const kept = unshown.get(device) ?? new Map<string, Sent>()
    const key = `${hermes}\n${note.tag}`
    for (const [tag, old] of kept) if (old.until <= now || tag === key) kept.delete(tag)
    const ttl = ask ? TTL.ask : TTL.note
    const sent = { rev, q: questions.get(note), id: randomBytes(9).toString('base64url'), note, hermes, ask, at: now, until: now + ttl * 1000 }
    unshown.set(device, kept.set(key, sent))
    return sent
  }

  /** Notes no device needs showing any more: a question answered, a chat looked at. */
  function unsee(done: (sent: Sent) => boolean) {
    for (const kept of unshown.values()) for (const [tag, sent] of kept) if (done(sent)) kept.delete(tag)
  }

  /** A device showed note `id`: the others it hasn't, handed over once. An agent left out since goes unsaid. */
  function catchUp(device: string, id: string | undefined) {
    const kept = unshown.get(device)
    unshown.delete(device)
    const now = Date.now()
    return [...(kept?.values() ?? [])].filter((sent) => sent.id !== id && sent.until > now && hears(device, sent.note, sent.hermes)).slice(-CATCH_UP)
  }

  // ── Live Activities ───────────────────────────────────────────────────────
  //
  // The app keeps one right itself while it's in front; once it's not, only
  // a push can change it, at its own address or the device's.

  /** By address, oldest first. */
  const activities = new Map<string, Activity>()
  type Item = { activity: Activity; news: News }
  type Queue = {
    sent?: Promise<void>
    active?: Item
    ordinary?: { controller: AbortController; count: number }
    pending?: Item[]
    after?: (sent: boolean) => void
  }
  const activityQueues = new Map<string, Queue>()
  const oldUntil = new Map<string, number>()
  const waits = new Map<string, Wait>()
  const answering = new Set<string>()
  const deviceAddress = (device: string, tag: string, hermes?: string) => JSON.stringify([device, tag, hermes])

  function liveActivities() {
    const now = Date.now()
    for (const [address, activity] of activities) if (activity.expires <= now && !activity.owed && !activity.restored) invalidate(address)
    return [...activities.values()]
  }

  // An Apple address and its key live only in memory. Remember just
  // enough to recognise a returning address that was told to wait.
  const waitingAddress = (a: Activity) =>
    createHash('sha256').update(JSON.stringify([a.hermes, a.tag, a.address])).digest('base64url')

  function delivered(a: Activity, state: ActivityState) {
    if (a.device || !a.rich || stopped) return
    const digest = waitingAddress(a)
    const prior = stored.waiting ?? []
    const next = prior.filter((r) => r.digest !== digest && r.expires > Date.now())
    if (state === 'waiting') next.push({ digest, expires: a.expires })
    else if (next.length === prior.length) return
    stored.waiting = next.slice(-MAX_ACTIVITIES.all)
    save()
  }

  function track(activity: Activity, replay?: { turn: Turn; wait?: Wait } | null) {
    const prior = activities.get(activity.address)
    if (prior?.device && prior.rich && activity.rich) {
      activity.last = prior.last
      activity.followed = prior.followed
      activity.restarted = prior.restarted
      activity.waitId = prior.waitId
    }
    if (!activity.device && activity.rich && stored.waiting?.some((r) =>
      r.expires > Date.now() && r.digest === waitingAddress(activity))) {
      activity.waiting = activity.followed = activity.restored = true
    }
    const remembered = stored.routes?.find((r) => addressOf(r) === activity.address)
    if (remembered?.closing) {
      delete remembered.closing
      save()
    }
    if (prior?.restored || remembered) activity.restored = true
    invalidate(activity.address)
    const same = liveActivities().filter((a) => a.tag === activity.tag && a.hermes === activity.hermes)
    for (const old of same.slice(0, -(MAX_ACTIVITIES.tag - 1))) invalidate(old.address)
    for (const old of [...activities.values()].slice(0, -(MAX_ACTIVITIES.all - 1))) invalidate(old.address)
    activities.set(activity.address, activity)
    reconcile()
    // A registration can be the first reason to watch. A failed read
    // leaves its initial state to the next successful poll.
    if (replay === null) {
      activity.restored = true
      return
    }
    // A registration can arrive after the watcher already told this question.
    if (activity.hermes && (activity.numbered || activity.device)) {
      const hermes = activity.hermes
      const wait = replay ? replay.wait : waits.get(`${hermes}\n${activity.tag}`)
      const open = [...asks.values()].find((a) => a.hermes === hermes && a.note.tag === activity.tag)
      if (wait && wait.until * 1000 > Date.now() && follows(activity, wait.until)) {
        const { until, detail } = wait
        if (activity.device) activity.expires = until * 1000 + ACTIVITY_MS
        activity.waiting = true
        activity.waitId = detail?.wait?.id
        sendActivity(activity, { state: 'waiting', until, detail, hermes, retry: true, replay: true })
      } else if (open?.ask && !old(activity) && (!replay || replay.turn.ask?.key === open.ask.key)) {
        activity.asking = true
        sendActivity(activity, { state: 'asking', hermes, replay: true, detail: { v: 1, ask: open.ask } })
      }
    }
  }

  const old = (a: Activity) => !a.device && (a.old || (oldUntil.get(new URL(a.address).origin) ?? 0) > Date.now())
  const follows = (a: Activity, until: number) =>
    a.rich && !old(a) && (a.device || until <= Math.floor(Date.now() / 1000) + 86400)
  const terminal = (news: News) => news.state === 'gone' || news.state === 'done'

  /** A refused wait has no one-word equivalent. Only the watcher's
   * original end can end that activity, even if it arrived during the probe. */
  async function apple(activity: Activity, news: News) {
    const { address, key } = activity
    const { state, detail, until } = news
    const signal = terminal(news) ? undefined : activity.controller.signal
    const origin = new URL(address).origin
    const word = async (state: ActivityState) => {
      const result = await update(address, state, vapid(), undefined, signal)
      if (activity.old && !signal?.aborted && result.status >= 200 && result.status < 300) {
        activity.old = false
        for (const [host, at] of oldUntil) if (at <= Date.now()) oldUntil.delete(host)
        oldUntil.set(origin, Date.now() + 3600_000)
      }
      return result
    }
    if (activity.terminal) return
    // The watcher's end was queued while the capability probe was
    // outstanding. A forwarder that took the wait follows the retry.
    if (news.originalEnd && activity.followed) return
    if (news.retry && state !== 'waiting' && !activity.followed && (state !== 'gone' || old(activity))) return
    if (terminal(news)) {
      const numbered = news.rev && !old(activity) && !news.originalEnd
      let result = numbered ? await update(address, state, vapid(), { rev: news.rev }, signal) : await word(state)
      if (numbered && state === 'done' && (result.status === 400 || result.status === 413)) {
        activity.old = true
        result = await word(state)
      }
      if (state === 'gone' && (result.status === 400 || result.status === 413)) {
        activity.old = true
        if (!activity.followed) return result
        // A forwarder that took waiting but predates withdrawal can
        // still end that card with the original terminal word.
        activity.terminal = true
        retire(activity)
        return word('done')
      }
      activity.terminal = true
      retire(activity)
      return result
    }
    if (old(activity) && (news.retry || news.replay)) return
    const sealed = key && detail && !old(activity) ? sealLive(key, state, detail) : undefined
    if (sealed || state === 'waiting' || (news.rev && !old(activity))) {
      const q = detail?.ask && questionTag(detail.ask.key)
      const result = await update(address, state, vapid(), { sealed, until, rev: news.rev, q }, signal)
      if (signal?.aborted) return
      if (result.status !== 400 && result.status !== 413) {
        if (state === 'waiting') activity.followed = result.status >= 200 && result.status < 300
        return result
      }
      if (state === 'waiting') {
        activity.old = true
        activity.waiting = false
        return
      }
      if (news.replay) return
      activity.old = true
      try {
        return await word(state)
      } finally {
        activity.old = false
      }
    }
    if (!news.replay) return word(state)
  }

  // Reserve a return address before the push leaves. A restart may
  // lose the answer from the push service as well as the live identity.
  const addressOf = (r: Route) => deviceAddress(r.device, r.tag, r.hermes)
  function route(activity: Activity, keep: boolean) {
    const { address, device, tag, hermes } = activity
    if (!device || !hermes || !activity.rich) return true
    const routes = stored.routes ?? []
    if (routes.some((r) => addressOf(r) === address) === keep) return true
    stored.routes = keep ? [...routes, { device, tag, hermes }] : routes.filter((r) => addressOf(r) !== address)
    if (save()) return true
    stored.routes = routes
    return false
  }

  /** A withdrawal must work even after the conversation or its Hermes vanished. */
  async function android(activity: Activity, news: News) {
    const { tag, device, since } = activity
    const { state, hermes, detail, until } = news
    const chat = tag.slice(chatTag('').length)
    const watcher = watchers.get(hermes)
    const signal = terminal(news) ? undefined : activity.controller.signal
    const info = terminal(news) && activity.last ? undefined : await watcher?.identity?.(chat).catch(() => undefined)
    const to = devices().find((d) => d.id === device)
    if (stopped || signal?.aborted || !to) return
    if (info && watcher === watchers.get(hermes)) {
      activity.last = {
        agent: asOnThePage(info.agent, hermes),
        title: info.title.slice(0, 140),
        profile: info.agent.id,
        since: info.since ?? since,
      }
    }
    const target = activity.last
    if (!target && !(terminal(news) && activity.rich && to.knows === 2 &&
        stored.routes?.some((r) => addressOf(r) === activity.address))) return
    if (!terminal(news) && ((!info && news.replay) || !route(activity, true))) return
    const q = detail?.ask && questionTag(detail.ask.key)
    const live: LiveMessage | LiveWithdrawal = target ? {
      agent: target.agent, title: target.title, tag, state, until, detail, since: activity.restarted ?? target.since,
      href: to.knows === 2 ? linkTo(target.profile, chat, hermes) : chatHref({ profile: target.agent.id, id: chat }),
      q,
      ...(to.knows === 2 && { hermes, rev: news.rev }),
      ...(delivery(hermes, tag, to.id, q) && { silent: true }),
    } : { tag, state: 'gone', hermes, rev: news.rev! }
    const result = await push(to, JSON.stringify({ live }), vapid(), { ttl: STATE_TTL, urgency: 'high', signal })
    if (!signal?.aborted && result.status >= 200 && result.status < 300) delivery(hermes, tag, to.id, q, true)
    if (terminal(news) && (result.gone || (result.status >= 200 && result.status < 300))) route(activity, false)
    if (result.gone && !activity.controller.signal.aborted && devices().includes(to)) forget(to.id)
    return result
  }

  function invalidate(address: string) {
    const activity = activities.get(address)
    activities.delete(address)
    activity?.controller.abort()
    const queue = activityQueues.get(address)
    if (!queue) return
    queue.after = undefined
    queue.ordinary?.controller.abort()
    queue.active?.activity.controller.abort()
    queue.pending = queue.pending?.filter((item) => terminal(item.news))
  }

  function retire(activity: Activity) {
    if (activities.get(activity.address) !== activity) return
    activities.delete(activity.address)
    reconcile()
  }

  function advance(address: string, queue: Queue, sent: boolean) {
    activityQueues.delete(address)
    if (stopped) return
    const next = queue.pending?.shift()
    if (next) dispatch(next, { pending: queue.pending, after: queue.after })
    else queue.after?.(sent)
  }

  function dispatch(item: Item, queue: Queue) {
    queue.sent = deliver(item, queue)
  }

  async function deliver(item: Item, queue: Queue) {
    const { activity, news } = item
    const { address } = activity
    queue.active = item
    activityQueues.set(address, queue)
    let sent = false
    try {
      const result = await (activity.device ? android(activity, news) : apple(activity, news))
      sent = !!result && result.status >= 200 && result.status < 300
      if (sent || result?.gone) delivered(activity, result?.gone ? 'gone' : news.state)
      if (result?.gone && !stopped) {
        retire(activity)
        queue.pending = queue.pending?.filter((next) => next.activity !== activity)
      }
    } catch {
      // The next state can still get through.
    } finally {
      if (!queue.pending?.length && activities.get(address) === activity) {
        if (sent) {
          activity.restored = false
          if (terminal(news) && activity.device) retire(activity)
        } else if (!old(activity) && (activity.device || news.state === 'asking')) {
          activity.owed = news
        }
      }
      advance(address, queue, sent)
    }
  }

  function sendActivity(activity: Activity, news: News) {
    const { address, device, tag } = activity
    if (!news.originalEnd && (device || activity.rich || activity.numbered)) {
      news.rev ??= revision(news.hermes, tag)
      if (!news.rev) return
    }
    activity.owed = undefined
    activity.asking = news.state === 'asking'
    if (device && (activity.waiting || activity.asking)) {
      unshown.get(device)?.delete(`${news.hermes}\n${tag}`)
      const previous = held.get(`${news.hermes}\n${tag}`)
      if (previous) suppress(previous.note, device)
    }
    const busy = activityQueues.get(address)
    if (busy) {
      busy.after = undefined
      const pending = busy.pending ??= []
      const last = pending.at(-1)
      // Coalesce progress only. A wait decides which end is owed. While
      // probing it, preserve the first ordinary update islands would have
      // sent immediately, then its latest pending word.
      const firstBehindProbe = pending.length === 1 && busy.active?.news.state === 'waiting' &&
        !device && last?.news.state === 'asking'
      if (last && last.activity === activity && !terminal(last.news) && last.news.state !== 'waiting' &&
        !firstBehindProbe && !(news.state === 'waiting' && last.news.state === 'asking')) pending.pop()
      pending.push({ activity, news })
      return
    }
    dispatch({ activity, news }, {})
  }

  function tellActivities(state: ActivityState, hermes: string, tag: string, detail?: LiveDetail, refresh = false, reply = false, repeated = false) {
    let rev: number | undefined
    for (const activity of liveActivities()) {
      if (activity.tag !== tag || (activity.hermes && activity.hermes !== hermes)) continue
      if (refresh && ((!activity.rich && !activity.numbered) || old(activity))) continue
      if (state === 'done' && activity.device) {
        const queue = activityQueues.get(activity.address)
        const last = queue?.pending?.at(-1)?.news ?? queue?.active?.news ?? activity.owed
        if (last && terminal(last)) continue
      }
      if (state === 'done' && (activity.waiting || (activity.waitId && activity.restarted && !reply))) {
        if (!activity.device && !activity.followed) sendActivity(activity, { state, hermes, originalEnd: true })
        continue
      }
      if (state === 'asking') {
        activity.waitId = undefined
        activity.waiting = false
      }
      if (activity.device || activity.rich || activity.numbered) rev ??= revision(hermes, tag)
      sendActivity(activity, { state, hermes, detail, rev: activity.rich || activity.numbered || activity.device ? rev : undefined,
        replay: refresh || (!!activity.device && (repeated || !!activity.asking) && state === 'asking') })
      if (state === 'done' && !activity.device) retire(activity)
    }
  }

  function announce(hermes: string, chat: string, state: 'waiting' | 'working' | 'done' | 'gone', at?: number, wait?: LiveDetail['wait'], check?: WaitCheck) {
    const tag = chatTag(chat)
    const key = `${hermes}\n${tag}`
    const until = state === 'waiting' && at ? Math.floor(at / 1000) : undefined
    if (state === 'waiting' && (!wait?.id || !until || !Number.isSafeInteger(until) || until <= Date.now() / 1000)) return
    const detail: LiveDetail | undefined = until ? { v: 1, wait } : undefined
    if (until && detail) {
      changes.delete(key)
      waits.set(key, { until, detail, check })
      turns.delete(key)
    } else if (!wait || waits.get(key)?.detail?.wait?.id === wait.id) waits.delete(key)
    let rev: number | undefined
    for (const a of liveActivities()) {
      if (a.tag !== tag || a.hermes !== hermes || !a.rich) continue
      if (until) {
        if (!follows(a, until)) continue
        a.waitId = wait?.id
        a.waiting = true
        a.restarted = undefined
        if (a.device) a.expires = until * 1000 + ACTIVITY_MS
      } else {
        // Cancellation can beat the scheduler's first verified replay.
        if (wait && a.waitId !== wait.id && !(state === 'gone' && a.restored && !a.waitId)) continue
        if (!a.waiting && !a.followed && !a.restarted && state !== 'gone') continue
        if (!a.device && old(a) && !a.followed) continue
        if (state === 'working' && a.waiting) a.restarted = Date.now()
        a.waiting = false
      }
      if (a.device) a.followed = true
      rev ??= revision(hermes, tag)
      sendActivity(a, { state, hermes, until, detail, retry: true, rev })
      if ((state === 'gone' || state === 'done') && a.followed && !a.device) retire(a)
    }
  }

  // ── Watching ──────────────────────────────────────────────────────────────

  const watchers = new Map<string, Watcher & { hermes: Hermes }>()

  function takeOver(hermes: string, tag: string, working: boolean) {
    if (!waits.delete(hermes + '\n' + tag)) return
    let rev: number | undefined
    for (const a of liveActivities()) {
      if (a.hermes !== hermes || a.tag !== tag || !a.waiting) continue
      a.waiting = false
      a.waitId = undefined
      if (working) {
        rev ??= revision(hermes, tag)
        sendActivity(a, { state: 'working', hermes, rev })
      }
    }
  }

  // One queue for each destination, shared by the timer, the watcher,
  // registration and the page. A slow read of one never holds up another.
  // A failed look leaves the next caller free to try again.
  const pending = new Map<string, Promise<void>>()
  function ordered<T>(hermes: string, tag: string, act: () => Promise<T>) {
    const key = hermes + '\n' + tag
    const result = (pending.get(key) ?? Promise.resolve()).then(act)
    const leave = async () => {
      // The address queue owns transport fallback. Finish its live writes
      // (including retirement) before another decision on this same turn.
      if (watchers.get(hermes)?.selection) {
        for (;;) {
          const writes = [...activityQueues.values()].filter((q) =>
            q.active?.news.hermes === hermes && q.active.activity.tag === tag && q.sent)
          if (!writes.length) break
          await Promise.all(writes.map((q) => q.sent))
        }
      }
      if (pending.get(key) === tail) pending.delete(key)
    }
    const tail = result.then(leave, leave)
    pending.set(key, tail)
    return result
  }

  // Read the turns here, never from the event that prompted the look.
  // A busy turn takes precedence even if the saved tail still ends in
  // yesterday's failure. An unreadable tail cannot confirm a wait.
  async function fresh(hermes: string, tag: string, candidate?: WaitCheck) {
    const target = hermesById(hermes)
    if (!target || stopped) return
    const watcher = watchers.get(hermes)
    const chat = tag.slice(chatTag('').length)
    const key = hermes + '\n' + tag
    const wait = waits.get(key)
    const read = () => watcher?.hermes === target
      ? watcher.selection?.(chat)
      : selectionOnce(target, chat)
    let turn = await read()?.catch(() => undefined)
    if (!turn || stopped || hermesById(hermes) !== target) return
    const check = candidate ?? wait?.check
    if (turn.state === 'gone' && check && (candidate || check.held())) {
      const latest = await check.latest().catch(() => undefined)
      if (latest === undefined) return
      turn = await read()?.catch(() => undefined)
      if (!turn || stopped || hermesById(hermes) !== target) return
      if (!latest) {
        if (candidate) return { turn, rejected: true }
        if (check.held() && turn.state === 'gone') {
          check.release()
          announce(hermes, chat, 'gone', undefined, wait?.detail.wait)
        }
      }
    }
    if (turn.state !== 'gone' && wait && (!wait.check || wait.check.held())) {
      wait.check?.release()
      takeOver(hermes, tag, turn.state === 'working')
    }
    const installed = waits.get(key)
    const held = installed?.check && !installed.check.held() ? undefined : installed
    // The scheduler already has the wait on disk but hasn't installed
    // it here yet. We can vouch for a newer active turn, never for idle.
    if (!candidate && !held && turn.state === 'gone' && options.keepingWait?.(hermes, chat)) return
    return { turn, wait: held }
  }

  async function keepWait(hermes: string, chat: string, at: number, wait: NonNullable<LiveDetail['wait']>, check: WaitCheck) {
    const tag = chatTag(chat)
    return ordered<Delivery>(hermes, tag, async () => {
      if (watchers.get(hermes)?.selection || !options.watch) {
        const now = await fresh(hermes, tag, check)
        if (!now) return 'retry'
        if (now.rejected || now.turn.state !== 'gone') return 'stale'
      }
      const kept = check.install()
      if (kept) announce(hermes, chat, 'waiting', at, wait, check)
      return kept ? 'sent' : kept === false ? 'stale' : 'retry'
    })
  }

  // The timer may have finished and released its copy by the time
  // Hermes answers. Keep only its latest transition, bound to that wait.
  type Change = { state: 'waiting' | 'working' | 'done' | 'gone'; at?: number; wait?: LiveDetail['wait'] }
  const changes = new Map<string, Change>()
  function retry(hermes: string, chat: string, state: Change['state'], at?: number, wait?: LiveDetail['wait']) {
    const tag = chatTag(chat)
    if (options.watch && !watchers.get(hermes)?.selection) {
      announce(hermes, chat, state, at, wait)
      return 'sent' as const
    }
    const change = { state, at, wait }
    return ordered<Delivery>(hermes, tag, async () => {
      const now = await fresh(hermes, tag)
      if (!now) {
        if (!stopped && watchers.has(hermes)) changes.set(hermes + '\n' + tag, change)
        return 'retry'
      }
      return changed(hermes, chat, now, change)
    })
  }

  function changed(hermes: string, chat: string, now: NonNullable<Awaited<ReturnType<typeof fresh>>>, change: Change): Delivery {
    const { state, at, wait } = change
    changes.delete(hermes + '\n' + chatTag(chat))
    if (now.turn.state !== (state === 'working' ? 'working' : 'gone')) return 'stale'
    if (now.wait && now.wait.detail.wait?.id !== wait?.id) return 'stale'
    if (state === 'waiting' && !now.wait && options.keepingWait) return 'stale'
    announce(hermes, chat, state, at, wait, now.wait?.check)
    return 'sent'
  }

  function notice(hermes: string, moment: Moment, turn?: string) {
    const tag = 'note' in moment ? moment.note.tag : moment.tag
    if (!tag?.startsWith(chatTag('')) || !watchers.get(hermes)?.selection) return hear(hermes, moment, turn)
    const watcher = watchers.get(hermes)
    return ordered<Delivery>(hermes, tag, async () => {
      const now = await fresh(hermes, tag)
      if (moment.kind === 'note') {
        if (stopped || watchers.get(hermes) !== watcher || watcher?.hermes !== hermesById(hermes)) return 'stale'
        // Let a retry already settling this answer number its end first.
        if (!now && options.keepingWait?.(hermes, tag.slice(chatTag('').length))) return 'retry'
        if (now?.turn.state === 'gone' && !now.wait && hear(hermes, moment, turn) === 'sent') return 'sent'
        // A later turn owns the card. A closed question may still be
        // on it if that turn began between settlement and this read.
        if (now?.turn.state === 'working') {
          for (const a of liveActivities()) {
            if (a.hermes === hermes && a.tag === tag && a.asking) sendActivity(a, { state: 'working', hermes })
          }
        }
        const note = { ...moment.note }
        const rev = revision(hermes, tag)
        if (rev) noteRevisions.set(note, rev)
        tell(note, hermes)
        return now ? 'sent' : 'retryEnd'
      }
      if (!now) return 'retry'
      if (moment.kind === 'ask') {
        if (now.turn.state !== 'asking' || JSON.stringify(now.turn.ask) !== JSON.stringify(moment.ask)) return 'stale'
      } else if (moment.kind === 'answered') {
        if (now.turn.ask?.key === moment.decision) return 'stale'
        if (now.turn.state !== 'working') moment = { ...moment, going: false }
      } else if (now.turn.state !== 'gone') return 'stale'
      return hear(hermes, moment, turn)
    })
  }

  // A good poll is a chance to deliver what each remembered address is
  // still owed. Choose again even for a withdrawal. Never replay the body
  // of a failed attempt over the answer to a newer question.
  function observed(hermes: string, current: Parameters<NonNullable<WatchDeps['observed']>>[0], announced?: ReadonlySet<string>) {
    settle()
    const tags = new Set<string>()
    for (const key of changes.keys()) if (key.startsWith(hermes + '\n')) tags.add(key.slice(hermes.length + 1))
    for (const a of liveActivities()) {
      if (a.hermes !== hermes || (!a.restored && !a.owed && !a.waiting)) continue
      tags.add(a.tag)
    }
    for (const r of stored.routes ?? []) if (r.closing && r.hermes === hermes) tags.add(r.tag)
    for (const key of waits.keys()) if (key.startsWith(hermes + '\n')) tags.add(key.slice(hermes.length + 1))
    for (const tag of tags) {
      const chat = tag.slice(chatTag('').length)
      if (current.has(chat) && !current.get(chat)) continue
      void ordered(hermes, tag, async () => {
        const now = await fresh(hermes, tag)
        if (!now) return
        // An explicit unsubscribe outlives a refused push, even over a
        // restart. Only a new registration can undo it.
        for (const r of stored.routes ?? []) {
          if (r.closing && r.hermes === hermes && r.tag === tag) withdraw(closing(r))
        }
        const change = changes.get(hermes + '\n' + tag)
        if (change && changed(hermes, chat, now, change) === 'sent') return
        if (announced?.has(chat)) return
        const { turn, wait } = now
        const prior = waits.get(hermes + '\n' + tag)
        if (prior && !wait && !options.keepingWait?.(hermes, chat)) {
          // A cancellation could have reached us during a failed read.
          if (turn.state === 'gone') announce(hermes, chat, 'gone', undefined, prior.detail.wait)
          else takeOver(hermes, tag, turn.state === 'working')
        }
        let rev: number | undefined
        for (const a of liveActivities()) {
          if (a.hermes !== hermes || a.tag !== tag || (!a.restored && !a.owed) || activityQueues.has(a.address)) continue
          if (wait) {
            if (!follows(a, wait.until) || wait.until * 1000 <= Date.now()) continue
            a.waiting = true
            a.waitId = wait.detail.wait?.id
            rev ??= revision(hermes, tag)
            sendActivity(a, { state: 'waiting', hermes, until: wait.until, detail: wait.detail, replay: true, retry: true, rev })
          } else if (turn.state === 'gone') {
            if (!options.keepingWait?.(hermes, chat)) {
              if (a.device) withdraw(a)
              else if (a.waiting && a.followed) sendActivity(a, { state: 'gone', hermes, retry: true })
              else a.restored = false
            }
          } else {
            const detail = turn.ask && { v: 1 as const, ask: turn.ask }
            rev ??= revision(hermes, tag)
            sendActivity(a, { state: turn.state, hermes, detail, replay: true, rev })
          }
        }
      })
    }
  }

  function closing(route: Route): Activity {
    return { ...route, address: addressOf(route), rich: true, controller: new AbortController(), since: Date.now(), expires: Date.now() }
  }

  function withdraw(activity: Activity) {
    if (!activity.device || !activity.hermes) return
    activity.rich = true
    sendActivity(activity, { state: 'gone', hermes: activity.hermes })
  }

  /** One watcher per Hermes while any device or Live Activity wants telling; a Hermes whose address or sign-in changed is watched afresh. */
  function reconcile() {
    if (stopped) return
    for (const [address, a] of activities) if (a.device && !devices().some((d) => d.id === a.device)) invalidate(address)
    const wanted = new Map<string, Hermes>()
    if (anyDevice() || liveActivities().length) {
      for (const target of knownTargets()) {
        const hermes = hermesById(target.id)
        if (hermes) wanted.set(target.id, hermes)
      }
    }
    const kept = stored.routes?.filter((r) => devices().some((d) => d.id === r.device))
    if (kept && kept.length !== stored.routes?.length) {
      stored.routes = kept
      save()
    }
    for (const [address, a] of activities) {
      if (!a.hermes || wanted.has(a.hermes) || !a.rich) continue
      const hermes = a.hermes
      void ordered(hermes, a.tag, async () => {
        if (activities.get(address) !== a || hermesById(hermes)) return
        invalidate(address)
        sendActivity(a, { state: 'gone', hermes })
      })
    }
    for (const [id, watcher] of watchers) {
      if (wanted.get(id) === watcher.hermes) continue
      watcher.stop()
      watchers.delete(id)
      for (const key of changes.keys()) if (key.startsWith(id + '\n')) changes.delete(key)
      for (const key of asks.keys()) if (key.startsWith(`${id}\n`)) asks.delete(key)
      if (stored.asked!.some((a) => a.key.startsWith(`${id}\n`))) {
        stored.asked = stored.asked!.filter((a) => !a.key.startsWith(`${id}\n`))
        save()
      }
      for (const key of held.keys()) if (key.startsWith(`${id}\n`)) held.delete(key)
    }
    for (const [id, hermes] of wanted) {
      if (watchers.has(id)) continue
      const watcher = watch(hermes, (moment, turn) => {
        if (!stopped && watchers.get(id)?.hermes === hermes) return notice(id, moment, turn)
        return 'stale'
      }, undefined, (rows, announced) => {
        if (!stopped && watchers.get(id)?.hermes === hermes) observed(id, rows, announced)
      })
      watchers.set(id, { hermes, ...watcher })
    }
  }

  for (const r of stored.routes ?? []) {
    if (r.closing || !devices().some((d) => d.id === r.device && d.knows === 2) || !r.hermes || !r.tag?.startsWith(chatTag(''))) continue
    const address = addressOf(r)
    activities.set(address, {
      ...r, address, rich: true, restored: true, controller: new AbortController(),
      since: Date.now(), expires: Date.now() + ACTIVITY_MS,
    })
  }

  const stopDrop = onDrop(() => queueMicrotask(reconcile))
  const sweep = setInterval(() => {
    settle()
    reconcile()
  }, SWEEP_MS)
  sweep.unref?.()
  reconcile()

  // ── Devices ───────────────────────────────────────────────────────────────

  /**
   * A device's subscription, in place of the one it renewed (`previous`, its endpoint) if it says. `phone`: the id Anywhere
   * knows it by. The agents it leaves out stay out while it doesn't say: a browser renews one with no page open, and an
   * iPhone where the app was installed again doesn't know of them.
   */
  function remember(subscription: Subscription, origin: string, { previous, phone, muted }: { previous?: string; phone?: string; muted?: Muted }) {
    const id = deviceId(subscription.endpoint)
    const replaced = previous ? deviceId(previous) : undefined
    const prior = devices()
    const known = prior.find((d) => d.id === id)
    const others = prior.filter((d) => d.id !== replaced).sort((a, b) => a.since - b.since)
    const device: Device = { id, ...subscription, origin, since: Date.now(), knows: known?.knows, phone: phone ?? known?.phone }
    const before = known ?? prior.find((d) => d.id === replaced || samePhone(d, device))
    stored.devices = signedUp(others, { ...device, muted: muted ?? before?.muted }).slice(-MAX_DEVICES)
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

  /** The agents a device leaves out from now on: all of them, each time. False when it isn't signed up. */
  function leaveOut(id: string, muted: Muted) {
    const device = devices().find((d) => d.id === id)
    if (device) device.muted = muted
    else if (id === NATIVE && native()) stored.nativeMuted = muted
    else return false
    save()
    return true
  }

  function forget(id: string) {
    if (id === NATIVE) stored.native = false
    else stored.devices = devices().filter((d) => d.id !== id)
    refusals.delete(id)
    unshown.delete(id)
    save()
    reconcile()
  }

  /** A phone forgotten in Settings › Devices, or that forgot this Murmur: what agents do is no longer for it. */
  function forgetPhone(phone: string) {
    for (const device of devices().filter((d) => d.phone === phone)) forget(device.id)
  }

  function current(hermes: string, tag: string, match?: { card?: string }): Promise<LiveSelection | undefined> {
    return ordered(hermes, tag, async () => {
      const now = await fresh(hermes, tag)
      if (!now) return
      const { turn, wait } = now
      const rev = revision(hermes, tag)
      if (!rev) return
      if (wait && turn.state === 'gone') return { state: 'waiting' as const, rev, until: wait.until, detail: wait.detail }
      const ask = turn.ask
      if (match && turn.state === 'asking' && turn.card) match.card = turn.card
      return { state: turn.state, rev, ...(ask && { q: questionTag(ask.key), detail: { v: 1 as const, ask } }) }
    })
  }

  // ── The API ───────────────────────────────────────────────────────────────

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
        if (seen.active) for (const [key, kept] of held) if (tabsFor(kept.note, kept.hermes).includes(seen)) held.delete(key)
      }
      settle()
      res.writeHead(204, { 'cache-control': 'no-store' }).end()
      return true
    }

    if (path === '/murmur/notifications' && req.method === 'GET') {
      const { searchParams } = new URL(req.url ?? '/', 'http://x')
      const asked = searchParams.get('device')
      const phone = phoneId(searchParams.get('phone'))
      // One that signed up before it said which phone it is signs up once more, saying so.
      const known = asked === NATIVE ? native() : devices().some((d) => d.id === asked && (!phone || d.phone === phone))
      return reply(res, 200, { key: vapid().publicKey, known, native: Boolean(options.notify), ...(known && { muted: mutedOn(asked!) ?? {} }) })
    }

    if (path === '/murmur/notifications/devices' && req.method === 'POST') {
      const body = (await readJson(req, 32 * 1024).catch(() => ({}))) as { subscription?: unknown; previous?: unknown; phone?: unknown; muted?: unknown; native?: unknown }
      const muted = mutedOf(body.muted)
      if (body.native === true) {
        if (!options.notify) return reply(res, 404, { error: 'not_found' })
        stored.native = true
        if (muted) stored.nativeMuted = muted
        save()
        reconcile()
        return reply(res, 200, { device: NATIVE, muted: mutedOn(NATIVE) ?? {} })
      }
      const subscription = subscriptionOf(body.subscription)
      if (!subscription) return reply(res, 422, { error: 'That isn’t a push subscription.' })
      const origin = validOrigin(req.headers.origin) ?? validOrigin(`${secure(req) ? 'https' : 'http'}://${req.headers.host ?? ''}`)
      if (!origin) return reply(res, 422, { error: 'Say where this page is.' })
      const device = remember(subscription, origin, { previous: text(body.previous, 2048), phone: phoneId(body.phone), muted })
      return reply(res, 200, { device, muted: mutedOn(device) ?? {} })
    }

    if (path === '/murmur/notifications/shown' && req.method === 'POST') {
      const body = (await readJson(req, 4096).catch(() => ({}))) as { endpoint?: unknown; id?: unknown }
      const endpoint = text(body.endpoint, 2048)
      if (!endpoint) return reply(res, 422, { error: 'Say which device.' })
      const device = devices().find((d) => d.id === deviceId(endpoint))
      const missed = device ? catchUp(device.id, text(body.id, 64)) : []
      return reply(res, 200, { missed: missed.map((sent) => notificationFor(sent.note, sent.hermes, device!.origin, sent)) })
    }

    if (path === '/murmur/notifications/live' && req.method === 'POST') {
      const body = await readJson(req, 4096).catch(() => null) as Record<string, unknown> | null
      const tag = tagOf(body?.tag)
      const hermes = text(body?.hermes, 64)
      if (!tag?.startsWith(chatTag('')) || !hermes) return reply(res, 422, {})
      const match = {}
      const live = await current(hermes, tag, match)
      return reply(res, 200, { tag, hermes, live, ...match })
    }

    if (path === '/murmur/notifications/answers' && req.method === 'POST') {
      const body = (await readJson(req, 4096).catch(() => null)) as Record<string, unknown> | null
      const tag = tagOf(body?.tag)
      const key = text(body?.key, 1024)
      const choice = body?.choice
      const hermes = body?.hermes === undefined ? requestTarget(req)?.id : text(body.hermes, 64)
      if (!tag?.startsWith(chatTag('')) || !key || !hermes || (choice !== 'once' && choice !== 'deny'))
        return reply(res, 422, { result: 'stale' })
      const target = hermesById(hermes)
      if (!target) return reply(res, 200, { result: 'unreachable' })
      const lock = JSON.stringify([hermes, tag])
      const finish = async (result: string) => reply(res, 200, { result, live: await current(hermes, tag) })
      if (answering.has(lock)) return finish('stale')
      answering.add(lock)
      try {
        const chat = tag.slice(chatTag('').length)
        const watcher = watchers.get(hermes)
        const result = watcher?.hermes === target && watcher.answer
          ? await watcher.answer(chat, key, choice)
          : await answerOnce(target, chat, key, choice)
        return finish(result)
      } catch (error) {
        const reason = (error as { reason?: string } | null)?.reason
        const stale = reason && ['already_resolved', 'stale_generation', 'generation_mismatch', 'not_found'].includes(reason)
        return finish(stale ? 'stale' : 'unreachable')
      } finally {
        answering.delete(lock)
      }
    }

    if (path === '/murmur/notifications/activities' && (req.method === 'POST' || req.method === 'DELETE')) {
      const body = ((await readJson(req, 4096).catch(() => null)) ?? {}) as Record<string, unknown>
      const tag = tagOf(body.tag)
      const device = text(body.device, 64)
      const key = typeof body.key === 'string' ? Buffer.from(body.key, 'base64url') : undefined
      const numbered = body.knows === 2
      const rich = numbered && !!key
      const hermes = body.hermes === undefined && (device || numbered) ? requestTarget(req)?.id : text(body.hermes, 64)
      if ((body.hermes !== undefined && !hermes) || ((device || numbered) && !hermes)) return reply(res, 422, { error: 'hermes_gone' })
      if (body.device !== undefined && (!device || body.address !== undefined || !tag?.startsWith(chatTag('')) ||
        !devices().some((d) => d.id === device))) return reply(res, 422, { error: 'Say which device.' })
      const address = device ? deviceAddress(device, tag!, hermes) : pushAddress(body.address)
      if (!address) return reply(res, 422, { error: 'That isn’t a push address.' })
      if (req.method === 'DELETE') {
        const a = activities.get(address)
        const owed = stored.routes?.find((r) => addressOf(r) === address)
        const remove = async () => {
          if (activities.get(address) !== a) return
          invalidate(address)
          if (a) delivered(a, 'gone')
          if (owed) {
            owed.closing = true
            save()
            withdraw(a ?? closing(owed))
          } else if (a?.rich && a.last) withdraw(a)
          reconcile()
        }
        const route = a ?? owed
        if (route?.hermes) await ordered(route.hermes, route.tag, remove)
        else await remove()
      } else {
        if (!tag) return reply(res, 422, { error: 'Say which chat.' })
        if ((body.knows !== undefined && !Number.isSafeInteger(body.knows)) ||
          (body.key !== undefined && (key?.length !== 32 || key.toString('base64url') !== body.key)))
          return reply(res, 422, { error: 'invalid_key' })
        // The reply may come after the activity has been retired, or even
        // after a restart. Remember what this subscription can read.
        const phone = device && devices().find((d) => d.id === device)
        if (phone && body.knows === 2 && !phone.knows) {
          phone.knows = 2
          if (!save()) {
            delete phone.knows
            return reply(res, 503, { error: 'unreachable' })
          }
          for (const sent of unshown.get(phone.id)?.values() ?? []) sent.rev ??= noteRevisions.get(sent.note)
        }
        const activity = { address, tag, hermes, device, numbered, controller: new AbortController(), rich: rich || (!!device && body.knows === 2), key: rich ? key : undefined, since: Date.now(), expires: Date.now() + ACTIVITY_MS }
        if (hermes && tag.startsWith(chatTag('')) && (numbered || device)) {
          await ordered(hermes, tag, async () => {
            if (stopped || (phone && !devices().includes(phone))) return
            const replay = waits.has(hermes + '\n' + tag) || [...asks.values()].some((a) => a.hermes === hermes && a.note.tag === tag)
            if (!replay || (options.watch && !watchers.get(hermes)?.selection)) return track(activity)
            const now = await fresh(hermes, tag)
            if (!stopped && (!phone || devices().includes(phone))) track(activity, now ?? null)
          })
        } else track(activity)
      }
      return reply(res, 200, { ok: true })
    }

    const one = /^\/murmur\/notifications\/devices\/([A-Za-z0-9_-]{1,64})$/.exec(path)
    if (one && req.method === 'PUT') {
      const muted = mutedOf(((await readJson(req, 32 * 1024).catch(() => null)) as { muted?: unknown } | null)?.muted)
      if (!muted) return reply(res, 422, { error: 'Say which agents.' })
      return leaveOut(one[1], muted) ? reply(res, 200, { ok: true }) : reply(res, 404, { error: 'not_found' })
    }
    if (one && req.method === 'DELETE') {
      forget(one[1])
      return reply(res, 200, { ok: true })
    }
    return false
  }

  return {
    handle,
    current,
    forgetPhone,
    retry: Object.assign(retry, { keep: keepWait }),
    stop() {
      stopped = true
      stopDrop()
      clearInterval(sweep)
      for (const watcher of watchers.values()) watcher.stop()
      watchers.clear()
      for (const address of activities.keys()) invalidate(address)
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
function payloadFor(note: Note, hermes: string, origin: string, sent: { id: string; at: number; ask?: boolean; rev?: number; q?: string }) {
  return JSON.stringify({ notification: notificationFor(note, hermes, origin, sent) })
}

/** An agent by the name the page knows it by, which says whose it is with a second Hermes. Its Buddy is drawn from that. */
function asOnThePage(agent: LiveAgent, hermes: string): LiveAgent {
  const id = hermes === knownTargets()[0]?.id ? agent.id : `${hermes}~${agent.id}`
  return { ...agent, id, seed: id }
}

/**
 * A note as a notification: what a push carries, and what a device catching
 * up is handed. A question says so: caught up, it still buzzes, as it needs the person.
 */
function notificationFor(note: Note, hermes: string, origin: string, sent: { id: string; at: number; ask?: boolean; rev?: number; q?: string }) {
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
    data: { id: sent.id, agent: note.agent && asOnThePage(note.agent, hermes), href: sent.rev ? link.pathname + link.search : note.href, hermes, rev: sent.rev,
      kind: sent.ask ? 'ask' : 'reply', q: sent.q, ...(sent.ask && { ask: true }) },
  }
}

/** A state older than this is no longer news. */
const STATE_TTL = 300

/**
 * Tells one Live Activity its state, as a push is sent (sendPush, signed with
 * Murmur's key). The decision key stays inside the seal.
 * Never throws.
 */
export async function sendState(address: string, state: ActivityState, keys: VapidKeys, extra?: Omit<LiveContent, 'state'>, signal?: AbortSignal): Promise<PushResult> {
  try {
    if ((state === 'waiting') !== (extra?.until !== undefined) ||
        (state === 'waiting' && !Number.isSafeInteger(extra?.until)) ||
        extra?.sealed === '' || (state === 'gone' && extra?.sealed !== undefined)) return { status: 0, gone: false }
    const res = await fetch(address, {
      method: 'POST',
      redirect: 'error',
      headers: { authorization: vapidAuthorization(address, keys), 'content-type': 'application/json', ttl: String(STATE_TTL) },
      body: JSON.stringify({ state, sealed: extra?.sealed, until: extra?.until, rev: extra?.rev, q: extra?.q }),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15_000)]) : AbortSignal.timeout(15_000),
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

/** A phone Murmur no longer knows (anywhere.ts) isn't told anything more. */
export function forgetPhone(phone: string) {
  if (!notifications) startNotifications()
  notifications!.forgetPhone(phone)
}

/** A change to a question kept for later (ask-again.ts). */
function tell(hermes: string, chat: string, state: 'waiting' | 'working' | 'done' | 'gone',
  at: number | undefined, wait: NonNullable<LiveDetail['wait']>) {
  if (wait?.id) notifications?.retry(hermes, chat, state, at, wait)
}

export const tellRetry = Object.assign(tell, {
  keep: async (...args: Parameters<NonNullable<typeof notifications>['retry']['keep']>) => notifications?.retry.keep(...args) ?? 'retry' as const,
})

/** The same ordered read after either button on a wait. */
export function currentWork(hermes: string, chat: string) {
  return notifications?.current(hermes, chatTag(chat))
}
