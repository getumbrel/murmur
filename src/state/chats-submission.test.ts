import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@/features/chat/types'
import type { GatewayEvent } from '@/hermes/gateway'

// Which saved message is yours. Hermes 0.23 and older say so when they take it; a gateway Hermes
// (1.0) can't yet, and names it at its turn's end instead, by the name it was sent under. Of two
// sent before the first reply starts, the first reply's is the first one's.

const get = vi.fn(async () => ({ messages: [] as unknown[] }))
const rpc = vi.fn()
const events: ((ev: GatewayEvent) => void)[] = []
vi.mock('@/hermes/rest', () => ({ api: { get: () => get() }, HermesError: class extends Error {} }))
vi.mock('@/hermes/gateway', () => ({
  gateway: { onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn), onRequest: () => {}, onModel: () => {}, onState: () => {} },
  rpc: (method: string, params: Record<string, unknown>) => rpc(method, params),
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

const { getChat, openChat, send, wireChats } = await import('./chats')

const emit = (type: string, payload: Record<string, unknown> = {}) =>
  events.forEach((fn) => fn({ type, session_id: 'rt', payload } as unknown as GatewayEvent))
const yours = (items: ChatItem[]) => items.flatMap((i) => (i.kind === 'user' ? [[i.text, i.rowId]] : []))

let n = 0
beforeAll(() => wireChats())
beforeEach(() => {
  let sent = 0
  rpc.mockReset()
  rpc.mockImplementation(async (method: string) => {
    if (method === 'session.resume') return { session_id: 'rt', running: false }
    // The reply under way can't take it in yet: it goes as a message of its own.
    if (method === 'session.steer') throw Object.assign(new Error('not running'), { code: 4009 })
    if (method === 'prompt.submit') return { status: sent++ ? 'queued' : 'streaming', submission_id: `sub-${sent}` }
    return {}
  })
})

describe('two messages sent before the first reply starts, on a gateway Hermes', () => {
  it('the first reply’s saved message is the first one’s, not the one sent after it', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    await send(id, 'Find a flight to Lisbon')
    await send(id, 'And a hotel near the river')
    expect(rpc.mock.calls.filter(([m]) => m === 'prompt.submit')).toHaveLength(2)

    emit('message.start')
    emit('message.delta', { text: 'TAP at 9:40.' })
    emit('message.complete', { text: 'TAP at 9:40.', status: 'complete', persisted_turn: { user_row_id: 11, final_assistant_row_id: 12, submission_id: 'sub-1' } })
    expect(yours(getChat(id)!.items)).toEqual([
      ['Find a flight to Lisbon', 11],
      ['And a hotel near the river', undefined],
    ])
  })
})
