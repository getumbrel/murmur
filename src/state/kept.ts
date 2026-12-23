// What this device keeps of what it has seen, so Murmur has something to show
// when its server or Hermes can't be reached: the lists of chats (who said
// what last, which are pinned, what routines found) and the conversations
// opened here lately, as they stood. The roster is kept the same way, in
// local storage, so it's there before anything is drawn (state/agents.ts).
//
// Nothing is ever answered from here while Hermes can answer: a kept list is
// shown and asked for afresh at once, and a kept conversation stands in
// while the real one is read. A conversation is filed under the Hermes
// it's on. A list is filed under the Hermes that was first when it was seen,
// whose agents go by their plain names in it (hermes/instance.ts), and notes
// the Hermes whose agent it's about. Signing out of Murmur forgets all of it,
// removing a Hermes forgets its own, and deleting a chat forgets that chat
// and what it last said. Deleting an agent forgets all its chats.

import { hashKey, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { firstHermes, forgetHermesStorage, hermesIds, hermesOf, profileOf, scoped, scopeOf } from '@/hermes/instance'
import { keepOn, keptOn } from '@/hermes/kept'
import type { ChatItem } from '@/features/chat/types'

const DB = 'murmur-kept'
const LISTS = 'lists'
const CHATS = 'chats'
/** The Murmur keeping it (vite.config.ts): what an older one kept may lack what this one needs. */
const VERSION = typeof __MURMUR_VERSION__ === 'string' ? __MURMUR_VERSION__ : ''

/** How many conversations stay on the device: the ones opened most recently. */
const MAX_CHATS = 40
/** How much of a long one: its newest messages, as many as a chat first shows. */
const MAX_ITEMS = 400
/** A list nobody has looked at in this long has likely outlived what it lists. */
const LIST_LIFE_MS = 30 * 24 * 60 * 60 * 1000

const filedUnder = (hermes: string | null | undefined) => `${scopeOf(hermes)}\n`
const all = (prefix: string) => IDBKeyRange.bound(prefix, `${prefix}￿`)

let opening: Promise<IDBDatabase> | undefined
let signedOut = false

// A tab can go to sleep with a write waiting, and wake after another tab has
// replaced a server. Remember which copy this page is using, even on pagehide.
const GENERATION = 'murmur:kept-generation'
const generations = new Map<string, number>()
function generation(of: string) {
  if (!generations.has(of)) generations.set(of, keptOn<number>(GENERATION, of) ?? 0)
  return generations.get(of)!
}

function current(of: string, saved = 0) {
  return !signedOut && generation(of) === saved && (keptOn<number>(GENERATION, of) ?? saved) === saved
}

// Until a sleeping tab hears which agent was removed, it can't save an
// old copy. Only a number stays on disk, never the deleted agent's name.
const ROSTER_REVISION = 'murmur:roster-revision'
const revisions = new Map<string, number>()
const listedAt = new Map<string, number>()
const departed = new Set<string>()

export const rosterRevision = (hermes: string | null) => keptOn<number>(ROSTER_REVISION, hermes) ?? 0

function revision(hermes: string | null) {
  const of = scopeOf(hermes)
  if (!revisions.has(of)) revisions.set(of, rosterRevision(hermes))
  return revisions.get(of)!
}

/** After a missed change, a fresh answer vouches only for the agents it lists. */
export function agentListed(agent: string, at = rosterRevision(hermesOf(agent))) {
  departed.delete(agent)
  listedAt.set(agent, at)
}
export const agentRemoved = (agent: string) => departed.has(agent)
export const listedSince = (agent: string, at: number) => (listedAt.get(agent) ?? -1) >= at

function canKeep(agent: unknown) {
  if (typeof agent !== 'string') return true
  const hermes = hermesOf(agent)
  const at = rosterRevision(hermes)
  return !departed.has(agent) && (revision(hermes) === at || listedAt.get(agent) === at)
}

export const serverGeneration = (hermes: string | null) => generation(scopeOf(hermes))

/** Does a read that began now still belong to this Hermes? */
export function stillOn(hermes: string | null) {
  const of = scopeOf(hermes)
  const saved = generation(of)
  return () => current(of, saved) && (!hermes || hermesIds().includes(hermes))
}

export function signedInAgain() {
  signedOut = false
}

/** Rejects where there's no storage (a private window, an old browser): nothing is kept there. */
function db() {
  return (opening ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(LISTS, { keyPath: 'key' })
      request.result.createObjectStore(CHATS, { keyPath: 'key' })
    }
    request.onsuccess = () => {
      // Another tab forgetting everything (signing out) mustn't wait on this one.
      request.result.onversionchange = () => {
        request.result.close()
        opening = undefined
      }
      resolve(request.result)
    }
    request.onerror = () => reject(request.error)
    request.onblocked = () => reject(new Error('blocked'))
  }).catch((error) => {
    opening = undefined
    throw error
  }))
}

