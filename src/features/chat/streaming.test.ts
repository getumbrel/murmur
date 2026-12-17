import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { GatewayEvent, ServerRequest } from '@/hermes/gateway'

const events: ((ev: GatewayEvent) => void)[] = []
const requests: ((req: ServerRequest) => boolean)[] = []
const connections: ((state: string) => void)[] = []
vi.mock('@/hermes/rest', () => ({
  api: { get: async () => ({ messages: [] }) },
  HermesError: class extends Error {},
}))
vi.mock('@/hermes/gateway', () => ({
  gateway: {
    onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn),
    onRequest: (fn: (req: ServerRequest) => boolean) => requests.push(fn),
    onState: (fn: (state: string) => void) => connections.push(fn),
    onModel: () => {},
  },
  rpc: async (method: string, params: { session_id: string }) =>
    method === 'session.resume' ? { session_id: params.session_id, running: true } : {},
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: async () => {},
  whenRestarted: async () => {},
}))
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, hidden: true, visibilityState: 'hidden' })
vi.stubGlobal('window', { addEventListener: () => {}, setTimeout, clearTimeout })

const { chatLayout, liveWords, useChats, getChat, openChat, leaveChat, wireChats, stop, forgetChats } = await import('@/state/chats')
const stored = (id = 'one') => useChats.getState().chats[id]
const emit = (type: string, text = '', session_id = 'one', replayed = false) =>
  events.forEach((fn) => fn({ type, session_id, payload: { text }, replayed } as GatewayEvent))

beforeAll(() => wireChats())
beforeEach(async () => {
  vi.useFakeTimers()
  await openChat('one', 'default')
})
afterEach(() => {
  forgetChats(() => true)
  vi.useRealTimers()
})

it('shows the first words immediately and writes a burst once, even without animation frames', () => {
  emit('message.delta', '   ')
  emit('message.delta', '  Hello')
  const first = stored()
  expect(first.items.at(-1)).toMatchObject({ text: 'Hello' })
  const writes = vi.fn()
  const off = useChats.subscribe(writes)
  emit('message.delta', ' there')
  emit('message.delta', ' 한')
  emit('message.delta', '글')
  expect(stored()).toBe(first)
  vi.advanceTimersByTime(50)
  off()
  expect(writes).toHaveBeenCalledTimes(1)
  expect(stored().items.at(-1)).toMatchObject({ text: 'Hello there 한글' })
  expect(chatLayout(stored())).toBe(first)
  expect(liveWords(first)).toBe(stored().items.at(-1))
  emit('message.delta', '!')
  emit('message.complete')
  expect(stored().items.at(-1)).toMatchObject({ text: 'Hello there 한글!', streaming: false })
  expect(chatLayout(stored())).toBe(stored())
  expect(liveWords(first)).toBeUndefined()
})

it('keeps thoughts, prose, an interim correction and a tool in order', () => {
  emit('reasoning.delta', 'We')
  const first = stored()
  emit('reasoning.delta', ' could')
  emit('reasoning.delta', ' try')
  expect(stored()).toBe(first)
  emit('message.delta', 'Let')
  emit('message.delta', ' me')
  emit('message.interim', 'Let me check.')
  emit('message.delta', 'Just')
  emit('message.delta', ' a moment.')
  events.forEach(fn => fn({ type: 'tool.start', session_id: 'one', payload: { tool_id: 'a', name: 'web_search' } } as GatewayEvent))
  vi.advanceTimersByTime(100)
  expect(stored().items).toMatchObject([
    { kind: 'thinking', text: 'We could try', streaming: false },
    { kind: 'assistant', text: 'Let me check.', streaming: false },
    { kind: 'assistant', text: 'Just a moment.', streaming: false },
    { kind: 'tool', status: 'running' },
  ])
})

it('puts an approval after all the words before it and leaves it waiting', () => {
  emit('message.delta', 'Please')
  emit('message.delta', ' confirm')
  requests.some(fn => fn({
    id: 'ask', method: 'approval', params: { session_id: 'one', command: 'echo ok', choices: ['once', 'deny'] },
  } as unknown as ServerRequest))
  vi.advanceTimersByTime(100)
  expect(stored()).toMatchObject({
    status: 'waiting',
    items: [{ text: 'Please confirm' }, { kind: 'approval', status: 'pending' }],
  })
})

it.each(['read', 'leave', 'stop', 'disconnect', 'error', 'replay'])('flushes before %s', (action) => {
  emit('message.delta', 'A')
  emit('message.delta', 'B')
  if (action === 'read') expect(getChat('one')?.items[0]).toMatchObject({ text: 'AB' })
  if (action === 'leave') leaveChat('one')
  if (action === 'stop') void stop('one')
  if (action === 'disconnect') connections.forEach(fn => fn('closed'))
  if (action === 'error') emit('error', 'Oops')
  if (action === 'replay') emit('message.delta', 'C', 'one', true)
  expect(stored().items[0]).toMatchObject({ text: action === 'replay' ? 'ABC' : 'AB' })
  const now = stored()
  vi.advanceTimersByTime(100)
  expect(stored()).toBe(now)
})

it('keeps chats independent and never delivers old words to a replacement', async () => {
  await openChat('two', 'default')
  emit('message.delta', 'A')
  emit('message.delta', 'B')
  emit('message.delta', 'C', 'two')
  emit('message.delta', 'D', 'two')
  expect(getChat('two')?.items[0]).toMatchObject({ text: 'CD' })
  expect(stored().items[0]).toMatchObject({ text: 'A' })
  forgetChats(() => true)
  await openChat('one', 'default')
  emit('message.delta', 'New')
  vi.advanceTimersByTime(100)
  expect(stored().items).toMatchObject([{ text: 'New' }])
})
