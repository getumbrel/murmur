import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, asked, emit, get, resume, rpc, states, submits, until } from './fake-hermes'
import type { ChatItem } from '@/features/chat/types'
import { spokenIds } from '@/features/talk/spoken'
import { gatewayWire } from '@shared/chat-wire.ts'

// Messages sent while a reply is under way. One sent as usual (or /steer)
// steers that reply, or changes its course while the agent is only thinking,
// with no step for a nudge to ride in on. One for after it (Ask next, /queue) waits at the end of
// the chat, which the reply carries on past, and is asked once the reply is
// done; a reply stopped or failed gives its words back.

const { changeCourse, changeNext, getChat, heldBack, leaveChat, openChat, readUnread, regenerate, send, sendNext, stop, takeBack, useChats, wireChats } = await import('./chats')
const { held } = await import('./outbox')

type Saved = { id: number; role: string; timestamp: number; content: string }
const LISBON: Saved[] = [{ id: 1, role: 'user', timestamp: 1, content: 'Plan a trip to Lisbon' }]

const said = (items: ChatItem[]) =>
  items.flatMap((i) =>
    i.kind === 'user' || i.kind === 'assistant' || i.kind === 'next' ? [`${i.kind}: ${i.text}`] : i.kind === 'notice' ? [`notice: ${i.text}`] : [],
  )

let n = 0
/** A chat with a reply under way. */
async function replying() {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  emit('message.start')
  emit('message.delta', { text: 'Day one: ' })
  return id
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
    method === 'session.steer' ? { status: 'queued' } : method === 'prompt.submit' ? { status: 'streaming', user_row_id: 2 } : answer(method),
  )
})

describe('a message for after the reply', () => {
  it('waits in Murmur while the reply carries on past it: nothing reaches Hermes, nothing steers', async () => {
    const id = await replying()
    await sendNext(id, 'Then find a hotel')
    emit('message.delta', { text: 'Alfama.' })
    expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.', 'next: Then find a hotel'])
    expect(getChat(id)!.status).toBe('working')
    expect([...submits(), ...asked('session.steer')]).toEqual([])
    // Kept meanwhile, for a page closed before the reply ends to give it back; not while it's here.
    expect(held(id)).toEqual([expect.objectContaining({ text: 'Then find a hotel' })])
    expect(heldBack(id)).toEqual([])
  })

  it('is asked once the reply is done, as the message it was', async () => {
    const id = await replying()
    await sendNext(id, 'Then find a hotel')
    const waiting = getChat(id)!.items.at(-1)!
    emit('message.complete', { text: 'Day one: Alfama.', status: 'complete', persisted_turn: { user_row_id: 1 } })
    // The same message where it waited, now asked: the chat is thinking about it.
    expect(getChat(id)!.items.at(-1)).toMatchObject({ kind: 'user', id: waiting.id, text: 'Then find a hotel' })
    expect(getChat(id)!.status).toBe('thinking')
    // Queued, in case Hermes is still wrapping the last reply up.
    await until(() => expect(submits()).toEqual([expect.objectContaining({ text: 'Then find a hotel', queued: true })]))
    await until(() => expect(getChat(id)!.items.at(-1)).toMatchObject({ rowId: 2 }))
    expect(held(id)).toEqual([])

    // Its reply is this page's own, not one begun elsewhere (nothing read back).
    get.mockClear()
    emit('message.start')
    emit('message.delta', { text: 'Casa do Largo.' })
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete', persisted_turn: { user_row_id: 2 } })
    expect(get).not.toHaveBeenCalled()
    expect(said(getChat(id)!.items)).toEqual([
      'user: Plan a trip to Lisbon',
      'assistant: Day one: Alfama.',
      'user: Then find a hotel',
      'assistant: Casa do Largo.',
    ])
    expect(getChat(id)!.status).toBe('idle')
  })

  it('goes one at a time: a second waits on the first one’s reply', async () => {
    const id = await replying()
    await sendNext(id, 'Then find a hotel')
    await sendNext(id, 'And a dinner spot')
    emit('message.complete', { text: 'Day one: Alfama.', status: 'complete' })
    expect(said(getChat(id)!.items).slice(-2)).toEqual(['user: Then find a hotel', 'next: And a dinner spot'])
    await until(() => expect(submits()).toHaveLength(1))

    emit('message.start')
    emit('message.delta', { text: 'Casa do Largo.' })
    expect(said(getChat(id)!.items).slice(-3)).toEqual(['user: Then find a hotel', 'next: And a dinner spot', 'assistant: Casa do Largo.'])
    emit('message.complete', { text: 'Casa do Largo.', status: 'complete' })
    expect(said(getChat(id)!.items).slice(-1)).toEqual(['user: And a dinner spot'])
    await until(() => expect(submits().map((p) => p?.text)).toEqual(['Then find a hotel', 'And a dinner spot']))
  })

  it('comes back to the message box when the reply is stopped, never having reached Hermes', async () => {
    const id = await replying()
    await sendNext(id, 'Then find a hotel')
    await sendNext(id, 'And a dinner spot')
    emit('message.complete', { text: '', status: 'interrupted' })
    expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one:', 'notice: Stopped'])
    expect(submits()).toEqual([])
    // Back once, by the screen; the outbox doesn't give it back a second time.
    expect(heldBack(id)).toEqual([])
    expect(takeBack(id)).toEqual(['Then find a hotel', 'And a dinner spot'])
    expect(takeBack(id)).toEqual([])
    expect(held(id)).toEqual([])
  })

  it('comes back to the message box when the reply fails', async () => {
    const id = await replying()
    await sendNext(id, 'Then find a hotel')
    emit('message.complete', { status: 'error', error: 'The model is overloaded' })
    expect(getChat(id)!.items.some((i) => i.kind === 'next')).toBe(false)
    expect(getChat(id)!.status).toBe('error')
    expect(takeBack(id)).toEqual(['Then find a hotel'])
    expect(submits()).toEqual([])
  })

  it('is just a message when nothing’s under way', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    emit('message.complete', { text: 'Done', status: 'complete' })
    await sendNext(id, 'Then find a hotel')
    expect(submits()).toEqual([expect.not.objectContaining({ queued: true })])
    expect(getChat(id)!.items.at(-1)).toMatchObject({ kind: 'user', text: 'Then find a hotel' })
  })

  it('waits for the reply again in a page opened while it’s still under way', async () => {
    const id = await replying()
    await sendNext(id, 'Then find a hotel')
    // The page closes, and a new one opens the chat.
    const page = await reopen(id)
    expect(said(page.getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'next: Then find a hotel'])
    expect(page.heldBack(id)).toEqual([])
    emit('message.complete', { text: 'Day one: Alfama.', status: 'complete' })
    await until(() => expect(submits()).toEqual([expect.objectContaining({ text: 'Then find a hotel', queued: true })]))
  })

  it('comes back to the message box in a page opened once the reply is over', async () => {
    const id = await replying()
    await sendNext(id, 'Then find a hotel')
    const page = await reopen(id, { running: false })
    expect(page.getChat(id)!.items.some((i) => i.kind === 'next')).toBe(false)
    expect(page.heldBack(id)).toEqual([])
    expect(page.takeBack(id)).toEqual(['Then find a hotel'])
    expect(submits()).toEqual([])
  })

  it('says so when Hermes doesn’t take it, to be tried again', async () => {
    const id = await replying()
    await sendNext(id, 'Then find a hotel')
    rpc.mockImplementation(async (method: string) => {
      if (method === 'prompt.submit') throw new Error('socket closed')
      return {}
    })
    emit('message.complete', { text: 'Day one: Alfama.', status: 'complete' })
    await until(() => expect(getChat(id)!.status).toBe('error'))
    expect(getChat(id)!.items.at(-2)).toMatchObject({ kind: 'user', text: 'Then find a hotel' })
    expect(getChat(id)!.items.at(-1)).toMatchObject({ kind: 'error', retryable: true })
  })
})

