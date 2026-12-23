import { useEffect, useRef } from 'react'
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query'
import { api } from '@/hermes/rest'
import { readsFor } from '@/state/seen'
import { toSummary, type SessionRow, type ChatSummary } from '@/state/agents'

export const PAGE = 60
export type Stored = SessionRow & { archived?: boolean; pinned?: boolean; hidden?: boolean; profile?: string }
export type Page = { sessions: Stored[]; total?: number; errors?: unknown[] }
export const filters = 'order=recent&min_messages=1&exclude_sources=cron,kanban,tool,oneshot'

// Pins outside the requested window are extras, never positions in the cursor.
export function nextOffset(page: Page, offset: number, limit = PAGE) {
  if (page.sessions.length < limit || (page.total != null && offset + limit >= page.total)) return
  return offset + limit
}

export function appendOlder(first: ChatSummary[], pages: Page[], gone?: ReadonlySet<string>) {
  const ids = new Set(first.map(row => row.id))
  const rows = [...first]
  for (const page of pages) for (const row of page.sessions) {
    if (gone?.has(row.id) || row.hidden || row.archived || !row.message_count || ids.has(row.id)) continue
    ids.add(row.id)
    rows.push(toSummary(row))
  }
  return rows
}

/** Page two starts at the first ordinary chat outside fetchAgentChats' window. */
export function useOlder(agent: string | undefined, first: ChatSummary[] | undefined, browsing = true) {
  const qc = useQueryClient()
  const possible = !!agent && !!first && first.length >= PAGE
  const older = useInfiniteQuery({
    queryKey: ['chats', agent, 'older'],
    // The open chat and a folded roster can use pages already read, but
    // only a list with a way to page through them should keep fetching.
    enabled: possible && browsing,
    staleTime: 10_000,
    initialPageParam: PAGE,
    queryFn: async ({ pageParam, signal }) => {
      const reads = readsFor(agent!)
      const overlap = 4
      const page = await api.get<Page>(
        `/api/sessions?profile=${encodeURIComponent(agent!)}&limit=${PAGE + overlap}&offset=${pageParam - overlap}&${filters}`, { signal },
      )
      reads(page.sessions)
      const previous = pageParam === PAGE
        ? first?.filter(row => !row.main)
        : qc.getQueryData<{ pages: Page[] }>(['chats', agent, 'older'])?.pages[pageParam / PAGE - 2]?.sessions.slice(overlap)
      const anchor = previous?.[PAGE - 1]?.id
      if (anchor && page.sessions[overlap - 1]?.id !== anchor) {
        // Read a changed start again. Keep the overlap until that read
        // arrives so even a deletion on another device leaves no gap.
        void qc.invalidateQueries({ queryKey: ['chats', agent], exact: true })
      }
      // Keep just what a row needs on disk, like the first page.
      const sessions = page.sessions.map(({ id, title, preview, source, started_at, last_active, message_count, hidden, archived, pinned, project_id, cwd }) =>
        ({ id, title, preview, source, started_at, last_active, message_count, hidden, archived, pinned, project_id, cwd }))
      return { sessions, total: page.total, overlap }
    },
    getNextPageParam: (last, _, offset) => nextOffset({ ...last, sessions: last.sessions.slice(last.overlap) }, offset),
  })
  return {
    pages: possible ? older.data?.pages : undefined,
    paging: possible ? {
      more: older.hasNextPage || !older.data,
      busy: older.isFetching,
      failed: older.isError || older.isPaused,
      load: older.isError && !older.isFetchNextPageError ? older.refetch : older.fetchNextPage,
    } : undefined,
  }
}

export type Paging = { more: boolean; busy: boolean; failed: boolean; load: () => unknown }

export function MoreChats({ paging, searching = false }: { paging?: Paging; searching?: boolean }) {
  const end = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!end.current || !paging?.more || paging.failed || paging.busy) return
    if (searching) {
      void paging.load()
      return
    }
    const observer = new IntersectionObserver(([item]) => {
      if (item.isIntersecting) {
        observer.disconnect()
        void paging.load()
      }
    }, { rootMargin: '500px' })
    observer.observe(end.current)
    return () => observer.disconnect()
  }, [paging, searching])
  if (!paging?.more) return null
  return (
    <div ref={end} className="grid min-h-[44px] place-items-center text-footnote text-ink-2">
      {paging.busy ? <span role="status" className="animate-fade [animation-delay:600ms]">Loading chats…</span> :
        <button className="min-h-[44px] text-accent" onClick={() => void paging.load()}>
          {paging.failed ? 'Try again' : 'More chats'}
        </button>}
    </div>
  )
}
