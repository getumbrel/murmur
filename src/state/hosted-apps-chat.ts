// Connecting an app from a chat. Once the person agreed to apps through Nous,
// agents have Hermes's manage_connections (state/toolsets.ts), and one can start
// a connect itself ("connect my Slack", or after an app's tool said it isn't
// connected). Murmur's chats say they're from a desktop app, so Hermes then
// asks the app to show a card (connection.request) and holds the agent's turn
// until each app is connected or let go, or ten minutes pass. This keeps
// those cards for the chat screen, and answers them.
//
// A card is one operation. Its targets are apps through Nous (kind
// 'connector'), or MCP servers of the agent's own (kind 'mcp'): one to add,
// which Hermes runs as a program or reaches at its address, or one it has, to
// change, switch on or off, take away or sign in to. With no targets, it's a
// directory ("which apps?"), with the ones the agent suggests.
//
// Hermes owns every state, and touches none of an agent's servers before the
// person's yes. Frames can cross, so an older one (by seq) never moves a card
// back; what's answered here shows at once, until Hermes says so itself (`said`).
//
// Signing in to a server, Hermes would have the browser come back to the
// computer it runs on, which is seldom the person's. So it comes back through
// Murmur, as from the Apps sheet (state/apps.ts): one to add is signed in to
// first, and Hermes finds that done as it adds it; for one the agent has, Hermes
// makes a link that comes back here (from 1.1.2). Where it can't, or didn't know
// there's a sign-in, it's told not to wait, and Murmur signs in itself while the
// agent goes on.

import { create } from 'zustand'
import type { QueryClient } from '@tanstack/react-query'
import { gateway, rpc } from '@/hermes/gateway'
import { isMissingMethod } from '@/hermes/compat'
import type {
  ConnectionAnswer,
  ConnectionOperationStatus,
  ConnectionOperationTarget,
  ConnectionRequestPayload,
  ConnectionRespondResult,
  ConnectionTargetAction,
  ConnectionTargetEnvField,
  ConnectionTargetKind,
  ConnectionTargetLaunch,
  ConnectionTargetState,
  ConnectionUpdatePayload,
  ConnectorsConnectResult,
} from '@/hermes/vendor/gateway-contract.generated'
import { homeOf } from '@/hermes/instance'
import { appName } from '@/features/apps/marks'
import {
  cancelConnect,
  clearConnection,
  connectApp,
  connectionOver,
  friendlyError,
  returnHere,
  secureHere,
  showSignIn,
  signInBack,
  type Connection,
} from './apps'

/** What was answered here, until Hermes's own state says so. */
type Said =
  /** Yes: Hermes is at it. */
  | 'yes'
  /** Let go. */
  | 'no'
  /** Its sign-in is open in another tab. */
  | 'opened'
  /** The browser wouldn't open its sign-in: it takes another tap. */
  | 'blocked'
  /** Murmur signs in to it itself: how that goes is in useConnections. */
  | 'apart'

export type ChatConnectTarget = {
  /** Nous's slug for an app through Nous; for a server, what the agent calls it. */
  name: string
  kind: ConnectionTargetKind
  /** What a yes does. */
  action: ConnectionTargetAction
  state: ConnectionTargetState
  /** The agent has one by this name, and it would change. */
  update: boolean
  /** What a server runs, or where it is, with any secret in it hidden. Null when Hermes doesn't say. */
  launch: ConnectionTargetLaunch | null
  /** The keys that go with a yes. */
  keys: ConnectionTargetEnvField[]
  /** The sign-in, while there is one. */
  url: string | null
  /** Hermes's or the app's words about the last attempt: not for showing as they are. */
  detail: string
  /** It's in, but couldn't say what it offers. */
  silent: boolean
  said?: Said
  /** The sign-in that comes back to Murmur, made from Hermes's. */
  link?: string
  /** It didn't work, and only Murmur knows: why, in words for the person, or nothing. */
  trouble?: string
}