describe('a message sent mid-reply', () => {
  const mine = (id: string) => getChat(id)!.items.find((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user' && i.text === 'Keep it cheap')!

  it.each([true, false])('keeps new words through Stop, then asks once as a fresh message (spoken: %s)', async (spoken) => {
    const id = await replying()
    await sendNext(id, 'The old plan')
    await stop(id)
    const voice = spoken ? { interrupted: true, context: 'Lisbon' } : undefined
    const sending = send(id, 'Keep it cheap', [], { voice })
    await vi.advanceTimersByTimeAsync(0)
    expect(asked('session.steer')).toEqual([])
    expect(submits()).toEqual([])
    expect(held(id).map((m) => m.text)).toContain('Keep it cheap')
    emit('message.delta', { text: 'Alfama.' })
    emit('message.complete', { status: 'interrupted' })
    await sending
    expect(submits()).toEqual([expect.objectContaining({ text: 'Keep it cheap' })])
    if (spoken) expect(submits()[0]).toMatchObject({ voice_turn: true, surface: 'voice-live', interrupted: true, voice_context: 'Lisbon' })
    else expect(submits()[0]).not.toHaveProperty('voice_turn')
    expect(takeBack(id)).toEqual(['The old plan'])
    expect(held(id)).toEqual([])
    expect(said(getChat(id)!.items).slice(-3)).toEqual(['assistant: Day one: Alfama.', 'notice: Stopped', 'user: Keep it cheap'])
    expect(mine(id)).not.toHaveProperty('steered')
  })

  it('gives back the words of one stopped before the agent had begun on it, and of what followed it till then', async () => {
    resume.mockResolvedValue({ session_id: 'rt', running: false })
    rpc.mockImplementation(async (method) =>
      method === 'prompt.submit' ? { status: 'queued', submission_id: 'mine' }
      : method === 'session.redirect' ? { status: 'rejected' }
      : method === 'session.steer' ? { status: 'queued' }
      : answer(method))
    const id = `chat-${n++}`
    await openChat(id, 'default')
    await send(id, 'Keep it cheap')
    emit('message.start')
    await send(id, 'And by the sea')
    await sendNext(id, 'Then find a hotel')
    await stop(id)
    const since = send(id, 'Or somewhere else')
    emit('message.complete', { status: 'interrupted', text: 'Stopped before this turn started. Your message was not processed.' })
    expect(takeBack(id)).toEqual(['Keep it cheap', 'And by the sea', 'Then find a hotel'])
    expect(getChat(id)!.status).toBe('idle')
    // What's written since Stop is asked by itself.
    await since
    expect(submits().map((p) => p.text)).toEqual(['Keep it cheap', 'Or somewhere else'])
    expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'user: Or somewhere else'])
  })

  it('gives back the words no step took in when the reply is stopped, and leaves the others where they are', async () => {
    const id = await replying()
    await send(id, 'Keep it cheap')
    emit('tool.start', { tool_id: 't1', name: 'web_search', args: { query: 'Lisbon' } })
    emit('tool.complete', { tool_id: 't1', name: 'web_search', result: {} })
    emit('tool.start', { tool_id: 't2', name: 'web_search', args: { query: 'Hotels' } })
    await send(id, 'And by the sea')
    await stop(id)
    emit('message.complete', { status: 'interrupted', text: '', persisted_turn: { user_row_id: 1, user_row_ids: [1, 3] } })
    expect(takeBack(id)).toEqual(['And by the sea'])
    expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one:', 'user: Keep it cheap', 'notice: Stopped'])
  })

  it('is stopped as it begins when Stop was pressed before that, with nothing at Hermes to stop yet', async () => {
    resume.mockResolvedValue({ session_id: 'rt', running: false })
    const id = `chat-${n++}`
    await openChat(id, 'default')
    rpc.mockClear()
    await send(id, 'Keep it cheap')
    await stop(id)
    expect(asked('session.interrupt')).toHaveLength(1)
    emit('message.start')
    await until(() => expect(asked('session.interrupt')).toHaveLength(2))
    emit('message.complete', { status: 'interrupted', text: '' })
    // And only that one.
    await send(id, 'By the sea')
    emit('message.start')
    await vi.advanceTimersByTimeAsync(0)
    expect(asked('session.interrupt')).toHaveLength(2)
  })

  it('stays in the chat, stopped, when it was said on a call', async () => {
    resume.mockResolvedValue({ session_id: 'rt', running: false })
    rpc.mockImplementation(async (method) => (method === 'prompt.submit' ? { status: 'queued', submission_id: 'mine' } : answer(method)))
    const id = `chat-${n++}`
    await openChat(id, 'default')
    // (The call goes on once it sees its message there, with nothing under way.)
    spokenIds.add('talk-1')
    await send(id, 'Keep it cheap', [], { itemId: 'talk-1', voice: {} })
    emit('message.start')
    await stop(id)
    emit('message.complete', { status: 'interrupted', text: 'Stopped before this turn started. Your message was not processed.' })
    expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'user: Keep it cheap', 'notice: Stopped'])
    expect(takeBack(id)).toEqual([])
    expect(getChat(id)!.status).toBe('idle')
  })

  it('waits for an idle snapshot if the connection lost the end of Stop', async () => {
    const id = await replying()
    let idle!: () => void
    rpc.mockImplementation(async (method) => {
      if (method === 'session.interrupt') throw new Error('Lost connection to Hermes')
      if (method === 'session.resume') return new Promise((resolve) => (idle = () => resolve({ session_id: 'rt', running: false })))
      return { status: 'streaming' }
    })
    await stop(id)
    const sending = send(id, 'Keep it cheap')
    await until(() => expect(idle).toBeDefined())
    expect(submits()).toEqual([])
    idle()
    await sending
    expect(submits()).toEqual([expect.objectContaining({ text: 'Keep it cheap' })])
    expect(getChat(id)?.status).toBe('thinking')
  })

  it('steers the reply, which stays the answer to the message that started it', async () => {
    const id = await replying()
    await send(id, 'Keep it cheap')
    expect(asked('session.steer')).toEqual([expect.objectContaining({ text: 'Keep it cheap' })])
    emit('message.complete', { text: 'Day one: Alfama.', status: 'complete', persisted_turn: { user_row_id: 1, final_assistant_row_id: 2 } })
    expect(getChat(id)!.items.find((i) => i.kind === 'user' && i.text === 'Plan a trip to Lisbon')).toMatchObject({ rowId: 1 })
    expect(mine(id)).toMatchObject({ steered: true })
    expect(mine(id)).not.toHaveProperty('rowId')
  })

  it('waits at the end while the reply carries on, in one piece, until the agent’s next step takes it in', async () => {
    const id = await replying()
    let taken = () => {}
    rpc.mockImplementation(async (method: string) =>
      method === 'session.steer' ? new Promise((done) => (taken = () => done({ status: 'queued' }))) : {},
    )
    // From the moment it's sent, before Hermes has it.
    const sending = send(id, 'Keep it cheap')
    emit('message.delta', { text: 'Alfama.' })
    expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.', 'user: Keep it cheap'])
    await until(() => expect(asked('session.steer')).not.toEqual([]))
    taken()
    await sending
    expect(mine(id)).toMatchObject({ steering: true })
    // Hermes hands it to the agent with what its next step found: what follows answers it.
    emit('tool.start', { tool_id: 't1', name: 'web_search', args: { query: 'hotels in Alfama' } })
    expect(getChat(id)!.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'user', 'tool'])
    emit('tool.complete', { tool_id: 't1', name: 'web_search', result: {} })
    emit('message.delta', { text: 'Pensão Amor, €60 a night.' })
    expect(getChat(id)!.items.map((i) => i.kind)).toEqual(['user', 'assistant', 'tool', 'user', 'assistant'])
    expect(said(getChat(id)!.items).at(-1)).toBe('assistant: Pensão Amor, €60 a night.')
    expect(mine(id)).not.toHaveProperty('steering')
  })

  it('is the same message when Hermes answers it afterwards, as a turn of its own', async () => {
    const id = await replying()
    await send(id, 'Keep it cheap')
    const { id: sent, at } = mine(id)
    emit('message.delta', { text: 'Alfama.' })
    emit('message.complete', { text: 'Day one: Alfama.', status: 'complete', persisted_turn: { user_row_id: 1, final_assistant_row_id: 2 } })
    // No step in the reply took it in, so Hermes asks it next by itself.
    get.mockImplementation(async () => ({
      messages: [
        ...LISBON,
        { id: 2, role: 'assistant', timestamp: 2, content: 'Day one: Alfama.' },
        { id: 3, role: 'user', timestamp: 3, content: 'Keep it cheap' },
      ],
    }))
    emit('message.start')
    await until(() => expect(mine(id)).toMatchObject({ id: sent, rowId: 3, at }))
    expect(said(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.', 'user: Keep it cheap'])
    // It started that turn: its answer is its own.
    expect(mine(id)).not.toHaveProperty('steered')
  })

  it('goes as a message of its own when the reply can’t take it', async () => {
    const id = await replying()
    rpc.mockImplementation(async (method: string) => {
      if (method === 'session.steer') throw Object.assign(new Error('not running'), { code: 4009 })
      return method === 'prompt.submit' ? { status: 'streaming', user_row_id: 2 } : {}
    })
    await send(id, 'Keep it cheap')
    expect(submits()).toEqual([expect.objectContaining({ text: 'Keep it cheap' })])
    expect(mine(id)).not.toHaveProperty('steered')
    expect(mine(id)).not.toHaveProperty('steering')
  })

  it.each(['send', 'now', 'edit'])('asks once when a last-second correction misses the reply (%s)', async (action) => {
    const id = await replying()
    const text = 'Keep it cheap'
    const wire = gatewayWire(async (method) => (method === 'session.info'
      ? { revision: 1, execution_generation: 7 }
      : { status: 'rejected', execution_generation: 7, text, authority_epoch: 1 }) as never)
    rpc.mockImplementation(async (method, params) => method === 'session.steer'
      ? wire.call(method, params)
      : { status: 'queued', submission_id: 'second' })
    if (action === 'send') void send(id, text)
    else {
      await sendNext(id, text)
      const picked = await changeNext(id, getChat(id)!.items.at(-1)!.id, action === 'now' ? 'now' : 'edit')
      if (action === 'edit') void send(id, picked!)
    }
    await until(() => expect(asked('session.steer')).not.toEqual([]))
    expect(submits()).toEqual([])
    const payload = {
      status: 'complete', text: 'Day one.',
      persisted_turn: { complete: true, user_row_id: 1, user_row_ids: [1], final_assistant_row_id: 2 },
    }
    wire.event({ type: 'message.complete', session_id: 'rt', execution_generation: 7, payload })
    emit('message.complete', payload)
    await until(() => expect(submits()).toEqual([expect.objectContaining({ text })]))
    emit('message.start')
    emit('message.complete', { text: 'Walk.', persisted_turn: { user_row_id: 3, final_assistant_row_id: 4, submission_id: 'second' } })
    expect(said(getChat(id)!.items).slice(-3)).toEqual(['assistant: Day one.', 'user: Keep it cheap', 'assistant: Walk.'])
    expect(held(id)).toEqual([])
    expect(takeBack(id)).toEqual([])
  })

  it('checks the saved correction before Try again can send it a second time', async () => {
    const id = await replying()
    rpc.mockClear()
    rpc.mockImplementation(async (method) => {
      if (method === 'session.steer') throw new Error('Timed out')
      return method === 'session.resume' ? { session_id: 'rt', running: true } : {}
    })
    await send(id, 'Keep it cheap')
    await until(() => expect(asked('session.resume')).not.toEqual([]))
    emit('error', { message: 'The reply failed' })
    get.mockResolvedValue({ messages: [...LISBON, { id: 2, role: 'user', timestamp: 2, content: 'Keep it cheap' }] })
    await regenerate(id)
    expect(submits()).toEqual([])
    expect(mine(id)).toMatchObject({ rowId: 2 })
    expect(held(id)).toEqual([])
  })

  it.each(['send', 'now', 'change'].flatMap((action) => [true, false].map((saved) => ({ action, saved }))))(
    'checks a lost acknowledgement after $action without sending again (saved: $saved)',
    async ({ action, saved }) => {
      const id = await replying()
      rpc.mockClear()
      rpc.mockImplementation(async (method) => {
        if (method === 'session.steer' || method === 'session.redirect') throw new Error('Lost connection to Hermes')
        return method === 'session.resume' ? { session_id: 'rt', running: true } : {}
      })
      // Even if the words are the same as an earlier question.
      const text = LISBON[0].content
      if (action === 'now') {
        await sendNext(id, text)
        changeNext(id, getChat(id)!.items.at(-1)!.id, 'now')
      } else if (action === 'change') expect(changeCourse(id, text)).toBe(true)
      else await send(id, text)
      await until(() => expect(asked('session.resume')).not.toEqual([]))
      expect(asked(action === 'change' ? 'session.redirect' : 'session.steer')).toHaveLength(1)
      expect(submits()).toEqual([])
      expect(held(id)).toMatchObject([{ text, after: 1 }])
      const answer = { id: 2, role: 'assistant', timestamp: 2, content: 'Day one: Alfama.' }
      const rows = [...LISBON, answer]
      if (saved) rows.push({ ...LISBON[0], id: 3, timestamp: 3 }, { ...answer, id: 4, timestamp: 4, content: 'Day two.' })
      get.mockResolvedValue({ messages: rows })
      emit('message.complete', {
        status: 'complete', text: rows.at(-1)!.content,
        persisted_turn: { user_row_id: 1, final_assistant_row_id: rows.at(-1)!.id },
      })
      await until(() => expect(getChat(id)!.items.filter((i) => i.kind === 'user').map((i) => i.rowId)).toEqual(saved ? [1, 3] : [1]))
      expect(submits()).toEqual([])
      expect(takeBack(id)).toEqual(saved ? [] : [text])
      expect(held(id)).toEqual([])
    },
  )
})