async function run<T>(store: string | string[], mode: IDBTransactionMode, work: (s: IDBObjectStore, tx: IDBTransaction) => IDBRequest<T> | void) {
  if (signedOut) return
  const tx = (await db()).transaction(store, mode)
  return new Promise<T | undefined>((resolve, reject) => {
    let request: IDBRequest<T> | void
    try {
      request = work(tx.objectStore(typeof store === 'string' ? store : store[0]), tx)
    } catch (error) {
      // Something that can't be stored (a function, a DOM node) slipped into what was handed over.
      return reject(error)
    }
    tx.oncomplete = () => resolve(request ? request.result : undefined)
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}

/** On plain HTTP, Web Locks may be unavailable. Overlapping readwrite
 * transactions run one at a time, including across tabs. Run the change
 * while this one is active, without adding a row to the chat store. */
export async function lockChat<T>(key: string, change: () => T) {
  let result: T | undefined
  await run(CHATS, 'readwrite', (store) => {
    store.get(key).onsuccess = () => { result = change() }
  }).catch(() => {})
  return result
}

// ── Lists ───────────────────────────────────────────────────────────────────

type KeptList = {
  /** A chat deleted in another tab must stay out of a delayed save of these lines. */
  removed?: string[]
  /** A combined group list is only good for the same set of addresses. */
  servers?: string
  generation?: number
  key: string
  queryKey: QueryKey
  data: unknown
  at: number
  version: string
  /** What the Hermes whose agent it's about files things under: the first's, for a list of every Hermes's (groups). */
  of: string
}

/**
 * The queries worth having without Hermes: an agent's chats and when each
 * last moved, the week's totals above them, routines and what they found,
 * projects and the chats an agent started in them, and groups. Never keep
 * memory, passwords, email or apps.
 */
const LISTED = new Set([
  'chats',
  'week',
  'routines',
  'routine-runs',
  'routine-job-runs',
  'routine-finding',
  'run-of',
  'routine-run-result',
  'groups',
  'group-summaries',
  'projects',
])

export const keptList = (query: Query) => LISTED.has(String(query.queryKey[0]))

/**
 * An answer that isn't one to keep in a whole one's place: an agent's lines
 * while their server is still reading them (only some may be there yet), and
 * what stands in for them where the server keeps none (state/said.ts).
 */
function passing(query: Query) {
  if (query.queryKey[0] !== 'chats' || query.queryKey[2] !== 'said') return false
  const lines = query.state.data as { reading?: unknown; unknown?: unknown } | null | undefined
  return lines?.reading === true || lines?.unknown === true
}

const combined = (key: QueryKey) => key[0] === 'groups' || key[0] === 'group-summaries'
const groupServers = () => JSON.stringify(hermesIds().map(id => [id, serverGeneration(id)]))

/** The Hermes a list is about: its agent's (each key names one after its kind), or the first. */
const aboutHermes = (key: QueryKey) => (typeof key[1] === 'string' ? hermesOf(key[1]) : firstHermes())

// One deletion record, on the agent's lines, also covers the saved lists and
// conversations. Read it in the transaction that writes any of them.
const linesKey = (agent: string) => filedUnder(firstHermes()) + hashKey(['chats', agent, 'said'])
const removed = new Map<string, Set<string>>()
export const deletedChats = (agent: string): ReadonlySet<string> | undefined => removed.get(agent)
export const clearDeletedChats = () => removed.clear()

function rememberRemoved(agent: string, ids: string[]) {
  const gone = removed.get(agent) ?? new Set<string>()
  for (const id of ids) gone.add(id)
  removed.set(agent, gone)
}

/** Take a deleted chat off every shelf, even a pin outside the ordinary list. */
function withoutChats(key: QueryKey, data: unknown, gone: ReadonlySet<string>) {
  if (data === undefined) return
  const filter = (rows: { id: string }[]) => rows.filter((row) => !gone.has(row.id))
  if (Array.isArray(data)) return filter(data)
  if (key[2] === 'older') {
    const older = data as { pages: { sessions: { id: string }[] }[] }
    return { ...older, pages: older.pages.map(page => ({ ...page, sessions: filter(page.sessions) })) }
  }
  if (key[2] === 'activity') {
    const activity = data as { pinned: { id: string }[]; at: Record<string, number> }
    const at = { ...activity.at }
    for (const id of gone) delete at[id]
    return { ...activity, pinned: filter(activity.pinned), at }
  }
  if (key[2] === 'said' || key[2] === 'said-before') {
    const lines = data as { said: Record<string, unknown> }
    const said = { ...lines.said }
    for (const id of gone) delete said[id]
    if (Object.keys(said).length !== Object.keys(lines.said).length) return { ...lines, said, tag: '' }
  }
  return data
}

const hasChats = (key: QueryKey) => key[0] === 'chats' || key[0] === 'routine-runs' || key[0] === 'routine-job-runs'

// Earlier versions saved list heights under the agent's name. Retire them
// even when the first page is a chat or the sign-in screen.
function forgetListHeights() {
  try {
    for (const key of Object.keys(localStorage)) {
      if (/^murmur(@[a-zA-Z0-9]+)?:chats-tall:/.test(key)) localStorage.removeItem(key)
    }
  } catch { /* Storage is optional. */ }
}

/**
 * Puts back the lists this device kept, and keeps them as Hermes answers from
 * here on. A kept list has no time (`updatedAt: 0`), like the kept roster: it's
 * shown, asked for at once, and replaced by the answer. One Hermes has
 * already answered is left alone. Call once, with the app's query client.
 */
export function keepLists(qc: QueryClient) {
  forgetListHeights()
  for (const id of [firstHermes(), ...hermesIds()]) {
    generation(scopeOf(id))
    revision(id)
  }
  const ready = run<KeptList[]>(LISTS, 'readonly', (s) => s.getAll(all(filedUnder(firstHermes()))))
    .then((lists) => {
      const stale: string[] = []
      const usable: KeptList[] = []
      for (const list of lists ?? []) {
        if (!current(list.of, list.generation) || !canKeep(list.queryKey[1])) continue
        if (combined(list.queryKey) && list.servers !== groupServers()) continue
        if (list.of && !hermesIds().includes(list.of)) continue
        if (list.version !== VERSION || Date.now() - list.at > LIST_LIFE_MS) stale.push(list.key)
        else {
          if (list.removed) rememberRemoved(String(list.queryKey[1]), list.removed)
          if (list.data !== undefined) usable.push(list)
        }
      }
      for (const { queryKey, data } of usable) {
        if (qc.getQueryData(queryKey) !== undefined) continue
        const gone = hasChats(queryKey) && deletedChats(String(queryKey[1]))
        qc.setQueryData(queryKey, gone ? withoutChats(queryKey, data, gone) : data, { updatedAt: 0 })
      }
      if (stale.length) void run(LISTS, 'readwrite', (s) => stale.forEach((key) => void s.delete(key))).catch(() => {})
    })
    .catch(() => {})

  const waiting = new Map<string, { timer: ReturnType<typeof setTimeout>; write: () => void }>()
  const flush = () => {
    for (const { timer, write } of waiting.values()) {
      clearTimeout(timer)
      write()
    }
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => document.hidden && flush())
    document.addEventListener('freeze', flush)
    window.addEventListener('pagehide', flush)
  }
  qc.getQueryCache().subscribe((event) => {
    const { query } = event
    // A list that's let go of isn't written down after it went (what a deleted agent's chats last said, state/said.ts).
    if (event.type === 'removed') {
      clearTimeout(waiting.get(query.queryHash)?.timer)
      waiting.delete(query.queryHash)
      return
    }
    if (event.type !== 'updated' || event.action.type !== 'success') return
    // Only what Hermes said: a kept list put back above has no time.
    if (!keptList(query) || !query.state.dataUpdatedAt || query.state.data === undefined) return
    if (passing(query)) return
    clearTimeout(waiting.get(query.queryHash)?.timer)
    const of = scopeOf(aboutHermes(query.queryKey))
    const saved = generation(of)
    const servers = combined(query.queryKey) ? groupServers() : undefined
    const write = () => {
      waiting.delete(query.queryHash)
      // (It may have given way to one that's passing while this waited.)
      if (query.state.data === undefined || passing(query)) return
      const list: KeptList = {
        key: filedUnder(firstHermes()) + query.queryHash,
        queryKey: query.queryKey,
        data: query.state.data,
        at: Date.now(),
        version: VERSION,
        of,
        generation: saved,
        servers,
      }
      void run(LISTS, 'readwrite', (s) => {
        if (!current(of, saved) || !canKeep(list.queryKey[1])) return
        if (servers && (servers !== groupServers() || hermesIds().some(id => !current(scopeOf(id), serverGeneration(id))))) return
        if (!hasChats(list.queryKey)) return void s.put(list)
        const key = linesKey(String(list.queryKey[1]))
        const kept = s.get(key) as IDBRequest<KeptList | undefined>
        kept.onsuccess = () => {
          const removed = current(of, kept.result?.generation) ? kept.result?.removed : undefined
          if (removed?.length) {
            if (list.key === key) list.removed = removed
            list.data = withoutChats(list.queryKey, list.data, new Set(removed))
          }
          s.put(list)
        }
      }).catch(() => {})
    }
    waiting.set(query.queryHash, { timer: setTimeout(write, 800), write })
  })
  return ready
}

/**
 * Changes a list where it's kept, now and not when its next answer comes:
 * what was deleted on this device leaves this device with it. `change` is
 * given what's kept and gives back what to keep in its place, or nothing to
 * keep none of it. A list that isn't kept is left alone.
 */
export function rewriteKeptList<T>(queryKey: QueryKey, change: (data: T) => T | undefined) {
  const key = filedUnder(firstHermes()) + hashKey(queryKey)
  const of = scopeOf(aboutHermes(queryKey))
  const saved = generation(of)
  void run(LISTS, 'readwrite', (s) => {
    if (!current(of, saved)) return
    const kept = s.get(key) as IDBRequest<KeptList | undefined>
    kept.onsuccess = () => {
      const list = current(of, kept.result?.generation) ? kept.result : undefined
      if (!list) return
      const data = change(list.data as T)
      if (data === undefined) s.delete(key)
      else if (data !== list.data) s.put({ ...list, data })
    }
  }).catch(() => {})
}

// ── Conversations ───────────────────────────────────────────────────────────

export type KeptChat = {
  id: string
  profile: string
  title?: string
  items: ChatItem[]
  /** When it was last seen like this. */
  at: number
}

type KeptChatRow = KeptChat & { key: string; version: string; earlier?: ChatItem[]; generation?: number }

function indexOfRow(items: ChatItem[], row?: string) {
  if (!row) return -1
  const id = row.replace(/^turn-/, '')
  return items.findIndex((item) => item.id === id)
}

/** As it can be shown again: nothing still on its way, and no picture that only lived in the page that sent it. */
function lasting(items: ChatItem[]): ChatItem[] {
  return items.slice(-MAX_ITEMS).flatMap((item): ChatItem[] => {
    if (item.kind === 'next') return []
    // A question that's still open belongs to the live connection. Only it can put it back.
    if ((item.kind === 'approval' || item.kind === 'clarify' || item.kind === 'secret') && item.status === 'pending') return []
    if (item.kind !== 'user') return [item]
    if (item.pending) return []
    const attachments = item.attachments?.map((a) => (a.kind === 'image' && a.url?.startsWith('blob:') ? { ...a, url: undefined } : a))
    return [{ ...item, attachments, images: item.images?.filter((url) => !url.startsWith('blob:')) }]
  })
}

/** Keep a conversation as it stands now. */
export function keepChat(chat: { id: string; profile: string; title?: string; items: ChatItem[] }, reading?: string) {
  // Keep the ordinary end for a fresh visit and, only when needed, the page being read further back.
  const at = indexOfRow(chat.items, reading)
  const earlier = at >= 0 && at < chat.items.length - MAX_ITEMS + 60
  const hermes = hermesOf(chat.profile)
  const on = filedUnder(hermes)
  const of = scopeOf(hermes)
  const saved = generation(of)
  const lines = linesKey(chat.profile)
  const row: KeptChatRow = {
    generation: saved,
    key: on + chat.id,
    id: chat.id,
    profile: chat.profile,
    title: chat.title,
    items: lasting(chat.items),
    earlier: earlier ? lasting(chat.items.slice(Math.max(0, at - 120), at + 120)) : undefined,
    at: Date.now(),
    version: VERSION,
  }
  return run([CHATS, LISTS], 'readwrite', (s, tx) => {
    const lookup = tx.objectStore(LISTS).get(lines) as IDBRequest<KeptList | undefined>
    lookup.onsuccess = () => {
      if (!current(of, saved) || !canKeep(chat.profile)) return
      if (current(of, lookup.result?.generation) && lookup.result?.removed?.includes(chat.id)) return
      s.put(row)
    }
  })
    .then(() => thin(on))
    .catch(() => {})
}

const thinned = new Map<string, number>()

/** Lets go of all but the conversations on one Hermes seen most recently, now and then. */
async function thin(on: string) {
  if (Date.now() - (thinned.get(on) ?? 0) < 60_000) return
  thinned.set(on, Date.now())
  const rows = (await run<KeptChatRow[]>(CHATS, 'readonly', (s) => s.getAll(all(on)))) ?? []
  const old = rows.sort((a, b) => b.at - a.at).slice(MAX_CHATS)
  if (old.length) await run(CHATS, 'readwrite', (s) => old.forEach((row) => void s.delete(row.key)))
}

/**
 * A conversation of an agent's as this device last saw it, if it kept it. Helpers
 * that were out read as sent, no more: whether they're at work now, or have been
 * heard from, is Hermes's to say once it can be asked.
 */
export async function keptChat(id: string, agentId: string, reading?: string): Promise<KeptChat | undefined> {
  const hermes = hermesOf(agentId)
  const key = filedUnder(hermes) + id
  const row = await run<KeptChatRow | undefined>(CHATS, 'readonly', (s) => s.get(key)).catch(() => undefined)
  if (!row || row.profile !== agentId || row.version !== VERSION || !row.items.length) return undefined
  if (!canKeep(agentId) || !current(scopeOf(hermes), row.generation) || deletedChats(agentId)?.has(id)) return undefined
  const shown = row.earlier && indexOfRow(row.earlier, reading) >= 0 ? row.earlier : row.items
  const items = shown.map((i): ChatItem =>
    i.kind === 'helper' && (i.status === 'running' || i.status === 'unheard') ? { ...i, status: 'unasked', line: undefined, endedAt: undefined } : i,
  )
  return { ...row, items }
}

const forgettingChat = new Set<(agent: string, id: string) => void>()

export function onForgetKeptChat(forget: (agent: string, id: string) => void) {
  forgettingChat.add(forget)
  return () => void forgettingChat.delete(forget)
}

/** Delete the transcript and mark its lists in one transaction, even if no line has arrived yet. */
export function forgetKeptChat(id: string, agent: string) {
  const hermes = hermesOf(agent)
  rememberRemoved(agent, [id])
  forgetChatStorage(hermes, id, agent)
  for (const forget of forgettingChat) forget(agent, id)
  const of = scopeOf(hermes)
  const saved = generation(of)
  const prefix = filedUnder(firstHermes())
  const gone = new Set([id])
  const chats = ['chats', agent]
  void run([LISTS, CHATS], 'readwrite', (s, tx) => {
    if (!current(of, saved) || !canKeep(agent)) return
    const copies = tx.objectStore(CHATS)
    const copy = copies.get(filedUnder(hermes) + id) as IDBRequest<KeptChatRow | undefined>
    copy.onsuccess = () => {
      if (copy.result?.profile === agent) copies.delete(copy.result.key)
    }
    // Older previews have one key per offset. Read only this agent's pages.
    const pages = prefix + hashKey([...chats, 'said-before']).slice(0, -1) + ','
    const earlier = s.getAll(all(pages)) as IDBRequest<KeptList[]>
    earlier.onsuccess = () => {
      for (const list of earlier.result) {
        if (list.version !== VERSION || !current(of, list.generation)) continue
        const data = withoutChats(list.queryKey, list.data, gone)
        if (data !== list.data) s.put({ ...list, data })
      }
    }
    for (const queryKey of [chats, [...chats, 'home'], [...chats, 'older'], [...chats, 'archived'], [...chats, 'activity'], ['routine-runs', agent], [...chats, 'said']]) {
      const key = prefix + hashKey(queryKey)
      const kept = s.get(key) as IDBRequest<KeptList | undefined>
      kept.onsuccess = () => {
        const old = kept.result
        const list = old?.version === VERSION && current(of, old.generation) ? old : undefined
        const data = withoutChats(queryKey, list?.data, gone)
        if (queryKey[2] === 'said') {
          const removed = [...new Set([...(list?.removed ?? []), id])]
          s.put({ key, queryKey, at: Date.now(), version: VERSION, of, generation: saved, data, removed })
        } else if (list && data !== list.data) s.put({ ...list, data })
      }
    }
  }).catch(() => {})
}

// ── Forgetting ──────────────────────────────────────────────────────────────

/** Chat names also turn up in lists whose transcripts aren't kept here anymore. */
export function collectChats(ids: Set<string>, key: QueryKey, data: unknown) {
  if (key[0] === 'run-of' && typeof key[2] === 'string') ids.add(key[2])
  if ((!hasChats(key) && key[0] !== 'chat-titles') || !data) return
  const rows = data as { pinned?: { id: string }[]; said?: object; at?: object; pages?: { sessions: { id: string }[] }[] }
  for (const page of rows.pages ?? []) for (const row of page.sessions) ids.add(row.id)
  for (const row of Array.isArray(data) ? data : rows.pinned ?? []) if (row.id) ids.add(row.id)
  for (const id of Object.keys(rows.said ?? rows.at ?? {})) ids.add(id)
}

// A send after a rewind has its own receipt, separate from the waiting messages.
export const recoverySlot = (id: string, profile: string) =>
  scoped('murmur:recovery:', hermesOf(profile)) + JSON.stringify([hermesOf(profile), profile, id])

const draftKeys = ['draft:', 'draft-quote:', 'draft-quotes:']
const chatKeys = [...draftKeys, 'recovery:', 'outbox:', 'chat-pick:', 'stand-in:']

// A chat may never have been opened on this visit. Its draft can even
// predate its first message, so no list or transcript need name it.
function forgetChatStorage(hermes: string | null, id?: string, agent?: string) {
  const prefixes = chatKeys.map((key) => scoped('murmur:' + key, hermes))
  try {
    if (id !== undefined) {
      if (agent) localStorage.removeItem(recoverySlot(id, agent))
      for (const prefix of prefixes) localStorage.removeItem(prefix + id)
      return
    }
    // Removing a key can reorder even the ones before it.
    const remove: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) remove.push(key)
    }
    for (const key of remove) localStorage.removeItem(key)
  } catch {
    // No storage in this window.
  }
}

