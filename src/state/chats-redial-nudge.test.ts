import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@/features/chat/types'
import type { GatewayEvent } from '@/hermes/gateway'

// A message sent while a reply was under way goes to that reply as a nudge. One Hermes turns
// away waits for the reply's end, to be asked then: unless the reply is already over at Hermes
// (it ended, or Hermes restarted, while the connection was down), and no end is coming.

class HermesError extends Error {}

const get = vi.fn()
const rpc = vi.fn()
const events: ((ev: GatewayEvent) => void)[] = []
const states: ((state: string) => void)[] = []
let open: Promise<void> = Promise.resolve()
vi.mock('@/hermes/rest', () => ({ api: { get: (path: string) => get(path) }, HermesError }))
vi.mock('@/hermes/gateway', () => ({
  gateway: {
    onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn),
    onRequest: () => {}, onModel: () => {},
    onState: (fn: (state: string) => void) => states.push(fn),
  },
  rpc: (method: string, params: Record<string, unknown>) => rpc(method, params),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: () => open,
  whenRestarted: () => open,
}))
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, visibilityState: 'visible' })
vi.stubGlobal('window', {
  addEventListener: () => {},
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
  clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
})
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
})

const { getChat, leaveChat, openChat, send, wireChats } = await import('./chats')

const said = (items: ChatItem[]) =>
  items.flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' || i.kind === 'next' ? [`${i.kind}: ${i.text}`] : []))
const emit = (type: string, session_id: string, payload: Record<string, unknown> = {}) =>
  events.forEach((fn) => fn({ type, session_id, payload } as unknown as GatewayEvent))
const reconnect = () => states.forEach((fn) => fn('open'))
const submits = () => rpc.mock.calls.filter(([method]) => method === 'prompt.submit').map(([, params]) => params as Record<string, unknown>)

const ASKED = [{ id: 1, role: 'user', timestamp: 1, content: 'Find me a flight to Lisbon' }]
const ANSWERED = [...ASKED, { id: 2, role: 'assistant', timestamp: 2, content: 'TAP at 9:40.' }]

/** How Hermes turns a nudge away: before the chat's agent is up (4010, where the dashboard keeps the chats), or once the reply is over. */
const turnsAway = {
  'too early': () => Promise.reject(Object.assign(new Error('agent does not support steer'), { code: 4010 })),
  'too late': () => Promise.resolve({ status: 'rejected' }),
}

const onScreen: string[] = []
let n = 0

beforeAll(() => wireChats())
beforeEach(() => {
  vi.useFakeTimers()
  get.mockReset()
  rpc.mockReset()
  open = Promise.resolve()
})
afterEach(async () => {
  for (const id of onScreen.splice(0)) leaveChat(id)
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

describe.each(Object.entries(turnsAway))('a nudge turned away (%s)', (_, turnAway) => {
  /** A chat on screen with a reply under way, on its first live connection. */
  async function replying(steer = turnAway, history = ASKED) {
    const id = `chat-${n++}`
    onScreen.push(id)
    get.mockImplementation(async (path: string) => {
      if (!path.includes('/messages')) throw new HermesError('404')
      return { messages: history }
    })
    rpc.mockImplementation(async (method: string) =>
      method === 'session.resume'
        ? { session_id: `${id}-1`, running: true }
        : method === 'session.steer'
          ? steer()
          : method === 'prompt.submit'
            ? { status: 'streaming', user_row_id: 3 }
            : {},
    )
    await openChat(id, 'default')
    emit('message.start', `${id}-1`)
    emit('message.delta', `${id}-1`, { text: 'Looking' })
    return id
  }

  it('sent while the connection was down, after the reply ended at Hermes, is asked as soon as it’s back', async () => {
    const id = await replying()
    // The connection drops mid-reply; Hermes finishes it meanwhile (or restarts), so no end comes.
    let back!: () => void
    open = new Promise((resolve) => (back = resolve))
    void send(id, 'Make it a window seat')
    get.mockImplementation(async (path: string) => {
      if (!path.includes('/messages')) throw new HermesError('404')
      return { messages: ANSWERED }
    })
    rpc.mockImplementation(async (method: string) =>
      method === 'session.resume'
        ? { session_id: `${id}-2`, running: false }
        : method === 'session.steer'
          ? turnAway()
          : method === 'prompt.submit'
            ? { status: 'streaming', user_row_id: 3 }
            : {},
    )
    // Back a while later.
    vi.setSystemTime(Date.now() + 5000)
    reconnect()
    back()
    await vi.advanceTimersByTimeAsync(2000)
    // Asked as a message of its own, not left waiting for an end that won't come.
    expect(submits().map((p) => p.text)).toEqual(['Make it a window seat'])
    expect(getChat(id)!.items.some((i) => i.kind === 'next')).toBe(false)
    expect(said(getChat(id)!.items).at(-1)).toBe('user: Make it a window seat')
  })

  it('that sounds like a routine still has how routines report here, when it’s asked after the reply', async () => {
    const id = await replying()
    await send(id, 'Remind me every morning')
    expect(said(getChat(id)!.items).at(-1)).toBe('next: Remind me every morning')
    emit('message.complete', `${id}-1`, { text: 'Looking', status: 'complete', persisted_turn: { user_row_id: 1 } })
    await vi.advanceTimersByTimeAsync(0)
    const [asked] = submits()
    expect(asked?.text).toMatch(/^Remind me every morning\n\n/)
  })

  it('that was spoken is asked as spoken, after the reply', async () => {
    const id = await replying()
    await send(id, 'Window seat', [], { voice: { context: 'call' } })
    emit('message.complete', `${id}-1`, { text: 'Looking', status: 'complete', persisted_turn: { user_row_id: 1 } })
    await vi.advanceTimersByTimeAsync(0)
    expect(submits()).toEqual([expect.objectContaining({ text: 'Window seat', voice_turn: true, queued: true })])
  })
})
