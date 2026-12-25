// What each agent made: the pictures, pages and files it handed over in its
// chats, newest first, as Murmur's server keeps them (server/made.ts). The
// agent's page shows the newest on a shelf, See all shows the lot by month,
// and search finds them by the words that asked for them.

import { useMemo } from 'react'
import { useQueries, useQuery } from '@tanstack/react-query'
import { create } from 'zustand'
import { background } from '@/hermes/background'
import { HERMES_GONE, hermesOf, profileOf } from '@/hermes/instance'
import { SESSION_CHECK, hermesHeaders } from '@/hermes/rest'
import { readable, type Agent } from '@/state/agents'
import { baseName, mediaKind } from '@/features/media/files'
import { extOf } from '@/lib/text-file'
import { parseUserMessage } from '@/features/media/parse'
import { runTitle } from '@shared/routines.ts'
import type { Made } from '@shared/made.ts'

export type { Made }

/** How a thing shows itself: a picture as itself, a page as a small version of itself, a file as its paper. */
type Face = 'picture' | 'video' | 'audio' | 'page' | 'paper'

export type Thing = Made & {
  agentId: string
  face: Face
  /** Its file's name ("Lisbon itinerary.md"). */
  name: string
  /** What to call it under its face: the chat's name for a picture or a page, the file's own for a file. */
  label: string
  /** The words that asked for it ("Paint me a sunset over the river"), or the routine that made it. */
  words: string
  /** `words` are the person's own, to be quoted (not a routine's name, or the chat's when the asking is lost). */
  quoted: boolean
  /** The chat's name, as the app shows chats. */
  from: string
}

const HTML = new Set(['html', 'htm', 'xhtml'])

function faceOf(path: string): Face {
  if (HTML.has(extOf(path))) return 'page'
  const kind = mediaKind(path)
  return kind === 'image' ? 'picture' : kind === 'file' ? 'paper' : kind
}

/** A name a person gave a file, made readable: "trip-budget.csv" → "Trip budget". A machine's isn't one. */
export function fileLabel(name: string) {
  const stem = name.replace(/\.[a-z0-9]{1,6}$/i, '')
  // image_20261202_200519_ac0862d1, a uuid, a long run of digits: nobody's name for it.
  if (/\d{6,}|[0-9a-f]{12,}/i.test(stem.replace(/[-_]/g, '')) || !/[a-z]/i.test(stem)) return ''
  const words = stem.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
  return words === words.toLowerCase() ? words[0].toUpperCase() + words.slice(1) : words
}

export function toThing(made: Made, agentId: string): Thing {
  const face = faceOf(made.path)
  const name = baseName(made.path)
  const from = made.routine ? runTitle(made.title) : readable(made.title, { files: false })
  const asked = made.routine ? '' : readable(made.asked, { files: false })
  const words = asked || from
  const own = fileLabel(name)
  const label = (face === 'paper' || face === 'audio' ? own || from : from || own) || words || name
  return { ...made, agentId, face, name, label, words, quoted: !!asked, from: from || words }
}

// ── Asking Murmur's server ─────────────────────────────────────────────────

type Answer = { made: Made[]; reading: boolean }
type Known = { things: Thing[]; reading: boolean }

async function fetchMade(agentId: string, signal?: AbortSignal): Promise<Answer> {
  const res = await fetch(`/murmur/made?agent=${encodeURIComponent(profileOf(agentId))}`, {
    cache: 'no-store',
    signal,
    headers: hermesHeaders({}, hermesOf(agentId)),
  })
  const data = (await res.json().catch(() => null)) as (Answer & { error?: unknown }) | null
  if (data?.error === 'hermes_gone') window.dispatchEvent(new Event(HERMES_GONE))
  if (res.status === 401 && data?.error === 'signed_out') window.dispatchEvent(new Event(SESSION_CHECK))
  if (!res.ok || !data || !Array.isArray(data.made)) throw new Error('made')
  return data
}

/** While the server's still reading chats, asked again this often. */
const READING_MS = 1500

const madeQuery = (agentId: string | undefined, scope: 'one' | 'all', enabled: boolean, select?: (known: Known) => Known) => ({
  queryKey: ['made', agentId] as const,
  enabled: enabled && !!agentId,
  queryFn: async ({ signal }: { signal?: AbortSignal }): Promise<Known> => {
    const read = () => fetchMade(agentId!, signal)
    const answer = await (scope === 'all' ? background(agentId!, read, signal) : read())
    return { things: answer.made.map((m) => toThing(m, agentId!)), reading: answer.reading }
  },
  select,
  staleTime: 10_000,
  refetchInterval: (q: { state: { data?: Known } }) => (q.state.data?.reading ? READING_MS : false),
  retry: 1,
})

/**
 * Chats deleted here, for good or while Undo's offered: what they made leaves
 * with them at once (and comes back with Undo), not when the server next looks.
 */
const useDeleted = create<{ chats: ReadonlySet<string> }>(() => ({ chats: new Set() }))
export function setDeleted(chat: string, deleted: boolean) {
  useDeleted.setState(({ chats }) => {
    const next = new Set(chats)
    if (deleted) next.add(chat)
    else next.delete(chat)
    return { chats: next }
  })
}

function useWithoutDeleted() {
  const deleted = useDeleted((s) => s.chats)
  return useMemo(
    () =>
      deleted.size
        ? (known: Known) => ({ ...known, things: known.things.filter((t) => !deleted.has(t.chat)) })
        : undefined,
    [deleted],
  )
}

/** What an agent made, newest first. */
export function useMade(agentId: string | undefined) {
  return useQuery(madeQuery(agentId, 'one', true, useWithoutDeleted()))
}

/** What every agent made, for search: only asked for once there's something to look for. */
export function useEveryMade(agents: readonly Agent[], enabled: boolean) {
  const select = useWithoutDeleted()
  return useQueries({
    queries: agents.map((a) => madeQuery(a.id, 'all', enabled, select)),
    combine: (all) => ({
      things: all.flatMap((q) => q.data?.things ?? []).sort((a, b) => b.at - a.at),
      pending: all.some((q) => q.isPending && q.fetchStatus !== 'idle'),
    }),
  })
}

// ── Finding them by what was asked ──────────────────────────────────────────

/** Lower case, without accents or curly quotes, so "mare" finds "Maré". */
const fold = (text: string) =>
  text.normalize('NFD').replace(/\p{M}/gu, '').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').toLowerCase()

/** The things every word of `query` is in: what asked for it (all of it), what it's called, the chat it's in. */
export function findMade(things: readonly Thing[], query: string): Thing[] {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return things.filter((t) => {
    const asked = t.routine ? '' : parseUserMessage(t.asked).text
    const hay = fold(`${t.words}\n${asked}\n${t.label}\n${t.from}\n${t.name}`)
    return words.every((w) => hay.includes(w))
  })
}
