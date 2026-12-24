// Every chat that's new to you, across agents: what the way back out of a
// chat counts, and what puts a dot on an agent. The roster only names each
// agent's newest chat, so two replies in two of its chats would read as one,
// and your own next message would hide them both. The rows an agent's list
// last showed say the rest, with whichever chats the roster has named since.
// Which of them you've read is in state/seen.

import { useEffect, useMemo, useRef } from 'react'
import { hashKey, useQueryClient, type Query } from '@tanstack/react-query'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { hermesOf } from '@/hermes/instance'
import type { AgentChat } from '@/features/agent-page/chats'
import { keepSame } from '@/features/home/keep-same'
import { agentsKey, sourceLabel, type Agent } from './agents'
import { deletedChats, onForgetKeptFor } from './kept'
import { useUnreadCount } from './status'

/** A chat that may be new: `looked` when only one you've looked at before can be. */
export type MaybeNew = { id: string; at: number; agent: string; looked?: boolean }

/**
 * Whether a row can be new to you: 'any' for an agent's newest chat and what its routines found, which
 * are news even if you never opened them, and 'looked' for its other chats, once you've been in them. One
 * you have in another app (Telegram, email) is read there.
 */
export function canBeNew(chat: Pick<AgentChat, 'result' | 'latest' | 'reported' | 'routine' | 'source'>) {
  if (chat.result || chat.latest || chat.reported) return 'any'
  return chat.routine || !sourceLabel(chat.source) ? 'looked' : undefined
}

/** As much of a row as says whether its chat is new. */
type Shown = Pick<AgentChat, 'id' | 'at' | 'result' | 'latest' | 'reported' | 'routine' | 'routineId' | 'source'>

// One that's waiting on you is listed at now, which isn't when it moved. (While it waits, what came
// before the turn is what counts: state/status.)
const shownOf = ({ id, at, busy, result, latest, reported, routine, routineId, source }: AgentChat): Shown =>
  ({ id, at: busy === 'waiting' ? 0 : at, result, latest, reported, routine, routineId, source })

/** Each agent's rows as a list last showed them on this visit, what its routines found among them. */
export const useShown = create<Record<string, readonly Shown[]>>(() => ({}))

/** What a list last showed of each agent, and when that came from Hermes. */
const looks = new Map<string, { rows: readonly Shown[]; at: number }>()

/** What the roster said of an agent's newest chat, and when it did. */
type Word = { chat: NonNullable<Agent['lastChat']>; at: number }

/** For each agent, the newest chat the roster last named, after those it named before that no list has taken in yet. */
const named = new Map<string, Word[]>()

/** A chat's line among its agent's. (A routine has one, whichever of its runs that shows.) */
const lineOf = (rows: readonly Shown[], { id, routineId }: Word['chat']) =>
  rows.find((row) => row.id === id || (routineId && row.result && row.routineId === routineId))

/**
 * Puts together what a list last showed of an agent and what the roster has said since. When it names
 * another of the agent's chats, the one it named before is as new to you as it was, so it stays among the
 * rows till a list that came later says more, or leaves it out, as it's gone then. (It may even be the
 * newer of the two: Hermes goes by which was asked last.)
 */
function tell(agent: string) {
  const look = looks.get(agent) ?? { rows: [], at: -1 }
  const words = named.get(agent) ?? []
  const since = words.slice(0, -1).filter(({ chat, at }) => look.at < at && (lineOf(look.rows, chat)?.at ?? 0) < chat.at)
  named.set(agent, [...since, ...words.slice(-1)])
  const rows = since.reduce((rows, { chat }) => {
    const { id, at, reported, routine, routineId } = chat
    const line = lineOf(rows, chat)
    return [...rows.filter((row) => row !== line), { source: '', routine, routineId, result: routine, ...line, id, at, reported }]
  }, look.rows)
  useShown.setState({ [agent]: rows })
}

/**
 * A list shows these rows of an agent, which came from Hermes `at`: unless later ones have been shown
 * since. (A list kept from before is shown at once, and until it's back knows no better.)
 */
export function showRows(agent: string, rows: readonly Shown[], at = Date.now()) {
  const look = looks.get(agent)
  if (look && at < look.at) return false
  if (look?.rows === rows && look.at === at) return true
  looks.set(agent, { rows, at })
  tell(agent)
  return true
}

