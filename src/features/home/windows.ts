import { useRef } from 'react'
import { useQueries, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { agentIdOn, byHermes, hermesOf, profileOf } from '@/hermes/instance'
import { api, HermesError, on } from '@/hermes/rest'
import { useServers } from '@/state/connection'
import { stillOn } from '@/state/kept'
import { heardReads } from '@/state/seen'
import { filters, nextOffset, PAGE, type Page, type Stored } from '@/features/agent-page/pages'

type Server = string | null
type Source = { server: Server; owner?: string }
type Window = Source & { offset: number }
export type Part = Window & { page: Page }
type Listing = { parts: Part[]; individual?: boolean }
const key = ({ server, owner }: Source) => ['home-pages', server, owner ?? null] as const
const at = (row: Stored) => (row.last_active ?? row.started_at ?? 0) * 1000

/** Only show the prefix that's complete on every answering source. Extra
 * pins travel at the end of a window and never determine its boundary. */
export function frontier(parts: Part[], limit = PAGE) {
  const latest = new Map<string, Part>()
  for (const part of parts) latest.set(JSON.stringify(key(part)), part)
  let cutoff = 0
  let next: Window[] = []
  for (const { page, offset, ...source } of latest.values()) {
    const more = nextOffset(page, offset, limit)
    if (more === undefined) continue
    const time = at(page.sessions[limit - 1])
    if (time > cutoff) next = []
    if (time >= cutoff) {
      cutoff = time
      next.push({ ...source, offset: more })
    }
  }
  return { cutoff, next }
}

export function usable(page: Page, offset: number, limit: number, aggregate: boolean) {
  if (!Array.isArray(page?.sessions) || (page.errors != null && (!Array.isArray(page.errors) || page.errors.length))) return false
  if (page.sessions.some(row => !row || typeof row.id !== 'string' || !row.id ||
    typeof row.message_count !== 'number' || (aggregate && (!row.profile || typeof row.profile !== 'string')))) return false
  if (!aggregate) return true
  // A count can include hidden chats. Check a short answer once on the
  // individual lists, where the first short page really is the end.
  return Number.isSafeInteger(page.total) && page.total! >= 0 &&
    (page.sessions.length >= limit || offset + page.sessions.length >= page.total!)
}

export const capped = (version?: string) => !!version && /^v?0\.21\.[45](?:\D|$)/.test(version)

const same = (a?: Stored, b?: Stored) => a?.id === b?.id && a?.profile === b?.profile
type Read = (offset: number, limit: number) => Promise<Page>

/** Recheck one ordinary row across a page boundary. A changed boundary
 * means the old offsets no longer describe the list. Replace that prefix
 * together, leaving the previous answer on screen until it's ready. */
export async function readWindows(source: Source, before: Part[], more: boolean, read: Read): Promise<Part[]> {
  const count = Math.max(1, before.length + Number(more))
  let parts = more ? [...before] : []
  if (parts.length) {
    const offset = parts.length * PAGE
    const page = await read(offset - 1, PAGE + 1)
    if (same(parts.at(-1)?.page.sessions[PAGE - 1], page.sessions[0])) {
      return [...parts, { ...source, offset, page: { ...page, sessions: page.sessions.slice(1) } }]
    }
    parts = []
  }
  for (let i = 0; i < count; i++) {
    const offset = i * PAGE
    const page = await read(offset, PAGE)
    parts.push({ ...source, offset, page })
    if (!nextOffset(page, offset)) break
    const old = before[i]?.page
    if (!more && old && page.total === old.total && same(old.sessions[PAGE - 1], page.sessions[PAGE - 1])) {
      return [...parts, ...before.slice(i + 1)]
    }
  }
  return parts
}

export async function readListing(source: Source, before: Part[], more: boolean, signal: AbortSignal, knownVersion?: string): Promise<Listing> {
  const { server, owner } = source
  const valid = stillOn(server)
  const read: Read = async (offset, limit) => {
    const path = owner ? '/api/sessions?profile=' + encodeURIComponent(owner) + '&' : '/api/profiles/sessions?'
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(owner ? 10000 : 4000)])
    const page = await api.get<Page>(path + 'limit=' + limit + '&offset=' + offset + '&' + filters + ',bot_room', on(server, { signal: deadline }))
    if (!valid() || signal.aborted || !usable(page, offset, limit, !owner)) throw new Error('Incomplete list')
    // With no version to go by, don't let other owners fill the gap
    // left by the 500-row limit in older combined lists.
    if (!owner && !knownVersion && page.total! > 500) throw new Error('Check individual lists')
    if (owner) page.sessions = page.sessions.map(row => ({ ...row, profile: profileOf(owner) }))
    heardReads(page.sessions)
    return page
  }
  try {
    return { parts: await readWindows(source, before, more, read) }
  } catch (error) {
    if (signal.aborted || !valid() || owner) throw error
    return { individual: true, parts: [] }
  }
}

