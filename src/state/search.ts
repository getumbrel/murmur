// Search across every chat with every agent. Hermes searches one agent at a
// time, so we ask each agent in parallel and merge, newest first. Behind-the-
// scenes chats (scheduled runs, group plumbing) are left out.

import { create } from 'zustand'
import { useQuery, useQueryClient, type QueryClient, type QueryFilters } from '@tanstack/react-query'
import { useCallback, useEffect, useState } from 'react'
import { api } from '@/hermes/rest'
import { useConnections } from '@/hermes/gateway'
import { rewriteKeptList } from './kept'
import type { Listing } from '@/features/home/windows'
import type { Page, Stored } from '@/features/agent-page/pages'
import { agentIdOn, hermesIds, hermesOf, noteHome } from '@/hermes/instance'
import { agentsKey, changeKeptName, fetchChatPage, readable, useAgents, type Agent, type ChatSummary } from '@/state/agents'
import { plainLine } from '@shared/message.ts'
import { asSent, textOf, type SaidRow } from '@shared/said.ts'
import { toldNotSaid } from '@shared/projects.ts'
import { withoutNotes } from '@shared/routines.ts'
import { withoutSilence } from '@shared/silence.ts'
import { kindOf, roleOf } from '@shared/wake.ts'
import type { Found } from '@/state/seek'

type Hit = {
  session_id: string
  id?: string
  title?: string | null
  preview?: string | null
  snippet?: string
  role?: string | null
  source?: string | null
  last_active?: number | null
  session_started?: number | null
  started_at?: number | null
  message_count?: number
  archived?: boolean
}

/** A piece of a snippet; `match` pieces are what the person typed. */
export type SnippetPart = { text: string; match?: boolean }

export type SearchResult = {
  agent: Agent
  chatId: string
  title: string
  snippet: SnippetPart[]
  /** Who said the matching words; `title` when it's the chat's name that matched. */
  from: 'you' | 'agent' | 'other' | 'title'
  /** ms */
  at: number
  /** Where in the chat its words were found, so it opens there. */
  found?: Found
}

const HIDDEN_SOURCES = ['cron', 'bot_room']
export const hidden = (source?: string | null, title?: string | null) =>
  HIDDEN_SOURCES.includes(source ?? '') || (title ?? '').startsWith('Group: ')

