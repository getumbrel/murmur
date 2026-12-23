// What each agent made, kept by Murmur's server so the app gets it in one small
// answer, the same on every device.
//
//   GET /murmur/made?agent=<profile>  → {made: [<Made>, …], reading}: newest first
//
// Hermes keeps no list of what its agents made, only their chats, so this
// reads each chat once (shared/made.ts finds what was handed over in it) and
// again only when it's changed, by its last activity. A request answers with
// what's known and goes to look for chats that changed since (at most every
// few seconds per agent); `reading` says it's still at it, and the app asks
// again shortly. The first look waits a moment for an answer, so an agent
// with a few chats never shows an empty shelf that then fills.
//
// Only what can still be opened is listed: a chat that's been deleted takes
// its things with it, and a file that's gone from where its agent works (the
// Hermes host, or a machine it works on over SSH) drops out when it's next
// looked at (each new one at once, all of them every hour).
//
// What's kept is where the files are and the words that asked for them, per
// Hermes, in DATA_DIR/made/<hermes>.json: readable by Murmur alone, behind
// Murmur's sign-in, gone with its Hermes.

import type http from 'node:http'
import { createHash } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { madeIn, type Made, type MadeRow } from '../shared/made.ts'
import { dataDir } from './config.ts'
import { hermesById, requestTarget } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { sendJson } from './http.ts'

export type { Made }

/** A chat as Hermes lists it. */
type ChatRow = {
  id: string
  resolved_id?: string
  title?: string | null
  source?: string | null
  last_active?: number | null
  started_at?: number | null
  message_count?: number | null
}

/** The little of a Hermes this needs. */
export type MadeHermes = Pick<Hermes, 'read' | 'send' | 'peek'>

export type MadeDeps = {
  hermes: (connection: string) => MadeHermes | null
  /** Where a Hermes's list is kept between restarts. */
  file: (connection: string) => string
  now?: () => number
}

type Chat = { seen: number; items: Made[] }
type Agent = { chats: Record<string, Chat>; files: number }
type Saved = { agents: Record<string, Agent> }

/** Looked again for chats that changed, at most this often per agent. */
export const LOOK_MS = 4000
/** Every file looked for again this often, to drop the ones Hermes has cleared away. */
export const FILES_MS = 60 * 60_000
/** How long the first answer waits for a first look to finish. */
export const FIRST_MS = 1500
/** Chats listed per page, and how many pages at most: the newest few thousand chats. */
const PAGE = 100
const PAGES = 30
/** A chat's transcript, a page at a time, and how far back into a very long one. */
const ROWS = 500
const ROW_PAGES = 20
/** Chats read side by side, so Hermes is never swamped. */
const READERS = 3
/** What an answer holds at most. */
export const MOST = 3000

// Murmur's own chat list leaves out Hermes's plumbing; a routine's runs count here.
const NOT_CHATS = 'kanban,tool,oneshot'
/** Hermes Desktop's chat for the agent's messaging apps, hidden from Hermes's list. */
const BOT_CHAT = 'Bot Chat'
const PROFILE = /^[A-Za-z0-9_-]{1,64}$/
/**
 * What Hermes answers for a file it can't hand over: not found, or, from an
 * agent working on a machine over SSH, not a file (a file deleted from a
 * folder that's still there). Anything else, a refused sign-in or a machine
 * that's down, says nothing about the file.
 */
const GONE = new Set([400, 404])
const q = encodeURIComponent

const activeAt = (row: ChatRow) => row.last_active ?? row.started_at ?? 0
/** Group plumbing: each member's side of a group, which the group shows. */
const plumbing = (row: ChatRow) => (row.title ?? '').startsWith('Group: ')
/** A map with nothing in it to begin with, so an agent called "constructor" is just an agent. */
const bare = <T>(from?: Record<string, T>) => Object.assign(Object.create(null) as Record<string, T>, from)
/** A page of a transcript in reading order (an older Hermes gave its latest pages newest first). */
function inOrder(rows: MadeRow[]) {
  const [first, end] = [rows[0], rows.at(-1)]
  const backwards = first && end && (first.id ?? 0) > (end.id ?? 0) && (first.timestamp ?? 0) > (end.timestamp ?? 0)
  return backwards ? rows.reverse() : rows
}