function useSources(sources: Source[], versions: Map<string, string | undefined>) {
  const qc = useQueryClient()
  const advance = useRef(new Set<string>())
  const pages = useQueries({ queries: sources.map(source => {
    const queryKey = key(source)
    return {
      queryKey, staleTime: 15_000, retry: false,
      queryFn: ({ signal }: { signal: AbortSignal }) => readListing(source, qc.getQueryData<Listing>(queryKey)?.parts ?? [],
        advance.current.delete(JSON.stringify(queryKey)), signal, versions.get(source.server ?? '')),
    }
  }) })
  return sources.map((source, i) => {
    const result = pages[i]
    const denied = result.error instanceof HermesError && [401, 403].includes(result.error.status)
    return {
      source, denied, data: denied ? undefined : result.data, failed: result.isError || result.isPaused,
      busy: result.isFetching, retry: result.refetch,
      load: () => {
        advance.current.add(JSON.stringify(key(source)))
        return result.refetch({ cancelRefetch: false })
      },
    }
  })
}

export function useWindows(ids: string[]) {
  const servers = byHermes(ids)
  const versions = new Map(useServers().map(s => [s.id, s.hermesVersion]))
  const individual = new Set([...servers.keys()].filter(id => capped(versions.get(id ?? ''))))
  const combined = useSources([...servers.keys()].filter(server => !individual.has(server)).map(server => ({ server })), versions)
  for (const answer of combined) if (answer.data?.individual) individual.add(answer.source.server)
  const separate = useSources(ids.flatMap(owner => {
    const server = hermesOf(owner)
    return individual.has(server) ? [{ server, owner }] : []
  }), versions)
  const readings = [...combined.filter(r => !individual.has(r.source.server)), ...separate]
  const answered = new Set<string>()
  const denied = new Set<string>()
  for (const { source, data, denied: forbidden } of readings) {
    const owners = source.owner ? [source.owner] : servers.get(source.server) ?? []
    if (data || forbidden) for (const id of owners) answered.add(id)
    if (forbidden) for (const id of owners) denied.add(id)
  }
  const parts = readings.flatMap(r => r.data?.parts ?? [])
  const active = readings.filter(r => !r.failed)
  const failed = readings.filter(r => r.failed)
  const { cutoff, next } = frontier(active.flatMap(r => r.data?.parts ?? []))
  const ready = active.filter(r => !r.busy && next.some(n => n.server === r.source.server && n.owner === r.source.owner))
  const busy = !ready.length && readings.some(r => r.busy)
  const load = () => Promise.all(ready.length ? ready.map(r => r.load()) : failed.map(r => r.retry()))
  const paging = { busy, more: busy || !!next.length || !!failed.length, load, failed: !!failed.length && !next.length }
  return { parts, answered, denied, cutoff, paging, failed: !!failed.length }
}

/** A confirmed change reaches pages that aren't mounted, too. */
export function changeWindow(qc: QueryClient, agent: string, id: string, title?: string) {
  const queryKey = ['home-pages', hermesOf(agent)]
  const matches = (row: Stored) => row.id === id && agentIdOn(hermesOf(agent), row.profile!) === agent
  void qc.cancelQueries({ queryKey })
  qc.setQueriesData<Listing>({ queryKey }, data => data && ({
    ...data,
    parts: data.parts.map(part => ({
      ...part, page: { ...part.page, sessions: part.page.sessions.map(row =>
        matches(row) ? (title === undefined ? { ...row, hidden: true } : { ...row, title }) : row) },
    })),
  }))
}
