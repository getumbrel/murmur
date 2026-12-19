// The last thing said in each of an agent's chats, kept by Murmur's server so
// a chat's row can say where it stands, the same on every device.
//
//   GET /murmur/said?agent=<profile>[&have=<tag>][&poll=1]
//     → {said: {<chat id>: {text, at, by, v}}, reading, tag}
//     → {same: true, reading, tag}   when `have` is still what's known
//   DELETE /murmur/said?agent=<profile>[&chat=<id>]
//     → {ok: true}   that chat's line, or all of that agent's, off the disk now
//
// Hermes lists how a chat opened. For its last words we ask for the newest
// six messages with tool output shortened. Two more pages can take us past
// a run of steps, up to 254 rows in all. We read again when activity, message
// count or the counts of rewrites and take-backs change. A full listing also
// checks the hidden main chat when its row doesn't count rewrites.
//
// A plain request during a read or its cooldown can schedule another look.
// A poll doesn't schedule one, but starts a look if idle and due. While
// reading or waiting, the server can answer with just what it knows so far.
//
// Each line says which reading of its chat it's from (`v`: the chat's count
// of messages and Hermes's counts of rewrites and take-backs, as they stood).
// The app shows what it has just seen happen in a chat over a line of this
// server's that's older, and goes by `v` to tell this server not having read
// the chat since from its having read it and found it somewhere else
// (src/state/said.ts). It's part of what the tag is made of, so the same line
// from a new reading is a new answer.
//
// Most looks ask for the newest dozen and pins (by tag when possible), and
// the hidden main chat. A full look asks for up to 100 recent and 100 archived
// chats. A change of membership or movement of the entire short page can
// trigger one early. Otherwise the first ask due a minute after the previous
// full look began checks both windows. A take-back can leave the newest
// dozen unchanged, so active lists ask again after a quiet minute (sync.ts).
//
// One private file per Hermes in DATA_DIR/said/. A DELETE writes immediately
// and reports a failure if the change couldn't be saved. Failed writes retry
// while running. Without a DELETE, lines can remain until a full look or a
// roster check finds the chat or agent gone. Both depend on demand. Removing
// a Hermes or replacing its saved address clears its file.

import type http from 'node:http'
import { createHash } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import zlib from 'node:zlib'
import { SAID_MOST, SAID_READING, SAID_WHOLE_MS, oneLine, saidBy, type Said, type SaidRow } from '../shared/said.ts'
import { writeAtomicSync } from './atomic-file.ts'
import { dataDir, memo } from './config.ts'
import { hermesById, requestTarget } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { accepted, sendJson } from './http.ts'

export type { Said }

/** A chat as Hermes lists it. */
type ChatRow = {
  id: string
  resolved_id?: string
  title?: string | null
  last_active?: number | null
  started_at?: number | null
  message_count?: number | null
  archived?: boolean
  pinned?: boolean
  /** Goes up each time Hermes rewrites one of the chat's messages where it stands (Hermes 1.0). */
  transcript_revision?: number | null
  /** Goes up each time messages are taken back. */
  rewind_count?: number | null
}

/** As much of a listed chat as is gone by. */
type Listed = {
  id: string
  /** Where it stands: when it last moved, how many messages it has, and `revision`. */
  stamp: string
  /** Hermes's counts of its messages rewritten where they stood and taken back, as far as the row carries them. */
  revision: string
  /** Whether the first of those is carried: without it, a message rewritten where it stood doesn't show in `stamp`. */
  counted: boolean
}

/**
 * A list of chats: `top` names the chats a short one would hold, whatever
 * this one's length (the newest few and, since Hermes adds them to any page,
 * the ones pinned); `full`, that there may be more than it holds; `tag` is
 * Hermes's for the list as it stands.
 */
type Page = { rows: Listed[]; top: string; full: boolean; tag?: string }

/** The little of a Hermes this needs. */
export type SaidHermes = Pick<Hermes, 'read' | 'readTagged' | 'peek'>

export type SaidDeps = {
  hermes: (connection: string) => SaidHermes | null
  /** Where a Hermes's lines are kept between restarts. */
  file: (connection: string) => string
  now?: () => number
}

type Chat = {
  /** Where the chat stood when it was read: its `stamp` then. */
  seen: string
  /** The newest message read then (its id, and when it was said): everything up to it has been looked through. */
  top?: string
  said?: Said
}
type Agent = { chats: Record<string, Chat>; main?: string }
/** (`reading`: which reading of a chat these lines are, shared/said.ts. Lines from an older one are read again.) */
type Saved = { reading?: number; agents: Record<string, Agent> }

export type SaidAnswer = { said: Record<string, Said>; reading: boolean; tag: string; unavailable?: string[] }

/** Looked again for chats that changed, at most this often per agent. */
export const LOOK_MS = 2500
/**
 * Asked within this long of a look beginning, it's that look that answers:
 * the app waits longer than this after Hermes says something changed before
 * it asks, so what it's asking about was there for that look to find.
 */
export const SAME_MS = 300
/** How long the first answer waits for a first look to finish. */
export const FIRST_MS = 1500
/** How long any other answer waits for a look that's going on: most are over well within it. */
export const SETTLE_MS = 400
/** Chats listed at once: the most Hermes gives, and more than the app's list holds. */
export const LISTED = 100
/** The newest chats, which most looks list: one that has moved since the last look is among them. */
export const RECENT = 12
/** The next look after this long checks both windows, unless a change calls for it sooner. */
export const WHOLE_MS = SAID_WHOLE_MS
/**
 * A chat's newest messages, a few at first (a chat at rest ends on its
 * reply), then further back past a run of steps: about 250 in all.
 */
