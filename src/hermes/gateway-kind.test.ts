import { beforeEach, describe, expect, it, vi } from 'vitest'

// Each connection's first frame says where that Hermes keeps its chats; calls
// wait for it, and go in that kind's words. A Hermes restarted the other way
// is heard as a change, and nothing of one kind's is sent to the other.

type Listener<T> = (value: T) => void

class FakeClient {
  static all: FakeClient[] = []
  connectionState = 'idle'
  calls: [string, Record<string, unknown>][] = []
  answers: Record<string, unknown> = {}
  events: Listener<{ type: string; session_id?: string; payload?: unknown }>[] = []
  requests: Listener<unknown>[] = []
  states: Listener<string>[] = []
  constructor() {
    FakeClient.all.push(this)
  }
  onEvent(fn: FakeClient['events'][number]) {
    this.events.push(fn)
    return () => {}
  }
  onRequest(fn: Listener<unknown>) {
    this.requests.push(fn)
    return () => {}
  }
  onState(fn: Listener<string>) {
    this.states.push(fn)
    return () => void (this.states = this.states.filter((f) => f !== fn))
  }
  async connect() {
    if (this.connectionState !== 'open') this.set('open')
  }
  close() {
    this.set('closed')
  }
  async request(method: string, params: Record<string, unknown>) {
    this.calls.push([method, params])
    return this.answers[method] ?? {}
  }
  set(state: string) {
    this.connectionState = state
    for (const fn of [...this.states]) fn(state)
  }
  emit(type: string, payload: unknown = {}, session_id?: string) {
    for (const fn of [...this.events]) fn({ type, session_id, payload })
  }
}

vi.mock('./vendor/json-rpc-gateway', () => ({ JsonRpcGatewayClient: FakeClient }))
vi.mock('./rest', () => ({ SESSION_CHECK: 'session-check' }))
vi.mock('./instance', () => ({
  browserServers: () => [],
  firstHermes: () => null,
  hermesIds: () => [],
  HERMES_GONE: 'hermes-gone',
  HERMES_PARAM: 'hermes',
  noteHome: () => {},
  onHermesIds: () => () => {},
}))
vi.mock('./route', () => ({
  routeCall: (_method: string, params: Record<string, unknown>, on?: string | null) => ({ hermes: on ?? null, params }),
  noteAnswer: () => {},
}))
vi.stubGlobal('location', { protocol: 'http:', host: 'umbrel.local' })
vi.stubGlobal('document', { visibilityState: 'visible', addEventListener: () => {} })
vi.stubGlobal('window', { addEventListener: () => {}, dispatchEvent: () => {} })

const { gateway, openChats, rpc, startGateway, chatModel } = await import('./gateway')

startGateway()
const client = () => FakeClient.all[0]
const ready = (session_authority?: boolean) => client().emit('gateway.ready', session_authority === undefined ? {} : { session_authority })
const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
/** Hermes restarting: the socket drops, and comes back saying where its chats are now. */
async function restart(session_authority: boolean) {
  client().set('closed')
  client().set('open')
  ready(session_authority)
  await tick()
}

const heard: [string, string | undefined][] = []
gateway.onModel((model, _hermes, was) => heard.push([model, was]))

beforeEach(() => {
  client().calls.length = 0
})

describe('a Hermes that keeps its chats in its dashboard', () => {
  it('is asked nothing until it says so, then in Murmur’s own words', async () => {
    const asking = rpc('config.set', { session_id: 'rt-1', key: 'yolo', value: '1', scope: 'session' })
    await tick()
    expect(client().calls).toEqual([])
    ready(false)
    await asking
    expect(client().calls).toEqual([['config.set', { session_id: 'rt-1', key: 'yolo', value: '1', scope: 'session' }]])
    expect(chatModel(null)).toBe('legacy')
    expect(heard).toEqual([['legacy', undefined]])
  })

  it('is asked to undo by name, as it always was', async () => {
    await rpc('session.undo', { session_id: 'rt-1' })
    expect(client().calls).toEqual([['session.undo', { session_id: 'rt-1' }]])
  })
})