/** The chat as a page opened afresh finds it (the reply still under way, unless not `running`). */
async function reopen(id: string, { running = true } = {}) {
  useChats.setState({ chats: {} })
  vi.resetModules()
  rpc.mockImplementation(async (method: string) =>
    method === 'session.resume' ? { session_id: 'rt', running } : method === 'prompt.submit' ? { status: 'streaming', user_row_id: 2 } : {},
  )
  const page = await import('./chats')
  page.wireChats()
  await page.openChat(id, 'default')
  return page
}

describe('a message sent while the agent is only thinking', () => {
  const corrections = () => rpc.mock.calls.map(([m]) => m).filter((m) => m === 'session.redirect' || m === 'session.steer')
  /** A chat whose reply has begun, with nothing written and no step under way. */
  async function thinking() {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    emit('message.start')
    emit('reasoning.delta', { text: 'Lisbon in spring' })
    rpc.mockClear()
    return id
  }

  it('changes its course at once, where a nudge would wait for a step that may never come', async () => {
    const id = await thinking()
    rpc.mockResolvedValueOnce({ status: 'redirected', execution_generation: 2 })
    await send(id, 'Make it Porto')
    expect(corrections()).toEqual(['session.redirect'])
    expect(rpc.mock.calls[0][1]).toMatchObject({ text: 'Make it Porto' })
    expect(submits()).toEqual([])
    expect(getChat(id)!.items.at(-1)).toMatchObject({ kind: 'user', text: 'Make it Porto', steered: true })
  })

  it('steers instead while a step runs or words are being written: nothing under way is lost', async () => {
    const step = await thinking()
    emit('tool.start', { tool_id: 't1', name: 'web_search', args: { query: 'hotels in Alfama' } })
    await send(step, 'Keep it cheap')
    expect(corrections()).toEqual(['session.steer'])
    const writing = await thinking()
    emit('message.delta', { text: 'Day one: ' })
    await send(writing, 'Keep it cheap')
    expect(corrections()).toEqual(['session.steer'])
  })

  // (Hermes 1.0 turns a change down between the agent's model calls without saying it missed:
  // shared/chat-wire.ts reads that as unknown, and says it was a refusal.)
  it.each([{ status: 'rejected' }, { status: 'unknown', refused: true }])('steers when Hermes won’t take the change, the words staying in the chat (%o)', async (answer) => {
    const id = await thinking()
    rpc.mockResolvedValueOnce(answer)
    await send(id, 'Make it Porto')
    expect(corrections()).toEqual(['session.redirect', 'session.steer'])
    expect(getChat(id)!.returned ?? []).toEqual([])
    expect(getChat(id)!.items.at(-1)).toMatchObject({ kind: 'user', text: 'Make it Porto', steering: true })
    expect(submits()).toEqual([])
  })

  it('leaves a spoken message and Send now as they were', async () => {
    const id = await thinking()
    await send(id, 'Make it Porto', [], { voice: {} })
    await sendNext(id, 'Then find a hotel')
    changeNext(id, getChat(id)!.items.at(-1)!.id, 'now')
    await until(() => expect(corrections()).toEqual(['session.steer', 'session.steer']))
  })
})

