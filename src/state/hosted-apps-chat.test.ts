import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  ConnectionOperationTarget,
  ConnectionRequestPayload,
  ConnectionUpdatePayload,
  ConnectorsConnectResult,
} from '@/hermes/vendor/gateway-contract.generated'

// A chat's connect card, from Hermes's session events (tui_gateway/agent_callbacks.py's
// connection_callback → connection.request; methods_connectors._connection_update →
// connection.update, which for a chat keeps the link). Payloads are typed with Hermes's
// generated wire contract.
class HermesError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}
/** Everything asked of Hermes, in order: its methods, and the Apps sheet's own routes. */
const calls: { method: string; params: unknown }[] = []
const routes: Record<string, (params: never) => unknown> = {}
const asked = (route: string, params: unknown, otherwise: () => Error) => {
  calls.push({ method: route, params })
  const handler = routes[route]
  if (!handler) throw otherwise()
  return handler(params as never)
}
const rest = (method: string) => async (path: string, body?: unknown) =>
  asked(`${method} ${path.split('?')[0]}`, body, () => new HermesError(404, 'not found'))
let onEvent: ((event: { type: string; session_id?: string; payload: unknown }) => void) | undefined
vi.mock('@/hermes/gateway', () => ({
  rpc: vi.fn(async (method: string, params: Record<string, unknown> = {}) =>
    asked(method, params, () => Object.assign(new Error('Method not found'), { code: -32601 })),
  ),
  gateway: { onEvent: (fn: typeof onEvent) => void (onEvent = fn), on: () => () => {} },
  wireOf: vi.fn(async () => undefined),
  openChats: vi.fn(() => []),
}))
vi.mock('@/hermes/rest', () => ({
  HermesError,
  api: { get: rest('GET'), post: rest('POST'), put: rest('PUT'), delete: rest('DELETE') },
}))
vi.mock('@/lib/desktop', () => ({ isDesktop: false }))

const { useConnections } = await import('./apps')
const {
  allowChatConnect,
  applyChatFrame,
  CANT_MOVE,
  chatConnectFrom,
  clearChatConnect,
  finishChatConnect,
  restoreChatConnect,
  signInFromChat,
  signsIn,
  skipChatConnect,
  stageOf,
  talkPastConnect,
  useChatConnects,
  wireChatConnects,
} = await import('./hosted-apps-chat')

const SID = 'r-20261028-abc'
const LINK = 'https://connect.composio.dev/link/lk_1'
const target = (over: Partial<ConnectionOperationTarget> = {}): ConnectionOperationTarget => ({
  name: 'slack',
  kind: 'connector',
  action: 'connect',
  state: 'initiated',
  resolved: false,
  connect_url: LINK,
  connection_id: 'ca_1',
  ...over,
})
/** One of the agent's own: a program, unless said otherwise. */
const server = (over: Partial<ConnectionOperationTarget> = {}): ConnectionOperationTarget => ({
  name: 'notes',
  kind: 'mcp',
  action: 'install',
  state: 'pending',
  resolved: false,
  launch: { kind: 'stdio', target: 'notes-mcp --folder /home/ada/Notes' },
  ...over,
})
const linear = (over: Partial<ConnectionOperationTarget> = {}) =>
  server({ name: 'linear', launch: { kind: 'remote', target: 'https://mcp.linear.app/mcp' }, ...over })
