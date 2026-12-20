// One small reading for the wrist. A message starts its own ordinary chat so
// there's no guess about which of the person's conversations to continue.
import { randomUUID } from 'node:crypto'
import type http from 'node:http'
import { agentName, type NamedProfile } from '../shared/agents.ts'
import { hexHue } from '../shared/hues.ts'
import { oneLine, saidBy, type SaidRow } from '../shared/said.ts'
import { instance, knownTargets, onDrop } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, sendJson } from './http.ts'
import { inOrder } from './said.ts'
import { openSocket } from './socket.ts'
import { canCall, handleCall, stopCalls } from './wrist-call.ts'
import { currentTurns } from './watch.ts'

type Chat = {
  id: string
  resolved_id?: string
  title?: string
  preview?: string
  last_active?: number
  started_at?: number
  archived?: boolean
  source?: string
  message_count?: number
}
type Agent = NamedProfile & { canonical_session?: Chat }
type Active = { sessions: Parameters<typeof currentTurns>[0]; partial?: boolean }
const q = encodeURIComponent
const time = (chat: Chat) => chat.last_active || chat.started_at || 0

// Changing even the address under a saved entry retires the destination.
const destinations = new WeakMap<Hermes, string>()
function main() {
  const first = knownTargets()[0]
  return first && instance(first)
}

function destinationOf(hermes: Hermes, profile: string) {
  if (!destinations.has(hermes)) destinations.set(hermes, randomUUID())
  return destinations.get(hermes) + '/' + profile
}

export async function recent(hermes: Pick<Hermes, 'read' | 'peek'>, agent: Agent) {
  const profile = q(agent.name)
  const [listed, [active]] = await Promise.all([
    hermes.read<{ sessions: Chat[] }>(
      `/api/sessions?profile=${profile}&order=recent&limit=8&min_messages=1&exclude_sources=cron,kanban,tool,oneshot`,
    ),
    hermes.peek([['session.active_list', { profile: agent.name }]]) as Promise<[Active | null]>,
  ])
  if (!Array.isArray(listed?.sessions)) throw Error('No chats list')
  const rows = listed.sessions.filter((s) =>
    s.id && !s.archived && s.message_count !== 0 && s.source !== 'bot_room' && s.source !== 'cron' && !s.title?.startsWith('Group: '),
  )
  const byId = new Map(rows.map(row => [row.id, row]))
  const canonical = agent.canonical_session
  if (canonical?.id && !canonical.archived && canonical.message_count !== 0) {
    const id = canonical.resolved_id || canonical.id
    byId.set(id, { ...canonical, ...byId.get(id), id, title: 'Main chat' })
  }
  const latest = [...byId.values()].sort((a, b) => time(b) - time(a)).slice(0, 4)
  const turns = currentTurns(Array.isArray(active?.sessions) ? active.sessions : [])
  const state = (id: string) => {
    const turn = turns.get(id)
    if (turn?.status === 'waiting') return 'waiting'
    if (turn?.status === 'working' || turn?.status === 'starting') return 'working'
    if (!active || active.partial || !Array.isArray(active.sessions) || (turns.has(id) && !turn)) return 'unknown'
    return 'idle'
  }

  const chats = await Promise.all(latest.map(async (chat) => {
    const page = await hermes.read<{ messages: SaidRow[]; pagination?: { order?: string } }>(
      `/api/sessions/${q(chat.id)}/messages?profile=${profile}&order=latest&limit=12&include_compacted=true&inline_images=false&tool_preview_chars=1`,
    )
    const messages = Array.isArray(page?.messages) ? inOrder(page.messages, page.pagination?.order) : []
    let reply: string | undefined
    for (const row of messages.reverse()) {
      if (row.role !== 'assistant' || (Array.isArray(row.tool_calls) && row.tool_calls.length)) continue
      reply = saidBy(row, 900)?.text
      if (reply) break
    }
    const title = saidBy({ role: 'user', content: chat.title || chat.preview })?.text || 'Chat'
    return { id: chat.id, title: oneLine(title, 70), reply, state: state(chat.id) }
  }))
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
// goes to sleep. A reconnect must never start another chat.
const pending = new Set<() => void>()
export function stopWrist() {
  stopCalls()
  for (const stop of pending) stop()
}

export function sendFromWrist(hermes: Hermes, profile: string, text: string, current: () => boolean) {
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
        complete = true
        if (accepted) stop()
      },
    })
    let accepted = false
    async function submit() {
      const chat = await socket.call<{ session_id: string; stored_session_id: string }>(
        'session.create', { profile, source: 'desktop' }, 3000,
      )
      runtime = chat.session_id
      if (closed || !current() || !runtime || !chat.stored_session_id) return stop()
      const receipt = await socket.call<{ status?: string }>('prompt.submit', { profile, session_id: runtime, text }, 3500)
      if (closed || !['streaming', 'queued', 'started', 'terminal'].includes(receipt?.status ?? '')) return stop()
      accepted = true
      resolve(chat.stored_session_id)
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
  if (send) {
    const body = await readJson(req, 16_384).catch(() => null) as { destination?: string; text?: string } | null
    if (!current() || body?.destination !== destination) return sendJson(res, 409, { problem: 'changed' })
    const text = typeof body.text === 'string' ? body.text.trim() : ''
    if (!text || Buffer.byteLength(text) > 4096) return sendJson(res, 400, {})
    const sent = await sendFromWrist(hermes, agent.name, text, current)
    return sent ? sendJson(res, 200, { sent }) : sendJson(res, 503, {})
  }
  const [home, voice] = await Promise.all([
    recent(hermes, agent).catch(() => null),
    canCall(hermes, agent.name).catch(() => false),
  ])
  if (!home || !current()) return sendJson(res, 503, {})
  const hue = (agent.ui_meta?.murmur as { hue?: unknown })?.hue
  const color = (agent.ui_meta?.['hermes-bots'] as { color?: unknown })?.color
  sendJson(res, 200, { home: {
    ...home, ...(voice && { canCall: true }), destination, seed: agent.name, name: oneLine(agentName(agent), 60),
    hue: typeof hue === 'number' ? hue : hexHue(color) ?? 278,
  } })
}
