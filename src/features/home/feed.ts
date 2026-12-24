import { useCallback, useEffect, useState } from 'react'
import { replaceEqualDeep, skipToken, useQueries, useQueryClient } from '@tanstack/react-query'
import { agentIdOn } from '@/hermes/instance'
import { MAIN_CHAT, toSummary, useAgents, type Agent } from '@/state/agents'
import { deletedChats } from '@/state/kept'
import { saidQuery, type Known } from '@/state/said'
import { activityFor, compareSettled, placeAt, useRestPositions, useChatActivities, type ChatActivity } from '@/state/status'
import { fetchRoutineRuns, routineRunsKey, type RoutineRun, type RoutineNews } from '@/state/routines'
import { useRowsShown } from '@/state/whats-new'
import { withRoutines, useGone, type AgentChat } from '@/features/agent-page/chats'
import { type Stored } from '@/features/agent-page/pages'
import { useGroupRows, type GroupChatRow, type GroupRow } from './groups'
import { rowKey, useSameRows } from './keep-same'
import { byDay, DAY_NAMES } from './days'

import { useWindows, type Part } from './windows'
export { frontier } from './windows'

type Findings = { runs: RoutineRun[]; news: RoutineNews[] }
type Direct = AgentChat & { agent: string; filing: boolean }
type Room = GroupChatRow & { group: string; hues: number[]; members: string[]; name: string }
export type Entry = Direct | Room

const at = (row: Stored) => (row.last_active ?? row.started_at ?? 0) * 1000

export function directChats(parts: Part[], agents: Agent[], findings = new Map<string, Findings>()) {
  const chats = new Map<string, Direct>()
  const owners = new Map(agents.map(a => [a.id, a]))
  for (const { server, page } of parts) for (const row of page.sessions) {
    if (!row.profile || !row.message_count || row.archived || row.source === 'bot_room') continue
    const agent = agentIdOn(server, row.profile)
    if (row.hidden && owners.get(agent)?.mainChatId !== row.id) continue
    const key = rowKey({ agent, id: row.id })
    if (!owners.has(agent) || chats.has(key) || deletedChats(agent)?.has(row.id)) continue
    chats.set(key, { ...toSummary(row), agent, at: at(row), pinned: row.pinned, filing: row.pinned != null })
  }
  // The roster knows the hidden main chat. If Hermes listed it too,
  // keep its pin and the newer time, under the same name as on its own page.
  for (const agent of agents) {
    const main = agent.mainChatId
    if (!main || deletedChats(agent.id)?.has(main)) continue
    const key = rowKey({ agent: agent.id, id: main })
    const listed = chats.get(key)
    const time = Math.max(agent.mainChatAt ?? 0, listed?.at ?? 0)
    if (!time) continue
    chats.set(key, {
      id: main, agent: agent.id, title: MAIN_CHAT, preview: '', main: true, source: '', messageCount: 1,
      at: time, startedAt: time, pinned: listed?.pinned ?? agent.mainChatPinned, filing: false,
    })
  }
  if (findings.size) {
    const byOwner = new Map<string, Direct[]>()
    for (const chat of chats.values()) {
      const list = byOwner.get(chat.agent) ?? []
      list.push(chat)
      byOwner.set(chat.agent, list)
    }
    for (const [agent, { runs, news }] of findings) {
      if (!owners.has(agent)) continue
      for (const chat of withRoutines(byOwner.get(agent) ?? [], runs, news)) {
        const key = rowKey({ agent, id: chat.id })
        if (!deletedChats(agent)?.has(chat.id)) chats.set(key, { filing: false, ...chat, agent })
      }
    }
  }
  return [...chats.values()]
}

const compareRows = (a: Entry, b: Entry) => compareSettled(a, b) || rowKey(a).localeCompare(rowKey(b))

export function mergeFeed(
  direct: Direct[], groups: GroupRow[], cutoff: number, gone: ReadonlySet<string>,
  activity: Readonly<Record<string, ChatActivity>>, agents: Agent[] = [],
  heads = new Map<string, Stored | undefined>(),
): Entry[] {
  const rows: Entry[] = []
  for (const group of groups) for (const chat of group.chats) {
    if (chat.at < cutoff) continue
    rows.push({ ...chat, group: group.id, title: chat.title || group.name, name: group.name,
      hues: group.memberHues, members: group.memberIds })
  }
  const newest = new Map<string, Direct>()
  const now = Date.now()
  const seen = new Set<string>()
  for (const chat of direct) {
    const key = rowKey(chat)
    if (seen.has(key)) continue
    seen.add(key)
    if (gone.has(key) || deletedChats(chat.agent)?.has(chat.id)) continue
    const busy = activityFor(activity, chat.agent, chat.id)
    const at = placeAt(key, chat.at, busy, now)
    const row = { ...chat, at, busy }
    const prior = newest.get(chat.agent)
    if (!chat.result && (!prior || compareRows(row, prior) < 0)) newest.set(chat.agent, row)
    if (chat.pinned || busy === 'waiting' || at >= cutoff) rows.push(row)
  }
  // A combined page can have only an extra pin for a quieter agent. Its
  // newer conversation still owns the dot, even before it's in view.
  for (const { id: agent, lastChat } of agents) {
    const candidate = newest.get(agent)
    if (!candidate || !cutoff || candidate.busy === 'waiting') continue
    const first = heads.get(agent)
    const last = first ? { id: first.id, at: at(first) } : lastChat?.routine ? undefined : lastChat
    if (!last) {
      // Keep the pin visible while its own list confirms the dot.
      if (heads.has(agent) && candidate.pinned && candidate.at < cutoff) newest.delete(agent)
      continue
    }
    const key = rowKey({ agent, id: last.id })
    if (seen.has(key) || gone.has(key) || deletedChats(agent)?.has(last.id)) continue
    const busy = activityFor(activity, agent, last.id)
    if (placeAt(key, last.at, busy, now) > candidate.at) newest.delete(agent)
  }
  for (const row of newest.values()) row.latest = true
  rows.sort(compareRows)
  return rows
}

