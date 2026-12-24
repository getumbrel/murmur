// How far you've read each chat: a mark per chat, of when you last looked at
// it. A chat is new to you when it moved after that. Hermes keeps a mark too,
// one every device shares (`last_read_at`, as Hermes Desktop does), so
// reading a chat here tells Hermes (shareSeen, in state/status.ts), and a chat
// read on another device comes back read: with the lists (heardReads), or
// asked about when it looks new here (askRead). This device keeps its own
// marks as well, so a look counts at once, offline, and on a Hermes too old
// to keep them. Chats nobody has looked at count from the first time Murmur
// ran here, so a fresh install doesn't light everything up: of those only an
// agent's newest can be new, or what a routine found. One you've looked at can
// be new again however many have moved since. Groups keep their own mark (the
// room's log position) in state/groups.

import { create } from 'zustand'
import { api, within } from '@/hermes/rest'
import type { RosterDetails } from '@/hermes/roster'
import { agentIdOn, firstHermes, hermesOf, homeOf, onHermesIds, profileOf, scoped } from '@/hermes/instance'
import { everyHermes } from '@/hermes/kept'
import { onForgetKeptFor, stillOn } from './kept'

const SEEN_KEY = 'murmur:seen'
const SINCE_KEY = 'murmur:seen-since'
const EVERY_KEY = 'murmur:seen-every'
/** A little slack, so a reply's own timestamp never reads as newer than the look that saw it. */
const SLACK = 2_000

// Each Hermes keeps its own marks, as it did when the app used one at a
// time: read as one here, and a look is kept with the Hermes the chat is on.
// "Since" is each Hermes's own too: one added today doesn't light up every
// chat it already had.
const readKey = (id: string, server = homeOf(id) ?? firstHermes()) => agentIdOn(server, id)

function loadSeen(): Pick<SeenStore, 'seen' | 'since' | 'every'> {
  const seen: Record<string, number> = {}
  const since: Record<string, number> = {}
  const every: Record<string, number> = {}
  for (const hermes of everyHermes()) {
    const now = Date.now()
    const first = (key: string) => {
      const kept = Number(localStorage.getItem(scoped(key, hermes)))
      if (!kept) localStorage.setItem(scoped(key, hermes), String(now))
      return kept || now
    }
    try {
      const kept = JSON.parse(localStorage.getItem(scoped(SEEN_KEY, hermes)) ?? '{}') as Record<string, number>
      for (const [id, at] of Object.entries(kept)) seen[readKey(id, hermes)] = at
      since[hermes ?? ''] = first(SINCE_KEY)
      every[hermes ?? ''] = first(EVERY_KEY)
    } catch {
      since[hermes ?? ''] ??= now
      every[hermes ?? ''] = now
    }
  }
  return { seen, since, every }
}

export type SeenStore = {
  seen: Record<string, number>
  /** Hermes's clock. A look here counts locally until this mark advances. */
  shared: Record<string, { at: number; pending: boolean }>
  /** When Murmur first ran here against each Hermes ('' where none is named yet). */
  since: Record<string, number>
  /**
   * From when any chat you've looked at can be new again, on each Hermes, and not only an agent's
   * newest: the first run that knew to. What was passed over before then stays quiet.
   */
  every: Record<string, number>
  /** The chat on screen right now (and the tab is visible). */
  viewing?: string
  profile?: string
}

export const useSeen = create<SeenStore>(() => ({ ...loadSeen(), shared: {} }))

// A Hermes just added: what it already has isn't new to you; what comes from
// here on is. (One this browser has used before keeps the marks it had.)
onHermesIds(() => {
  const { seen, since, every } = loadSeen()
  useSeen.setState((s) => ({ seen: { ...seen, ...s.seen }, since: { ...since, ...s.since }, every: { ...every, ...s.every } }))
})

const MAX_SEEN = 400

