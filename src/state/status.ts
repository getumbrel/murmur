// What each agent is doing right now, for the roster's Buddies and activity lines.
//
// Chats open in Murmur report through the chat store. Chats running elsewhere
// (Hermes Desktop, the CLI, another tab) are picked up from Hermes's list of
// live sessions. Older lists don't say whose chat it is, so we look it up.

import { useLayoutEffect, useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { changedProfiles, covered, type ActiveList } from '@shared/chat-wire.ts'
import { chatModel, gateway, rpc, type GatewayEvent } from '@/hermes/gateway'
import { besideReply, checkCards, clearUnread, useChats, type Chat } from '@/state/chats'
import { secretAskText } from '@shared/notes.ts'
import type { BuddyState } from '@/ui/buddy'
import { agentIdOn, firstHermes, hermesIds, hermesOf, onHermesIds, profileOf } from '@/hermes/instance'
import { rowKey } from '@/features/home/keep-same'
import { everyHermes } from '@/hermes/kept'
import { listEveryProfile } from '@/hermes/compat'
import { useAwayOn } from '@/state/reach'
import { useConnection } from '@/hermes/gateway'
import { useRestarting } from '@/hermes/restarts'
import { isUnread, sharedLook, useSeen, type SeenStore } from '@/state/seen'
import { agentRemoved, deletedChats, onForgetKeptFor, serverGeneration, stillOn } from '@/state/kept'

type Remote = { status: 'working' | 'waiting'; title: string }

type Store = {
  /** Busy chats in other apps, by server and stored id. */
  remote: Record<string, Remote>
  /** The same key → agent id, once known. */
  owners: Record<string, string>
  /** Agents that just finished a reply, so their Buddy can smile for a moment. */
  finished: Record<string, true>
  /** Hermes has been asked which chats are mid-turn, since this page loaded, and the asking is over. */
  heard: boolean
}

export const useStatus = create<Store>(() => ({ remote: {}, owners: {}, finished: {}, heard: false }))

const BUSY = new Set(['thinking', 'working', 'waiting'])
const DONE_MS = 2400

function markFinished(agentId: string) {
  useStatus.setState((s) => ({ finished: { ...s.finished, [agentId]: true } }))
  setTimeout(() => {
    useStatus.setState((s) => {
      const finished = { ...s.finished }
      delete finished[agentId]
      return { finished }
    })
  }, DONE_MS)
}

// ── Chats in other apps ─────────────────────────────────────────────────────

type LiveRow = { profile?: string; session_key: string; status: string; title: string }

let lookedUpAt = 0

async function lookUpOwners(servers: Set<Server>) {
  if (Date.now() - lookedUpAt < 15_000) return
  lookedUpAt = Date.now()
  // Every Hermes's agents, by id: each chat's owner is the agent it's listed under.
  const current = new Map(everyHermes().map(server => [server, stillOn(server)]))
  const profiles = await listEveryProfile()
  const lists = await Promise.all(
    profiles.map(async (p) => {
      const server = hermesOf(p.name)
      if (!servers.has(server) || !current.get(server)?.()) return
      const res = await rpc<{ sessions: { id: string }[] }>('session.list', { profile: p.name, limit: 40, include_hidden: true }).catch(
        () => ({ sessions: [] }),
      )
      return { server, owner: p.name, sessions: res.sessions }
    }),
  )
  const owners: Record<string, string> = {}
  for (const list of lists) {
    if (!list || !current.get(list.server)?.()) continue
    for (const s of list.sessions) owners[agentIdOn(list.server, s.id)] = list.owner
  }
  // Only when it names someone new: every list of chats listens to this, and would render again for nothing.
  const known = useStatus.getState().owners
  if (Object.keys(owners).some((id) => known[id] !== owners[id])) useStatus.setState({ owners: { ...known, ...owners } })
}

/** Whether two answers to "what's mid-turn?" say the same: the same chats, each doing the same under the same name. */
export const sameRemote = (a: Record<string, Remote>, b: Record<string, Remote>) => {
  const ids = Object.keys(a)
  return (
    ids.length === Object.keys(b).length &&
    ids.every((id) => b[id] && a[id].status === b[id].status && a[id].title === b[id].title)
  )
}

type Server = string | null
type Scope = Map<Server, Set<string> | undefined>

// Give an unanswered chat one more look. Losing track of it isn't a finish.
const missed = new WeakSet<Remote>()

function include(scope: Scope, server: Server, names?: Set<string>) {
  if (!scope.has(server) || !names) scope.set(server, names)
  else for (const name of names) scope.get(server)?.add(name)
}

async function refreshRemote(scope: Scope) {
  const open = everyHermes().filter(server => gateway.stateOf(server) === 'open')
  const asked = open.filter(server => scope.has(server))
  try {
    const lists = await Promise.all(asked.map(async server => {
      const valid = stillOn(server)
      const names = scope.get(server)
      const profiles = names && chatModel(server) === 'gateway' ? names : undefined
      const params = profiles ? { profiles: [...profiles] } : {}
      const list = await rpc<ActiveList<LiveRow>>('session.active_list', params, undefined, server)
        .catch(() => null)
      return { server, profiles, list: list && Array.isArray(list.sessions) ? list : { sessions: [], partial: true }, valid }
    }))
    const { remote: before, owners } = useStatus.getState()
    const remote = { ...before }
    const known = { ...owners }
    for (const key of Object.keys(before)) if (!open.includes(hermesOf(key))) delete remote[key]
    for (const { server, profiles, list, valid } of lists) {
      if (!valid()) continue
      const rows = profiles ? list.sessions.filter(row => row.profile && profiles.has(row.profile)) : list.sessions
      // Even a partial list can say a particular chat is idle.
      const reported = list.partial ? new Set(rows.map(row => agentIdOn(server, row.session_key))) : undefined
      for (const key of Object.keys(before)) {
        if (hermesOf(key) !== server) continue
        const profile = owners[key] && profileOf(owners[key])
        if (reported?.has(key) || covered(list, profiles, profile)) {
          missed.delete(before[key])
          delete remote[key]
        } else if (!profiles || profiles.has(profile)) {
          if (missed.has(before[key])) delete remote[key]
          else missed.add(before[key])
        }
      }
      for (const row of rows) {
        if (row.status !== 'working' && row.status !== 'waiting' && row.status !== 'starting') continue
        const key = agentIdOn(server, row.session_key)
        if (row.profile) known[key] = agentIdOn(server, row.profile)
        remote[key] = { status: row.status === 'waiting' ? 'waiting' : 'working', title: row.title }
      }
    }
    for (const id of Object.keys(before)) if (!remote[id] && owners[id] && !missed.has(before[id])) markFinished(owners[id])
    const moved = !sameRemote(before, remote)
    const named = Object.keys(remote).some(id => known[id] !== owners[id])
    if (moved || named) useStatus.setState({ ...(moved && { remote }), ...(named && { owners: known }) })
    // A card open here can be answered on another device. A chat that waits is waiting on one of them, at least.
    for (const { id, profile } of Object.values(useChats.getState().chats))
      void checkCards(id, remote[agentIdOn(hermesOf(profile), id)]?.status === 'waiting' ? 1 : 0)
    const unknown = new Set(Object.keys(remote).filter(id => !known[id]).map(hermesOf))
    if (unknown.size) await lookUpOwners(unknown)
    for (const { server, profiles, list, valid } of lists) if (!profiles && !list.partial && valid()) sure.add(server)
    const busy = chatActivities()
    for (const [key, place] of settled) if (!busy[key] && sure.has(place.server)) place.rested = true
  } finally {
    if (asked.length && !useStatus.getState().heard) useStatus.setState({ heard: true })
    schedulePoll()
  }
}

let pollTimer: ReturnType<typeof setTimeout> | undefined
let busyTimer: ReturnType<typeof setTimeout> | undefined

// A stream of changes mustn't keep pushing the next whole check into the future.
function schedulePoll() {
  pollTimer ??= setTimeout(() => {
    pollTimer = undefined
    refresh()
  }, 20_000)
  if (busyTimer || !Object.keys(useStatus.getState().remote).length) return
  busyTimer = setTimeout(() => {
    busyTimer = undefined
    if (document.visibilityState !== 'visible') return
    const { remote, owners } = useStatus.getState()
    const scope: Scope = new Map()
    for (const id of Object.keys(remote)) {
      const owner = owners[id]
      include(scope, hermesOf(id), owner ? new Set([profileOf(owner)]) : undefined)
    }
    if (scope.size) void check(scope)
  }, 3_000)
}

function refresh() {
  if (document.visibilityState !== 'visible') return schedulePoll()
  void refreshActivity()
}

// Changes that come while we're asking share one *next* check. The list
// waiting for a change must never take the answer that went out before it.
let tail = Promise.resolve()
let queued: { scope: Scope; done: Promise<void> } | undefined
function check(scope: Scope) {
  if (queued) {
    for (const [server, names] of scope) include(queued.scope, server, names)
    return queued.done
  }
  tail = tail.then(() => {
    queued = undefined
    return refreshRemote(scope)
  }).catch(schedulePoll)
  queued = { scope, done: tail }
  return tail
}

const checks = new WeakMap<GatewayEvent, Promise<void>>()

/** The lists, roster and status lights hear the same changes at different times. */
export function refreshActivity(change?: GatewayEvent | GatewayEvent[]): Promise<void> {
  if (!change) {
    clearTimeout(pollTimer)
    clearTimeout(busyTimer)
    pollTimer = busyTimer = undefined
    return check(new Map(everyHermes().map(server => [server, undefined])))
  }
  const changes = Array.isArray(change) ? change : [change]
  const scope: Scope = new Map()
  for (const ev of changes) {
    if (!checks.has(ev)) include(scope, ev.hermes ?? firstHermes(), changedProfiles(ev.payload))
  }
  if (scope.size) {
    const done = check(scope)
    for (const ev of changes) if (!checks.has(ev)) checks.set(ev, done)
  }
  return Promise.all(changes.map(ev => checks.get(ev))).then(() => {})
}

// ── Wiring ──────────────────────────────────────────────────────────────────

let wired = false

/** Starts on first use; idempotent. */
export function wireStatus() {
  if (wired) return
  wired = true
  let debounce: ReturnType<typeof setTimeout> | undefined
  let changes: GatewayEvent[] = []
  gateway.onEvent((ev) => {
    if (ev.type !== 'sessions.changed') return
    changes.push(ev)
    clearTimeout(debounce)
    debounce = setTimeout(() => {
      if (document.visibilityState === 'visible') void refreshActivity(changes)
      changes = []
    }, 400)
  })
  gateway.onState((state, hermes) => {
    if (state === 'open') refresh()
    else sure.delete(hermes)
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    sure.clear()
    refresh()
  })

  // A Murmur chat that goes from busy to idle has just finished; one that
  // starts waiting has just asked something.
  let prev = useChats.getState().chats
  useChats.subscribe(({ chats }) => {
    for (const chat of Object.values(chats)) {
      const before = prev[chat.id]
      if (!before || before === chat || before.profile !== chat.profile) continue
      if (BUSY.has(before.status) && chat.status === 'idle') {
        markFinished(chat.profile)
        tell({ kind: 'finished', chat })
      }
      if (chat.status === 'waiting' && before.status !== 'waiting') tell({ kind: 'needs-you', chat })
    }
    prev = chats
  })
  refresh()
}

/** Something worth telling the person about in a chat open in Murmur. */
export type ChatMoment = { kind: 'finished' | 'needs-you'; chat: Chat }

const listeners = new Set<(moment: ChatMoment) => void>()

function tell(moment: ChatMoment) {
  for (const fn of listeners) fn(moment)
}

/** Called when a chat's reply finishes or it starts waiting on the person. Returns the unsubscribe. */
export function onChatMoment(fn: (moment: ChatMoment) => void) {
  wireStatus()
  listeners.add(fn)
  return () => void listeners.delete(fn)
}

// ── Reading ─────────────────────────────────────────────────────────────────

export type AgentStatus = {
  state: BuddyState
  /** Present-tense words for what it's doing: "Searching the web". */
  activity?: string
  /** The chat it's busy in, if any. */
  chatId?: string
}

const RANK: Record<string, number> = { waiting: 4, working: 3, thinking: 3, error: 1 }

function activityOf(chat: Chat): string {
  if (chat.status === 'waiting') return 'Needs you'
  // (Not what's beside the reply: a side question, or a message for it, or for after it.)
  const last = chat.items.findLast((i) => !besideReply(i))
  if (last?.kind === 'tool' && last.status === 'running') return last.label
  if (last?.kind === 'assistant' && last.streaming) return 'Writing'
  return 'Thinking'
}

/**
 * The agent's chat that says most about it: waiting beats working beats error. A chat whose only
 * news is a message Hermes hasn't got (held while it's away or restarting) isn't working on it:
 * it rests, as the chat itself shows (screens/chat.tsx), and the island says why.
 */
export function busiest(chats: Record<string, Chat>, agentId: string, connected: boolean): Chat | undefined {
  let best: Chat | undefined
  for (const chat of Object.values(chats)) {
    if (chat.profile !== agentId || !RANK[chat.status]) continue
    if (!connected && (chat.status === 'thinking' || chat.status === 'working') && chat.items.some((i) => i.kind === 'user' && i.pending))
      continue
    if (!best || RANK[chat.status] > RANK[best.status]) best = chat
  }
  return best
}

// All Buddies receive the same store snapshot on a streamed update.
// Index it once, rather than walking every open conversation per Buddy.
const indexed = new WeakMap<Record<string, Chat>, Map<string, Record<string, Chat>>>()
function chatsOf(chats: Record<string, Chat>, profile: string) {
  let owners = indexed.get(chats)
  if (!owners) {
    owners = new Map()
    for (const chat of Object.values(chats)) {
      const owned = owners.get(chat.profile) ?? Object.create(null)
      owned[chat.id] = chat
      owners.set(chat.profile, owned)
    }
    indexed.set(chats, owners)
  }
  return owners.get(profile) ?? {}
}

/** The agent's state across all its chats: waiting beats working beats error. */
export function useAgentStatus(agentId: string): AgentStatus {
  wireStatus()
  const hermes = hermesOf(agentId)
  const away = useAwayOn(hermes)
  const restarting = useRestarting(hermes)
  const connected = useConnection((s) => s.state === 'open', hermes) && !restarting
  const local = useChats(
    useShallow((s) => {
      const best = busiest(chatsOf(s.chats, agentId), agentId, connected)
      if (!best) return { state: undefined, activity: undefined, chatId: undefined }
      const state = best.status === 'thinking' ? 'thinking' : best.status
      return { state: state as BuddyState, activity: best.status === 'error' ? undefined : activityOf(best), chatId: best.id }
    }),
  )
  const remote = useStatus(
    useShallow((s) => {
      // Of the chats going elsewhere, one that's waiting speaks for the agent before one that's at work.
      const here = chatsOf(useChats.getState().chats, agentId)
      const elsewhere = Object.keys(s.remote).filter(key => s.owners[key] === agentId && !here[profileOf(key)]?.runtimeId)
      const id = elsewhere.find(key => s.remote[key].status === 'waiting') ?? elsewhere[0]
      return { id: id && profileOf(id), status: id ? s.remote[id].status : undefined, finished: !!s.finished[agentId] }
    }),
  )
  // Nothing of it can be reached: asleep, whatever it was doing when the connection went.
  if (away) return { state: 'offline' }
  if (local.state === 'waiting' || remote.status === 'waiting') {
    return { state: 'waiting', activity: 'Needs you', chatId: local.state === 'waiting' ? local.chatId : remote.id }
  }
  if (local.state && local.state !== 'error') return local
  if (remote.status) return { state: 'working', activity: 'Working', chatId: remote.id }
  if (remote.finished) return { state: 'done' }
  if (local.state === 'error') return local
  return { state: 'idle' }
}

/**
 * Whether Hermes has said, since this page loaded, which chats are mid-turn. Until it has, a chat
 * that's waiting on an answer can't be told from one with something new: Hermes moves a waiting
 * chat's time on every minute, so it reads as unread. What a list would say about news waits for this.
 */
export function useActivityHeard() {
  wireStatus()
  return useStatus((s) => s.heard)
}

export type NeedsYou = { chatId: string; agentId: string; text: string }

/** What's said of a chat that's waiting when nothing more is known of what it asks. */
export const WAITING = 'Waiting for your answer'

/**
 * Of the chats Hermes's list says are waiting, the ones that still are: a chat attached to this page
 * speaks for itself, the moment it changes, and Hermes's polled list is a beat behind. One just
 * answered here is no longer waiting, whatever the list last said.
 */
export function waitingElsewhere(
  remote: Record<string, { status: ChatActivity }>,
  owners: Record<string, string>,
  local: Record<string, ChatActivity | 'idle'>,
) {
  return Object.keys(remote).filter(key => remote[key].status === 'waiting' && owners[key] &&
    !local[rowKey({ agent: owners[key], id: profileOf(key) })])
}

/** Chats waiting on the person: an approval or a question. */
export function useNeedsYou(): NeedsYou[] {
  wireStatus()
  const local = useChats(useShallow((s) => Object.values(s.chats).filter((c) => c.status === 'waiting').map((c) => c.id)))
  const here = useChats(useShallow((s) => localActivities(s.chats)))
  const remote = useStatus(useShallow((s) => waitingElsewhere(s.remote, s.owners, here)))
  const { chats } = useChats.getState()
  const { owners } = useStatus.getState()
  return [
    ...local.map((chatId) => {
      const chat = chats[chatId]
      const ask = chat.items.findLast(
        (i) => (i.kind === 'approval' || i.kind === 'clarify' || i.kind === 'secret') && i.status === 'pending',
      )
      const text =
        ask?.kind === 'approval'
          ? ask.title
          : ask?.kind === 'clarify'
            ? ask.questions[0]?.question
            : ask?.kind === 'secret'
              ? secretAskText(ask)
              : undefined
      return { chatId, agentId: chat.profile, text: text || WAITING }
    }),
    ...remote.map(key => ({ chatId: profileOf(key), agentId: owners[key], text: WAITING })),
  ]
}

/** Agents busy right now (here or elsewhere), so the roster can lift them up. */
export function useBusyAgents(): string[] {
  wireStatus()
  const local = useChats(useShallow((s) => Object.values(s.chats).flatMap((c) => (BUSY.has(c.status) ? [c.profile] : []))))
  const remote = useStatus(useShallow((s) => Object.keys(s.remote).flatMap((id) => (s.owners[id] ? [s.owners[id]] : []))))
  return [...new Set([...local, ...remote])]
}

// ── Mid-turn ────────────────────────────────────────────────────────────────
// Hermes stamps a chat's last activity with every step of a turn (your
// message, each tool call it stores, a heartbeat), not just when the agent
// speaks. So from the moment a chat is asked until its reply lands, lists
// hold it (and its agent) where they were, its title glows instead, and it
// isn't new to you yet. Then it moves, once.

/** A chat mid-turn: working on it, or waiting on you (an approval or a question). */
export type ChatActivity = 'working' | 'waiting'

/** When the agent is known, use the row's full identity. Until then,
 * an active list only names the server and the conversation on it. */
export function remoteActivities({ remote, owners }: Store, chats: Record<string, Chat>) {
  const out: Record<string, ChatActivity> = {}
  for (const [key, row] of Object.entries(remote)) {
    const id = profileOf(key)
    const here = chats[id]
    const agent = owners[key] ?? (here && hermesOf(here.profile) === hermesOf(key) ? here.profile : undefined)
    out[agent ? rowKey({ agent, id }) : key] = row.status
  }
  return out
}

export function activityFor<T extends ChatActivity | 'idle'>(activity: Readonly<Record<string, T>>, agent: string, id: string): T | undefined {
  return activity[rowKey({ agent, id })] ?? activity[agentIdOn(hermesOf(agent), id)]
}

/** The same as `useChatActivities`, as it is this moment. */
export function chatActivities() {
  const { chats } = useChats.getState()
  return mergeActivities(localActivities(chats), remoteActivities(useStatus.getState(), chats))
}

export function useChatActivities(): Readonly<Record<string, ChatActivity>> {
  wireStatus()
  const local = useChats(useShallow((s) => localActivities(s.chats)))
  const remote = useStatus(useShallow(s => remoteActivities(s, useChats.getState().chats)))
  return useMemo(() => mergeActivities(local, remote), [local, remote])
}

export function useChatActivity(chatId: string | undefined, agent: string | undefined): ChatActivity | undefined {
  wireStatus()
  const local = useChats((s) => {
    const chat = chatId ? s.chats[chatId] : undefined
    return chat && chat.profile === agent ? localActivity(chat) : undefined
  })
  const remote = useStatus((s) => {
    if (!agent || !chatId) return
    const key = agentIdOn(hermesOf(agent), chatId)
    if (!s.owners[key] || s.owners[key] === agent) return s.remote[key]?.status
  })
  return local === 'idle' ? undefined : (local ?? remote)
}

type Local = Pick<Chat, 'id' | 'profile' | 'status' | 'runtimeId' | 'starting'>

function localActivity(chat: Local) {
  if (chat.status === 'waiting') return 'waiting'
  if (BUSY.has(chat.status) || chat.starting) return 'working'
  if (chat.runtimeId) return 'idle'
}

/** A turn started elsewhere counts from its start, before this page shows it. */
export function localActivities(chats: Record<string, Local>) {
  const out: Record<string, ChatActivity | 'idle'> = {}
  for (const chat of Object.values(chats)) {
    const state = localActivity(chat)
    if (state) out[rowKey({ agent: chat.profile, id: chat.id })] = state
  }
  return out
}

/**
 * Hermes's list of chats mid-turn (polled, so a beat behind), with each chat
 * attached here speaking for itself, the moment it changes.
 */
export function mergeActivities(local: Record<string, ChatActivity | 'idle'>, remote: Record<string, ChatActivity>) {
  const out: Record<string, ChatActivity> = { ...remote }
  for (const [id, now] of Object.entries(local)) {
    if (now === 'idle') delete out[id]
    else out[id] = now
  }
  return out
}

/**
 * Where each chat, or agent, stands in its list: when it last came to rest,
 * or (`rested: false`) when first seen, if that was mid-turn, or may have
 * been (`sure`). It keeps where it rested before (`before`), and one that has
 * waited on the person, when that began (`since`).
 */
const settled = new Map<string, { server: string | null; at: number; rested: boolean; since?: number; waiting?: boolean; before?: number }>()

/**
 * The servers that have said who's mid-turn, and whose every change since is heard before a list shows it
 * (state/sync.ts). On a page just opened, back in sight or back on the line, a list can show that a chat
 * moved before anyone has said it's still at work, so it hasn't come to rest there until they have.
 */
const sure = new Set<Server>()

function forgetActivity(server: string) {
  lookedUpAt = 0
  for (const [key, place] of settled) if (place.server === server) settled.delete(key)
  // A server removed in another window has already left the list.
  const prefix = agentIdOn(server, '')
  const keep = <T>(rows: Record<string, T>) => Object.fromEntries(
    Object.entries(rows).filter(([key]) => prefix ? !key.startsWith(prefix) : hermesOf(key) !== server),
  )
  useStatus.setState(s => ({ owners: keep(s.owners), remote: keep(s.remote), finished: keep(s.finished) }))
}

onForgetKeptFor(forgetActivity)
let listed = hermesIds()
onHermesIds(() => {
  const next = hermesIds()
  for (const server of listed) if (!next.includes(server)) forgetActivity(server)
  listed = next
})

/**
 * Where a list should place something that last moved `at`: there, unless
 * it's mid-turn, when it stays where it was before the turn began (or where
 * it was first seen, if that was mid-turn). Each row has its own key.
 *
 * A chat that's waiting on the person is the exception: its place is now,
 * first in its list, for as long as it waits. Hermes moves a waiting chat's
 * time on every minute, so its own time would put it somewhere else with
 * every look. Several waiting keep the order they began to wait in, newest
 * first. Answered, it's held there until its reply lands.
 */
export function settledAt(key: string, at: number, busy: ChatActivity | undefined, now = Date.now(), server = firstHermes()) {
  const was = settled.get(key)
  const before = restedAt(key)
  if (busy === 'waiting') {
    const since = was?.waiting ? was.since! : now
    settled.set(key, { server, at: now, rested: false, since, waiting: true, before })
    return now
  }
  if (!busy || !was) settled.set(key, { server, at, rested: !busy && sure.has(server), before })
  else if (was.waiting) settled.set(key, { ...was, waiting: false })
  return busy && was ? was.at : at
}

type Place = { id: string; agent?: string; group?: string; server?: string | null; at: number; busy?: ChatActivity }

/** Read the last committed place. A render that never lands can't move a row. */
export function placeAt(id: string, at: number, busy?: ChatActivity, now = Date.now()) {
  if (busy === 'waiting') return now
  return busy ? settled.get(id)?.at ?? at : at
}

export function useRestPositions(rows?: readonly Place[]) {
  useLayoutEffect(() => {
    if (!rows) return
    const now = Date.now()
    for (const row of rows) {
      if (!row.group) settledAt(rowKey(row), row.at, row.busy, now, row.agent ? hermesOf(row.agent) : row.server)
    }
  }, [rows])
}

/** Newer questions first, ahead of every other chat, even when the clocks disagree. */
export function compareSettled(a: Place, b: Place) {
  if (a.busy !== 'waiting') return b.busy === 'waiting' ? 1 : b.at - a.at
  if (b.busy !== 'waiting') return -1
  const since = (id: string) => settled.get(id)?.since ?? Infinity
  return since(rowKey(b)) - since(rowKey(a)) || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)
}