describe('picking a waiting message', () => {
  it.each(['edit', 'back'] as const)('keeps a local %s through a reconnect, leaving the others in place', async (action) => {
    const id = await replying()
    await sendNext(id, 'Keep this')
    await sendNext(id, 'Take this')
    const pick = getChat(id)!.items.at(-1)!.id
    expect(await changeNext(id, pick, action)).toBe(action === 'edit' ? 'Take this' : undefined)
    expect(await changeNext(id, pick, 'now')).toBeUndefined()
    expect(held(id).map((i) => i.text)).toEqual(['Keep this'])
    const page = await reopen(id)
    expect(said(page.getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'next: Keep this'])
    emit('message.complete', { status: 'complete' })
    await until(() => expect(submits().map((p) => p?.text)).toEqual(['Keep this']))
  })

  it('never sends a message twice if the reply ended while the menu was open', async () => {
    const id = await replying()
    await sendNext(id, 'Next')
    const pick = getChat(id)!.items.at(-1)!.id
    emit('message.complete', { status: 'complete' })
    changeNext(id, pick, 'now')
    expect(await changeNext(id, pick, 'edit')).toBeUndefined()
    changeNext(id, pick, 'back')
    await until(() => expect(submits()).toHaveLength(1))
    expect(asked('session.steer')).toEqual([])
  })

  it('returns a refused change to the box without stopping or resending', async () => {
    const id = await replying()
    rpc.mockClear()
    rpc.mockResolvedValueOnce({ status: 'rejected' })
    expect(changeCourse(id, 'Stay home')).toBe(true)
    await until(() => expect(getChat(id)!.returned).toHaveLength(1))
    expect(takeBack(id)).toEqual(['Stay home'])
    expect(held(id)).toEqual([])
    expect(rpc.mock.calls.map(([m]) => m)).toEqual(['session.redirect'])
    await stop(id)
    expect(changeCourse(id, 'Too late')).toBe(false)
  })
})