export type ChatConnect = {
  /** The chat's live id (the events' session_id). */
  sessionId: string
  opId: string
  /** The agent's tool call the card belongs under. */
  toolCallId: string | null
  seq: number
  /** When it got here (ms). */
  at: number
  /** Hermes stops waiting then (ms). */
  deadline: number
  settled: boolean
  /** A directory card: the apps the agent suggests (Nous's slugs). Null on a connect card. */
  suggested: string[] | null
  targets: ChatConnectTarget[]
}

const OVER = new Set<ConnectionTargetState>(['connected', 'skipped', 'not_connected'])
const BROKE = new Set<ConnectionTargetState>(['failed', 'expired'])

const targetFrom = (t: ConnectionOperationTarget, held?: ChatConnectTarget): ChatConnectTarget => {
  const same = held?.state === t.state
  // The link rides only some frames; keep it until a new attempt starts.
  const reissued = t.state === 'initiated' && !same
  // Hermes has answered what was said here. (A sign-in of Murmur's own goes on whatever Hermes does.)
  const answered = held?.said !== 'apart' && (OVER.has(t.state) || (BROKE.has(t.state) && held?.said !== 'no'))
  return {
    name: t.name,
    kind: t.kind,
    action: t.action,
    state: t.state,
    update: !!t.update,
    launch: t.launch ?? held?.launch ?? null,
    keys: t.required_env ?? held?.keys ?? [],
    url: t.connect_url ?? (reissued ? null : (held?.url ?? null)),
    detail: t.detail ?? '',
    silent: !!t.discovery_error,
    said: answered ? undefined : held?.said,
    link: same ? held?.link : undefined,
    trouble: same ? held?.trouble : undefined,
  }
}

/**
 * A card from Hermes's connection.request (or a resumed chat's pending_connection); null when it carries none.
 * `held`: the chat's card until now, whose answers it keeps when it's the same one.
 */
export function chatConnectFrom(
  payload: ConnectionRequestPayload | null | undefined,
  sessionId: string,
  held?: ChatConnect,
): ChatConnect | null {
  if (!payload?.op_id || !(payload.deadline_at > 0)) return null
  const before = held?.opId === payload.op_id ? held : undefined
  // (Frames since have moved it on.)
  if (before && before.seq > payload.seq) return { ...before, sessionId }
  const targets = payload.targets
    .filter((t) => t.name.trim())
    .map((t) => targetFrom(t, before?.targets.find((h) => h.name === t.name)))
  if (!targets.length && !payload.display) return null
  return {
    sessionId,
    opId: payload.op_id,
    toolCallId: payload.tool_call_id ?? null,
    seq: payload.seq,
    at: before?.at ?? Date.now(),
    deadline: payload.deadline_at * 1000,
    settled: false,
    suggested: payload.display ? [...payload.display.suggested] : null,
    targets,
  }
}

/** The card with one of Hermes's frames applied; the same card for another operation's frame or an older one. */
export function applyChatFrame(
  card: ChatConnect,
  frame: Pick<ConnectionOperationStatus, 'op_id' | 'seq' | 'deadline_at' | 'settled' | 'targets'>,
): ChatConnect {
  if (frame.op_id !== card.opId || frame.seq <= card.seq || card.settled) return card
  const live = new Map(frame.targets.map((t) => [t.name, t]))
  return {
    ...card,
    seq: frame.seq,
    deadline: frame.deadline_at * 1000,
    settled: frame.settled,
    targets: card.targets.map((t) => {
      const next = live.get(t.name)
      return next ? targetFrom(next, t) : t
    }),
  }
}

export type Stage =
  /** Yours to say yes to. */
  | 'ask'
  /** You did, and it's under way. */
  | 'starting'
  /** Yours to sign in to. */
  | 'sign-in'
  /** Its sign-in is open in another tab. */
  | 'opened'
  /** Its sign-in takes another tap. */
  | 'blocked'
  | 'failed'
  | 'done'
  /** Let go. */
  | 'gone'

/** Murmur's own sign-in, by its phase. */
const APART = { adding: 'starting', 'signing-in': 'opened', blocked: 'blocked', done: 'done', failed: 'failed' } as const

