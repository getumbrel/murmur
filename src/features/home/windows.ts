import { useRef } from 'react'
import { useQueries, useQueryClient } from '@tanstack/react-query'
import { agentIdOn, byHermes, hermesOf, profileOf } from '@/hermes/instance'
import { api, HermesError, on } from '@/hermes/rest'
import type { Agent } from '@/state/agents'
import { useServers } from '@/state/connection'
import { stillOn } from '@/state/kept'
import { readsOn } from '@/state/seen'
import { filters, nextOffset, PAGE, type Page, type Stored } from '@/features/agent-page/pages'

type Server = string | null
type Source = { server: Server; owner?: string }
type Window = Source & { offset: number }
export type Part = Window & { page: Page; stalled?: boolean }
export type Listing = { parts: Part[]; individual?: boolean; changed?: string[] | null }
const key = ({ server, owner }: Source) => ['home-pages', server, owner ?? null] as const
const at = (row: Stored) => (row.last_active ?? row.started_at ?? 0) * 1000

/** Only show the prefix that's complete on every answering source. Extra
 * pins travel at the end of a window and never determine its boundary. */
export function frontier(parts: Part[], limit = PAGE) {
  const latest = new Map<string, Part>()
  for (const part of parts) latest.set(JSON.stringify(key(part)), part)
  let cutoff = 0
  let next: Window[] = []
  for (const { page, offset, stalled, ...source } of latest.values()) {
    if (stalled) continue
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

// A pin can also be an ordinary row on a later page. A fresh first
// page without that extra mustn't let a cached copy pin it again.
function reuse(older: Part[], before: Page, first: Page) {
  if (!older.length) return older
  const removed = before.sessions.filter(row => row.pinned && !first.sessions.some(r => r.pinned && same(row, r)))
  if (!removed.length) return older
  return older.map(part => {
    const sessions = part.page.sessions.map(row =>
      row.pinned && removed.some(r => same(row, r)) ? { ...row, pinned: false } : row)
    return { ...part, page: { ...part.page, sessions } }
  })
}

// Some individual lists ignore the offset and have no count. Extra pins
// don't count as progress, nor do they use up their later ordinary slot.
function append(parts: Part[], part: Part) {
  const rows = part.page.sessions.slice(0, PAGE)
  const previous = parts.at(-1)
  if (previous && rows.length === PAGE && rows.every(row =>
    parts.some(p => p.page.sessions.some((old, i) => i < PAGE && same(old, row))))) {
    parts[parts.length - 1] = { ...previous, stalled: true }
    return false
  }
  parts.push(part)
  return true
}

/** Recheck one ordinary row across a page boundary. A changed boundary
 * means the old offsets no longer describe the list. Replace that prefix
 * together, leaving the previous answer on screen until it's ready. */
export async function readWindows(source: Source, before: Part[], more: boolean, read: Read,
  changed?: readonly string[] | null): Promise<Part[]> {
  const count = Math.max(1, before.length + Number(more))
  let parts = more ? [...before] : []
  if (parts.length) {
    const offset = parts.length * PAGE
    const page = await read(offset - 1, PAGE + 1)
    if (same(parts.at(-1)?.page.sessions[PAGE - 1], page.sessions[0])) {
      append(parts, { ...source, offset, page: { ...page, sessions: page.sessions.slice(1) } })
      return parts
    }
    parts = []
  }
  // An unchanged boundary lets us reuse offsets. It says nothing about
  // edits within a page. On a named change skip only known clean pages.
  let stable = !more && !!changed
  let skipped = false
  for (let i = 0; i < count; i++) {
    const old = before[i]
    if (i && stable && old && !old.stalled && !old.page.sessions.some(r => changed!.includes(r.id))) {
      skipped = true
      parts.push(old)
      continue
    }
    const offset = i * PAGE
    const page = await read(offset, PAGE)
    // A chat can jump into a skipped page without moving the end of
    // this one. Rebuild the prefix if an ordinary row crossed that gap.
    if (skipped && old) {
      const rows = page.sessions.slice(0, PAGE)
      const moved = old.page.sessions.slice(0, PAGE).some(r =>
        changed!.includes(r.id) && !rows.some(row => same(row, r)))
      if (moved || !same(old.page.sessions[0], rows[0])) return readWindows(source, before, false, read)
    }
    if (!append(parts, { ...source, offset, page })) break
    if (!nextOffset(page, offset)) break
    if (!old || page.total !== old.page.total || !same(old.page.sessions[PAGE - 1], page.sessions[PAGE - 1])) stable = false
  }
  if (changed && before.length && !more) return [parts[0], ...reuse(parts.slice(1), before[0].page, parts[0].page)]
  return parts
}

export async function readListing(source: Source, before: Part[], more: boolean, signal: AbortSignal,
  knownVersion?: string, prefix: Part[] = [], changed?: string[] | null): Promise<Listing> {
  const { server, owner } = source
  const valid = stillOn(server)
  const read: Read = async (offset, limit) => {
    const path = owner ? '/api/sessions?profile=' + encodeURIComponent(owner) + '&' : '/api/profiles/sessions?'
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(owner ? 10000 : 4000)])
    const complete = readsOn(server)
    const page = await api.get<Page>(path + 'limit=' + limit + '&offset=' + offset + '&' + filters + ',bot_room', on(server, { signal: deadline }))
    if (!valid() || signal.aborted || !usable(page, offset, limit, !owner)) throw new Error('Incomplete list')
    // With no version to go by, don't let other owners fill the gap
    // left by the 500-row limit in older combined lists.
    if (!owner && !knownVersion && page.total! > 500) throw new Error('Check individual lists')
    if (owner) page.sessions = page.sessions.map(row => ({ ...row, profile: profileOf(owner) }))
    complete(page.sessions)
    return page
  }
  try {
    let parts = await readWindows(source, before, more, read, changed)
    // Publish the replacement only once it reaches the old boundary. No
    // single agent can have occupied more than the combined pages we saw.
    if (prefix.length && !before.length) {
      const { cutoff } = frontier(prefix)
      while (parts.length < prefix.length && frontier(parts).cutoff > cutoff)
        parts = await readWindows(source, parts, true, read)
    }
    if (!owner && parts.at(-1)?.stalled) return { individual: true, parts }
    return { parts }
  } catch (error) {
    if (signal.aborted || !valid() || owner) throw error
    return { individual: true, parts: before }
  }
}

