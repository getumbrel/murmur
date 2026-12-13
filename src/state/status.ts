// What each agent is doing right now, for the roster's orbs and activity lines.
//
// Chats open in Murmur report through the chat store. Chats running elsewhere
// (Hermes Desktop, the CLI, another tab) are picked up from Hermes's list of
// live sessions, which knows their stored id but not their agent, so owners
// are looked up from each agent's chat list once.

import { useLayoutEffect, useMemo } from 'react'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { gateway, rpc } from '@/hermes/gateway'
import { besideReply, clearUnread, useChats, type Chat } from '@/state/chats'
import { secretAskText } from '@shared/notes.ts'
import type { OrbState } from '@/ui/orb'
import { hermesOf } from '@/hermes/instance'
import { everyHermes } from '@/hermes/kept'
import { listEveryProfile } from '@/hermes/compat'
import { useAwayOn } from '@/state/reach'
import { useConnection } from '@/hermes/gateway'
import { useRestarting } from '@/hermes/restarts'
import { isUnread, sharedLook, useSeen } from '@/state/seen'
import { agentRemoved, deletedChats, serverGeneration, stillOn } from '@/state/kept'

type Remote = { status: 'working' | 'waiting'; title: string }

type Store = {
  /** Busy chats in other apps, by stored id. */
  remote: Record<string, Remote>
  /** Stored chat id → agent id. */
  owners: Record<string, string>
  /** Agents that just finished a reply, so their orb can smile for a moment. */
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

type LiveRow = { session_key: string; status: string; title: string }

let lookedUpAt = 0

async function lookUpOwners() {
  if (Date.now() - lookedUpAt < 15_000) return
  lookedUpAt = Date.now()
  // Every Hermes's agents, by id: each chat's owner is the agent it's listed under.
  const profiles = await listEveryProfile()
  const owners: Record<string, string> = {}
  await Promise.all(
    profiles.map(async (p) => {
      const res = await rpc<{ sessions: { id: string }[] }>('session.list', { profile: p.name, limit: 40, include_hidden: true }).catch(
        () => ({ sessions: [] }),
      )
      for (const s of res.sessions) owners[s.id] = p.name
    }),
  )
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

async function refreshRemote() {
  // Each Hermes that's connected says what's mid-turn on it; one that's away has nothing to say.
  const asked = everyHermes().filter((hermes) => gateway.stateOf(hermes) === 'open')
  try {
    const lists = await Promise.all(
      asked.map((hermes) =>
        rpc<{ sessions: LiveRow[] }>('session.active_list', {}, undefined, hermes).then(
          (r) => r.sessions,
          (error) => {
            // One Hermes: its failure is the answer, as it always was.
            if (asked.length === 1) throw error
            return [] as LiveRow[]
          },
        ),
      ),
    )
    const remote: Record<string, Remote> = {}
    for (const row of lists.flat()) {
      if (row.status === 'working' || row.status === 'waiting' || row.status === 'starting') {
        remote[row.session_key] = { status: row.status === 'waiting' ? 'waiting' : 'working', title: row.title }
      }
    }
    const { remote: before, owners } = useStatus.getState()
    for (const id of Object.keys(before)) if (!remote[id] && owners[id]) markFinished(owners[id])
    // While something's mid-turn this is asked every three seconds, and nearly every answer is the last one
    // again. It's kept as it was then: a new one, however alike, would have every row that reads it render.
    if (!sameRemote(before, remote)) useStatus.setState({ remote })
    if (Object.keys(remote).some((id) => !owners[id])) await lookUpOwners()
    schedulePoll(Object.keys(remote).length > 0)
  } finally {
    // Whatever it said: nothing more will be known by waiting. (Not when there was nobody to ask yet.)
    if (asked.length && !useStatus.getState().heard) useStatus.setState({ heard: true })
  }
}

let pollTimer: ReturnType<typeof setTimeout> | undefined

/** Poll briefly while something elsewhere is busy; otherwise rarely. */
function schedulePoll(busy: boolean) {
  clearTimeout(pollTimer)
  pollTimer = setTimeout(refresh, busy ? 3_000 : 20_000)
}

function refresh() {
  if (document.visibilityState !== 'visible') return schedulePoll(false)
  void refreshActivity()
}

let asking: Promise<void> | undefined

/**
 * Asks Hermes which chats are mid-turn in other apps; calls while one is out
 * share its answer. Chat lists wait for this before they take in a change
 * (state/sync.ts), so a chat that has just started working never moves first.
 */
export function refreshActivity(): Promise<void> {
  asking ??= refreshRemote()
    .catch(() => schedulePoll(false))
    .finally(() => (asking = undefined))
  return asking
}

// ── Wiring ──────────────────────────────────────────────────────────────────

let wired = false

/** Starts on first use; idempotent. */
export function wireStatus() {
  if (wired) return
  wired = true
  let debounce: ReturnType<typeof setTimeout> | undefined
  gateway.onEvent((ev) => {
    if (ev.type !== 'sessions.changed') return
    clearTimeout(debounce)
    debounce = setTimeout(refresh, 500)
  })
  gateway.onState((state) => state === 'open' && refresh())
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && refresh())

  // A Murmur chat that goes from busy to idle has just finished; one that
  // starts waiting has just asked something.
  let prev = useChats.getState().chats
  useChats.subscribe(({ chats }) => {
    for (const chat of Object.values(chats)) {
      const before = prev[chat.id]
      if (!before || before === chat) continue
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
  state: OrbState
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
export function chatsOf(chats: Record<string, Chat>, profile: string) {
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
      return { state: state as OrbState, activity: best.status === 'error' ? undefined : activityOf(best), chatId: best.id }
    }),
  )
  const remote = useStatus(
    useShallow((s) => {
      // Of the chats going elsewhere, one that's waiting speaks for the agent before one that's at work.
      const elsewhere = Object.keys(s.remote).filter((key) => s.owners[key] === agentId && !useChats.getState().chats[key]?.runtimeId)
      const id = elsewhere.find((key) => s.remote[key].status === 'waiting') ?? elsewhere[0]
      return { id, status: id ? s.remote[id].status : undefined, finished: !!s.finished[agentId] }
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
  return Object.keys(remote).filter((id) => remote[id].status === 'waiting' && owners[id] && !local[id])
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
    ...remote.map((chatId) => ({ chatId, agentId: owners[chatId], text: WAITING })),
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

/** Chats mid-turn right now, here or in another app, by stored id. */
export function useChatActivities(): Readonly<Record<string, ChatActivity>> {
  wireStatus()
  const local = useChats(useShallow((s) => localActivities(s.chats)))
  const remote = useStatus(useShallow((s) => Object.fromEntries(Object.entries(s.remote).map(([id, r]) => [id, r.status]))))
  return useMemo(() => mergeActivities(local, remote), [local, remote])
}

/** What one chat is doing right now, as useChatActivities has it. */
export function useChatActivity(chatId: string | undefined): ChatActivity | undefined {
  wireStatus()
  const local = useChats((s) => {
    const chat = chatId ? s.chats[chatId] : undefined
    return chat ? localActivities({ [chat.id]: chat })[chat.id] : undefined
  })
  const remote = useStatus((s) => (chatId ? s.remote[chatId]?.status : undefined))
  return local === 'idle' ? undefined : (local ?? remote)
}

/**
 * What the chats on this page are doing; one attached here and at rest says so too. A turn
 * Hermes started elsewhere counts from its start, before this page shows it.
 */
export function localActivities(chats: Record<string, Pick<Chat, 'id' | 'status' | 'runtimeId' | 'starting'>>) {
  const out: Record<string, ChatActivity | 'idle'> = {}
  for (const c of Object.values(chats)) {
    if (c.status === 'waiting') out[c.id] = 'waiting'
    else if (BUSY.has(c.status) || c.starting) out[c.id] = 'working'
    else if (c.runtimeId) out[c.id] = 'idle'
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
 * or (`rested: false`) when first seen, if that was mid-turn. One that has
 * waited on the person keeps when that began (`since`), and where it rested
 * before (`before`).
 */
const settled = new Map<string, { at: number; rested: boolean; since?: number; waiting?: boolean; before?: number }>()

/** What one chat is doing right now, outside a component (as useChatActivity has it). */
function activityNow(chatId: string): ChatActivity | undefined {
  const chat = useChats.getState().chats[chatId]
  const local = chat ? localActivities({ [chat.id]: chat })[chat.id] : undefined
  return local === 'idle' ? undefined : (local ?? useStatus.getState().remote[chatId]?.status)
}

/**
 * Where a list should place something that last moved `at`: there, unless
 * it's mid-turn, when it stays where it was before the turn began (or where
 * it was first seen, if that was mid-turn). Keys are chat ids, or anything
 * else that's held the same way.
 *
 * A chat that's waiting on the person is the exception: its place is now,
 * first in its list, for as long as it waits. Hermes moves a waiting chat's
 * time on every minute, so its own time would put it somewhere else with
 * every look. Several waiting keep the order they began to wait in, newest
 * first. Answered, it's held there until its reply lands.
 */
export function settledAt(key: string, at: number, busy: boolean, now = Date.now()) {
  const was = settled.get(key)
  if (busy && activityNow(key) === 'waiting') {
    const since = was?.waiting ? was.since! : now
    settled.set(key, { at: now, rested: false, since, waiting: true, before: was?.rested ? was.at : was?.before })
    return now
  }
  if (!busy || !was) settled.set(key, { at, rested: !busy })
  else if (was.waiting) settled.set(key, { ...was, waiting: false })
  return busy && was ? was.at : at
}

type Place = { id: string; at: number; busy?: ChatActivity }

/** Read the last committed place. A render that never lands can't move a row. */
export function placeAt(id: string, at: number, busy?: ChatActivity, now = Date.now()) {
  if (busy === 'waiting') return now
  return busy ? settled.get(id)?.at ?? at : at
}

export function useRestPositions(rows?: readonly Place[]) {
  useLayoutEffect(() => {
    if (!rows) return
    const now = Date.now()
    for (const row of rows) settledAt(row.id, row.at, !!row.busy, now)
  }, [rows])
}

/** Newer questions first, ahead of every other chat, even when the clocks disagree. */
export function compareSettled(a: Place, b: Place) {
  if (a.busy !== 'waiting') return b.busy === 'waiting' ? 1 : b.at - a.at
  if (b.busy !== 'waiting') return -1
  const since = (id: string) => settled.get(id)?.since ?? Infinity
  return since(b.id) - since(a.id) || (b.id > a.id ? 1 : b.id < a.id ? -1 : 0)
}

/** When a chat last came to rest, as far as this page saw. */
const restedAt = (chatId: string | undefined) => {
  const was = chatId ? settled.get(chatId) : undefined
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
 */
export function useChatUnread(chatId: string | undefined, at: number | undefined, profile?: string) {
  const busy = !!useChatActivity(chatId)
  return useSeen((s) => isUnread(s, chatId, busy ? restedAt(chatId) : at, profile))
}

/** How many of these chats moved since you last looked (mid-turn, before the turn began). */
export function useUnreadCount(chats: { id: string; at: number; agent: string }[]) {
  const busy = useChatActivities()
  return useSeen((s) => chats.filter(({ id, at, agent }) =>
    isUnread(s, id, busy[id] ? restedAt(id) : at, agent)).length)
}