/** Remove a whole agent in one transaction. Other tabs only need to retire their own reads and writes. */
export async function forgetKeptAgent(agent: string, ids: Set<string>, here: boolean, at?: number) {
  const hermes = hermesOf(agent)
  const of = scopeOf(hermes)
  const valid = stillOn(hermes)
  departed.add(agent)
  listedAt.delete(agent)
  removed.delete(agent)
  // A sleeping tab can get several notices together. Never skip ahead to
  // the latest number on disk before retiring the agent each one names.
  const before = revision(hermes)
  if (here) keepOn(ROSTER_REVISION, hermes, (at ??= rosterRevision(hermes) + 1))
  if (at === before + 1) revisions.set(of, at)
  if (here) {
    // The same Hermes may once have been first, with plain names in its lists.
    const name = profileOf(agent)
    const belongs = (id: unknown) => id === name || id === `${hermes}~${name}`
    await run([LISTS, CHATS], 'readwrite', (lists, tx) => {
      const chats = tx.objectStore(CHATS)
      const copies = chats.getAll(all(filedUnder(hermes))) as IDBRequest<KeptChatRow[]>
      copies.onsuccess = () => {
        if (!valid()) return
        for (const row of copies.result) {
          if (!belongs(row.profile)) continue
          ids.add(row.id)
          chats.delete(row.key)
        }
      }
      const saved = lists.getAll() as IDBRequest<KeptList[]>
      saved.onsuccess = () => {
        if (!valid()) return
        for (const row of saved.result) {
          if (row.of !== of || !belongs(row.queryKey[1])) continue
          collectChats(ids, row.queryKey, row.data)
          for (const id of row.removed ?? []) ids.add(id)
          lists.delete(row.key)
        }
      }
    }).catch(() => {})
  }
  if (!valid()) return
  const seen = keptOn<Record<string, number>>('murmur:seen', hermes)
  try {
    localStorage.removeItem('murmur:chats-tall:' + agent)
    for (const key of draftKeys) {
      localStorage.removeItem(scoped('murmur:' + key, hermes) + profileOf(agent) + ':new')
    }
    for (const id of ids) {
      if (seen) delete seen[id]
      forgetChatStorage(hermes, id, agent)
    }
    if (seen) keepOn('murmur:seen', hermes, seen)
  } catch {
    // No storage in this window.
  }
}

