// How tests reach Hermes: the way the app does, through Murmur's server. REST
// goes to /hermes/api/*, and the socket is Hermes's own client (the one
// Murmur vendors) on /hermes/api/ws. Each ask is put as the kind of Hermes it
// is takes it (shared/chat-wire.ts), as the app's are: the same expectations
// hold of both kinds.

import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { expect } from 'vitest'
import { JsonRpcGatewayClient, type GatewayEvent } from '@/hermes/vendor/json-rpc-gateway'
import type { ServerRequest } from '@/hermes/vendor/json-rpc-channel'
import { chatModelOf, forDashboard, gatewayWire, type ChatModel, type GatewayWire, type Prompt } from '@shared/chat-wire.ts'
import { isUmbrelImage } from './harness'
import { HERMES, MODEL, MURMUR } from './lane'

export { HERMES, MODEL, MURMUR }

/** The Hermes under test is Umbrel's image (isUmbrelImage). Tests of what only it has run only there. */
export const UMBREL_IMAGE = isUmbrelImage(HERMES.image)

/** Where the Hermes under test keeps its chats: its gateway, or its dashboard (HERMES_SESSIONS, harness.ts). */
const KIND: ChatModel = HERMES.kind
/** The Hermes under test keeps its chats in its gateway. What differs by kind is said for each. */
export const GATEWAY = KIND === 'gateway'

/** What a test says once a problem Murmur works around is gone from Hermes: the entry in the list to follow. */
export const fixed = (entry: string) => `Hermes does this itself now: follow “${entry}” in docs/hermes/workarounds.md`

export type Res<T> = { status: number; body: T }

async function call<T>(method: string, path: string, body?: unknown): Promise<Res<T>> {
  const res = await fetch(`${MURMUR}/hermes${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let parsed: unknown = text
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {}
  return { status: res.status, body: parsed as T }
}

/** A REST call that must succeed (2xx); its body. */
async function ok<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await call<T>(method, path, body)
  if (res.status < 200 || res.status > 299) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(res.body)}`)
  return res.body
}

// Loose on purpose: tests check the fields Murmur reads, not every field Hermes sends.
type Json = any

export const api = {
  /** The raw response, for tests about status codes. */
  call: <T = Json>(method: string, path: string, body?: unknown) => call<T>(method, path, body),
  get: <T = Json>(path: string) => ok<T>('GET', path),
  post: <T = Json>(path: string, body: unknown = {}) => ok<T>('POST', path, body),
  put: <T = Json>(path: string, body: unknown = {}) => ok<T>('PUT', path, body),
  patch: <T = Json>(path: string, body: unknown = {}) => ok<T>('PATCH', path, body),
  delete: <T = Json>(path: string, body?: unknown) => ok<T>('DELETE', path, body),
}

export const q = (agent: string) => `profile=${encodeURIComponent(agent)}`

export type Socket = Awaited<ReturnType<typeof connect>>

/**
 * A socket to Hermes as the app has one, which records every event. `answer` answers what Hermes
 * asks, as it's asked; `true` keeps a request waiting unanswered (someone who hasn't looked yet),
 * for the test to answer.
 */
export async function connect(answer?: (request: ServerRequest) => Record<string, unknown> | true | undefined) {
  const client = new JsonRpcGatewayClient({ requestIdPrefix: 't' })
  const events: GatewayEvent[] = []
  const requests: ServerRequest[] = []
  const waiters = new Set<() => void>()
  let wire: GatewayWire | undefined
  let ready: () => void
  let said = new Promise<void>((resolve) => (ready = resolve))
  function asked(request: ServerRequest) {
    requests.push(request)
    for (const wake of waiters) wake()
    const result = answer?.(request)
    if (!result) return false
    if (result !== true) request.respond(result)
    return true
  }
  /** One of the agent's questions on a gateway Hermes, as the request the app answers (src/hermes/gateway.ts). */
  const asRequest = (prompt: Prompt) =>
    ({
      id: prompt.id,
      method: prompt.method,
      params: prompt.params,
      replayed: prompt.replayed,
      respond: (result: Record<string, unknown>) => void prompt.respond(result).catch(() => {}),
      fail: () => {},
    }) as unknown as ServerRequest
  function told(event: GatewayEvent | null) {
    if (!event) return
    events.push(event)
    for (const wake of waiters) wake()
  }
  client.onEvent((raw) => {
    if (raw.type === 'gateway.ready') {
      if (chatModelOf(raw.payload) === 'gateway')
        wire ??= gatewayWire((m, p, t) => client.request(m, p, t), { prompt: (p) => void asked(asRequest(p)), event: (ev) => told(ev as GatewayEvent) })
      ready()
    }
    told(wire ? wire.event(raw) : raw)
  })
  client.onRequest((request) => asked(request))
  // As the app does (src/hermes/gateway.ts): a dropped connection's subscriptions go with it.
  client.onState((state) => void (state !== 'open' && wire?.dropped()))
  const url = `${MURMUR.replace(/^http/, 'ws')}/hermes/api/ws`
  await client.connect(url)
  // Every Hermes says where its chats are as a connection opens.
  await Promise.race([said, sleep(65_000)])

  /** Resolves with the first thing `find` returns, re-checked on every event or request. */
  function until<T>(what: string, find: () => T | undefined, timeoutMs = 60_000): Promise<T> {
    return new Promise((resolve, reject) => {
      const check = () => {
        const found = find()
        if (found === undefined) return false
        waiters.delete(check)
        clearTimeout(timer)
        resolve(found)
        return true
      }
      const timer = setTimeout(() => {
        waiters.delete(check)
        reject(new Error(`Timed out waiting for ${what}`))
      }, timeoutMs)
      if (!check()) waiters.add(check)
    })
  }

  const send = <T = Json>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number) =>
    wire ? wire.call<T>(method, params, timeoutMs) : client.request<T>(method, forDashboard(method, params), timeoutMs)

  const socket = {
    events,
    requests,
    request: send,
    /** Straight to Hermes, in its own words, whichever kind it is (tests of the gateway's own protocol). */
    raw: <T = Json>(method: string, params: Record<string, unknown> = {}, timeoutMs?: number) => client.request<T>(method, params, timeoutMs),
    /** The translation this socket speaks through, on a gateway Hermes. */
    wire: () => wire,
    /** The error a request fails with (or a test failure if it succeeds). */
    async failure(method: string, params: Record<string, unknown> = {}) {
      try {
        await send(method, params)
      } catch (error) {
        return error as Error & { code?: number; data?: unknown }
      }
      throw new Error(`${method} succeeded, but should have failed`)
    },
    event: <K extends GatewayEvent['type']>(type: K, sessionId?: string, timeoutMs?: number) =>
      until(`${type}${sessionId ? ` on ${sessionId}` : ''}`, () =>
        events.find((e) => e.type === type && (!sessionId || e.session_id === sessionId)) as GatewayEvent<K> | undefined,
      timeoutMs),
    serverRequest: (method: string, timeoutMs?: number) =>
      until(`a ${method} request`, () => requests.find((r) => r.method === method), timeoutMs),
    until,
    /** Events for one chat, in order. */
    of: (sessionId: string) => events.filter((e) => e.session_id === sessionId),
    close: () => client.close(),
    /** The connection drops, as a phone's does going through a tunnel. */
    drop: () => client.invalidate(),
    /** And comes back, the same client: Hermes replays what it missed on it (the app's redial). */
    async redial() {
      said = new Promise<void>((resolve) => (ready = resolve))
      await client.connect(url)
      await Promise.race([said, sleep(65_000)])
    },
  }
  return socket
}

