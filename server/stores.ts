// Where Murmur's own apps can be got yet: whether each store's link
// (APP_STORE_LINKS, shared/native-app.ts) leads anywhere. Until one does, the
// app says nothing about the apps (src/features/get-app/where.ts), and the
// moment one does, that store is offered and its arrival announced once
// (src/features/whats-new/), with no new Murmur release.
//
//   GET  /murmur/stores                      → Stores
//   POST /murmur/stores {announced: [store]} → Stores, with those stores' arrival announced (never taken back)
//
// The check: one plain GET of each link not yet known to be open, sent nowhere
// else, with no cookies and nothing about this Murmur but a user agent of
// "Murmur", and redirects not followed. 2xx or 3xx is open (a published app's
// link sends on to its store); any other answer isn't yet; no answer at all
// (offline, a timeout) changes nothing. Shortly after start, then every six
// hours or so, only for the stores not yet open. A store found open is
// written down in DATA_DIR/stores.json and never asked about again; once
// both are, the checks stop for good.
//
// `MURMUR_APP_STORES` answers in place of the check, which then never runs:
// `ios`, `android`, both (comma-separated), or `none` (or empty) for neither.
//
// A brand-new Murmur that finds a store already open the first time it hears
// back about it doesn't announce it: everything there is new, and its own
// first steps say so. To tell, the record is made on the first start that has
// this module, before setup.ts touches the data folder (as news.ts does).

import type http from 'node:http'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dataDir, setting } from './config.ts'
import { readJson, sendJson } from './http.ts'
import { APP_STORE_LINKS, type AppStore } from '../shared/native-app.ts'

export type ByStore = Record<AppStore, boolean>
/** What the app is told: which stores are open, and which of their arrivals have been announced. */
export type Stores = { open: ByStore; announced: ByStore }

const STORES = Object.keys(APP_STORE_LINKS) as AppStore[]
const isStore = (value: unknown): value is AppStore => typeof value === 'string' && (STORES as string[]).includes(value)

/** As kept. `unasked`: on a brand-new Murmur, the stores it hasn't heard back about yet (one found open then is announced quietly). */
type Saved = { open?: AppStore[]; announced?: AppStore[]; unasked?: AppStore[] }

export const FIRST_MS = 20_000
export const EVERY_MS = 6 * 60 * 60_000
/** Each wait is this much longer or shorter, at random, so Murmurs started together don't ask together. */
const JITTER = 0.2
const TIMEOUT_MS = 10_000
/** As Murmur is opened: asked again unless it was within this, and the answer waited for no longer than this. */
const OPENED_GAP_MS = 30_000
const OPENED_WAIT_MS = 2_500

/** `MURMUR_APP_STORES`: null when it isn't set (then the links are checked), else the stores it names. */
export function storesSaid(value: string | undefined): AppStore[] | null {
  if (value === undefined) return null
  const words = value.split(',').map((word) => word.trim().toLowerCase())
  return STORES.filter((store) => words.includes(store))
}

/** One link: true for open, false for not yet, null for no answer. */
export async function linkOpen(url: string, { fetch: get = fetch, timeoutMs = TIMEOUT_MS }: { fetch?: typeof fetch; timeoutMs?: number } = {}) {
  try {
    const res = await get(url, {
      method: 'GET',
      redirect: 'manual',
      credentials: 'omit',
      cache: 'no-store',
      headers: { 'user-agent': 'Murmur' },
      signal: AbortSignal.timeout(timeoutMs),
    })
    void res.body?.cancel().catch(() => {})
    return res.status >= 200 && res.status < 400
  } catch {
    return null
  }
}

export type Deps = {
  /** Where the record is kept. */
  file: () => string
  /** Whether this data folder was used before there was a record: then it's an update, not a fresh install. */
  usedBefore: () => boolean
  /** `MURMUR_APP_STORES`, as set (undefined when it isn't). */
  said: () => string | undefined
  /** Each store's link (the tests point these at a server of their own). */
  links?: Record<AppStore, string>
  fetch?: typeof fetch
  /** How long after start the first check is, and between checks after that (each give or take a fifth). */
  firstMs?: number
  everyMs?: number
  random?: () => number
  now?: () => number
}

const by = (stores: AppStore[] = []): ByStore => Object.fromEntries(STORES.map((s) => [s, stores.includes(s)])) as ByStore

