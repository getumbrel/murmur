import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, emit, get, openSoon, reconnect, rpc, submits, wireOf } from './fake-hermes'
import type { ChatItem } from '@/features/chat/types'

// A turn sent from somewhere else (another device, Hermes's own app) into a
// chat open here. Its message never comes through this page: it's read back
// once Hermes has saved it. Hermes saves it only once the agent is ready to
// answer, which on a busy box can be long after the turn began.

const { getChat, openChat, regenerate, resend, send, undo, wireChats } = await import('./chats')

type Saved = { id: number; role: string; timestamp: number; content: string }
const BEFORE: Saved[] = [
  { id: 1, role: 'user', timestamp: 1, content: 'Plan a trip to Lisbon' },
  { id: 2, role: 'assistant', timestamp: 2, content: 'Day one: Alfama.' },
]
const ASKED: Saved = { id: 3, role: 'user', timestamp: 3, content: 'Then find a hotel' }
let saved = BEFORE

const said = (items: ChatItem[]) =>
  items.flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' || i.kind === 'next' ? [`${i.kind}: ${i.text}`] : []))

let n = 0
/** A chat open here, idle, when a turn begins elsewhere whose message Hermes hasn't saved yet. */
async function begunElsewhere() {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.'])
  emit('message.start')
  // Looked for a while, and still not saved.
  await vi.advanceTimersByTimeAsync(10_000)
  return id
}

beforeAll(() => wireChats())
beforeEach(() => {
  vi.useFakeTimers()
  saved = BEFORE
  get.mockImplementation(async () => ({ messages: saved }))
})
/** Hermes taking a message in: its row is a while coming. */
function slowToAnswer() {
  rpc.mockImplementation(async (method: string) => (method === 'prompt.submit' ? new Promise(() => {}) : answer(method)))
}
/** Hermes's answers as a reply ends: a correction comes too late, and a message's own row is a while coming. */
function replyEnding() {
  rpc.mockImplementation(async (method: string) => {
    if (method === 'session.redirect' || method === 'session.steer') return { status: 'rejected' }
    if (method === 'prompt.submit') return new Promise(() => {})
    return answer(method)
  })
}
const row = (id: string, text: string) => getChat(id)!.items.find((i) => i.kind === 'user' && i.text === text)

