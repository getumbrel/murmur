import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, emit, history, reconnect, resume, rpc, submits } from './fake-hermes'
import type { ChatItem } from '@/features/chat/types'

// Hermes restarting can take its connection down before the end of the turn it cut off gets
// to the page (or before the agent got the message at all). Back on, the page finds the turn
// as Hermes saved it: your message, what the agent got to, and Hermes's note that a restart
// cut it off. Your message, if nothing's happened that asking again could repeat, is asked
// again in its place, as when the turn's end does arrive (chats-restart.test.ts).

const { getChat, leaveChat, openChat, send, wireChats } = await import('./chats')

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
            ? ['step']
            : [],
  )
const settle = () => vi.advanceTimersByTimeAsync(0)

const FIRST = [
  { id: 1, role: 'user', timestamp: 1, content: 'How do kettles work?' },
  { id: 2, role: 'assistant', timestamp: 2, content: 'They boil water.' },
]
const ASKED = { id: 3, role: 'user', timestamp: 3, content: 'Plan my week' }
const NOTE = { id: 9, role: 'assistant', timestamp: 9, content: SHUTTING, display_kind: 'failed_turn' }

const onScreen: string[] = []

/** A chat on screen, your message sent and its reply begun; then Hermes goes before its end gets here. */
async function cutOff(id: string, partial?: string) {
  onScreen.push(id)
  history(FIRST)
  await openChat(id, 'default')
  await send(id, 'Plan my week')
  emit('message.start', {}, `${id}-1`)
  if (partial) emit('message.delta', { text: partial }, `${id}-1`)
}

/** Back on, the turn over, as Hermes saved it. */
async function back(rows: unknown[]) {
  history([...FIRST, ...rows])
  // (Hermes is a while restarting.)
  await vi.advanceTimersByTimeAsync(15_000)
  reconnect()
  await settle()
  // (The page gives a replay a moment before reading what it missed.)
  await vi.advanceTimersByTimeAsync(1500)
  await settle()
}

beforeAll(() => wireChats())
beforeEach(() => {
  vi.useFakeTimers()
  resume.mockImplementation(async () => ({ session_id: `${onScreen.at(-1)}-1`, running: false }))
})
afterEach(async () => {
  for (const id of onScreen.splice(0)) {
    emit('message.complete', { status: 'complete' }, getChat(id)!.runtimeId)
    leaveChat(id)
  }
  await vi.runOnlyPendingTimersAsync()
  vi.useRealTimers()
})

describe('a turn the restart cut off, found only in what Hermes saved', () => {
  it('is asked again in its place when the agent hadn’t got to it', async () => {
    await cutOff('early')
    await back([ASKED, NOTE])
    expect(submits()).toEqual([
      expect.not.objectContaining({ truncate_before_row_id: expect.anything() }),
      expect.objectContaining({ text: 'Plan my week', truncate_before_row_id: 3, confirm_truncate: true }),
    ])
    // Your message, its reply to come: nothing says it stopped.
    expect(said(getChat('early')!.items).slice(2)).toEqual(['user: Plan my week'])
  })

  it('is asked again when the agent had only begun its words', async () => {
    await cutOff('words', 'Monday: ')
    await back([ASKED, { id: 4, role: 'assistant', timestamp: 4, content: 'Monday:' }, NOTE])
    expect(submits().at(-1)).toEqual(expect.objectContaining({ text: 'Plan my week', truncate_before_row_id: 3 }))
    expect(said(getChat('words')!.items).slice(2)).toEqual(['user: Plan my week'])
  })

  it('says the restart stopped it when the agent had done something', async () => {
    await cutOff('step')
    await back([
      ASKED,
      {
        id: 4,
        role: 'assistant',
        timestamp: 4,
        content: '',
        tool_calls: [{ id: 'c1', function: { name: 'terminal', arguments: '{"command":"ls"}' } }],
      },
      { id: 5, role: 'tool', timestamp: 5, content: '{"output":"notes.txt"}', tool_call_id: 'c1' },
      NOTE,
    ])
    expect(submits()).toHaveLength(1)
    expect(said(getChat('step')!.items).slice(2)).toEqual(['user: Plan my week', 'step', `notice: ${CUT}`])
  })

  it('is asked again once only', async () => {
    await cutOff('twice')
    await back([ASKED, NOTE])
    expect(submits()).toHaveLength(2)
    // Cut off again: this time it says so.
    emit('message.start', {}, 'twice-1')
    await back([
      { ...ASKED, id: 11 },
      { ...NOTE, id: 12 },
    ])
    expect(submits()).toHaveLength(2)
    expect(said(getChat('twice')!.items).slice(2)).toEqual(['user: Plan my week', `notice: ${CUT}`])
  })

  it('leaves a turn that ended any other way as it was', async () => {
    await cutOff('stopped')
    await back([ASKED, { ...NOTE, content: 'This reply was stopped before it finished.' }])
    expect(submits()).toHaveLength(1)
    expect(said(getChat('stopped')!.items).slice(2)).toEqual([
      'user: Plan my week',
      'notice: This reply was stopped before it finished.',
    ])
  })
})

describe('a message on its way as Hermes went', () => {
  it('stays thinking once Hermes is back and has it, until its reply begins', async () => {
    const id = 'onway'
    onScreen.push(id)
    history(FIRST)
    await openChat(id, 'default')
    // Hermes takes it only once it's back (the connection went with it, and it went again).
    let take!: () => void
    rpc.mockImplementation(async (method) =>
      method === 'prompt.submit' ? new Promise((resolve) => (take = () => resolve({ status: 'queued' }))) : answer(method),
    )
    // Answered after the message is in, from before its turn began.
    let open!: () => void
    resume.mockReturnValue(new Promise((resolve) => (open = () => resolve({ session_id: `${id}-1`, running: false }))))
    void send(id, 'Plan my week')
    await settle()
    expect(getChat(id)!.status).toBe('thinking')
    await vi.advanceTimersByTimeAsync(15_000)
    history([...FIRST, ASKED])
    reconnect()
    await settle()
    take()
    await settle()
    open()
    await vi.advanceTimersByTimeAsync(1500)
    expect(getChat(id)!.status).toBe('thinking')
    emit('message.start', {}, `${id}-1`)
    emit('message.delta', { text: 'Here’s your week.' }, `${id}-1`)
    emit('message.complete', { status: 'complete', text: 'Here’s your week.' }, `${id}-1`)
    await settle()
    expect(said(getChat(id)!.items).slice(2)).toEqual(['user: Plan my week', 'assistant: Here’s your week.'])
    expect(getChat(id)!.status).toBe('idle')
  })
})