/** Where one is at. `own`: how Murmur's own sign-in to it is going, if it's at one. */
export function stageOf(t: ChatConnectTarget, own?: Pick<Connection, 'phase'>): Stage {
  if (t.said === 'no') return 'gone'
  if (t.said === 'apart' && own) return APART[own.phase]
  if (t.state === 'connected') return 'done'
  if (OVER.has(t.state)) return 'gone'
  if (t.trouble !== undefined) return 'failed'
  if (t.state === 'initiated' && t.url) return t.said === 'opened' || t.said === 'blocked' ? t.said : 'sign-in'
  if (t.said === 'yes') return 'starting'
  if (BROKE.has(t.state)) return asksWho(t) ? 'sign-in' : 'failed'
  // Its link is on its way.
  if (t.kind === 'connector' || (t.action === 'authorize' && !t.keys.length)) return 'sign-in'
  return t.state === 'pending' ? 'ask' : 'starting'
}

type Store = Record<string, ChatConnect>
export const useChatConnects = create<Store>(() => ({}))

/** The connect card open in a chat (by its live id), if any. */
export const useChatConnect = (sessionId: string | undefined) =>
  useChatConnects((all) => (sessionId ? all[sessionId] : undefined))

const put = (card: ChatConnect | null, sessionId: string) =>
  useChatConnects.setState((all) => {
    const copy = { ...all }
    if (card) copy[sessionId] = card
    else delete copy[sessionId]
    return copy
  }, true)

// (By its operation: a chat that's read again can have another live id.)
const cardOf = (opId: string) => Object.values(useChatConnects.getState()).find((c) => c.opId === opId)
const rowOf = (opId: string, name: string) => cardOf(opId)?.targets.find((t) => t.name === name)

/** What's said of some of a card's now, in place of what was. */
function note(opId: string, names: readonly string[], now: Pick<ChatConnectTarget, 'said' | 'link' | 'trouble'>) {
  const card = cardOf(opId)
  if (!card) return
  const said = { said: undefined, trouble: undefined, ...now }
  put({ ...card, targets: card.targets.map((t) => (names.includes(t.name) ? { ...t, ...said } : t)) }, card.sessionId)
}

/**
 * A resumed chat's open card (session.resume's pending_connection), with what was answered on it here. `was`: the
 * chat's live id until now. When Hermes waits on none, one that was up before the chat was asked for (`since`) has
 * ended unheard; only a sign-in of Murmur's own is still seen through.
 */
export function restoreChatConnect(
  sessionId: string,
  pending: ConnectionRequestPayload | null | undefined,
  { was = sessionId, since = Date.now() }: { was?: string; since?: number } = {},
) {
  const held = useChatConnects.getState()[was] ?? useChatConnects.getState()[sessionId]
  if (was !== sessionId) put(null, was)
  const ended = held && held.at <= since ? { ...held, settled: true } : held
  const card = chatConnectFrom(pending, sessionId, held) ?? (ended && { ...ended, sessionId })
  put(card && (!card.settled || card.targets.some((t) => t.said === 'apart')) ? card : null, sessionId)
}

let wired = false

/** Keeps chats' connect cards as Hermes sends them. Mount once; idempotent. */
export function wireChatConnects(qc: QueryClient) {
  if (wired) return
  wired = true
  gateway.onEvent((event) => {
    const sessionId = event.session_id
    if (!sessionId) return
    const held = useChatConnects.getState()[sessionId]
    if (event.type === 'connection.request') {
      const card = chatConnectFrom(event.payload as ConnectionRequestPayload, sessionId, held)
      if (card) put(card, sessionId)
      return
    }
    if (event.type !== 'connection.update') return
    const update = event.payload as ConnectionUpdatePayload | undefined
    if (update?.owner?.type !== 'session' || !held) return
    const next = applyChatFrame(held, update)
    if (next === held) return
    put(next, sessionId)
    // What's connected from a chat is in the Apps sheet too: there for every agent through Nous, and the agent's own otherwise.
    const joined = next.targets.find((t, i) => t.state === 'connected' && held.targets[i]?.state !== 'connected')
    const lists = joined?.kind === 'connector' ? ['hosted-accounts'] : joined ? ['apps', 'apps-health', 'mcp-reach'] : []
    for (const list of lists) void qc.invalidateQueries({ queryKey: [list] })
    // One that failed was let go, and the rest are over: there's nothing left to wait for.
    const open = next.targets.filter((t) => !OVER.has(t.state))
    if (!next.settled && open.length && open.every((t) => t.said === 'no')) void finishChatConnect(next.opId)
  })
}