/** Keep a fallback for offline and older servers. Only compare shared marks with one another. */
function raise(marks: Record<string, number>, server?: string | null, fromHermes = false) {
  const before = useSeen.getState().seen
  useSeen.setState((s) => {
    const seen = { ...s.seen }
    const shared = { ...s.shared }
    for (const [id, at] of Object.entries(marks)) {
      const key = readKey(id, server)
      if (!(seen[key] >= at)) seen[key] = at
      if (fromHermes) shared[key] = { at, pending: false }
      else if (shared[key]) shared[key] = { ...shared[key], pending: true }
    }
    return { seen, shared }
  })
  const byKey = new Map<string, [string, number][]>()
  for (const [id, at] of Object.entries(marks)) {
    const key = scoped(SEEN_KEY, server ?? homeOf(id) ?? firstHermes())
    const list = byKey.get(key) ?? []
    list.push([id, at])
    byKey.set(key, list)
  }
  for (const [key, list] of byKey) {
    try {
      const kept = JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, number>
      for (const [id, at] of list) {
        // Replace this device's estimate on disk too, unless another tab moved it.
        if (!(kept[id] >= at) || (fromHermes && kept[id] === before[readKey(id, server)])) kept[id] = at
      }
      let entries = Object.entries(kept)
      // Keep the newest few hundred; anything older reads as seen anyway.
      if (entries.length > MAX_SEEN) entries = entries.sort((a, b) => b[1] - a[1]).slice(0, MAX_SEEN)
      localStorage.setItem(key, JSON.stringify(Object.fromEntries(entries)))
    } catch {
      // Private mode: unread only lasts the visit.
    }
  }
}

// A list or a single-chat read started before a look can't acknowledge it.
// Use request order here. The two clocks may be minutes apart.
let look = 0
export const readOrder = () => look
const looked = new Map<string, number>()

/** You've just looked at this chat. */
export function markChatSeen(chatId: string, profile?: string) {
  const server = profile ? hermesOf(profile) : undefined
  looked.set(readKey(chatId, server), ++look)
  raise({ [chatId]: Date.now() }, server)
}

/** The write succeeded but carries no time. Let the next roster check a first look too. */
export function sharedLook(chatId: string, unchanged = false, profile?: string) {
  const { shared, seen } = useSeen.getState()
  const server = profile ? hermesOf(profile) : undefined
  const key = readKey(chatId, server)
  looked.set(key, ++look)
  const mark = shared[key]
  // On reopening the same messages there's no new write to wait for.
  if (unchanged && mark?.pending && mark.at) return raise({ [chatId]: mark.at }, server, true)
  if (!mark && seen[key]) useSeen.setState({ shared: { ...shared, [key]: { at: 0, pending: true } } })
}

/** A chat as Hermes lists it, with how far it's been read on any device (seconds; 0 when marked unread, null when nobody has looked). */
export type ReadRow = { id: string; last_read_at?: number | null }

/** Takes in how far Hermes says these chats have been read, on whatever device. */
export function heardReads(rows: readonly ReadRow[], server?: string | null, started = look) {
  const { shared } = useSeen.getState()
  const marks: Record<string, number> = {}
  for (const row of rows) {
    const key = readKey(row.id, server)
    if ((looked.get(key) ?? 0) > started) continue
    const at = typeof row.last_read_at === 'number' ? row.last_read_at * 1000 : 0
    if (at > (marks[row.id] ?? shared[key]?.at ?? 0)) marks[row.id] = at
  }
  if (Object.keys(marks).length) raise(marks, server, true)
}

/** A list can arrive after its server was replaced, with the same names on the new one. */
export function readsFor(agent: string) {
  return readsOn(hermesOf(agent))
}

export function readsOn(server: string | null) {
  const started = look
  const valid = stillOn(server)
  return (rows: readonly ReadRow[]) => {
    if (valid()) heardReads(rows, server, started)
  }
}

/** Whether each Hermes keeps how far a chat has been read, once one of its answers has said. */
const keepsReads = new Map<string | null, boolean>()

