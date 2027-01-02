// How Murmur talks to an agent's chats depends on where they live.
//
// In most Hermes the gateway owns them (its session authority), and the
// dashboard passes the socket straight through to it. There a chat has one id;
// every change says which version of the chat it was made against (its
// revision, and the execution generation of the reply it's about); the agent's
// questions arrive as events, answered by id; and a chat of another agent is
// reached by naming that agent with each call.
//
// In the rest the dashboard runs every chat in its own process: a chat has a
// short-lived runtime id beside its stored one, and things are asked for by
// name (session.undo, session.close, config.set model …). Those are a Hermes
// in Hermes Cloud, one set to it (dashboard.sessions: legacy), and one on a
// machine where no gateway may run.
//
// A Hermes says which kind it is in the first frame of every connection
// (gateway.ready's session_authority), and can change it across a restart.
//
// Murmur asks in the dashboard's words. On a gateway Hermes this turns each
// ask into the gateway's (gatewayWire, one per connection), and folds each
// answer and event back into the shape the rest of Murmur reads, so nothing
// above it needs to know. On any other Hermes an ask goes as it is, but for
// the few words only a gateway has (forDashboard). Shared by the app
// (src/hermes) and Murmur's server (server/socket.ts).

// Keep an explicit refusal distinct from a missing reply across the socket.
export class SubmissionMismatch extends Error {}

export type ChatModel = 'legacy' | 'gateway'

type Params = Record<string, unknown>
export type WireEvent = { type: string; session_id?: string; payload?: unknown; seq?: number; execution_generation?: unknown; [key: string]: unknown }
export type Send = <T>(method: string, params: Params, timeoutMs?: number) => Promise<T>

/**
 * How long an open connection may stay silent about where its chats are,
 * before they're taken to be in the dashboard. Every Hermes says it at once,
 * except a dashboard whose gateway is still coming up: it holds the
 * connection until it can hand it over, or closes it (up to a minute).
 */
export const READY_WAIT_MS = 65_000

/** What a connection's ready frame says about where its chats live. */
export function chatModelOf(payload: unknown): ChatModel {
  return (payload as { session_authority?: unknown } | null)?.session_authority === true ? 'gateway' : 'legacy'
}

/** Who a change names. Without names, or on a full refresh, ask everyone. */
export function changedProfiles(payload: unknown): Set<string> | undefined {
  const p = payload as { profiles?: unknown; changes?: unknown; full_refresh?: boolean } | undefined
  if (!p || p.full_refresh) return
  const names = new Set<string>()
  if (Array.isArray(p.profiles)) for (const name of p.profiles) {
    if (!str(name)) return
    names.add(name)
  }
  if (Array.isArray(p.changes)) for (const change of p.changes) {
    if (change?.full_refresh || !str(change?.profile)) return
    names.add(change.profile)
  }
  return names.size ? names : undefined
}

export type ActiveList<Row> = { sessions: Row[]; partial?: boolean; missing?: string[] }

/** An agent that didn't answer can't tell us a turn ended. */
export function covered(list: ActiveList<unknown>, scope: Set<string> | undefined, profile?: string) {
  if (scope && (!profile || !scope.has(profile))) return false
  return !list.partial || !!(profile && list.missing && !list.missing.includes(profile))
}

/**
 * One of the agent's questions, as Murmur answers it: `respond` takes what it always has ({choice}, {answers}),
 * and with a yes to a card for several routines, which of them to keep ({include}, from 1).
 */
export type Prompt = {
  sessionId: string
  id: string
  method: 'approval' | 'clarify'
  params: Params
  /** Brought back by opening the chat (it was already waiting), not asked just now. */
  replayed: boolean
  respond: (result: Params) => Promise<unknown>
}

// Keep the same decision across event, pending read and replay.
// The pending list also contains transport-only fields (allow_permanent).
export function approvalParams(id: string, promptId: string, p: Params) {
  const generation = num(p.execution_generation)
  // A routine's card says so beside its kind in the event, and as its kind in the pending list.
  const routine = [p.approval_kind, p.kind].find((k) => k === 'schedule' || k === 'schedule_edit')
  return {
    session_id: id,
    request_id: promptId,
    gateway: true,
    execution_generation: generation,
    command: p.command,
    kind: routine ? 'approval' : p.kind,
    ...(routine !== undefined && { approval_kind: routine }),
    ...(routine !== undefined && Array.isArray(p.jobs) && { jobs: p.jobs }),
    tool: p.tool,
    tool_name: p.tool_name,
    email: p.email,
    mail: p.mail,
    pattern_key: p.pattern_key,
    ...(p.pattern_keys !== undefined && { pattern_keys: p.pattern_keys }),
    payment: p.payment,
    description: p.description,
    choices: p.choices,
    ...(p.edit !== undefined && { edit: p.edit }),
    ...(p.file_diff !== undefined && { file_diff: p.file_diff }),
  }
}

export type WireHooks = {
  /** The agent asked something (or a chat being opened was already waiting on it). */
  prompt?: (prompt: Prompt) => void
  /** Something the dashboard said by itself that a gateway Hermes doesn't (where a chat stands on asking first). */
  event?: (event: WireEvent) => void
  /**
   * A message's send failed: true once it can go again, the connection it went down with back
   * (Hermes restarting, say); false for any other failure, which stands.
   */
  again?: (error: unknown) => Promise<boolean>
}

/** A refusal from Hermes, in the codes Murmur reads elsewhere (4001 gone, 4009 busy). */
export class WireError extends Error {
  code: number
  reason?: string
  data?: unknown
  constructor(message: string, code: number, reason?: string, data?: unknown) {
    super(message)
    this.code = code
    this.reason = reason
    this.data = data
  }
}

/** The answer Murmur gives for something this Hermes has no way to do: as if the method weren't there. */
const missing = (what: string) => new WireError(`${what} isn't available on this Hermes`, -32601, 'unknown_method')

