import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GatewayEvent } from '@/hermes/gateway'

// A chat's own model and thinking. Where the dashboard keeps the chats, Hermes forgets the model
// once it lets the chat go, so this browser remembers the pick and puts it back. A gateway Hermes
// keeps both with the chat and says so on opening: there, one picked on another device stays.

const get = vi.fn(async () => ({ messages: [] as unknown[] }))
const rpc = vi.fn()
const events: ((ev: GatewayEvent) => void)[] = []
let onGateway = false
vi.mock('@/hermes/rest', () => ({ api: { get: () => get() }, HermesError: class extends Error {} }))
vi.mock('@/hermes/gateway', () => ({
  gateway: { onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn), onRequest: () => {}, onModel: () => {}, onState: () => {} },
  rpc: (method: string, params: Record<string, unknown>) => rpc(method, params),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: async () => {},
  whenRestarted: async () => {},
  wireOf: async () => (onGateway ? {} : undefined),
}))
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, visibilityState: 'visible' })
vi.stubGlobal('window', { addEventListener: () => {}, setTimeout, clearTimeout })
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
  key: (i: number) => [...stored.keys()][i] ?? null,
  get length() {
    return stored.size
  },
})

const { getChat, openChat, setChatModel, wireChats } = await import('./chats')

const sets = () => rpc.mock.calls.filter(([m]) => m === 'config.set').map(([, p]) => p as Record<string, unknown>)
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

let n = 0
/** A chat this browser picked a model for, opened again where Hermes says it runs `now`. */
async function reopened(now: { model: string; reasoning_effort: string }) {
  const id = `chat-${n++}`
  rpc.mockImplementation(async (method: string) =>
    method === 'session.resume' ? { session_id: `${id}-1`, running: false, info: { provider: 'fake', ...now } } : {},
  )
  await openChat(id, 'default')
  await setChatModel(id, 'murmur-fake-large', 'fake')
  stored.forEach((_, k) => k.includes('chat-pick') && k.endsWith(id) && stored.set(k, JSON.stringify({ model: 'murmur-fake-large', provider: 'fake', reasoning: 'high' })))
  rpc.mockClear()
  // Opened again on a new page.
  const { useChats } = await import('./chats')
  useChats.setState((s) => {
    const chats = { ...s.chats }
    delete chats[id]
    return { chats }
  })
  await openChat(id, 'default')
  await settle()
  return id
}

beforeAll(() => wireChats())
beforeEach(() => rpc.mockReset())

describe('a chat opened again after its model was picked here', () => {
  it('on a gateway Hermes, keeps the model and thinking Hermes has for it (picked on another device, say)', async () => {
    onGateway = true
    const id = await reopened({ model: 'murmur-fake-small', reasoning_effort: 'low' })
    expect(sets()).toEqual([])
    expect(getChat(id)).toMatchObject({ model: 'murmur-fake-small', reasoning: 'low' })
  })

  it('where the dashboard keeps the chats, and forgot it, puts this browser’s pick back', async () => {
    onGateway = false
    await reopened({ model: 'murmur-fake-small', reasoning_effort: '' })
    expect(sets()[0]).toMatchObject({ key: 'model', value: 'murmur-fake-large --provider fake --session' })
  })
})