onForgetKeptFor((server, clearStorage) => {
  keepsReads.delete(server)
  const since = Date.now()
  useSeen.setState((state) => {
    const seen = { ...state.seen }
    const shared = { ...state.shared }
    for (const key of Object.keys(seen)) {
      if (hermesOf(key) !== server) continue
      looked.delete(key)
      delete seen[key]
      delete shared[key]
    }
    return { seen, shared, since: { ...state.since, [server]: since }, every: { ...state.every, [server]: since } }
  })
  if (!clearStorage) return
  try {
    localStorage.removeItem(scoped(SEEN_KEY, server))
    localStorage.setItem(scoped(SINCE_KEY, server), String(since))
    localStorage.setItem(scoped(EVERY_KEY, server), String(since))
  } catch { /* Private mode. */ }
})

/** The lists wait on these answers, so never for long. */
const ASK_MS = 3_000

/**
 * Of these chats (each with when it last moved, and its agent), any that look
 * new here may have been read on another device since: Hermes says how far.
 */
export async function askRead(chats: readonly { id: string; at: number; agent: string }[], details?: RosterDetails) {
  const state = useSeen.getState()
  const asked = new Set<string>()
  const ask = chats.filter((c) => {
    const key = `${c.agent}\n${c.id}`
    if (asked.has(key) || keepsReads.get(hermesOf(c.agent)) === false) return false
    asked.add(key)
    // A fast phone can make even a later reply look read while we wait for Hermes's mark.
    const mark = state.shared[readKey(c.id, hermesOf(c.agent))]
    return mark?.pending ? c.at > mark.at + SLACK : isUnread(state, c.id, c.at, c.agent)
  })
  const answers = await Promise.all(ask.map(async ({ agent, id }) => {
    const server = hermesOf(agent)
    const valid = stillOn(server)
    try {
      const read = details ? await details(profileOf(agent), id, 'last_read_at') : {
        started: look,
        row: await api.get<Omit<ReadRow, 'id'>>(
          `/api/sessions/${encodeURIComponent(id)}?profile=${encodeURIComponent(agent)}`, within(ASK_MS),
        ),
      }
      return { ...read, server, valid, id }
    } catch {
      // Gone, or Hermes is slow to say: it stays as it looks here.
    }
  }))
  const batches = new Map<string | null, ReadRow[]>()
  for (const answer of answers) {
    if (!answer?.valid()) continue
    const { server, id, row, started } = answer
    if ((looked.get(readKey(id, server)) ?? 0) > started) continue
    const batch = batches.get(server) ?? []
    batch.push({ id, last_read_at: row.last_read_at })
    batches.set(server, batch)
  }
  for (const [server, rows] of batches) {
    keepsReads.set(server, rows.some(row => row.last_read_at !== undefined))
    heardReads(rows, server)
  }
}

/** The chat on screen while the tab is visible, if any. */
export const viewingChat = () => useSeen.getState().viewing

export function setViewingChat(chatId: string | undefined, profile?: string) {
  if (useSeen.getState().viewing !== chatId || useSeen.getState().profile !== profile) useSeen.setState({ viewing: chatId, profile })
}

/**
 * Did this chat move after you last looked (`at` is its last move, ms)? One nobody has looked at counts
 * from the first run here, unless `looked` asks for more: then it's only new if somebody had looked.
 */
export function isUnread(s: SeenStore, chatId: string | undefined, at: number | undefined, profile?: string, looked = false) {
  if (!chatId || !at || (s.viewing === chatId && (!profile || !s.profile || s.profile === profile))) return false
  const server = profile ? hermesOf(profile) : homeOf(chatId) ?? firstHermes()
  const key = readKey(chatId, server)
  const from = (first: Record<string, number>) => first[server ?? ''] ?? first[firstHermes() ?? ''] ?? 0
  const mark = s.shared[key]
  const read = mark && !mark.pending ? mark.at : s.seen[key]
  if (looked && (read === undefined || at <= from(s.every))) return false
  return at > (read ?? from(s.since)) + SLACK
}
