import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answer, emit, get, requests, resume, rpc, submits, until, untilThere } from './fake-hermes'
import type { ServerRequest } from '@/hermes/gateway'
import type { ChatItem } from '@/features/chat/types'
import { along } from '@shared/routines.ts'

// Two devices writing in one chat at once, as one of them (this page) has it. Whose turn is under way, what waits for its
// own, and what the other one said come from what Hermes says as it happens and what it has saved by then
// (docs/hermes/chat-protocol.md, §4.1; test/contract/side-by-side.contract.ts has it from a real one).

const { answerApproval, getChat, openChat, resumeHolding, send, useChats, wireChats } = await import('./chats')

type Row = { id: number; role: string; timestamp: number; content: unknown; [more: string]: unknown }
const row = (id: number, role: string, content: unknown, more: object = {}): Row => ({ id, role, timestamp: id, content, ...more })
const BEFORE = [row(1, 'user', 'Plan a trip to Lisbon'), row(2, 'assistant', 'Day one: Alfama.')]
const LUNCH = row(3, 'user', 'And lunch?')
const STEP = row(4, 'assistant', '', { tool_calls: [{ id: 'a', function: { name: 'terminal', arguments: '{}' } }] })
let saved: Row[]

const FIRST = ['you: Plan a trip to Lisbon', 'agent: Day one: Alfama.']
/** What the chat shows, in order: what waits for its turn comes last, or for the reply under way to take it in. */
function shown() {
  const line = (i: ChatItem) =>
    i.kind === 'user' ? [`you: ${(i.parts ?? [i]).map((m) => m.text).join(' | ')}${i.waits ? ' (waits)' : i.steering ? ' (to add)' : ''}`]
    : i.kind === 'assistant' ? [`agent: ${i.text}`]
    : i.kind === 'tool' ? ['step']
    : i.kind === 'approval' ? [`card: ${i.status}`]
    : []
  const { items } = getChat(id)!, waits = (i: ChatItem) => i.kind === 'user' && !!(i.waits || i.steering)
  return [...items.filter((i) => !waits(i)), ...items.filter(waits)].flatMap(line)
}
const shows = (...lines: string[]) => until(() => expect(shown()).toEqual([...FIRST, ...lines]), 3000)

/** Hermes's answer to the message on its way from here. */
let took: (answer: object) => void
const complete = (text: string, user_row_id: number, final_assistant_row_id: number, more: object = {}) =>
  emit('message.complete', { text, status: 'complete', persisted_turn: { row_ids: [user_row_id, final_assistant_row_id], user_row_id, user_row_ids: [user_row_id], final_assistant_row_id, ...more } })
/** What a gateway has of each message: what it was sent under, whether it's started or queued, and its words. */
const inQueue = (...messages: [string, string, string?][]) => messages.map(([input_id, status, text = input_id]) => ({ input_id, status, text }))
const queue = (...messages: Parameters<typeof inQueue>) => emit('session.info', { pending: inQueue(...messages) })
/** The chat opened anew, with a reply under way. */
async function openDuring(more: object = {}) {
  resume.mockResolvedValue({ session_id: 'rt', running: true, ...more })
  await openChat((id = `together-${n++}`), 'default')
}
/** You press Send here, and Hermes hasn't answered yet. */
async function press(text: string) {
  void send(id, text)
  await until(() => expect(submits().at(-1)).toMatchObject({ text: expect.stringContaining(text) }))
}

/** The agent asks to use a saved card. Answers whether each handler took it. */
const asks = (session_id = 'rt') =>
  requests.map((fn) =>
    fn({
      id: 'r1', method: 'approval', respond: vi.fn(), fail: vi.fn(),
      params: { session_id, request_id: 'r1', command: "Fill payment card 'Visa •••• 4242' on https://shop.example", description: 'The agent wants to enter your saved card details into this checkout page.', pattern_key: 'mcp_elicitation', choices: ['once', 'deny'] },
    } as unknown as ServerRequest),
  )