export const TAIL = [6, 48, 200]
/** Chats read side by side, so Hermes is never swamped. */
const READERS = 3
/** Agents looked at side by side per Hermes: a roster of thirty asks about them all at once. */
const LOOKS = 2
const WAITING = 32
const WAIT_MS = 10_000

// As the app lists an agent's chats: nobody talked in a routine's run or in Hermes's plumbing.
const NOT_CHATS = 'cron,kanban,tool,oneshot'
/** Hermes Desktop's chat for the agent's messaging apps, hidden from Hermes's list: the app's main chat. */
const BOT_CHAT = 'Bot Chat'
const PROFILE = /^[A-Za-z0-9_-]{1,64}$/
const q = encodeURIComponent

const revisionOf = (row: ChatRow) => `${row.transcript_revision ?? ''}/${row.rewind_count ?? ''}`
const listed = (row: ChatRow, id = row.id): Listed => ({
  id,
  stamp: `${row.last_active ?? row.started_at ?? 0}:${row.message_count ?? ''}:${revisionOf(row)}`,
  revision: revisionOf(row),
  counted: row.transcript_revision != null,
})
/** The `revision` in a `stamp`. */
const revisionIn = (stamp: string) => stamp.split(':')[2] ?? ''
/**
 * Which reading of a chat a line came from, for the app to tell an answer
 * made of a new reading from the old one said again (`v`, shared/said.ts):
 * the chat's count of messages and Hermes's counts of rewrites and take-backs,
 * which move when what's said in it could have. Not when it last moved, which
 * Hermes moves on every minute while a chat waits on someone; except from a
 * Hermes that doesn't count take-backs (before 1.0), where nothing else says
 * that a chat was added to and then put back as it was.
 */
const readingIn = (stamp: string) => (stamp.endsWith('/') ? stamp : stamp.slice(stamp.indexOf(':') + 1))
/** A message's mark: Hermes's id for it and when it was said, so an id used again for another message isn't taken for it. */
const markOf = (row?: SaidRow) => (row?.id != null ? `${row.id}@${row.timestamp ?? 0}` : undefined)
/** Group plumbing: each member's side of a group, which the group shows. */
const plumbing = (row: ChatRow) => typeof row.title === 'string' && row.title.startsWith('Group: ')
/** A map with nothing in it to begin with, so an agent called "constructor" is just an agent. */
const bare = <T>(from?: Record<string, T>) => Object.assign(Object.create(null) as Record<string, T>, from)
/**
 * A page of a transcript in reading order. A Hermes that says how it paged
 * (`pagination.order`, Hermes 1.0) hands every page over in reading order,
 * whichever end it counted from. An older one says nothing and gave its
 * latest pages newest first, so there it's told from the rows themselves.
 */
export function inOrder(rows: SaidRow[], stated?: unknown) {
  if (stated === 'latest' || stated === 'oldest') return rows
  const [first, end] = [rows[0], rows.at(-1)]
  const backwards = first && end && (first.id ?? 0) > (end.id ?? 0) && (first.timestamp ?? 0) > (end.timestamp ?? 0)
  return backwards ? rows.reverse() : rows
}

const sameSaid = (a?: Said, b?: Said) => a?.text === b?.text && a?.at === b?.at && a?.by === b?.by

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/**
 * A kept line, if it's one: a file that's been damaged is read as far as it's
 * sound, and nothing in it is served longer than a line can be.
 */
function soundSaid(said: unknown): Said | undefined {
  if (!isObject(said) || typeof said.text !== 'string' || !Number.isFinite(said.at) || (said.by !== 'you' && said.by !== 'agent')) return undefined
  const text = oneLine(said.text, SAID_MOST)
  return text ? { text, at: said.at as number, by: said.by } : undefined
}

/**
 * What a kept file holds, as far as it's sound. A chat that isn't is left
 * out, to be read again; an agent that isn't, likewise. Nothing in it can
 * make an answer fail or reach the app in another shape.
 */
function sound(raw: unknown): Saved {
  const agents = bare<Agent>()
  if (!isObject(raw) || raw.reading !== SAID_READING || !isObject(raw.agents)) return { reading: SAID_READING, agents }
  for (const [name, agent] of Object.entries(raw.agents)) {
    if (!PROFILE.test(name) || !isObject(agent) || !isObject(agent.chats)) continue
    const chats = bare<Chat>()
    for (const [id, chat] of Object.entries(agent.chats)) {
      if (!isObject(chat) || typeof chat.seen !== 'string') continue
      // A line that isn't one: the chat is read again rather than left without.
      if (chat.said !== undefined && !soundSaid(chat.said)) continue
      const said = soundSaid(chat.said)
      chats[id] = { seen: chat.seen, ...(typeof chat.top === 'string' && { top: chat.top }), ...(said && { said }) }
    }
    agents[name] = { chats, ...(typeof agent.main === 'string' && { main: agent.main }) }
  }
  return { reading: SAID_READING, agents }
}

