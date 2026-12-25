// The live connections to Hermes: one JSON-RPC socket (/api/ws) per Hermes,
// the same protocol Hermes Desktop speaks. Hermes's own client handles
// requests, heartbeats and lossless replay; this module owns dialing and
// redialing each, and sends every call to the Hermes it's for (route.ts).
//
// `gateway` is all of them as one: its listeners hear every Hermes, and each
// event and request says which it came from (`hermes`).
//
// Each connection's first frame says where that Hermes keeps its chats: in its
// gateway, or in the dashboard. To the first kind, calls and events go through
// the gateway's translation (shared/chat-wire.ts, which says who's which);
// nothing past this module tells them apart.

import { create } from 'zustand'
import {
  JsonRpcGatewayClient,
  type ConnectionState,
  type GatewayEvent as WireEvent,
  type GatewayEventName,
} from './vendor/json-rpc-gateway'
import type { ServerRequest as WireRequest } from './vendor/json-rpc-channel'
import { GatewayTransportError } from './vendor/gateway-failure'
import { decideLivenessForceClose, LIVENESS_REPROBE_DELAY_MS, probeGatewayLiveness } from './vendor/gateway-liveness-policy'
import { chatModelOf, gatewayWire, READY_WAIT_MS, type ChatModel, type GatewayWire, type Prompt } from '@shared/chat-wire.ts'
import { HermesError, SESSION_CHECK } from './rest'
import { browserServers, firstHermes, HERMES_GONE, HERMES_PARAM, hermesIds, noteHome, onHermesIds } from './instance'
import { endRestart, isRestarting, noteOpened, onRestarts, readRestarts } from './restarts'
import { noteAnswer, routeCall } from './route'

/** An event from Hermes, and which Hermes. */
export type GatewayEvent<K extends GatewayEventName = GatewayEventName> = WireEvent<K> & { hermes?: string | null }
/** A question from Hermes (an approval, a login), and which Hermes. */
export type ServerRequest = WireRequest & { hermes?: string | null }
export type { ConnectionState }

type Link = {
  /** Null only before the server has named any Hermes (a first visit in development). */
  hermes: string | null
  client: JsonRpcGatewayClient
  attempt: number
  timer: ReturnType<typeof setTimeout> | undefined
  /** Counting down to "away" while the socket is down. */
  awayTimer: ReturnType<typeof setTimeout> | undefined
  /** Being asked whether it still leads anywhere (check). */
  checking?: Promise<void>
  /** Photos and files on their way up it (PIECES). */
  pieces: number
  /** Being dialed (and redialed): not before the app starts, nor for a Hermes it's left or can't use. */
  live: boolean
  /** Where this Hermes keeps its chats, as its last connection said. */
  model?: ChatModel
  /** This connection has said it (its first frame is in): calls wait for that. */
  ready: boolean
  readyWaiters: (() => void)[]
  /** Runs while an open connection hasn't said where its chats are. */
  silence?: ReturnType<typeof setTimeout>
  /** The translation for a Hermes whose gateway keeps its chats. */
  wire?: GatewayWire
  /** Where the dashboard keeps the chats, the ones open on this connection (which they last as long as), by agent. */
  open: Map<string, string>
  /** A restart under way: whether the connection has gone since it was asked, and how long it has to (watchRestart). */
  restart?: { went: boolean; grace: ReturnType<typeof setTimeout> }
}

const key = (hermes: string | null) => hermes ?? ''
const NOT_CONNECTED = 'Not connected to Hermes'
const LOST = 'Lost connection to Hermes'
const links = new Map<string, Link>()

type EventHandler = (event: GatewayEvent) => void
type RequestHandler = (request: ServerRequest) => boolean | void
type StateHandler = (state: ConnectionState, hermes: string | null) => void
type ModelHandler = (model: ChatModel, hermes: string | null, was: ChatModel | undefined) => void

