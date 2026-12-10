import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayEvent, ServerRequest } from '@/hermes/gateway'

// Replying in a routine's run. A gateway Hermes (1.0 on) keeps a run as it
// ran, so the run goes on in a chat of its own, with everything it found but
// its instructions, and your message goes there. Any other Hermes takes the
// reply in the run itself.

type Row = { id: number; role: string; content: string }
type Session = { id: string; source: string; parent_session_id: string; model_config: string; messages: Row[]; [key: string]: unknown }

let said: 'legacy' | 'gateway' | undefined
let up = true
let onGateway = false
const run = (id: string) => ({
  id,
  source: 'cron',
  title: 'Forecast · Dec 08 07:00',
  model: 'murmur-fake-small',
  cwd: '/opt/data',
  user_id: 'cron-owner',
  system_prompt: 'You are running as a scheduled cron job. There is no user present.',
  model_config: JSON.stringify({ _context_route: { model: 'murmur-fake-small' }, _usage_anchor: { prompt_tokens: 12 } }),
  messages: [
    { id: 1, role: 'user', content: '[IMPORTANT: You are running as a scheduled cron job.] Check the forecast' },
    { id: 2, role: 'assistant', content: 'Sun till noon.' },
    // Something typed into the run on another device, which a gateway Hermes didn't run.
    {
      id: 3,
      role: 'assistant',
      content: '⚠️ This chat belongs to a scheduled job and only runs that job, so your message was not run.',
      display_kind: 'failed_turn',
      display_metadata: { error_surface: { layer: 'gateway', code: 'cron_session_read_only', retryable: false } },
    },
  ],
})
const imported: { sessions: Session[] }[] = []
const get = vi.fn(async (path: string) => {
  const exported = /\/api\/sessions\/([^/?]+)\/export/.exec(path)
  if (exported) return run(decodeURIComponent(exported[1]))
  if (path.includes('/mutation-snapshot')) return { runtime_revision: 0 }
  if (path.includes('/messages')) return { messages: [] }
  return {}
})
const post = vi.fn(async (path: string, body: { sessions: Session[] }) => {
  if (path !== '/api/sessions/import') return {}
  imported.push(body)
  return { imported: 1 }
})
const rpc = vi.fn(async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
  if (method === 'session.resume') return { session_id: onGateway ? params.session_id : `${params.session_id}-rt`, running: false }
  if (method === 'prompt.submit') return { status: 'streaming' }
  return {}
})
vi.mock('@/hermes/rest', () => ({
  api: { get: (path: string) => get(path), post: (path: string, body: { sessions: Session[] }) => post(path, body), patch: async () => ({}) },
  HermesError: class extends Error {},
}))
vi.mock('@/hermes/gateway', () => ({
  gateway: {
    onEvent: (_fn: (ev: GatewayEvent) => void) => {},
    onRequest: (_fn: (req: ServerRequest) => boolean | void) => {},
    onState: () => {},
    onModel: () => {},
  },
  rpc: (method: string, params?: Record<string, unknown>) => rpc(method, params),
  // Undefined until a connection has said; the wire once one is up.
  chatModel: () => said,
  wireOf: () => (up ? Promise.resolve(onGateway ? {} : undefined) : new Promise(() => {})),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: async () => {},
  whenRestarted: async () => {},
}))
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, visibilityState: 'visible' })
vi.stubGlobal('window', { addEventListener: () => {}, setTimeout, clearTimeout })
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
})

const { getChat, openChat, replyInRun, wireChats } = await import('./chats')

const submits = () => rpc.mock.calls.filter(([m]) => m === 'prompt.submit').map(([, p]) => [p?.session_id, p?.text])

beforeAll(() => wireChats())
beforeEach(() => {
  rpc.mockClear()
  imported.length = 0
  said = undefined
  up = true
})

describe('a reply in a routine’s run', () => {
  it('goes into the run on a Hermes that takes it there', async () => {
    onGateway = false
    await openChat('run-1', 'default')
    expect(await replyInRun('run-1', 'And after?')).toBeUndefined()
    expect(submits()).toEqual([['run-1-rt', 'And after?']])
    expect(imported).toEqual([])
  })

  it('carries the run on in a chat of its own where Hermes keeps runs as they ran, and goes there', async () => {
    onGateway = true
    await openChat('run-2', 'default')
    const copy = await replyInRun('run-2', 'And after?')
    expect(copy).toMatch(/^\d{8}_\d{6}_[0-9a-f]{6}$/)

    // A chat, not a run: everything the run said, how it reached its model and where it worked, but
    // not its instructions (that nobody is there to answer), which Hermes makes afresh for a chat.
    const [session] = imported[0].sessions
    expect(session).toMatchObject({ id: copy, source: 'desktop', parent_session_id: 'run-2', model: 'murmur-fake-small', cwd: '/opt/data' })
    expect(session).not.toHaveProperty('system_prompt')
    expect(session).not.toHaveProperty('user_id')
    expect(JSON.parse(session.model_config)).toEqual({ _branched_from: 'run-2' })
    // (Not Hermes's word that something typed into the run wasn't run: here it will be.)
    expect(session.messages.map((r) => r.id)).toEqual([1, 2])

    // Your message goes there, never into the run, and the chat says where it came from.
    await vi.waitFor(() => expect(submits()).toEqual([[copy, 'And after?']]))
    expect(getChat(copy!)?.from).toMatchObject({ id: 'run-2', title: 'Forecast · Dec 08 07:00' })
  })

  it('shows at once while the connection’s down, held, where Hermes has said it takes it in the run', async () => {
    onGateway = false
    await openChat('run-3', 'default')
    said = 'legacy'
    up = false
    void replyInRun('run-3', 'And after?')
    await vi.waitFor(() => expect(getChat('run-3')!.items.at(-1)).toMatchObject({ kind: 'user', text: 'And after?', pending: true }))
  })
})
