// One small reading for the wrist. Reply only to a chat in that reading.
import { randomUUID } from 'node:crypto'
import type http from 'node:http'
import { agentName, type NamedProfile } from '../shared/agents.ts'
import { hexHue } from '../shared/hues.ts'
import { chatHref, chatTag, type Note } from '../shared/notes.ts'
import { oneLine, saidBy, type SaidRow } from '../shared/said.ts'
import { instance, knownTargets, onDrop } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, sendJson } from './http.ts'
import { inOrder } from './said.ts'
import { openSocket } from './socket.ts'
import { canCall, handleCall, onCall, stopCalls } from './wrist-call.ts'
import { currentTurns } from './watch.ts'

type Chat = {
  id: string
  resolved_id?: string
  title?: string
  preview?: string
  last_active?: number
  started_at?: number
  archived?: boolean
  hidden?: boolean
  profile_name?: string
  source?: string
  profile?: string
  cron_job_id?: string
  message_count?: number
}
type Agent = NamedProfile & { canonical_session?: Chat }
type Reply = { chat: string; after: string }
type Message = Partial<Reply> & { destination?: string; text?: string; reply?: string; wrist?: string; only?: string; hermes?: string; profile?: string }
type Active = { sessions: Parameters<typeof currentTurns>[0]; partial?: boolean }
const q = encodeURIComponent
const time = (chat: Chat) => chat.last_active || chat.started_at || 0

// Changing even the address under a saved entry retires the destination.
const destinations = new WeakMap<Pick<Hermes, 'read' | 'peek'>, string>()
const answered = new Set<string>()
// A watch reads every three seconds while the chat is in front. It can
// disappear without a last message, and isn't a device to send pushes to.
const screens = new Map<string, { hermes: Hermes; href: string; tag: string; until: number }>()
function viewing(wrist: string | undefined, hermes: Hermes, profile: string, id: string) {
  if (typeof wrist !== 'string' || !wrist || wrist.length > 64) return
  screens.delete(wrist)
  screens.set(wrist, { hermes, href: chatHref({ profile, id }), tag: chatTag(id), until: Date.now() + 7000 })
  if (screens.size > 24) screens.delete(screens.keys().next().value!)
}

export function onWrist(from: string, note: Note) {
  const hermes = main()
  if (!hermes || from !== hermes.target.id) return false
  for (const [key, screen] of screens) {
    if (screen.until <= Date.now()) screens.delete(key)
    else if (screen.hermes === hermes && screen.href === note.href && screen.tag === note.tag) return true
  }
  return onCall(hermes, note)
}

function main() {
  const first = knownTargets()[0]
  return first && instance(first)
}

function destinationOf(hermes: Pick<Hermes, 'read' | 'peek'>, profile: string) {
  if (!destinations.has(hermes)) destinations.set(hermes, randomUUID())
  return destinations.get(hermes) + '/' + profile
}

const replyKey = (destination: string, chat: string, after: string) => JSON.stringify([destination, chat, after])

