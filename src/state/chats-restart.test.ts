import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@/features/chat/types'
import type { GatewayEvent } from '@/hermes/gateway'

// Hermes restarting (a setting that needs it, Telegram connected, the app updated) takes its
// connection down a second or two after it's asked, and cuts off whatever reply is under way:
// Hermes 1.0 ends it with "Gateway restarting: … Send your message again once Hermes is back."
// A message sent meanwhile waits for Hermes to be back. One the restart cut off before the agent
// did anything with it is asked again in its place, once Hermes is back, as Hermes says to; a
// reply that got further says the restart stopped it.

type Saved = { id: number; role: string; timestamp: number; content: string; display_kind?: string }
let saved: Saved[] = []
const get = vi.fn(async () => ({ messages: saved }))
const rpc = vi.fn()
const events: ((ev: GatewayEvent) => void)[] = []
/** The restart under way, if any: what a send (and a message asked again) waits on. */
let back: Promise<void> = Promise.resolve()
let reopened = false
const noteRestart = vi.fn()
vi.mock('@/hermes/rest', () => ({ api: { get: () => get() }, HermesError: class extends Error {} }))
vi.mock('@/hermes/gateway', () => ({
  gateway: {
    onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn),
    onRequest: () => {},
    onModel: () => {},
    onState: () => {},
  },
  rpc: (method: string, params: Record<string, unknown>) => rpc(method, params),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: async () => {},
  whenRestarted: () => back,
}))
vi.mock('@/hermes/restarts', () => ({
  noteRestart: (hermes: string | null) => noteRestart(hermes),
  openedSince: () => reopened,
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

const RESTARTING =
  'Gateway restarting: this turn was interrupted and will not be run again. Send your message again once Hermes reconnects.'
const SHUTTING =
  'Gateway shutting down: this turn was interrupted and will not be run again. Send your message again once Hermes is back.'
const CUT = 'Hermes restarted before this reply finished.'

const said = (items: ChatItem[]) =>
  items.flatMap((i) =>
    i.kind === 'user'
      ? [`user: ${i.text}${i.pending ? ' (waiting)' : ''}`]
      : i.kind === 'assistant'
        ? [`assistant: ${i.text}`]
        : i.kind === 'notice'
          ? [`notice: ${i.text}`]
          : i.kind === 'tool'
            ? [`step: ${i.name}`]
            : [],
  )
const emit = (type: string, payload: Record<string, unknown> = {}) =>
  events.forEach((fn) => fn({ type, session_id: 'rt', payload } as unknown as GatewayEvent))
const submits = () => rpc.mock.calls.filter(([method]) => method === 'prompt.submit').map(([, params]) => params)
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
/** A restart that's under way until `over()`. */
function restarting() {
  let over!: () => void
  back = new Promise<void>((resolve) => (over = resolve))
  return () => {
    over()
    return settle()
  }
}

let n = 0
async function chat() {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  return id
}

beforeAll(() => wireChats())
beforeEach(() => {
  saved = []
  back = Promise.resolve()
  reopened = false
  noteRestart.mockClear()
  let rows = 10
  rpc.mockReset()
  rpc.mockImplementation(async (method: string) => {
    if (method === 'session.resume') return { session_id: 'rt', running: false }
    if (method === 'prompt.submit') return { status: 'streaming', submission_id: `sub-${rows++}` }
    return {}
  })
})

describe('a message sent while Hermes is restarting', () => {
  it('waits for Hermes to be back, then goes', async () => {
    const id = await chat()
    const over = restarting()
    const sending = send(id, 'Plan my week')
    await settle()
    expect(submits()).toEqual([])
    expect(said(getChat(id)!.items)).toEqual(['user: Plan my week (waiting)'])
    await over()
    await sending
    expect(submits()).toEqual([expect.objectContaining({ text: 'Plan my week' })])
  })
})

describe('a message the restart cut off before the agent did anything', () => {
  it('waits for Hermes, then is asked again in its place: one message, its reply to come', async () => {
    const id = await chat()
    await send(id, 'Plan my week')
    emit('message.start')
    emit('message.delta', { text: 'Monday: ' })
    const over = restarting()
    emit('message.complete', {
      text: 'Monday: ',
      status: 'interrupted',
      warning: SHUTTING,
      persisted_turn: { user_row_id: 7, submission_id: 'sub-10' },
    })
    // Hermes said it's restarting: its connection's about to go.
    expect(noteRestart).toHaveBeenCalledTimes(1)
    // Your message waits, as one sent while Hermes is away does. Nothing says it stopped.
    expect(said(getChat(id)!.items)).toEqual(['user: Plan my week (waiting)', 'assistant: Monday:'])
    expect(submits()).toHaveLength(1)

    await over()
    expect(submits()).toEqual([
      expect.not.objectContaining({ truncate_before_row_id: expect.anything() }),
      expect.objectContaining({ text: 'Plan my week', truncate_before_row_id: 7, confirm_truncate: true }),
    ])
    expect(said(getChat(id)!.items)).toEqual(['user: Plan my week'])
    expect(getChat(id)!.status).toBe('thinking')
    // The bubble stays put: the one asked again is the one you sent.
    const mine = getChat(id)!.items[0]
    expect(mine.kind === 'user' && mine.was).toBeTruthy()
  })

  it('is asked again once only: cut off again, it says the restart stopped it', async () => {
    const id = await chat()
    await send(id, 'Plan my week')
    emit('message.start')
    let over = restarting()
    emit('message.complete', { text: '', status: 'interrupted', warning: SHUTTING, persisted_turn: { user_row_id: 7, submission_id: 'sub-10' } })
    await over()
    expect(submits()).toHaveLength(2)
    emit('message.start')
    over = restarting()
    emit('message.complete', { text: '', status: 'interrupted', warning: SHUTTING, persisted_turn: { user_row_id: 9, submission_id: 'sub-11' } })
    await over()
    expect(submits()).toHaveLength(2)
    expect(said(getChat(id)!.items)).toEqual(['user: Plan my week', `notice: ${CUT}`])
  })

  it('found by Hermes’s own rows when the turn’s end didn’t name it', async () => {
    const id = await chat()
    await send(id, 'Plan my week')
    emit('message.start')
    const over = restarting()
    emit('message.complete', { text: '', status: 'interrupted', warning: RESTARTING })
    saved = [
      { id: 3, role: 'user', timestamp: 1, content: 'Hi' },
      { id: 4, role: 'assistant', timestamp: 2, content: 'Hello!' },
      { id: 5, role: 'user', timestamp: 3, content: 'Plan my week' },
      { id: 6, role: 'assistant', timestamp: 4, content: RESTARTING, display_kind: 'failed_turn' },
    ]
    await over()
    expect(submits().at(-1)).toEqual(expect.objectContaining({ text: 'Plan my week', truncate_before_row_id: 5 }))
  })

  it('never asks again in the wrong place: not found as sent, it says the restart stopped it', async () => {
    const id = await chat()
    await send(id, 'Plan my week')
    emit('message.start')
    const over = restarting()
    emit('message.complete', { text: '', status: 'interrupted', warning: RESTARTING })
    // (Hermes never saved it: its newest of yours is an earlier message, which must stay.)
    saved = [
      { id: 3, role: 'user', timestamp: 1, content: 'Hi' },
      { id: 4, role: 'assistant', timestamp: 2, content: 'Hello!' },
    ]
    await over()
    expect(submits()).toHaveLength(1)
    expect(said(getChat(id)!.items)).toEqual(['user: Plan my week', `notice: ${CUT}`])
  })

  it('heard only after Hermes is back, it’s asked again at once, and nothing says Hermes is restarting', async () => {
    const id = await chat()
    await send(id, 'Plan my week')
    emit('message.start')
    reopened = true
    emit('message.complete', { text: '', status: 'interrupted', warning: SHUTTING, persisted_turn: { user_row_id: 7, submission_id: 'sub-10' } })
    await settle()
    expect(noteRestart).not.toHaveBeenCalled()
    expect(submits().at(-1)).toEqual(expect.objectContaining({ text: 'Plan my week', truncate_before_row_id: 7 }))
  })

  it('with something said since, it isn’t asked again: the notice sits after it, before what came next', async () => {
    const id = await chat()
    await send(id, 'Plan my week')
    emit('message.start')
    const over = restarting()
    emit('message.complete', { text: '', status: 'interrupted', warning: SHUTTING, persisted_turn: { user_row_id: 7 } })
    const later = send(id, 'Actually, just Monday')
    await over()
    await later
    expect(submits().map((s) => s?.text)).toEqual(['Plan my week', 'Actually, just Monday'])
    expect(said(getChat(id)!.items)).toEqual(['user: Plan my week', `notice: ${CUT}`, 'user: Actually, just Monday'])
  })
})

describe('a reply the restart cut off after the agent did something', () => {
  it('says the restart stopped it, and isn’t asked again: a step might run twice', async () => {
    const id = await chat()
    await send(id, 'Book the table for eight')
    emit('message.start')
    emit('tool.start', { tool_id: 't1', name: 'web_search', args: { query: 'Tasca do Chico' } })
    emit('tool.complete', { tool_id: 't1', name: 'web_search', result: {} })
    emit('message.complete', {
      text: '',
      status: 'interrupted',
      warning: RESTARTING,
      persisted_turn: { user_row_id: 7 },
    })
    await settle()
    expect(submits()).toHaveLength(1)
    expect(said(getChat(id)!.items)).toEqual(['user: Book the table for eight', 'step: web_search', `notice: ${CUT}`])
  })
})

describe('a reply stopped another way', () => {
  it('is Stopped, as ever', async () => {
    const id = await chat()
    await send(id, 'Plan my week')
    emit('message.start')
    emit('message.complete', { text: '', status: 'interrupted' })
    await settle()
    expect(noteRestart).not.toHaveBeenCalled()
    expect(said(getChat(id)!.items)).toEqual(['user: Plan my week', 'notice: Stopped'])
  })
})

describe('a chat opened after a restart cut its reply off', () => {
  it('says the restart stopped it, in place of Hermes’s note', async () => {
    saved = [
      { id: 5, role: 'user', timestamp: 3, content: 'Plan my week' },
      { id: 6, role: 'assistant', timestamp: 4, content: SHUTTING, display_kind: 'failed_turn' },
    ]
    const id = await chat()
    expect(said(getChat(id)!.items)).toEqual(['user: Plan my week', `notice: ${CUT}`])
  })
})