export function createMade(deps: MadeDeps) {
  const now = deps.now ?? Date.now
  const kept = new Map<string, Saved>()
  const flights = new Map<string, Promise<void>>()
  const looked = new Map<string, number>()
  const saving = new Map<string, ReturnType<typeof setTimeout>>()

  // ── Keeping ───────────────────────────────────────────────────────────────

  function of(connection: string): Saved {
    let saved = kept.get(connection)
    if (saved) return saved
    try {
      const raw = JSON.parse(readFileSync(deps.file(connection), 'utf8')) as Partial<Saved>
      const agents = raw.agents && typeof raw.agents === 'object' ? raw.agents : {}
      saved = {
        agents: bare(Object.fromEntries(Object.entries(agents).map(([k, a]) => [k, { ...a, chats: bare(a.chats) }]))),
      }
    } catch {
      saved = { agents: bare() }
    }
    kept.set(connection, saved)
    return saved
  }

  // Its files were just looked for, each as it was found.
  const agentIn = (saved: Saved, profile: string): Agent => (saved.agents[profile] ??= { chats: bare(), files: now() })

  function save(connection: string) {
    const saved = kept.get(connection)
    if (!saved) return
    const file = deps.file(connection)
    try {
      mkdirSync(join(file, '..'), { recursive: true, mode: 0o700 })
      const tmp = `${file}.tmp`
      writeFileSync(tmp, JSON.stringify(saved), { mode: 0o600 })
      chmodSync(tmp, 0o600)
      renameSync(tmp, file)
    } catch (error) {
      console.error(`Couldn’t save ${file}:`, error instanceof Error ? error.message : error)
    }
  }

  /** Saved soon: a first look writes once, not once a chat. */
  function saveSoon(connection: string) {
    if (saving.has(connection)) return
    saving.set(
      connection,
      setTimeout(() => {
        saving.delete(connection)
        save(connection)
      }, 400),
    )
  }

  // ── Reading Hermes ────────────────────────────────────────────────────────

  /** Every chat of the agent's, newest first; `whole` when that's all of them. */
  async function chatsOf(hermes: MadeHermes, profile: string): Promise<{ rows: ChatRow[]; whole: boolean } | null> {
    const rows: ChatRow[] = []
    for (let page = 0; page < PAGES; page++) {
      const res = await hermes.read<{ sessions?: ChatRow[] }>(
        `/api/sessions?profile=${q(profile)}&limit=${PAGE}&offset=${page * PAGE}&order=recent&min_messages=1&archived=include&exclude_sources=${NOT_CHATS}`,
        10_000,
      )
      if (!res) return page ? { rows, whole: false } : null
      const sessions = res.sessions ?? []
      rows.push(...sessions)
      if (sessions.length < PAGE) return { rows: await withBotChat(hermes, profile, rows), whole: true }
    }
    return { rows: await withBotChat(hermes, profile, rows), whole: false }
  }

  /** The agent's messaging apps talk in a chat Hermes hides from its list: things made there count too. */
  async function withBotChat(hermes: MadeHermes, profile: string, rows: ChatRow[]) {
    const [found] = (await hermes.peek([['session.list', { profile, title: BOT_CHAT, include_hidden: true }]])) as [
      { sessions?: ChatRow[] } | null,
    ]
    const row = found?.sessions?.find((s) => s.title === BOT_CHAT && (s.message_count ?? 0) > 0)
    if (!row) return rows
    const id = row.resolved_id || row.id
    return rows.some((r) => r.id === id) ? rows : [...rows, { ...row, id }]
  }

  /**
   * A chat's transcript, oldest first: all of it, or the newest of a very long
   * one. Null when Hermes didn't give all of that: half a chat would lose the
   * rest's things until it next changed.
   */
  async function rowsOf(hermes: MadeHermes, profile: string, chat: string): Promise<MadeRow[] | null> {
    const pages: MadeRow[][] = []
    for (let page = 0; page < ROW_PAGES; page++) {
      const res = await hermes.read<{ messages?: MadeRow[] }>(
        `/api/sessions/${q(chat)}/messages?profile=${q(profile)}&order=latest&limit=${ROWS}&offset=${page * ROWS}&include_compacted=true&inline_images=false`,
        15_000,
      )
      if (!res) return null
      const rows = res.messages ?? []
      pages.unshift(inOrder(rows))
      if (rows.length < ROWS) break
    }
    return pages.flat()
  }

  /** Whether the file's still there to open. Only Hermes saying it isn't counts: a Hermes that didn't answer proves nothing. */
  async function there(hermes: MadeHermes, profile: string, item: Made) {
    const path = `/api/fs/download?path=${q(item.path)}&profile=${q(profile)}&session_id=${q(item.chat)}`
    try {
      const { status } = await hermes.send('HEAD', path, undefined, 8000)
      return !GONE.has(status)
    } catch {
      return true
    }
  }

  // All the agents on a Hermes share its readers. Take another turn for
  // each chat so one long history can't hold up every other agent.
  const readers = new WeakMap<Saved, { busy: number; waiting: (() => void)[] }>()
  async function inTurn<T>(saved: Saved, work: () => Promise<T>) {
    const queue = readers.get(saved) ?? { busy: 0, waiting: [] }
    readers.set(saved, queue)
    if (queue.busy < READERS) queue.busy++
    else await new Promise<void>(go => queue.waiting.push(go))
    try {
      return await work()
    } finally {
      const next = queue.waiting.shift()
      if (next) next()
      else queue.busy--
    }
  }

  async function each<T>(saved: Saved, list: T[], work: (item: T) => Promise<void>) {
    let next = 0
    await Promise.all(
      Array.from({ length: Math.min(READERS, list.length) }, async () => {
        while (next < list.length) {
          const item = list[next++]
          await inTurn(saved, () => work(item))
        }
      }),
    )
  }

  // ── Looking ───────────────────────────────────────────────────────────────

  async function look(connection: string, profile: string) {
    const hermes = deps.hermes(connection)
    if (!hermes) return
    // Kept only while its Hermes is: one removed while this looks isn't written back.
    const saved = of(connection)
    const keep = () => kept.get(connection) === saved && saveSoon(connection)
    const listed = await inTurn(saved, () => kept.get(connection) === saved ? chatsOf(hermes, profile) : Promise.resolve(null))
    if (!listed || kept.get(connection) !== saved) return
    const agent = agentIn(saved, profile)
    const rows = listed.rows.filter((r) => r.id && !plumbing(r))
    // A chat that's gone takes its things with it (only known for sure when the list was whole).
    if (listed.whole) {
      const live = new Set(rows.map((r) => r.id))
      for (const id of Object.keys(agent.chats)) if (!live.has(id)) delete agent.chats[id]
    }
    const changed = rows.filter((r) => agent.chats[r.id]?.seen !== activeAt(r))
    await each(saved, changed, async (row) => {
      if (kept.get(connection) !== saved) return
      const read = await rowsOf(hermes, profile, row.id)
      if (!read) return
      const had = new Set(agent.chats[row.id]?.items.map((i) => i.path))
      const found = madeIn(read, { id: row.id, title: row.title ?? '', routine: row.source === 'cron' })
      // What's new is looked for on the host before it's listed; what was there stays until the hourly look.
      const items: Made[] = []
      for (const item of found) if (had.has(item.path) || (await there(hermes, profile, item))) items.push(item)
      agent.chats[row.id] = { seen: activeAt(row), items }
      keep()
    })
    if (now() - agent.files >= FILES_MS) {
      agent.files = now()
      const all = Object.values(agent.chats).flatMap((c) => c.items)
      const gone = new Set<Made>()
      await each(saved, all, async (item) => {
        if (kept.get(connection) === saved && !(await there(hermes, profile, item))) gone.add(item)
      })
      if (gone.size) for (const chat of Object.values(agent.chats)) chat.items = chat.items.filter((i) => !gone.has(i))
      keep()
    }
  }

  /** Looks for what's changed, unless it looked a moment ago or is looking now. */
  function refresh(connection: string, profile: string): Promise<void> {
    const key = `${connection}\n${profile}`
    const flight = flights.get(key)
    if (flight) return flight
    if (now() - (looked.get(key) ?? 0) < LOOK_MS) return Promise.resolve()
    looked.set(key, now())
    const next: Promise<void> = look(connection, profile)
      .catch((error) =>
        console.error('Couldn’t read what an agent made:', error instanceof Error ? error.message : error),
      )
      .finally(() => {
        if (flights.get(key) !== next) return
        flights.delete(key)
        // A few seconds from when this one ended, so a slow Hermes isn't asked again and again.
        looked.set(key, now())
      })
    flights.set(key, next)
    return next
  }

  /** What the agent made, newest first (a file handed over in more than one chat, where it was last), and whether a look is still going on. */
  function list(connection: string, profile: string) {
    const agent = of(connection).agents[profile]
    const listed = new Set<string>()
    const made = Object.values(agent?.chats ?? {})
      .flatMap((c) => c.items)
      .sort((a, b) => b.at - a.at)
      .filter((m) => !listed.has(m.path) && !!listed.add(m.path))
      .slice(0, MOST)
    return { made, reading: flights.has(`${connection}\n${profile}`) }
  }

  /** What's known now, having set off to look for what's changed; the first time, a moment's wait for that look. */
  async function answer(connection: string, profile: string) {
    // An agent never looked at waits a moment, so a short look answers whole.
    const first = !looked.has(`${connection}\n${profile}`) && !of(connection).agents[profile]
    const flight = refresh(connection, profile)
    if (first) await Promise.race([flight, new Promise((done) => setTimeout(done, FIRST_MS))])
    return list(connection, profile)
  }

  /** Forgets everything kept for a Hermes that's been removed from this Murmur. */
  function forget(connection: string) {
    kept.delete(connection)
    clearTimeout(saving.get(connection))
    saving.delete(connection)
    // A look still going on for it finishes into nothing.
    const mine = (key: string) => key.startsWith(`${connection}\n`)
    for (const key of [...looked.keys()].filter(mine)) looked.delete(key)
    for (const key of [...flights.keys()].filter(mine)) flights.delete(key)
    rmSync(deps.file(connection), { force: true })
  }

  /** Writes what's waiting to be written. */
  function flush() {
    for (const [connection, timer] of saving) {
      clearTimeout(timer)
      save(connection)
    }
    saving.clear()
  }

  return { answer, refresh, list, forget, flush }
}

