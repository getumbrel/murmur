import { useQueryClient } from '@tanstack/react-query'
import { useMemo } from 'react'
import { useAgents, type Agent } from '@/state/agents'
import type { SearchResult } from '@/state/search'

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
      if (!chat.title.toLowerCase().includes(needle)) continue
      const was = found.get(key)
      // Two lists can hold the same chat: the one that knows when it last moved, and its opening words, wins.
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
  return [...found.values()].sort((a, b) => b.at - a.at)
}

/**
 * What to say under what's out of reach: what was looked through here, and when the rest can be.
 * `out` is undefined when the search simply failed and nothing is known to be away.
 */
export function searchAwayWords(out: 'offline' | 'murmur' | 'hermes' | undefined, query: string, named: number) {
  const names =
    named > 1 ? 'These chats match by name.' : named ? 'This chat matches by name.' : `No chat’s name matches “${query}”.`
  if (!out) return `${names} To search what’s said in your chats, check that Hermes is running, then try again.`
  const back =
    out === 'offline' ? 'when you’re back online' : out === 'murmur' ? 'once Murmur is connected again' : 'once Hermes is back'
  return `${names} What’s said in your chats can be searched ${back}.`
}

type Summary = { id: string; title: string; preview?: string; startedAt?: number; at?: number }
type Activity = { at?: Record<string, number>; pinned?: Summary[] }
/** A row of the list the search itself reads names from (state/search.ts), if it was read before reach was lost. */
type Titled = { id: string; title?: string | null; preview?: string | null; last_active?: number | null; started_at?: number | null; message_count?: number }

/** The chats this device has listed whose name holds `query`: what's on Home, on an agent's page, and what a search read. */
export function useChatsByName(query: string, on: boolean): SearchResult[] {
  const client = useQueryClient()
  const agents = useAgents().data
  return useMemo(() => {
    if (!on || !agents) return []
    return byName(
      agents.map((agent) => {
        const moved = client.getQueryData<Activity>(['chats', agent.id, 'activity'])
        const at = (c: Summary) => moved?.at?.[c.id] ?? c.at ?? c.startedAt ?? 0
        // (Its main chat goes by what was said in it, and a routine's line by what it found: neither is a name.)
        const newest = agent.lastChat
        const last = newest && !newest.main && !newest.routine && !newest.reported ? [newest] : []
        return {
          agent,
          chats: [
            ...last,
            ...(client.getQueryData<Summary[]>(['chats', agent.id]) ?? []).map((c) => ({ ...c, at: at(c) })),
            ...(moved?.pinned ?? []).map((c) => ({ ...c, at: at(c) })),
            ...(client.getQueryData<Titled[]>(['chat-titles', agent.id]) ?? []).flatMap((c) =>
              c.title && c.message_count
                ? [{ id: c.id, title: c.title, preview: c.preview ?? undefined, at: (c.last_active || c.started_at || 0) * 1000 }]
                : [],
            ),
          ],
        }
      }),
      query,
    )
  }, [client, agents, query, on])
}