describe('a correction whose acknowledgement was lost', () => {
  const first = { id: 2, role: 'assistant', timestamp: 2, content: 'Day one.' }
  const note = { ...LISBON[0], id: 3, timestamp: 3, content: 'Keep it cheap' }
  const last = { ...first, id: 4, timestamp: 4, content: 'Walk.' }
  const lose = async (id: string) => {
    rpc.mockClear()
    rpc.mockRejectedValueOnce(new Error('Lost connection to Hermes'))
    await send(id, note.content)
    await until(() => expect(asked('session.resume')).not.toEqual([]))
  }
  const done = (row: Saved) => emit('message.complete', {
    status: 'complete', text: row.content, persisted_turn: { user_row_id: row.id - 1, final_assistant_row_id: row.id },
  })

  it('keeps Send now out of the box between two separate replies on an older chat', async () => {
    const id = await replying()
    await sendNext(id, note.content)
    rpc.mockClear()
    rpc.mockRejectedValueOnce(new Error('Lost connection to Hermes'))
    changeNext(id, getChat(id)!.items.at(-1)!.id, 'now')
    await until(() => expect(asked('session.resume')).not.toEqual([]))
    get.mockResolvedValue({ messages: [...LISBON, first] })
    emit('message.complete', { status: 'complete', text: first.content })
    await vi.advanceTimersByTimeAsync(10)
    expect(takeBack(id)).toEqual([])
    emit('message.start')
    emit('message.delta', { text: last.content })
    get.mockResolvedValue({ messages: [...LISBON, first, note, last] })
    emit('message.complete', { status: 'complete', text: last.content })
    await until(() => expect(held(id)).toEqual([]))
    expect(takeBack(id)).toEqual([])
    expect(submits()).toEqual([])
  })

  it('waits through a reload for the other screen to see the saved message too', async () => {
    const id = await replying()
    await lose(id)
    const page = await reopen(id)
    expect(page.heldBack(id)).toEqual([])
    expect(page.getChat(id)!.items.at(-1)).toMatchObject({ checkingAfter: 1 })
    get.mockResolvedValue({ messages: [...LISBON, first, note, last] })
    done(last)
    await until(() => expect(held(id)).toEqual([]))
    expect(page.takeBack(id)).toEqual([])
    expect(submits()).toEqual([])
  })

  it.each([true, false])('checks the whole saved row when two corrections went together (exact: %s)', async (exact) => {
    const id = await replying()
    await lose(id)
    await send(id, 'No taxis')
    emit('message.complete', { continuing: true, status: 'complete' })
    emit('message.start')
    get.mockResolvedValue({ messages: [...LISBON, first, { ...note, content: note.content + '\nNo taxis' + (exact ? '' : ' today') }, last] })
    done(last)
    await until(() => expect(getChat(id)!.items.at(-2)).toMatchObject({ rowId: 3 }))
    expect(takeBack(id)).toEqual(exact ? [] : [note.content])
    expect(held(id)).toEqual([])
    expect(submits()).toEqual([])
  })

  it('checks again after history comes back, even when the first retries all failed', async () => {
    const id = await replying()
    await lose(id)
    get.mockRejectedValue(new Error('Offline'))
    done(first)
    await vi.advanceTimersByTimeAsync(5600)
    expect(held(id)).toHaveLength(1)
    get.mockResolvedValue({ messages: [...LISBON, first] })
    readUnread()
    leaveChat(id)
    await openChat(id, 'default')
    await vi.advanceTimersByTimeAsync(100)
    expect(takeBack(id)).toEqual([note.content])
    expect(takeBack(id)).toEqual([])
  })

  it('distinguishes a confirmed empty history from a failed read on Try again', async () => {
    get.mockResolvedValue({ messages: [] })
    const id = await replying()
    await lose(id)
    emit('error', { message: 'The reply failed' })
    await regenerate(id)
    expect(takeBack(id)).toEqual([note.content])
    expect(held(id)).toEqual([])
    expect(submits()).toEqual([])
  })
})

