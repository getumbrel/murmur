import { useEffect } from 'react'
import { replaceEqualDeep, useQueries, useQueryClient } from '@tanstack/react-query'
import { agentIdOn } from '@/hermes/instance'
import { MAIN_CHAT, toSummary, useAgents, type Agent } from '@/state/agents'
import { deletedChats } from '@/state/kept'
import { settledAt, useChatActivities, type ChatActivity } from '@/state/status'
import { useGone, type AgentChat } from '@/features/agent-page/chats'
import { type Stored } from '@/features/agent-page/pages'
import { useGroupRows, type GroupChatRow, type GroupRow } from './groups'
import { rowKey, useSameRows } from './keep-same'

import { useWindows, type Part } from './windows'
export { frontier } from './windows'

type Direct = AgentChat & { agent: string; filing: boolean }
type Room = GroupChatRow & { group: string; hues: number[]; members: string[]; name: string }
export type Entry = Direct | Room

const at = (row: Stored) => (row.last_active ?? row.started_at ?? 0) * 1000

export function directChats(parts: Part[], agents: Agent[]) {
  const chats = new Map<string, Direct>()
  const owners = new Set(agents.map(a => a.id))
  for (const { server, page } of parts) for (const row of page.sessions) {
    if (!row.profile || !row.message_count || row.archived || row.hidden || row.source === 'bot_room') continue
    const agent = agentIdOn(server, row.profile)
    const key = rowKey({ agent, id: row.id })
    if (!owners.has(agent) || chats.has(key) || deletedChats(agent)?.has(row.id)) continue
    chats.set(key, { ...toSummary(row), agent, at: at(row), pinned: !!row.pinned, filing: row.pinned != null })
  }
  // The aggregate omits the hidden main conversation and routine results.
  for (const agent of agents) {
    const last = agent.lastChat
    const main = agent.mainChatId
    if (main && agent.mainChatAt && !deletedChats(agent.id)?.has(main)) {
      chats.set(rowKey({agent: agent.id, id: main}), {
        id: main, agent: agent.id, title: MAIN_CHAT, preview: '', main: true, source: '', messageCount: 1,
        at: agent.mainChatAt, startedAt: agent.mainChatAt, filing: false,
      })
    }
    if (!last || !(last.routine || last.reported) || deletedChats(agent.id)?.has(last.id)) continue
    const key = rowKey({agent: agent.id, id: last.id})
    const row = chats.get(key)
    if (row && row.at >= last.at) continue
    chats.set(key, {
      title: last.title, source: '', messageCount: 1, startedAt: last.at, filing: false, ...row,
      id: last.id, agent: agent.id, at: last.at, preview: last.title, routine: last.routine,
      result: last.routine, reported: last.reported,
    })
  }
  return [...chats.values()]
}

export function mergeFeed(
  direct: Direct[], groups: GroupRow[], cutoff: number, gone: ReadonlySet<string>,
  activity: Readonly<Record<string, ChatActivity>>,
): Entry[] {
  const rows: Entry[] = []
  for (const group of groups) for (const chat of group.chats) {
    if (chat.at < cutoff) continue
    rows.push({ ...chat, group: group.id, title: chat.title || group.name, name: group.name,
      hues: group.memberHues, members: group.memberIds })
  }
  const newest = new Set<string>()
  const seen = new Set<string>()
  for (const chat of direct) {
    const key = rowKey(chat)
    if (seen.has(key)) continue
    seen.add(key)
    if (gone.has(key) || deletedChats(chat.agent)?.has(chat.id)) continue
    const busy = activity[chat.id]
    const at = settledAt(chat.id, chat.at, !!busy)
    if (at >= cutoff) rows.push({ ...chat, at, busy })
  }
  rows.sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
  for (const row of rows) if ('agent' in row && !row.result && !newest.has(row.agent)) {
    row.latest = true
    newest.add(row.agent)
  }
  return rows
}

const kept = (agent: string) => ['chats', agent, 'home'] as const

export function useFeed() {
  const qc = useQueryClient()
  const { data: agents = [] } = useAgents()
  const { parts, answered, denied, cutoff, failed, paging } = useWindows(agents.map(a => a.id))
  const saved = useQueries({ queries: agents.map(a => ({
    queryKey: kept(a.id), enabled: false, queryFn: async (): Promise<Direct[]> => [],
  })) })
  const direct = useSameRows(directChats(parts, agents.filter(a => !denied.has(a.id))))!
  const missing = agents.flatMap((a, i) => answered.has(a.id) ? [] : saved[i]?.data ?? [])
  // Save each answer independently. An unreachable server leaves its
  // own last good copy intact without holding up another server.
  useEffect(() => {
    const byAgent = new Map<string, Direct[]>()
    for (const id of answered) byAgent.set(id, [])
    for (const row of direct) byAgent.get(row.agent)?.push(row)
    for (const [id, rows] of byAgent) {
      const previous = qc.getQueryData<Direct[]>(kept(id))
      if (replaceEqualDeep(previous, rows) !== previous) qc.setQueryData(kept(id), rows)
    }
  }, [direct, answered, qc])
  const groups = useGroupRows()
  const gone = useGone(s => s.ids)
  const activity = useChatActivities()
  const data = useSameRows(mergeFeed([...direct, ...missing], groups, cutoff, gone, activity))!
  const pending = !data.length && !parts.length && paging.busy
  return { agents, data, pending, failed, paging }
}