export async function recent(hermes: Pick<Hermes, 'read' | 'peek'>, agent: Agent, only?: string) {
  const profile = q(agent.name)
  const [listed, [active]] = await Promise.all([
    hermes.read<{ sessions: Chat[] }>(
      `/api/sessions?profile=${profile}&order=recent&limit=8&min_messages=1&exclude_sources=cron,kanban,tool,oneshot`,
    ),
    hermes.peek([['session.active_list', { profile: agent.name }]]) as Promise<[Active | null]>,
  ])
  if (!Array.isArray(listed?.sessions)) throw Error('No chats list')
  const ordinary = (s: Chat) => s.id && !s.archived && s.message_count !== 0 && (!s.profile || s.profile === agent.name)
    && (!s.profile_name || s.profile_name === agent.name)
    && !s.cron_job_id && !['bot_room', 'cron', 'kanban', 'tool', 'oneshot'].includes(s.source ?? '') && !s.title?.startsWith('Group: ')
  const rows = listed.sessions.filter(ordinary)
  const byId = new Map(rows.map(row => [row.id, row]))
  const canonical = agent.canonical_session
  if (canonical && ordinary(canonical)) {
    const id = canonical.resolved_id || canonical.id
    const row = listed.sessions.find(s => s.id === id)
    if (!row || ordinary(row)) byId.set(id, { ...canonical, ...row, id, title: 'Main chat' })
  }
  // A mirrored note can outlive the recent list. Never resume by title or
  // trust an arbitrary id. Require the saved row to name this agent too.
  if (only && !byId.has(only) && !listed.sessions.some(s => s.id === only) && validChat(only)) {
    const row = await hermes.read<Chat>(`/api/sessions/${q(only)}?profile=${profile}`)
    if (row?.id === only && (row.profile ?? row.profile_name) === agent.name && !row.hidden && ordinary(row))
      byId.set(only, row)
  }
  const latest = only ? [...byId.values()].filter(chat => chat.id === only)
    : [...byId.values()].sort((a, b) => time(b) - time(a)).slice(0, 4)
  const turns = currentTurns(Array.isArray(active?.sessions) ? active.sessions : [])
  const state = (id: string) => {
    const turn = turns.get(id)
    if (turn?.status === 'waiting') return 'waiting'
    if (turn && ['working', 'starting', 'streaming'].includes(turn.status)) return 'working'
    if (!active || active.partial || !Array.isArray(active.sessions) || (turns.has(id) && turn?.status !== 'idle')) return 'unknown'
    return 'idle'
  }

  const chats = await Promise.all(latest.map(async (chat) => {
    const page = await hermes.read<{ messages: SaidRow[]; profile?: string; session_id?: string; pagination?: { order?: string } }>(
      `/api/sessions/${q(chat.id)}/messages?profile=${profile}&order=latest&limit=12&include_compacted=true&inline_images=false&tool_preview_chars=1`,
    )
    const messages = Array.isArray(page?.messages) && (!page.profile || page.profile === agent.name)
      && (!page.session_id || page.session_id === chat.id) ? inOrder(page.messages, page.pagination?.order) : []
    let reply: string | undefined
    let replyTo: string | undefined
    let newer = false
    for (const row of messages.toReversed()) {
      if (row.role === 'user' && saidBy(row)) newer = true
      if (row.role !== 'assistant' || (Array.isArray(row.tool_calls) && row.tool_calls.length)) continue
      reply = saidBy(row, 900)?.text
      if (reply) {
        // The saved row distinguishes even two identical answers. Older
        // phones and servers leave it out, so the watch only offers a read.
        if (!newer && Number.isSafeInteger(row.id) &&
          !answered.has(replyKey(destinationOf(hermes, agent.name), chat.id, String(row.id)))) replyTo = String(row.id)
        break
      }
    }
    const title = saidBy({ role: 'user', content: chat.title || chat.preview })?.text || 'Chat'
    return { id: chat.id, title: oneLine(title, 70), reply, replyTo, state: state(chat.id) }
  }))
  if (only) return { chats, state: state(only) }
  // Older Hermes lists every agent's live chats, even when asked for just one.
  const states = await Promise.all([...turns].map(async ([key, turn]) => {
    const status = state(key)
    if (status === 'idle') return
    if (turn?.profile) return turn.profile === agent.name ? status : undefined
    if (byId.has(key)) return status
    const chat = await hermes.read<Chat>(`/api/sessions/${q(key)}?profile=${profile}`)
    if (chat?.id === key) return status
  }))
  const status = states.includes('waiting') ? 'waiting' : states.includes('working') ? 'working'
    : !active || active.partial || !Array.isArray(active.sessions) || states.includes('unknown') ? 'unknown' : 'idle'
  return { chats, state: status }
}

// Keep the originating connection until the turn ends, even if the wrist
// goes to sleep. A reconnect must never submit again.
const pending = new Set<() => void>()
export function stopWrist() {
  stopCalls()
  screens.clear()
  for (const stop of pending) stop()
  answered.clear()
}

type Resumed = {
  session_id: string
  stored_session_id?: string
  session_key?: string
  info?: { profile_name?: string }
  running?: boolean
  status?: string
  pending_approval?: unknown
  queued?: unknown
  open_requests?: unknown[]
  prompts?: unknown[]
}

export function sendFromWrist(hermes: Hermes, profile: string, text: string, current: () => boolean, reply?: Reply, wrist?: string) {
  return new Promise<string | undefined>((resolve) => {
    if (pending.size >= 8) return resolve(undefined)
    let started = false
    let closed = false
    let complete = false
    let runtime: string | undefined
    let timer = setTimeout(stop, 7000)
    const off = onDrop((old) => { if (old === hermes) stop() })
    function stop() {
      if (closed) return
      closed = true
      clearTimeout(timer)
      pending.delete(stop)
      off()
      socket.close()
      resolve(undefined)
    }
    pending.add(stop)
    const socket = openSocket(hermes, {
      onOpen() {
        if (started || !current()) return stop()
        started = true
        void submit().catch(stop)
      },
      onEvent(event) {
        if (!runtime || event.session_id !== runtime || (event.type !== 'message.complete' && event.type !== 'error')) return
        if (event.type === 'message.complete' && (event.payload as { continuing?: boolean })?.continuing) return
        complete = true
        if (accepted) stop()
      },
    })
    let accepted = false
    async function submit() {
      let stored: string
      if (reply) {
        const chat = await socket.call<Resumed>('session.resume', {
          session_id: reply.chat, profile, source: 'desktop', omit_messages: true, lazy: true,
        }, 3000)
        // The dashboard gives this connection a live id of its own.
        if ((socket.model === 'gateway' && chat.session_id !== reply.chat)
          || (chat.stored_session_id && chat.stored_session_id !== reply.chat)
          || (chat.session_key && chat.session_key !== reply.chat)
          || (chat.info?.profile_name && chat.info.profile_name !== profile)
          || chat.running || (chat.status && chat.status !== 'idle')
          || chat.queued || chat.pending_approval || chat.open_requests?.length || chat.prompts?.length) return stop()
        if (closed || !current() || (await primary(hermes))?.name !== profile) return stop()
        stored = reply.chat
        runtime = chat.session_id
      } else {
        const chat = await socket.call<{ session_id: string; stored_session_id: string }>(
          'session.create', { profile, source: 'desktop' }, 3000,
        )
        stored = chat.stored_session_id
        runtime = chat.session_id
      }
      if (closed || !current() || !runtime || !stored) return stop()
      if (reply) {
        // Two reads may both see the same last reply before Hermes saves
        // the next turn. Claim it before submitting, even if the receipt is lost.
        const key = replyKey(destinationOf(hermes, profile), stored, reply.after)
        if (answered.has(key)) return stop()
        answered.add(key)
        if (answered.size > 128) answered.delete(answered.values().next().value!)
      }
      // An answer can beat even the receipt for a new chat.
      viewing(wrist, hermes, profile, stored)
      const receipt = await socket.call<{ status?: string }>('prompt.submit', { profile, session_id: runtime, text }, 3500)
      if (closed || !['streaming', 'queued', 'started', 'terminal'].includes(receipt?.status ?? '')) return stop()
      accepted = true
      resolve(stored)
      clearTimeout(timer)
      timer = setTimeout(stop, 45 * 60_000)
      timer.unref()
      if (complete) stop()
    }
  })
}

