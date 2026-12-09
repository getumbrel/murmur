// What's new in Murmur, seen once per Murmur rather than once per browser.
//
//   GET  /murmur/news             → {seen, fresh}: the last release whose news was seen here
//   POST /murmur/news {version}   → {seen, fresh}: its news has been seen (the record never moves back)
//
// The app keeps the slides (src/features/whats-new/releases.ts) and decides
// what to show; this only remembers, in DATA_DIR/news.json, so a person who
// saw them on their phone isn't shown them again on their computer.
//
// A brand-new Murmur never sees news: everything in it is new. An existing one
// that's updated into a release with slides sees them once. To tell the two
// apart, the record is made on the first start that has this module, before
// anything else touches the data folder (app.ts calls startNews ahead of
// setup.ts): every Murmur that has ever started has left a murmur.json there
// (setup.ts notes its first start in it), so a folder without one is a fresh
// install, and a folder with one but no news.json is an update from a Murmur
// that predates the news. Fresh is written down as such rather than as a
// version, since the server doesn't know which release the app it serves is
// (a development server has no version.json): the app's first visit records
// its own version, and until then nothing is shown.

import type http from 'node:http'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { dataDir } from './config.ts'
import { readJson, sendJson } from './http.ts'
import { olderThan } from '../shared/native-app.ts'

/** What the app is told. `seen`: the last release whose news was seen, null when none has been yet. */
export type News = { seen: string | null; fresh: boolean }

type Saved = { seen?: string | null; fresh?: true }

export type Deps = {
  /** Where the record is kept. */
  file: () => string
  /** Whether this data folder was used before there was a record: then it's an update, not a fresh install. */
  usedBefore: () => boolean
}

const VERSION = /^[\w.+-]{1,32}$/

export function createNews({ file, usedBefore }: Deps) {
  const read = (): Saved | null => {
    try {
      const saved = JSON.parse(readFileSync(file(), 'utf8')) as unknown
      return saved && typeof saved === 'object' ? (saved as Saved) : {}
    } catch {
      return null
    }
  }

  /** Atomic, owner-only, like every file in the data folder. */
  const write = (saved: Saved) => {
    const path = file()
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(saved) + '\n', { mode: 0o600 })
    chmodSync(tmp, 0o600)
    renameSync(tmp, path)
  }

  const answer = (saved: Saved | null): News => ({
    seen: typeof saved?.seen === 'string' && VERSION.test(saved.seen) ? saved.seen : null,
    fresh: saved?.fresh === true,
  })

  return {
    /** Once, as the server starts: makes the record, fresh or updated, if there isn't one. */
    start() {
      if (existsSync(file())) return
      try {
        write(usedBefore() ? { seen: null } : { fresh: true })
      } catch (error) {
        console.warn(`Murmur: couldn’t keep what’s new in ${file()} (${(error as Error).message}).`)
      }
    },

    get: (): News => answer(read()),

    /** `version`'s news has been seen. An older one (a tab left open from before an update) changes nothing. */
    see(version: string): News {
      const now = answer(read())
      const seen = now.seen && !olderThan(now.seen, version) ? now.seen : version
      write({ seen })
      return { seen, fresh: false }
    },
  }
}

// ── Murmur's own ────────────────────────────────────────────────────────────

let news: ReturnType<typeof createNews> | null = null

/** Called once the server's settings are known, before anything else writes to the data folder. */
export function startNews() {
  news = createNews({
    file: () => join(dataDir(), 'news.json'),
    usedBefore: () => existsSync(join(dataDir(), 'murmur.json')),
  })
  news.start()
}

export async function handleNews(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (path !== '/murmur/news') return false
  if (!news) startNews()
  if (req.method === 'GET') {
    sendJson(res, 200, news!.get())
    return true
  }
  if (req.method !== 'POST') return false
  const body = (await readJson(req).catch(() => ({}))) as { version?: unknown }
  const version = typeof body.version === 'string' ? body.version.trim() : ''
  if (!VERSION.test(version)) {
    sendJson(res, 422, { error: 'Say which version.' })
    return true
  }
  try {
    sendJson(res, 200, news!.see(version))
  } catch {
    sendJson(res, 500, { error: 'Couldn’t keep it.' })
  }
  return true
}