it('keeps the real completion when a running snapshot arrives late', async () => {
  const id = await replying()
  let resume!: () => void
  rpc.mockImplementation(async (method) => {
    if (method === 'session.steer') throw new Error('Lost')
    if (method === 'session.resume') return new Promise((resolve) => {
      resume = () => resolve({ session_id: 'rt', running: true })
    })
    return {}
  })
  await send(id, 'Keep it cheap')
  await until(() => expect(resume).toBeDefined())
  get.mockResolvedValue({ messages: [...LISBON, { ...LISBON[0], id: 2, content: 'Keep it cheap' }] })
  emit('message.complete', { status: 'complete', continuing: true })
  emit('message.start')
  emit('message.complete', { status: 'complete', persisted_turn: { user_row_id: 2 } })
  await until(() => expect(held(id)).toEqual([]))
  resume()
  await vi.advanceTimersByTimeAsync(0)
  expect(getChat(id)!.status).toBe('idle')
  await sendNext(id, 'Tomorrow')
  expect(submits()).toEqual([expect.objectContaining({ text: 'Tomorrow' })])
})

it('asks once after Stop even if the first reconnect also drops', async () => {
  const id = await replying()
  let attempts = 0
  rpc.mockImplementation(async (method) => {
    if (method === 'session.interrupt' || (method === 'session.resume' && ++attempts === 1)) throw new Error('Lost')
    if (method === 'session.resume') return { session_id: 'rt', running: false }
    return { status: 'queued' }
  })
  await stop(id)
  await until(() => expect(getChat(id)!.runtimeId).toBeUndefined())
  const sending = send(id, 'Keep it cheap')
  states[0]('open', null)
  await sending
  expect(submits()).toEqual([expect.objectContaining({ text: 'Keep it cheap' })])
})

