// The chats an agent starts from a chat in a project (shared/projects.ts).
//
//   POST /murmur/side-chats {agent, project, name, folder, mates, model?, chat}              → {ok}: starts what the reply under way asks for
//   POST /murmur/side-chats {agent, project, name, folder, mates, model?, chat, asks}        → {chats: [{agent, id}, or null for one that's been deleted]}: starts these
//   POST /murmur/side-chats {agent, chat, asks, find: true}                                  → {chats: [{agent, id}, or null for none]}: only says which they are
//
// The agent asks at the end of a reply, a line for each. Murmur's server
// starts them, so they're under way whether or not the app is still open to
// see that reply end. An app that is asks too, for a reply nobody here was
// following. What was asked for, and the chat that was started for it, is kept
// per Hermes in DATA_DIR/side-chats/<hermes>.json, so it's started once. (Lost
// before it was kept, Hermes gives back the chat it already made for a name
// it's heard before.)
//
// Only a reply ending starts anything. Read again later, it asks which chats
// they were, wherever its own chat is by then and whoever's in the project.
//
// `mates` are who's in the project: an ask can name one of them, and it's then
// their chat, on the model they always use. The asker's own go on `model`,
// where the project has one for them.

import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync } from 'node:fs'
import type http from 'node:http'
import { join } from 'node:path'
import { asksIn } from '../shared/message.ts'
import { firstMessage, MOST_ASKS, NOTES_FILE, takerOf, type Ask } from '../shared/projects.ts'
import { beginsTurn } from '../shared/wake.ts'
import { writeAtomicSync } from './atomic-file.ts'
import { dataDir } from './config.ts'
import { hermesFor, onDrop } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, reply } from './http.ts'
import { fileName } from './made.ts'
import { openSocket, type HermesSocket } from './socket.ts'

type Place = { agent: string; project: string; name: string; folder: string; mates: string[]; model?: { model: string; provider: string }; chat: string }

/** A reply can take this long to end before its asks wait for the app to be opened. */
const LONGEST_MS = 45 * 60_000
const CONNECT_MS = 10_000
/** Past the 30 seconds Hermes itself gives a new chat's agent to be ready. */
const READY_MS = 35_000
const AGAIN_MS = 2000

const hash = (...of: string[]) => createHash('sha256').update(JSON.stringify(of)).digest('hex')
/** An ask's name for good: a copy of the chat it was made in has the same ones. */
const askName = ({ title, brief }: Ask) => hash(title, brief)

// ── Which chats were started ────────────────────────────────────────────────

type Started = { agent: string; id: string }
/** And the project it was started in: the same ask in another is another chat. */
type Kept = Started & { project?: string }
/** Past this many, the oldest are let go. */
const MOST_KEPT = 5000
const kept = new Map<string, Record<string, Kept>>()
const fileOf = (connection: string) => join(dataDir(), 'side-chats', `${fileName(connection)}.json`)

function startedOn(connection: string) {
  let all = kept.get(connection)
  if (!all) {
    try {
      all = JSON.parse(readFileSync(fileOf(connection), 'utf8')) as Record<string, Kept>
    } catch {
      all = {}
    }
    kept.set(connection, all)
  }
  return all
}

function keep(connection: string, ask: Ask, chat: Kept) {
  const all = startedOn(connection)
  const name = askName(ask)
  if (all[name]?.id === chat.id && all[name].project === chat.project) return
  all[name] = chat
  const names = Object.keys(all)
  for (const old of names.slice(0, Math.max(0, names.length - MOST_KEPT))) delete all[old]
  mkdirSync(join(dataDir(), 'side-chats'), { recursive: true, mode: 0o700 })
  writeAtomicSync(fileOf(connection), JSON.stringify(all))
}

/** A Hermes that's been removed takes its own with it. */
export function forgetSideChats(connection: string) {
  kept.delete(connection)
  rmSync(fileOf(connection), { force: true })
}

const rowOf = (hermes: Hermes, { agent, id }: Started) =>
  hermes.readTagged<{ message_count?: number }>(`/api/sessions/${encodeURIComponent(id)}?profile=${encodeURIComponent(agent)}`)

/** One that was started: null once it's been deleted. */
async function still(hermes: Hermes, { agent, id }: Kept): Promise<Started | null> {
  const row = await rowOf(hermes, { agent, id })
  return row && 'gone' in row ? null : { agent, id }
}

/** The chats started for these, where there are any still. */
async function find(hermes: Hermes, place: Pick<Place, 'agent' | 'chat'>, asks: Ask[]) {
  const all = startedOn(hermes.target.id)
  // Its reply has only just ended, and they're being started now.
  for (let i = 0; i < 20 && following.has(keyOf(hermes, place)) && asks.some((ask) => !all[askName(ask)]); i++) await new Promise((done) => setTimeout(done, 250))
  return Promise.all(asks.map((ask) => {
    const chat = all[askName(ask)]
    return chat ? still(hermes, chat) : null
  }))
}

// ── Starting them ───────────────────────────────────────────────────────────

type Created = { session_id: string; stored_session_id: string; message_count?: number; running?: boolean }

