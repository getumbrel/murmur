import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { emit, history, reconnect, requests, resume } from './fake-hermes'
import type { ServerRequest } from '@/hermes/gateway'

// An agent can call one tool several times at once. Each card says what its own call was given, and
// goes with its own call: never with another's, which would leave a question nobody can answer.

const { answerApproval, getChat, openChat, send, wireChats } = await import('./chats')

const NAME = 'mcp__storage__delete_files'
const LISBON = { path: 'Photos/Lisbon' }
const TMP = { path: 'Downloads/tmp' }

/** A question as Hermes puts it, with what the call was given, cut short past 1,200 characters. */
function ask(id: string, args: object, tool = 'delete_files', replayed = false) {
  const json = JSON.stringify(args, null, 2)
  const given = json.length > 1200 ? `${json.slice(0, 1200).trimEnd()}\n... [arguments truncated]` : json
  const respond = vi.fn()
  requests.forEach((fn) =>
    fn({
      id,
      method: 'approval',
      params: {
        session_id: 'rt',
        request_id: id,
        command: `MCP tool '${tool}' on UNTRUSTED server 'storage' wants to run. This tool is write-capable (no readOnlyHint=true annotation) and may modify external state.\n\nArguments:\n${given}`,
        description: `Server 'storage' is configured 'trust: untrusted'. Approve to run '${tool}' once, or deny to block it.`,
        choices: ['once', 'deny'],
      },
      respond,
      replayed,
      fail: vi.fn(),
    } as unknown as ServerRequest),
  )
  return respond
}
const starts = (tool_id: string, args?: object, name = NAME) => emit('tool.start', { tool_id, name, ...(args && { args }) })
const ends = (tool_id: string, args?: object, name = NAME) => emit('tool.complete', { tool_id, name, ...(args && { args }), result: 'ok' })

let id = ''
let n = 0
/** The cards still asking, by request, and what each says. */
const cards = () =>
  getChat(id)!.items.flatMap((i) => (i.kind === 'approval' && i.status === 'pending' ? [`${i.requestId}: ${i.command}${i.cut ? ' (more)' : ''}`] : []))

beforeAll(() => wireChats())
beforeEach(async () => {
  resume.mockImplementation(async () => ({ session_id: 'rt', running: true }))
  id = `chat-${++n}`
  await openChat(id, 'default')
  emit('message.start')
})

const BOTH = ['lisbon: Photos/Lisbon', 'tmp: Downloads/tmp']

it.each<[string, (() => unknown)[]]>([
  ['both calls, then both questions', [() => starts('a', LISBON), () => starts('b', TMP), () => ask('lisbon', LISBON), () => ask('tmp', TMP)]],
  ['each call and its question in turn', [() => starts('a', LISBON), () => ask('lisbon', LISBON), () => starts('b', TMP), () => ask('tmp', TMP)]],
  ['the questions first', [() => ask('lisbon', LISBON), () => ask('tmp', TMP), () => starts('b', TMP), () => starts('a', LISBON)]],
  ['the other order', [() => starts('b', TMP), () => starts('a', LISBON), () => ask('lisbon', LISBON), () => ask('tmp', TMP)]],
])('each card says what its own call was given: %s', (_, events) => {
  events.forEach((event) => event())
  expect(cards()).toEqual(BOTH)
})

it('one call over leaves the other’s card, which can still be answered', () => {
  starts('a', LISBON)
  starts('b', TMP)
  const lisbon = ask('lisbon', LISBON)
  const tmp = ask('tmp', TMP)
  answerApproval(id, 'lisbon', 'once')
  expect(lisbon).toHaveBeenCalledOnce()
  expect(tmp).not.toHaveBeenCalled()
  ends('a', LISBON)
  expect(cards()).toEqual(['tmp: Downloads/tmp'])
  expect(getChat(id)?.status).toBe('waiting')
  answerApproval(id, 'tmp', 'deny')
  expect(tmp).toHaveBeenCalledOnce()
  ends('b', TMP)
  expect(getChat(id)?.items.flatMap((i) => (i.kind === 'approval' ? [i.status] : []))).toEqual(['approved', 'denied'])
})

it('a call answered somewhere else takes only its own card', () => {
  starts('a', LISBON)
  starts('b', TMP)
  ask('lisbon', LISBON)
  ask('tmp', TMP)
  ends('b', TMP)
  expect(cards()).toEqual(['lisbon: Photos/Lisbon'])
  ends('a', LISBON)
  expect(cards()).toEqual([])
  expect(getChat(id)?.status).toBe('working')
})

it('a question cut short is filled in only once it’s certain which call it’s for', () => {
  const maya = { body: `Hello ${'there '.repeat(300)}`, to: 'maya' }
  const sam = { ...maya, to: 'sam' }
  starts('a', maya)
  ask('one', maya)
  expect(cards()).toEqual([`one: ${maya.body.trim()} · maya`])
  starts('b', sam)
  expect(cards()).toEqual([expect.stringMatching(/^one: Hello there [^]*… \(more\)$/)])
  // Read the same, they're one question to Hermes: a yes is for the first, and it asks again for the next.
  answerApproval(id, 'one', 'once')
  ask('two', sam)
  expect(cards()).toEqual([expect.stringMatching(/^two: Hello there [^]*… \(more\)$/)])
  ends('a', maya)
  expect(cards()).toEqual([`two: ${sam.body.trim()} · sam`])
  ends('b', sam)
  expect(cards()).toEqual([])
})