export function createSaid(deps: SaidDeps) {
  const now = deps.now ?? Date.now
  const kept = new Map<string, Saved>()
  type Look = Promise<'expired' | void>
  const flights = new Map<string, Look>()
  const looked = new Map<string, number>()
  /** When each agent's last look began. */
  const began = new Map<string, number>()
  const saving = new Map<string, ReturnType<typeof setTimeout>>()
  const retry = new Map<string, number>()
  /** Looks asked for too soon after the last, waiting for their turn. */
  const due = new Map<string, ReturnType<typeof setTimeout>>()
  /** Agents asked about while a look was going on: they get one more after it. */
  const again = new Set<string>()
  /** Each agent's answer as last put together, until a line of its changes. */
  const answers = new WeakMap<Agent, { said: Record<string, Said>; tag: string }>()
  /** When each agent's chats were last all listed, since this server started. */
  const whole = new Map<string, number>()
  /** Which chats were each agent's newest at its last look. */
  const newest = new Map<string, string>()
  /** Each agent's short list as Hermes last sent it, with the tag Hermes gave it: asked for again by that tag. */
  const short = new Map<string, Page & { tag: string }>()
  /** What was let go of while a look was going on (a chat, or `true` for the agent's lot): the look doesn't bring it back. */
  const dropped = new Map<string, Set<string> | true>()
  /** When each Hermes was last asked who its agents are. */
  const pruned = new Map<string, number>()
  /** Who each Hermes's agents are, as it last said (null: it didn't), when that was, and the asking that's going on. */
  const rosters = new Map<string, { names: Set<string> | null; at: number }>()
  const asking = new Map<string, Promise<Set<string> | null>>()
  /** Looks going on per Hermes, and the ones waiting for a place among them. */
  type Turn = { go: (run: boolean) => void; timer?: ReturnType<typeof setTimeout> }
  type Queue = { busy: number; waiting: Map<string, Turn> }
  const queues = new Map<string, Queue>()
  /** When what's held for agents nobody asks about was last let go of. */
  let tidied = now()
  /** On the way out: nothing more is looked for or written. */
  let stopped = false

  const keyOf = (connection: string, profile: string) => `${connection}\n${profile}`

  // ── Keeping ───────────────────────────────────────────────────────────────

  function of(connection: string): Saved {
    let saved = kept.get(connection)
    if (saved) return saved
    try {
      saved = sound(JSON.parse(readFileSync(deps.file(connection), 'utf8')))
    } catch {
      saved = sound(undefined)
    }
    kept.set(connection, saved)
    return saved
  }

  function save(connection: string) {
    const saved = kept.get(connection)
    if (!saved || stopped) return false
    const file = deps.file(connection)
    try {
      // Lines can be read again from Hermes: not worth holding the disk for.
      writeAtomicSync(file, JSON.stringify(saved), 0o600, { fsync: false })
      retry.delete(connection)
      return true
    } catch (error) {
      console.error(`Couldn’t save ${file}:`, error instanceof Error ? error.message : error)
      const delay = Math.min((retry.get(connection) ?? 500) * 2, WHOLE_MS)
      retry.set(connection, delay)
      saveSoon(connection, delay)
      return false
    }
  }

  /** Saved soon: a first look writes once, not once a chat. */
  function saveSoon(connection: string, delay = 400) {
    if (stopped || saving.has(connection)) return
    saving.set(
      connection,
      setTimeout(() => {
        saving.delete(connection)
        save(connection)
      }, delay),
    )
    saving.get(connection)?.unref?.()
  }

  /** Saved now: what was let go of doesn't wait on the disk. */
  function saveNow(connection: string) {
    clearTimeout(saving.get(connection))
    saving.delete(connection)
    return save(connection)
  }

  /** Lets go of what's held about one agent besides its lines: when it was looked at, and what Hermes listed. */
  function letGo(key: string) {
    for (const map of [looked, began, whole, newest, short]) map.delete(key)
  }

  /**
   * Lets go of what's held for agents nobody has asked about in a while and
   * nothing is kept for, so a name that matches no agent leaves nothing
   * behind it. Now and then, as looks begin.
   */
  function tidy() {
    if (now() - tidied < WHOLE_MS) return
    tidied = now()
    for (const [key, at] of looked) {
      if (now() - at < WHOLE_MS || flights.has(key) || due.has(key)) continue
      const [connection, profile] = key.split('\n')
      if (!kept.get(connection)?.agents[profile]) letGo(key)
    }
  }

  // ── Reading Hermes ────────────────────────────────────────────────────────

  /**
   * A page of the agent's chats, newest first; null when Hermes didn't
   * answer, `gone` when it says there's no such agent. With `have`, the page
   * it sent last time: Hermes is told its tag, and when nothing has changed
   * says so, and that page is this one. An answer that isn't a list of chats
   * (a sign-in page, an error dressed as a 200) is Hermes not answering:
   * taken for an empty list, it would drop every line.
   */
  async function page(hermes: SaidHermes, profile: string, archived: boolean, limit = LISTED, have?: Page & { tag: string }, offset = 0): Promise<Page | 'gone' | null> {
    const res = await hermes.readTagged<{ sessions?: ChatRow[] }>(
      `/api/sessions?profile=${q(profile)}&limit=${limit}&order=recent&min_messages=1&exclude_sources=${NOT_CHATS}${offset ? '&offset=' + offset : ''}${archived ? '&archived=only' : ''}`,
      have?.tag,
      10_000,
    )
    if (!res) return null
    if ('gone' in res) return 'gone'
    if ('same' in res) return have ?? null
    if (!isObject(res.body) || !Array.isArray(res.body.sessions)) return null
    const all = res.body.sessions
    if (all.some(r => !isObject(r) || typeof r.id !== 'string' || !r.id.trim())) return null
    const top = [...new Set(all.filter((r, i) => i < RECENT || r.pinned).map((r) => r.id))].sort().join(' ')
    // Only what Hermes says is archived: one from before archiving would list everything again.
    const rows = all.filter((r) => !plumbing(r) && (!archived || r.archived === true)).map((r) => listed(r))
    return { rows, top, full: all.length >= limit, ...(res.tag && { tag: res.tag }) }
  }

  /** The agent's main chat, which Hermes hides from its list; undefined when there's none, null when Hermes didn't say. */
  async function mainChat(hermes: SaidHermes, profile: string): Promise<Listed | null | undefined> {
    const [found] = (await hermes
      .peek([['session.list', { profile, title: BOT_CHAT, include_hidden: true }]])
      .catch(() => [null])) as [{ sessions?: ChatRow[] } | null]
    // (Anything but a list of chats is Hermes not saying, as above.)
    if (!isObject(found) || !Array.isArray(found.sessions)) return null
    const row = found.sessions.find((s) => isObject(s) && typeof s.id === 'string' && s.title === BOT_CHAT && (s.message_count ?? 0) > 0)
    return row && listed(row, (typeof row.resolved_id === 'string' && row.resolved_id) || row.id)
  }

  /**
   * The last thing said in a chat, and the newest message read on the way;
   * undefined when Hermes didn't answer, or not with a chat's messages. `was` is what a look before this one
   * made of it. The newest few messages are in hand whatever was read before,
   * and are read as they stand now: Hermes can rewrite a message where it is
   * (one a dropped connection left blank is filled in later), and take one
   * out from under the newest. Further back, reading stops at the message the
   * last look began from, since everything older has been through here
   * already; but not when Hermes's counts say a message has been rewritten or
   * taken back since. (A Hermes from before it counted rewrites can't say:
   * there, one made more than those newest few messages back, under a run of
   * steps, isn't seen until something is said in the chat.)
   */
  async function lastSaid(hermes: SaidHermes, profile: string, chat: Listed, was?: Chat) {
    // Only an append leaves the previous reading intact. Older servers can show a
    // take-back as a smaller message count alone.
    const count = (stamp: string) => Number(stamp.split(':')[1])
    const intact = was && revisionIn(was.seen) === chat.revision && count(chat.stamp) >= count(was.seen)
    const from = intact ? was.top : undefined
    let offset = 0
    let top: string | undefined
    let reached = false
    for (const limit of TAIL) {
      const res = await hermes.read<{ messages?: SaidRow[]; pagination?: { order?: unknown } }>(
        // Tools' results are no part of this, and can run to megabytes: Hermes 1.0 cuts them down on request.
        `/api/sessions/${q(chat.id)}/messages?profile=${q(profile)}&order=latest&limit=${limit}&offset=${offset}&include_compacted=true&inline_images=false&tool_preview_chars=1`,
        10_000,
      )
      // (Messages that aren't a list are no answer either: read as none, the chat would lose its line.)
      if (!isObject(res) || !Array.isArray(res.messages)) return undefined
      const messages = res.messages.filter(isObject)
      const rows = inOrder(messages, isObject(res.pagination) ? res.pagination.order : undefined)
      if (!offset) top = markOf(rows.at(-1))
      for (let i = rows.length - 1; i >= 0; i--) {
        if (from && markOf(rows[i]) === from) {
          if (offset) return { said: was?.said, top }
          reached = true
        }
        const said = saidBy(rows[i])
        if (said) return { said, top }
      }
      if (rows.length < limit) return { said: undefined, top }
      // Nothing said in the newest few, and the rest is as it was read.
      if (reached) return { said: was?.said, top }
      offset += limit
    }
    // Steps as far back as this reads, with nothing said among them: what was said before them stands.
    return { said: intact ? was.said : undefined, top }
  }

  /** Runs `work` over `list`, a few at a time. */
  async function each<T>(list: T[], work: (item: T) => Promise<void>) {
    let next = 0
    await Promise.all(
      Array.from({ length: Math.min(READERS, list.length) }, async () => {
        while (next < list.length) await work(list[next++])
      }),
    )
  }

  /**
   * Who a Hermes's agents are, by name, asked of it now; null when it doesn't
   * say (not answering, or answering with anything but a list that names at
   * least one). However many ask at once, it's asked once.
   */
  function agentsOf(connection: string, hermes: SaidHermes): Promise<Set<string> | null> {
    let flight = asking.get(connection)
    if (flight) return flight
    flight = hermes
      // (Not waited on for long: an agent's first look waits behind it.)
      .read<{ profiles?: unknown }>('/api/profiles', 5000)
      .catch(() => null)
      .then((res) => {
        const listed = isObject(res) && Array.isArray(res.profiles) ? res.profiles : []
        const names = new Set(listed.flatMap((p) => (isObject(p) && typeof p.name === 'string' ? [p.name] : [])))
        if (asking.get(connection) === flight) {
          asking.delete(connection)
          // (Not for a Hermes that was removed while it was asked.)
          if (kept.has(connection) && !stopped) rosters.set(connection, { names: names.size ? names : null, at: now() })
        }
        return names.size ? names : null
      })
    asking.set(connection, flight)
    return flight
  }

  /**
   * Whether Hermes has an agent by this name: false only when Hermes, asked
   * who its agents are, names others and not this one. So a name that matches
   * no agent costs no look at all, and any number of such names cost one
   * small request between them and leave nothing held: its list of agents
   * stands for a few seconds for a name it lacks (an agent made a moment ago
   * is found at the next ask), and for a minute for one it has. Only asked
   * about an agent nothing is kept for; where Hermes doesn't say, a look finds
   * out, as it does for any other.
   */
  async function isAgent(connection: string, profile: string): Promise<boolean | null> {
    const hermes = deps.hermes(connection)
    if (!hermes) return null
    const last = rosters.get(connection)
    const fresh = last && now() - last.at < (last.names?.has(profile) ? WHOLE_MS : LOOK_MS)
    const names = fresh ? last.names : await agentsOf(connection, hermes)
    return names ? names.has(profile) : null
  }

  /**
   * Drops what's kept for agents Hermes no longer has. Hermes is asked who
   * its agents are, and only a list of them that names at least one is gone
   * by: not answering, or answering oddly, drops nothing.
   */
  async function prune(connection: string, hermes: SaidHermes) {
    pruned.set(connection, now())
    const saved = kept.get(connection)
    const names = await agentsOf(connection, hermes)
    if (!names || !saved || stopped || saved !== kept.get(connection)) return
    const left = Object.keys(saved.agents).filter((name) => !names.has(name))
    for (const name of left) {
      delete saved.agents[name]
      letGo(keyOf(connection, name))
    }
    if (left.length) saveNow(connection)
  }

  // ── Looking ───────────────────────────────────────────────────────────────

  /** Give the next place to the most recently asked about. A poll renews the same turn. */
  function renew(waiting: Map<string, Turn>, key: string, turn: Turn) {
    clearTimeout(turn.timer)
    waiting.delete(key)
    waiting.set(key, turn)
    turn.timer = setTimeout(() => turn.go(false), WAIT_MS)
    turn.timer.unref?.()
  }

  function cancel(queue?: Queue) {
    for (const turn of queue?.waiting.values() ?? []) turn.go(false)
  }

  async function inTurn(connection: string, key: string, work: () => Promise<'gone' | void>) {
    const queue = queues.get(connection) ?? { busy: 0, waiting: new Map<string, Turn>() }
    queues.set(connection, queue)
    const { waiting } = queue
    if (queue.busy >= LOOKS) {
      const run = await new Promise<boolean>((resolve) => {
        if (waiting.size >= WAITING) waiting.values().next().value?.go(false)
        const go = (run: boolean) => {
          clearTimeout(waiting.get(key)?.timer)
          waiting.delete(key)
          resolve(run)
        }
        renew(waiting, key, { go })
      })
      if (!run) return 'expired'
    } else queue.busy++
    try {
      return await work()
    } finally {
      const next = [...waiting.values()].at(-1)
      if (next) next.go(true)
      else {
        queue.busy--
        if (!queue.busy && queues.get(connection) === queue) queues.delete(connection)
      }
    }
  }

  /** Looks at an agent's chats and reads the ones that moved. `gone` when Hermes says there's no such agent. */
  async function look(connection: string, profile: string): Promise<'gone' | void> {
    const hermes = deps.hermes(connection)
    if (!hermes || stopped) return
    const key = keyOf(connection, profile)
    // Kept only while its Hermes is: one removed while this looks isn't written back. Nor is anything
    // once the server is on its way out, or that was let go of since this began.
    const saved = of(connection)
    const over = () => stopped || kept.get(connection) !== saved || dropped.get(key) === true
    const known = saved.agents[profile]
    const moved = (row: Listed) => known?.chats[row.id]?.seen !== row.stamp
    const since = whole.get(key)
    const started = now()
    // A successful full look counts even when every chat belonged to a group and nothing was kept.
    let all = since === undefined || started - since >= WHOLE_MS
    const previous = all ? undefined : short.get(key)
    // A hidden chat can become the main chat without changing the list's tag.
    const mainFound = mainChat(hermes, profile)
    const archive = () => page(hermes, profile, true)
    let archiveFound = all ? archive() : null
    // Someone else's agents may have gone too: Hermes is asked, now and then, when there are any kept.
    if (all && now() - (pruned.get(connection) ?? -Infinity) >= WHOLE_MS && Object.keys(saved.agents).some((name) => name !== profile)) {
      void prune(connection, hermes)
    }
    let chats = await page(hermes, profile, false, all ? LISTED : RECENT, previous)
    if (over()) return
    if (chats === 'gone') {
      // No such agent, Hermes says. If lines are kept for it, its list of agents settles whether they go.
      if (known && !over()) await prune(connection, hermes)
      return 'gone'
    }
    if (!chats) return
    // The newest dozen say whether anything further down could have changed: not while they're the dozen
    // they were (none new, none gone) and at least one of them hasn't moved, since they come newest first.
    const was = newest.get(key)
    if (!all) {
      if (chats.tag) short.set(key, { ...chats, tag: chats.tag })
      else short.delete(key)
      if ((was !== undefined && was !== chats.top) || (chats.full && chats.rows.length > 0 && chats.rows.every(moved))) {
        all = true
        archiveFound = archive()
        chats = await page(hermes, profile, false)
        if (!chats || chats === 'gone' || over()) return
      }
    }
    newest.set(key, chats.top)
    const [archivedFound, main] = await Promise.all([archiveFound, mainFound])
    const archived = archivedFound === 'gone' ? null : archivedFound
    if (over()) return
    if (all && archived) whole.set(key, started)
    // Newest first, so the rows on screen fill first; the main chat leads the app's list.
    const rows = new Map<string, Listed>()
    for (const row of [...(main ? [main] : []), ...chats.rows, ...(archived?.rows ?? [])]) if (!rows.has(row.id)) rows.set(row.id, row)
    // An agent nothing's been said to has nothing to keep.
    if (!rows.size && !saved.agents[profile]) return
    const agent = (saved.agents[profile] ??= { chats: bare() })
    const touched = () => {
      answers.delete(agent)
      if (kept.get(connection) === saved) saveSoon(connection)
    }
    if (main !== null && agent.main !== main?.id) {
      // The main chat it had is hidden from every list: with nothing to list it, its line goes now.
      if (agent.main && !rows.has(agent.main)) delete agent.chats[agent.main]
      agent.main = main?.id
      touched()
    }
    // A chat that's gone takes its line with it. Only one Hermes was asked about and didn't list is gone:
    // while the archive wasn't read or doesn't answer nothing is, nor is the main chat while Hermes doesn't say.
    for (const id of Object.keys(agent.chats)) {
      if (rows.has(id) || !archived || (main === null && id === agent.main)) continue
      delete agent.chats[id]
      touched()
    }
    // The main chat's row comes another way and says less: Hermes's count of rewrites isn't in it. So
    // on a full look its newest few messages are read too, moved or not.
    const afresh = (row: Listed) => all && !!archived && row.id === main?.id && !row.counted
    const changed = [...rows.values()].filter((row) => agent.chats[row.id]?.seen !== row.stamp || afresh(row))
    await each(changed, async (row) => {
      if (over()) return
      const before = agent.chats[row.id]
      const read = await lastSaid(hermes, profile, row, before)
      // (One let go of while it was being read isn't brought back.)
      const released = dropped.get(key)
      if (!read || over() || (released instanceof Set && released.has(row.id))) return
      if (before && before.seen === row.stamp && before.top === read.top && sameSaid(before.said, read.said)) return
      agent.chats[row.id] = { seen: row.stamp, ...(read.top && { top: read.top }), ...(read.said && { said: read.said }) }
      touched()
    })
    // With no chat left, there's nothing of the agent's to keep.
    if (!over() && saved.agents[profile] === agent && !Object.keys(agent.chats).length) {
      // Chats were listed but none could be read. Try the archive too on the next look.
      if (rows.size) {
        whole.delete(key)
        short.delete(key)
      }
      delete saved.agents[profile]
      touched()
    }
  }

  // A deep scroll asks for another ordinary listing, never arbitrary
  // transcripts. Keep recent pages in memory, separately from the newest
  // and archived lines. They use the same queue, revisions and tail reads.
  const history = new Map<string, Map<string, Chat>>()
  const reading = new Map<string, Promise<SaidAnswer | undefined>>()
  function clearHistory(prefix: string) {
    for (const key of history.keys()) if (key.startsWith(prefix)) history.delete(key)
  }
  function older(connection: string, profile: string, offset: number) {
    const key = keyOf(connection, profile) + '\n' + offset
    const current = reading.get(key)
    if (current) return current
    const hermes = deps.hermes(connection)
    if (!hermes || stopped) return Promise.resolve(undefined)
    // Keep the old revision only for listed chats we couldn't read. A
    // successful read with no words replaces the old line just as usual.
    const previous = history.get(key) ?? new Map<string, Chat>()
    const chats = new Map<string, Chat>()
    history.delete(key)
    history.set(key, previous)
    if (history.size > 64) history.delete(history.keys().next().value!)
    const valid = () => !stopped && history.get(key) === previous
    let answer: SaidAnswer | undefined
    const flight = inTurn(connection, key, async () => {
      if (!valid()) return
      const window = await page(hermes, profile, false, LISTED, undefined, offset)
      if (!window || window === 'gone' || !valid()) return
      const unavailable: string[] = []
      await each(window.rows.slice(0, LISTED), async row => {
        if (!valid()) return
        const before = previous.get(row.id)
        if (before?.seen === row.stamp) chats.set(row.id, before)
        else {
          const found = await lastSaid(hermes, profile, row, before)
          if (found) chats.set(row.id, { seen: row.stamp, ...found })
          else {
            unavailable.push(row.id)
            if (before) chats.set(row.id, before)
          }
        }
      })
      if (!valid()) return
      history.set(key, chats)
      const said = Object.fromEntries([...chats].flatMap(([id, chat]) =>
        chat.said ? [[id, { ...chat.said, v: readingIn(chat.seen) }]] : []))
      const tag = createHash('sha256').update(JSON.stringify(said)).digest('hex').slice(0, 16)
      answer = unavailable.length ? { said, reading: true, tag, unavailable } : { said, reading: false, tag }
    }).then(() => answer).finally(() => reading.delete(key))
    reading.set(key, flight)
    return flight
  }

  /** A look once the few seconds since the last one are up. */
  function soon(connection: string, profile: string, wait: number) {
    const key = keyOf(connection, profile)
    if (stopped || due.has(key)) return
    const timer = setTimeout(() => {
      due.delete(key)
      if (!flights.has(key)) void start(connection, profile)
    }, wait)
    // Never what keeps the server from stopping.
    timer.unref?.()
    due.set(key, timer)
  }

  function start(connection: string, profile: string): Look {
    if (stopped) return Promise.resolve()
    const key = keyOf(connection, profile)
    tidy()
    clearTimeout(due.get(key))
    due.delete(key)
    looked.set(key, now())
    began.set(key, now())
    const saved = of(connection)
    const current = () => !stopped && kept.get(connection) === saved
    const looks = () => current() ? inTurn(connection, key, async () => current() ? look(connection, profile) : undefined) : undefined
    // An agent nothing is kept for may be no agent at all: Hermes is asked before a look is spent on it.
    const found = saved.agents[profile] ? Promise.resolve(looks()) : isAgent(connection, profile).then((is) => (is === false ? 'gone' : looks()))
    const next: Look = found
      .catch((error) =>
        console.error('Couldn’t read what was last said:', error instanceof Error ? error.message : error),
      )
      .then((found) => {
        if (flights.get(key) !== next) return
        flights.delete(key)
        dropped.delete(key)
        const follow = again.delete(key)
        if (found === 'expired') {
          letGo(key)
          if (!stopped) return 'expired' as const
          return
        }
        // An agent Hermes doesn't have, with nothing kept for it: nothing is held for it either.
        if (found === 'gone' && !kept.get(connection)?.agents[profile]) return letGo(key)
        // A few seconds from when this one ended, so a slow Hermes isn't asked again and again.
        looked.set(key, now())
        if (follow) soon(connection, profile, LOOK_MS)
      })
    flights.set(key, next)
    return next
  }

  /**
   * Looks for what's changed, unless it's looking now or looked a moment ago.
   * Then, with `follow`, it looks once more when those few seconds are up:
   * whoever asked had a reason to (a reply just landed, say), and a look that
   * began before that reason may have missed it.
   */
  function refresh(connection: string, profile: string, follow = false): Look {
    if (stopped) return Promise.resolve()
    const key = keyOf(connection, profile)
    // Asked in the same breath as the look that's just begun: nothing for another to find.
    if (now() - (began.get(key) ?? -Infinity) < SAME_MS) follow = false
    const flight = flights.get(key)
    if (flight) {
      const waiting = queues.get(connection)?.waiting
      const turn = waiting?.get(key)
      if (waiting && turn) renew(waiting, key, turn)
      else if (follow) again.add(key)
      return flight
    }
    const wait = LOOK_MS - (now() - (looked.get(key) ?? -Infinity))
    if (wait <= 0) return start(connection, profile)
    if (follow) soon(connection, profile, wait)
    return Promise.resolve()
  }

  /** The last thing said in each of the agent's chats, a tag that changes when any of it does, and whether a look is still going on. */
  function list(connection: string, profile: string): SaidAnswer {
    const agent = of(connection).agents[profile]
    let answer = agent && answers.get(agent)
    if (!answer) {
      // Each line with the reading of its chat it came from, so the tag changes too when a chat is read again and has moved.
      const said = Object.fromEntries(
        Object.entries(agent?.chats ?? {}).flatMap(([id, chat]) => (chat.said ? [[id, { ...chat.said, v: readingIn(chat.seen) }]] : [])),
      )
      answer = { said, tag: createHash('sha256').update(JSON.stringify(said)).digest('hex').slice(0, 16) }
      if (agent) answers.set(agent, answer)
    }
    const key = keyOf(connection, profile)
    return { ...answer, reading: flights.has(key) || due.has(key) }
  }

  /**
   * What's known now, having set off to look for what's changed, and waited
   * a moment for that look (longer the first time, when there's nothing to
   * show without it). `poll` is the app asking again only because the last
   * answer said `reading`: it gets what's known, and starts nothing that a
   * look already going on or on its way covers.
   */
  async function answer(connection: string, profile: string, poll = false) {
    const key = keyOf(connection, profile)
    const first = !looked.has(key) && !of(connection).agents[profile]
    const flight = refresh(connection, profile, !poll)
    if (flights.has(key)) {
      let timer: ReturnType<typeof setTimeout> | undefined
      const result = await Promise.race([flight, new Promise<void>((done) => (timer = setTimeout(done, first ? FIRST_MS : SETTLE_MS)))])
      clearTimeout(timer)
      // Pushed out before its turn. Let the next poll ask again while the row is still in view.
      if (result === 'expired') return { ...list(connection, profile), reading: true }
    }
    return list(connection, profile)
  }

  /**
   * Lets go of one chat's line, or of everything kept for an agent, and
   * reports whether that change reached the disk. A look going on at the time
   * read it before it went, and doesn't bring it back.
   */
  function drop(connection: string, profile: string, chat?: string) {
    if (stopped) return false
    const key = keyOf(connection, profile)
    clearHistory(key + '\n')
    if (flights.has(key)) {
      const released = dropped.get(key)
      if (chat === undefined) dropped.set(key, true)
      else if (released instanceof Set) released.add(chat)
      else if (!released) dropped.set(key, new Set([chat]))
    }
    const saved = of(connection)
    const agent = saved.agents[profile]
    if (chat === undefined) {
      // (The look that follows one going on would only find it gone.)
      clearTimeout(due.get(key))
      due.delete(key)
      again.delete(key)
      letGo(key)
      delete saved.agents[profile]
    } else if (agent) {
      delete agent.chats[chat]
      if (agent.main === chat) agent.main = undefined
      answers.delete(agent)
    }
    // An older file or a pending save can still hold words already gone from memory.
    return saveNow(connection)
  }

  /** Forgets everything kept for a Hermes that's been removed from this Murmur. */
  function forget(connection: string) {
    clearHistory(connection + '\n')
    cancel(queues.get(connection))
    queues.delete(connection)
    kept.delete(connection)
    retry.delete(connection)
    clearTimeout(saving.get(connection))
    saving.delete(connection)
    pruned.delete(connection)
    rosters.delete(connection)
    asking.delete(connection)
    // A look still going on for it finishes into nothing.
    const mine = (key: string) => key.startsWith(`${connection}\n`)
    for (const map of [looked, began, whole, newest, short, dropped]) for (const key of [...map.keys()].filter(mine)) map.delete(key)
    for (const key of [...flights.keys()].filter(mine)) flights.delete(key)
    for (const key of [...due.keys()].filter(mine)) {
      clearTimeout(due.get(key))
      due.delete(key)
    }
    for (const key of [...again].filter(mine)) again.delete(key)
    rmSync(deps.file(connection), { force: true })
  }

  /** Writes what's waiting to be written. */
  function flush() {
    for (const connection of [...saving.keys()]) saveNow(connection)
  }

  /**
   * On the way out: what's waiting is written, and from here on no look
   * begins and nothing more is written. A look that's going on finishes into
   * nothing, so a server started again in its place has the file to itself.
   */
  function stop() {
    for (const queue of queues.values()) cancel(queue)
    queues.clear()
    for (const timer of due.values()) clearTimeout(timer)
    due.clear()
    again.clear()
    flush()
    stopped = true
    for (const timer of saving.values()) clearTimeout(timer)
    saving.clear()
  }

  /** How many agents anything is held for besides their lines (for tests). */
  const held = () => new Set([...looked.keys(), ...began.keys(), ...whole.keys(), ...newest.keys(), ...short.keys()]).size

  return { answer, older, refresh, list, drop, forget, flush, stop, held }
}