/**
 * Set once the chat's there, not as it's made: Hermes wouldn't know the chat
 * again if it were asked for with another model. One that's no longer to be had
 * leaves the chat on the agent's own.
 */
async function onModel(socket: HermesSocket, chat: string, { model, provider }: NonNullable<Place['model']>) {
  // A dashboard drops one picked while it's still getting the chat's agent ready. It says what a chat has running once it is.
  if (socket.model === 'legacy') await socket.call('process.list', { session_id: chat }, READY_MS).catch(() => {})
  const params = { session_id: chat, key: 'model', value: `${model} --provider ${provider} --session` }
  await socket.call<{ confirm_required?: boolean }>('config.set', params)
    // (Picking it for the project was the go-ahead for one that costs more.)
    .then((r) => r.confirm_required && socket.call('config.set', { ...params, confirm_expensive_model: true }))
    .catch(() => {})
}

/** Those being started: the app that saw the reply end asks for them at the same moment as whoever here was following it. */
const starting = new Map<string, Promise<Started | null>>()

function start(hermes: Hermes, socket: HermesSocket, place: Place, ask: Ask, notes: string | undefined) {
  const name = `murmur-${hash(place.project, ask.title, ask.brief)}`
  const key = `${hermes.target.id}/${name}`
  const now = starting.get(key) ?? begin(hermes, socket, place, ask, notes, name).finally(() => starting.delete(key))
  starting.set(key, now)
  return now
}

