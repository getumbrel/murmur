import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, asked, chatModel, emit, history, reconnect, requests, resume, rpc } from './fake-hermes'
import type { ServerRequest } from '@/hermes/gateway'

// A card you answer on one device goes from the others. A gateway tells every page. Where the dashboard keeps
// the chats, a page asks what's still open. And one that was away finds out as it gets back on.

const { answerApproval, checkCards, getChat, openChat, wireChats } = await import('./chats')

type Kind = 'approval' | 'clarify' | 'secret'
const KINDS: Kind[] = ['approval', 'clarify', 'secret']
const PARAMS = {
  approval: { command: 'rm -rf old', description: 'recursive delete', choices: ['once', 'session', 'always', 'deny'] },
  clarify: { questions: [{ qid: 'q0', question: 'What time suits you?', choices: ['7:00', '8:30'] }] },
  secret: { prompt: 'Your Weather Desk key', metadata: { skill_name: 'weather-desk' } },
}

/** What Hermes waits on. */
let open: { id: string; method: Kind; params: Record<string, unknown> }[] = []
const hand = (request: (typeof open)[number], replayed: boolean) =>
  requests.forEach((fn) => fn({ ...request, replayed, respond: vi.fn(() => true), fail: vi.fn() } as unknown as ServerRequest))
function ask(id: string, method: Kind = 'approval') {
  const request = { id, method, params: { session_id: 'rt', request_id: id, ...PARAMS[method] } }
  open.push(request)
  hand(request, false)
}
/** On another device. Nothing says so here. */
const answeredElsewhere = (id: string) => void (open = open.filter((r) => r.id !== id))
/** Hermes's own client hands over what's open again before it says which that is. */
const say = async () => {
  open.forEach((request) => hand(request, true))
  return { open_requests: open }
}
const hermesSays = (since: () => Promise<unknown>) =>
  rpc.mockImplementation(async (method, params) => (method === 'session.events.since' ? since() : answer(method, params)))

let id = ''
let n = 0
const cards = () =>
  getChat(id)!.items.flatMap((i) => (i.kind === 'approval' || i.kind === 'clarify' || i.kind === 'secret' ? [`${i.requestId} ${i.status}`] : []))
const status = () => getChat(id)!.status
const stepOver = () => emit('tool.complete', { tool_id: 't', name: 'terminal', result: 'ok' })
const settle = () => vi.advanceTimersByTimeAsync(0)

