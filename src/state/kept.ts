// What this device keeps of what it has seen, so Murmur has something to show
// when its server or Hermes can't be reached: the lists of chats (who said
// what last, which are pinned, what routines found) and the conversations
// opened here lately, as they stood. The roster is kept the same way, in
// local storage, so it's there before anything is drawn (state/agents.ts).
//
// Nothing is ever answered from here while Hermes can answer: a kept list is
// shown and asked for afresh at once, and a kept conversation only stands in
// while the real one can't be read. A conversation is filed under the Hermes
// it's on. A list is filed under the Hermes that was first when it was seen,
// whose agents go by their plain names in it (hermes/instance.ts), and notes
// the Hermes whose agent it's about. Signing out of Murmur forgets all of it,
// removing a Hermes forgets its own, and deleting a chat forgets that chat
// and what it last said (as deleting an agent does all its chats last said).

import { hashKey, type Query, type QueryClient, type QueryKey } from '@tanstack/react-query'
import { firstHermes, hermesOf, scopeOf } from '@/hermes/instance'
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

async function run<T>(store: string, mode: IDBTransactionMode, work: (s: IDBObjectStore) => IDBRequest<T> | void) {
  const tx = (await db()).transaction(store, mode)
  return new Promise<T | undefined>((resolve, reject) => {
    let request: IDBRequest<T> | void
    try {
      request = work(tx.objectStore(store))
    } catch (error) {
      // Something that can't be stored (a function, a DOM node) slipped into what was handed over.
      return reject(error)
    }
    tx.oncomplete = () => resolve(request ? request.result : undefined)
    tx.onerror = tx.onabort = () => reject(tx.error)
  })
}

// ── Lists ───────────────────────────────────────────────────────────────────