/** When a chat last came to rest, as far as this page saw. */
export const restedAt = (key: string) => {
  const was = settled.get(key)
  return was?.rested ? was.at : was?.before
}

// ── Unread ──────────────────────────────────────────────────────────────────
// How far each chat has been read is in state/seen. Here: when this device
// tells Hermes, and what lists show as new while a chat is mid-turn.

/** A beat, so a burst of looks at a chat is told to Hermes once. */
const SHARE_MS = 1_200
const telling = new Map<string, ReturnType<typeof setTimeout>>()
/** How much each chat held when Hermes was last told it was read here. */
const told = new Map<string, number>()

/**
 * Tells Hermes you've read this chat, so it reads as read on every device
 * (and in Hermes Desktop). Not mid-turn, as what's still being said isn't
 * read yet: the chat is told once its reply is in.
 */
export function shareSeen(chatId: string, profile: string) {
  const server = hermesOf(profile)
  const valid = stillOn(server)
  const key = JSON.stringify([profile, chatId, serverGeneration(server)])
  clearTimeout(telling.get(key))
  telling.set(
    key,
    setTimeout(() => {
      telling.delete(key)
      if (!valid() || agentRemoved(profile) || deletedChats(profile)?.has(chatId)) return
      const open = useChats.getState().chats[chatId]
      const chat = open?.profile && open.profile !== profile ? undefined : open
      if (chat && BUSY.has(chat.status)) return
      const held = chat?.items.length ?? 0
      if (told.get(key) === held) return sharedLook(chatId, true, profile)
      told.set(key, held)
      clearUnread(chatId, profile).then(() => {
        if (valid()) sharedLook(chatId, false, profile)
      }, () => told.delete(key))
    }, SHARE_MS),
  )
}

