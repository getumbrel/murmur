import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { GatewayEvent } from '@/hermes/gateway'
import { errorActionOf } from '@/features/chat/errors'
import { summary } from '@/features/chat/work'

// A model on Hermes's own machine, before its first word: loading into memory,
// then reading what it's given, which on an Umbrel takes minutes. The status
// lines are Hermes 0.23's own (agent/chat_completion_local.py).

const listeners: ((ev: GatewayEvent) => void)[] = []
const history = vi.fn<() => unknown[]>(() => [])
const rpc = vi.fn(async (method: string) => (method === 'session.resume' ? { session_id: 'rt', running: false } : {}))
vi.mock('@/hermes/rest', () => ({
  api: { get: async (path: string) => (path.includes('/messages') ? { messages: history() } : {}) },
  HermesError: class extends Error {},
}))
vi.mock('@/hermes/gateway', () => ({
  gateway: { onEvent: (fn: (ev: GatewayEvent) => void) => listeners.push(fn), onRequest: () => {}, onModel: () => {}, onState: () => {} },
  rpc: (method: string) => rpc(method),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: async () => {},
  whenRestarted: async () => {},
}))
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, visibilityState: 'visible' })
vi.stubGlobal('window', { addEventListener: () => {}, setTimeout, clearTimeout })

const { getChat, openChat, send, wireChats } = await import('./chats')
const emit = (type: string, payload: Record<string, unknown> = {}) =>
  listeners.forEach((fn) => fn({ type, session_id: 'rt', payload } as GatewayEvent))
const steps = (id: string) =>
  getChat(id)!.items.flatMap((i) =>
    i.kind === 'tool' ? [`${i.label} [${i.status}]${i.detail ? ` ${i.detail}` : ''}`] : [],
  )
const work = (id: string) =>
  getChat(id)!.items.filter((i) => i.kind === 'tool' || i.kind === 'thinking') as Parameters<typeof summary>[0]

const LOADING = (n: number) =>
  `⏳ loading Qwen3.5-4B-Q4_K_M into memory — ${n}% (responses start once the model is loaded)`
const MEMORY = { code: 'local_model_out_of_memory', retryable: false }
const EXPLANATION = 'There wasn’t enough graphics memory to load this model. Try a smaller model.'
const READING = (n: number) => `⚙ processing prompt — ${n}%`

let n = 0
async function asking() {
  const id = `local${++n}`
  await openChat(id, 'default')
  await send(id, 'Antworte nur mit Hallo.')
  emit('message.start')
  return id
}

beforeAll(() => wireChats())