async function begin(hermes: Hermes, socket: HermesSocket, place: Place, ask: Ask, notes: string | undefined, name: string): Promise<Started | null> {
  const before = startedOn(hermes.target.id)[askName(ask)]
  if (before?.project === place.project) return still(hermes, before)
  const agent = takerOf(ask, place.mates, place.agent)
  const own = agent === place.agent
  try {
    const chat = await socket.call<Created>('session.create', {
      profile: agent, source: 'desktop', project_id: place.project, cwd: place.folder, request_id: name,
    })
    const made = { agent, id: chat.stored_session_id }
    const kept = () => (keep(hermes.target.id, ask, { ...made, project: place.project }), made)
    // Told what it's for already, and only the answer was lost. (Where the dashboard keeps the chats, its row alone says so while it's at it.)
    const row = await rowOf(hermes, made)
    if (chat.message_count || chat.running || (row && 'body' in row && row.body.message_count)) return kept()
    if (own && place.model) await onModel(socket, chat.session_id, place.model)
    // Named once it's there: Hermes takes a new chat's title as asking for the chat that already has it.
    // No two chats can have the same one, so the next "Compare flights" is "Compare flights 2".
    for (let n = 1; n < 10; n++) {
      const title = n > 1 ? `${ask.title} ${n}` : ask.title
      if (await socket.call('session.title', { session_id: chat.session_id, title }).then(() => true, () => false)) break
    }
    await socket.call('prompt.submit', {
      profile: agent, session_id: chat.session_id, text: firstMessage(ask, place, notes, place, own), submission_id: name,
      // (Several questions as one card are only for a chat that's open: these wait for the person, one at a time.)
      clarify_batch: false,
      // (And no `words`: an agent wrote it, so a routine it asks for isn't one the person did.)
    })
    return kept()
  } catch (error) {
    if ((error as { data?: { reason?: string } }).data?.reason === 'not_found') return null
    throw error
  }
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

/** One after the other, in the order they were asked for. One that can't be started (it's tried twice) doesn't keep the rest from it. */
async function startAll(hermes: Hermes, socket: HermesSocket, place: Place, asks: Ask[]) {
  if (!asks.length) return []
  const file = await hermes.readTagged<{ text?: string }>(`/api/fs/read-text?path=${encodeURIComponent(`${place.folder}/${NOTES_FILE}`)}`)
  // (Not to be had just now, they're there for the agent to read.)
  const notes = file && 'body' in file ? (file.body.text ?? '') : undefined
  const chats: (Started | null)[] = []
  let failed: unknown
  for (const ask of asks) {
    const go = () => start(hermes, socket, place, ask, notes)
    chats.push(await go().catch(() => wait(AGAIN_MS).then(go)).catch((error) => ((failed = error), null)))
  }
  if (failed) throw failed
  return chats
}

type Heard = {
  /** A reply is over: `whole`, unless it was stopped or failed. */
  onEnd: (chat: string, whole: boolean) => void
  /** Connected again after a drop: an end may have been missed. */
  onBack: () => void
}

/** A connection of its own, for as long as `use` takes. */
async function connected<T>(hermes: Hermes, use: (socket: HermesSocket) => Promise<T>, heard?: Heard): Promise<T> {
  let socket!: HermesSocket
  let up = false
  try {
    await new Promise<void>((open, fail) => {
      setTimeout(() => fail(new Error('Can’t reach Hermes')), CONNECT_MS).unref()
      socket = openSocket(hermes, {
        onOpen: () => {
          if (up) heard?.onBack()
          up = true
          open()
        },
        onEvent: (e) => {
          const { continuing, status = 'complete' } = (e.payload ?? {}) as { continuing?: boolean; status?: string }
          if (e.type === 'message.complete' && !continuing) heard?.onEnd(e.session_id ?? '', status === 'complete')
        },
      })
    })
    return await use(socket)
  } finally {
    socket.close()
  }
}

type Row = { role: string; content?: unknown; display_kind?: string | null; finish_reason?: string | null }

/** As Hermes keeps a reply that was stopped, or that failed. */
const cutShort = ({ display_kind, finish_reason }: Row) => display_kind === 'failed_turn' || finish_reason === 'interrupted'

/** Everything the agent has said since it was last spoken to: nothing, if it was cut short. */
async function lastReply(hermes: Hermes, { agent, chat }: Place) {
  const read = () => hermes.read<{ messages?: Row[] }>(
    `/api/sessions/${encodeURIComponent(chat)}/messages?profile=${encodeURIComponent(agent)}&order=latest&limit=100&inline_images=false`, 10_000,
  )
  let page = await read()
  // (Away for a moment, as it is while it restarts: there's nobody to ask again later.)
  for (let i = 0; !page && i < 15; i++) page = await wait(AGAIN_MS).then(read)
  const rows = page?.messages ?? []
  const said: string[] = []
  for (const row of rows.toReversed()) {
    if (beginsTurn(row)) break
    if (row.role !== 'assistant') continue
    if (cutShort(row)) return ''
    if (typeof row.content === 'string') said.unshift(row.content)
  }
  return said.join('\n')
}

/** The chats being followed, each by the time it was last spoken in. */
const following = new Map<string, { place: Place; again: boolean; stop: () => void }>()
const keyOf = (hermes: Hermes, { agent, chat }: Pick<Place, 'agent' | 'chat'>) => `${hermes.target.id}/${agent}/${chat}`

/** Wait for the reply under way in a chat, and start what it asks for. */
async function follow(hermes: Hermes, place: Place) {
  const key = keyOf(hermes, place)
  const already = following.get(key)
  // (With the project as it is by now.)
  if (already) return void Object.assign(already, { place, again: true })
  let ended = (_whole: boolean) => {}
  let look = async () => {}
  // What its events call it: where the dashboard keeps the chats, a name of its own for as long as it's open.
  let live = place.chat
  const me = { place, again: false, stop: () => ended(false) }
  following.set(key, me)
  const off = onDrop((gone) => gone === hermes && me.stop())
  try {
    await connected(hermes, async (socket) => {
      do {
        me.again = false
        const over = new Promise<boolean>((done) => {
          ended = done
          setTimeout(() => done(false), LONGEST_MS).unref()
        })
        look = async () => {
          const chat = await socket.call<{ session_id?: string; running?: boolean; pending?: unknown[] }>('session.resume', {
            session_id: place.chat, profile: place.agent, source: 'desktop', omit_messages: true, lazy: true,
          })
          const name = chat.session_id ?? place.chat
          if (name !== live) {
            // (Its end may have come before its name did.)
            live = name
            return look()
          }
          // (A message just sent waits there for a moment before its reply is under way.)
          if (!chat.running && !chat.pending?.length) ended(true)
        }
        await look()
        if (await over) await startAll(hermes, socket, me.place, asksIn(await lastReply(hermes, place)))
      } while (me.again)
    }, {
      onEnd: (chat, whole) => void (chat === live && ended(whole)),
      onBack: () => void look().catch(() => {}),
    })
  } finally {
    following.delete(key)
    off()
  }
}

export function stopSideChats() {
  for (const { stop } of following.values()) stop()
}

const text = (v: unknown, most: number): v is string => typeof v === 'string' && !!v && v.length <= most

export async function handleSideChats(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
  if (url.pathname !== '/murmur/side-chats') return false
  if (req.method !== 'POST') return reply(res, 405, { error: 'method_not_allowed' })
  const hermes = hermesFor(req, url)
  if (!hermes) return reply(res, 409, { error: 'hermes_gone' })
  const body = (await readJson(req).catch(() => null)) as (Place & { asks?: Ask[]; find?: boolean }) | null
  const bad = () => reply(res, 400, { error: 'bad_request' })
  if (!body || !text(body.agent, 64) || !text(body.chat, 512)) return bad()
  const { asks, find: only, ...place } = body
  if (asks && (!Array.isArray(asks) || !asks.length || asks.length > MOST_ASKS || !asks.every((a) => text(a?.title, 80) && text(a?.brief, 5000)))) return bad()
  if (asks && only) return reply(res, 200, { chats: await find(hermes, place, asks) })
  if (!text(body.project, 64) || !text(body.name, 200) || !text(body.folder, 1024) || !Array.isArray(body.mates) || !body.mates.every((m) => text(m, 64)) ||
    (body.model && (!text(body.model.model, 200) || !text(body.model.provider, 200)))) return bad()
  if (!asks) {
    void follow(hermes, place).catch(() => {})
    return reply(res, 200, { ok: true })
  }
  try {
    return reply(res, 200, { chats: await connected(hermes, (socket) => startAll(hermes, socket, place, asks)) })
  } catch {
    return reply(res, 503, { error: 'unavailable' })
  }
}