/**
 * Tells the counts what a list shows of each agent, and when that came: when a row says something else,
 * and not whenever the rows are made again, since being told draws the lists again too. Each list goes by
 * what it last said itself, so two that show different rows of one agent don't keep correcting each other.
 */
export function useRowsShown(lists: Iterable<readonly [agent: string, rows: readonly AgentChat[], at: number]>) {
  const told = useRef(new Map<string, Shown[]>())
  useEffect(() => {
    for (const [agent, rows, at] of lists) {
      const was = told.current.get(agent)
      const now = keepSame(was, rows.map(shownOf))
      // (The same again says that nothing has moved up to then, unless another list has had its say since.)
      if (now === was && looks.get(agent)?.rows !== was) continue
      if (showRows(agent, now, at)) told.current.set(agent, now)
    }
  }, [lists])
}

/** The roster, as it came `at`, names each agent's newest chat. */
export function rosterNamed(agents: readonly Pick<Agent, 'id' | 'lastChat'>[], at = Date.now()) {
  for (const { id: agent, lastChat: chat } of agents) {
    const words = named.get(agent) ?? []
    const newest = words.at(-1)?.chat.id
    if (chat) named.set(agent, [...words.filter((word) => word.chat.id !== chat.id), { chat, at }])
    else named.delete(agent)
    if (newest && newest !== chat?.id) tell(agent)
  }
}

/**
 * Hears the roster before anything is drawn from it, so no count drops for a moment in between. And on a
 * page opened inside a chat, as a tapped note can open one, what Home showed on the last visit (with no time
 * of its own: state/kept.ts) is what's known of an agent's other chats till a list says more. Mount once.
 */
export function useNewestKept() {
  const qc = useQueryClient()
  useEffect(() => {
    const cache = qc.getQueryCache()
    const roster = hashKey(agentsKey)
    const hear = ({ queryHash, queryKey: [kind, agent, what], state: { data, dataUpdatedAt } }: Query) => {
      if (!data) return
      if (queryHash === roster) rosterNamed(data as Agent[], dataUpdatedAt)
      else if (kind === 'chats' && what === 'home' && !dataUpdatedAt) showRows(agent as string, (data as AgentChat[]).map(shownOf), 0)
    }
    cache.getAll().forEach(hear)
    return cache.subscribe(({ type, query }) => void (type === 'updated' && hear(query)))
  }, [qc])
}

onForgetKeptFor((server) => {
  for (const known of [named, looks]) for (const agent of known.keys()) if (hermesOf(agent) === server) known.delete(agent)
  useShown.setState((s) => Object.fromEntries(Object.entries(s).filter(([agent]) => hermesOf(agent) !== server)), true)
})

/** What an agent's rows and the roster together say could be new. */
export function maybeNew(agent: Pick<Agent, 'id' | 'lastChat'>, shown: readonly Shown[] = []): MaybeNew[] {
  const last = agent.lastChat
  const gone = deletedChats(agent.id)
  const out: MaybeNew[] = []
  for (const row of shown) {
    const can = canBeNew(row)
    if (!can || row.id === last?.id || gone?.has(row.id)) continue
    // A routine has one line. It has run again since these rows were shown.
    if (row.result && row.routineId && row.routineId === last?.routineId && last.at > row.at) continue
    out.push({ id: row.id, at: row.at, agent: agent.id, looked: can === 'looked' })
  }
  if (last) out.push({ id: last.id, at: Math.max(last.at, shown.find((r) => r.id === last.id)?.at ?? 0), agent: agent.id })
  return out
}

/** Every chat of these agents that could be new, for `useUnreadCount`. */
export function useMaybeNew(agents: readonly Agent[]) {
  const shown = useShown(useShallow((s) => agents.map((a) => s[a.id])))
  return useMemo(() => agents.flatMap((a, i) => maybeNew(a, shown[i])), [agents, shown])
}

/** Is anything of this agent's new to you, in whichever chat? */
export function useHasNew(agent: Agent) {
  const shown = useShown((s) => s[agent.id])
  return useUnreadCount(useMemo(() => maybeNew(agent, shown), [agent, shown])) > 0
}