describe('a model on this machine getting ready to answer', () => {
  it('says it’s getting ready, then catching up, with how far along, as one step', async () => {
    const id = await asking()
    emit('thinking.delta', { text: LOADING(40) })
    expect(steps(id)).toEqual(['Getting ready [running] 40%'])
    emit('thinking.delta', { text: READING(12) })
    emit('thinking.delta', { text: READING(57) })
    expect(steps(id)).toEqual(['Catching up [running] 57%'])
    // Hermes's count can run past its own estimate: then there's no honest percent.
    emit('thinking.delta', { text: '⚙ processing prompt' })
    expect(steps(id)).toEqual(['Catching up [running]'])
  })

  it('is over at its first word, and says where the time went', async () => {
    const id = await asking()
    emit('thinking.delta', { text: READING(90) })
    emit('thinking.delta', { text: '' })
    emit('message.delta', { text: 'Hallo' })
    expect(steps(id)).toEqual(['Catching up [done]'])
    expect(summary(work(id))).toBe('Caught up')
  })

  it('never steps back, and holds through the lines Hermes clears', async () => {
    const id = await asking()
    emit('thinking.delta', { text: LOADING(100) })
    // Between loading and reading, Hermes clears the line: still one step.
    emit('thinking.delta', { text: '' })
    emit('thinking.delta', { text: READING(22) })
    expect(steps(id)).toEqual(['Catching up [running] 22%'])
    // A minute without word from llama.cpp, Hermes's own estimate runs a little ahead...
    emit('thinking.delta', { text: READING(24) })
    emit('thinking.delta', { text: READING(23) })
    expect(steps(id)).toEqual(['Catching up [running] 24%'])
    // ...or, finding nothing read yet, it clears the line. Still catching up.
    emit('thinking.delta', { text: '' })
    emit('thinking.delta', { text: '⏳ waiting for the first stream chunk (90s)' })
    expect(steps(id)).toEqual(['Catching up [running] 24%'])
  })

  it('times catching up on its own, not the thought after it', async () => {
    vi.useFakeTimers({ now: 0, toFake: ['Date'] })
    try {
      const id = await asking()
      emit('thinking.delta', { text: READING(50) })
      vi.advanceTimersByTime(627_000)
      emit('reasoning.delta', { text: 'The user wants a greeting.' })
      vi.advanceTimersByTime(8_000)
      emit('message.delta', { text: 'Hallo' })
      emit('message.complete', { text: 'Hallo' })
      expect(summary(work(id))).toBe('Caught up · 10m 27s')
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads as getting ready when the model only had to load', async () => {
    const id = await asking()
    emit('thinking.delta', { text: LOADING(100) })
    emit('reasoning.delta', { text: 'The user wants a greeting.' })
    expect(steps(id)).toEqual(['Getting ready [done]'])
    expect(summary(work(id))).toMatch(/^Got ready/)
  })

  it('explains a failed load even when Hermes sends only the reason, without claiming it got ready', async () => {
    const id = await asking()
    emit('thinking.delta', { text: LOADING(85) })
    emit('message.complete', { status: 'error', error_surface: MEMORY })
    expect(steps(id)).toEqual([])
    expect(getChat(id)!.items.at(-1)).toMatchObject({ kind: 'error', message: EXPLANATION, retryable: false })
    expect(errorActionOf(EXPLANATION)).toBe('models')
  })

  it('uses the same explanation when the error arrives on its own', async () => {
    const id = await asking()
    emit('thinking.delta', { text: LOADING(85) })
    emit('error', { message: 'Load failed', error_surface: MEMORY })
    expect(steps(id)).toEqual([])
    expect(getChat(id)!.items.at(-1)).toMatchObject({ kind: 'error', message: EXPLANATION, retryable: false })
  })

  it('keeps the explanation on opening the chat again', async () => {
    history.mockReturnValueOnce([
      { id: 1, role: 'user', content: 'Hello' },
      { id: 2, role: 'assistant', display_kind: 'failed_turn', display_metadata: { error_surface: MEMORY } },
    ])
    await openChat('reopened', 'default')
    expect(getChat('reopened')!.items.at(-1)).toMatchObject({ kind: 'error', message: EXPLANATION, retryable: false })
  })

  it('updates a first error when the reason follows it', async () => {
    const id = await asking()
    emit('error', { message: 'Load failed' })
    emit('message.complete', { status: 'error', error: 'Load failed', error_surface: MEMORY })
    const errors = getChat(id)!.items.filter((i) => i.kind === 'error')
    expect(errors).toMatchObject([{ message: EXPLANATION, retryable: false }])
  })

  it('never infers a memory problem from the percentage or a generic error', async () => {
    const id = await asking()
    emit('thinking.delta', { text: LOADING(85) })
    emit('message.complete', { status: 'error', error_surface: { code: 'server_error' } })
    expect(steps(id)).toEqual([])
    expect(getChat(id)!.items.at(-1)).toMatchObject({ message: 'Something went wrong with that reply.', retryable: true })
  })

  it('leaves Hermes’s spinner and other notices alone', async () => {
    const id = await asking()
    emit('thinking.delta', { text: '(¬_¬) mulling...' })
    emit('thinking.delta', { text: '⏳ still waiting on Qwen3.5-4B-Q4_K_M (61s)' })
    expect(steps(id)).toEqual([])
  })
})
