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

it('stays waiting for the other approvals when a settlement arrives after an answer', async () => {
  const id = await opened()
  const session_id = `${id}-rt`
  ask('approval', 'first', session_id)
  ask('approval', 'next', session_id)
  ask('clarify', 'question', session_id)
  answerQuestion(id, 'question', { q0: 'Oat' })
  expect(getChat(id)?.status).toBe('waiting')
  const settled = (key: string) => events.forEach((receive) =>
    receive({ type: 'request.cancel', session_id, payload: { id: key, reason: 'settled' } } as GatewayEvent))
  settled('question')
  settled('first')
  expect(getChat(id)?.status).toBe('waiting')
  expect(cards(getChat(id)!.items)).toEqual(['approval pending', 'clarify answered'])
  settled('next')
  expect(getChat(id)?.status).toBe('working')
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

it('matches a numbered receipt against the current responder', async () => {
  const { setHermesIds } = await import('@/hermes/instance')
  setHermesIds(['main', 'other'])
  const id = await opened()
  const deliver = (generation: number, choices = ['once', 'deny'], hermes = 'main') => {
    const respond = vi.fn()
    requests.forEach((receive) => receive({
      id: 'same', method: 'approval', hermes, respond,
      params: { session_id: id + '-rt', pattern_key: 'delete in root path', pattern_keys: ['delete in root path'], execution_generation: generation, command: 'rm -rf /tmp/demo', request_id: 'same', choices },
    } as unknown as ServerRequest))
    return respond
  }
  const card = () => getChat(id)!.items.find((i) => i.kind === 'approval')!
  const selected = (key: string) => ({
    tag: 'murmur:chat:' + id, hermes: 'main',
    live: { state: 'asking', rev: 3, detail: { v: 1, ask: { key, words: 'rm -rf /tmp/demo', answers: ['once', 'deny'] } } },
  } satisfies import('./native-selection').Selection)
  const first = deliver(3)
  const old = card().ask!.key
  const second = deliver(4)
  const current = card().ask!.key
  expect(current).not.toBe(old)
  expect(cards(getChat(id)!.items)).toEqual(['approval pending'])
  answerApproval(id, 'same', 'once', old, selected(old))
  answerApproval(id, 'same', 'once', old)
  const limited = deliver(4, ['deny'])
  expect(card().ask?.answers).toBeUndefined()
  answerApproval(id, 'same', 'once', current, selected(current))
  answerApproval(id, 'same', 'once', current)
  const wrong = deliver(4, undefined, 'other')
  expect(card().ask?.answers).toBeUndefined()
  const valid = deliver(5)
  answerApproval('another', 'same', 'once', card().ask!.key, selected(card().ask!.key))
  for (const reply of [first, second, limited, wrong, valid]) expect(reply).not.toHaveBeenCalled()
  const key = card().ask!.key
  const post = vi.spyOn(globalThis, 'fetch')
  try {
    expect(answerApproval(id, 'same', 'once', key, selected(old))).toBeUndefined()
    expect(post).not.toHaveBeenCalled()
    const live = { state: 'waiting', rev: 6, until: 123, detail: { v: 1, wait: { id: 'wait', now: false } } }
    post.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(Response.json({ result: 'stale', live }))
    expect(await answerApproval(id, 'same', 'once', key, selected(key))).toEqual({ result: 'unreachable' })
    expect(await answerApproval(id, 'same', 'once', 'issued', { ...selected('issued'), card: key })).toEqual({ result: 'stale', live })
    expect(cards(getChat(id)!.items)).toEqual(['approval pending'])
    post.mockResolvedValueOnce(Response.json({ result: 'accepted' }))
    const sent = answerApproval(id, 'same', 'deny', key, selected(key))
    expect(post).toHaveBeenLastCalledWith('/murmur/notifications/answers', expect.objectContaining({
      method: 'POST', body: JSON.stringify({ tag: 'murmur:chat:' + id, hermes: 'main', key, choice: 'deny' }),
    }))
    const newer = deliver(6)
    expect(await sent).toEqual({ result: 'accepted' })
    expect(valid).not.toHaveBeenCalled()
    expect(newer).not.toHaveBeenCalled()
    expect(cards(getChat(id)!.items)).toEqual(['approval pending'])
    post.mockResolvedValueOnce(Response.json({ result: 'accepted' }))
    expect(await answerApproval(id, 'same', 'once', card().ask!.key, selected(card().ask!.key))).toEqual({ result: 'accepted' })
    expect(cards(getChat(id)!.items)).toEqual(['approval approved'])
    const reused = deliver(6)
    answerApproval(id, 'same', 'once', card().ask!.key)
    expect(reused).not.toHaveBeenCalled()
    expect(newer).not.toHaveBeenCalled()
  } finally {
    post.mockRestore()
  }
})

it('withdraws a confirmation when the decision changes and leaves unusable choices off the card', async () => {
  const { canStopAsking } = await import('./chats')
  const id = await opened()
  function deliver(fields: Record<string, unknown>) {
    const params = { session_id: id + '-rt', request_id: 'i', command: 'ls', choices: ['once', 'deny'], ...fields }
    requests.forEach((receive) => receive({ id: 'o', method: 'approval', respond: vi.fn(), params } as unknown as ServerRequest))
    return getChat(id)!.items.find((i) => i.kind === 'approval')!
  }
  const before = deliver({}).ask!.key
  expect(canStopAsking(id, 'o', before)).toBe(true)
  deliver({ description: 'Changed' })
  expect(canStopAsking(id, 'o', before)).toBe(false)
  expect(deliver({ choices: [] }).choices).toEqual([])
  expect(deliver({ gateway: true }).choices).toEqual([])
  expect(deliver({ gateway: true, execution_generation: 2, pattern_key: 'mcp_elicitation' }).title)
    .toBe('Your agent wants to run a command')
})

it.each(['before', 'after'])('remembers settlement %s the first copy of a gateway approval', async (order) => {
  const { setHermesIds } = await import('@/hermes/instance')
  setHermesIds(['main', 'other'])
  const { gatewayWire } = await import('@shared/chat-wire.ts')
  kind = 'gateway'
  const id = await opened()
  const send = vi.fn(async () => ({} as never))
  const wire = gatewayWire(send, { prompt: (q) => requests.forEach((receive) => receive({ ...q, hermes: 'main' } as unknown as ServerRequest)) })
  const input = { type: 'approval.request', session_id: id, payload: {
    prompt_id: 'z', kind: 'approval', choices: ['once', 'deny'], command: 'echo one', execution_generation: 4,
  } }
  const approval = () => getChat(id)!.items.find((i) => i.kind === 'approval')
  if (order === 'after') wire.event(input)
  const key = approval()?.ask?.key
  const close = (generation?: number) => {
    const end = wire.event({ type: 'approval.settled', session_id: id, execution_generation: generation, payload: { prompt_id: 'z' } })
    events.forEach((on) => on(end as unknown as GatewayEvent))
  }
  close()
  expect(cards(getChat(id)!.items)).toEqual([])
  wire.event({ ...input, replayed: true })
  expect.soft(cards(getChat(id)!.items)).toEqual([])
  answerApproval(id, 'z', 'once', key ?? approval()?.ask?.key)
  expect(send).not.toHaveBeenCalled()
  wire.event({ ...input, payload: { ...input.payload, execution_generation: 5 } })
  close(4)
  expect(cards(getChat(id)!.items)).toEqual(['approval pending'])
  answerApproval(id, 'z', 'once', approval()?.ask?.key)
  expect(send).toHaveBeenCalledTimes(1)
})

it.each(['clarify', 'approval'].flatMap((first) => ['recursive delete', 'find -delete', 'unlisted'].map((rule) => ({ first, rule }))))(
  'one question order with $first before $rule', async ({ first, rule }) => {
  const marked = rule !== 'unlisted'
  const { setHermesIds } = await import('@/hermes/instance')
  setHermesIds(['main'])
  const { oldestAsk } = await import('@shared/live.ts')
  const id = await opened()
  const session_id = id + '-rt'
  const list = [
    { id: 'a', method: first, params: first === 'clarify'
      ? { session_id, questions: [{ qid: 'q0', question: 'Which colour?' }] }
      : { session_id, request_id: 'a', command: 'echo first', choices: ['once', 'deny'] } },
    { id: 'b', method: 'approval', params: { session_id, command: 'echo one', request_id: 'i', choices: ['once', 'deny'],
      pattern_key: rule, pattern_keys: [rule] } },
  ]
  for (const r of list) requests.forEach((receive) => receive({ ...r, respond: vi.fn(), hermes: 'main' } as unknown as ServerRequest))
  const { createWatcher } = await import('../../server/watch.ts')
  const watcher = createWatcher({
    hermes: 'main', tell: () => {},
    get: async <T,>() => ({ version: '0.22.7' }) as T,
    call: async <T,>(method: string) => (method === 'profiles.list' ? { profiles: [{ name: 'default' }] }
      : method === 'session.list' ? { sessions: [{ id }] }
      : method === 'session.active_list' ? { sessions: [{ id: session_id, session_key: id, status: 'waiting' }] }
      : { open_requests: list }) as T,
  })
  const selected = await watcher.selection(id)
  const read = (i: ChatItem) => i.kind === 'approval' ? i.ask : i.kind === 'clarify' ? i.question : undefined
  const card = oldestAsk(getChat(id)!.items, read)!
  expect(selected).toMatchObject({ state: 'asking', ask: { words: marked ? 'echo one' : first === 'clarify' ? 'Which colour?' : 'echo first' } })
  expect(read(card)?.key).toBe(selected?.state === 'asking' && selected.ask?.key)
})

it('updates a changed clarification and its responder together', async () => {
  const id = await opened()
  const first = ask('clarify', 'x', id + '-rt')
  const current = () => getChat(id)!.items.find((i) => i.kind === 'clarify')
  const original = current()?.question?.key
  const respond = vi.fn()
  requests.forEach((receive) => receive({
    id: 'x', method: 'clarify', params: { session_id: id + '-rt', questions: [{ qid: 'q0', question: 'Which shape?' }] }, respond,
  } as unknown as ServerRequest))
  expect(cards(getChat(id)!.items)).toEqual(['clarify pending'])
  expect(current()?.questions[0].question).toBe('Which shape?')
  expect(current()?.question?.key).not.toBe(original)
  answerQuestion(id, 'x', { q0: 'Circle' })
  expect(first).not.toHaveBeenCalled()
  expect(respond).toHaveBeenCalledWith({ answers: { q0: 'Circle' } })
})