describe('a waiting message shared by two tabs', () => {
  it.each(['back', 'edit', 'now', 'wait'] as const)('only one tab can take it (%s)', async (choice) => {
    const id = await replying()
    await sendNext(id, 'Lunch')
    const item = getChat(id)!.items.at(-1)!
    vi.resetModules()
    const other = await import('./chats')
    other.wireChats()
    await other.openChat(id, 'default')
    expect(other.getChat(id)?.items.at(-1)).toMatchObject({ kind: 'next', id: item.id })
    if (choice !== 'wait') await other.changeNext(id, item.id, choice)
    emit('message.complete', { status: 'complete', text: 'Day one.', persisted_turn: { user_row_id: 1 } })
    await vi.advanceTimersByTimeAsync(20)
    const messages = rpc.mock.calls.filter(([m]) => m === 'session.steer' || m === 'prompt.submit')
    expect(messages.map(([m]) => m)).toEqual(choice === 'now' ? ['session.steer'] : choice === 'wait' ? ['prompt.submit'] : [])
    expect(getChat(id)?.items.some((i) => i.kind === 'next')).toBe(false)
    expect(other.getChat(id)?.items.some((i) => i.kind === 'next')).toBe(false)
  })
})

it('remembers an automatic submission before its receipt and recognises it on reload', async () => {
  const id = await replying()
  const text = 'And a hotel'
  await sendNext(id, text)
  rpc.mockImplementation(async () => new Promise(() => {}))
  emit('message.complete', { status: 'complete', text: 'Day one.', persisted_turn: { user_row_id: 1, final_assistant_row_id: 2 } })
  await until(() => expect(submits()).toHaveLength(1))
  expect(submits()[0]?.submission_id).toEqual(expect.any(String))
  expect(held(id)).toMatchObject([{ checking: true, submission: submits()[0]?.submission_id, after: 2 }])
  get.mockResolvedValue({ messages: [...LISBON,
    { id: 2, role: 'assistant', timestamp: 2, content: 'Day one.' },
    { id: 3, role: 'user', timestamp: 3, content: text },
  ] })
  const page = await reopen(id)
  expect(said(page.getChat(id)!.items).filter((line) => line.includes(text))).toEqual(['user: ' + text])
  expect(held(id)).toEqual([])
  emit('message.complete', { status: 'complete', text: 'Done', persisted_turn: { user_row_id: 3 } })
  await vi.advanceTimersByTimeAsync(20)
  expect(submits()).toHaveLength(1)
})

it.each([true, false])('keeps a repeated correction separate from the first question on reload (saved: %s)', async (saved) => {
  const id = 'repeat'
  get.mockResolvedValue({ messages: [] })
  rpc.mockImplementation(async (method) => method === 'session.resume'
    ? { session_id: 'rt', running: false } : { submission_id: 'first', status: 'queued' })
  await openChat(id, 'default')
  await send(id, 'Try again')
  emit('message.start')
  emit('message.delta', { text: 'Let me check' })
  rpc.mockRejectedValueOnce(new Error('Lost connection to Hermes'))
    .mockResolvedValue({ session_id: 'rt', running: true })
  await send(id, 'Try again')
  get.mockResolvedValue({ messages: [
    { id: 1, role: 'user', timestamp: 1, content: 'Try again' },
    { id: 2, role: 'assistant', timestamp: 2, content: 'Let me check.' },
    ...(saved ? [{ id: 3, role: 'user', timestamp: 3, content: 'Try again' }] : []),
  ] })
  const page = await reopen(id, { running: false })
  if (!saved) await until(() => expect(page.getChat(id)?.returned).toHaveLength(1))
  expect(page.takeBack(id)).toEqual(saved ? [] : ['Try again'])
  expect(held(id)).toEqual([])
})

