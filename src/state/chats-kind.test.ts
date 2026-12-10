import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@/features/chat/types'
import type { GatewayEvent, ServerRequest } from '@/hermes/gateway'

// A Hermes restarted keeping its chats the other way (into its gateway, or
// back to its dashboard) with a chat open: the questions it was asking lapse,
// saying so, and aren't answered in the new kind's terms; the chat gets back
// on as the new kind names it; and what's sent after goes there, never to the
// old kind's live connection.

type ModelHandler = (model: 'legacy' | 'gateway', hermes: string | null, was: 'legacy' | 'gateway' | undefined) => void

const events: ((ev: GatewayEvent) => void)[] = []
const requests: ((req: ServerRequest) => boolean | void)[] = []
const models: ModelHandler[] = []
/** What Hermes names the chat's live connection: a runtime of its own on the dashboard, the chat itself on the gateway. */
let kind: 'legacy' | 'gateway' = 'legacy'
let running = true
const rpc = vi.fn(async (method: string, params: Record<string, unknown> = {}): Promise<unknown> => {
  if (method === 'session.resume') {
    const id = String(params.session_id)
    return { session_id: kind === 'gateway' ? id : `${id}-rt`, running }
  }
  if (method === 'prompt.submit') return { status: 'streaming' }
  return {}
})
vi.mock('@/hermes/rest', () => ({
  api: { get: async (path: string) => (path.includes('/messages') ? { messages: [{ id: 1, role: 'user', timestamp: 1, content: 'Plan Lisbon' }] } : {}) },
  HermesError: class extends Error {},
}))
vi.mock('@/hermes/gateway', () => ({
  gateway: {
    onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn),
    onRequest: (fn: (req: ServerRequest) => boolean | void) => requests.push(fn),
    onState: () => {},
    onModel: (fn: ModelHandler) => models.push(fn),
  },
  rpc: (method: string, params?: Record<string, unknown>) => rpc(method, params),
  wireOf: async () => undefined,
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

const { answerApproval, answerQuestion, getChat, openChat, send, sendNext, wireChats } = await import('./chats')

/** Hermes came back the other way. */
function restartAs(model: 'legacy' | 'gateway') {
  const was = kind
  kind = model
  models.forEach((fn) => fn(model, null, was))
}
const ask = (method: 'approval' | 'clarify', id: string, session_id: string) => {
  const respond = vi.fn()
  requests.forEach((fn) =>
    fn({
      id,
      method,
      params:
        method === 'approval'
          ? { session_id, request_id: id, command: 'rm -r old', description: 'Delete the old folder', choices: ['once', 'deny'] }
          : { session_id, questions: [{ qid: 'q0', question: 'Which colour?', choices: ['Oat', 'Slate'] }] },
      respond,
      fail: vi.fn(),
    } as unknown as ServerRequest),
  )
  return respond
}
const cards = (items: ChatItem[]) =>
  items.flatMap((i) => (i.kind === 'approval' || i.kind === 'clarify' ? [`${i.kind} ${i.status}`] : []))
const submits = () => rpc.mock.calls.filter(([m]) => m === 'prompt.submit').map(([, p]) => p?.session_id)

let n = 0
/** A chat open on screen, on the kind Hermes is now. */
async function opened() {
  const id = `chat-${++n}`
  await openChat(id, 'default')
  return id
}

beforeAll(() => wireChats())
beforeEach(() => {
  rpc.mockClear()
  kind = 'legacy'
  running = true
})

describe('a Hermes’s first word', () => {
  it('changes nothing', async () => {
    const id = await opened()
    models.forEach((fn) => fn('legacy', null, undefined))
    expect(getChat(id)!.runtimeId).toBe(`${id}-rt`)
    expect(rpc.mock.calls.filter(([m]) => m === 'session.resume')).toHaveLength(1)
  })
})

describe('restarted into its gateway with a chat open', () => {
  it('lets the questions it was asking lapse, saying so, and answers none of them in the new terms', async () => {
    const id = await opened()
    const approval = ask('approval', 'srq-a', `${id}-rt`)
    const question = ask('clarify', 'srq-q', `${id}-rt`)
    expect(cards(getChat(id)!.items)).toEqual(['approval pending', 'clarify pending'])
    expect(getChat(id)!.status).toBe('waiting')

    restartAs('gateway')
    expect(cards(getChat(id)!.items)).toEqual(['approval expired', 'clarify missed'])
    expect(getChat(id)!.status).not.toBe('waiting')
    // Tapped late, on a card that's already lapsed: nothing goes anywhere.
    answerApproval(id, 'srq-a', 'once')
    answerQuestion(id, 'srq-q', { q0: 'Oat' })
    expect(approval).not.toHaveBeenCalled()
    expect(question).not.toHaveBeenCalled()
  })

  it('gets the chat on screen back on, as the gateway names it', async () => {
    const id = await opened()
    rpc.mockClear()
    restartAs('gateway')
    await vi.waitFor(() => expect(getChat(id)!.runtimeId).toBe(id))
    expect(rpc.mock.calls.filter(([m, p]) => m === 'session.resume' && p?.session_id === id)).toHaveLength(1)
  })

  it('sends what’s written next to the chat as the gateway names it, never the old live connection', async () => {
    running = false
    const id = await opened()
    restartAs('gateway')
    await send(id, 'And Porto?')
    expect(submits()).toEqual([id])
  })

  it('asks a message held for after the reply in the new terms, or gives it back', async () => {
    const id = await opened()
    await sendNext(id, 'Then find a hotel')
    rpc.mockClear()
    // The restart ended the reply.
    running = false
    restartAs('gateway')
    await vi.waitFor(
      () => {
        const c = getChat(id)!
        const asked = submits().length > 0
        const givenBack = (c.returned ?? []).some((m) => m.text === 'Then find a hotel')
        expect(asked || givenBack).toBe(true)
      },
      { timeout: 4000 },
    )
    expect(submits().every((sid) => sid === id)).toBe(true)
  })
})

describe('restarted back to its dashboard with a chat open', () => {
  it('gets back on with a runtime of the dashboard’s, and sends there', async () => {
    kind = 'gateway'
    running = false
    const id = await opened()
    expect(getChat(id)!.runtimeId).toBe(id)
    const approval = ask('approval', 'srq-b', id)
    restartAs('legacy')
    expect(cards(getChat(id)!.items)).toEqual(['approval expired'])
    await vi.waitFor(() => expect(getChat(id)!.runtimeId).toBe(`${id}-rt`))
    await send(id, 'Still there?')
    expect(submits()).toEqual([`${id}-rt`])
    expect(approval).not.toHaveBeenCalled()
  })
})
