import { afterEach, describe, expect, it, vi } from 'vitest'

// A send waits for a restart under way (state/chats.ts deliver). Asked for, a restart takes
// Hermes's connection down a second or two later: a message sent before then would be cut off
// with it, so it waits until the connection's gone and back. A restart that never takes it down
// (Hermes refused, or restarted without dropping this page) isn't waited on past a few seconds.

type Listener<T> = (value: T) => void
let down = false
/** Hermes keeping its dashboard apart: a redial opens at once, and says nothing until Hermes is back. */
let silent = false

class FakeClient {
  static all: FakeClient[] = []
  connectionState = 'idle'
  url: string | undefined
  calls: string[] = []
  events: Listener<{ type: string; payload?: unknown }>[] = []
  states: Listener<string>[] = []
  constructor() {
    FakeClient.all.push(this)
  }
  onEvent(fn: FakeClient['events'][number]) {
    this.events.push(fn)
    return () => {}
  }
  onRequest() {
    return () => {}
  }
  onState(fn: Listener<string>) {
    this.states.push(fn)
    return () => void (this.states = this.states.filter((f) => f !== fn))
  }
  async connect(url: string) {
    this.url = url
    // Hermes restarting: redialing it fails.
    if (down) {
      this.set('error')
      throw new Error('refused')
    }
    this.set('open')
    if (!silent) this.ready()
  }
  ready() {
    for (const fn of [...this.events]) fn({ type: 'gateway.ready', payload: {} })
  }
  close() {
    this.set('closed')
  }
  async request(method: string) {
    this.calls.push(method)
    return { profiles: [] }
  }
  set(state: string) {
    this.connectionState = state
    for (const fn of [...this.states]) fn(state)
  }
}

vi.mock('./vendor/json-rpc-gateway', () => ({ JsonRpcGatewayClient: FakeClient }))
vi.mock('./rest', () => ({ SESSION_CHECK: 'session-check' }))
vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:5173', search: '' })
// No `murmur_servers` cookie: the page didn't say which Hermes there are.
vi.stubGlobal('document', { cookie: '', visibilityState: 'visible', addEventListener: () => {} })
vi.stubGlobal('window', { addEventListener: () => {}, dispatchEvent: () => {} })

const { setHermesIds } = await import('./instance')
const { startGateway, whenOpen, whenRestarted, RESTART_GRACE_MS } = await import('./gateway')
const { isRestarting, noteRestart } = await import('./restarts')

const settled = (promise: Promise<unknown>) => {
  let done = false
  void promise.then(() => (done = true))
  return () => done
}
const socket = () => FakeClient.all.find((c) => c.url)!

setHermesIds(['env'])
startGateway()
await whenOpen('env')

afterEach(() => vi.useRealTimers())
// (Each restart later than the connection last opened: one from before then is over.)
let later = 0
const restartNow = () => {
  vi.useFakeTimers({ now: Date.now() + (later += 3_600_000) })
  noteRestart('env')
}

describe('a message sent with no restart under way', () => {
  it('goes at once', async () => {
    expect(isRestarting('env')).toBe(false)
    await expect(whenRestarted('env')).resolves.toBeUndefined()
  })
})

describe('a message sent just after a restart was asked for', () => {
  it('waits while the connection is still up, and while it’s down, and goes once it’s back', async () => {
    restartNow()
    const isSent = settled(whenRestarted('env'))
    await vi.advanceTimersByTimeAsync(1500)
    expect(isSent()).toBe(false)
    // SIGTERM: the connection goes…
    down = true
    socket().set('closed')
    // …and stays down past the grace a connection that never drops gets.
    await vi.advanceTimersByTimeAsync(RESTART_GRACE_MS + 5000)
    expect(isSent()).toBe(false)
    // Back: the next redial gets through.
    down = false
    await vi.advanceTimersByTimeAsync(30_000)
    expect(isSent()).toBe(true)
    expect(isRestarting('env')).toBe(false)
  })

  it('goes after a few seconds when the restart never takes the connection down', async () => {
    restartNow()
    const isSent = settled(whenRestarted('env'))
    await vi.advanceTimersByTimeAsync(RESTART_GRACE_MS - 100)
    expect(isSent()).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    expect(isSent()).toBe(true)
    // Nothing goes on saying Hermes is restarting.
    expect(isRestarting('env')).toBe(false)
  })
})

describe('a restart where Hermes keeps its dashboard apart', () => {
  it('lasts until the connection, open again at once, says Hermes is back', async () => {
    restartNow()
    const isSent = settled(whenRestarted('env'))
    silent = true
    socket().set('closed')
    await vi.advanceTimersByTimeAsync(RESTART_GRACE_MS + 2000)
    // Open, but silent: Hermes isn't back yet.
    expect(socket().connectionState).toBe('open')
    expect(isRestarting('env')).toBe(true)
    expect(isSent()).toBe(false)
    silent = false
    socket().ready()
    await vi.advanceTimersByTimeAsync(0)
    expect(isRestarting('env')).toBe(false)
    expect(isSent()).toBe(true)
  })
})

describe('a connection that drops for a restart Murmur’s server knows of', () => {
  it('says so at once, though this page never asked for it (another page did, or the server)', async () => {
    vi.useFakeTimers({ now: Date.now() + (later += 3_600_000) })
    const asked: string[] = []
    const fetching = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      asked.push(String(url))
      return new Response(JSON.stringify({ restarting: { env: 40 } }))
    })
    try {
      expect(isRestarting('env')).toBe(false)
      down = true
      socket().set('closed')
      await vi.advanceTimersByTimeAsync(0)
      expect(asked).toEqual(['/murmur/session'])
      expect(isRestarting('env')).toBe(true)
      // Back: over.
      down = false
      await vi.advanceTimersByTimeAsync(30_000)
      expect(isRestarting('env')).toBe(false)
    } finally {
      fetching.mockRestore()
    }
  })
})