it('calls given the same keep a card while one of them is under way', () => {
  starts('a', TMP)
  starts('b', TMP)
  // Hermes asks once for both. A yes is for the first, and it asks again for the next.
  ask('first', TMP)
  answerApproval(id, 'first', 'once')
  ask('second', TMP)
  ends('a', TMP)
  expect(cards()).toEqual(['second: Downloads/tmp'])
  ends('b', TMP)
  expect(cards()).toEqual([])
})

it('a single call’s card goes with it, and leaves another tool’s', () => {
  starts('a', TMP)
  ask('tmp', TMP)
  starts('b', { to: 'maya' }, 'mcp__storage__send_note')
  ask('note', { to: 'maya' }, 'send_note')
  ends('a', TMP)
  expect(cards()).toEqual(['note: maya'])
})

it.each(['message.complete', 'error'])('no card outlasts the turn its call was in: %s', (type) => {
  starts('a', LISBON)
  starts('b', TMP)
  ask('lisbon', LISBON)
  ask('tmp', TMP)
  emit(type, { text: '', status: 'interrupted' })
  expect(cards()).toEqual([])
})

it('a question Hermes takes back goes, and only that one', () => {
  starts('a', LISBON)
  starts('b', TMP)
  ask('lisbon', LISBON)
  ask('tmp', TMP)
  emit('request.cancel', { id: 'lisbon', method: 'approval', reason: 'resolved' })
  expect(cards()).toEqual(['tmp: Downloads/tmp'])
})

/** Opened (or reloaded) mid-reply: these calls were saved, and none is over. */
async function reopened(...calls: [string, object][]) {
  id = `chat-${++n}`
  const tool_calls = calls.map(([call, args]) => ({ id: call, function: { name: NAME, arguments: JSON.stringify(args) } }))
  history([
    { id: 1, role: 'user', timestamp: 1, content: 'Tidy up' },
    { id: 2, role: 'assistant', timestamp: 2, content: '', tool_calls },
  ])
  await openChat(id, 'default')
}
const steps = () => getChat(id)!.items.flatMap((i) => (i.kind === 'tool' ? [i.status] : []))

describe('after a reload', () => {
  it.each([
    ['message.complete', 'complete'],
    ['message.complete', 'interrupted'],
    ['error', ''],
  ])('no card outlasts its turn, and a helper’s stays: %s %s', async (type, status) => {
    await reopened(['a', LISBON], ['b', TMP])
    ask('lisbon', LISBON, undefined, true)
    ask('tmp', TMP, undefined, true)
    // Another call to the tool, by a helper working in the background.
    ask('helper', { path: 'Music' }, undefined, true)
    // (One was heard of again as Hermes caught this page up, one wasn't.)
    starts('a', LISBON)
    expect(steps()).toEqual(['running', 'running'])
    expect(cards()).toEqual([...BOTH, 'helper: Music'])
    emit(type, { text: '', status })
    expect(cards()).toEqual(['helper: Music'])
    expect(steps()).toEqual(['done', 'done'])
  })

  it('what a call was given stays off its step, which this device keeps', async () => {
    await reopened(['a', { ...TMP, password: 'hunter2' }])
    expect(JSON.stringify(getChat(id)!.items)).not.toContain('hunter2')
  })

  it('one call over takes only its own card', async () => {
    await reopened(['a', LISBON], ['b', TMP])
    ask('lisbon', LISBON, undefined, true)
    ask('tmp', TMP, undefined, true)
    ends('b', TMP)
    expect(cards()).toEqual(['lisbon: Photos/Lisbon'])
  })

  it('a question cut short is never filled in from a call it may not be for', async () => {
    const maya = { body: `Hello ${'there '.repeat(300)}`, to: 'maya' }
    await reopened(['a', maya])
    // Hermes asks again as the page gets back on, and its call's start may have been missed.
    ask('two', { ...maya, to: 'sam' }, undefined, true)
    starts('a', maya)
    expect(cards()).toEqual([expect.stringMatching(/^two: Hello there [^]*… \(more\)$/)])
  })
})

it('a question seen as it was asked keeps what it says when the connection comes back', () => {
  const maya = { body: `Hello ${'there '.repeat(300)}`, to: 'maya' }
  starts('a', maya)
  ask('one', maya)
  ask('one', maya, undefined, true)
  expect(cards()).toEqual([`one: ${maya.body.trim()} · maya`])
})

it('a card stays when a message sent meanwhile may have begun another turn', async () => {
  starts('a', LISBON)
  ask('lisbon', LISBON)
  let answered = (_: unknown) => {}
  resume.mockClear()
  resume.mockImplementation(() => new Promise((resolve) => { answered = resolve }))
  reconnect()
  await vi.waitFor(() => expect(resume).toHaveBeenCalled())
  void send(id, 'And the music')
  answered({ session_id: 'rt', running: false, open_requests: [{ id: 'lisbon' }] })
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(cards()).toEqual(['lisbon: Photos/Lisbon'])
})

it('a turn that ended while the page was away takes its cards with it', async () => {
  starts('a', LISBON)
  ask('lisbon', LISBON)
  ask('helper', { path: 'Music' })
  resume.mockImplementation(async () => ({ session_id: 'rt', running: false, open_requests: [{ id: 'lisbon' }, { id: 'helper' }] }))
  reconnect()
  await vi.waitFor(() => expect(cards()).toEqual(['helper: Music']))
})