describe('a turn begun elsewhere, its message saved late', () => {
  it('shows the message as the reply starts, not only once it ends', async () => {
    const id = await begunElsewhere()
    expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.'])
    // Hermes saves the message before the agent's first words.
    saved = [...BEFORE, ASKED]
    get.mockClear()
    emit('message.delta', { text: 'Casa ' })
    emit('message.delta', { text: 'do Largo.' })
    await vi.waitFor(() =>
      expect(said(getChat(id)!.items)).toEqual([
        'user: Plan a trip to Lisbon',
        'assistant: Day one: Alfama.',
        'user: Then find a hotel',
        'assistant: Casa do Largo.',
      ]),
    )
    // Read once for it, not once a word.
    emit('message.delta', { text: ' Book it?' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(get).toHaveBeenCalledTimes(1)
    expect(said(getChat(id)!.items).at(-1)).toBe('assistant: Casa do Largo. Book it?')
  })

  it('brings the message in when the turn ends, even with no row named for it', async () => {
    const id = await begunElsewhere()
    saved = [...BEFORE, ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' }]
    // A reply that came whole, from a Hermes that names no saved rows.
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete' })
    await vi.waitFor(() =>
      expect(said(getChat(id)!.items)).toEqual([
        'user: Plan a trip to Lisbon',
        'assistant: Day one: Alfama.',
        'user: Then find a hotel',
        'assistant: Casa do Largo.',
      ]),
    )
  })

  it('keeps a message you send while the chat is read back once, in its place', async () => {
    const id = await begunElsewhere()
    let read!: () => void
    get.mockImplementationOnce(() => new Promise((resolve) => (read = () => resolve({ messages: saved }))))
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete', persisted_turn: { user_row_id: 3, final_assistant_row_id: 4 } })
    // Sent as the chat is read back, and saved before the read is answered.
    slowToAnswer()
    void send(id, 'Book it')
    await vi.advanceTimersByTimeAsync(10)
    saved = [...BEFORE, ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' }, { id: 5, role: 'user', timestamp: 5, content: 'Book it' }]
    read()
    await vi.waitFor(() =>
      expect(said(getChat(id)!.items)).toEqual([
        'user: Plan a trip to Lisbon',
        'assistant: Day one: Alfama.',
        'user: Then find a hotel',
        'assistant: Casa do Largo.',
        'user: Book it',
      ]),
    )
  })
})

describe('a message you send just as a reply ends', () => {
  it('is asked once the reply ends here, after it, and isn’t taken for the message that reply answered', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    rpc.mockImplementation(async (method: string) => (method === 'prompt.submit' ? { status: 'streaming' } : answer(method)))
    await send(id, 'Then find a hotel')
    emit('message.start')
    emit('message.delta', { text: 'Casa do Largo.' })
    await vi.advanceTimersByTimeAsync(1_000)
    // Hermes is done with the reply, which hasn't said so here yet: too late to steer it.
    replyEnding()
    rpc.mockClear()
    void send(id, 'Book it')
    await vi.advanceTimersByTimeAsync(10)
    expect(said(getChat(id)!.items).slice(-2)).toEqual(['assistant: Casa do Largo.', 'next: Book it'])
    expect(submits()).toEqual([])
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete', persisted_turn: { user_row_id: 3, final_assistant_row_id: 4 } })
    expect(said(getChat(id)!.items)).toEqual([
      'user: Plan a trip to Lisbon',
      'assistant: Day one: Alfama.',
      'user: Then find a hotel',
      'assistant: Casa do Largo.',
      'user: Book it',
    ])
    expect(row(id, 'Then find a hotel')).toMatchObject({ rowId: 3 })
    expect(getChat(id)!.items.find((i) => i.kind === 'assistant' && i.text === 'Casa do Largo.')).toMatchObject({ rowId: 4, streaming: false })
    expect(row(id, 'Book it')).not.toHaveProperty('rowId', 3)
    await vi.waitFor(() => expect(submits()).toEqual([expect.objectContaining({ text: 'Book it', queued: true })]))
  })

  it('isn’t taken for the message of a turn begun elsewhere, which is brought in before it', async () => {
    const id = await begunElsewhere()
    replyEnding()
    void send(id, 'Book it')
    await vi.advanceTimersByTimeAsync(10)
    saved = [...BEFORE, ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' }]
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete', persisted_turn: { user_row_id: 3, final_assistant_row_id: 4 } })
    expect(row(id, 'Book it')).not.toHaveProperty('rowId', 3)
    await vi.waitFor(() =>
      expect(said(getChat(id)!.items)).toEqual([
        'user: Plan a trip to Lisbon',
        'assistant: Day one: Alfama.',
        'user: Then find a hotel',
        'assistant: Casa do Largo.',
        'user: Book it',
      ]),
    )
  })
})

describe('a nudge Hermes answers after the reply it came during', () => {
  it('shows after that reply, which keeps its words, and is answered there', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    rpc.mockImplementation(async (method: string) =>
      method === 'prompt.submit' ? { status: 'streaming' } : method === 'session.steer' ? { status: 'queued' } : answer(method),
    )
    await send(id, 'Then find a hotel')
    emit('message.start')
    emit('message.delta', { text: 'Casa do Largo.' })
    await vi.advanceTimersByTimeAsync(1_000)
    await send(id, 'Book it')
    // The reply ends with no word of its own, and Hermes answers the nudge in a turn after it (as the gateway's are read: chat-wire).
    emit('message.complete', { status: 'complete' })
    expect(said(getChat(id)!.items).slice(-2)).toEqual(['assistant: Casa do Largo.', 'user: Book it'])
    saved = [...BEFORE, ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' }, { id: 5, role: 'user', timestamp: 5, content: 'Book it' }]
    emit('message.start')
    emit('message.delta', { text: 'Booked.' })
    await vi.advanceTimersByTimeAsync(1_000)
    emit('message.complete', { text: 'Booked.', status: 'complete', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } })
    await vi.waitFor(() =>
      expect(said(getChat(id)!.items)).toEqual([
        'user: Plan a trip to Lisbon',
        'assistant: Day one: Alfama.',
        'user: Then find a hotel',
        'assistant: Casa do Largo.',
        'user: Book it',
        'assistant: Booked.',
      ]),
    )
    expect(row(id, 'Book it')).toMatchObject({ rowId: 5 })
    expect(row(id, 'Then find a hotel')).not.toHaveProperty('rowId', 5)
    expect(submits()).toHaveLength(1)
  })
})

describe('a message sent before the reply it follows has begun', () => {
  it('is answered next, and keeps its own place and words', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    // Hermes takes the first message (its row's known at once), can't steer its reply with the second, and holds that
    // for after the reply.
    rpc.mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'session.steer') throw Object.assign(new Error('No reply to steer'), { code: 4009 })
      if (method === 'prompt.submit') return params?.text === 'Then find a hotel' ? { status: 'streaming', user_row_id: 3 } : { status: 'queued' }
      return answer(method)
    })
    await send(id, 'Then find a hotel')
    await send(id, 'Book it')
    await vi.advanceTimersByTimeAsync(200)
    emit('message.start')
    emit('message.delta', { text: 'Casa do Largo.' })
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete', persisted_turn: { user_row_id: 3, final_assistant_row_id: 4 } })
    expect(row(id, 'Then find a hotel')).toMatchObject({ rowId: 3 })
    expect(row(id, 'Book it')).not.toHaveProperty('rowId', 3)
    saved = [...BEFORE, ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' }, { id: 5, role: 'user', timestamp: 5, content: 'Book it' }]
    emit('message.start')
    emit('message.delta', { text: 'Booked.' })
    await vi.advanceTimersByTimeAsync(1_000)
    emit('message.complete', { text: 'Booked.', status: 'complete', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } })
    await vi.waitFor(() =>
      expect(said(getChat(id)!.items)).toEqual([
        'user: Plan a trip to Lisbon',
        'assistant: Day one: Alfama.',
        'user: Then find a hotel',
        'assistant: Casa do Largo.',
        'user: Book it',
        'assistant: Booked.',
      ]),
    )
    expect(row(id, 'Book it')).toMatchObject({ rowId: 5 })
  })
})