const eventHandlers = new Set<EventHandler>()
const requestHandlers = new Set<RequestHandler>()
const stateHandlers = new Set<StateHandler>()
const modelHandlers = new Set<ModelHandler>()

/** Hand a request to the app's handlers, each in turn, until one doesn't decline. */
function offer(req: ServerRequest) {
  for (const handler of [...requestHandlers]) if (handler(req) !== false) return true
  return false
}

/** One of the agent's questions on a gateway Hermes, as the request the app has always answered. */
function promptRequest(prompt: Prompt, hermes: string | null): ServerRequest {
  let answered = false
  return {
    id: prompt.id,
    method: prompt.method,
    params: prompt.params,
    hermes,
    replayed: prompt.replayed,
    respond: (result) => {
      if (answered) return true
      answered = true
      void prompt.respond(result).catch(() => {
        // Not taken (the socket dropped): a later answer, on the next connection, still can be.
        answered = false
      })
      return true
    },
    // Nothing to tell a gateway Hermes: a question no one answers waits, and times out there.
    fail: () => true,
  }
}

// ── How each is doing ───────────────────────────────────────────────────────

export type LinkState = {
  state: ConnectionState
  everOpened: boolean
  /** Not open for a moment now (blips don't count): its agents can't be reached. */
  away: boolean
}
const IDLE: LinkState = { state: 'idle', everOpened: false, away: false }

/** How long a socket may be down, with someone looking, before its Hermes counts as away: longer than a slow first dial, or a phone's redial as it wakes. */
const AWAY_AFTER_MS = 4000
const seen = () => document.visibilityState === 'visible'

const useLinks = create<Record<string, LinkState>>(() => ({}))

/**
 * How the socket to one Hermes is doing: the one an agent lives on
 * (`useConnection(hermesOf(agentId))`), or the first.
 */
export function useConnection(): LinkState
export function useConnection(hermes: string | null | undefined): LinkState
export function useConnection<T>(select: (s: LinkState) => T, hermes?: string | null): T
export function useConnection<T>(a?: ((s: LinkState) => T) | string | null, b?: string | null) {
  const select = typeof a === 'function' ? a : undefined
  const hermes = typeof a === 'function' ? b : a
  return useLinks((all) => {
    const link = all[key(hermes ?? firstHermes())] ?? IDLE
    return select ? select(link) : link
  })
}
useConnection.getState = (hermes?: string | null): LinkState => useLinks.getState()[key(hermes ?? firstHermes())] ?? IDLE

/** Every Hermes's socket, by Hermes. */
export const useConnections = () => useLinks()

/** Whether a Hermes is away: its socket has been down for a moment. */
export const useAway = (hermes: string | null | undefined) => useConnection((s) => s.away, hermes)

// ── Dialing ─────────────────────────────────────────────────────────────────