type ForgetServer = (hermes: string, clearStorage: boolean) => void
const forgetting = new Set<ForgetServer>()

/** Let go of any local copies at the same time as the ones on disk. */
export function onForgetKeptFor(forget: ForgetServer) {
  forgetting.add(forget)
  return () => void forgetting.delete(forget)
}

/** Forget a removed or replaced Hermes's conversations, the lists seen while it was first, and its agents' lists. */
export function forgetKeptFor(hermes: string, removedServer = false) {
  forgetListHeights()
  const of = scopeOf(hermes)
  const here = generation(of)
  const next = keptOn<number>(GENERATION, of) ?? here
  if (removedServer && next === here) forgetHermesStorage(hermes)
  generations.set(of, next === here ? here + 1 : next)
  if (next === here) {
    keepOn(GENERATION, of, here + 1)
    forgetChatStorage(hermes)
  }
  for (const agent of removed.keys()) if (hermesOf(agent) === hermes) removed.delete(agent)
  for (const agent of departed) if (hermesOf(agent) === hermes) departed.delete(agent)
  for (const agent of listedAt.keys()) if (hermesOf(agent) === hermes) listedAt.delete(agent)
  revisions.delete(of)
  for (const forget of forgetting) forget(hermes, next === here)
  // Another tab has already cleared the old copy and may have saved the new one.
  if (next !== here) return
  const theirs = filedUnder(hermes)
  for (const store of [LISTS, CHATS]) void run(store, 'readwrite', (s) => void s.delete(all(theirs))).catch(() => {})
  void run(LISTS, 'readwrite', (s) => {
    const each = s.openCursor()
    each.onsuccess = () => {
      const at = each.result
      if (!at) return
      const list = at.value as KeptList
      if (list.of === of || (combined(list.queryKey) && list.servers !== groupServers())) at.delete()
      at.continue()
    }
  }).catch(() => {})
}

/** Forget everything kept, for every Hermes: signing out of Murmur locks them all. */
export function forgetKept() {
  forgetListHeights()
  signedOut = true
  departed.clear()
  listedAt.clear()
  revisions.clear()
  removed.clear()
  return new Promise<void>((resolve) => {
    const done = () => resolve()
    try {
      void opening?.then((open) => open.close()).catch(() => {})
      opening = undefined
      const request = indexedDB.deleteDatabase(DB)
      request.onsuccess = request.onerror = request.onblocked = done
    } catch {
      done()
    }
  })
}
