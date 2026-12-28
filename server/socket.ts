// A socket to one Hermes that stays open, for what Murmur's server keeps an
// eye on by itself (watch.ts). It speaks the same JSON-RPC as the app, comes
// back when Hermes restarts or the network drops, and pings to notice a
// connection that died without saying so. What an agent asks in a chat it's
// on, it only takes note of (a wrist call wants to hear of one): the person's
// own apps give every answer.
//
// Like the app's, it asks in Murmur's own words, put as the kind of Hermes it
// is takes them (shared/chat-wire.ts): each connection's first frame says.

import { chatModelOf, forDashboard, gatewayWire, READY_WAIT_MS, type ChatModel, type GatewayWire } from '../shared/chat-wire.ts'
import type { Hermes } from './hermes.ts'

export type HermesEvent = { type: string; session_id?: string; payload?: unknown }

export class RpcError extends Error {
  code: number
  data?: unknown
  constructor(code: number, message: string, data?: unknown) {
    super(message)
    this.code = code
    this.data = data
  }
}

export type HermesSocket = {
  readonly model?: ChatModel
  /** One call. Rejects while the socket is down, on Hermes's error, or when time runs out. */
  call<T>(method: string, params?: Record<string, unknown>, timeout?: number): Promise<T>
  close(): void
}

type Handlers = {
  /** Notice a question without taking it or sending an answer. */
  onQuestion?: (runtime: string) => void
  /** Every event Hermes sends (`sessions.changed`, `cron.changed`, …). */
  onEvent?: (event: HermesEvent) => void
  /** Connected, or connected again: anything missed while down is worth a look. */
  onOpen?: () => void
}

const PING_MS = 20_000
const PING_TIMEOUT_MS = 15_000
const MAX_BACKOFF_MS = 30_000

export function openSocket(hermes: Pick<Hermes, 'socketUrl'>, handlers: Handlers = {}): HermesSocket {
  let socket: WebSocket | undefined
  let open = false
  let closed = false
  let attempt = 0
  let nextId = 0
  let redial: ReturnType<typeof setTimeout> | undefined
  let ping: ReturnType<typeof setInterval> | undefined
  /** What this connection said of its chats; calls wait for it. */
  let model: ChatModel | undefined
  let said = false
  let saying: (() => void)[] = []
  let wire: GatewayWire | undefined
  let readyTimer: ReturnType<typeof setTimeout> | undefined
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>()

  function settleAll(error: Error) {
    for (const [id, call] of pending) {
      clearTimeout(call.timer)
      call.reject(error)
      pending.delete(id)
    }
  }

  async function dial() {
    redial = undefined
    if (closed) return
    let url: URL
    try {
      url = await hermes.socketUrl()
    } catch {
      return retry()
    }
    if (closed) return
    const ws = new WebSocket(url)
    socket = ws
    ws.addEventListener('open', () => {
      if (socket !== ws) return
      open = true
      attempt = 0
      clearInterval(ping)
      ping = setInterval(() => {
        // Any answer, a refusal included, says it's there.
        rawCall('gateway.ping', {}, PING_TIMEOUT_MS).catch((error) => {
          if (error instanceof RpcError) return
          // A connection that died quietly (a laptop that slept) may never say it closed: dial again now.
          lost(ws)
          ws.close()
        })
      }, PING_MS)
      ping.unref?.()
      // Every Hermes says where its chats are as a connection opens, or closes it: one that does neither isn't waited on for good.
      clearTimeout(readyTimer)
      readyTimer = setTimeout(() => settle(model ?? 'legacy'), READY_WAIT_MS)
      readyTimer.unref?.()
    })
    ws.addEventListener('message', (event) => {
      let frame: { id?: unknown; method?: unknown; params?: unknown; result?: unknown; error?: { code?: number; message?: string } }
      try {
        frame = JSON.parse(String(event.data))
      } catch {
        return
      }
      if (frame.method === 'event') {
        const ev = frame.params as HermesEvent | undefined
        if (typeof ev?.type !== 'string') return
        if (ev.type === 'gateway.ready') settle(chatModelOf(ev.payload))
        if (ev.session_id && (ev.type === 'approval.request' || ev.type === 'clarify.request')) handlers.onQuestion?.(ev.session_id)
        const folded = wire ? (wire.event(ev) as HermesEvent | null) : ev
        if (folded) handlers.onEvent?.(folded)
        return
      }
      if (frame.method && frame.id != null && handlers.onQuestion) {
        const id = (frame.params as { session_id?: unknown })?.session_id
        if (typeof id === 'string') handlers.onQuestion(id)
      }
      // Answers carry our id and no method; Hermes's own requests aren't for this socket.
      if (typeof frame.id !== 'number' || frame.method !== undefined) return
      const call = pending.get(frame.id)
      if (!call) return
      pending.delete(frame.id)
      clearTimeout(call.timer)
      if (frame.error) call.reject(new RpcError(frame.error.code ?? -32603, frame.error.message ?? 'Hermes error', (frame.error as { data?: unknown }).data))
      else call.resolve(frame.result)
    })
    // An error is always followed by close, which is where the socket is let go.
    ws.addEventListener('close', () => lost(ws))
  }

  /** The connection said where its chats are: calls go in that kind's words from now. */
  function settle(next: ChatModel) {
    clearTimeout(readyTimer)
    const first = !said
    if (next === 'gateway' && (!wire || model !== 'gateway')) wire = gatewayWire((method, params, timeout) => rawCall(method, params, timeout))
    if (next === 'legacy') {
      wire = undefined
      // A dashboard turns down what an agent asks as soon as it's asked, if nobody on the chat has said they take questions.
      // With only this on it, one is to wait for the person instead.
      void rawCall('client.capabilities', { server_requests: true }).catch(() => {})
    }
    model = next
    said = true
    for (const go of saying.splice(0)) go()
    // Connected, or connected again: once it's said, anything missed while down is worth a look.
    if (first) handlers.onOpen?.()
  }

  function lost(ws: WebSocket) {
    if (socket !== ws) return
    socket = undefined
    open = false
    said = false
    clearInterval(ping)
    clearTimeout(readyTimer)
    wire?.dropped()
    settleAll(new Error('Hermes went away'))
    retry()
  }

  function retry() {
    if (closed || redial) return
    const delay = Math.min(MAX_BACKOFF_MS, 1000 * 2 ** attempt++) * (0.85 + Math.random() * 0.3)
    redial = setTimeout(dial, delay)
    redial.unref?.()
  }

  /** A call once the connection has said where its chats are: in Murmur's words, put as that kind of Hermes takes them. */
  async function call<T>(method: string, params: Record<string, unknown> = {}, timeout = 15_000): Promise<T> {
    if (!open || !socket) throw new Error('Not connected to Hermes')
    if (!said) await new Promise<void>((resolve) => saying.push(resolve))
    return wire ? wire.call<T>(method, params, timeout) : rawCall<T>(method, forDashboard(method, params), timeout)
  }

  function rawCall<T>(method: string, params: Record<string, unknown> = {}, timeout = 15_000): Promise<T> {
    if (!open || !socket) return Promise.reject(new Error('Not connected to Hermes'))
    const id = ++nextId
    const ws = socket
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`${method} timed out`))
      }, timeout)
      timer.unref?.()
      pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer })
      ws.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }))
    })
  }

  void dial()

  return {
    call,
    get model() { return model },
    close() {
      closed = true
      clearTimeout(redial)
      clearTimeout(readyTimer)
      clearInterval(ping)
      for (const go of saying.splice(0)) go()
      settleAll(new Error('Closed'))
      socket?.close()
      socket = undefined
    },
  }
}
