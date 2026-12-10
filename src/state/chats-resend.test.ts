import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@/features/chat/types'
import type { GatewayEvent } from '@/hermes/gateway'

// Changing your last message and asking again. Hermes 0.23 and older cut the chat and take the new
// words in one go; a gateway Hermes (1.0) cuts it first, then takes them. If they then don't go,
// the chat stays as Hermes has it, the new words there to try again: not the old thread back, which
// Hermes no longer has.

const SAVED = [
  { id: 1, role: 'user', timestamp: 1, content: 'Plan a trip to Lisbon' },
  { id: 2, role: 'assistant', timestamp: 2, content: 'Day one: Alfama.' },
]
const get = vi.fn(async () => ({ messages: SAVED }))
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

const { getChat, openChat, regenerate, resend, wireChats } = await import('./chats')

const shown = (items: ChatItem[]) =>
  items.flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' ? [`${i.kind}: ${i.text}`] : i.kind === 'error' ? ['error'] : []))
const submits = () => rpc.mock.calls.filter(([m]) => m === 'prompt.submit').map(([, p]) => p as Record<string, unknown>)
const lost = (rewound: boolean) => Object.assign(new Error('Lost connection to Hermes'), rewound ? { rewound } : {})

let n = 0
async function opened(submit: () => unknown) {
  const id = `chat-${n++}`
  rpc.mockImplementation(async (method: string) =>
    method === 'session.resume' ? { session_id: 'rt', running: false } : method === 'prompt.submit' ? submit() : {},
  )
  await openChat(id, 'default')
  const mine = getChat(id)!.items.find((i) => i.kind === 'user')!
  return { id, mine }
}

beforeAll(() => wireChats())
beforeEach(() => rpc.mockReset())

describe('an edit that doesn’t go', () => {
  it('on a gateway Hermes, which cut the chat already: the chat as Hermes has it, the edit there to try again', async () => {
    const { id, mine } = await opened(() => Promise.reject(lost(true)))
    await resend(id, mine.id, 'Plan a trip to Porto')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Porto', 'error'])
    expect(getChat(id)!.status).toBe('error')

    // Try again sends the new words, with nothing more to cut.
    rpc.mockImplementation(async (method: string) => (method === 'prompt.submit' ? { status: 'streaming' } : {}))
    await regenerate(id)
    expect(submits().at(-1)).toEqual(expect.objectContaining({ text: 'Plan a trip to Porto' }))
    expect(submits().at(-1)).not.toHaveProperty('truncate_before_row_id')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Porto'])
  })

  it('on Hermes 0.23 and older, which cut nothing: the chat as it was', async () => {
    const { id, mine } = await opened(() => Promise.reject(lost(false)))
    await expect(resend(id, mine.id, 'Plan a trip to Porto')).rejects.toThrow('Lost connection')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.'])
  })
})