// (The chat is named inside `owner`, where a call's Hermes isn't looked for: each says the chat's own.)
const ask = <T>(card: ChatConnect, method: string, params: Record<string, unknown>, timeoutMs?: number) =>
  rpc<T>(method, { owner: { type: 'session', session_id: card.sessionId }, ...params }, timeoutMs, homeOf(card.sessionId))
const respond = (card: ChatConnect, result: ConnectionAnswer, timeoutMs?: number) =>
  ask<ConnectionRespondResult>(card, 'connection.respond', { op_id: card.opId, result }, timeoutMs)

/** How long Hermes can be at a yes, which it answers once it's done: a program is fetched first. */
const AT_IT_MS = 10 * 60_000

/** One of a card's once it's so, or as it is after `ms`: Hermes's frames come apart from its answers. */
function rowOnce(opId: string, name: string, so: (t: ChatConnectTarget) => boolean, ms: number) {
  return new Promise<ChatConnectTarget | undefined>((resolve) => {
    const look = (late?: boolean) => {
      const row = rowOf(opId, name)
      if (row && !late && !so(row)) return
      clearTimeout(timer)
      stop()
      resolve(row)
    }
    const timer = setTimeout(() => look(true), ms)
    const stop = useChatConnects.subscribe(() => look())
    look()
  })
}

/** Whether there's a yes to say: never to adding one without what it would run, or where it is. */
export const canAllow = (t: ChatConnectTarget) => t.action !== 'install' || !!t.launch

/**
 * Says yes to one, with the keys it wants. Hermes does the rest, and the card says how that goes. False when
 * Hermes wasn't waiting for it any more.
 */
export async function allowChatConnect(opId: string, name: string, env?: Record<string, string>) {
  const card = cardOf(opId)
  const row = rowOf(opId, name)
  if (!card || card.settled || !row) return false
  // (Once, and only to what the card asks.)
  const stage = stageOf(row)
  if ((stage !== 'ask' && stage !== 'failed') || !canAllow(row)) return true
  note(opId, [name], { said: 'yes' })
  try {
    await respond(card, { targets: [{ name, status: 'approved', ...(env && { env }) }] }, AT_IT_MS)
  } catch (error) {
    return turnedDown(opId, name, error)
  }
  // It took the yes and did nothing with it, as it does for a server someone saved with a capital in its name.
  const now = await rowOnce(opId, name, (t) => t.said !== 'yes' || t.state !== row.state, 1500)
  if (now?.said === 'yes' && now.state === row.state) note(opId, [name], { trouble: '' })
  return true
}

/** An answer cut off on its way, rather than turned down. */
const cutOff = (error: unknown) => typeof (error as { code?: unknown } | null)?.code !== 'number'
/** Hermes's "no such operation": the card ended, and this page didn't hear. */
const UNKNOWN_OPERATION = 4004

/** A yes that didn't work. False when the card's over. Cut off, it's asked again, unless the chat says otherwise once it's read. */
function turnedDown(opId: string, name: string, error: unknown) {
  const card = cardOf(opId)
  if (card && (error as { code?: unknown } | null)?.code === UNKNOWN_OPERATION) {
    put(null, card.sessionId)
    return false
  }
  note(opId, [name], cutOff(error) ? {} : { trouble: '' })
  return true
}

/** Where a server is, when Hermes shows all of it. */
const addressOf = ({ launch }: ChatConnectTarget) => (launch?.kind === 'remote' && !launch.target.includes('***') ? launch.target : null)

/** One to add that's signed in to first. `asked`: what the agent's call was given, the only place that says it takes a sign-in. */
function signsInFirst(t: ChatConnectTarget, asked: unknown) {
  const servers = (asked as { connectors?: unknown } | undefined)?.connectors
  const given = Array.isArray(servers) ? servers.find((s) => String(s?.name).trim().toLowerCase() === t.name) : undefined
  return t.action === 'install' && !t.update && given?.auth === 'oauth' && !!addressOf(t)
}

