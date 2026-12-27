import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useReducer } from 'react'
import { deletedChats } from '@/state/kept'
import type { Page } from '@/features/agent-page/pages'
import { toSummary, readable, useAgents, type Agent } from '@/state/agents'
import type { Away } from '@/state/reach'
import { hidden, type SearchResult, type Session } from '@/state/search'

// When the search can't be asked (this device offline, Murmur or Hermes out
// of reach), a chat can still be found by what it's called: the lists of
// chats this device already has are searched by name, here, and what's said
// in them waits for the real search. Nothing is fetched.

/** A chat as a list on this device has it. */
export type Listed = { id: string; title: string; preview?: string; at: number }

/** The chats of `lists` whose name holds `query`, as search results, newest first; each chat once. */
export function byName(lists: { agent: Agent; chats: Listed[] }[], query: string): SearchResult[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return []
  const found = new Map<string, SearchResult>()
  for (const { agent, chats } of lists) {
    for (const chat of chats) {
      const key = `${agent.id}/${chat.id}`
      const was = found.get(key)
      // Lists come in order of preference. An old search page can supply missing
      // opening words for the same name, but can't bring an old name back.
      if (was && was.title !== chat.title) continue
      if (was && was.at >= chat.at && (was.snippet.length || !chat.preview)) continue
      const preview = chat.preview || was?.snippet[0]?.text
      found.set(key, {
        agent,
        chatId: chat.id,
        title: chat.title,
        snippet: preview && preview !== chat.title ? [{ text: preview }] : [],
        from: 'title',
        at: Math.max(chat.at, was?.at ?? 0),
      })
    }
  }
  return [...found.values()].filter((r) => r.title.toLowerCase().includes(needle)).sort((a, b) => b.at - a.at)
}

/**
 * What to say under what's out of reach: what was looked through here, and when the rest can be.
 * `out` is undefined when the search simply failed and nothing is known to be away.
 */
export function searchAwayWords(out: Away | undefined, query: string, named: number) {
  const names =
    named > 1 ? 'These chats match by name.' : named ? 'This chat matches by name.' : `No chat’s name matches “${query}”.`
  if (!out) return `${names} To search what’s said in your chats, check that Hermes is running, then try again.`
  const back =
    out === 'offline'
      ? 'when you’re back online'
      : out === 'signed-out'
        ? 'once you’ve signed in again'
        : out === 'murmur'
          ? 'once Murmur is connected again'
          : 'once Hermes is back'
  return `${names} What’s said in your chats can be searched ${back}.`
}

type Summary = { routine?: boolean; id: string; title: string; preview?: string; source?: string; main?: boolean; startedAt?: number; lastActive?: number; at?: number }
type Activity = { at?: Record<string, number>; pinned?: Summary[] }

/** The chats this device has listed whose name holds `query`: what's on Home, on an agent's page, and what a search read. */
export function useChatsByName(query: string, on: boolean): SearchResult[] {
  const client = useQueryClient()
  const agents = useAgents().data
  const [revision, changed] = useReducer((n: number) => n + 1, 0)
  useEffect(() => {
    if (!on) return
    return client.getQueryCache().subscribe((event) => {
      if (event.type !== 'removed' && !(event.type === 'updated' && event.action.type === 'success')) return
      const [kind, , what] = event.query.queryKey
      if (kind === 'chat-titles' || (kind === 'chats' && what !== 'said')) changed()
    })
  }, [client, on])
  return useMemo(() => {
    if (!on || !agents) return []
    return byName(
      agents.map((agent) => {
        const moved = client.getQueryData<Activity>(['chats', agent.id, 'activity'])
        const listed = (c: Summary) =>
          c.main || c.routine || deletedChats(agent.id)?.has(c.id) || hidden(c.source, c.title) ? [] : [{ ...c, at: moved?.at?.[c.id] ?? c.at ?? c.lastActive ?? c.startedAt ?? 0 }]
        // (Its main chat goes by what was said in it, and a routine's line by what it found: neither is a name.)
        const newest = agent.lastChat
        const last = newest && !newest.main && !newest.routine && !newest.reported ? [newest] : []
        return {
          agent,
          chats: [
            ...(client.getQueryData<Summary[]>(['chats', agent.id]) ?? []).flatMap(listed),
            ...(client.getQueryData<Summary[]>(['chats', agent.id, 'archived']) ?? []).flatMap(listed),
            ...(client.getQueryData<Summary[]>(['chats', agent.id, 'home']) ?? []).flatMap(listed),
            ...(client.getQueryData<{pages: Page[]}>(['chats', agent.id, 'older'])?.pages ?? [])
              .flatMap(page => page.sessions.flatMap(row => row.hidden || row.archived || !row.message_count ? [] : listed(toSummary(row)))),
            ...(moved?.pinned ?? []).flatMap(listed),
            ...last.flatMap(listed),
            ...(client.getQueryData<Session[]>(['chat-titles', agent.id]) ?? []).flatMap((c) => {
              const title = readable(c.title)
              if (!title || !c.message_count || hidden(c.source, c.title)) return []
              return [{ id: c.id, title, preview: readable(c.preview), at: (c.last_active || c.started_at || 0) * 1000 }]
            }),
          ],
        }
      }),
      query,
    )
  }, [client, agents, query, on, revision])
}