describe('a message sent while the agent is still getting ready', () => {
  it('waits for the reply under way, shown after it, and is asked once that ends', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    rpc.mockImplementation(async (method: string) => {
      if (method === 'session.redirect' || method === 'session.steer') return { status: 'rejected', delivered: false }
      if (method === 'prompt.submit') return { status: 'streaming' }
      return answer(method)
    })
    await send(id, 'Then find a hotel')
    await send(id, 'Book it')
    expect(said(getChat(id)!.items).slice(-2)).toEqual(['user: Then find a hotel', 'next: Book it'])
    emit('message.start')
    emit('message.delta', { text: 'Casa do Largo.' })
    // (The thread shows what waits after the reply, wherever it is in the list.)
    expect(said(getChat(id)!.items).slice(-2)).toEqual(expect.arrayContaining(['assistant: Casa do Largo.', 'next: Book it']))
    expect(submits()).toHaveLength(1)
    // (Hermes doesn't always name the saved rows.)
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete' })
    await vi.waitFor(() => expect(submits()).toHaveLength(2))
    expect(submits()[1]).toMatchObject({ text: 'Book it', queued: true })
    saved = [...BEFORE, ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' }]
    emit('message.start')
    emit('message.delta', { text: 'Booked.' })
    await vi.advanceTimersByTimeAsync(1_000)
    emit('message.complete', { text: 'Booked.', status: 'complete' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(said(getChat(id)!.items)).toEqual([
      'user: Plan a trip to Lisbon',
      'assistant: Day one: Alfama.',
      'user: Then find a hotel',
      'assistant: Casa do Largo.',
      'user: Book it',
      'assistant: Booked.',
    ])
  })
})

describe('a nudge when Hermes names no rows', () => {
  it('keeps the reply it came during, and shows with its own answer', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    rpc.mockImplementation(async (method: string) =>
      method === 'prompt.submit' ? { status: 'streaming' } : method === 'session.steer' ? { status: 'queued' } : answer(method),
    )
    await send(id, 'Then find a hotel')
    emit('message.start')
    emit('message.delta', { text: 'Casa do Largo.' })
    await vi.advanceTimersByTimeAsync(1_000)
    await send(id, 'Book it')
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete' })
    // Hermes answers the nudge in a turn of its own, and saves a turn as it ends: the nudge isn't saved yet.
    saved = [...BEFORE, ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' }]
    emit('message.start')
    emit('message.delta', { text: 'Booked.' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(said(getChat(id)!.items)).toEqual([
      'user: Plan a trip to Lisbon',
      'assistant: Day one: Alfama.',
      'user: Then find a hotel',
      'assistant: Casa do Largo.',
      'user: Book it',
      'assistant: Booked.',
    ])
    saved = [...saved, { id: 5, role: 'user', timestamp: 5, content: 'Book it' }, { id: 6, role: 'assistant', timestamp: 6, content: 'Booked.' }]
    emit('message.complete', { text: 'Booked.', status: 'complete' })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(said(getChat(id)!.items)).toEqual([
      'user: Plan a trip to Lisbon',
      'assistant: Day one: Alfama.',
      'user: Then find a hotel',
      'assistant: Casa do Largo.',
      'user: Book it',
      'assistant: Booked.',
    ])
  })
})

// Undo, Try again and an edit go back to your last message, and forget all that came after it.
describe('going back to your last message, sent from elsewhere', () => {
  const ANSWERED = [...BEFORE, ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' }]
  const chat = ['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.']
  const whole = [...chat, 'user: Then find a hotel', 'assistant: Casa do Largo.']
  const rewind = vi.fn(async (_chat: string, row: number) => {
    saved = saved.filter((r) => r.id < row)
    return {}
  })
  const lastHere = (id: string) => getChat(id)!.items.findLast((i) => i.kind === 'user')!.id
  const edit = (id: string) => resend(id, lastHere(id), 'Plan a trip to Porto')
  beforeEach(() => {
    rewind.mockClear()
    wireOf.mockResolvedValue({ rewind })
  })

  /** Its reply has just ended here, and what it answers is still being read. */
  async function justEnded() {
    const id = await begunElsewhere()
    let read!: (error?: Error) => void
    get.mockImplementationOnce(
      () => new Promise((resolve, reject) => (read = (error) => (error ? reject(error) : resolve({ messages: saved })))),
    )
    saved = ANSWERED
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete', persisted_turn: { user_row_id: 3, user_row_ids: [3], final_assistant_row_id: 4 } })
    expect(said(getChat(id)!.items)).toEqual([...chat, 'assistant: Casa do Largo.'])
    return { id, read }
  }

  it('waits for it to come in, right as its reply ends', async () => {
    const undone = await justEnded()
    const text = undo(undone.id)
    await vi.advanceTimersByTimeAsync(100)
    expect(rewind).not.toHaveBeenCalled()
    undone.read()
    expect(await text).toBe('Then find a hotel')
    expect(rewind.mock.calls).toEqual([['rt', 3]])
    expect(said(getChat(undone.id)!.items)).toEqual(chat)

    const again = await justEnded()
    // Once, however often it's tapped.
    const tries = [regenerate(again.id), regenerate(again.id)]
    await vi.advanceTimersByTimeAsync(100)
    expect(submits()).toEqual([])
    again.read()
    await Promise.all(tries)
    expect(submits()).toEqual([expect.objectContaining({ text: 'Then find a hotel', truncate_before_row_id: 3 })])
    expect(said(getChat(again.id)!.items)).toEqual([...chat, 'user: Then find a hotel'])
  })

  it('takes nothing back when it can’t be read, and it can once it has been', async () => {
    const { id, read } = await justEnded()
    const text = undo(id).catch(() => 'refused')
    read(new Error('Lost connection to Hermes'))
    expect(await text).toBe('refused')
    expect(rewind).not.toHaveBeenCalled()
    // It's read again a moment later.
    await vi.advanceTimersByTimeAsync(300)
    expect(said(getChat(id)!.items)).toEqual(whole)
    expect(await undo(id)).toBe('Then find a hotel')
    expect(rewind.mock.calls).toEqual([['rt', 3]])
  })

  it('leaves the one before it as it is, which an edit was still open on', async () => {
    const { id, read } = await justEnded()
    const edited = edit(id).catch((e: Error) => e)
    read()
    expect(await edited).toBeInstanceOf(Error)
    expect(submits()).toEqual([])
    expect(said(getChat(id)!.items)).toEqual(whole)
  })

  it('takes nothing back that you hadn’t seen here, just as the page gets back on', async () => {
    for (const act of [undo, regenerate, edit]) {
      const id = `chat-${n++}`
      saved = BEFORE
      await openChat(id, 'default')
      saved = ANSWERED
      reconnect()
      const done = act(id).then(() => 'went', () => 'refused')
      await vi.advanceTimersByTimeAsync(3_000)
      expect(await done).toBe('refused')
      expect(said(getChat(id)!.items)).toEqual(whole)
    }
    expect(rewind).not.toHaveBeenCalled()
    expect(submits()).toEqual([])
  })

  it('goes ahead once the page is back on, with nothing said since', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    reconnect()
    const text = undo(id)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(await text).toBe('Plan a trip to Lisbon')
    expect(rewind.mock.calls).toEqual([['rt', 1]])
    expect(getChat(id)!.items).toEqual([])
  })

  it('says it can’t while Hermes is out of reach, rather than whenever it’s back', async () => {
    for (const act of [undo, regenerate, edit]) {
      const id = `chat-${n++}`
      await openChat(id, 'default')
      openSoon.mockResolvedValueOnce(false)
      await expect(act(id)).rejects.toThrow()
      expect(said(getChat(id)!.items)).toEqual(chat)
    }
    expect(rewind).not.toHaveBeenCalled()
    expect(submits()).toEqual([])
  })
})