type KeptList = {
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
 * last moved, its routines and what they found, and groups. Named by the
 * first word of their key. Nothing private beyond what Home already shows
 * (no memory, passwords, email or apps).
 */
const LISTED = new Set([
  'chats',
  'routines',
  'routine-runs',
  'routine-job-runs',
  'routine-finding',
  'run-of',
  'routine-run-result',
  'groups',
  'group-summaries',
])

const listed = (query: Query) => LISTED.has(String(query.queryKey[0]))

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

/** The Hermes a list is about: its agent's (each key names one after its kind), or the first. */
const aboutHermes = (key: QueryKey) => (typeof key[1] === 'string' ? hermesOf(key[1]) : firstHermes())

/**
 * Puts back the lists this device kept, and keeps them as Hermes answers from
 * here on. A kept list has no time (`updatedAt: 0`), like the kept roster: it's
 * shown, asked for at once, and replaced by the answer. One Hermes has
 * already answered is left alone. Call once, with the app's query client.
 */
export function keepLists(qc: QueryClient) {
  void run<KeptList[]>(LISTS, 'readonly', (s) => s.getAll(all(filedUnder(firstHermes()))))
    .then((lists) => {
      const stale: string[] = []
      for (const list of lists ?? []) {
        if (list.version !== VERSION || Date.now() - list.at > LIST_LIFE_MS) stale.push(list.key)
        else if (qc.getQueryData(list.queryKey) === undefined) qc.setQueryData(list.queryKey, list.data, { updatedAt: 0 })
      }
      if (stale.length) void run(LISTS, 'readwrite', (s) => stale.forEach((key) => void s.delete(key))).catch(() => {})
    })
    .catch(() => {})

  const waiting = new Map<string, ReturnType<typeof setTimeout>>()
  qc.getQueryCache().subscribe((event) => {
    const { query } = event
    // A list that's let go of isn't written down after it went (what a deleted agent's chats last said, state/said.ts).
    if (event.type === 'removed') {
      clearTimeout(waiting.get(query.queryHash))
      waiting.delete(query.queryHash)
      return
    }
    if (event.type !== 'updated' || event.action.type !== 'success') return
    // Only what Hermes said: a kept list put back above has no time.
    if (!listed(query) || !query.state.dataUpdatedAt || query.state.data === undefined) return
    if (passing(query)) return
    clearTimeout(waiting.get(query.queryHash))
    waiting.set(
      query.queryHash,
      setTimeout(() => {
        waiting.delete(query.queryHash)
        // (It may have given way to one that's passing while this waited.)
        if (query.state.data === undefined || passing(query)) return
        const list: KeptList = {
          key: filedUnder(firstHermes()) + query.queryHash,
          queryKey: query.queryKey,
          data: query.state.data,
          at: Date.now(),
          version: VERSION,
          of: scopeOf(aboutHermes(query.queryKey)),
        }
        void run(LISTS, 'readwrite', (s) => void s.put(list)).catch(() => {})
      }, 800),
    )
  })
}

/**
 * Changes a list where it's kept, now and not when its next answer comes:
 * what was deleted on this device leaves this device with it. `change` is
 * given what's kept and gives back what to keep in its place, or nothing to
 * keep none of it. A list that isn't kept is left alone.
 */
export function rewriteKeptList<T>(queryKey: QueryKey, change: (data: T) => T | undefined) {
  const key = filedUnder(firstHermes()) + hashKey(queryKey)
  void run(LISTS, 'readwrite', (s) => {
    const kept = s.get(key) as IDBRequest<KeptList | undefined>
    kept.onsuccess = () => {
      const list = kept.result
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

type KeptChatRow = KeptChat & { key: string; version: string }

/** As it can be shown again: nothing still on its way, and no picture that only lived in the page that sent it. */
function lasting(items: ChatItem[]): ChatItem[] {
  return items.slice(-MAX_ITEMS).flatMap((item): ChatItem[] => {
    if (item.kind === 'next') return []
    if (item.kind !== 'user') return [item]
    if (item.pending) return []
    const attachments = item.attachments?.map((a) => (a.kind === 'image' && a.url?.startsWith('blob:') ? { ...a, url: undefined } : a))
    return [{ ...item, attachments, images: item.images?.filter((url) => !url.startsWith('blob:')) }]
  })
}

/** Keep a conversation as it stands now. */
export function keepChat(chat: { id: string; profile: string; title?: string; items: ChatItem[] }) {
  const on = filedUnder(hermesOf(chat.profile))
  const row: KeptChatRow = {
    key: on + chat.id,
    id: chat.id,
    profile: chat.profile,
    title: chat.title,
    items: lasting(chat.items),
    at: Date.now(),
    version: VERSION,
  }
  return run(CHATS, 'readwrite', (s) => void s.put(row))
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
export async function keptChat(id: string, agentId: string): Promise<KeptChat | undefined> {
  const key = filedUnder(hermesOf(agentId)) + id
  const row = await run<KeptChatRow | undefined>(CHATS, 'readonly', (s) => s.get(key)).catch(() => undefined)
  if (!row || row.version !== VERSION || !row.items.length) return undefined
  const items = row.items.map((i): ChatItem =>
    i.kind === 'helper' && (i.status === 'running' || i.status === 'unheard') ? { ...i, status: 'unasked', line: undefined, endedAt: undefined } : i,
  )
  return { ...row, items }
}

/** A chat of an agent's was deleted: its kept copy goes too. */
export function forgetKeptChat(id: string, agentId: string) {
  const key = filedUnder(hermesOf(agentId)) + id
  void run(CHATS, 'readwrite', (s) => void s.delete(key)).catch(() => {})
}

// ── Forgetting ──────────────────────────────────────────────────────────────

/** Forget what was kept for one Hermes (it was removed): its conversations, the lists seen while it was first, and its agents' lists. */
export function forgetKeptFor(hermes: string) {
  const theirs = filedUnder(hermes)
  for (const store of [LISTS, CHATS]) void run(store, 'readwrite', (s) => void s.delete(all(theirs))).catch(() => {})
  const of = scopeOf(hermes)
  void run(LISTS, 'readwrite', (s) => {
    const each = s.openCursor()
    each.onsuccess = () => {
      const at = each.result
      if (!at) return
      if ((at.value as KeptList).of === of) at.delete()
      at.continue()
    }
  }).catch(() => {})
}

/** Forget everything kept, for every Hermes: signing out of Murmur locks them all. */
export function forgetKept() {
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