/** Keep the newest conversation for unread marks before moving pins to their own shelf. */
export function shelves(rows: Entry[], today: number) {
  const pins: Entry[] = []
  const rest: Entry[] = []
  for (const row of rows) {
    if ('agent' in row && row.pinned) pins.push(row)
    else rest.push(row)
  }
  const days = byDay(rest, today).map(({ day, items }) => ({ label: DAY_NAMES[day], items }))
  if (pins.length) days.unshift({ label: 'Pinned', items: pins })
  return days
}

const kept = (agent: string) => ['chats', agent, 'home'] as const

export function useFeed() {
  const qc = useQueryClient()
  const { data: agents = [] } = useAgents()
  const { parts, heads, answered, denied, cutoff, failed, paging } = useWindows(agents)
  const saved = useQueries({ queries: agents.map(a => ({
    queryKey: kept(a.id), queryFn: skipToken, select: (rows: Direct[]) => rows,
  })) })
  const allowed = agents.filter(a => !denied.has(a.id))
  // Run results need more than a list row. Only agents with runs need
  // to read the routines and their findings.
  const runs = useQueries({ queries: allowed.map(a => ({
    queryKey: routineRunsKey(a.id), queryFn: ({ signal }: { signal: AbortSignal }) => fetchRoutineRuns(a.id, signal), staleTime: 15_000,
  })) })
  const withRuns = allowed.filter((_, i) => runs[i].data?.length)
  const [findings, setFindings] = useState(new Map<string, Findings>())
  const report = useCallback((id: string, value?: Findings) => {
    setFindings(before => {
      if (replaceEqualDeep(before.get(id), value) === before.get(id)) return before
      const next = new Map(before)
      if (value) next.set(id, value)
      else next.delete(id)
      return next
    })
  }, [])
  // A reply on another device can reach the row before the next roster.
  // Observe only the main chat's time from the lines already being read.
  const times = useQueries({ queries: allowed.map(agent => ({
    ...saidQuery(agent.id), enabled: false,
    select: (answer: Known) => agent.mainChatId ? answer.said[agent.mainChatId]?.at : undefined,
  })) })
  const savedByAgent = new Map(agents.map((a, i) => [a.id, saved[i].data]))
  const current = allowed.map((a, i) => {
    if (!a.mainChatId) return a
    const mainChatAt = Math.max(times[i].data ?? 0, a.mainChatAt ?? 0)
    const mainChatPinned = a.mainChatPinned ?? savedByAgent.get(a.id)?.find(c => c.id === a.mainChatId)?.pinned
    return { ...a, mainChatAt, mainChatPinned }
  })
  const direct = useSameRows(directChats(parts, current, findings))!
  const missing = allowed.flatMap(a => answered.has(a.id) ? [] : savedByAgent.get(a.id) ?? [])
  // Save each answer independently. An unreachable server leaves its
  // own last good copy intact without holding up another server.
  useEffect(() => {
    const byAgent = new Map<string, Direct[]>()
    for (const id of answered.keys()) byAgent.set(id, [])
    for (const row of direct) byAgent.get(row.agent)?.push(row)
    for (const [id, rows] of byAgent) {
      const previous = qc.getQueryData<Direct[]>(kept(id))
      if (replaceEqualDeep(previous, rows) !== previous) qc.setQueryData(kept(id), rows)
    }
  }, [direct, answered, qc])
  const groups = useGroupRows()
  const gone = useGone(s => s.ids)
  const activity = useChatActivities()
  const data = useSameRows(mergeFeed([...direct, ...missing], groups, cutoff, gone, activity, current, heads))!
  useRestPositions(data)
  const shown = new Map([...answered.keys()].map((id): [string, Direct[]] => [id, []]))
  for (const row of data) if ('agent' in row) shown.get(row.agent)?.push(row)
  useRowsShown([...shown].map(([id, rows]) => [id, rows, answered.get(id)!]))
  const pending = !data.length && !parts.length && paging.busy
  return { agents, data, pending, failed, paging, withRuns, report }
}
