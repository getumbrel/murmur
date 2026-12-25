import { vi } from 'vitest'
import { GatewayTransportError } from './vendor/gateway-failure'

// The socket to Hermes, for the gateway's own tests: what it was asked, and a way to speak, drop and
// come back as Hermes does. A test imports this first, and './gateway' after (`await import('./gateway')`).
// The page is one that didn't say which Hermes there are (no `murmur_servers` cookie).

type Listener<T> = (value: T) => void
type Event = { type: string; session_id?: string; payload?: unknown }

export class FakeSocket {
  /** Every one Murmur made. */
  static all: FakeSocket[] = []
  /** Whether dialing an address fails, as it does while that Hermes is off. */
  static down = (_url: string) => false
  /** Opens without a word, as where Hermes keeps its dashboard apart and isn't back yet. */
  static silent = false

  connectionState = 'idle'
  url: string | undefined
  calls: [method: string, params: Record<string, unknown>][] = []
  /** What it answers, by method. */
  answers: Record<string, unknown> = {}
  /** Open as far as this side can tell, and leading nowhere: whatever it's asked runs out of time. */
  lost = false
  /** Its heartbeat, which this one hasn't (heartbeat.test.ts has the client's own), and how long it's heard nothing. */
  channel = { startHeartbeat() {}, stopHeartbeat() {} }
  silenceMs = 0
  private events: Listener<Event>[] = []
  private states: Listener<string>[] = []

  constructor() {
    FakeSocket.all.push(this)
  }
  onEvent(fn: Listener<Event>) {
    this.events.push(fn)
  }
  onRequest() {}
  onState(fn: Listener<string>) {
    this.states.push(fn)
    return () => void (this.states = this.states.filter((f) => f !== fn))
  }
  async connect(url: string) {
    this.url = url
    if (this.connectionState === 'open') return
    if (FakeSocket.down(url)) {
      this.set('error')
      throw new Error('refused')
    }
    this.set('open')
    if (!FakeSocket.silent) this.ready()
  }
  close() {
    this.set('closed')
  }
  invalidate() {
    this.lost = false
    this.set('closed')
  }
  async request(method: string, params: Record<string, unknown>, timeoutMs?: number) {
    this.calls.push([method, params])
    if (this.lost) await new Promise((_, reject) => setTimeout(() => reject(new GatewayTransportError('no_reply', 'request timed out')), timeoutMs))
    return this.answers[method] ?? {}
  }

  set(state: string) {
    this.connectionState = state
    for (const fn of [...this.states]) fn(state)
  }
  emit(type: string, payload: unknown = {}, session_id?: string) {
    for (const fn of [...this.events]) fn({ type, session_id, payload })
  }
  /** Its first words on a connection, which say where it keeps its chats (its dashboard, unless said). */
  ready(session_authority?: boolean) {
    this.emit('gateway.ready', session_authority === undefined ? {} : { session_authority })
  }
}

/** Everything waiting on a promise has its turn. */
export const tick = () => new Promise((resolve) => setTimeout(resolve, 0))
/** Whether a promise has come to anything yet. */
export function settled(promise: Promise<unknown>) {
  let done = false
  const settle = () => void (done = true)
  promise.then(settle, settle)
  return () => done
}

vi.mock('./vendor/json-rpc-gateway', () => ({ JsonRpcGatewayClient: FakeSocket }))
vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:5173', search: '' })
vi.stubGlobal('document', Object.assign(new EventTarget(), { cookie: '', visibilityState: 'visible' }))
vi.stubGlobal('window', new EventTarget())