// ── The server's own ─────────────────────────────────────────────────────────

const SAFE = /^[A-Za-z0-9_-]{1,96}$/
/** A Hermes's id as a file's name: as it is when it can be, or else one of its own. */
const fileName = (id: string) => (SAFE.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 32))

/**
 * One for the server as it's set up (config.ts): a server started again in
 * the same process, as tests do, has settings of its own and so a new one.
 */
const said = memo(() =>
  createSaid({
    hermes: (id) => hermesById(id),
    file: (id) => join(dataDir(), 'said', `${fileName(id)}.json`),
  }),
)

/** Forgets what a removed Hermes's chats last said (connection.ts). */
export const forgetSaid = (connection: string) => said().forget(connection)

/**
 * Writes what's waiting, on the way out. It stays stopped: a request still
 * being answered, or one that arrives after, is told what's kept and sets off
 * no look and no writing, where a new one made for it would do both.
 */
export const stopSaid = () => said().stop()

const reply = (res: http.ServerResponse, status: number, body: unknown) => (sendJson(res, status, body), true)
const BROTLI = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 4 } }
/** A chat's id as Hermes makes them, give or take: enough to tell one from a mistake. */
const CHAT = /^[^\s\\/]{1,200}$/

export async function handleSaid(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (url.pathname !== '/murmur/said') return false
  if (req.method !== 'GET' && req.method !== 'DELETE') return reply(res, 405, { error: 'method_not_allowed' })
  const target = requestTarget(req)
  if (!target) return reply(res, 409, { error: 'hermes_gone' })
  const profile = url.searchParams.get('agent') ?? ''
  if (!PROFILE.test(profile)) return reply(res, 400, { error: 'bad_request' })
  if (req.method === 'DELETE') {
    // A chat or an agent was deleted: its words go from here with it. (From this origin, and signed in where Murmur has a password, as any change is: app.ts.)
    const chat = url.searchParams.get('chat') ?? undefined
    if (chat !== undefined && !CHAT.test(chat)) return reply(res, 400, { error: 'bad_request' })
    if (!said().drop(target.id, profile, chat)) return reply(res, 500, { error: 'save_failed' })
    return reply(res, 200, { ok: true })
  }
  if (url.searchParams.has('offset')) {
    const offset = Number(url.searchParams.get('offset'))
    if (!Number.isSafeInteger(offset) || offset < LISTED || offset % LISTED) return reply(res, 400, { error: 'bad_request' })
    const more = await said().older(target.id, profile, offset)
    if (!more) return reply(res, 503, { error: 'unavailable' })
    return sendLines(req, res, more)
  }
  const answer = await said().answer(target.id, profile, url.searchParams.has('poll'))
  // The app has this already: it's told so, in a few bytes, rather than sent it all again.
  if (url.searchParams.get('have') === answer.tag) return reply(res, 200, { same: true, reading: answer.reading, tag: answer.tag })
  return sendLines(req, res, answer)
}

/**
 * Every line of an agent with a couple of hundred chats is tens of
 * kilobytes of prose: sent small, as what Hermes answers is (proxy.ts).
 */
function sendLines(req: http.IncomingMessage, res: http.ServerResponse, answer: SaidAnswer) {
  const body = Buffer.from(JSON.stringify(answer))
  const takes = accepted(req.headers['accept-encoding'])
  const encoding = body.length < 1024 ? undefined : takes('br') ? 'br' : takes('gzip') ? 'gzip' : undefined
  res.writeHead(200, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    ...(encoding && { 'content-encoding': encoding, vary: 'Accept-Encoding' }),
  })
  res.end(encoding === 'br' ? zlib.brotliCompressSync(body, BROTLI) : encoding === 'gzip' ? zlib.gzipSync(body) : body)
  return true
}