// A redial can beat the new list to this tab. Pin the upgrade itself to the
// address this tab knows, just as for a change sent over HTTP.
let addressOf: ((id: string) => { headers: Record<string, string> }) | undefined
function url(hermes: string | null) {
  const base = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/hermes/api/ws`
  if (!hermes) return base
  const address = addressOf?.(hermes).headers['x-murmur-address']
  if (addressOf && !address) return
  return `${base}?${HERMES_PARAM}=${hermes}${address ? '&murmur-address=' + address : ''}`
}

/** How many replies are under way on a Hermes, as the app has it (state/chats.ts). */
let working: (hermes: string | null) => number = () => 0
export const countWorking = (count: typeof working) => void (working = count)

function linkTo(hermes: string | null): Link {
  const had = links.get(key(hermes))
  if (had) return had
  const client = new JsonRpcGatewayClient({
    requestIdPrefix: 'm',
    closedErrorMessage: LOST,
    notConnectedErrorMessage: NOT_CONNECTED,
    // In the middle of a reply Hermes can be slow to answer for itself: a silence then isn't taken for the end at once.
    workingSessionCount: () => working(hermes),
  })
  const link: Link = { hermes, client, attempt: 0, timer: undefined, awayTimer: undefined, pieces: 0, live: false, ready: false, readyWaiters: [], open: new Map() }
  links.set(key(hermes), link)
  client.onEvent((event) => {
    if (event.type === 'gateway.ready') settleModel(link, chatModelOf(event.payload))
    heard(link, (link.model === 'gateway' && link.wire ? link.wire.event(event) : event) as GatewayEvent | null)
  })
  client.onRequest((request) => {
    const req = request as ServerRequest
    req.hermes = hermes
    noteHome((req.params as { session_id?: unknown } | undefined)?.session_id, hermes)
    return offer(req)
  })
  client.onState((state) => {
    // (The client itself announces that we answer approvals and questions.)
    const set = (change: Partial<LinkState>) =>
      useLinks.setState((all) => ({ [key(hermes)]: { ...(all[key(hermes)] ?? IDLE), ...change } }))
    // A new connection says again where the chats are; until it has, calls wait.
    clearTimeout(link.silence)
    link.silence = undefined
    if (state !== 'open') {
      link.ready = false
      link.wire?.dropped()
      link.open.clear()
    } else if (!link.ready) {
      // Every Hermes says it at once, or closes: one that does neither isn't waited on for good.
      link.silence = setTimeout(() => settleModel(link, link.model ?? 'legacy'), READY_WAIT_MS)
    }
    if (state !== 'open' && link.restart) link.restart.went = true
    if (state === 'open') {
      clearTimeout(link.awayTimer)
      link.awayTimer = undefined
      set({ state, everOpened: true, away: false })
    } else {
      // Just dropped: a restart Murmur's server knows of, maybe (one this page asked for is noted already).
      if (useLinks.getState()[key(hermes)]?.state === 'open' && state !== 'idle' && link.live && !isRestarting(hermes))
        void readRestarts()
      set({ state })
      if (state !== 'idle' && link.live && seen()) {
        link.awayTimer ??= setTimeout(() => {
          link.awayTimer = undefined
          if (client.connectionState !== 'open' && link.live && seen()) set({ away: true })
        }, AWAY_AFTER_MS)
      }
    }
    if (state === 'closed' || state === 'error') scheduleRedial(link)
    for (const handler of [...stateHandlers]) handler(state, hermes)
  })
  return link
}

/** An event from a Hermes, as Murmur reads it, to everything listening. */
function heard(link: Link, ev: GatewayEvent | null) {
  if (!ev) return
  ev.hermes = link.hermes
  noteHome(ev.session_id, link.hermes)
  noteAnswer(link.hermes, ev.payload)
  for (const handler of [...eventHandlers]) handler(ev)
}

/** What this connection's first frame said: where the chats are. A change (a restart into the other kind) is told. */
function settleModel(link: Link, model: ChatModel) {
  clearTimeout(link.silence)
  link.silence = undefined
  const was = link.model
  link.model = model
  if (model === 'gateway' && (!link.wire || was !== 'gateway')) {
    const wire: GatewayWire = gatewayWire(
      (method, params, timeoutMs) => {
        if (link.wire !== wire || links.get(key(link.hermes)) !== link) throw new GatewayTransportError('not_connected', NOT_CONNECTED)
        return link.client.request(method, params, timeoutMs)
      },
      {
        prompt: (prompt) => void offer(promptRequest(prompt, link.hermes)),
        event: (ev) => heard(link, ev as GatewayEvent),
        again: async (e) => {
          if (!cutOff(e)) return false
          await whenRestarted(link.hermes)
          await whenReady(link)
          return link.wire === wire
        },
      },
    )
    link.wire = wire
  }
  if (model === 'legacy') link.wire = undefined
  link.ready = true
  // Back, and talking: a restart from before now is over. (Not merely open: where Hermes keeps its
  // dashboard apart, the connection opens again at once and stays silent until Hermes is back.)
  noteOpened(link.hermes)
  for (const resolve of link.readyWaiters.splice(0)) resolve()
  if (was !== model) for (const handler of [...modelHandlers]) handler(model, link.hermes, was)
}

/** Until the connection has said where the chats are (a call waits across a redial for the next one to say it). */
function whenReady(link: Link): Promise<void> {
  if (link.ready) return Promise.resolve()
  return new Promise((resolve) => link.readyWaiters.push(resolve))
}

/** Where a Hermes keeps its chats, as its connection last said (undefined until one has). */
export const chatModel = (hermes: string | null = firstHermes()): ChatModel | undefined => links.get(key(hermes))?.model

/** The gateway translation for a Hermes that keeps its chats in its gateway, once its connection has said so. */
export async function wireOf(hermes: string | null = firstHermes()): Promise<GatewayWire | undefined> {
  const link = linkTo(hermes)
  await whenOpen(hermes)
  await whenReady(link)
  return link.model === 'gateway' ? link.wire : undefined
}

async function dial(link: Link) {
  if (!link.live) return
  clearTimeout(link.timer)
  link.timer = undefined
  try {
    const endpoint = url(link.hermes)
    if (!endpoint) return scheduleRedial(link)
    await link.client.connect(endpoint)
    link.attempt = 0
  } catch {
    if (link.hermes && addressOf && link.attempt === 0) window.dispatchEvent(new Event(HERMES_GONE))
    // A refused upgrade looks like any failure; after a few, ask whether we're still signed in.
    if (link.attempt >= 2) window.dispatchEvent(new Event(SESSION_CHECK))
    // That answer also brings the list as it is now: a Hermes that's been removed has nothing to dial.
    const listed = browserServers()
    if (link.hermes && listed.length && !listed.includes(link.hermes)) return void window.dispatchEvent(new Event(HERMES_GONE))
    scheduleRedial(link)
  }
}

function scheduleRedial(link: Link) {
  // A failed dial reports itself several ways ('error', then 'closed', then the
  // rejection); they're one failure, so only the first schedules a retry.
  if (link.timer || !link.live) return
  // 0.5s, 1s, 2s … with a little jitter so tabs don't stampede. Capped low
  // while someone's looking, so a Hermes that's back is noticed in seconds.
  const cap = seen() ? 4000 : 15_000
  const delay = Math.min(cap, 500 * 2 ** link.attempt++) * (0.85 + Math.random() * 0.3)
  link.timer = setTimeout(() => void dial(link), delay)
}

let started = false

/** Down and waiting to retry? Try now (the page came back, or Hermes answered). One Hermes, or all of them. */
export function redialNow(hermes?: string | null) {
  if (!started) return
  for (const link of links.values()) {
    if (hermes !== undefined && link.hermes !== hermes) continue
    if (!link.timer) continue
    link.attempt = 0
    void dial(link)
  }
}

/**
 * A socket can look open and lead nowhere: the phone slept, or is on another network by now, and nobody told it. Its
 * heartbeat takes up to a minute to find out. Asked as the page comes back, it's known in seconds, and dialed again.
 */
const check = (link: Link) => (link.checking ??= ask(link).finally(() => (link.checking = undefined)))

async function ask(link: Link) {
  const { client } = link
  if (client.connectionState !== 'open') return
  // Any answer would wait behind a photo on its way up. For a minute, as long as Hermes itself bears with one, it's left to
  // the heartbeat, which isn't as quick to give up. After more (the phone slept), it's asked like any other.
  if (link.pieces && client.silenceMs < 60_000) return client['channel'].startHeartbeat()
  // (One that drops while it's being asked is redialed as ever, and what's asked here says nothing of the next.)
  let same = true
  const off = client.onState((state) => void (same &&= state === 'open'))
  for (let failures = 1; same; failures++) {
    // "Never heard of it" is an answer too.
    const answered = await probeGatewayLiveness(client).then(() => true, (e: { code?: number }) => e.code === -32601)
    if (answered || !same) break
    if (decideLivenessForceClose({ workingSessionCount: working(link.hermes), consecutiveFailures: failures }).close) client.invalidate()
    else await new Promise((resolve) => setTimeout(resolve, LIVENESS_REPROBE_DELAY_MS))
  }
  off()
}

/** Whether something was cut off with its connection: Hermes may not have it. */
const cutOff = (e: unknown) =>
  e instanceof HermesError ? e.status === 0 : e instanceof GatewayTransportError && (e.kind === 'disconnected' || e.kind === 'not_connected')

/**
 * What isn't there until all of it is, such as a photo, a file or what was dictated: cut off with its connection (the
 * phone slept, or went from one network to another), it goes again over the next. Three goes in all.
 */
export async function untilThere<T>(hermes: string | null, send: () => Promise<T>): Promise<T> {
  for (let goes = 1; ; goes++) {
    try {
      return await send()
    } catch (e) {
      if (goes === 3 || !cutOff(e)) throw e
      await check(linkTo(hermes))
      await whenRestarted(hermes)
    }
  }
}

// Hermes the app has but can't use as they are (too old for Murmur, or their
// sign-in stopped working): not dialed, and away until that changes.
let benched = new Set<string>()

/** Which Hermes to leave undialed. */
export function setBenched(ids: Iterable<string>) {
  const next = new Set(ids)
  if (next.size === benched.size && [...next].every((id) => benched.has(id))) return
  benched = next
  syncGateways()
}

/** Dial every Hermes the app has and can use, and hang up on the rest. Call again when the list changes. */
export function syncGateways() {
  if (!started) return
  const ids = hermesIds()
  const wanted = new Set((ids.length ? ids : [null]).filter((id) => !id || !benched.has(id)).map(key))
  for (const [id, link] of [...links]) {
    if (wanted.has(id)) continue
    if (link.live) hangUp(link)
    // Still the app's, but not to be used: its agents stay, away. Gone from the app: nothing is kept.
    if (link.hermes && ids.includes(link.hermes)) {
      useLinks.setState((all) => ({ [id]: { ...(all[id] ?? IDLE), state: 'idle', away: true } }))
    } else {
      links.delete(id)
      useLinks.setState((all) => {
        const { [id]: _gone, ...rest } = all
        return rest
      }, true)
    }
  }
  for (const id of ids.length ? ids : [null]) {
    if (!wanted.has(key(id))) {
      if (!links.has(key(id))) useLinks.setState({ [key(id)]: { ...IDLE, away: true } })
      continue
    }
    const link = linkTo(id)
    if (link.live) continue
    link.live = true
    link.attempt = 0
    void dial(link)
  }
}

// One more Hermes, or one fewer: dialed, or hung up on, as the list changes.
onHermesIds(syncGateways)

export function startGateway(address?: typeof addressOf) {
  if (started) return
  addressOf = address
  started = true
  // Phones suspend sockets in the background; come back fast when visible.
  const wake = () => {
    if (!seen()) return
    redialNow()
    for (const link of links.values()) void check(link)
  }
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('focus', wake)
  window.addEventListener('online', wake)
  syncGateways()
}

/** The name stayed, but the connection and everything it knew about chats belong to the old address. */
export function replaceGateway(id: string) {
  const link = links.get(id)
  if (!link) return
  link.wire = undefined
  link.client.close()
  if (link.live) void dial(link)
}

function hangUp(link: Link) {
  link.live = false
  clearTimeout(link.timer)
  clearTimeout(link.awayTimer)
  link.timer = undefined
  link.awayTimer = undefined
  link.client.close()
}

/** Hang up for good: the app is starting over (the list of Hermes changed under it). */
export function stopGateway() {
  for (const link of links.values()) hangUp(link)
}

/**
 * A Hermes the app doesn't have: once the server has named them, the stand-in
 * for "the first" from before it had (instance.ts), or one that's been removed.
 * Its socket is never dialed.
 */
const unlisted = (hermes: string | null) => hermesIds().length > 0 && !hermesIds().includes(hermes ?? '')

/**
 * Resolves once the socket to a Hermes is open (immediately if it already is).
 * Fails for a Hermes the app doesn't have, or stops having while this waits:
 * no socket will open, and waiting would be for ever.
 */
export function whenOpen(hermes: string | null = firstHermes()): Promise<void> {
  if (unlisted(hermes)) return Promise.reject(new Error(NOT_CONNECTED))
  const link = linkTo(hermes)
  if (link.client.connectionState === 'open') return Promise.resolve()
  return new Promise((resolve, reject) => {
    const settle = (error?: Error) => {
      offState()
      offList()
      if (error) reject(error)
      else resolve()
    }
    const offState = link.client.onState((state) => state === 'open' && settle())
    const offList = onHermesIds(() => unlisted(hermes) && settle(new Error(NOT_CONNECTED)))
  })
}

/**
 * Open, and past any restart under way: one asked for (restarts.ts) takes the connection down a
 * second or two later, so until it's gone and back, a message sent would be cut off with it.
 */
export function whenRestarted(hermes: string | null = firstHermes()): Promise<void> {
  if (!isRestarting(hermes)) return whenOpen(hermes)
  linkTo(hermes)
  return new Promise<void>((resolve) => {
    const off = onRestarts(() => {
      if (isRestarting(hermes)) return
      off()
      resolve()
    })
  }).then(() => whenOpen(hermes))
}

/** How long a restart has to take the connection down before it's taken not to (Hermes 1.0: 1.3–2.1 s). */
export const RESTART_GRACE_MS = 8000

/**
 * A restart under way is over once the connection is back and talking (settleModel). One that
 * leaves it up and talking for `RESTART_GRACE_MS` left it be (Hermes refused, or restarted without
 * dropping this page): it isn't waited on, nor said to be happening.
 */
function watchRestart(link: Link) {
  if (!isRestarting(link.hermes)) {
    clearTimeout(link.restart?.grace)
    link.restart = undefined
    return
  }
  if (link.restart) return
  const restart = {
    went: false,
    grace: setTimeout(() => {
      if (!restart.went && link.ready && link.client.connectionState === 'open') endRestart(link.hermes)
    }, RESTART_GRACE_MS),
  }
  link.restart = restart
}
onRestarts(() => links.forEach(watchRestart))

/**
 * Every Hermes's socket as one: 'open' while any is, 'down' while none is and
 * one is being dialed, 'idle' while none is dialed yet. Murmur's server, or
 * the device's connection, is what's likelier away when they're all down.
 */
export function stateOfAll(): 'open' | 'down' | 'idle' {
  const live = [...links.values()].filter((link) => link.live).map((link) => link.client.connectionState)
  return live.includes('open') ? 'open' : live.some((state) => state !== 'idle') ? 'down' : 'idle'
}

/** Whether the socket to a Hermes is open right now: for what goes round every Hermes and shouldn't wait on one that's away. */
export const isOpen = (hermes: string | null) => linkTo(hermes).client.connectionState === 'open'

/** Whether the socket to a Hermes is open, or opens within `ms`: for what shouldn't wait on a Hermes that's away. */
export function openSoon(hermes: string | null, ms: number): Promise<boolean> {
  if (hermes && benched.has(hermes)) return Promise.resolve(false)
  if (linkTo(hermes).client.connectionState === 'open') return Promise.resolve(true)
  return Promise.race([whenOpen(hermes).then(() => true, () => false), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms))])
}

/** What goes up the socket in one piece, however big it is: whatever's asked after one waits until it's through. */
const PIECES = new Set(['image.attach_bytes', 'groups.attachment.upload'])

/**
 * A request that waits for the connection instead of failing while dialing.
 * It goes to the Hermes of the agent, chat or group it names (route.ts), or
 * to `on`, a Hermes's id (`hermesOf(agentId)` for an agent's).
 */
export async function rpc<T = Record<string, unknown>>(
  method: string,
  params: Record<string, unknown> = {},
  timeoutMs?: number,
  on?: string | null,
  valid?: () => boolean,
) {
  const to = routeCall(method, params, on)
  await whenOpen(to.hermes)
  const link = linkTo(to.hermes)
  await whenReady(link)
  // A removal waiting for a connection mustn't travel over its replacement.
  if (valid && !valid()) throw new Error(LOST)
  const wire = link.model === 'gateway' ? link.wire : undefined
  // Only a gateway accepts the submission id kept with a draft.
  const { submission_id, ...rest } = to.params
  const paramsForDashboard = method === 'prompt.submit' && submission_id ? rest : to.params
  const piece = PIECES.has(method) ? 1 : 0
  link.pieces += piece
  // Its heartbeat would wait behind it too, and take a slow connection for a dead one: it rests until that's through, or the
  // page has been away and the connection may have gone meanwhile (ask).
  if (piece) link.client['channel'].stopHeartbeat()
  try {
    const result = wire ? await wire.call<T>(method, to.params, timeoutMs, valid) : await link.client.request<T>(method, paramsForDashboard, timeoutMs)
    noteAnswer(to.hermes, result)
    if (!wire) noteOpen(link, method, to.params, result)
    return result
  } catch (e) {
    if (!piece || !(e instanceof GatewayTransportError) || e.kind !== 'no_reply') throw e
    // Out of time. Whether the connection leads nowhere or is only slow, what's left of it is in the way of everything after it.
    link.client.invalidate()
    throw new GatewayTransportError('disconnected', LOST)
  } finally {
    link.pieces -= piece
    if (piece && !link.pieces) link.client['channel'].startHeartbeat()
  }
}

/** Keeps which chats are open on an old-style connection, and whose. */
function noteOpen(link: Link, method: string, params: Record<string, unknown>, result: unknown) {
  const id = (result as { session_id?: unknown } | undefined)?.session_id
  if ((method === 'session.create' || method === 'session.resume') && typeof id === 'string')
    link.open.set(id, typeof params.profile === 'string' ? params.profile : 'default')
  if (method === 'session.close' && typeof params.session_id === 'string') link.open.delete(params.session_id)
}

/** The chats of an agent (by its name on that Hermes) open here, on a Hermes whose dashboard keeps them. */
export const openChats = (hermes: string | null, profile: string) =>
  [...linkTo(hermes).open].flatMap(([id, whose]) => (whose === profile ? [id] : []))

/** Every Hermes's socket as one. */
export const gateway = {
  /** Every event, from any Hermes (`event.hermes` says which). */
  onEvent(handler: EventHandler) {
    eventHandlers.add(handler)
    return () => void eventHandlers.delete(handler)
  },
  /** One kind of event, from any Hermes. */
  on<K extends GatewayEventName>(type: K, handler: (event: GatewayEvent<K>) => void) {
    const each: EventHandler = (event) => {
      if (event.type === type) handler(event as GatewayEvent<K>)
    }
    eventHandlers.add(each)
    return () => void eventHandlers.delete(each)
  },
  /** Hermes's questions (approvals, logins), from any Hermes. */
  onRequest(handler: RequestHandler) {
    requestHandlers.add(handler)
    return () => void requestHandlers.delete(handler)
  },
  /** Each Hermes's socket opening and closing. */
  onState(handler: StateHandler) {
    stateHandlers.add(handler)
    return () => void stateHandlers.delete(handler)
  },
  /** A Hermes saying where it keeps its chats: the first time, and whenever that changes (it restarted the other way). */
  onModel(handler: ModelHandler) {
    modelHandlers.add(handler)
    return () => void modelHandlers.delete(handler)
  },
  /** How the socket to one Hermes is doing right now (the first, unless named). */
  stateOf(hermes: string | null = firstHermes()): ConnectionState {
    return links.get(key(hermes))?.client.connectionState ?? 'idle'
  },
}