/** Deletes an agent, as Murmur's deleteAgent does (src/state/agents.ts). */
export const removeAgent = (agent: string) => api.call('DELETE', `/api/profiles/${agent}`)

/** A new chat with `agent`, made the way the app makes one. */
export async function newChat(socket: Socket, agent = 'default') {
  const created = await socket.request<{ session_id: string; stored_session_id: string; info: Json }>('session.create', {
    profile: agent,
    source: 'desktop',
  })
  return { runtime: created.session_id, stored: created.stored_session_id, created }
}

/** Sends `text` and waits for the turn to finish; the message.complete event. */
export async function turn(socket: Socket, runtime: string, text: string, agent = 'default') {
  const before = socket.events.length
  await socket.request('prompt.submit', { session_id: runtime, text, profile: agent })
  return socket.until(`the turn on ${runtime} to finish`, () =>
    socket.events.slice(before).find((e): e is GatewayEvent<'message.complete'> => e.type === 'message.complete' && e.session_id === runtime),
  120_000)
}

/** Every request Hermes sent the fake model so far. */
export async function modelRequests(): Promise<{ path: string; body: Json; auth?: string }[]> {
  return (await fetch(`${MODEL.local}/_requests`)).json()
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * Hermes can still call a chat busy (4009) for a moment after message.complete,
 * while it wraps the turn up: an edit or an undo sent then is refused, where a
 * new message would just wait its turn. Retries `run` through that, for up to 10s.
 */
export async function whenIdle<T>(run: () => Promise<T>): Promise<T> {
  for (let tries = 0; ; tries++) {
    try {
      return await run()
    } catch (error) {
      if ((error as { code?: number }).code !== 4009 || tries >= 40) throw error
      await sleep(250)
    }
  }
}

/**
 * Hermes also takes a nudge for a moment after message.complete, until it lets the chat go. Waits for
 * that, as its live chats say: a dashboard's list of all its chats doesn't tell which are running.
 */
export async function letGo(socket: Socket, runtime: string) {
  for (let tries = 0; tries < 60; tries++) {
    const { sessions } = await socket.request<{ sessions: { id: string; status: string }[] }>('session.active_list', { profile: 'default' })
    if (!sessions.some((s) => s.id === runtime && s.status !== 'idle')) return
    await sleep(250)
  }
  throw new Error(`Hermes still hasn’t let go of ${runtime}`)
}

/** Whoever's sent to a stand-in's sign-in (fake-sign-in.ts) allows it, and their browser goes where that sends it: back to Murmur. */
export async function allowSignIn(url: string) {
  const page = await fetch(url.replace(MODEL.forHermes.replace(/\/v1$/, ''), MODEL.local), { redirect: 'manual' })
  const back = page.headers.get('location')!
  expect(back).toContain(`${MURMUR}/hermes/api/mcp/oauth/callback/`)
  expect(await (await fetch(back)).text()).toContain('You’re signed in')
}

/** Whether Hermes has a Nous identity anywhere on disk: the main agent's auth.json, or the store all agents share. */
export async function nousOnDisk() {
  const script = [
    'import json, os',
    'auth = "/opt/data/auth.json"',
    'store = json.load(open(auth)) if os.path.exists(auth) else {}',
    'print(json.dumps({"auth": "nous" in (store.get("providers") or {}), "shared": os.path.exists("/opt/data/shared/nous_auth.json")}))',
  ].join('\n')
  const { stdout } = await promisify(execFile)('docker', ['exec', HERMES.container, 'python', '-c', script])
  return JSON.parse(stdout) as { auth: boolean; shared: boolean }
}

/** A name for a throwaway agent, unique to this run. */
export const agentName = (what: string) => `contract-${what}-${Date.now().toString(36)}`
