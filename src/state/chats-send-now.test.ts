import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, asked, emit, events, get, reconnect, resume, rpc, submits, until } from './fake-hermes'
import type { ChatItem } from '@/features/chat/types'

// Send now on a waiting message, acknowledged as queued. On a chat begun in
// a terminal Hermes can say queued and then never save or answer the words.
// Murmur keeps them, checks the saved chat once the reply is over, and either
// confirms them or gives them back to the message box. Never both, never
// sent again. These cover the ways that can go besides the plain reply end
// (chats-next.test.ts and chats-submission.test.ts cover that one).

const { changeNext, chatGone, getChat, leaveChat, openChat, regenerate, sendNext, stop, takeBack, useChats, wireChats } = await import('./chats')
const { held } = await import('./outbox')

type Saved = { id: number; role: string; timestamp: number; content: string }
const LISBON: Saved[] = [{ id: 1, role: 'user', timestamp: 1, content: 'Plan a trip to Lisbon' }]
const ANSWER: Saved = { id: 2, role: 'assistant', timestamp: 2, content: 'Day one.' }
const NOTE: Saved = { id: 3, role: 'user', timestamp: 3, content: 'Include receipts' }

const mine = (items: ChatItem[] = []) => items.find((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user' && i.text === NOTE.content)
const ended = (status = 'complete') => emit('message.complete', {
  status, text: ANSWER.content, persisted_turn: { user_row_id: 1, final_assistant_row_id: 2 },
})
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms)

let n = 0
/** A chat with a reply under way. */
async function replying() {
  const id = `now-${n++}`
  await openChat(id, 'default')
  emit('message.start')
  emit('message.delta', { text: 'Day one' })
  return id
}

/** Ask next, then Send now on it: Hermes says queued. */
async function sendNow(id: string) {
  await sendNext(id, NOTE.content)
  await changeNext(id, getChat(id)!.items.at(-1)!.id, 'now')
  await until(() => expect(mine(getChat(id)?.items)).toMatchObject({ checkingAfter: 1, pending: false }))
  expect(held(id)).toMatchObject([{ text: NOTE.content, checking: true }])
}

/** The chat as a page opened afresh finds it (the reply still under way, unless not `running`). */
async function reopen(id: string, { running = true } = {}) {
  useChats.setState({ chats: {} })
  vi.resetModules()
  rpc.mockImplementation(async (method: string) =>
    method === 'session.resume' ? { session_id: 'rt', running } : method === 'prompt.submit' ? { status: 'streaming', user_row_id: 4 } : {},
  )
  const page = await import('./chats')
  page.wireChats()
  await page.openChat(id, 'default')
  return page
}

beforeAll(() => {
  vi.useFakeTimers()
  wireChats()
})
afterAll(() => void vi.useRealTimers())
beforeEach(() => {
  get.mockResolvedValue({ messages: LISBON })
  resume.mockResolvedValue({ session_id: 'rt', running: true })
  rpc.mockImplementation(async (method) =>
    method === 'session.steer' ? { status: 'queued' } : method === 'prompt.submit' ? { status: 'streaming', user_row_id: 4 } : answer(method),
  )
})

describe('Send now acknowledged as queued, then Stop', () => {
  it.each([true, false])('confirms the words or gives them back once, never sending them again (saved on stop: %s)', async (saved) => {
    const id = await replying()
    await sendNow(id)
    // A Stop leaves a message Hermes was holding saved, never answered. On a
    // terminal chat it isn't saved at all.
    get.mockResolvedValue({ messages: saved ? [...LISBON, ANSWER, NOTE] : [...LISBON, ANSWER] })
    await stop(id)
    ended('interrupted')
    if (saved) await until(() => expect(mine(getChat(id)?.items)).toMatchObject({ rowId: 3 }))
    else await until(() => expect(getChat(id)?.returned).toHaveLength(1))
    expect(takeBack(id)).toEqual(saved ? [] : [NOTE.content])
    expect(takeBack(id)).toEqual([])
    expect(held(id)).toEqual([])
    expect(asked('session.steer')).toHaveLength(1)
    expect(submits()).toEqual([])
    expect(getChat(id)?.items.filter((i) => i.kind === 'user' && i.text === NOTE.content)).toHaveLength(saved ? 1 : 0)
  })
})

describe('Send now acknowledged as queued, then the connection drops', () => {
  it.each([true, false])('reads the saved chat once back, the reply over meanwhile (saved: %s)', async (saved) => {
    const id = await replying()
    await sendNow(id)
    // The reply ends while the socket is down: this page never hears it.
    rpc.mockClear()
    rpc.mockImplementation(async (method: string) => (method === 'session.resume' ? { session_id: 'rt2', running: false } : {}))
    get.mockResolvedValue({ messages: saved ? [...LISBON, ANSWER, NOTE, { ...ANSWER, id: 4, timestamp: 4, content: 'Receipts kept.' }] : [...LISBON, ANSWER] })
    reconnect()
    await until(() => expect(asked('session.resume').filter((p) => p.session_id === id)).toHaveLength(1))
    if (saved) await until(() => expect(mine(getChat(id)?.items)).toMatchObject({ rowId: 3 }))
    else await until(() => expect(getChat(id)?.returned).toHaveLength(1))
    await tick(20)
    expect(getChat(id)?.returned ?? []).toHaveLength(saved ? 0 : 1)
    expect(takeBack(id)).toEqual(saved ? [] : [NOTE.content])
    expect(held(id)).toEqual([])
    expect(asked('session.steer')).toEqual([])
    expect(submits()).toEqual([])
  })

  it('keeps checking through a reconnect while the reply is still under way', async () => {
    const id = await replying()
    await sendNow(id)
    reconnect()
    await until(() => expect(asked('session.resume').length).toBeGreaterThan(0))
    await tick(20)
    expect(mine(getChat(id)?.items)).toMatchObject({ checkingAfter: 1 })
    expect(getChat(id)?.returned).toBeUndefined()
    get.mockResolvedValue({ messages: [...LISBON, ANSWER] })
    ended()
    await until(() => expect(getChat(id)?.returned).toHaveLength(1), 3000)
    expect(takeBack(id)).toEqual([NOTE.content])
    expect(asked('session.steer')).toHaveLength(1)
    expect(submits()).toEqual([])
  })
})

describe('Send now acknowledged as queued, then the page is reloaded', () => {
  it('gives the words back once on the new page when the reply it was for ends unsaved', async () => {
    const id = await replying()
    await sendNow(id)
    const page = await reopen(id)
    // Restored from the outbox, not handed to the box at load (heldBack) as well.
    expect(page.heldBack(id)).toEqual([])
    expect(mine(page.getChat(id)?.items)).toMatchObject({ checkingAfter: 1 })
    get.mockResolvedValue({ messages: [...LISBON, ANSWER] })
    ended()
    await until(() => expect(page.getChat(id)?.returned).toHaveLength(1))
    expect(page.takeBack(id)).toEqual([NOTE.content])
    expect(page.takeBack(id)).toEqual([])
    expect(held(id)).toEqual([])
    expect(submits()).toEqual([])
  })

  it('gives the words back once on a page opened after the reply ended unsaved, and not again after that', async () => {
    const id = await replying()
    await sendNow(id)
    get.mockResolvedValue({ messages: [...LISBON, ANSWER] })
    const page = await reopen(id, { running: false })
    await until(() => expect(page.getChat(id)?.returned).toHaveLength(1))
    expect(page.heldBack(id)).toEqual([])
    expect(page.takeBack(id)).toEqual([NOTE.content])
    expect(held(id)).toEqual([])
    const again = await reopen(id, { running: false })
    await tick(20)
    expect(again.getChat(id)?.returned).toBeUndefined()
    expect(again.heldBack(id)).toEqual([])
    expect(submits()).toEqual([])
  })

  it('gives the words back again on reload if the page closed before the box took them', async () => {
    const id = await replying()
    await sendNow(id)
    get.mockResolvedValue({ messages: [...LISBON, ANSWER] })
    ended()
    await until(() => expect(getChat(id)?.returned).toHaveLength(1), 3000)
    // Never shown in the box: the outbox still has them.
    expect(held(id)).toMatchObject([{ text: NOTE.content, checking: true }])
    const page = await reopen(id, { running: false })
    await until(() => expect(page.getChat(id)?.returned).toHaveLength(1))
    expect(page.takeBack(id)).toEqual([NOTE.content])
    expect(held(id)).toEqual([])
    expect(submits()).toEqual([])
  })
})

describe('Send now whose queued receipt comes after the reply ended here', () => {
  it.each([true, false])('still checks the saved chat (saved: %s)', async (saved) => {
    const id = await replying()
    await sendNext(id, NOTE.content)
    let receipt!: () => void
    rpc.mockImplementation(async (method: string) => method === 'session.steer'
      ? new Promise((resolve) => (receipt = () => resolve({ status: 'queued' })))
      : method === 'session.resume' ? { session_id: 'rt', running: true } : {})
    await changeNext(id, getChat(id)!.items.at(-1)!.id, 'now')
    await until(() => expect(receipt).toBeDefined())
    get.mockResolvedValue({ messages: saved ? [...LISBON, ANSWER, NOTE] : [...LISBON, ANSWER] })
    ended()
    receipt()
    if (saved) await until(() => expect(mine(getChat(id)?.items)).toMatchObject({ rowId: 3 }))
    else await until(() => expect(getChat(id)?.returned).toHaveLength(1), 3000)
    expect(takeBack(id)).toEqual(saved ? [] : [NOTE.content])
    expect(held(id)).toEqual([])
    expect(submits()).toEqual([])
  })
})

describe('Send now acknowledged as queued, the chat left before the reply ends', () => {
  it('keeps the words checking off screen and gives them back on return', async () => {
    const id = await replying()
    await sendNow(id)
    leaveChat(id)
    get.mockResolvedValue({ messages: [...LISBON, ANSWER] })
    ended()
    await tick(1500)
    // Not lost meanwhile: still on the chat as a message, and in the outbox.
    expect(getChat(id)?.returned).toBeUndefined()
    expect(mine(getChat(id)?.items)).toMatchObject({ checkingAfter: 1 })
    expect(held(id)).toHaveLength(1)
    await openChat(id, 'default')
    await until(() => expect(getChat(id)?.returned).toHaveLength(1))
    expect(takeBack(id)).toEqual([NOTE.content])
    expect(submits()).toEqual([])
  })
})

describe('Send now acknowledged as queued, then the chat is deleted', () => {
  it('sends nothing more and leaves nothing in the outbox', async () => {
    const id = await replying()
    await sendNow(id)
    chatGone(id, 'default')
    get.mockResolvedValue({ messages: [...LISBON, ANSWER] })
    ended()
    await tick(1500)
    expect(getChat(id)).toBeUndefined()
    expect(held(id)).toEqual([])
    expect(submits()).toEqual([])
  })
})

describe('Send now on a chat open in a second tab', () => {
  // The other tab, a second copy of the module on the same storage and socket events.
  async function secondTab(id: string) {
    const from = events.length
    vi.resetModules()
    const tab = await import('./chats')
    tab.wireChats()
    await tab.openChat(id, 'default')
    return { tab, handlers: events.slice(from) }
  }

  it('lets the tab that opened later confirm or give back the words once the first tab is gone', async () => {
    const id = await replying()
    const first = events.slice()
    await sendNow(id)
    const { tab } = await secondTab(id)
    // Restored there from the shared outbox, as on a reload.
    expect(mine(tab.getChat(id)?.items)).toMatchObject({ checkingAfter: 1 })
    // The first tab closes.
    useChats.setState({ chats: {} })
    for (const fn of first) events.splice(events.indexOf(fn), 1)
    try {
      get.mockResolvedValue({ messages: [...LISBON, ANSWER] })
      ended()
      await until(() => expect(tab.getChat(id)?.returned).toHaveLength(1))
      expect(tab.takeBack(id)).toEqual([NOTE.content])
      expect(held(id)).toEqual([])
      expect(asked('session.steer')).toHaveLength(1)
      expect(submits()).toEqual([])
    } finally {
      events.unshift(...first)
    }
  })

  // A tab that was already open when the other one picked Send now learns of the words only when it
  // reloads or reconnects: until then they wait, safe, in what both tabs keep.
  it.todo('gives the words back in the tab still open after the sending tab closed')
})

describe('Send now picked while Stop is still settling', () => {
  // Send now during a Stop goes as a message of its own once the reply ends. Its receipt can be lost
  // like any other, and the chat is read before Try again asks a second time.
  it('checks the saved chat before Try again sends it a second time', async () => {
    const id = await replying()
    await sendNext(id, NOTE.content)
    await stop(id)
    rpc.mockImplementation(async (method: string) => {
      if (method === 'prompt.submit') throw new Error('Lost connection to Hermes')
      return method === 'session.resume' ? { session_id: 'rt', running: true } : {}
    })
    await changeNext(id, getChat(id)!.items.at(-1)!.id, 'now')
    ended('interrupted')
    await until(() => expect(getChat(id)?.status).toBe('error'))
    expect(submits()).toHaveLength(1)
    // Hermes had it after all.
    get.mockResolvedValue({ messages: [...LISBON, ANSWER, NOTE, { ...ANSWER, id: 4, timestamp: 4, content: 'Receipts kept.' }] })
    rpc.mockImplementation(async (method: string) => method === 'prompt.submit' ? { status: 'streaming', user_row_id: 5 } : {})
    await regenerate(id)
    await tick(20)
    expect(submits()).toHaveLength(1)
    expect(mine(getChat(id)?.items)).toMatchObject({ rowId: 3 })
  })
})