/**
 * Did this chat move since you last looked? `at` is its last activity (ms).
 * Mid-turn, only what came before the turn counts: the rest isn't said yet.
 * `looked`: only if you had looked at it before.
 */
export function useChatUnread(chatId: string | undefined, at: number | undefined, profile?: string, looked?: boolean) {
  const busy = !!useChatActivity(chatId, profile)
  return useSeen((s) => isUnread(s, chatId, busy && chatId ? restedAt(rowKey({ agent: profile, id: chatId })) : at, profile, looked))
}

type Moved = { id: string; at: number; agent: string; looked?: boolean }

const unreadOf = (s: SeenStore, busy: Readonly<Record<string, ChatActivity>>, chats: readonly Moved[]) =>
  chats.filter(({ id, at, agent, looked }) =>
    isUnread(s, id, activityFor(busy, agent, id) ? restedAt(rowKey({ agent, id })) : at, agent, looked))

/** How many of these chats moved since you last looked (mid-turn, before the turn began). */
export function useUnreadCount(chats: readonly Moved[]) {
  const busy = useChatActivities()
  return useSeen((s) => unreadOf(s, busy, chats).length)
}

/** Whose they are. */
export function useUnreadAgents(chats: readonly Moved[]) {
  const busy = useChatActivities()
  return useSeen(useShallow((s) => [...new Set(unreadOf(s, busy, chats).map((c) => c.agent))]))
}
