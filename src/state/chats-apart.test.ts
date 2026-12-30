import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { answer, emit, history, reconnect, resume, rpc, submits } from './fake-hermes'
import { firstMessage, offerNote, projectNews } from '@shared/projects.ts'
import { along } from '@shared/routines.ts'

// What Murmur adds under your message for the agent goes beside your words, so Hermes knows which are yours: it sets up
// a routine you ask for without a card (docs/hermes/chat-protocol.md, §4.1). Then it keeps the two apart as well, and the
// chat reads as it did when they were one.

const { getChat, leaveChat, openChat, regenerate, send, wireChats } = await import('./chats')

const ASK = 'Remind me at 19:00 to take out the trash'
const whole = (words: string) => `${words}\n\n${along({ found: [], note: true })}`
/** Your message as a gateway saves it: your words, and beside them what the agent read. */
const saved = (id: number, words: string, read = whole(words)) => ({ id, role: 'user', timestamp: id, content: words, api_content: read })
const reply = (id: number, content: string) => ({ id, role: 'assistant', timestamp: id, content })
const yours = (id: string) => getChat(id)!.items.flatMap((i) => (i.kind === 'user' ? [i.text] : []))

let n = 0
let id = ''
const open = async (...rows: unknown[]) => {
  history(rows)
  await openChat((id = `apart-${++n}`), 'default')
}

beforeAll(() => wireChats())
beforeEach(() => {
  resume.mockImplementation(async () => ({ session_id: `${id}-1`, running: false }))
})
afterEach(() => {
  emit('message.complete', { status: 'complete' }, `${id}-1`)
  leaveChat(id)
})
const hears = (type: string, payload = {}) => emit(type, payload, `${id}-1`)

it('says which words are yours, as they’re sent and on Try again', async () => {
  await open()
  await send(id, ASK)
  expect(submits()).toEqual([expect.objectContaining({ text: whole(ASK), words: ASK })])
  hears('message.start')
  hears('message.complete', { text: 'Done.', status: 'complete' })
  await regenerate(id)
  expect(submits()[1]).toMatchObject({ text: whole(ASK), words: ASK })
})

it('reads back as you wrote it, and the agent isn’t told twice', async () => {
  await open(saved(1, ASK), reply(2, 'Done.'))
  expect(yours(id)).toEqual([ASK])
  await send(id, 'And remind me tomorrow too')
  expect(submits()).toEqual([expect.objectContaining({ text: 'And remind me tomorrow too', words: 'And remind me tomorrow too' })])
})

it('says what the chat has been told of its project, or of making one', async () => {
  const told = { project: 'kitchen', notes: 4, chats: 7, mates: 'atlas' }
  const place = { name: 'Kitchen', folder: '/kitchen', mates: [] }
  const more = [...projectNews(place, { notes: 'Budget is $18,000', how: false, elsewhere: [], told }), offerNote]
  await open(saved(1, 'Which oven?', `Which oven?\n\n${along({ found: [], more })}`), reply(2, 'The 60 cm one.'))
  expect(yours(id)).toEqual(['Which oven?'])
  expect(getChat(id)).toMatchObject({ offered: true, items: [{ knows: told }, {}] })
})

it('goes whole when an agent started the chat with it, also on Try again: its words aren’t yours', async () => {
  const from = { agent: 'atlas', chat: 'another' }
  const brief = firstMessage({ title: 'Bins', brief: ASK }, { project: 'home', name: 'Home', folder: '/home', mates: [] }, '', from, false)
  await open(saved(1, brief, brief), reply(2, 'Done.'))
  await regenerate(id)
  expect(submits()).toEqual([expect.objectContaining({ text: brief, words: undefined, truncate_before_row_id: 1 })])
  // The chat still begins with what the agent asked for.
  expect(getChat(id)!.items).toMatchObject([{ text: ASK, started: from }])
})

it('is there once as Hermes lists it, by your words alone, before it has answered the send', async () => {
  await open(saved(1, 'Plan my week', 'Plan my week'), reply(2, 'Monday: rest.'))
  rpc.mockImplementation((method, params) => (method === 'prompt.submit' ? new Promise(() => {}) : answer(method, params)))
  void send(id, ASK)
  await vi.waitFor(() => expect(submits()).toHaveLength(1))
  // It waits for another device's, which got in first.
  hears('session.info', { pending: [{ input_id: 'theirs', status: 'started', text: 'And Tuesday?' }, { input_id: 'mine', status: 'queued', text: ASK }] })
  expect(yours(id)).toEqual(['Plan my week', ASK])
})

it.each(['the end of its turn', 'what Hermes saved'])('is asked again whole when a restart cut it off, as %s says', async (told) => {
  vi.useFakeTimers()
  const STOPPED = 'Gateway shutting down: this turn was interrupted and will not be run again. Send your message again once Hermes is back.'
  try {
    const before = [saved(1, 'Hi', 'Hi'), reply(2, 'Hello.')]
    await open(...before)
    await send(id, ASK)
    hears('message.start')
    history([...before, saved(3, ASK), { ...reply(9, STOPPED), display_kind: 'failed_turn' }])
    // (The end doesn't say which row it was: Hermes's own rows do.)
    if (told === 'the end of its turn') hears('message.complete', { text: '', status: 'interrupted', warning: STOPPED })
    else {
      await vi.advanceTimersByTimeAsync(15_000)
      reconnect()
    }
    await vi.advanceTimersByTimeAsync(3000)
    expect(submits()).toEqual([
      expect.objectContaining({ text: whole(ASK), words: ASK }),
      expect.objectContaining({ text: whole(ASK), words: ASK, truncate_before_row_id: 3 }),
    ])
    expect(yours(id)).toEqual(['Hi', ASK])
  } finally {
    await vi.runOnlyPendingTimersAsync()
    vi.useRealTimers()
  }
})
