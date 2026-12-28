import { beforeEach, vi } from 'vitest'
import type { ChatModel, GatewayWire } from '@shared/chat-wire.ts'
import type { GatewayEvent, ServerRequest } from '@/hermes/gateway'
import { HermesError } from '@/hermes/rest'

// Hermes and the browser, for the tests of chats and groups. A test imports this first and what it
// tests after (`await import('./chats')`), says what Hermes answers, and speaks for it with `emit`.
// Each test starts with the answers here, and nothing kept in the browser.

type Params = Record<string, unknown>

/** What the dashboard answers: a chat with nothing in it, until a test says. */
export const get = vi.fn(async (_path: string): Promise<unknown> => ({ messages: [] }))
export const post = vi.fn(async (_path: string, _body?: unknown): Promise<unknown> => ({}))
export const patch = vi.fn(async (_path: string, _body?: unknown): Promise<unknown> => ({}))
/** The chat's messages as Hermes saved them, newest `limit` of them `offset` back from the end, or why it won't say. It has nothing else on the chat. */
export const history = (messages: unknown[] | Error) =>
  get.mockImplementation(async (path) => {
    if (!path.includes('/messages')) throw new HermesError(404, 'Session not found')
    if (messages instanceof Error) throw messages
    const query = new URLSearchParams(path.split('?')[1])
    const end = messages.length - Number(query.get('offset') ?? 0)
    return { messages: messages.slice(Math.max(0, end - Number(query.get('limit') ?? 500)), end) }
  })

/** What the gateway answers: a chat opened is live as `rt`, with no reply under way, and a message sent gets one. */
export const resume = vi.fn(async (_params?: Params): Promise<unknown> => ({ session_id: 'rt', running: false }))
export const answer = async (method: string, params?: Params): Promise<unknown> =>
  method === 'session.resume' ? resume(params) : method === 'prompt.submit' ? { status: 'streaming' } : {}
export const rpc = vi.fn((method: string, params?: Params, _ms?: number, _hermes?: string | null, _valid?: () => boolean) => answer(method, params))
/** What came with each `method` the gateway was asked, such as each message sent. */
export const asked = (method: string) => rpc.mock.calls.filter(([m]) => m === method).map(([, params]) => params ?? {})
export const submits = () => asked('prompt.submit')

/** Where Hermes keeps its chats: its dashboard, so there's no gateway's way of putting things. */
export const chatModel = vi.fn((): ChatModel | undefined => 'legacy')
export const wireOf = vi.fn(async (): Promise<Partial<GatewayWire> | undefined> => undefined)
/** Settles once Hermes is there to talk to. */
export const whenOpen = vi.fn(async () => {})
/** Whether Hermes is there to talk to, or is in a moment. */
export const openSoon = vi.fn(async () => true)
/** Sends what's sent whole, once: a test can cut it off. */
export const untilThere = vi.fn((_hermes: string | null, send: () => Promise<unknown>) => send())

export const events: ((event: GatewayEvent) => void)[] = []
export const requests: ((request: ServerRequest) => boolean | void)[] = []
export const states: ((state: string, hermes: string | null) => void)[] = []
export const models: ((model: ChatModel, hermes: string | null, was: ChatModel | undefined) => void)[] = []
/** Something Hermes says in a chat. */
export const emit = (type: string, payload: Params = {}, session_id = 'rt', hermes?: string) =>
  events.forEach((fn) => fn({ type, session_id, payload, ...(hermes && { hermes }) } as GatewayEvent))
/** The connection to Hermes is back. */
export const reconnect = () => states.forEach((fn) => fn('open', null))

vi.mock('@/hermes/rest', async (real) => ({
  ...(await real<typeof import('@/hermes/rest')>()),
  api: { get: (path: string) => get(path), post: (path: string, body?: unknown) => post(path, body), patch: (path: string, body?: unknown) => patch(path, body) },
}))
vi.mock('@/hermes/gateway', () => ({
  gateway: {
    onEvent: (fn: (typeof events)[number]) => events.push(fn),
    onRequest: (fn: (typeof requests)[number]) => requests.push(fn),
    onState: (fn: (typeof states)[number]) => states.push(fn),
    onModel: (fn: (typeof models)[number]) => models.push(fn),
  },
  rpc: (...args: Parameters<typeof rpc>) => rpc(...args),
  countWorking: () => {},
  chatModel: () => chatModel(),
  wireOf: () => wireOf(),
  whenOpen: () => whenOpen(),
  openSoon: () => openSoon(),
  whenRestarted: () => whenOpen(),
  untilThere: (...args: Parameters<typeof untilThere>) => untilThere(...args),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
}))

/** Lets time go by until something's so, on the test's own clock (`vi.useFakeTimers()`), or fails once it's taken longer than Murmur should. */
export async function until(check: () => void, within = 1000) {
  for (let ms = 0; ; ms += 50) {
    try {
      return check()
    } catch (e) {
      if (ms >= within) throw e
    }
    await vi.advanceTimersByTimeAsync(50)
  }
}

/** What this browser keeps. */
export const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (key: string) => stored.get(key) ?? null,
  setItem: (key: string, value: string) => void stored.set(key, value),
  removeItem: (key: string) => void stored.delete(key),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() {
    return stored.size
  },
})
vi.stubGlobal('addEventListener', () => {})
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, removeEventListener: () => {}, visibilityState: 'visible' })
// (By whichever clock is running when it's called: a test may have its own.)
vi.stubGlobal('window', {
  addEventListener: () => {},
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
  clearTimeout: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
})

beforeEach(() => {
  for (const answer of [get, post, patch, resume, rpc, chatModel, wireOf, whenOpen, openSoon, untilThere]) answer.mockReset()
  stored.clear()
})