async function primary(hermes: Hermes) {
  const [list] = await hermes.peek([['profiles.list']]) as [{ profiles?: Agent[] } | null]
  if (!Array.isArray(list?.profiles)) return null
  return list.profiles.find(p => p.is_default)
}

const validChat = (id: unknown): id is string =>
  typeof id === 'string' && !!id && id.length <= 512 && id !== '.' && id !== '..' && !/[\\/\x00-\x1f\x7f]/.test(id)

export async function handleWrist(req: http.IncomingMessage, res: http.ServerResponse, call = false) {
  const send = req.method === 'POST'
  if (!send && (call || req.method !== 'GET')) return sendJson(res, 405, {})
  const hermes = main()
  if (!hermes) return sendJson(res, 409, { problem: 'noAgent' })
  const resolve = async () => {
    const agent = await primary(hermes)
    if (!agent?.name) return
    const profile = agent.name
    return {
      hermes, profile, destination: destinationOf(hermes, profile),
      current: () => main() === hermes,
      sameAgent: async () => (await primary(hermes))?.name === profile,
    }
  }
  if (call) return handleCall(req, res, hermes, resolve)
  const agent = await primary(hermes)
  if (agent === null) return sendJson(res, 503, {})
  if (!agent?.name) return sendJson(res, 409, { problem: 'noAgent' })
  const destination = destinationOf(hermes, agent.name)
  const current = () => main() === hermes && !res.destroyed
  const body = send ? await readJson(req, 16_384).catch(() => null) as Message | null : null
  if (body && typeof body === 'object' && 'only' in body) {
    if (!validChat(body.only) || body.profile !== agent.name || body.hermes !== hermes.target.id)
      return sendJson(res, 409, { problem: 'chatChanged' })
  } else if (send) {
    if (!current() || body?.destination !== destination) return sendJson(res, 409, { problem: 'changed' })
    // An older server ignores extra fields. Never give it a new chat's
    // "text" in a request meant to continue a conversation.
    const continuing = 'chat' in body || 'after' in body || 'reply' in body
    const words = continuing ? body.reply : body.text
    const text = typeof words === 'string' ? words.trim() : ''
    if (!text || Buffer.byteLength(text) > 4096) return sendJson(res, 400, {})
    let reply: Reply | undefined
    if (continuing) {
      const { chat, after } = body
      if ('text' in body || !validChat(chat) || typeof after !== 'string' || !after) return sendJson(res, 400, {})
      const home = await recent(hermes, agent, chat).catch(() => null)
      if (!home || !current()) return sendJson(res, 503, {})
      if (home.state !== 'idle' || home.chats[0]?.replyTo !== after) return sendJson(res, 409, { problem: 'chatChanged' })
      reply = { chat, after }
    }
    const sent = await sendFromWrist(hermes, agent.name, text, current, reply, body.wrist)
    return sent ? sendJson(res, 200, { sent }) : sendJson(res, 503, {})
  }
  const [home, voice] = await Promise.all([
    recent(hermes, agent, body?.only).catch(() => null),
    body ? false : canCall(hermes, agent.name).catch(() => false),
  ])
  if (!home || !current()) return sendJson(res, 503, {})
  if (body?.only) {
    if (!home.chats.length) return sendJson(res, 409, { problem: 'chatChanged' })
    viewing(body.wrist, hermes, agent.name, body.only)
  }
  const hue = (agent.ui_meta?.murmur as { hue?: unknown })?.hue
  const color = (agent.ui_meta?.['hermes-bots'] as { color?: unknown })?.color
  sendJson(res, 200, { home: {
    ...home, ...(voice && { canCall: true }), hermes: hermes.target.id, destination, seed: agent.name, name: oneLine(agentName(agent), 60),
    hue: typeof hue === 'number' ? hue : hexHue(color) ?? 278,
  } })
}
