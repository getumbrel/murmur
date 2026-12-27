// Signing in again, where the sign-in isn't Murmur's own: umbrelOS's login, or whatever else stands in front of it.
//
// It has a page of its own, so this one has to go and come back. What was on its way to an agent is only in this page
// (a message waiting for the connection, its photos, a chat that isn't made yet), so it's put by for the moments in
// between, and goes by itself once the page is back. What each part of the app has to bring along is its own to say
// (`carries`).
//
// It's put by in IndexedDB, which takes files too (their bytes, in a private window of Safari's), under a name only this tab has. Taken out, it's gone: nothing is
// ever sent twice. Left there for longer than a sign-in takes, it's no longer sent by itself.

const DB = 'murmur-carry'
const STORE = 'carried'
const TAB = 'murmur:signing-in'
/** Long enough to look a password up. A message from yesterday isn't sent today without a word. */
const FRESH_MS = 60 * 60_000

type Row = { id: string; at: number; things: Record<string, unknown> }
type Note = { id: string; at: number; messages: string[] }
type Carrier = { take: () => unknown[]; bring: (things: never[]) => void }

const carriers = new Map<string, Carrier>()
/** What's back for parts of the app that aren't here yet. */
const arrived: Row['things'] = {}

/**
 * One part of the app's things: `take` says what's here to bring along, `bring` carries on with it once it's back.
 * `T` has to be plain data and files.
 */
export function carries<T>(name: string, carrier: { take: () => T[]; bring: (things: T[]) => void }) {
  carriers.set(name, carrier)
  // Its screen came after what it's to carry on with. (Once all of its own file has run.)
  const mine = arrived[name] as T[] | undefined
  delete arrived[name]
  if (mine) setTimeout(() => carrier.bring(mine))
}

/** (A browser can leave its database hanging. Signing in doesn't wait for that.) */
const soon = <T>(work: Promise<T>) =>
  Promise.race([work, new Promise<never>((_, fail) => setTimeout(() => fail(new Error('Too slow')), 3000))])

async function run<T>(work: (store: IDBObjectStore) => IDBRequest<T> | void) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB, 1)
    request.onupgradeneeded = () => void request.result.createObjectStore(STORE, { keyPath: 'id' })
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite')
      const request = work(tx.objectStore(STORE))
      tx.oncomplete = () => resolve(request ? request.result : undefined)
      tx.onerror = tx.onabort = () => reject(tx.error)
    })
  } finally {
    db.close()
  }
}

type Packed = { packed: ArrayBuffer; name: string; type: string; lastModified: number }

/** The same things, with each file as plain bytes. */
async function packed(thing: unknown): Promise<unknown> {
  if (thing instanceof File) {
    const { name, type, lastModified } = thing
    return { packed: await thing.arrayBuffer(), name, type, lastModified } satisfies Packed
  }
  if (Array.isArray(thing)) return Promise.all(thing.map(packed))
  if (!thing || typeof thing !== 'object') return thing
  return Object.fromEntries(await Promise.all(Object.entries(thing).map(async ([key, value]) => [key, await packed(value)])))
}

function unpacked(thing: unknown): unknown {
  if (!thing || typeof thing !== 'object' || thing instanceof File) return thing
  if (Array.isArray(thing)) return thing.map(unpacked)
  if ('packed' in thing) {
    const { packed, name, type, lastModified } = thing as Packed
    return new File([packed], name, { type, lastModified })
  }
  return Object.fromEntries(Object.entries(thing).map(([key, value]) => [key, unpacked(value)]))
}

/** What this tab put by before it went to sign in, if that was just now. */
function readNote(): Note | undefined {
  try {
    const note = JSON.parse(sessionStorage.getItem(TAB) ?? 'null') as Note | null
    return note && Date.now() - note.at < FRESH_MS ? note : undefined
  } catch {
    return undefined
  }
}

const forgetNote = () => {
  try {
    sessionStorage.removeItem(TAB)
  } catch {
    // Nowhere to have noted it.
  }
}

const note = readNote()
const messages = new Set(note?.messages)

/** Whether a message goes by itself now that the page is back: its chat leaves it be. */
export const isCarried = (messageId: string) => messages.has(messageId)
/** It can't after all: its chat gives its words back. */
export const notCarried = (messageId: string) => void messages.delete(messageId)

/** Go and sign in. `messages`: the ones a chat keeps in its outbox too (state/outbox.ts), which would otherwise give their words back. */
export async function signInAgain() {
  const things: Row['things'] = {}
  for (const [name, { take }] of carriers) {
    const mine = take()
    if (mine.length) things[name] = mine
  }
  if (Object.keys(things).length) {
    const id = Math.random().toString(36).slice(2)
    const at = Date.now()
    const messages = ((things.messages ?? []) as { id: string }[]).map((m) => m.id)
    const put = (row: Row) => soon(run((store) => store.put(row)))
    try {
      await put({ id, at, things }).catch(async () => put({ id, at, things: (await packed(things)) as Row['things'] }))
      sessionStorage.setItem(TAB, JSON.stringify({ id, at, messages } satisfies Note))
    } catch {
      // Nowhere to put it by: a chat's words still come back in its box.
    }
  }
  location.reload()
}

let back = false

/** The page is up: whatever it put by goes on its way. Call once the app is. */
export async function bringBack() {
  if (back) return
  back = true
  forgetNote()
  const row =
    note &&
    (await soon(
      run<Row | undefined>((store) => {
        const request = store.get(note.id)
        request.onsuccess = () => void store.delete(note.id)
        return request
      }),
    ).catch(() => undefined))
  if (!row) messages.clear()
  for (const [name, things] of Object.entries((unpacked(row?.things) ?? {}) as Row['things'])) {
    const carrier = carriers.get(name)
    if (carrier) carrier.bring(things as never[])
    else arrived[name] = things
  }
  void letGo().catch(() => {})
}

/** What a tab closed at the sign-in never came back for. */
async function letGo() {
  const known = await indexedDB.databases?.()
  if (known && !known.some((db) => db.name === DB)) return
  await run((store) => {
    const each = store.openCursor()
    each.onsuccess = () => {
      const at = each.result
      if (!at) return
      if (Date.now() - (at.value as Row).at > FRESH_MS) at.delete()
      at.continue()
    }
  })
}