export function createStores(deps: Deps) {
  const links = deps.links ?? APP_STORE_LINKS
  const random = deps.random ?? Math.random
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let checking: Promise<void> | null = null
  const now = deps.now ?? Date.now
  /** When the links were last asked. */
  let asked = -Infinity

  const read = (): Saved => {
    try {
      const saved = JSON.parse(readFileSync(deps.file(), 'utf8')) as Saved | null
      if (!saved || typeof saved !== 'object') return {}
      const list = (value: unknown) => (Array.isArray(value) ? STORES.filter((s) => value.includes(s)) : undefined)
      return { open: list(saved.open), announced: list(saved.announced), unasked: list(saved.unasked) }
    } catch {
      return {}
    }
  }

  /** Atomic, owner-only, like every file in the data folder. */
  const write = (saved: Saved) => {
    const path = deps.file()
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(saved) + '\n', { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, path)
  }
  const keep = (saved: Saved) => {
    try {
      write(saved)
    } catch (error) {
      console.warn(`Murmur: couldn’t keep where the apps are in ${deps.file()} (${(error as Error).message}).`)
    }
  }

  const said = () => storesSaid(deps.said())
  const open = (): AppStore[] => said() ?? read().open ?? []

  /** What was heard of each store (true, false, or null for nothing): open ones kept, and a brand-new Murmur's first answers announced quietly. */
  const heard = (answers: Partial<Record<AppStore, boolean | null>>, { record }: { record: boolean }) => {
    const saved = read()
    const opened = new Set(saved.open)
    const announced = new Set(saved.announced)
    const unasked = new Set(saved.unasked)
    for (const store of STORES) {
      const answer = answers[store]
      if (answer === undefined || answer === null) continue
      if (answer && record) opened.add(store)
      if (unasked.has(store)) {
        unasked.delete(store)
        if (answer) announced.add(store)
      }
    }
    keep({ open: [...opened], announced: [...announced], ...(unasked.size && { unasked: [...unasked] }) })
  }

  /** Asks about each store not yet open, once at a time. */
  const check = () =>
    (checking ??= (async () => {
      asked = now()
      try {
        const asking = STORES.filter((store) => !(read().open ?? []).includes(store))
        const answers = await Promise.all(asking.map((store) => linkOpen(links[store], { fetch: deps.fetch })))
        if (stopped) return
        heard(Object.fromEntries(asking.map((store, i) => [store, answers[i]])), { record: true })
      } finally {
        checking = null
      }
    })())

  const wait = (ms: number) => Math.round(ms * (1 - JITTER + random() * JITTER * 2))
  const done = () => STORES.every((store) => (read().open ?? []).includes(store))
  const schedule = (ms: number) => {
    if (stopped || done()) return
    timer = setTimeout(() => {
      timer = null
      void check().finally(() => schedule(wait(deps.everyMs ?? EVERY_MS)))
    }, ms)
    timer.unref?.()
  }

  const answer = (): Stores => ({ open: by(open()), announced: by(read().announced) })

  return {
    /** Once, as the server starts: makes the record if there isn't one, then checks in the background (unless told). */
    start() {
      stopped = false
      if (!existsSync(deps.file())) keep(deps.usedBefore() ? {} : { unasked: [...STORES] })
      const told = said()
      // Told is as good as heard: a brand-new Murmur told a store is open doesn't announce it either.
      if (told) return void heard(by(told), { record: false })
      schedule(wait(deps.firstMs ?? FIRST_MS))
    },

    stop() {
      stopped = true
      if (timer) clearTimeout(timer)
      timer = null
    },

    /** Asks now (the tests). */
    check,

    /**
     * As Murmur is opened: asks again, so an app that came out an hour ago is
     * there now and not at the next check, and waits a moment for the answer
     * so this very page has it. Not when told, when both are out, or when
     * asked a moment ago (a page asks a few times as it loads).
     */
    async opened(waitMs = OPENED_WAIT_MS) {
      if (stopped || said() || done()) return
      if (!checking && now() - asked < OPENED_GAP_MS) return
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([check().catch(() => {}), new Promise<void>((over) => (timer = setTimeout(over, waitMs)))])
      clearTimeout(timer)
    },

    open: () => by(open()),
    get: answer,

    /** These stores' arrival has been announced. The record never moves back. */
    announce(stores: AppStore[]): Stores {
      const saved = read()
      keep({ ...saved, announced: [...new Set([...(saved.announced ?? []), ...stores])] })
      return answer()
    },
  }
}

// ── Murmur's own ────────────────────────────────────────────────────────────

let stores: ReturnType<typeof createStores> | null = null

/** What a test may put in place of the real links and timing (startServer's `stores`). */
export type StoresOptions = Pick<Deps, 'links' | 'fetch' | 'firstMs' | 'everyMs' | 'random' | 'now'>

/** Called once the server's settings are known, before anything else writes to the data folder (as news.ts is). */
export function startStores(options: StoresOptions = {}) {
  stores?.stop()
  stores = createStores({
    ...options,
    file: () => join(dataDir(), 'stores.json'),
    usedBefore: () => existsSync(join(dataDir(), 'murmur.json')),
    said: () => setting('MURMUR_APP_STORES'),
  })
  stores.start()
}

export function stopStores() {
  stores?.stop()
  stores = null
}

/** As a page asks where Devices stand, which it does when it opens: a fresh look at the links first. */
export const storesOpened = () => stores?.opened()

/** Which stores are open, for `/murmur/anywhere` (none, before the server has started this). */
export const storesOpen = (): ByStore => stores?.open() ?? by()

export async function handleStores(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (path !== '/murmur/stores') return false
  if (!stores) {
    sendJson(res, 503, { error: 'starting' })
    return true
  }
  if (req.method === 'GET') {
    sendJson(res, 200, stores.get())
    return true
  }
  if (req.method !== 'POST') return false
  const body = (await readJson(req, 1024).catch(() => ({}))) as { announced?: unknown }
  const list = Array.isArray(body?.announced) ? body.announced : null
  if (!list || !list.length || !list.every(isStore)) {
    sendJson(res, 422, { error: 'Say which stores.' })
    return true
  }
  try {
    sendJson(res, 200, stores.announce(list))
  } catch {
    sendJson(res, 500, { error: 'Couldn’t keep it.' })
  }
  return true
}
