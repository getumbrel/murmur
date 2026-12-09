import { describe, expect, it, vi } from 'vitest'

// A first visit whose page didn't come from Murmur's server (development, where
// Vite serves it) carries no list of Hermes: until the server's first answer
// names them, a call goes to a stand-in for "the first". Nothing dials that
// stand-in once the list is in, so a call still waiting on it must fail (and be
// asked again, of the Hermes that's really there) rather than wait for ever:
// that wait was a first load stuck on the splash.

type Listener<T> = (value: T) => void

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
    // The second Hermes (below) is down.
    if (url.includes('k3f9')) {
      this.set('error')
      throw new Error('refused')
    }
    this.set('open')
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

const { hermesIds, setHermesIds } = await import('./instance')
const { openSoon, rpc, startGateway, whenOpen } = await import('./gateway')

const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
const settled = (promise: Promise<unknown>) => {
  let done = false
  promise.then(
    () => (done = true),
    () => (done = true),
  )
  return () => done
}

describe('a call made before the server has named any Hermes', () => {
  // The agent list, asked as the app first draws (by the connection banner, say).
  const asking = rpc('profiles.list', {})
  const isSettled = settled(asking)

  it('waits while there is still no list', async () => {
    expect(hermesIds()).toEqual([])
    await tick()
    expect(isSettled()).toBe(false)
  })

  it('fails once the list names the Hermes there are, rather than wait on a socket nobody dials', async () => {
    // The server's first answer names them (AccessGate takes them).
    expect(setHermesIds(['env'])).toBe(true)
    await expect(asking).rejects.toThrow('Not connected to Hermes')
  })

  it('is answered when asked again, by the Hermes that is really there', async () => {
    startGateway()
    await expect(rpc('profiles.list', {})).resolves.toEqual({ profiles: [] })
    const dialed = FakeClient.all.filter((c) => c.url)
    expect(dialed.map((c) => c.url)).toEqual(['ws://localhost:5173/hermes/api/ws?hermes=env'])
    expect(dialed[0].calls).toEqual(['profiles.list'])
  })
})

describe('a Hermes the app doesn’t have', () => {
  it('is never waited on', async () => {
    await expect(whenOpen('gone')).rejects.toThrow('Not connected to Hermes')
    await expect(whenOpen(null)).rejects.toThrow('Not connected to Hermes')
    await expect(openSoon('gone', 60_000)).resolves.toBe(false)
  })

  it('stops being waited on when it’s removed', async () => {
    expect(setHermesIds(['env', 'k3f9'])).toBe(true)
    // Its socket is down, so a call waits for it to come back…
    const waiting = whenOpen('k3f9')
    const isSettled = settled(waiting)
    await tick()
    expect(isSettled()).toBe(false)
    // …until it's no longer one of the app's.
    expect(setHermesIds(['env'])).toBe(true)
    await expect(waiting).rejects.toThrow('Not connected to Hermes')
  })
})