const request = (over: Partial<ConnectionRequestPayload> = {}): ConnectionRequestPayload => ({
  op_id: 'op123',
  seq: 2,
  deadline_at: 1_800_000_300,
  timeout_seconds: 300,
  targets: [target(), target({ name: 'notion', state: 'pending', connect_url: null, connection_id: null })],
  tool_call_id: 'call_7',
  ...over,
})
const update = (seq: number, targets: ConnectionOperationTarget[], settled = false): ConnectionUpdatePayload => ({
  op_id: 'op123',
  seq,
  deadline_at: 1_800_000_300,
  settled,
  settled_at: settled ? 1_800_000_200 : null,
  settled_by: settled ? 'all_resolved' : null,
  targets,
  owner: { type: 'session', session_id: SID },
  target: targets[0].name,
  from: 'initiated',
  to: targets[0].state,
  actor: 'backend_watcher',
  detail: null,
})
const qc = { invalidateQueries: vi.fn(() => Promise.resolve()) } as never
const read = (qc as { invalidateQueries: ReturnType<typeof vi.fn> }).invalidateQueries
const card = () => useChatConnects.getState()[SID]
const row = (name: string) => card()?.targets.find((t) => t.name === name)
const sent = (method: string) => calls.filter((c) => c.method === method).map((c) => c.params)
/** What was answered on the card: each answer's `result`. */
const answers = () => sent('connection.respond').map((p) => (p as { result: unknown }).result)
/** A card with these on it, as Hermes sends it. */
const ask = (...targets: ConnectionOperationTarget[]) => restoreChatConnect(SID, request({ targets }))
/** Hermes's next word on them. */
const hear = (seq: number, targets: ConnectionOperationTarget[], settled = false) =>
  onEvent?.({ type: 'connection.update', session_id: SID, payload: update(seq, targets, settled) })
const openedTab = () => ({ closed: false, close: vi.fn(), location: { replace: vi.fn() } })