function useSources(sources: Source[], versions: Map<string, string | undefined>) {
  const qc = useQueryClient()
  const advance = useRef(new Set<string>())
  const pages = useQueries({ queries: sources.map(source => {
    const queryKey = key(source)
    return {
      queryKey, staleTime: 15_000, retry: false,
      // Once the combined answer falls short, refresh the individual
      // lists for the life of this listing. Starting again at page one
      // would lose the older pages on the next change to any chat.
      enabled: !qc.getQueryData<Listing>(queryKey)?.individual,
      queryFn: ({ signal }: { signal: AbortSignal }) => {
        const listing = qc.getQueryData<Listing>(queryKey)
        const more = advance.current.delete(JSON.stringify(queryKey)) && listing?.changed === undefined
        const prefix = source.owner ? qc.getQueryData<Listing>(key({ server: source.server }))?.parts : undefined
        return readListing(source, listing?.parts ?? [], more, signal, versions.get(source.server ?? ''), prefix, listing?.changed)
      },
    }
  }) })
  return sources.map((source, i) => {
    const result = pages[i]
    const denied = result.error instanceof HermesError && [401, 403].includes(result.error.status)
    return {
      source, denied, data: denied ? undefined : result.data, failed: result.isError || result.isPaused || !!result.data?.parts.at(-1)?.stalled,
      at: denied ? result.errorUpdatedAt : result.dataUpdatedAt, busy: result.isFetching, retry: result.refetch,
      load: () => {
        advance.current.add(JSON.stringify(key(source)))
        return result.refetch({ cancelRefetch: false })
      },
    }
  })
}

// An extra pin doesn't say which conversation moved last. If the roster
// can't say either, consult that owner's list without moving the boundary.
function extraPins(parts: Part[], agents: Agent[]) {
  const extras = new Set<string>()
  for (const { server, owner, page } of parts) {
    if (owner) continue
    for (const row of page.sessions.slice(PAGE))
      if (row.profile && row.pinned && !row.archived && !row.hidden && row.message_count) extras.add(agentIdOn(server, row.profile))
  }
  if (!extras.size) return []
  for (const { server, owner, page } of parts) {
    if (owner) continue
    for (const row of page.sessions.slice(0, PAGE))
      if (row.profile && !row.archived && !row.hidden && row.message_count) extras.delete(agentIdOn(server, row.profile))
  }
  return agents.flatMap(({ id, lastChat }) =>
    extras.has(id) && (!lastChat || lastChat.routine) ? [{ server: hermesOf(id), owner: id }] : [])
}

export function useWindows(agents: Agent[]) {
  const ids = agents.map(a => a.id)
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
  /** Whose lists have answered, and when. */
  const answered = new Map<string, number>()
  const denied = new Set<string>()
  for (const { source, data, denied: forbidden, at } of readings) {
    const owners = source.owner ? [source.owner] : servers.get(source.server) ?? []
    if (data || forbidden) for (const id of owners) answered.set(id, at)
    if (forbidden) for (const id of owners) denied.add(id)
  }
  const parts = readings.flatMap(r => r.data?.parts ?? [])
  const checks = useSources(extraPins(parts, agents), versions)
  const heads = new Map<string, Stored | undefined>()
  for (const { source, data } of checks) {
    const first = data?.parts[0]?.page.sessions.find(r => !r.archived && !r.hidden && r.message_count)
    heads.set(source.owner!, first)
  }
  const active = readings.filter(r => !r.failed)
  const failed = readings.filter(r => r.failed)
  // While an agent is still answering, Home uses its last saved rows.
  // Keep their boundary too, without bringing back a declined or removed list.
  let { cutoff, next } = frontier(active.flatMap(r => r.data?.parts ?? []))
  for (const { source, data } of combined) {
    if (!data?.individual || !data.parts.length) continue
    if (separate.some(r => r.source.server === source.server && !r.data && !r.failed))
      cutoff = Math.max(cutoff, frontier(data.parts).cutoff)
  }
  const ready = active.filter(r => !r.busy && next.some(n => n.server === r.source.server && n.owner === r.source.owner))
  const busy = !ready.length && readings.some(r => r.busy)
  const load = () => Promise.all(ready.length ? ready.map(r => r.load()) : failed.map(r => r.retry()))
  const paging = { busy, more: busy || !!next.length || !!failed.length, load, failed: !!failed.length && !next.length }
  return { parts, heads, answered, denied, cutoff, paging, failed: !!failed.length }
}