/** The agent has it at another address, which only Hermes changes. */
const moves = (t: ChatConnectTarget) => !!t.launch?.previous_target

/** One that wanted to know who was asking: it may have a sign-in, which the agent didn't know. */
const asksWho = (t: ChatConnectTarget) =>
  t.action === 'install' && t.state === 'failed' && !t.keys.length && !moves(t) && !!addressOf(t) && /\b401\b|unauthori[sz]ed/i.test(t.detail)

/** Whether the way on is to sign in, rather than a yes. */
export const signsIn = (t: ChatConnectTarget, asked: unknown) =>
  t.kind === 'connector' ||
  t.said === 'apart' ||
  (t.action === 'authorize' && !t.keys.length) ||
  (t.state === 'initiated' && !!t.url) ||
  asksWho(t) ||
  signsInFirst(t, asked)

/** Signs in to one, in `tab` (opened in the tap), or shows the sign-in there is again. The card says how it goes. */
export async function signInFromChat(qc: QueryClient, agentId: string, opId: string, name: string, tab?: Window | null) {
  const card = cardOf(opId)
  const row = rowOf(opId, name)
  if (!card || !row) return tab?.close()
  const open = (link: string) => note(opId, [name], { said: showSignIn(link, tab) ? 'opened' : 'blocked', link })
  const shown = row.link ?? (row.kind === 'connector' && row.state === 'initiated' ? row.url : null)
  if (shown) return open(shown)
  const apart = (ready?: Promise<unknown>) => signInApart(qc, agentId, opId, row, tab, ready)
  // Hermes isn't waiting for it: this is another try at Murmur's own.
  if (OVER.has(row.state)) return void apart()
  if (row.action === 'install' && row.state !== 'initiated' && !asksWho(row)) {
    if (!(await apart())) return
    // Now Hermes adds it. (Once it has stopped waiting, the agent has it all the same: the card says so.)
    const now = rowOf(opId, name)
    if (cardOf(opId)?.settled || !now || OVER.has(now.state)) return
    clearConnection(agentId, name)
    await allowChatConnect(opId, name)
    // (It's saved the way the agent asked for it, which doesn't say that its next sign-in comes back here too.)
    const added = await rowOnce(opId, name, (t) => OVER.has(t.state) || BROKE.has(t.state), AT_IT_MS)
    if (added?.state === 'connected') await returnHere(agentId, name).catch(() => {})
    return
  }
  try {
    const link = row.kind === 'connector' ? await linkAgain(card, name) : await linkHere(agentId, card, row)
    if (link === AWAY && !moves(row)) return void apart(letGoFirst(agentId, card, name))
    // (It can have moved on by itself meanwhile.)
    if (!link) return tab?.close()
    // Any server can say where its sign-in is: only a web page is opened from here.
    if (!/^https?:\/\//i.test(link)) throw new Error(link)
    open(link)
  } catch (error) {
    tab?.close()
    const { message = '' } = error as Error
    if (turnedDown(opId, name, error)) note(opId, [name], { trouble: message === AWAY ? CANT_MOVE : friendlyError(appName(name), message, secureHere()) })
  }
}

/** A new link for an app through Nous whose last one failed or ran out, on the card's own operation. */
async function linkAgain(card: ChatConnect, name: string) {
  const again = await ask<ConnectorsConnectResult>(card, 'connectors.connect', { connectors: [name], reconnect: true })
  const now = cardOf(card.opId)
  if (now) put(applyChatFrame(now, again), now.sessionId)
  return rowOf(card.opId, name)?.url
}

/** In place of a sign-in that can't come back here. */
const AWAY = 'away'

/** What's wrong with one that's moved to another address it can't be signed in to at from here: trying again won't help. */
export const CANT_MOVE = 'It has to be added afresh. Remove it in Apps, then ask again.'

/**
 * The sign-in Hermes waits on for a server, made into one that comes back to Murmur (from 1.1.2). It goes by what's
 * saved of the server, so one that's new, or that the agent keeps elsewhere, can only come back to Hermes.
 */
async function linkHere(agentId: string, card: ChatConnect, row: ChatConnectTarget) {
  if (asksWho(row) || (row.action === 'install' && !row.update)) return AWAY
  if (BROKE.has(row.state)) {
    await respond(card, { targets: [{ name: row.name, status: 'approved' }] }, AT_IT_MS)
    await rowOnce(card.opId, row.name, (t) => t.state === 'initiated', 5000)
  }
  const here = await returnHere(agentId, row.name)
  try {
    const { connect_url: link } = await ask<{ connect_url?: string | null }>(card, 'connection.sign_in', { op_id: card.opId, name: row.name })
    return link && new URL(link).searchParams.get('redirect_uri') !== here ? AWAY : link
  } catch (error) {
    if (isMissingMethod(error)) return AWAY
    throw error
  }
}

/** Has Hermes not wait for one, before Murmur signs in to it itself: with both at it, Hermes would undo what Murmur did. */
async function letGoFirst(agentId: string, { opId }: ChatConnect, name: string) {
  const card = cardOf(opId)
  if (!card) return
  const trying = rowOf(opId, name)?.state === 'initiated'
  await respond(card, lettingGo(card, [name])).catch((error) => {
    if (cutOff(error)) throw error
  })
  if (trying) await signInBack(agentId, name)
}

/** Murmur signs in to one itself, as from the Apps sheet, once it's `ready`. Whether it got there. */
async function signInApart(qc: QueryClient, agentId: string, opId: string, row: ChatConnectTarget, tab?: Window | null, ready?: Promise<unknown>) {
  const server = { name: row.name, description: '', auth_type: 'oauth', required_env: [], url: addressOf(row) }
  void connectApp(qc, agentId, server, { name: appName(row.name), tab, added: row.action !== 'install' || row.update, ready })
  note(opId, [row.name], { said: 'apart' })
  return (await connectionOver(agentId, row.name))?.phase === 'done'
}

/** Letting these go. With nothing else there to answer, the agent carries on. */
function lettingGo(card: ChatConnect, names: readonly string[]): ConnectionAnswer {
  const open = card.targets.filter((t) => !OVER.has(t.state))
  return {
    // (One that failed is left at that: the agent hears why.)
    targets: open
      .filter((t) => names.includes(t.name) && (t.kind === 'connector' || !BROKE.has(t.state)))
      .map(({ name }) => ({ name, status: 'skipped' as const })),
    ...(open.every((t) => names.includes(t.name) || t.said === 'no') && { settled_by: 'continue' as const }),
  }
}

/** Lets some of a card's go ("Not now"). */
export async function skipChatConnect(qc: QueryClient, agentId: string, opId: string, names: readonly string[]) {
  const card = cardOf(opId)
  if (!card) return
  for (const t of card.targets) if (names.includes(t.name) && t.said === 'apart') void cancelConnect(qc, agentId, t.name)
  const result = lettingGo(card, names)
  note(opId, names, { said: 'no' })
  if (card.settled || (!result.targets?.length && !result.settled_by)) return
  await respond(card, result).catch((error) => cutOff(error) && note(opId, names, {}))
}

/** The person is done with a card (a directory card's Done): the agent carries on with what's connected. */
export async function finishChatConnect(opId: string) {
  const card = cardOf(opId)
  if (!card || card.settled) return
  await respond(card, { settled_by: 'continue' }).catch(() => {})
}

/**
 * The person wrote something instead of answering: a card holds the agent's turn, and what they wrote with it, so the
 * agent carries on. (One being added is seen through first.)
 */
export function talkPastConnect(sessionId = '') {
  const card = useChatConnects.getState()[sessionId]
  if (card && !card.targets.some((t) => stageOf(t) === 'starting')) void finishChatConnect(card.opId)
}

/** Forgets a card, once it's over and seen. */
export function clearChatConnect(agentId: string, opId: string) {
  const card = cardOf(opId)
  if (!card) return
  for (const t of card.targets) if (t.said === 'apart') clearConnection(agentId, t.name)
  put(null, card.sessionId)
}
