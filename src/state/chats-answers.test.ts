import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, asked, emit, reconnect, requests, resume, rpc, submits, untilThere } from './fake-hermes'
import type { ServerRequest } from '@/hermes/gateway'

// What you answer can go down with the connection: you tap just as the phone wakes, on a connection that's gone.
// Hermes then still waits, and asks again once the chat is back on. The same ask gets the same answer.

const { answerApproval, answerQuestion, answerSecret, getChat, openChat, send, stop, useChats, wireChats } = await import('./chats')

type Kind = 'approval' | 'clarify' | 'secret'
const KINDS: Kind[] = ['approval', 'clarify', 'secret']
const PARAMS = {
  approval: { command: 'rm -rf old', description: 'recursive delete', choices: ['once', 'session', 'always', 'deny'] },
  clarify: { questions: [{ qid: 'q0', question: 'What time suits you?', choices: ['7:00', '8:30'] }] },
  secret: { prompt: 'Your Weather Desk key', metadata: { skill_name: 'weather-desk' } },
}
const ANSWERS = { approval: { choice: 'once' }, clarify: { answers: { q0: '7:00' } }, secret: { value: 'wd-123' } }

let id = ''
let n = 0
/** Hermes asking, or asking again as the chat gets back on: what it's told. */
function ask(kind: Kind, { again = false, ...changed }: { again?: boolean; [param: string]: unknown } = {}) {
  const respond = vi.fn(() => true)
  const params = { session_id: 'rt', request_id: 'a', ...PARAMS[kind], ...changed }
  requests.forEach((fn) => fn({ id: 'a', method: kind, params, replayed: again, respond, fail: vi.fn() } as unknown as ServerRequest))
  return respond
}
const tap = (kind: Kind) =>
  kind === 'approval' ? answerApproval(id, 'a', 'once') : kind === 'clarify' ? answerQuestion(id, 'a', { q0: '7:00' }) : answerSecret(id, 'a', 'wd-123')
const cards = () =>
  getChat(id)!.items.flatMap((i) => (i.kind === 'approval' || i.kind === 'clarify' || i.kind === 'secret' ? [`${i.requestId} ${i.status}`] : []))

beforeAll(() => wireChats())
beforeEach(async () => {
  resume.mockResolvedValue({ session_id: 'rt', running: true })
  id = `chat-${++n}`
  await openChat(id, 'default')
  emit('message.start')
})
afterEach(() => emit('message.complete', { status: 'complete' }))

describe('an answer that goes down with the connection', () => {
  it.each([
    ['approval', 'a approved'],
    ['clarify', 'a answered'],
    ['secret', 'a sent'],
  ] as const)('goes again when Hermes asks again, as often as it does: %s', (kind, card) => {
    expect(ask(kind)).not.toHaveBeenCalled()
    tap(kind)
    for (let time = 0; time < 2; time++) expect(ask(kind, { again: true }).mock.calls).toEqual([[ANSWERS[kind]]])
    expect(cards()).toEqual([card])
    expect(getChat(id)!.status).toBe('working')
  })

  it('says which routines you kept', () => {
    const jobs = ['Read the news', 'Water the plants', 'Pay rent'].map((name, i) => ({ index: i + 1, name, summary: `"${name}" (0 8 * * *, runs until you stop it): Remind me.` }))
    const several = { command: '<cronjob_manage> (schedule "Read the news")', description: 'Schedule these jobs:', approval_kind: 'schedule', kind: 'approval', jobs }
    ask('approval', several)
    answerApproval(id, 'a', 'once', undefined, undefined, [2, 0])
    expect(ask('approval', { ...several, again: true }).mock.calls).toEqual([[{ choice: 'once', include: [1, 3] }]])
  })

  it('isn’t given to an ask that has changed', () => {
    ask('approval')
    tap('approval')
    expect(ask('approval', { again: true, command: 'rm -rf everything' })).not.toHaveBeenCalled()
  })

  it.each(KINDS)('isn’t meant any more once you’ve pressed Stop: %s', (kind) => {
    ask(kind)
    tap(kind)
    void stop(id)
    expect(ask(kind, { again: true })).not.toHaveBeenCalled()
  })

  it('nor once you’ve written something else instead of answering the next one', async () => {
    ask('approval')
    tap('approval')
    requests.forEach((fn) => fn({ id: 'b', method: 'clarify', params: { session_id: 'rt', ...PARAMS.clarify }, respond: vi.fn(), fail: vi.fn() } as unknown as ServerRequest))
    const sending = send(id, 'Leave it, do this instead')
    await vi.waitFor(() => expect(rpc.mock.calls.map(([method]) => method)).toContain('session.interrupt'))
    expect(ask('approval', { again: true })).not.toHaveBeenCalled()
    emit('message.complete', { status: 'interrupted' })
    await sending
  })

  it.each<[string, () => void]>([
    ['Hermes has it', () => emit('request.cancel', { id: 'a', method: 'secret', reason: 'resolved' })],
    ['its reply is over', () => emit('message.complete', { status: 'complete', text: 'Done.' })],
  ])('isn’t held on to once %s', (_, there) => {
    ask('secret')
    tap('secret')
    expect(JSON.stringify(useChats.getState())).not.toContain('wd-123')
    there()
    expect(ask('secret', { again: true })).not.toHaveBeenCalled()
  })
})

describe('a Stop that goes down with the connection', () => {
  const stops = () => asked('session.interrupt').length
  /** Back on, with the reply still going. */
  const backOn = async () => {
    const times = asked('session.resume').length
    reconnect()
    await vi.waitFor(() => expect(asked('session.resume').length).toBeGreaterThan(times))
    await new Promise((settle) => setTimeout(settle))
  }

  it('goes again once the chat is back on, while its reply is still going', async () => {
    rpc.mockImplementation(async (method, params) => {
      // Cut off twice: with the connection you tapped on, then with the one after it.
      if (method === 'session.interrupt' && stops() < 3) throw new Error('Lost connection to Hermes')
      return answer(method, params)
    })
    await stop(id)
    await vi.waitFor(() => expect(stops()).toBe(2))
    await backOn()
    expect(stops()).toBe(3)
    await backOn()
    expect(stops()).toBe(3)
  })

  it('isn’t for a later reply', async () => {
    rpc.mockImplementation(async (method, params) => {
      if (method === 'session.interrupt') throw new Error('Lost connection to Hermes')
      return answer(method, params)
    })
    void stop(id)
    // It came to its own end first, and you've asked something else since.
    emit('message.complete', { status: 'complete', text: 'Done.' })
    emit('message.start')
    await backOn()
    expect(stops()).toBe(1)
  })

  it('doesn’t go again once Hermes has it', async () => {
    await stop(id)
    await backOn()
    expect(stops()).toBe(1)
  })
})

it('what you write instead of answering isn’t stuck behind the question, though the connection went with it', async () => {
  untilThere.mockImplementation((_hermes, sending) => sending().catch(() => sending()))
  rpc.mockImplementation(async (method, params) => {
    if (method === 'session.interrupt') {
      if (asked(method).length === 1) throw new Error('Lost connection to Hermes')
      emit('message.complete', { status: 'interrupted' })
    }
    return answer(method, params)
  })
  ask('clarify')
  await send(id, 'Never mind, I’m cooking tonight')
  expect(asked('session.interrupt')).toHaveLength(2)
  expect(submits().map((p) => p.text)).toEqual(['Never mind, I’m cooking tonight'])
})