beforeAll(() => wireChats())
beforeEach(async () => {
  vi.useFakeTimers()
  open = []
  chatModel.mockReturnValue('legacy')
  hermesSays(say)
  resume.mockResolvedValue({ session_id: 'rt', running: true })
  id = `chat-${++n}`
  await openChat(id, 'default')
  emit('message.start')
})
afterEach(async () => {
  emit('message.complete', { status: 'complete' })
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

describe('answered on another device, where the dashboard keeps the chats', () => {
  it.each(KINDS)('goes as its step ends, and the reply goes on: %s', async (kind) => {
    ask('a', kind)
    expect(status()).toBe('waiting')
    answeredElsewhere('a')
    stepOver()
    await settle()
    expect(cards()).toEqual([])
    expect(status()).toBe('working')
  })

  it('leaves the ones still waiting', async () => {
    ask('a')
    ask('b')
    ask('c', 'clarify')
    answeredElsewhere('a')
    stepOver()
    await settle()
    expect(cards()).toEqual(['b pending', 'c pending'])
    expect(status()).toBe('waiting')
  })

  it.each([['message.complete', 'idle'], ['error', 'error']])('goes as the reply ends: %s', async (type, after) => {
    ask('a')
    answeredElsewhere('a')
    emit(type, { status: 'complete', text: 'Done.' })
    await settle()
    expect(cards()).toEqual([])
    expect(status()).toBe(after)
  })

  it('is looked for in a long step only if more cards are up than the chat is known to wait on', async () => {
    ask('a')
    await checkCards(id, 1)
    expect(asked('session.events.since')).toEqual([])
    ask('b')
    answeredElsewhere('a')
    await checkCards(id, 1)
    expect(asked('session.events.since')).toEqual([{ session_id: 'rt', last_seen: Number.MAX_SAFE_INTEGER }])
    expect(cards()).toEqual(['b pending'])
    answeredElsewhere('b')
    await checkCards(id)
    expect(cards()).toEqual([])
    await checkCards(id)
    expect(asked('session.events.since')).toHaveLength(2)
  })

  it('takes neither a card asked meanwhile nor what you answered here', async () => {
    let answers = (_: unknown) => {}
    hermesSays(() => new Promise((resolve) => (answers = resolve)))
    ask('a')
    ask('b')
    const checking = checkCards(id)
    await settle()
    answerApproval(id, 'a', 'once')
    ask('c')
    answers({ open_requests: [] })
    await checking
    expect(cards()).toEqual(['a approved', 'c pending'])
    expect(status()).toBe('waiting')
  })

  it.each<[string, () => Promise<unknown>]>([
    ['it can’t be reached', () => Promise.reject(new Error('Lost connection to Hermes'))],
    ['it doesn’t say', async () => ({})],
  ])('stays when Hermes can’t tell: %s', async (_, since) => {
    hermesSays(since)
    ask('a')
    stepOver()
    await settle()
    expect(cards()).toEqual(['a pending'])
    expect(status()).toBe('waiting')
  })

  it.each(KINDS)('one still open is left as it was, half-typed answer and all: %s', async (kind) => {
    ask('a', kind)
    // A helper's in the background, say: it outlasts the reply.
    emit('message.complete', { status: 'complete', text: 'Working on it.' })
    const before = getChat(id)!.items.find((i) => 'requestId' in i)
    await settle()
    expect(asked('session.events.since')).toHaveLength(1)
    expect(getChat(id)!.items.find((i) => 'requestId' in i)).toBe(before)
    expect(status()).toBe('idle')
  })
})

it('asks a gateway nothing: it tells every page itself', async () => {
  chatModel.mockReturnValue('gateway')
  ask('a')
  stepOver()
  await checkCards(id)
  expect(asked('session.events.since')).toEqual([])
  emit('request.cancel', { id: 'a', method: 'approval', reason: 'settled' })
  expect(cards()).toEqual([])
})

describe('a card Hermes takes back', () => {
  it.each(KINDS.flatMap((kind) => ['resolved', 'settled', 'interrupted'].map((reason) => [kind, reason] as const)))('goes: %s, %s', (kind, reason) => {
    ask('a', kind)
    emit('request.cancel', { id: 'a', method: kind, reason })
    expect(cards()).toEqual([])
    expect(status()).toBe('working')
  })

  it.each([['approval', 'expired'], ['secret', 'expired'], ['clarify', 'missed']] as const)('says so only when it waited too long: %s', (kind, says) => {
    ask('a', kind)
    emit('request.cancel', { id: 'a', method: kind, reason: 'timeout' })
    expect(cards()).toEqual([`a ${says}`])
  })
})

describe('answered while this page was away', () => {
  const ASKED = [{ id: 1, role: 'user', timestamp: 1, content: 'Clear out my old downloads' }]
  const shown = () => getChat(id)!.items.flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' ? [i.text] : []))

  it.each(['legacy', 'gateway'] as const)('goes as the page gets back on, and the reply that came shows: %s', async (kind) => {
    chatModel.mockReturnValue(kind)
    history(ASKED)
    id = `chat-${++n}`
    await openChat(id, 'default')
    ask('a')
    answeredElsewhere('a')
    history([...ASKED, { id: 2, role: 'assistant', timestamp: 2, content: 'Done. They’re gone.' }])
    // The dashboard leaves out what's open when nothing is.
    resume.mockResolvedValue({ session_id: 'rt', running: false, ...(kind === 'gateway' && { open_requests: [] }) })
    reconnect()
    await vi.advanceTimersByTimeAsync(2000)
    expect(cards()).toEqual([])
    expect(shown()).toEqual(['Clear out my old downloads', 'Done. They’re gone.'])
    expect(status()).toBe('idle')
  })

  it('goes while the reply is still under way, and leaves the ones still waiting', async () => {
    ask('a')
    ask('b')
    answeredElsewhere('a')
    resume.mockResolvedValue({ session_id: 'rt', running: true, open_requests: open })
    reconnect()
    await settle()
    expect(cards()).toEqual(['b pending'])
    expect(status()).toBe('waiting')
    answeredElsewhere('b')
    resume.mockResolvedValue({ session_id: 'rt', running: true })
    reconnect()
    await settle()
    expect(cards()).toEqual([])
    expect(status()).toBe('working')
  })

  it('leaves one asked as the page got back on', async () => {
    let answers = (_: unknown) => {}
    resume.mockImplementation(() => new Promise((resolve) => (answers = resolve)))
    ask('a')
    reconnect()
    await settle()
    ask('b')
    answers({ session_id: 'rt', running: true })
    await settle()
    expect(cards()).toEqual(['b pending'])
  })
})