beforeEach(() => {
  calls.length = 0
  for (const key of Object.keys(routes)) delete routes[key]
  routes['connection.respond'] = () => ({ status: 'ok', settled: false })
  useChatConnects.setState({}, true)
  useConnections.setState({}, true)
  read.mockClear()
  vi.stubGlobal('window', { open: vi.fn(() => ({ opener: {} })) })
  vi.stubGlobal('location', { origin: 'https://murmur.example', hostname: 'murmur.example', protocol: 'https:' })
  vi.stubGlobal('sessionStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} })
  wireChatConnects(qc)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a chat’s connect card', () => {
  it('comes from Hermes’s request, under the agent’s tool call', () => {
    expect(chatConnectFrom(request({ targets: [target(), server()] }), SID)).toEqual({
      sessionId: SID,
      opId: 'op123',
      toolCallId: 'call_7',
      seq: 2,
      at: expect.any(Number),
      deadline: 1_800_000_300_000,
      settled: false,
      suggested: null,
      targets: [
        { name: 'slack', kind: 'connector', action: 'connect', state: 'initiated', update: false, launch: null, keys: [], url: LINK, detail: '', silent: false },
        {
          name: 'notes',
          kind: 'mcp',
          action: 'install',
          state: 'pending',
          update: false,
          launch: { kind: 'stdio', target: 'notes-mcp --folder /home/ada/Notes' },
          keys: [],
          url: null,
          detail: '',
          silent: false,
        },
      ],
    })
  })

  it('can be a directory of apps, with the ones the agent suggests', () => {
    expect(chatConnectFrom(request({ targets: [], display: { suggested: ['slack', 'asana'] } }), SID)).toMatchObject({
      suggested: ['slack', 'asana'],
      targets: [],
    })
    expect(chatConnectFrom(request({ targets: [] }), SID)).toBeNull()
    expect(chatConnectFrom(null, SID)).toBeNull()
  })

  it('moves with Hermes’s frames, never back to an older one', () => {
    const first = chatConnectFrom(request(), SID)!
    const connected = applyChatFrame(first, update(3, [target({ state: 'connected', resolved: true, connect_url: null })]))
    expect(connected.targets[0]).toMatchObject({ state: 'connected', url: LINK })
    expect(applyChatFrame(connected, update(3, [target({ state: 'failed' })]))).toBe(connected)
    expect(applyChatFrame(connected, update(2, [target({ state: 'failed' })]))).toBe(connected)
    expect(applyChatFrame(connected, { ...update(9, [target()]), op_id: 'other' })).toBe(connected)
    const settled = applyChatFrame(connected, update(4, [target({ state: 'connected' })], true))
    expect(settled.settled).toBe(true)
    expect(applyChatFrame(settled, update(5, [target({ state: 'failed' })]))).toBe(settled)
  })

  it('drops a dead link once a new attempt starts', () => {
    const failed = applyChatFrame(chatConnectFrom(request(), SID)!, update(3, [target({ state: 'failed', connect_url: null })]))
    expect(failed.targets[0].url).toBe(LINK)
    expect(applyChatFrame(failed, update(4, [target({ connect_url: null })])).targets[0].url).toBeNull()
  })

  it('is kept per chat from Hermes’s events, and tells the Apps sheet when an app connects', () => {
    onEvent?.({ type: 'connection.request', session_id: SID, payload: request() })
    expect(card()?.opId).toBe('op123')
    // Another chat's frames, and an account operation's, aren't this card's.
    onEvent?.({ type: 'connection.update', session_id: 'r-other', payload: update(3, [target({ state: 'connected' })]) })
    onEvent?.({
      type: 'connection.update',
      payload: { ...update(3, [target({ state: 'connected' })]), owner: { type: 'account' } },
    })
    expect(card()?.targets[0].state).toBe('initiated')
    hear(3, [target({ state: 'connected', resolved: true })])
    expect(card()?.targets[0].state).toBe('connected')
    expect(read.mock.calls).toEqual([[{ queryKey: ['hosted-accounts'] }]])
    // One of the agent's own is in its own list, switched off and taken away too.
    onEvent?.({ type: 'connection.request', session_id: SID, payload: request({ op_id: 'op9', targets: [server({ action: 'remove' })] }) })
    read.mockClear()
    onEvent?.({ type: 'connection.update', session_id: SID, payload: { ...update(3, [server({ action: 'remove', state: 'connected' })]), op_id: 'op9' } })
    expect(read.mock.calls.map(([q]) => q.queryKey[0])).toEqual(['apps', 'apps-health', 'mcp-reach'])
  })

  it('comes back with a resumed chat, as far as it got, and with what was answered', async () => {
    ask(server())
    void allowChatConnect('op123', 'notes')
    // (The chat can be given another live id.)
    restoreChatConnect('r-again', request({ targets: [server()] }), { was: SID, since: Date.now() })
    expect(card()).toBeUndefined()
    expect(useChatConnects.getState()['r-again']).toMatchObject({ sessionId: 'r-again', targets: [{ said: 'yes' }] })
    hear(9, [server({ state: 'initiated' })])
    onEvent?.({ type: 'connection.update', session_id: 'r-again', payload: { ...update(9, [server({ state: 'initiated' })]) } })
    // What the chat was read from is older than the last frame.
    restoreChatConnect('r-again', request({ seq: 5, targets: [server()] }))
    expect(useChatConnects.getState()['r-again']).toMatchObject({ seq: 9, targets: [{ state: 'initiated' }] })
  })

  it('goes when Hermes waits on none any more, unless it came while the chat was read', () => {
    vi.useFakeTimers({ now: 1000 })
    ask(server())
    restoreChatConnect(SID, null, { since: 900 })
    expect(card()).toBeDefined()
    restoreChatConnect(SID, null, { since: 1000 })
    expect(card()).toBeUndefined()
  })
})

describe('where one is at', () => {
  const at = (over: Partial<ConnectionOperationTarget>, said = {}) =>
    stageOf({ ...chatConnectFrom(request({ targets: [server(over)] }), SID)!.targets[0], ...said })

  it('is yours to answer, then Hermes’s to do', () => {
    expect(at({})).toBe('ask')
    expect(at({}, { said: 'yes' })).toBe('starting')
    expect(at({ state: 'initiated' })).toBe('starting')
    expect(at({ state: 'connected' })).toBe('done')
    expect(at({ state: 'failed' })).toBe('failed')
    expect(at({ state: 'failed' }, { said: 'yes' })).toBe('starting')
    expect(at({ state: 'not_connected' })).toBe('gone')
    expect(at({}, { said: 'no' })).toBe('gone')
  })

  it('is yours to sign in to, for an app through Nous, a link Hermes has, or a server with no key to give', () => {
    expect(at({ kind: 'connector', state: 'pending' })).toBe('sign-in')
    expect(at({ state: 'initiated', connect_url: LINK })).toBe('sign-in')
    expect(at({ state: 'initiated', connect_url: LINK }, { said: 'opened' })).toBe('opened')
    expect(at({ action: 'authorize' })).toBe('sign-in')
    expect(at({ action: 'authorize', required_env: [{ name: 'NOTES_KEY', required: true, secret: true, default: '', prompt: '' }] })).toBe('ask')
  })

  it('is as far as Murmur’s own sign-in to it, while it’s at one', () => {
    const t = { ...chatConnectFrom(request({ targets: [linear({ state: 'skipped' })] }), SID)!.targets[0], said: 'apart' as const }
    expect((['adding', 'signing-in', 'blocked', 'done', 'failed'] as const).map((phase) => stageOf(t, { phase }))).toEqual([
      'starting', 'opened', 'blocked', 'done', 'failed',
    ])
    // (Called off, it's as Hermes has it.)
    expect(stageOf(t)).toBe('gone')
  })
})

describe('a yes', () => {
  it('is to the one on show, with its keys, and shows at once', async () => {
    ask(server(), linear())
    const yes = allowChatConnect('op123', 'notes', { NOTES_KEY: 'abc' })
    expect(stageOf(row('notes')!)).toBe('starting')
    expect(stageOf(row('linear')!)).toBe('ask')
    hear(3, [server({ state: 'initiated' })])
    expect(await yes).toBe(true)
    expect(sent('connection.respond')).toEqual([
      {
        owner: { type: 'session', session_id: SID },
        op_id: 'op123',
        result: { targets: [{ name: 'notes', status: 'approved', env: { NOTES_KEY: 'abc' } }] },
      },
    ])
  })

  it('goes once, and never to adding what Hermes doesn’t show', async () => {
    ask(server(), server({ name: 'hidden', launch: null }))
    void allowChatConnect('op123', 'notes')
    void allowChatConnect('op123', 'notes')
    void allowChatConnect('op123', 'hidden')
    expect(answers()).toEqual([{ targets: [{ name: 'notes', status: 'approved' }] }])
  })

  it('is asked for again when it was cut off', async () => {
    ask(server())
    routes['connection.respond'] = () => {
      throw new Error('The connection dropped.')
    }
    expect(await allowChatConnect('op123', 'notes')).toBe(true)
    expect(stageOf(row('notes')!)).toBe('ask')
  })

  it('that Hermes turns down didn’t work, and one it isn’t waiting for takes the card away', async () => {
    ask(server())
    routes['connection.respond'] = () => {
      throw Object.assign(new Error('invalid answer'), { code: 4002 })
    }
    expect(await allowChatConnect('op123', 'notes')).toBe(true)
    expect(stageOf(row('notes')!)).toBe('failed')
    routes['connection.respond'] = () => {
      throw Object.assign(new Error('unknown operation'), { code: 4004 })
    }
    expect(await allowChatConnect('op123', 'notes')).toBe(false)
    expect(card()).toBeUndefined()
  })

  it('that Hermes took and did nothing with didn’t work either', async () => {
    vi.useFakeTimers()
    ask(server({ name: 'Notes' }))
    const yes = allowChatConnect('op123', 'Notes')
    await vi.advanceTimersByTimeAsync(1000)
    expect(stageOf(row('Notes')!)).toBe('starting')
    await vi.advanceTimersByTimeAsync(1000)
    expect(await yes).toBe(true)
    expect(stageOf(row('Notes')!)).toBe('failed')
  })
})

describe('letting one go', () => {
  it('leaves the rest, and the last one sends the agent on', async () => {
    ask(server(), linear())
    await skipChatConnect(qc, 'atlas', 'op123', ['notes'])
    expect(stageOf(row('notes')!)).toBe('gone')
    await skipChatConnect(qc, 'atlas', 'op123', ['linear'])
    expect(answers()).toEqual([
      { targets: [{ name: 'notes', status: 'skipped' }] },
      { targets: [{ name: 'linear', status: 'skipped' }], settled_by: 'continue' },
    ])
  })

  it('leaves one that failed at that, so the agent hears why', async () => {
    ask(server({ state: 'failed', detail: 'Connection closed' }), linear())
    await skipChatConnect(qc, 'atlas', 'op123', ['notes'])
    // Nothing to say yet: it's the other's turn.
    expect(answers()).toEqual([])
    hear(5, [server({ state: 'failed' }), linear({ state: 'connected' })])
    expect(answers()).toEqual([{ settled_by: 'continue' }])
  })

  it('is asked again when it was cut off', async () => {
    ask(server())
    routes['connection.respond'] = () => {
      throw new Error('The connection dropped.')
    }
    await skipChatConnect(qc, 'atlas', 'op123', ['notes'])
    expect(stageOf(row('notes')!)).toBe('ask')
  })
})

describe('signing in from a card', () => {
  const signIn = async (name: string) => {
    const tab = openedTab()
    await signInFromChat(qc, 'atlas', 'op123', name, tab as never)
    return tab
  }
  /** Hermes's dashboard, taking a server and signing in to it. */
  const dashboard = (flow: () => unknown = () => ({ status: 'approved', tools: [] })) => {
    routes['POST /api/mcp/servers'] = () => ({ ok: true })
    routes['PUT /api/config'] = () => ({ ok: true })
    routes['POST /api/mcp/servers/linear/auth'] = () => ({ status: 'pending', authorization_url: 'https://linear.app/oauth', flow_id: 'f1' })
    routes['GET /api/mcp/oauth/flows/f1'] = flow
    routes['POST /api/mcp/reload'] = () => ({ ok: true })
  }

  it('opens an app’s in the tab opened in the tap', async () => {
    ask(target())
    const tab = await signIn('slack')
    expect(tab.location.replace).toHaveBeenCalledWith(LINK)
    expect(calls).toEqual([])
    expect(stageOf(row('slack')!)).toBe('opened')
  })

  it('makes a new link for one that failed or ran out, on the card’s own operation', async () => {
    ask(target({ state: 'expired', connect_url: null }))
    const NEW = 'https://connect.composio.dev/link/lk_2'
    const again: ConnectorsConnectResult = {
      op_id: 'op123',
      seq: 5,
      deadline_at: 1_800_000_300,
      settled: false,
      settled_at: null,
      settled_by: null,
      targets: [target({ connect_url: NEW })],
    }
    routes['connectors.connect'] = () => again
    const tab = await signIn('slack')
    expect(sent('connectors.connect')).toEqual([{ owner: { type: 'session', session_id: SID }, connectors: ['slack'], reconnect: true }])
    expect(tab.location.replace).toHaveBeenCalledWith(NEW)
  })

  it('opens only a web page, and says so when there’s none to open', async () => {
    ask(target({ state: 'failed', connect_url: null }))
    routes['connectors.connect'] = () => ({ ...request(), seq: 5, settled: false, targets: [target({ connect_url: 'javascript:alert(1)' })] })
    const tab = await signIn('slack')
    expect(tab.location.replace).not.toHaveBeenCalled()
    expect(tab.close).toHaveBeenCalled()
    expect(stageOf(row('slack')!)).toBe('failed')
  })

  /** Linear's own page, going back to `where` after. */
  const page = (where: string) => `https://linear.app/oauth?redirect_uri=${encodeURIComponent(where)}`
  const HERMES = 'http://127.0.0.1:8642/callback'
  const MURMUR = 'https://murmur.example/hermes/api/mcp/oauth/callback/linear'
  /** One the agent has, which Hermes began to sign in to. */
  const waiting = (over: Partial<ConnectionOperationTarget> = {}) => linear({ action: 'authorize', state: 'initiated', connect_url: page(HERMES), ...over })

  it('has Hermes’s own come back to Murmur, for a server the agent has', async () => {
    ask(waiting())
    dashboard()
    routes['connection.sign_in'] = () => ({ connect_url: page(MURMUR) })
    const tab = await signIn('linear')
    expect(calls.map((c) => c.method)).toEqual(['PUT /api/config', 'connection.sign_in'])
    expect(sent('PUT /api/config')).toEqual([{ config: { mcp_servers: { linear: { oauth: { redirect_uri: MURMUR } } } }, profile: 'atlas' }])
    expect(tab.location.replace).toHaveBeenCalledWith(page(MURMUR))
    expect(stageOf(row('linear')!)).toBe('opened')
  })

  it('on a Hermes that can’t do that, signs in itself, once Hermes has let go of its own', async () => {
    vi.useFakeTimers()
    ask(waiting())
    dashboard()
    let back = false
    routes['mcp.servers.list'] = () => ({ servers: [{ name: 'linear', oauth_tokens_present: back }] })
    const tab = await signIn('linear')
    await vi.advanceTimersByTimeAsync(6000)
    expect(answers()).toEqual([{ targets: [{ name: 'linear', status: 'skipped' }], settled_by: 'continue' }])
    // Hermes would put the old sign-in back over this one.
    expect(calls.map((c) => c.method)).not.toContain('POST /api/mcp/servers/linear/auth')
    back = true
    await vi.advanceTimersByTimeAsync(3000)
    expect(tab.location.replace).toHaveBeenCalledWith('https://linear.app/oauth')
    expect(calls.map((c) => c.method)).not.toContain('POST /api/mcp/servers')
    hear(4, [linear({ action: 'authorize', state: 'skipped' })], true)
    expect(row('linear')?.said).toBe('apart')
    expect(stageOf(row('linear')!, useConnections.getState()['atlas\nlinear'])).toBe('done')
    clearChatConnect('atlas', 'op123')
    expect([card(), useConnections.getState()]).toEqual([undefined, {}])
  })

  it('never touches one that would move: that’s only Hermes’s to do', async () => {
    ask(waiting({ action: 'install', update: true, launch: { kind: 'remote', target: 'https://mcp.linear.app/mcp', previous_target: 'https://mcp.linear.app/sse' } }))
    dashboard()
    routes['connection.sign_in'] = () => ({ connect_url: page(HERMES) })
    const tab = await signIn('linear')
    expect(tab.close).toHaveBeenCalled()
    expect(answers()).toEqual([])
    expect(calls.map((c) => c.method)).toEqual(['PUT /api/config', 'connection.sign_in'])
    expect([stageOf(row('linear')!), row('linear')?.trouble]).toEqual(['failed', CANT_MOVE])
  })

  it('is how one goes on that turns out to take one: Hermes didn’t know to wait for it', async () => {
    vi.useFakeTimers()
    ask(linear({ state: 'failed', detail: '401 Unauthorized' }))
    expect([stageOf(row('linear')!), signsIn(row('linear')!, undefined)]).toEqual(['sign-in', true])
    // (A key of its own would be what's wrong, and a plain no isn't a question.)
    expect(signsIn({ ...row('linear')!, keys: [{ name: 'LINEAR_KEY', required: true, secret: true }] } as never, undefined)).toBe(false)
    expect(signsIn({ ...row('linear')!, detail: '403 Forbidden' }, undefined)).toBe(false)
    dashboard()
    const tab = await signIn('linear')
    await vi.advanceTimersByTimeAsync(3000)
    expect(answers()).toEqual([{ targets: [], settled_by: 'continue' }])
    expect(sent('POST /api/mcp/servers')).toEqual([{ name: 'linear', url: 'https://mcp.linear.app/mcp', auth: 'oauth', profile: 'atlas' }])
    expect(tab.location.replace).toHaveBeenCalledWith('https://linear.app/oauth')
    expect(stageOf(row('linear')!, useConnections.getState()['atlas\nlinear'])).toBe('done')
  })

  it('comes first for a server to add that takes one: then Hermes adds it, signed in to', async () => {
    vi.useFakeTimers()
    ask(linear())
    const given = { connectors: [{ name: 'Linear', mcp: true, url: 'https://mcp.linear.app/mcp', auth: 'oauth' }] }
    expect(signsIn(row('linear')!, given)).toBe(true)
    expect(signsIn(row('linear')!, { connectors: [{ ...given.connectors[0], auth: 'none' }] })).toBe(false)
    expect(signsIn(row('linear')!, undefined)).toBe(false)
    dashboard()
    routes['connection.respond'] = () => hear(3, [linear({ state: 'initiated' })])
    const over = signIn('linear')
    await vi.advanceTimersByTimeAsync(3000)
    expect(stageOf(row('linear')!)).toBe('starting')
    hear(4, [linear({ state: 'connected' })], true)
    await over
    const order = calls.map((c) => c.method)
    expect(order.indexOf('POST /api/mcp/servers')).toBeLessThan(order.indexOf('POST /api/mcp/servers/linear/auth'))
    expect(order.indexOf('GET /api/mcp/oauth/flows/f1')).toBeLessThan(order.indexOf('connection.respond'))
    expect(answers()).toEqual([{ targets: [{ name: 'linear', status: 'approved' }] }])
    expect(stageOf(row('linear')!)).toBe('done')
    // Hermes saves it the way the agent asked for it: its next sign-in comes back here too.
    expect(order.at(-1)).toBe('PUT /api/config')
    expect(sent('PUT /api/config').at(-1)).toEqual({ config: { mcp_servers: { linear: { oauth: { redirect_uri: MURMUR } } } }, profile: 'atlas' })
  })

  it('adds nothing when that sign-in doesn’t work out', async () => {
    vi.useFakeTimers()
    ask(linear())
    dashboard(() => ({ status: 'error', error: 'access_denied' }))
    routes['DELETE /api/mcp/servers/linear'] = () => ({ ok: true })
    const over = signIn('linear')
    await vi.advanceTimersByTimeAsync(3000)
    await over
    expect(answers()).toEqual([])
    expect(sent('DELETE /api/mcp/servers/linear')).toHaveLength(1)
    expect(stageOf(row('linear')!, useConnections.getState()['atlas\nlinear'])).toBe('failed')
  })
})

describe('writing instead of answering', () => {
  it('sends the agent on, with what was written', async () => {
    ask(server())
    talkPastConnect(SID)
    expect(answers()).toEqual([{ settled_by: 'continue' }])
  })

  it('lets one that’s being added finish first', async () => {
    ask(server())
    void allowChatConnect('op123', 'notes')
    talkPastConnect(SID)
    talkPastConnect('r-none')
    talkPastConnect()
    expect(answers()).toEqual([{ targets: [{ name: 'notes', status: 'approved' }] }])
  })
})

it('a directory’s Done sends the agent on', async () => {
  restoreChatConnect(SID, request({ targets: [], display: { suggested: [] } }))
  await finishChatConnect('op123')
  await finishChatConnect('op-none')
  expect(answers()).toEqual([{ settled_by: 'continue' }])
})