it.each([
  { saved: true, lost: 1 }, { saved: true, lost: 2 }, { saved: false, lost: 1 }, { saved: false, lost: 2 },
])('recognises corrections saved together across a reload (already saved: $saved, missing receipt: $lost)', async ({ saved, lost }) => {
  const id = await replying()
  const error = new Error('Lost connection to Hermes')
  if (lost === 1) rpc.mockRejectedValueOnce(error)
  await send(id, 'Keep it cheap')
  if (lost === 2) rpc.mockRejectedValueOnce(error)
  await send(id, 'No taxis')
  const messages = [...LISBON,
    { id: 2, role: 'assistant', timestamp: 2, content: 'Day one.' },
    { id: 3, role: 'user', timestamp: 3, content: 'Keep it cheap\nNo taxis' },
    { id: 4, role: 'assistant', timestamp: 4, content: 'Walk.' },
  ]
  if (saved) get.mockResolvedValue({ messages })
  const page = await reopen(id, { running: !saved })
  if (!saved) {
    get.mockResolvedValue({ messages })
    emit('message.complete', { text: 'Walk.', persisted_turn: { user_row_id: 3, final_assistant_row_id: 4 } })
  }
  await until(() => expect(held(id)).toEqual([]))
  expect(page.takeBack(id)).toEqual([])
  expect(said(page.getChat(id)!.items).slice(-2)).toEqual(['user: Keep it cheap\nNo taxis', 'assistant: Walk.'])
})

it('gives back Send now if Hermes took the words but never saved them', async () => {
  const id = await replying()
  await sendNext(id, 'Include receipts')
  await changeNext(id, getChat(id)!.items.at(-1)!.id, 'now')
  await until(() => expect(asked('session.steer')).not.toEqual([]))
  get.mockResolvedValue({ messages: [...LISBON, { id: 2, role: 'assistant', timestamp: 2, content: 'Day one.' }] })
  emit('message.complete', { text: 'Day one.', persisted_turn: { user_row_id: 1, final_assistant_row_id: 2 } })
  await until(() => expect(getChat(id)?.returned).toHaveLength(1), 3000)
  expect(takeBack(id)).toEqual(['Include receipts'])
  expect(takeBack(id)).toEqual([])
  expect(submits()).toEqual([])
})

it('checks history before Try again after a lost Ask next receipt', async () => {
  const id = await replying()
  await sendNext(id, 'And lunch')
  rpc.mockRejectedValueOnce(new Error('Lost connection to Hermes'))
  emit('message.complete', { text: 'Day one.', persisted_turn: { user_row_id: 1, final_assistant_row_id: 2 } })
  await until(() => expect(getChat(id)?.status).toBe('error'))
  get.mockResolvedValue({ messages: [...LISBON,
    { id: 2, role: 'assistant', timestamp: 2, content: 'Day one.' },
    { id: 3, role: 'user', timestamp: 3, content: 'And lunch' },
    { id: 4, role: 'assistant', timestamp: 4, content: 'Try the market.' },
  ] })
  await regenerate(id)
  expect(submits()).toHaveLength(1)
  expect(getChat(id)?.items.at(-1)).toMatchObject({ rowId: 4, text: 'Try the market.' })
  expect(held(id)).toEqual([])
  expect(takeBack(id)).toEqual([])
})

it('announces the saved reply once even if Ask next starts while its history comes back', async () => {
  const { createWatcher } = await import('../../server/watch.ts')
  const id = await replying()
  await sendNext(id, 'Then find a hotel')
  let working = true
  const notes: string[] = []
  const messages = [...LISBON, { id: 2, role: 'assistant', timestamp: 2, content: 'Alfama.' }]
  const watcher = createWatcher({
    call: async <T>(method: string) => (method === 'profiles.list' ? { profiles: [{ name: 'default' }] }
      : method === 'session.list' ? { sessions: [{ id, source: 'desktop' }] }
      : { sessions: [{ id: 'rt', session_key: id, status: working ? 'working' : 'idle', message_count: messages.length }] }) as T,
    get: async <T>() => {
      if (!submits().length) {
        emit('message.complete', { text: 'Alfama.', status: 'complete', persisted_turn: { user_row_id: 1 } })
        await until(() => expect(submits()).toEqual([expect.objectContaining({ text: 'Then find a hotel', queued: true })]))
        working = true
      }
      return { messages } as T
    },
    tell: (moment) => { if (moment.kind === 'note') notes.push(moment.note.body) },
  })
  await watcher.chats()
  working = false
  await watcher.chats()
  await watcher.chats()
  messages.push({ id: 3, role: 'user', timestamp: 3, content: 'Then find a hotel' },
    { id: 4, role: 'assistant', timestamp: 4, content: 'Casa do Largo.' })
  working = false
  await watcher.chats()
  await watcher.chats()
  expect(notes).toEqual(['Alfama.', 'Casa do Largo.'])
})