// Attachment paths read as their file names: "MEDIA:/opt/data/fruits.csv" → "fruits.csv".
const REFS = /(?:MEDIA:\s*|@(?:file|image):|::preview\{file=)(`[^`]+`|"[^"]+"|\S+)\}?/g
const fileName = (path: string) => path.replace(/^[`"']|[`"']$/g, '').split(/[\\/]/).pop() || path
// A line in which the agent asks Murmur for something (shared/projects.ts) reads as its words.
const ASKED = /::(?:project|chat)\{(.*?)(?:\}|$)/gm
// Any other was drawn: what a snippet has of the end of one isn't words (the rest go with plainLine).
const REST_OF_ONE = /^(\.\.\.)?[^\s{}]*"\}/
const PER_AGENT = 15
export const MIN_QUERY = 2

/** ">>>pine<<<apple" → [{pine, match}, {apple}], tidied for one or two lines. */
export function parseSnippet(raw: string): SnippetPart[] {
  // (A snippet is cut out of a message, so a table in it may have lost its rule: every bar parts two cells.)
  const flat = plainLine(
    raw
      .replace(REFS, (_, path: string) => fileName(path))
      .replace(ASKED, (_, asked: string) => asked.replace(/\b(?:icon|agent)="[^"]*"/g, '').replace(/"\s*\w+="/g, ' · ').replace(/^\w+="|"\s*$/g, ''))
      .replace(REST_OF_ONE, '$1')
      // Escaped newlines from tool output read as "\n\n" otherwise.
      .replace(/\\[nrt]/g, ' '),
    { fragment: true },
  )
    .replace(/^\.\.\.\s*/, '…')
    .replace(/\s*\.\.\.$/, '…')
    .replace(/^(…?)\s*·\s*|\s*·\s*(…?)$/g, '$1$2')
    .trim()
  const parts: SnippetPart[] = []
  const re = />>>(.*?)<<</g
  let at = 0
  for (let m = re.exec(flat); m; m = re.exec(flat)) {
    if (m.index > at) parts.push({ text: flat.slice(at, m.index) })
    if (m[1]) parts.push({ text: m[1], match: true })
    at = m.index + m[0].length
  }
  if (at < flat.length) parts.push({ text: flat.slice(at).replace(/>>>|<<</g, '') })
  return trimToMatch(parts)
}

// A row shows two lines (about 80 characters on a phone, fewer in the
// sidebar), so the first match must come early or it's clamped out of sight.
const LEAD = 36

/** Drops the words well before the first match, starting on a word, with "…" for what's gone. */
function trimToMatch(parts: SnippetPart[]): SnippetPart[] {
  // Pieces alternate, so a match with words before it is the second piece.
  if (!parts[1]?.match) return parts
  const lead = parts[0].text
  if (lead.length <= LEAD + 8) return parts
  const cut = lead.slice(-LEAD)
  const word = cut.indexOf(' ')
  const kept = word >= 0 && word < LEAD - 8 ? cut.slice(word + 1) : cut
  return [{ text: `…${kept}` }, ...parts.slice(1)]
}

/** Whether a chat is in a project (state/projects.ts). */
let placed = (_agent: string, _chat: string) => false
export const searchKnows = (known: typeof placed) => void (placed = known)

// What the agent's tools said or were asked ("[{"id": "call_…", …}]", a file's
// raw JSON) is stored beside the conversation and searched with it, but people
// never read it there and shouldn't read it here.
// (JSON within JSON has its quotes escaped.)
const JSON_LIKE = /[{[]\s*\\*"[\w-]+\\*"\s*:|"[\w-]+\\*"\s*:\s*[\\"{[\d]|\bcall_[A-Za-z0-9]{8,}/
const behindTheScenes = (h: Hit) =>
  (h.role != null && h.role !== 'user' && h.role !== 'assistant') || JSON_LIKE.test(h.snippet ?? '')

/**
 * Whether a hit may be what Murmur or Hermes told the agent, not what someone
 * said. In a project that's likely: its notes and what its other chats came to
 * go along with your messages, and the agent writes in those notes as it works.
 */
const maybeTold = (h: Hit, inProject: boolean) =>
  inProject ? h.role === 'user' || behindTheScenes(h) : h.role === 'user' ? toldNotSaid(h.snippet ?? '') || NOTE_LIKE.test(unmarked(h)) : maybeTyped(h)

const unquoted = (snippet: string) => snippet.replace(/>>>|<<</g, '')
const unmarked = (h: Hit) => unquoted(h.snippet ?? '')
/** Where what Murmur told the agent begins or ends (shared/routines.ts), whatever in it was typed. */
const NOTE_MARK = /--- (?:>>>)?(?:End(?:<<<)? (?:>>>)?)?from(?:<<<)? (?:>>>)?Murmur(?:<<<)? ---/gi

// A piece of what Hermes tells the agent in the middle of a reply (shared/wake.ts): its tasks, each with how it stands, or that it's out of steps, say.
const NOTE_LIKE =
  /\[System(?: note)?: |active task list was preserved|- \[[ x>~]\] |\((?:pending|in_progress|completed|cancelled)\)|maximum number of tool-calling iterations/

// Out of the middle of a long command or page code there's no JSON left to know it by.
const CODE_LIKE = /\\[nrt"'\\]|&&|\|\||\$[({]|[;{}]\s|=\s*["'([]|["'`]\s*\)/
/** Whether a hit may be what the agent ran or typed: Hermes searches its calls along with its words. */
const maybeTyped = (h: Hit) => h.role === 'assistant' && CODE_LIKE.test(h.snippet ?? '')

/** Whether a hit holds the agent's marker for having nothing to say (shared/silence.ts), which Hermes searches too. */
function holdsMarker(h: Hit) {
  const words = unmarked(h)
  return h.role === 'assistant' && withoutSilence(words) !== words
}

type Line = { role: 'user' | 'assistant'; text: string }

/** What has been said in a chat, by you and the agent, without what Murmur or Hermes told it or a marker for nothing to say. */
const linesIn = (qc: QueryClient, agent: string, id: string, at: number) =>
  qc.fetchQuery({
    queryKey: ['chat-lines', agent, id, at],
    staleTime: Infinity,
    queryFn: async () => {
      const params = new URLSearchParams({ profile: agent, order: 'latest', limit: '500', include_compacted: 'true', inline_images: 'false', tool_preview_chars: '1' })
      const { messages = [] } = await api.get<{ messages?: SaidRow[] }>(`/api/sessions/${encodeURIComponent(id)}/messages?${params}`)
      return messages.flatMap<Line>((row) => {
        const { content, display_content, display_kind, display_metadata } = row
        const role = roleOf(row)
        const shown = textOf(display_content ?? content)
        if ((role !== 'user' && role !== 'assistant') || kindOf({ role, content: shown, display_kind, display_metadata }) === 'hidden') return []
        const text = asSent(shown).trim()
        return [{ role, text: role === 'user' ? text : withoutSilence(text) }]
      })
    },
  })

/** The last of `lines` that has what was typed, quoted the way Hermes does: ">>>like this<<<". */
export function quoteOf(lines: Line[], typed: string): Pick<Hit, 'role' | 'snippet'> | undefined {
  const all = typed.toLowerCase()
  const words = all.replaceAll('"', '').split(/\s+/).filter(Boolean)
  const line = lines.findLast(({ text }) => words.every((word) => text.toLowerCase().includes(word)))
  if (!line) return
  const { role, text } = line
  const whole = text.toLowerCase().indexOf(all)
  const [at, length] = whole >= 0 ? [whole, all.length] : [text.toLowerCase().indexOf(words[0]), words[0].length]
  const [from, to] = [Math.max(0, at - 80), at + length + 160]
  return {
    role,
    snippet: `${from ? '...' : ''}${text.slice(from, at)}>>>${text.slice(at, at + length)}<<<${text.slice(at + length, to)}${to < text.length ? '...' : ''}`,
  }
}

/** Words around the first place `q` appears in `text`, marked, for a hit whose own snippet was tool noise. */
function markedIn(text: string, q: string): SnippetPart[] | undefined {
  const at = text.toLowerCase().indexOf(q.toLowerCase())
  if (at < 0) return undefined
  return trimToMatch([
    ...(at > 0 ? [{ text: text.slice(0, at) }] : []),
    { text: text.slice(at, at + q.length), match: true },
    ...(at + q.length < text.length ? [{ text: text.slice(at + q.length) }] : []),
  ])
}

/** The chats with one agent whose words hold `q`. */
export async function searchAgent(qc: QueryClient, agent: Agent, q: string, signal?: AbortSignal): Promise<SearchResult[]> {
  const params = new URLSearchParams({ q, profile: agent.id, limit: String(PER_AGENT), exclude_sources: HIDDEN_SOURCES.join(',') })
  const res = await api.get<{ results?: Hit[] }>(`/api/sessions/search?${params}`, { signal })
  // Hermes gives one hit per chat, its best. When that may not have been said, the chat itself is asked for one that was.
  const hits = await Promise.all((res.results ?? []).map(async (h) => {
    const id = h.session_id || h.id || ''
    // (An archived chat's project isn't on hand.)
    if (!maybeTold(h, h.archived || placed(agent.id, id)) && !holdsMarker(h)) return h
    const said = quoteOf(await linesIn(qc, agent.id, id, h.last_active ?? 0).catch(() => []), q)
    return said && { ...h, ...said }
  }))
  return hits.flatMap<SearchResult>((h) => {
    const chatId = h?.session_id || h?.id || ''
    if (!h || !chatId || hidden(h.source, h.title)) return []
    // Found on its agent's Hermes: where the chat's own calls go once it's opened.
    noteHome(chatId, hermesOf(agent.id))
    const title = readable(h.title, { files: false }) || readable(h.preview) || 'Chat'
    const base = { agent, chatId, title, at: (h.last_active || h.session_started || h.started_at || 0) * 1000 }
    if (!behindTheScenes(h)) {
      const said = withoutNotes((h.snippet ?? '').replace(NOTE_MARK, unquoted)).trim()
      const from = h.role === 'user' ? 'you' : h.role === 'assistant' ? 'agent' : 'other'
      const found: Found | undefined =
        (h.role === 'user' || h.role === 'assistant') && said ? { snippet: said, role: h.role } : undefined
      return [{ ...base, from, snippet: parseSnippet(said), found }]
    }
    // Hermes gives one hit per chat, its best; when that's tool noise, the chat
    // still counts if its opening words hold what was typed (a name that does
    // is found by searchTitles).
    const preview = readable(h.preview)
    const inPreview = preview && preview !== title ? markedIn(preview, q) : undefined
    if (!inPreview) return []
    // (Its opening words: the first message.)
    const quote = inPreview.map((p) => (p.match ? `>>>${p.text}<<<` : p.text)).join('')
    return [{ ...base, from: 'you', snippet: inPreview, found: { snippet: quote, role: 'user' } }]
  })
}

export type Session = {
  id: string
  title?: string | null
  preview?: string | null
  source?: string | null
  started_at?: number | null
  last_active?: number | null
  message_count?: number
}

/** How many of an agent's chats are searched by name: the most recently active, two pages of them. */
const TITLES = 200

export const homePagesFor = (agent: string): QueryFilters => ({
  queryKey: ['home-pages', hermesOf(agent)],
  predicate: ({ queryKey: [, , owner] }) => !owner || owner === agent,
})

/** A change reaches every copy, including pins repeated on older pages. */
function changeWindow(qc: QueryClient, agent: string, id: string, change: Pick<Stored, 'hidden' | 'title' | 'pinned'>) {
  const filter = homePagesFor(agent)
  const matches = (row: Stored) => row.id === id && agentIdOn(hermesOf(agent), row.profile!) === agent
  void qc.cancelQueries(filter)
  qc.setQueriesData<Listing>(filter, data => data && ({
    ...data,
    parts: data.parts.map(part => ({
      ...part, page: { ...part.page, sessions: part.page.sessions.map(row => matches(row) ? { ...row, ...change } : row) },
    })),
  }))
}

export function changeHomePin(qc: QueryClient, agent: string, id: string, pinned: boolean) {
  changeWindow(qc, agent, id, { pinned })
  qc.setQueryData<ChatSummary[]>(['chats', agent, 'home'], rows => rows?.map(row => row.id === id ? { ...row, pinned } : row))
}

/** A confirmed deletion or rename reaches even lists that aren't on screen to be refreshed. */
export function changeChatName(qc: QueryClient, agentId: string, id: string, title?: string) {
  changeKeptName(agentId, id, title)
  changeWindow(qc, agentId, id, title === undefined ? { hidden: true } : { title })
  const edit = <T extends { id: string }>(rows: T[]) =>
    title === undefined ? rows.filter((r) => r.id !== id) : rows.map((r) => r.id === id ? { ...r, title } : r)
  const list = ['chats', agentId]
  const titles = ['chat-titles', agentId]
  // A request already on its way could put the old name back.
  void qc.cancelQueries({ queryKey: titles })
  void qc.cancelQueries({ queryKey: list, predicate: (q) => q.queryKey[2] !== 'said' })
  qc.setQueryData<Session[]>(titles, (rows) => rows && edit(rows))
  for (const key of [list, [...list, 'archived'], [...list, 'home']]) {
    qc.setQueryData<ChatSummary[]>(key, (rows) => rows && edit(rows))
    if (title !== undefined) rewriteKeptList<ChatSummary[]>(key, rows => rows && edit(rows))
  }
  const older = [...list, 'older']
  const update = (rows: { pages: Page[] } | undefined) =>
    rows && { ...rows, pages: rows.pages.map(page => ({ ...page, sessions: edit(page.sessions) })) }
  qc.setQueryData<{ pages: Page[] }>(older, update)
  if (title !== undefined) rewriteKeptList(older, update)
  qc.setQueryData<{ pinned: ChatSummary[] }>([...list, 'activity'], (a) => a && { ...a, pinned: edit(a.pinned) })
  const roster = qc.getQueryState<Agent[]>(agentsKey)
  if (roster?.data?.some((a) => a.id === agentId && a.lastChat?.id === id)) {
    qc.setQueryData(agentsKey, roster.data.map((agent) =>
      agent.id === agentId && agent.lastChat?.id === id ? { ...agent, lastChat: edit([agent.lastChat])[0] } : agent,
    ), { updatedAt: roster.dataUpdatedAt })
  }
  void qc.resetQueries({ queryKey: ['search'] })
}

// The next word searches the same titles. Let the first read finish for both.
export function titleRows(qc: QueryClient, agent: string) {
  return qc.fetchQuery({
    queryKey: ['chat-titles', agent],
    queryFn: async (): Promise<Session[]> => {
      const page = (offset: number) => fetchChatPage(agent, TITLES / 2, offset)
      const first = await page(0)
      // Count the raw page, before dropping archived pins. A pin can be on both pages.
      const rows = first.full ? [...first.rows, ...(await page(TITLES / 2)).rows] : first.rows
      return [...new Map(rows.map(s => [s.id, s])).values()]
    },
    staleTime: 30_000,
  })
}

/** Chats whose name matches: people search by what they called a chat. Lists are cached briefly. */
async function searchTitles(qc: QueryClient, agent: Agent, q: string): Promise<SearchResult[]> {
  const sessions = await titleRows(qc, agent.id)
  const needle = q.toLowerCase()
  return sessions.flatMap((s) => {
    const title = readable(s.title)
    if (!title.toLowerCase().includes(needle) || hidden(s.source, s.title) || !s.message_count) return []
    const preview = readable(s.preview)
    return [
      {
        agent,
        chatId: s.id,
        title,
        snippet: preview && preview !== title ? [{ text: preview }] : [],
        from: 'title' as const,
        at: (s.last_active || s.started_at || 0) * 1000,
      },
    ]
  })
}

export type ChatSearch = {
  /** The query the results belong to (debounced, trimmed). */
  query: string
  results: SearchResult[]
  /** The results still belong to an earlier search while this one waits. */
  previous: boolean
  /** True while a search is out, including the debounce wait. */
  searching: boolean
  /** Every agent failed. */
  failed: boolean
  retry: () => void
}

/** Results for `input` across all agents; debounced, keeps old results while typing. */
export function useChatSearch(input: string): ChatSearch {
  const qc = useQueryClient()
  const { data: agents = [] } = useAgents()
  const query = useDebounced(input.trim(), 220)
  const ready = query.length >= MIN_QUERY && agents.length > 0
  // When another server comes back, the same words have more chats to search.
  const links = useConnections()
  const several = hermesIds().length > 1
  const asked = several ? agents.filter((a) => links[hermesOf(a.id) ?? '']?.state === 'open') : agents
  const ids = asked.map((a) => a.id).join(',')

  const res = useQuery<SearchResult[]>({
    queryKey: ['search', query, ids],
    enabled: ready && !!asked.length,
    // Losing the last connection changes the key too. Keep matches for these same words
    // from agents still on the list, even when there is nobody left to ask.
    placeholderData: (data, last) => {
      if (asked.length) return data
      if (last?.queryKey[1] !== query) return
      return data?.filter((row) => agents.some((agent) => agent.id === row.agent.id))
    },
    staleTime: several ? 0 : 15_000,
    queryFn: async ({ signal }) => {
      if (!asked.length) throw new Error('No server connected')
      const [settled, titled] = await Promise.all([
        Promise.allSettled(asked.map((a) => searchAgent(qc, a, query, signal))),
        Promise.allSettled(asked.map((a) => searchTitles(qc, a, query))),
      ])
      const ok = settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []))
      if (!ok.length && settled.length) throw (settled[0] as PromiseRejectedResult).reason
      // A chat found by its words shows those words; one found only by its name shows its name.
      const found = ok.flat()
      const seen = new Set(found.map((r) => `${r.agent.id}/${r.chatId}`))
      const byTitle = titled
        .flatMap((s) => (s.status === 'fulfilled' ? s.value : []))
        .filter((r) => !seen.has(`${r.agent.id}/${r.chatId}`))
      return [...found, ...byTitle].sort((a, b) => b.at - a.at)
    },
  })

  const { refetch } = res
  const retry = useCallback(() => void refetch(), [refetch])
  const typing = input.trim() !== query
  return {
    query: ready ? query : '',
    results: ready ? (res.data ?? []) : [],
    previous: !!asked.length && res.isPlaceholderData,
    searching: input.trim().length >= MIN_QUERY && (typing || res.isFetching),
    failed: ready && (asked.length ? res.isError && !res.data : !res.data?.length),
    retry,
  }
}

function useDebounced<T>(value: T, ms: number) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

// ── What's being searched (survives opening a result and coming back) ──────

type SearchStore = { active: boolean; text: string }

export const useSearchStore = create<SearchStore>(() => ({ active: false, text: '' }))

export const searchActions = {
  open: () => useSearchStore.setState({ active: true }),
  // A search started in the sidebar can come back at the foot of Home on a fold.
  set: (text: string) => useSearchStore.setState({ active: true, text }),
  close: () => useSearchStore.setState({ active: false, text: '' }),
}