const reasonOf = (error: unknown): string | undefined => {
  const e = error as { reason?: unknown; data?: { reason?: unknown }; message?: unknown } | null
  const reason = e?.reason ?? e?.data?.reason
  return typeof reason === 'string' ? reason : undefined
}

/**
 * A gateway refusal in Murmur's terms. "Gone", and "open it first" (a chat this connection never
 * opened, or opened before it dropped), are what the old runtime id's expiry was: open it again.
 * "Busy" is busy.
 */
function translated(error: unknown): unknown {
  const code = (error as { code?: unknown } | null)?.code
  if (code !== 4001) return error
  const reason = reasonOf(error)
  const message = (error as Error).message
  const field = (error as { data?: { field?: unknown } }).data?.field
  if (reason === 'not_found' || (reason === 'permission_denied' && field === 'subscription'))
    return new WireError(message, 4001, reason, (error as { data?: unknown }).data)
  if (reason === 'session_busy') return new WireError(message, 4009, reason, (error as { data?: unknown }).data)
  return new WireError(message, 4000, reason, (error as { data?: unknown }).data)
}

const STALE = new Set(['stale_generation', 'stale_revision', 'revision_conflict', 'generation_mismatch'])

/** A request id of our own: random, and fine outside a secure context (umbrel.local over http has no randomUUID). */
export function requestId(): string {
  const bytes = new Uint8Array(16)
  globalThis.crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
const utf16 = (s: string) => s.length

// Withdrawing or replacing a waiting message, or folding it into the reply,
// settles that message alone. Hermes calls this message.complete too, with
// the admission's outcome but no reply status. Keep the stream and its place.
const admissionOnly = (p: Params) => p.status == null && (p.outcome === 'cancelled' || p.outcome === 'steered')

// A nudge can be turned away after the last word, just before the reply
// ends. The two receipts can arrive in either order on this connection.
function replyEnd(generation: number) {
  let finish!: (event?: WireEvent) => void
  const ended = new Promise<WireEvent | undefined>((resolve) => { finish = resolve })
  return { generation, finish, ended }
}

function finishReply(c: Chat, event?: WireEvent) {
  c.ending?.finish(event)
  c.ending = undefined
}

async function missedReply(end: ReturnType<typeof replyEnd>) {
  // Give a missing end back to the usual history check. Time alone never
  // means the words can go again.
  const timer = setTimeout(end.finish, 5000)
  const event = await end.ended
  clearTimeout(timer)
  if (!event || event.execution_generation !== end.generation) return false
  const p = event.payload as Params | undefined
  const saved = p?.persisted_turn as Params | undefined
  // A complete receipt covers the whole, unchanged turn. It must account
  // for just the original question and the final answer.
  return p?.status === 'complete' && saved?.complete === true &&
    num(saved.user_row_id) !== undefined && num(saved.final_assistant_row_id) !== undefined &&
    Array.isArray(saved.user_row_ids) && saved.user_row_ids.length === 1 && saved.user_row_ids[0] === saved.user_row_id
}

/**
 * An ask as a Hermes whose dashboard runs the chats takes it: it refuses one with a word it doesn't
 * know. A message has no name of its own there, and always goes whole. A chat has no project of its
 * own as it's made either: it's in the one whose folder it works in, so that folder is said to be
 * meant, or an agent with a folder of their own would work there instead.
 */
export function forDashboard(method: string, params: Params): Params {
  if (method === 'prompt.submit') {
    const { submission_id: _name, clarify_batch: _batch, words: _words, ...rest } = params
    return rest
  }
  if (method === 'session.create') {
    const { project_id: project, request_id: name, ...rest } = params
    return { ...rest, ...(project !== undefined && { cwd_explicit: true }), ...(name !== undefined && { idempotency_key: name }) }
  }
  return params
}

/** The project a chat is in, as either kind of Hermes takes it: this one, or none, whatever folder it works in. */
export const membership = (project: string | null) => ({ project_membership: project ? { state: 'assigned', project_id: project } : { state: 'detached' } })

/** What Murmur knows of one chat on this connection. */
type Chat = {
  profile?: string
  revision?: number
  generation?: number
  ending?: ReturnType<typeof replyEnd>
  subscription?: string
  /** Pictures put up for the next message, by where they are. */
  photos: { path: string; mime: string }[]
  /** How much of each part of the reply under way this page has, by `turn:segment`: what goes on from there. */
  have: Map<string, number>
  turn?: string
  /** The turn under way has taken its first step: a first step again is a turn after it (see fold). */
  stepped?: boolean
  /** The model pick Hermes asked to confirm, and its token. */
  confirm?: { model: string; token: string }
  /** When each open question stops waiting, by its id. */
  deadlines: Map<string, number>
  /** Whether the chat's own switch has its agent go ahead without asking, as Hermes last said. */
  yolo?: boolean
  /** Its agent may have apps that the chat hasn't: they changed here, or may have elsewhere. */
  newApps?: boolean
  /** The version of its agent's settings that its apps are from, once Hermes has said it has them. */
  appsAsOf?: unknown
}

/** Murmur's session verbs that carry an agent on a gateway Hermes (another agent's chats live with it). */
const PROFILED = new Set([
  'session.create', 'session.resume', 'session.detach', 'session.info', 'session.interrupt', 'session.steer', 'session.redirect',
  'session.events.since', 'session.mutate', 'session.stats', 'session.context_breakdown',
  'session.control.read', 'prompt.submit', 'prompt.btw', 'prompt.background', 'approval.respond',
  'clarify.respond', 'approval.pending', 'config.set', 'config.get', 'image.attach_bytes', 'file.attach',
  'message.react', 'process.list', 'process.kill', 'process.stop', 'subagent.list', 'subagent.tail', 'subagent.interrupt',
  'slash.exec', 'command.dispatch', 'reload.mcp', 'connectors.connect', 'connection.respond', 'connection.sign_in',
])

/** How long the agents' names are taken as they were. */
const AGENTS_FOR_MS = 10_000

/** How long a message waits at most for each step of its chat taking new apps. */
const NEW_APPS_MS = 5000

/** prompt.submit's keys the gateway takes as they are. */
const SUBMIT_KEYS = ['queued', 'surface', 'voice_context', 'interrupted', 'voice_turn', 'display_kind', 'title_preview', 'finite', 'unattended', 'turn_author', 'model_override', 'clarify_batch']

const MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', heic: 'image/heic' }
const mimeOf = (path: string) => MIME[path.split('.').pop()?.toLowerCase() ?? ''] ?? 'image/png'

export type GatewayWire = ReturnType<typeof gatewayWire>

/**
 * The translation for one connection to a gateway Hermes. `send` is that
 * connection's own call; `hooks.prompt` hears the agent's questions.
 */
export function gatewayWire(send: Send, hooks: WireHooks = {}) {
  const chats = new Map<string, Chat>()
  const chat = (id: string): Chat => {
    let c = chats.get(id)
    if (!c) chats.set(id, (c = { photos: [], have: new Map(), deadlines: new Map() }))
    return c
  }

  /** Note the version fences an answer or event carries about a chat. */
  function note(id: string | undefined, from: unknown, latest = false) {
    if (!id || !from || typeof from !== 'object') return
    const f = from as Params
    const c = chat(id)
    const revision = num(f.revision)
    const generation = num(f.execution_generation)
    // Only forward, except what a refusal says: that's where the chat is now, whichever way it moved.
    if (revision !== undefined && (latest || revision >= (c.revision ?? -1))) c.revision = revision
    if (generation !== undefined && (latest || generation >= (c.generation ?? -1))) c.generation = generation
    const subscription = str(f.subscription_id)
    if (subscription) c.subscription = subscription
  }

  /**
   * Asked once more, the same way, should the connection go down with it: Hermes has it or it
   * doesn't, and under the same name it's taken once either way (a message by its submission, a
   * new chat by its request).
   */
  const once = <T>(ask: () => Promise<T>) =>
    ask().catch(async (e: unknown) => {
      if (await hooks.again?.(e)) return ask()
      throw e
    })

  const withProfile = (method: string, params: Params): Params => {
    // (An app card's calls name their chat as their owner.)
    const owner = params.owner as Params | undefined
    const id = str(params.session_id) ?? (owner?.type === 'session' ? str(owner.session_id) : undefined)
    const profile = id ? chats.get(id)?.profile : undefined
    // (A plugin's own call about a chat runs in that chat's agent too.)
    const carries = PROFILED.has(method) || method.startsWith('plugin.')
    return profile && !('profile' in params) && carries ? { ...params, profile } : params
  }

  async function raw<T>(method: string, params: Params, timeoutMs?: number): Promise<T> {
    try {
      return await send<T>(method, withProfile(method, params), timeoutMs)
    } catch (e) {
      throw translated(e)
    }
  }

  /** The chat's fences as Hermes has them now (another device moved it on). */
  async function refresh(id: string) {
    const info = await raw<Params>('session.info', { session_id: id }).catch(() => null)
    note(id, info)
    note(id, (info?.info as Params | undefined) ?? undefined)
  }

  /** A call that needs the chat's current fences: read again and tried once more if another change got there first. */
  async function fenced<T>(id: string, make: (c: Chat) => Params, method: string, timeoutMs?: number): Promise<T> {
    const c = chat(id)
    if (c.revision === undefined || c.generation === undefined) await refresh(id)
    try {
      return await raw<T>(method, make(c), timeoutMs)
    } catch (e) {
      if (!STALE.has(reasonOf(e) ?? '')) throw e
      // The refusal says where the chat is now; failing that, ask.
      const before = [c.revision, c.generation]
      note(id, (e as { data?: unknown }).data, true)
      if (c.revision === before[0] && c.generation === before[1]) await refresh(id)
      return raw<T>(method, make(c), timeoutMs)
    }
  }

  /** One change to a stored chat (session.mutate), fenced on its revision and generation. */
  async function mutate<T = Params>(id: string, operation: string, payload: Params) {
    const res = await fenced<T & Params>(
      id,
      (c) => ({
        session_id: id,
        request_id: requestId(),
        expected_revision: c.revision ?? 0,
        ...(c.generation !== undefined && { expected_generation: c.generation }),
        operation,
        payload,
      }),
      'session.mutate',
    )
    note(id, res)
    return res
  }

  // ── The agent's questions ──────────────────────────────────────────────

  function asked(id: string, p: Params, replayed: boolean) {
    const kind = p.kind
    const promptId = str(p.prompt_id)
    if (!promptId || (kind !== 'approval' && kind !== 'clarify')) return
    const generation = num(p.execution_generation)
    const timeout = num(p.timeout_s)
    if (timeout) chat(id).deadlines.set(promptId, Date.now() + timeout * 1000)
    const params: Params =
      kind === 'approval'
        ? approvalParams(id, promptId, p)
        : { session_id: id, question: p.question, choices: p.choices, multi_select: p.multi_select }
    hooks.prompt?.({
      sessionId: id,
      id: promptId,
      method: kind,
      params,
      replayed,
      respond: (result) => {
        const fence = { session_id: id, prompt_id: promptId, execution_generation: generation ?? chat(id).generation ?? 0 }
        if (kind === 'approval') {
          const include = Array.isArray(result.include) ? { include: result.include } : {}
          return raw('approval.respond', { ...fence, choice: String(result.choice ?? 'deny'), ...include })
        }
        const answers = (result.answers ?? {}) as Record<string, unknown>
        const answer = answers.q0 ?? Object.values(answers)[0] ?? ''
        return raw('clarify.respond', { ...fence, answer: Array.isArray(answer) ? answer.join(', ') : String(answer) })
      },
    })
  }

  // ── Opening a chat mid-reply ───────────────────────────────────────────

  /**
   * The reply under way when a chat is opened: what Hermes still holds of it.
   * Its last part from the start, as legacy Hermes's `inflight` gave it, when
   * the chat's replay window still reaches back that far; otherwise nothing,
   * and the rest of that part is held back until the reply ends with all of it.
   * Read to the newest event, not just to where the resume stood: whatever
   * streamed in meanwhile was held back (its start wasn't here yet), so it's
   * in this. A page already following the reply keeps its own place in it.
   */
  async function inflight(id: string, epoch: string | undefined) {
    if (!epoch) return undefined
    const since = await raw<{ events?: WireEvent[]; snapshot_required?: boolean }>('session.events.since', {
      session_id: id,
      replay_epoch: epoch,
      last_sequence: 0,
    }).catch(() => null)
    const c = chat(id)
    if (!since || since.snapshot_required) return undefined
    let text = ''
    let key: string | undefined
    let turn: string | undefined
    // Where this reply's words start in its part: past a reply that went before it in the same turn (see fold).
    let from = 0
    let stepped = false
    for (const ev of since.events ?? []) {
      const p = (ev.payload ?? {}) as Params
      if (ev.type === 'message.start') {
        turn = str(p.turn_id)
        text = ''
        key = undefined
        from = 0
        stepped = false
      } else if (ev.type === 'message.interim' || (ev.type === 'message.complete' && !admissionOnly(p))) {
        text = ''
        key = undefined
        from = 0
      } else if (ev.type === 'agent.step' && num(p.iteration) === 1) {
        if (stepped) from = utf16(text)
        stepped = true
      } else if (ev.type === 'message.delta' && typeof p.text === 'string') {
        const at = `${String(p.turn_id ?? '')}:${String(p.segment ?? 0)}`
        if (at !== key) {
          if (num(p.offset) !== 0) continue
          key = at
          text = ''
        }
        const offset = num(p.offset) ?? 0
        if (offset <= utf16(text) && offset + utf16(p.text) > utf16(text)) text = text.slice(0, offset) + p.text
      }
    }
    if (key && !c.have.has(key)) {
      if (turn) c.turn = turn
      c.have.set(key, utf16(text))
      c.stepped = stepped
    }
    const reply = text.slice(from)
    return reply ? { assistant: reply, streaming: true } : undefined
  }

  // ── What a chat waits on ───────────────────────────────────────────────

  /**
   * The agent's questions a chat is still waiting on, as the requests Murmur
   * reads them as (legacy Hermes's open_requests): its approvals, which the
   * gateway lists, and its one-at-a-time questions, which it doesn't; those
   * are read from the chat's newest events, where a question waiting is the
   * last thing said (nothing streams while it waits).
   */
  async function waiting(id: string, latest: Params) {
    let gatewayEvents: WireEvent[] = []
    const pending = await raw<{ approvals?: Params[] }>('approval.pending', { session_id: id })
    // approval.pending says which are still open. Only the matching
    // request event may know the generation a reply has to name.
    const approvalsById = new Map<string, Params>()
    const epoch = str(latest.replay_epoch)
    const newest = num(latest.latest_seq) ?? num(latest.last_sequence) ?? 0
    const open = new Map<string, Params>()
    for (const back of [128, 16]) {
      if (!epoch) break
      const tail = await raw<{ events?: WireEvent[]; truncated?: boolean }>('session.events.since', {
        session_id: id,
        replay_epoch: epoch,
        last_sequence: Math.max(0, newest - back),
      }).catch(() => null)
      if (!tail || tail.truncated) continue
      gatewayEvents = tail.events ?? []
      for (const ev of tail.events ?? []) {
        const p = (ev.payload ?? {}) as Params
        const promptId = str(p.prompt_id)
        if (!promptId) continue
        const generation = num(p.execution_generation) ?? num(ev.execution_generation)
        if (ev.type === 'approval.request') approvalsById.set(promptId, { ...p, execution_generation: generation })
        if (ev.type === 'clarify.request') open.set(promptId, { id: promptId, method: 'clarify', params: { session_id: id, question: p.question, choices: p.choices, multi_select: p.multi_select } })
        if (ev.type === 'clarify.settled') open.delete(promptId)
      }
      break
    }
    const approvals = (pending?.approvals ?? []).flatMap((a) => {
      const prompt = str(a.request_id)
      if (!prompt) return []
      const event = approvalsById.get(prompt)
      const generation = num(a.execution_generation) ?? event?.execution_generation
      return [{ id: prompt, method: 'approval', params: approvalParams(id, prompt, { kind: 'approval', ...event, ...a, execution_generation: generation }) }]
    })
    return { requests: [...approvals, ...open.values()], gatewayEvents }
  }

  // ── Asking first ───────────────────────────────────────────────────────
  // The dashboard said in a chat's `session.info`, whenever it changed, whether its agent goes ahead
  // without asking: `yolo`, and `approval_mode: off` when that's so for all of the agent. A gateway
  // Hermes says only the chat's own switch, in the chat's info and never as news of its own, and keeps
  // the agent's in its settings. Both are read and said here, the dashboard's way.

  /** Each agent's approval mode, by agent ('' for the connection's own), as last read. */
  const modes = new Map<string, string>()
  const whose = (id: string | undefined) => {
    const profile = (id && chats.get(id)?.profile) || ''
    return profile === 'default' ? '' : profile
  }

  /** A chat's info with its asking as the dashboard said it, the chat's own switch noted. */
  function asking(id: string, info: Params): Params {
    if (typeof info.yolo !== 'boolean') return info
    chat(id).yolo = info.yolo
    const mode = modes.get(whose(id))
    if (mode === undefined) return info
    return { ...info, yolo: info.yolo || mode === 'off', approval_mode: mode }
  }

  /** Says where a chat stands, as the dashboard's `session.info` did after a change. */
  function tellAsking(id: string) {
    const yolo = chats.get(id)?.yolo
    if (yolo !== undefined) hooks.event?.({ type: 'session.info', session_id: id, payload: asking(id, { yolo }) })
  }

  /** An opened chat's info, its agent's approval mode read alongside; said again once it's been taken in. */
  async function saidOfAsking(id: string, info: unknown) {
    if (!info || typeof info !== 'object') return undefined
    const profile = chats.get(id)?.profile
    const mode = await raw<Params>('config.get', { ...(profile && { profile }), key: 'approvals.mode' }).catch(() => null)
    if (typeof mode?.value === 'string') modes.set(whose(id), mode.value)
    const said = asking(id, info as Params)
    setTimeout(() => tellAsking(id), 0)
    return said
  }

  /** Another device may have thrown a chat's switch: read it again for the chats open here that changed. */
  function recheckAsking(changed: unknown) {
    for (const change of Array.isArray(changed) ? (changed as Params[]) : []) {
      for (const id of Array.isArray(change.session_ids) ? (change.session_ids as unknown[]) : []) {
        const c = typeof id === 'string' ? chats.get(id) : undefined
        if (!c?.subscription || c.yolo === undefined) continue
        void raw<Params>('config.get', { session_id: id, key: 'yolo' })
          .then((res) => {
            const yolo = res.value === '1'
            if (c.yolo === yolo) return
            c.yolo = yolo
            tellAsking(id as string)
          })
          .catch(() => {})
      }
    }
  }

  // ── An agent's apps, in its chats ──────────────────────────────────────
  // The dashboard moved every open chat onto its agent's apps as they changed. A gateway Hermes moves one
  // only when it's opened anew or a reload names it, and never mid-reply, and says nothing when they change
  // elsewhere. So the chats open here are named as they change here, and any that may not have them takes
  // them before its next message at the latest.

  /** Has a chat take its agent's apps as they are now, if they've changed since it last did. */
  async function takeApps(id: string) {
    const c = chat(id)
    try {
      const { mtime, mcp_rev: rev } = await raw<Params>('config.get', { session_id: id, key: 'mtime' }, NEW_APPS_MS)
      if (!mtime || mtime !== c.appsAsOf) {
        // Told which apps the chat has (`rev`), Hermes answers at once: untold, it waits for any that's down.
        const { session } = await raw<Params>('reload.mcp', { session_id: id, confirm: true, rev }, NEW_APPS_MS)
        // (`busy`: it's mid-reply.)
        if (session !== 'applied' && session !== 'unchanged') return
        c.appsAsOf = mtime
      }
      c.newApps = false
    } catch {
      // Before its next message, then.
    }
  }

  /** The chats open here may lack an app of their agent's from now on. */
  function appsMayChange() {
    for (const c of chats.values()) if (c.subscription) c.newApps = true
  }

  // ── Murmur's asks, in the gateway's words ──────────────────────────────

  /** The agents, looked up again after a little while: a live list is asked for every few seconds. */
  let agents: { names: Promise<string[]>; at: number } | undefined
  function agentNames() {
    if (!agents || Date.now() - agents.at > AGENTS_FOR_MS) {
      const names = raw<{ profiles?: Params[] }>('profiles.list', {}).then((res) =>
        (res.profiles ?? []).flatMap((p) => (str(p.name) ? [String(p.name)] : [])),
      )
      agents = { names, at: Date.now() }
      // A list that couldn't be had is asked for again next time.
      names.catch(() => (agents = undefined))
    }
    return agents.names
  }

  async function call<T>(method: string, params: Params = {}, timeoutMs?: number, valid?: () => boolean): Promise<T> {
    // Each attempt must still belong to the same open chat, even after a
    // refresh or a reconnect inside the translation.
    const check = () => {
      if (valid && !valid()) throw new Error('The chat changed.')
    }
    const id = str(params.session_id)
    // Whose chat it is, when the ask says: every later call about it says so too.
    const named = str(params.profile)
    if (id && named && PROFILED.has(method)) chat(id).profile = named
    switch (method) {
      case 'session.create': {
        if (params.messages !== undefined) throw missing('Starting a chat from messages')
        const profile = str(params.profile)
        const out: Params = {
          ...(profile && { profile }),
          // Asked again under the same name, Hermes gives the chat it made the first time.
          request_id: str(params.request_id) ?? requestId(),
          source: 'gui',
          ...(str(params.project_id) && { project_id: params.project_id }),
          ...(str(params.cwd) && { cwd: params.cwd }),
          ...(str(params.model) && str(params.provider) && { model: params.model, provider: params.provider }),
          ...(str(params.reasoning_effort) && { reasoning: params.reasoning_effort }),
          ...(str(params.title) && { title: params.title }),
          ...(params.hidden === true && { hidden: true }),
        }
        const res = await once(() => {
          check()
          return raw<Params>('session.create', out, timeoutMs)
        })
        const sid = String(res.session_id ?? '')
        if (profile) chat(sid).profile = profile
        note(sid, res)
        const info = await saidOfAsking(sid, res.info)
        return { ...res, ...(info && { info }), stored_session_id: res.stored_session_id ?? sid } as T
      }

      case 'session.resume': {
        if (!id) return raw(method, params, timeoutMs)
        const profile = str(params.profile)
        if (profile) chat(id).profile = profile
        // Never the whole history: Murmur pages it over REST, as it always has.
        const res = await raw<Params>('session.resume', { session_id: id, omit_messages: true }, timeoutMs)
        const sid = String(res.session_id ?? id)
        const running = res.running === true
        const c = chat(sid)
        if (profile) c.profile = profile
        note(sid, res)
        // Hermes gives it its agent's apps as it's opened, but not mid-reply, nor when this connection had it.
        if (running) c.newApps = true
        else if (c.newApps) void takeApps(sid)
        const info = await saidOfAsking(sid, res.info)
        if (info) res.info = info
        const live = running ? await inflight(sid, str(res.replay_epoch)) : undefined
        if (!running) c.have.clear()
        const prompts = (res.prompts as Params[] | undefined) ?? []
        for (const p of prompts) asked(sid, p, true)
        // All it still waits on, as the dashboard lists it: the gateway keeps the agent's own questions apart.
        const open_requests = [...((res.open_requests as Params[] | undefined) ?? []), ...prompts.map((p) => ({ id: p.prompt_id, method: p.kind }))]
        return { ...res, open_requests, status: running ? 'working' : 'idle', ...(live && { inflight: live }) } as T
      }

      case 'session.active_list': {
        // A gateway Hermes lists the chats live in one agent's gateway: unnamed, that's every agent's.
        const one = str(params.profile)
        const { profiles, ...rest } = params
        const names = one ? [one] : Array.isArray(profiles) ? profiles as string[] : await agentNames().catch(() => null)
        if (!names) {
          const answer = await raw<Params>(method, rest, timeoutMs)
          return { ...answer, partial: true } as T
        }
        const missing: string[] = []
        const lists = await Promise.all(
          names.map((profile) =>
            raw<ActiveList<Params>>(method, { ...rest, profile }, timeoutMs).then(
              (res) => {
                if (!Array.isArray(res?.sessions) || res.partial) missing.push(profile)
                if (!Array.isArray(res?.sessions)) return []
                return res.sessions.map((row) => {
                  // Whose it is goes with every later call about it, as for a chat opened here.
                  if (str(row.id)) chat(String(row.id)).profile ??= profile
                  return { ...row, profile }
                })
              },
              (error) => {
                if (one) throw error
                missing.push(profile)
                return []
              },
            ),
          ),
        )
        return { sessions: lists.flat(), ...(missing.length ? { partial: true, missing } : {}) } as T
      }

      case 'reload.mcp': {
        if (id || params.confirm !== true) return raw<T>(method, params, timeoutMs)
        const agent = str(params.profile) ?? 'default'
        try {
          return await raw<T>(method, params, timeoutMs)
        } finally {
          // Its chats too, refused or not: Hermes also refuses for an app it tried before you had signed in
          // to it, though it has just connected to it.
          const open = [...chats].filter(([, c]) => c.subscription && (c.profile ?? 'default') === agent)
          for (const [, c] of open) c.newApps = true
          await Promise.all(open.map(([each]) => takeApps(each)))
        }
      }

      case 'session.close': {
        // This connection stops watching it (the gateway has no closing a chat for everyone).
        const c = id ? chats.get(id) : undefined
        const subscription = c?.subscription
        if (!id || !c || !subscription) return {} as T
        c.subscription = undefined
        c.have.clear()
        return raw<T>('session.detach', { session_id: id, subscription_id: subscription }).catch(() => ({}) as T)
      }

      case 'session.title':
        if (!id || !str(params.title)) throw missing('Naming a chat')
        return mutate<T>(id, 'rename', { title: params.title })

      case 'session.delete': {
        if (!id) throw missing('Deleting a chat')
        const c = chat(id)
        if (named) c.profile = named
        if (c.revision === undefined || c.generation === undefined) await refresh(id)
        let temporary: string | undefined
        try {
          // A chat deleted from the list may never have been opened here. Info can give only
          // its policy, and delete needs both numbers. Read the snapshot without the history.
          if (c.revision === undefined || c.generation === undefined) {
            const snapshot = await raw<Params>('session.resume', { session_id: id, omit_messages: true }, timeoutMs)
            temporary = str(snapshot.subscription_id)
            const { revision, execution_generation } = snapshot
            if (snapshot.session_id !== id || num(revision) === undefined || num(execution_generation) === undefined)
              throw missing('Deleting a chat')
            note(id, { revision, execution_generation }, true)
          }
          const res = await mutate<T>(id, 'delete', {})
          chats.delete(id)
          return res
        } catch (error) {
          if (temporary && temporary !== c.subscription)
            await raw('session.detach', { session_id: id, subscription_id: temporary }).catch(() => {})
          throw error
        }
      }

      case 'session.usage': {
        if (!id) throw missing('Usage')
        const stats = await raw<Params>('session.stats', { session_id: id }, timeoutMs)
        // Its counts in the words the dashboard's usage used, which Murmur reads (state/insights.ts).
        return { ...stats, prompt: stats.prompt_tokens, completion: stats.completion_tokens, total: stats.total_tokens } as T
      }

      case 'session.events.since': {
        // What's waiting there (the watcher's ask): the gateway keeps the agent's own questions apart from its requests.
        const res = await raw<Params>(method, params, timeoutMs)
        if (!id) return res as T
        const { requests, gatewayEvents } = await waiting(id, res)
        const open = ((res.open_requests as Params[] | undefined) ?? []).map((r) => r.method === 'approval'
          ? { ...r, params: { ...(r.params as Params), gateway: true } } : r)
        // The pending list establishes membership. Only the replay interleaves
        // approvals with clarifications in arrival order.
        const order = new Map<string, number>()
        for (const event of gatewayEvents) {
          const prompt = str((event.payload as Params | undefined)?.prompt_id)
          if (prompt && (event.type === 'approval.request' || event.type === 'clarify.request') && !order.has(prompt))
            order.set(prompt, order.size)
        }
        const rank = (r: Params) => order.get(String(r.id)) ?? -1
        const open_requests = [...open, ...requests].sort((a, b) => rank(a) - rank(b))
        return { ...res, gatewayEvents, open_requests } as T
      }

      case 'session.list': {
        // The chats Hermes has open now (which is what Murmur asks a list for), or one found by its title.
        const { scope: _scope, ...rest } = params
        return raw<T>('session.list', rest, timeoutMs)
      }

      case 'session.interrupt': {
        if (!id) throw missing('Stopping')
        const res = await fenced<Params>(
          id,
          (c) => ({ session_id: id, execution_generation: c.generation ?? 0, ...(params.hold_queue === true && { hold_queue: true }) }),
          method,
          timeoutMs,
        )
        note(id, res)
        return res as T
      }

      case 'session.redirect':
      case 'session.steer': {
        if (!id) throw missing('Steering')
        // A change of course mustn't stop a later reply that got there first.
        let end: Chat['ending']
        const correction = (c: Chat) => {
          check()
          if (method === 'session.steer' && c.generation != null) {
            if (c.ending?.generation !== c.generation) c.ending = replyEnd(c.generation)
            end = c.ending
          }
          return { session_id: id, execution_generation: c.generation ?? 0, text: params.text }
        }
        if (method === 'session.redirect' && chat(id).generation == null) await refresh(id)
        const request = method === 'session.redirect'
          ? raw<Params>(method, correction(chat(id)), timeoutMs)
          : fenced<Params>(id, correction, method, timeoutMs)
        const res = await request.catch(
          (e: unknown): Params => {
            if (['stale_generation', 'execution_not_ready', 'unsupported_control'].includes(reasonOf(e) ?? ''))
              return { status: 'rejected', delivered: false }
            throw e
          },
        )
        // A live agent can say rejected even after delivery. Only a definite
        // miss lets Murmur ask again under a new submission.
        if (res.delivered === false) return { ...res, status: 'rejected' } as T
        if (res.status !== 'rejected') return res as T
        if (
          end && res.delivered == null && str(res.text) && res.text === params.text &&
          res.execution_generation === end.generation && await missedReply(end)
        ) return { ...res, delivered: false } as T
        // (Still told it was a refusal: a caller with another way to say it may take that instead.)
        return { ...res, status: 'unknown', refused: true } as T
      }

      case 'prompt.submit': {
        if (!id) throw missing('Sending')
        const row = num(params.truncate_before_row_id)
        if (row !== undefined) await mutate(id, 'rewind', { target_message_id: row })
        const c = chat(id)
        const photos = c.photos.splice(0)
        // What you wrote (`words`) goes apart from what Murmur added for the agent, who reads the whole: Hermes takes `text`
        // for all you typed, and sets up a routine it asks for without asking you again. (With a picture they go as one: what
        // Hermes writes of it for a model that can't see goes into `text` too, and the agent would miss it.)
        const apart = !photos.length && !!str(params.words) && params.words !== params.text
        // `clarify_batch`: several questions at once come as one card, as they always have.
        const out: Params = {
          session_id: id, text: apart ? params.words : params.text, ...(apart && { api_text: params.text }),
          submission_id: str(params.submission_id) ?? requestId(), clarify_batch: true,
        }
        for (const key of SUBMIT_KEYS) if (params[key] !== undefined) out[key] = params[key]
        if (photos.length) out.attachments = photos
        try {
          if (c.newApps) await takeApps(id)
          const res = await once(() => {
            check()
            return raw<Params>('prompt.submit', out, timeoutMs)
          })
          if (res.submission_id != null && res.submission_id !== out.submission_id) throw new SubmissionMismatch('Unexpected submission')
          note(id, res)
          // Under the name it went as: a turn's end names its message by it (persisted_turn.submission_id),
          // where the receipt can't say which saved message is yours yet.
          return { ...res, submission_id: res.submission_id ?? out.submission_id } as T
        } catch (e) {
          c.photos.unshift(...photos)
          // Cut already: the chat is as Hermes has it now, the edit still to send.
          if (row !== undefined && e && typeof e === 'object') Object.assign(e, { rewound: true })
          throw e
        }
      }

      case 'image.attach_bytes': {
        if (!id) throw missing('Pictures')
        const res = await raw<Params>(method, params, timeoutMs)
        const path = str(res.path)
        if (path) chat(id).photos.push({ path, mime: str(res.mime) ?? mimeOf(path) })
        return res as T
      }

      case 'image.attach': {
        const path = str(params.path)
        if (!id || !path) throw missing('Pictures')
        const c = chat(id)
        if (!c.photos.some((p) => p.path === path)) c.photos.push({ path, mime: mimeOf(path) })
        return { attached: true, path } as T
      }

      case 'image.detach': {
        // Only a picture that's waiting to go can be taken off.
        const path = str(params.path)
        const c = id ? chat(id) : undefined
        const before = c?.photos.length ?? 0
        if (c && path) c.photos = c.photos.filter((p) => p.path !== path)
        return { detached: (c?.photos.length ?? 0) < before } as T
      }

      case 'config.set': {
        if (!id) return raw<T>(method, params, timeoutMs)
        if (params.key === 'model') return pick(id, String(params.value ?? ''), params.confirm_expensive_model === true) as Promise<T>
        if (params.key === 'yolo') {
          // A chat's own switch is the gateway's default; all of the agent's is its settings'.
          const everywhere = params.scope === 'global'
          const { scope: _scope, ...rest } = params
          const res = await raw<Params>(method, everywhere ? params : rest, timeoutMs)
          const on = res.value === '1'
          if (everywhere) {
            modes.set(whose(id), on ? 'off' : 'manual')
            for (const [other, c] of chats) if (c.subscription && whose(other) === whose(id)) tellAsking(other)
          } else {
            chat(id).yolo = on
            tellAsking(id)
          }
          return res as T
        }
        return raw<T>(method, params, timeoutMs)
      }

      case 'session.undo':
      case 'session.branch_stored':
        // Asked of a gateway Hermes another way (rewind, branch): see chats.ts.
        throw missing(method)

      default:
        return raw<T>(method, params, timeoutMs)
    }
  }

  /** A model picked for one chat (config.set's "<model> --provider <p> --session"), as the gateway takes it. */
  async function pick(id: string, value: string, confirmed: boolean) {
    const [model, ...rest] = value.split(/\s+/).filter(Boolean)
    const provider = rest[rest.indexOf('--provider') + 1]
    if (!model) throw new WireError('No model named', 4000, 'invalid_params')
    const c = chat(id)
    const token = confirmed && c.confirm?.model === model ? c.confirm.token : undefined
    const res = await mutate<Params>(id, 'model', {
      model,
      ...(provider && rest.includes('--provider') && { provider }),
      ...(token && { confirm: token }),
    })
    if (res.confirm_required === true && typeof res.confirm === 'string') {
      c.confirm = { model, token: res.confirm }
      return { confirm_required: true, message: res.confirm_message }
    }
    c.confirm = undefined
    // Said as the dashboard said a pick it made.
    return { ...res, key: 'model', value: model, confirm_required: false }
  }

  // ── Hermes's events, as Murmur reads them ──────────────────────────────

  /** One event folded into Murmur's shape; null when it's for Murmur only as something else (a question), or held back. */
  function event<E extends { type: string }>(input: E): E | null {
    return fold(input as unknown as WireEvent) as unknown as E | null
  }

  function fold(ev: WireEvent): WireEvent | null {
    const id = str(ev.session_id)
    const p = (ev.payload && typeof ev.payload === 'object' ? ev.payload : {}) as Params
    if (id && chats.has(id)) {
      if (num(ev.execution_generation) !== undefined) note(id, { execution_generation: ev.execution_generation })
      if (ev.type === 'session.info') note(id, p)
    }
    switch (ev.type) {
      case 'approval.request':
      case 'clarify.request':
        if (id) asked(id, { ...p, execution_generation: p.execution_generation ?? ev.execution_generation }, (ev as { replayed?: unknown }).replayed === true)
        return null

      case 'approval.settled':
      case 'clarify.settled': {
        // Answered (here, or on another device), withdrawn, or given up on: its card goes, as a cancel did.
        const promptId = str(p.prompt_id)
        if (!id || !promptId) return null
        const due = chats.get(id)?.deadlines.get(promptId)
        chats.get(id)?.deadlines.delete(promptId)
        // Past its wait: given up on. Before it: answered on another device (or the reply was stopped).
        const timedOut = due !== undefined && Date.now() >= due - 2000
        const method = ev.type === 'clarify.settled' ? 'clarify' : 'approval'
        const generation = num(p.execution_generation ?? ev.execution_generation)
        return { type: 'request.cancel', session_id: id, payload: { id: promptId, method,
          ...(method === 'approval' && generation !== undefined && { execution_generation: generation }), reason: timedOut ? 'timeout' : 'settled' } }
      }

      case 'tool.complete':
        if (typeof p.result === 'string') {
          try {
            return { ...ev, payload: { ...p, result: JSON.parse(p.result) } }
          } catch {
            return ev
          }
        }
        return ev

      case 'message.start':
        if (id) {
          const c = chat(id)
          finishReply(c)
          c.turn = str(p.turn_id)
          c.have.clear()
          c.stepped = false
        }
        return ev

      case 'agent.step': {
        // The gateway answers what came in as a reply ended (a nudge too late to steer it, a message sent
        // elsewhere meanwhile) in that same turn, from a first step again, its words going on where the
        // reply's stopped. Read as the dashboard says it: that reply over, and a turn begun after it.
        if (!id || num(p.iteration) !== 1 || !hooks.event) return ev
        const c = chat(id)
        if (!c.stepped) {
          c.stepped = true
          return ev
        }
        finishReply(c)
        hooks.event({ type: 'message.complete', session_id: id, payload: { status: 'complete', continuing: true } })
        return { ...ev, type: 'message.start', payload: { turn_id: c.turn } }
      }

      case 'message.delta': {
        if (!id || typeof p.text !== 'string' || num(p.offset) === undefined) return ev
        const c = chat(id)
        const key = `${String(p.turn_id ?? '')}:${String(p.segment ?? 0)}`
        const offset = num(p.offset)!
        const have = c.have.get(key) ?? 0
        // The start of this part never reached this page (it was opened after the replay window
        // moved on): hold the rest back, and the reply arrives whole when it ends.
        if (offset > have) return null
        const end = offset + utf16(p.text)
        if (end <= have) return null
        c.have.set(key, end)
        return offset === have ? ev : { ...ev, payload: { ...p, text: p.text.slice(have - offset) } }
      }

      case 'session.info':
        return id && typeof p.yolo === 'boolean' ? { ...ev, payload: asking(id, p) } : ev

      case 'sessions.changed':
        recheckAsking(p.changes)
        return ev

      case 'message.complete': {
        if (admissionOnly(p)) return null
        const c = id ? chats.get(id) : undefined
        if (c) {
          finishReply(c, ev)
          c.have.clear()
          c.stepped = false
        }
        // Whether trying again can help, as the dashboard said it: the gateway says it of the failure itself.
        const surface = p.error_surface as Params | undefined
        if (p.recoverable === undefined && typeof surface?.retryable === 'boolean') return { ...ev, payload: { ...p, recoverable: surface.retryable } }
        return ev
      }

      default:
        return ev
    }
  }

  return {
    call,
    event,
    /** Undo, and edit-and-resend: the chat goes back to before one of your messages. */
    rewind: (id: string, row: number) => mutate(id, 'rewind', { target_message_id: row }),
    /** Into a project, or out of the one it's in: which it's listed under, and the folder it works in. */
    place: async (id: string, project: string | null, cwd: string) => {
      // (The folder first: mid-reply Hermes won't change it, and the chat then stays where it was.)
      await mutate(id, 'workspace', { cwd })
      await mutate(id, 'sidebar', membership(project))
    },
    /** A copy of the chat, up to and including one row. */
    branch: (id: string, title: string | undefined, through?: number) =>
      mutate<{ branched_session_id?: string }>(id, 'branch', { ...(title && { title }), ...(through && { through_message_id: through }) }),
    /** You're back at this page: an app may have been connected meanwhile, in another tab or on another device. */
    back: appsMayChange,
    /** The socket dropped: what it was watching it watches no more. What each page has of a reply stays, for the replay. */
    dropped: () => {
      agents = undefined
      // (Opened again, they're nothing new to Hermes.)
      appsMayChange()
      for (const c of chats.values()) {
        finishReply(c)
        c.subscription = undefined
      }
    },
    /** The chat's version fences, as last seen (tests, and the app's own checks). */
    fences: (id: string) => {
      const c = chats.get(id)
      return c ? { revision: c.revision, generation: c.generation, subscription: c.subscription, profile: c.profile } : undefined
    },
  }
}
