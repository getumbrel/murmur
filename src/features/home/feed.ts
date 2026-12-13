import { useEffect, useMemo, useState } from 'react'
import { replaceEqualDeep, useQueries, useQueryClient } from '@tanstack/react-query'
import { agentIdOn, byHermes, hermesOf } from '@/hermes/instance'
import { api, on } from '@/hermes/rest'
import { MAIN_CHAT, toSummary, useAgents, type Agent } from '@/state/agents'
import { deletedChats } from '@/state/kept'
import { heardReads } from '@/state/seen'
import { settledAt, useChatActivities, type ChatActivity } from '@/state/status'
import { useGone, type AgentChat } from '@/features/agent-page/chats'
import { filters, nextOffset, PAGE, type Page, type Stored } from '@/features/agent-page/pages'
import { useGroupRows, type GroupChatRow, type GroupRow } from './groups'
import { useSameRows } from './keep-same'

type Server = string | null
type Window = { server: Server; offset: number }
type Part = Window & { page: Page }
type Direct = AgentChat & { agent: string; filing: boolean }
type Room = GroupChatRow & { group: string; hues: number[]; members: string[]; name: string }
export type Entry = Direct | Room

const at = (row: Stored) => (row.last_active ?? row.started_at ?? 0) * 1000

/** Only show the prefix that's complete on every server. A slow-moving server
 * can have weeks in its first page while another has just this morning. */
export function frontier(parts: Part[], limit = PAGE) {
  const latest = new Map<Server, Part>()
  for (const part of parts) latest.set(part.server, part)
  let cutoff = 0
  let next: Window[] = []
  for (const { page, offset, server } of latest.values()) {
    const more = nextOffset(page, offset, limit)
    if (more === undefined) continue
    // Extra pins travel at the end of the window. They can be much older.
    const time = at(page.sessions[limit - 1])
    if (time > cutoff) next = []
    if (time >= cutoff) {
      cutoff = time
      next.push({ server, offset: more })
    }
  }
  return { cutoff, next }
}

export function directChats(parts: Part[], agents: Agent[]) {
  const chats = new Map<string, Direct>()
  const owners = new Set(agents.map(a => a.id))
  for (const { server, page } of parts) for (const row of page.sessions) {
    if (!row.profile || !row.message_count || row.archived || row.hidden || row.source === 'bot_room') continue
    const agent = agentIdOn(server, row.profile)
    if (!owners.has(agent) || chats.has(row.id) || deletedChats(agent)?.has(row.id)) continue
    chats.set(row.id, { ...toSummary(row), agent, at: at(row), pinned: !!row.pinned, filing: row.pinned != null })
  }
  // The aggregate omits the hidden main conversation and routine results.
  for (const agent of agents) {
    const last = agent.lastChat
    const main = agent.mainChatId
    if (main && agent.mainChatAt && !deletedChats(agent.id)?.has(main)) {
      chats.set(main, {
        id: main, agent: agent.id, title: MAIN_CHAT, preview: '', main: true, source: '', messageCount: 1,
        at: agent.mainChatAt, startedAt: agent.mainChatAt, filing: false,
      })
    }
    if (!last || !(last.routine || last.reported) || deletedChats(agent.id)?.has(last.id)) continue
    const row = chats.get(last.id)
    if (row && row.at >= last.at) continue
    chats.set(last.id, {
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
  for (const chat of direct) {
    if (gone.has(chat.id) || deletedChats(chat.agent)?.has(chat.id)) continue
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
  const servers = useMemo(() => [...byHermes(agents.map(a => a.id)).keys()], [agents])
  // Back can return to a row several pages down. Have every window that's
  // still in memory drawn before the router puts the page back in place.
  const [extra, setExtra] = useState<Window[]>(() =>
    qc.getQueriesData<Part>({ queryKey: ['agents', 'home'] })
      .flatMap(([, part]) => part?.offset && servers.includes(part.server)
        ? [{ server: part.server, offset: part.offset }] : [])
      .sort((a, b) => a.offset - b.offset),
  )
  const windows = [...servers.map(server => ({ server, offset: 0 })), ...extra.filter(w => servers.includes(w.server))]
  const pages = useQueries({ queries: windows.map(({ server, offset }) => ({
    queryKey: ['agents', 'home', server, offset],
    staleTime: 10_000,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const page = await api.get<Page>(
        `/api/profiles/sessions?limit=${PAGE}&offset=${offset}&${filters},bot_room`, on(server, { signal }),
      )
      heardReads(page.sessions)
      return { page, server, offset }
    },
  })) })
  const parts = pages.flatMap(p => p.data ? [p.data] : [])
  const { next, cutoff } = frontier(parts)
  const saved = useQueries({ queries: agents.map(a => ({
    queryKey: kept(a.id), enabled: false, queryFn: async (): Promise<Direct[]> => [],
  })) })
  const direct = useSameRows(directChats(parts, agents))!
  const answered = new Set(parts.map(p => p.server))
  const missing = agents.flatMap((a, i) => answered.has(hermesOf(a.id)) ? [] : saved[i]?.data ?? [])
  // Only the owner's summaries go into its existing offline store. Removing
  // an agent, a server or a chat can then forget them in the usual way.
  const ready = pages.every(p => !!p.data && !p.isFetching && !p.data.page.errors?.length)
  useEffect(() => {
    if (!ready) return
    const byAgent = new Map<string, Direct[]>()
    for (const agent of agents) byAgent.set(agent.id, [])
    for (const row of direct) byAgent.get(row.agent)?.push(row)
    for (const [id, rows] of byAgent) {
      const previous = qc.getQueryData<Direct[]>(kept(id))
      if (replaceEqualDeep(previous, rows) !== previous) qc.setQueryData(kept(id), rows)
    }
  }, [direct, agents, ready, qc])
  const groups = useGroupRows()
  const gone = useGone(s => s.ids)
  const activity = useChatActivities()
  const data = useSameRows(mergeFeed([...direct, ...missing], groups, cutoff, gone, activity))!
  const busy = pages.some(p => p.isPending && p.fetchStatus === 'fetching')
  const failed = pages.some(p => p.isError || p.isPaused || !!p.data?.page.errors?.length)
  const pending = !parts.length && !missing.length && busy
  const load = () => {
    if (failed) return Promise.all(pages.filter(p => p.isError || p.isPaused || p.data?.page.errors?.length).map(p => p.refetch()))
    setExtra(old => [...old, ...next.filter(n => !old.some(w => w.server === n.server && w.offset === n.offset))])
  }
  return { agents, data, pending, failed, paging: { more: failed || busy || !!next.length, busy, failed, load } }
}