let id = '', n = 0
beforeAll(() => wireChats())
beforeEach(async () => {
  vi.useFakeTimers()
  saved = BEFORE
  get.mockImplementation(async () => ({ messages: saved }))
  rpc.mockImplementation(async (method, params) => (method === 'prompt.submit' ? new Promise((resolve) => (took = resolve)) : answer(method, params)))
  id = `together-${n++}`
  await openChat(id, 'default')
  expect(shown()).toEqual(FIRST)
})

describe('where a dashboard keeps the chats', () => {
  // (The newer ones say what a turn answers as it starts.)
  const asks = (text: string) => (text ? { user_text: text } : {})
  describe.each([['which says what a turn answers', true], ['which doesn’t', false]])('%s', (_, says) => {
    const starts = (text: string) => emit('message.start', asks(says ? text : ''))

    it('yours waits behind the other’s, which got in first, and shows after its reply', async () => {
      await press('And dinner?')
      starts('And lunch?')
      took({ status: 'queued' })
      saved = [...BEFORE, LUNCH, row(4, 'user', 'And dinner?', { display_metadata: { _queued_prompt: true } })]
      await shows('you: And lunch?', 'you: And dinner? (waits)')
      emit('message.delta', { text: 'Noon.' })
      await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner? (waits)')
      saved = [...BEFORE, LUNCH, row(5, 'assistant', 'Noon.'), row(6, 'user', 'And dinner?')]
      complete('Noon.', 3, 5)
      starts('And dinner?')
      emit('message.delta', { text: 'Seven.' })
      await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'agent: Seven.')
    })

    it('the other’s shows though it began just as yours went', async () => {
      let go = () => {}
      untilThere.mockImplementation(async (_, sends) => (await new Promise<void>((resolve) => (go = resolve)), sends()))
      void send(id, 'And dinner?')
      await vi.advanceTimersByTimeAsync(10)
      starts('And lunch?')
      go()
      await until(() => expect(submits()).toHaveLength(1))
      took({ status: 'queued' })
      saved = [...BEFORE, LUNCH]
      emit('tool.start', { tool_id: 'a', name: 'terminal' })
      await shows('you: And lunch?', 'step', 'you: And dinner? (waits)')
    })

    it('yours waits behind the turn under way, though the one it went during is over', async () => {
      await press('And dinner?')
      starts('And lunch?')
      saved = [...BEFORE, LUNCH, row(4, 'assistant', 'Noon.'), row(5, 'user', 'And breakfast?')]
      complete('Noon.', 3, 4)
      starts('And breakfast?')
      emit('tool.start', { tool_id: 'a', name: 'terminal' })
      took({ status: 'queued' })
      await shows('you: And lunch?', 'agent: Noon.', 'you: And breakfast?', 'step', 'you: And dinner? (waits)')
    })

    it('both waited, and are answered as one: that’s one message, once', async () => {
      await press('And dinner?')
      starts('And lunch?')
      took({ status: 'queued' })
      saved = [...BEFORE, LUNCH]
      await shows('you: And lunch?', 'you: And dinner? (waits)')
      const both = 'And breakfast?\n\nAnd dinner?'
      saved = [...BEFORE, LUNCH, row(4, 'assistant', 'Noon.'), row(5, 'user', both)]
      complete('Noon.', 3, 4)
      starts(both)
      emit('message.delta', { text: 'Eight and seven.' })
      await shows('you: And lunch?', 'agent: Noon.', `you: ${both}`, 'agent: Eight and seven.')
    })

    it('a turn that begins right as the last one ended is brought in too', async () => {
      starts('And lunch?')
      emit('message.delta', { text: 'Noon.' })
      saved = [...BEFORE, LUNCH, row(4, 'assistant', 'Noon.')]
      complete('Noon.', 3, 4)
      await vi.advanceTimersByTimeAsync(50)
      saved = [...saved, row(5, 'user', 'And dinner?')]
      starts('And dinner?')
      emit('tool.start', { tool_id: 'a', name: 'terminal' })
      await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'step')
    })

    it.each([['as', true], ['just before', false]])('yours sent %s the other’s turn begins, and with Hermes only once that’s over, comes after its reply', async (_, first) => {
      if (first) starts('And lunch?')
      await press('And dinner?')
      if (!first) starts('And lunch?')
      emit('tool.start', { tool_id: 'a', name: 'terminal' })
      saved = [...BEFORE, LUNCH, STEP]
      await shows(...(first ? ['you: And lunch?'] : []), 'you: And dinner?', 'step')
      emit('message.delta', { text: 'Noon.' })
      saved = [...saved, row(5, 'tool', 'ok', { tool_call_id: 'a' }), row(6, 'assistant', 'Noon.')]
      complete('Noon.', 3, 6)
      took({ status: 'streaming', user_row_id: 7 })
      saved = [...saved, row(7, 'user', 'And dinner?')]
      await vi.advanceTimersByTimeAsync(10)
      starts('And dinner?')
      emit('tool.start', { tool_id: 'b', name: 'terminal' })
      await shows('you: And lunch?', 'step', 'agent: Noon.', 'you: And dinner?', 'step')
    })

    it('what couldn’t be read before your turn began comes in during it, which can wait hours for a yes', async () => {
      starts('And lunch?')
      await press('And dinner?')
      // As far as it had got as this was read.
      saved = [...BEFORE, LUNCH, row(4, 'assistant', 'Noon.')]
      get.mockImplementationOnce(async () => ({ messages: BEFORE }))
      took({ status: 'streaming', user_row_id: 5 })
      complete('Noon.', 3, 4)
      starts('And dinner?')
      emit('tool.start', { tool_id: 'a', name: 'terminal' })
      saved = [...saved, row(5, 'user', 'And dinner?')]
      await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'step')
    })
  })

  it('one waiting as the chat is opened is there, after the reply under way, till it’s answered', async () => {
    const CALLED = row(4, 'assistant', '', { tool_calls: [{ id: 'a', function: { name: 'terminal', arguments: '{}' } }] })
    const LATER = row(5, 'user', `And dinner?\n\n${along({ found: [], more: ['- The oven is 60 cm'] })}`, { display_metadata: { _queued_prompt: true } })
    saved = [...BEFORE, LUNCH, CALLED, LATER]
    await openDuring()
    await shows('you: And lunch?', 'step', 'you: And dinner? (waits)')
    emit('tool.start', { tool_id: 'b', name: 'terminal' })
    emit('message.delta', { text: 'Noon.' })
    await shows('you: And lunch?', 'step', 'step', 'agent: Noon.', 'you: And dinner? (waits)')
    saved = [...BEFORE, LUNCH, row(6, 'assistant', 'Noon.'), row(7, 'user', LATER.content)]
    complete('Noon.', 3, 6)
    emit('message.start', { user_text: LATER.content })
    emit('message.delta', { text: 'Seven.' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'agent: Seven.')
  })

  it('one saved just ahead of the other’s, as both came at once, waits for that all the same', async () => {
    const EARLIER = row(3, 'user', 'And dinner?', { display_metadata: { _queued_prompt: true } })
    const FIRST_OVER = [BEFORE[0], { ...BEFORE[1], finish_reason: 'stop' }]
    await press('And dinner?')
    took({ status: 'queued' })
    saved = [...FIRST_OVER, EARLIER, { ...LUNCH, id: 4 }]
    emit('message.start', { user_text: 'And lunch?' })
    emit('message.delta', { text: 'Noon.' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner? (waits)')
    await openDuring()
    await shows('you: And lunch?', 'you: And dinner? (waits)')
    saved = [...FIRST_OVER, EARLIER, { ...LUNCH, id: 4 }, row(5, 'assistant', 'Noon.'), row(6, 'user', 'And dinner?')]
    await openDuring()
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?')
  })

  it('one that a stop left without a turn isn’t waiting for anything', async () => {
    saved = [...BEFORE, LUNCH, row(4, 'user', 'And dinner?', { display_metadata: { _queued_prompt: true } }), row(5, 'assistant', 'Noo')]
    await openChat((id = `together-${n++}`), 'default')
    await shows('you: And lunch?', 'agent: Noo')
  })

  it('one saved for later isn’t what the reply under way answers, and is there once when its own begins', async () => {
    const LATER = row(5, 'user', 'And dinner?', { display_metadata: { _queued_prompt: true } })
    saved = [...BEFORE, LUNCH, row(4, 'assistant', '', { tool_calls: [{ id: 'a', function: { name: 'terminal', arguments: '{}' } }] }), LATER, row(6, 'tool', 'ok', { tool_call_id: 'a' }), row(7, 'assistant', 'Noon.')]
    await openChat((id = `together-${n++}`), 'default')
    await shows('you: And lunch?', 'step', 'agent: Noon.')
    // A helper is back before it's asked.
    const wake = row(8, 'user', '[SYSTEM: Background process p1 completed]', { display_kind: 'process_complete' })
    saved = [...saved.filter((r) => r !== LATER), LATER, wake, row(9, 'assistant', 'The table is booked.')].sort((a, b) => a.id - b.id)
    await openChat((id = `together-${n++}`), 'default')
    await shows('you: And lunch?', 'step', 'agent: Noon.', 'agent: The table is booked.')
    // Its own has begun: it's saved anew.
    saved = [...saved.filter((r) => r !== LATER), row(10, 'user', 'And dinner?')]
    await openChat((id = `together-${n++}`), 'default')
    await shows('you: And lunch?', 'step', 'agent: Noon.', 'agent: The table is booked.', 'you: And dinner?')
    // Read as that happens, the first copy is still there.
    saved = [...saved, LATER].sort((a, b) => a.id - b.id)
    await openChat((id = `together-${n++}`), 'default')
    await shows('you: And lunch?', 'step', 'agent: Noon.', 'agent: The table is booked.', 'you: And dinner?')
  })
})

describe('where its gateway does, which says what it’s answering and what waits', () => {
  const named = { status: 'queued', admission_id: 'a', submission_id: 'mine' }

  it('yours waits behind the other’s, and then its own turn isn’t taken for another’s', async () => {
    await press('And dinner?')
    emit('message.start')
    took(named)
    await vi.advanceTimersByTimeAsync(10)
    saved = [...BEFORE, LUNCH]
    queue(['theirs', 'started'], ['mine', 'queued'])
    await shows('you: And lunch?', 'you: And dinner? (waits)')
    emit('message.delta', { text: 'Noon.' })
    saved = [...BEFORE, LUNCH, row(4, 'assistant', 'Noon.')]
    complete('Noon.', 3, 4, { submission_id: 'theirs' })
    emit('message.start')
    queue(['mine', 'started'])
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?')
    emit('message.delta', { text: 'Seven.' })
    complete('Seven.', 5, 6, { submission_id: 'mine' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'agent: Seven.')
    expect(getChat(id)!.items.at(-2)).toMatchObject({ kind: 'user', rowId: 5 })
  })

  it('the other’s shows here while it waits for yours, and goes on to its own turn', async () => {
    await press('And lunch?')
    took(named)
    await vi.advanceTimersByTimeAsync(10)
    emit('message.start')
    queue(['mine', 'started', 'And lunch?'])
    await shows('you: And lunch?')
    // (News for the agent waits too, and what was sent hidden.)
    const others = [...inQueue(['theirs', 'queued', 'And dinner?']), { ...inQueue(['news', 'queued'])[0], automation: true }, { ...inQueue(['nudge', 'queued'])[0], display_kind: 'hidden' }]
    emit('session.info', { pending: [...inQueue(['mine', 'started', 'And lunch?']), ...others] })
    emit('session.info', { pending: [...inQueue(['mine', 'started', 'And lunch?']), ...others] })
    emit('message.delta', { text: 'Noon.' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner? (waits)')
    saved = [...BEFORE, LUNCH, row(4, 'assistant', 'Noon.')]
    complete('Noon.', 3, 4, { submission_id: 'mine' })
    emit('message.start')
    queue(['theirs', 'started', 'And dinner?'])
    // Its picture comes with it once it's saved.
    saved = [...saved, row(5, 'user', 'And dinner?\n\n[Image attached at: /opt/data/images/menu.png]', { display_metadata: { submission_id: 'theirs' } })]
    emit('message.delta', { text: 'Seven.' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'agent: Seven.')
    await until(() => expect(getChat(id)!.items.at(-2)).toMatchObject({ attachments: [{ kind: 'image' }], rowId: 5 }), 3000)
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'agent: Seven.')
  })

  it('the other’s that waited along with yours is once in what they’re answered as', async () => {
    emit('message.start')
    queue(['third', 'started', 'And lunch?'])
    await press('And dinner?')
    took(named)
    await vi.advanceTimersByTimeAsync(10)
    saved = [...BEFORE, LUNCH]
    queue(['third', 'started', 'And lunch?'], ['mine', 'queued', 'And dinner?'], ['theirs', 'queued', 'And supper?'])
    await shows('you: And lunch?', 'you: And dinner? (waits)', 'you: And supper? (waits)')
    emit('message.delta', { text: 'Noon.' })
    const times = () => shown().join().split('supper').length - 1
    const most: number[] = []
    const stop = useChats.subscribe(() => most.push(times()))
    saved = [...saved, row(4, 'assistant', 'Noon.')]
    complete('Noon.', 3, 4, { submission_id: 'third' })
    emit('message.start')
    queue(['mine', 'started', 'And dinner?'], ['theirs', 'started', 'And supper?'])
    saved = [...saved, row(5, 'user', 'And dinner?\n\nAnd supper?', { display_metadata: { submission_id: 'mine', submission_ids: ['mine', 'theirs'] } })]
    emit('message.delta', { text: 'Seven and ten.' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner? | And supper?', 'agent: Seven and ten.')
    complete('Seven and ten.', 5, 6, { submission_id: 'mine' })
    saved = [...saved, row(6, 'assistant', 'Seven and ten.')]
    await vi.advanceTimersByTimeAsync(5000)
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner? | And supper?', 'agent: Seven and ten.')
    stop()
    expect(Math.max(...most)).toBe(1)
  })

  it.each([['', false], [', though its turn is heard before the answer', true]])('yours sent as the other’s turn begins, and with Hermes only once that’s over, comes after its reply%s', async (_, heard) => {
    emit('message.start')
    await press('And dinner?')
    queue(['theirs', 'started', 'And lunch?'])
    emit('tool.start', { tool_id: 'a', name: 'terminal' })
    saved = [...BEFORE, LUNCH, STEP]
    await shows('you: And lunch?', 'you: And dinner?', 'step')
    emit('message.delta', { text: 'Noon.' })
    saved = [...saved, row(5, 'tool', 'ok', { tool_call_id: 'a' }), row(6, 'assistant', 'Noon.')]
    complete('Noon.', 3, 6, { submission_id: 'theirs' })
    if (!heard) took(named)
    await vi.advanceTimersByTimeAsync(10)
    emit('message.start')
    queue(['mine', 'started', 'And dinner?'])
    saved = [...saved, row(7, 'user', 'And dinner?', { display_metadata: { submission_id: 'mine' } })]
    if (heard) took(named)
    emit('tool.start', { tool_id: 'b', name: 'terminal' })
    await shows('you: And lunch?', 'step', 'agent: Noon.', 'you: And dinner?', 'step')
  })

  it('one taken back on the other device goes here too', async () => {
    await press('And lunch?')
    took(named)
    await vi.advanceTimersByTimeAsync(10)
    emit('message.start')
    queue(['mine', 'started', 'And lunch?'], ['theirs', 'queued', 'And dinner?'])
    await shows('you: And lunch?', 'you: And dinner? (waits)')
    queue(['mine', 'started', 'And lunch?'])
    await shows('you: And lunch?')
  })

  it('one waiting as the chat is opened is there, after the reply under way', async () => {
    saved = [...BEFORE, LUNCH]
    await openDuring({ pending: inQueue(['theirs', 'started', 'And lunch?'], ['mine', 'queued', 'And dinner?']) })
    emit('message.delta', { text: 'Noon.' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner? (waits)')
  })

  it('yours just sent isn’t taken for another’s, though Hermes says it waits before it answers', async () => {
    emit('message.start')
    await press('And dinner?')
    queue(['theirs', 'started', 'And lunch?'], ['mine', 'queued', 'And dinner?'])
    saved = [...BEFORE, LUNCH]
    took(named)
    await vi.advanceTimersByTimeAsync(10)
    queue(['theirs', 'started', 'And lunch?'], ['mine', 'queued', 'And dinner?'])
    await shows('you: And lunch?', 'you: And dinner? (waits)')
  })

  it('yours added too late for one reply comes last while the next runs, until a step of that takes it in', async () => {
    rpc.mockImplementation(async (method) => (method === 'session.steer' ? { status: 'queued' } : answer(method)))
    emit('message.start')
    queue(['theirs', 'started', 'And lunch?'])
    saved = [...BEFORE, LUNCH]
    await shows('you: And lunch?')
    emit('message.delta', { text: 'Noon.' })
    await send(id, 'Outside, please')
    await shows('you: And lunch?', 'agent: Noon.', 'you: Outside, please (to add)')
    saved = [...saved, row(4, 'assistant', 'Noon.')]
    complete('Noon.', 3, 4, { submission_id: 'theirs' })
    emit('message.start')
    queue(['theirs too', 'started', 'And dinner?'])
    saved = [...saved, row(5, 'user', 'And dinner?', { display_metadata: { submission_id: 'theirs too' } })]
    emit('tool.start', { tool_id: 'a', name: 'terminal' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'step', 'you: Outside, please (to add)')
    emit('tool.complete', { tool_id: 'a', name: 'terminal' })
    emit('message.delta', { text: 'Seven, on the terrace.' })
    await shows('you: And lunch?', 'agent: Noon.', 'you: And dinner?', 'step', 'you: Outside, please', 'agent: Seven, on the terrace.')
  })

  describe('as the other’s turn begins just as the chat is opened', () => {
    /** Opens it, with the turn heard from before this page knows which chat that is. Answers how to let it know. */
    async function opening(more: object = {}) {
      let on = () => {}
      resume.mockImplementation(() => new Promise((resolve) => (on = () => resolve({ session_id: `live-${id}`, running: false, ...more }))))
      void openChat((id = `together-${n++}`), 'default')
      await until(() => expect(resume).toHaveBeenLastCalledWith(expect.objectContaining({ session_id: id })))
      return () => {
        saved = [...BEFORE, LUNCH]
        on()
      }
    }
    const hears = (type: string, payload: object = {}) => emit(type, payload as Record<string, unknown>, `live-${id}`)

    it('theirs shows, and yours sent meanwhile waits', async () => {
      const on = await opening()
      void send(id, 'And dinner?')
      hears('message.start')
      hears('session.info', { pending: inQueue(['theirs', 'started', 'And lunch?']) })
      hears('tool.start', { tool_id: 'a', name: 'terminal' })
      on()
      await until(() => expect(submits()).toHaveLength(1))
      took(named)
      await vi.advanceTimersByTimeAsync(10)
      hears('session.info', { pending: inQueue(['theirs', 'started', 'And lunch?'], ['mine', 'queued', 'And dinner?']) })
      await shows('you: And lunch?', 'step', 'you: And dinner? (waits)')
    })

    it('one that ends just then is over, and what you write next is asked', async () => {
      const on = await opening({ running: true, inflight: { assistant: 'Noo' } })
      hears('message.delta', { text: 'n.' })
      hears('message.complete', { text: 'Noon.', status: 'complete', persisted_turn: { row_ids: [3, 4], user_row_id: 3, user_row_ids: [3], final_assistant_row_id: 4 } })
      on()
      saved = [...BEFORE, LUNCH, row(4, 'assistant', 'Noon.')]
      await shows('you: And lunch?', 'agent: Noon.')
      expect(getChat(id)!.status).toBe('idle')
      await press('And dinner?')
    })

    it('a card that comes then is there too', async () => {
      const on = await opening()
      hears('message.start')
      hears('tool.start', { tool_id: 'pay', name: 'browser_vault' })
      expect(asks(`live-${id}`)).toEqual([true])
      on()
      await shows('you: And lunch?', 'step', 'card: pending')
    })

    it('a card in a group is the group’s, also as the group is opened', async () => {
      let on = () => {}
      const group = resumeHolding(() => new Promise<{ session_id: string }>((resolve) => (on = () => resolve({ session_id: 'member' }))))
      emit('message.start', {}, 'member')
      expect(asks('member')).toEqual([true])
      on()
      expect((await group).held).toHaveLength(1)

      await opening()
      emit('message.start', {}, 'member')
      expect(asks('member')).toEqual([false])
    })

    it('what’s written so far is there once, though Hermes has it for a page that comes in the middle too', async () => {
      saved = [...BEFORE, LUNCH]
      const on = await opening({ running: true, inflight: { assistant: 'Noon' } })
      hears('message.start')
      hears('message.delta', { text: 'Noon' })
      on()
      await until(() => expect(shown()).toContain('agent: Noon'))
      hears('message.delta', { text: ', on the terrace.' })
      await shows('you: And lunch?', 'agent: Noon, on the terrace.')
    })
  })

  it('answered as one with the other’s, each has a bubble of its own, and yours is still the one you sent', async () => {
    await press('And dinner?')
    took(named)
    await vi.advanceTimersByTimeAsync(10)
    const mine = getChat(id)!.items.at(-1)!.id
    emit('message.start')
    queue(['theirs', 'started'], ['mine', 'started'])
    saved = [...BEFORE, row(3, 'user', 'And lunch?\n\nAnd dinner?', { display_metadata: { submission_id: 'theirs', submission_ids: ['theirs', 'mine'] } })]
    await shows('you: And lunch? | And dinner?')
    const message = getChat(id)!.items.at(-1) as Extract<ChatItem, { kind: 'user' }>
    expect(message).toMatchObject({ id: mine, rowId: 3 })
    expect(message.parts!.map((m) => m.id === mine)).toEqual([false, true])
  })
})

describe('a saved card', () => {
  const FILLED = JSON.stringify({ success: true, filled_fields: 4, kind: 'payment', origin: 'https://shop.example' })
  const CALLED = row(4, 'assistant', '', { tool_calls: [{ id: 'pay', function: { name: 'browser_vault', arguments: '{}' } }] })
  const paid = () => {
    emit('tool.complete', { tool_id: 'pay', name: 'browser_vault', result: FILLED })
    emit('message.delta', { text: 'Paid.' })
    saved = [...BEFORE, row(3, 'user', 'Buy the tickets'), CALLED, row(5, 'tool', FILLED, { tool_name: 'browser_vault', tool_call_id: 'pay' }), row(6, 'assistant', 'Paid.')]
  }
  /** Something said on the other device, for which the whole chat is read again. */
  const readAgain = async () => {
    emit('message.start')
    saved = [...saved, row(7, 'user', 'Thanks'), row(8, 'assistant', 'Any time.')]
    complete('Any time.', 7, 8)
    await until(() => expect(shown()).toContain('you: Thanks'), 3000)
  }
  const USED = ['you: Buy the tickets', 'step', 'card: approved', 'agent: Paid.']

  it('used with your yes here stays said once the chat is read again', async () => {
    await press('Buy the tickets')
    took({ status: 'streaming', user_row_id: 3 })
    emit('message.start')
    emit('tool.start', { tool_id: 'pay', name: 'browser_vault' })
    asks()
    answerApproval(id, 'r1', 'once')
    paid()
    complete('Paid.', 3, 6)
    await shows(...USED)
    const card = getChat(id)!.items.find((i) => i.kind === 'approval')
    await readAgain()
    await shows(...USED, 'you: Thanks', 'agent: Any time.')
    expect(getChat(id)!.items.find((i) => i.kind === 'approval')).toBe(card)
  })

  it('used with your yes on another device is said here too, as it happens and once it’s opened again', async () => {
    emit('message.start')
    emit('tool.start', { tool_id: 'pay', name: 'browser_vault' })
    paid()
    await shows(...USED)
    complete('Paid.', 3, 6)
    await readAgain()
    await shows(...USED, 'you: Thanks', 'agent: Any time.')
    await openChat((id = `together-${n++}`), 'default')
    await shows(...USED, 'you: Thanks', 'agent: Any time.')
    expect(getChat(id)!.items.filter((i) => i.kind === 'approval')).toMatchObject([{ payment: { host: 'shop.example' } }])
  })
})