describe('restarted to keep them in its gateway', () => {
  it('is heard as a change', async () => {
    await restart(true)
    expect(chatModel(null)).toBe('gateway')
    expect(heard.at(-1)).toEqual(['gateway', 'legacy'])
  })

  it('is asked in the gateway’s words', async () => {
    await rpc('config.set', { session_id: 's1', key: 'yolo', value: '1', scope: 'session' })
    expect(client().calls).toEqual([['config.set', { session_id: 's1', key: 'yolo', value: '1' }]])
    await expect(rpc('session.undo', { session_id: 's1' })).rejects.toMatchObject({ code: -32601 })
  })

  it.each([true, false])('checks the original destination again before resending (still there: %s)', async (same) => {
    let valid = true
    const request = vi.spyOn(client(), 'request').mockImplementationOnce(async () => {
      client().set('closed')
      throw new Error('Lost connection to Hermes')
    })
    try {
      const pending = rpc('prompt.submit', { session_id: 's1', text: 'Tea' }, undefined, null, () => valid)
      await tick()
      expect(request).toHaveBeenCalledTimes(1)
      valid = same
      client().set('open')
      ready(true)
      if (same) {
        await pending
        expect(request.mock.calls[1]).toEqual(request.mock.calls[0])
      } else {
        await expect(pending).rejects.toThrow()
        expect(request).toHaveBeenCalledTimes(1)
      }
    } finally {
      request.mockRestore()
    }
  })

  it('hands the agent’s questions to the app as the requests it answers, and the answer back by id', async () => {
    const asked: { method: string; params: Record<string, unknown>; respond: (r: unknown) => void }[] = []
    const off = gateway.onRequest((req) => void asked.push(req as never))
    client().emit('approval.request', { kind: 'approval', prompt_id: 'p1', execution_generation: 3, command: 'ls', choices: ['once', 'deny'] }, 's1')
    off()
    expect(asked).toMatchObject([{ method: 'approval', params: { request_id: 'p1', command: 'ls' } }])
    asked[0].respond({ choice: 'once' })
    await tick()
    expect(client().calls).toEqual([['approval.respond', { session_id: 's1', prompt_id: 'p1', execution_generation: 3, choice: 'once' }]])
  })
})

describe('restarted back to its dashboard', () => {
  it('is heard as a change, and sent nothing of the gateway’s', async () => {
    await restart(false)
    expect(heard.at(-1)).toEqual(['legacy', 'gateway'])
    await rpc('prompt.submit', { session_id: 'rt-2', text: 'Hello again' })
    expect(client().calls).toEqual([['prompt.submit', { session_id: 'rt-2', text: 'Hello again' }]])
  })

  it('a redial that says the same changes nothing', async () => {
    const before = heard.length
    await restart(false)
    expect(heard).toHaveLength(before)
  })

  it('knows whose chats are open on this connection, for as long as it lasts', async () => {
    client().answers['session.create'] = { session_id: 'rt-3' }
    await rpc('session.create', { profile: 'atlas' })
    client().answers['session.resume'] = { session_id: 'rt-4' }
    await rpc('session.resume', { session_id: 'stored-4', profile: 'atlas' })
    client().answers['session.resume'] = { session_id: 'rt-5' }
    await rpc('session.resume', { session_id: 'stored-5' })
    expect(openChats(null, 'atlas')).toEqual(['rt-3', 'rt-4'])
    expect(openChats(null, 'default')).toEqual(['rt-5'])
    await rpc('session.close', { session_id: 'rt-3' })
    expect(openChats(null, 'atlas')).toEqual(['rt-4'])
    // (Its chats end with it.)
    await restart(false)
    expect(openChats(null, 'atlas')).toEqual([])
    delete client().answers['session.create']
    delete client().answers['session.resume']
  })
})

describe('a Hermes from before there was anything to say', () => {
  it('is taken to keep its chats in its dashboard, after a wait', async () => {
    vi.useFakeTimers()
    try {
      client().set('closed')
      client().set('open')
      const asking = rpc('session.list', { scope: 'stored' })
      await vi.advanceTimersByTimeAsync(65_000)
      await asking
      expect(client().calls).toEqual([['session.list', { scope: 'stored' }]])
      // And the next call doesn't wait again.
      const next = rpc('session.list', {})
      await vi.advanceTimersByTimeAsync(0)
      await next
      expect(client().calls).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for the next connection when a dashboard closes one while its gateway comes up', async () => {
    vi.useFakeTimers()
    try {
      // A 1.0 dashboard holds a connection while it waits for its gateway, and
      // may give up on it: that one said nothing, but isn't a Hermes from before.
      client().set('closed')
      client().set('open')
      const asking = rpc('session.list', { scope: 'stored' })
      await vi.advanceTimersByTimeAsync(43_000)
      client().set('closed')
      client().set('open')
      await vi.advanceTimersByTimeAsync(30_000)
      expect(client().calls).toEqual([])
      ready(true)
      await asking
      expect(client().calls.length).toBeGreaterThan(0)
      expect(chatModel()).toBe('gateway')
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('while a reply is under way', () => {
  it('checks the two controls independently, once per connection and without a chat or words', async () => {
    const { readReplyControls, useConnection } = await import('./gateway')
    await restart(false)
    const request = vi.spyOn(client(), 'request')
    request.mockRejectedValueOnce({ code: -32601 }).mockRejectedValueOnce({ code: 4002 })
    await readReplyControls(null)
    await readReplyControls(null)
    expect(request.mock.calls).toEqual([['session.redirect', {}, 5000], ['session.steer', {}, 5000]])
    expect(useConnection.getState().controls).toEqual({ redirect: false, steer: true })
    await restart(true)
    expect(useConnection.getState().controls).toBeUndefined()
    request.mockRejectedValueOnce({ code: 4001, data: { reason: 'invalid_params' } }).mockRejectedValueOnce(new Error('Lost'))
    await readReplyControls(null)
    expect(useConnection.getState().controls).toEqual({ redirect: true, steer: false })
    request.mockRestore()
  })
})