// ── The server's own ─────────────────────────────────────────────────────────

const SAFE = /^[A-Za-z0-9_-]{1,96}$/
/** A Hermes's id as a file's name: as it is when it can be, or else one of its own. */
export const fileName = (id: string) => (SAFE.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 32))
let store: ReturnType<typeof createMade> | null = null

function made() {
  return (store ??= createMade({
    hermes: (id) => hermesById(id),
    file: (id) => join(dataDir(), 'made', `${fileName(id)}.json`),
  }))
}

/** Forgets what a removed Hermes's agents made (connection.ts). */
export const forgetMade = (connection: string) => made().forget(connection)

/** Writes what's waiting, on the way out. */
export function stopMade() {
  store?.flush()
  store = null
}

const reply = (res: http.ServerResponse, status: number, body: unknown) => (sendJson(res, status, body), true)

export async function handleMade(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (url.pathname !== '/murmur/made') return false
  if (req.method !== 'GET') return reply(res, 405, { error: 'method_not_allowed' })
  const target = requestTarget(req)
  if (!target) return reply(res, 409, { error: 'hermes_gone' })
  const profile = url.searchParams.get('agent') ?? ''
  if (!PROFILE.test(profile)) return reply(res, 400, { error: 'bad_request' })
  return reply(res, 200, await made().answer(target.id, profile))
}
