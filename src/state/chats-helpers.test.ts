import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ChatItem } from '@/features/chat/types'
import type { GatewayEvent } from '@/hermes/gateway'

// Helpers an agent sent off, as a chat reads them back however it was away
// for their return: with Hermes's summary folded into the message bringing
// them back, opened again after its connection was let go, far back in a long
// chat, or with no word back at all.

class HermesError extends Error {}

const get = vi.fn()
const resume = vi.fn()
const roster = vi.fn()
const submit = vi.fn()
const interrupt = vi.fn()
// No gateway translation, unless a test gives one (as before it was mocked: none to call).
const wireOf = vi.fn(async (): Promise<unknown> => {
  throw new TypeError('wireOf is not a function')
})
const events: ((ev: GatewayEvent) => void)[] = []
const states: ((state: string) => void)[] = []
vi.mock('@/hermes/rest', () => ({ api: { get: (path: string) => get(path) }, HermesError }))
vi.mock('@/hermes/gateway', () => ({
  gateway: {
    onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn),
    onRequest: () => {}, onModel: () => {},
    onState: (fn: (state: string) => void) => states.push(fn),
  },
  rpc: vi.fn(async (method: string, params: unknown) =>
    method === 'session.resume'
      ? resume()
      : method === 'subagent.roster'
        ? roster()
        : method === 'prompt.submit'
          ? submit(params)
          : method === 'subagent.interrupt'
            ? interrupt(params)
            : {},
  ),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: async () => {},
  whenRestarted: async () => {},
  wireOf: () => wireOf(),
}))
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, visibilityState: 'visible' })
vi.stubGlobal('window', {
  addEventListener: () => {},
  setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
  clearTimeout: (t: ReturnType<typeof setTimeout>) => clearTimeout(t),
})
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
})

const { continueHere, getChat, leaveChat, loadOlder, openChat, send, sendHidden, sendNext, stopHelper, undo, useChats, wireChats } =
  await import('./chats')
const { rpc } = await import('@/hermes/gateway')
const { Helpers } = await import('@/features/chat/helpers')
/** A time on a card, as words on it: "6s", "2m 46s". */
const CLOCK = />[^<]*\b\d+[smh]\b[^<]*</

/** Hermes's saved rows, newest `limit` of them `offset` back from the end, as its messages API pages them. */
const history = (messages: Row[]) =>
  get.mockImplementation(async (path: string) => {
    if (!path.includes('/messages')) throw new HermesError('404')
    const query = new URLSearchParams(path.split('?')[1])
    const limit = Number(query.get('limit') ?? 500)
    const offset = Number(query.get('offset') ?? 0)
    return { messages: messages.slice(Math.max(0, messages.length - offset - limit), messages.length - offset) }
  })
const reconnect = () => states.forEach((fn) => fn('open'))
const settle = () => vi.advanceTimersByTimeAsync(2000)

type Row = Record<string, unknown> & { id: number; role: string }

const CALL = JSON.stringify({ status: 'dispatched', delegation_id: 'deleg_1', goals: ['Read the reviews', 'Find the menu'], subagent_ids: ['sa-1', 'sa-2'] })
const REPORT = [
  '[ASYNC DELEGATION BATCH COMPLETE — deleg_1]',
  'A background fan-out unit you dispatched earlier — 2 subagent(s) — has finished; its consolidated results are below.',
  '',
  '--- ✓ TASK 1/2: Read the reviews  (status=completed, api_calls=3, 40.0s) ---',
  'Mostly glowing.',
  '',
  '--- ✓ TASK 2/2: Find the menu  (status=completed, api_calls=2, 30.0s) ---',
  'Tasting menu only.',
].join('\n')
const HANDOFF = '[CONTEXT COMPACTION — REFERENCE ONLY] Earlier turns were compacted into the summary below.\n\n## Goal\nDinner'
const END = '--- END OF CONTEXT SUMMARY — respond to the message below, not the summary above ---'

/** The agent sends two helpers off, from row `id` on. */
const sent = (id: number): Row[] => [
  { id, role: 'user', content: 'Look into Prado', timestamp: id },
  { id: id + 1, role: 'assistant', content: '', tool_calls: [{ id: `c${id}`, function: { name: 'delegate_task', arguments: '{}' } }], timestamp: id + 1 },
  { id: id + 2, role: 'tool', tool_call_id: `c${id}`, tool_name: 'delegate_task', content: CALL, timestamp: id + 2 },
  { id: id + 3, role: 'assistant', content: 'Two helpers are on it.', timestamp: id + 3 },
]
/** They're back: the wake, as Hermes saves it, and the agent's answer. */
const backAt = (id: number, wake: Partial<Row> = {}): Row[] => [
  {
    id,
    role: 'user',
    content: REPORT,
    display_kind: 'async_delegation_complete',
    display_metadata: { display_text: 'Subagent Task Completed: Read the reviews' },
    timestamp: id + 70,
    ...wake,
  },
  { id: id + 1, role: 'assistant', content: 'Both are back: book it.', timestamp: id + 71 },
]

const helpers = (id: string) => getChat(id)!.items.flatMap((i) => (i.kind === 'helper' ? [i.status] : []))
const said = (items: ChatItem[]) =>
  items.flatMap((i) =>
    i.kind === 'user' || i.kind === 'assistant' ? [`${i.kind}: ${i.text}`] : i.kind === 'wake' ? [`wake: ${i.reason}`] : i.kind === 'compaction' ? ['summarized'] : [],
  )

beforeAll(() => wireChats())
beforeEach(() => {
  vi.useFakeTimers()
  get.mockReset()
  resume.mockReset().mockResolvedValue({ session_id: 'rt-1' })
  roster.mockReset().mockResolvedValue({ sessions: [] })
  submit.mockReset().mockResolvedValue({})
  interrupt.mockReset().mockResolvedValue({ found: true })
})
afterEach(() => {
  // Off screen: a reconnect in a later test lets them go rather than attaching them again.
  for (const id of Object.keys(useChats.getState().chats)) leaveChat(id)
  vi.useRealTimers()
})

describe('helpers back in a message Hermes folded its summary into', () => {
  // Hermes 1.0's messages API shows the message without the summary, and without its mark.
  const folded = backAt(5, { content: `${HANDOFF}\n\n${END}\n\n${REPORT}`, display_content: REPORT, display_kind: undefined })

  it('are back, the message is no message of yours, and the summary is a step', async () => {
    history([...sent(1), ...folded])
    await openChat('folded', 'default')
    await settle()
    expect(helpers('folded')).toEqual(['done', 'done'])
    expect(said(getChat('folded')!.items)).toEqual([
      'user: Look into Prado',
      'assistant: Two helpers are on it.',
      'wake: helpers',
      'summarized',
      'assistant: Both are back: book it.',
    ])
  })

  it('read the same from a Hermes that keeps its mark, and shows the message as only what it said', async () => {
    // As the Umbrel image's Hermes reads it back: marked still, with Hermes's flag where the summary was.
    history([...sent(1), ...backAt(5, { content: REPORT, display_content: REPORT, _compressed_summary: true })])
    await openChat('marked', 'default')
    await settle()
    expect(helpers('marked')).toEqual(['done', 'done'])
    expect(said(getChat('marked')!.items).slice(2)).toEqual(['wake: helpers', 'summarized', 'assistant: Both are back: book it.'])
  })
})

describe('helpers back in a message Hermes saved again bare when it summarized the chat', () => {
  it('are back, and the message is no message of yours', async () => {
    // Hermes 1.0 can save the messages it keeps with no mark or notes, its summary a message of its own.
    const summary = { id: 5, role: 'assistant', content: HANDOFF, display_kind: 'hidden', _compressed_summary: true, timestamp: 60 }
    history([...sent(1), summary, ...backAt(6, { display_kind: undefined, display_metadata: undefined })])
    await openChat('bare', 'default')
    await settle()
    expect(helpers('bare')).toEqual(['done', 'done'])
    expect(said(getChat('bare')!.items)).toEqual([
      'user: Look into Prado',
      'assistant: Two helpers are on it.',
      'summarized',
      'wake: helpers',
      'assistant: Both are back: book it.',
    ])
  })
})

describe('helpers back in a wake Hermes joined your next message onto', () => {
  // Nothing answered the wake, and you wrote next: Hermes 1.0 makes the two one message under the wake's
  // id, unmarked on purpose, listing yours (`absorbed_message_uids`). A summary saves it so, as the agent
  // had it: often in place of both (the messages a summary keeps are moved on), or beside the wake.
  const summary = { id: 7, role: 'assistant', content: HANDOFF, display_kind: 'hidden', _compressed_summary: true, timestamp: 60 }
  const notes = { display_text: 'Subagent Tasks Completed: Prado (2 tasks)', delegation_id: 'deleg_1', task_count: 2 }
  const joined = (extra: Partial<Row> = {}): Row => ({
    id: 8,
    role: 'user',
    content: `${REPORT}\n\nBook it`,
    display_metadata: notes,
    message_uid: 'uid-wake',
    absorbed_message_uids: '["uid-yours"]',
    timestamp: 75,
    ...extra,
  })
  const reply: Row = { id: 9, role: 'assistant', content: 'Booked for eight.', timestamp: 76 }
  const yours = (id: string) => getChat(id)!.items.flatMap((i) => (i.kind === 'user' ? [i.text] : []))

  it('are back, and your message is yours, with none of the report in it', async () => {
    // As the Umbrel image's Hermes saves it (the wake's notes kept), and as Hermes 1.0 does without it.
    for (const [id, row] of [['joined', joined()], ['joined-bare', joined({ display_metadata: null })]] as const) {
      history([...sent(1), summary, row, reply])
      await openChat(id, 'default')
      await settle()
      expect(helpers(id)).toEqual(['done', 'done'])
      expect(said(getChat(id)!.items)).toEqual([
        'user: Look into Prado',
        'assistant: Two helpers are on it.',
        'summarized',
        'wake: helpers',
        'user: Book it',
        'assistant: Booked for eight.',
      ])
      expect(getChat(id)!.items.flatMap((i) => (i.kind === 'helper' ? [i.summary] : []))).toEqual(['Mostly glowing.', undefined])
    }
  })

  it('are back once, where Hermes keeps the wake on its own beside it', async () => {
    const wake = { ...backAt(5, { display_metadata: notes, active: 0, compacted: 1 })[0], timestamp: 75 }
    history([...sent(1), wake, summary, joined(), reply])
    await openChat('beside', 'default')
    await settle()
    expect(helpers('beside')).toEqual(['done', 'done'])
    expect(said(getChat('beside')!.items).slice(2)).toEqual(['wake: helpers', 'summarized', 'user: Book it', 'assistant: Booked for eight.'])
  })

  it('are back, your message yours, with the summary folded into it', async () => {
    const carrier = joined({ content: `${HANDOFF}\n\n${END}\n\n${REPORT}\n\nBook it`, display_content: `${REPORT}\n\nBook it`, _compressed_summary: true })
    history([...sent(1), carrier, reply])
    await openChat('joined-folded', 'default')
    await settle()
    expect(helpers('joined-folded')).toEqual(['done', 'done'])
    expect(yours('joined-folded')).toEqual(['Look into Prado', 'Book it'])
    expect(said(getChat('joined-folded')!.items).slice(2)).toEqual(['wake: helpers', 'user: Book it', 'summarized', 'assistant: Booked for eight.'])
  })

  it('show your message once, where Hermes keeps it on its own too', async () => {
    // Your message as you sent it, kept beside the joined copy (`include_compacted`): drawn once, from there.
    const mine: Row = { id: 6, role: 'user', content: 'Book it', message_uid: 'uid-yours', active: 0, compacted: 1, timestamp: 75.5 }
    const carrier = joined({ content: `${HANDOFF}\n\n${END}\n\n${REPORT}\n\nBook it`, display_content: `${REPORT}\n\nBook it`, _compressed_summary: true })
    history([...sent(1), carrier, mine, reply])
    await openChat('kept-folded', 'default')
    await settle()
    expect(helpers('kept-folded')).toEqual(['done', 'done'])
    expect(said(getChat('kept-folded')!.items).slice(2)).toEqual(['wake: helpers', 'summarized', 'user: Book it', 'assistant: Booked for eight.'])
    // And with the wake kept on its own too, the joined copy draws nothing.
    const wake = { ...backAt(5, { display_metadata: notes, message_uid: 'uid-wake', active: 0, compacted: 1 })[0], timestamp: 75 }
    history([...sent(1), wake, mine, summary, joined({ id: 9 }), { ...reply, id: 10 }])
    await openChat('kept-both', 'default')
    await settle()
    expect(said(getChat('kept-both')!.items).slice(2)).toEqual(['wake: helpers', 'user: Book it', 'summarized', 'assistant: Booked for eight.'])
  })

  it('are undone from your message, where this page didn’t see it saved', async () => {
    const rewind = vi.fn(async () => ({}))
    wireOf.mockImplementation(async () => ({ rewind }))
    try {
      history([...sent(1), summary, joined(), reply])
      await openChat('undo-joined', 'default')
      await settle()
      const items = getChat('undo-joined')!.items.map((i) => (i.kind === 'user' ? { ...i, rowId: undefined } : i))
      useChats.setState((s) => ({ chats: { ...s.chats, 'undo-joined': { ...s.chats['undo-joined'], items } } }))
      // Hermes keeps it one message with the wake: that one, not the message of yours before it.
      expect(await undo('undo-joined')).toBe('Book it')
      expect(rewind).toHaveBeenCalledWith('rt-1', 8)
    } finally {
      wireOf.mockReset().mockRejectedValue(new TypeError('wireOf is not a function'))
    }
  })

  it('are copied as your message, without the report, by a Hermes that can’t copy a chat itself', async () => {
    const created = vi.fn(async (_: unknown) => ({ stored_session_id: 'copied' }))
    const was = vi.mocked(rpc).getMockImplementation()!
    wireOf.mockImplementation(async () => undefined)
    vi.mocked(rpc).mockImplementation(async (method: string, params?: Record<string, unknown>) => {
      if (method === 'session.branch_stored') throw Object.assign(new Error('no such method'), { code: -32601 })
      return method === 'session.create' ? created(params) : was(method, params)
    })
    try {
      history([...sent(1), summary, joined(), reply])
      await openChat('copy-joined', 'default')
      await settle()
      await continueHere('copy-joined')
      expect(created.mock.calls[0][0]).toMatchObject({
        messages: [
          { role: 'user', content: 'Look into Prado' },
          { role: 'assistant', content: 'Two helpers are on it.' },
          { role: 'user', content: 'Book it' },
          { role: 'assistant', content: 'Booked for eight.' },
        ],
      })
    } finally {
      vi.mocked(rpc).mockImplementation(was)
      wireOf.mockReset().mockRejectedValue(new TypeError('wireOf is not a function'))
    }
  })
})

describe('a chat opened again after its connection was let go', () => {
  it('reads what was said meanwhile, its helpers back among it', async () => {
    roster.mockResolvedValue({ sessions: [{ session_id: 'away', subagents: 2, tasks: [{ subagent_id: 'sa-1' }, { subagent_id: 'sa-2' }] }] })
    history(sent(1))
    await openChat('away', 'default')
    await settle()
    expect(helpers('away')).toEqual(['running', 'running'])
    // Off to another chat; the connection drops and comes back, and this one is let go.
    leaveChat('away')
    reconnect()
    await settle()
    expect(getChat('away')!.runtimeId).toBeUndefined()
    // Meanwhile they came back, and the agent answered.
    history([...sent(1), ...backAt(5)])
    roster.mockResolvedValue({ sessions: [] })
    resume.mockResolvedValue({ session_id: 'rt-2' })
    await openChat('away', 'default')
    await settle()
    expect(helpers('away')).toEqual(['done', 'done'])
    expect(said(getChat('away')!.items).slice(-2)).toEqual(['wake: helpers', 'assistant: Both are back: book it.'])
  })
})

describe('a chat read just before it was back on the connection', () => {
  // A connection slow to open, or a Hermes restarting: the chat is read, and only later attached.
  it('reads what came back meanwhile', async () => {
    history(sent(1))
    resume.mockImplementation(async () => {
      history([...sent(1), ...backAt(5)])
      return { session_id: 'rt-late' }
    })
    await openChat('late', 'default')
    await settle()
    expect(helpers('late')).toEqual(['done', 'done'])
    expect(said(getChat('late')!.items).slice(-2)).toEqual(['wake: helpers', 'assistant: Both are back: book it.'])
  })

  it('reads what came back meanwhile, as the agent answers it', async () => {
    history(sent(1))
    resume.mockImplementation(async () => {
      history([...sent(1), backAt(5)[0]])
      return { session_id: 'rt-answering', running: true }
    })
    await openChat('answering', 'default')
    await settle()
    expect(helpers('answering')).toEqual(['done', 'done'])
    expect(said(getChat('answering')!.items).at(-1)).toBe('wake: helpers')
  })
})

describe('a chat open as Hermes comes back from a restart', () => {
  // Back up, Hermes wakes the agent with how its helpers went, and this page hears only the reply's end.
  it('reads the turn whose start never got here', async () => {
    roster.mockResolvedValue({ sessions: [{ session_id: 'open', subagents: 2, tasks: [{ subagent_id: 'sa-1' }, { subagent_id: 'sa-2' }] }] })
    history(sent(1))
    await openChat('open', 'default')
    await settle()
    expect(helpers('open')).toEqual(['running', 'running'])
    history([...sent(1), ...backAt(5)])
    const payload = { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }
    events.forEach((fn) => fn({ type: 'message.complete', session_id: 'rt-1', payload } as GatewayEvent))
    await settle()
    expect(helpers('open')).toEqual(['done', 'done'])
    expect(said(getChat('open')!.items).slice(-2)).toEqual(['wake: helpers', 'assistant: Both are back: book it.'])
  })
})

describe('helpers sent far back in a long chat', () => {
  it('are back when an older page is read, though they came back pages later', async () => {
    // Sent, then 1200 rows before they're back: the call is three pages from the end.
    const chatter: Row[] = Array.from({ length: 1200 }, (_, n) => ({ id: 10 + n, role: n % 2 ? 'assistant' : 'user', content: `Line ${n}`, timestamp: 10 + n }))
    history([...sent(1), ...chatter, ...backAt(2000)])
    await openChat('long', 'default')
    await settle()
    await loadOlder('long')
    await loadOlder('long')
    await settle()
    expect(said(getChat('long')!.items)[0]).toBe('user: Look into Prado')
    expect(helpers('long')).toEqual(['done', 'done'])
  })
})

describe('helpers with no word back', () => {
  it('are out working while Hermes has them at work', async () => {
    roster.mockResolvedValue({ sessions: [{ session_id: 'working', subagents: 1, tasks: [{ subagent_id: 'sa-2' }] }] })
    history(sent(1))
    await openChat('working', 'default')
    await settle()
    expect(helpers('working')).toEqual(['running', 'running'])
  })

  it('are out working as the turn that sends them goes on, read back mid-turn', async () => {
    // The call is saved, the turn isn't over: Hermes may not have them on its books yet.
    history(sent(1).slice(0, 3))
    resume.mockResolvedValue({ session_id: 'rt-1', running: true })
    await openChat('mid-turn', 'default')
    await settle()
    expect(helpers('mid-turn')).toEqual(['running', 'running'])
  })

  it('aren’t out working, nor not, before Hermes says', async () => {
    let answer!: (roster: unknown) => void
    roster.mockReturnValue(new Promise((resolve) => (answer = resolve)))
    history(sent(1))
    await openChat('asking', 'default')
    await settle()
    expect(helpers('asking')).toEqual(['unasked', 'unasked'])
    answer({ sessions: [{ session_id: 'asking', subagents: 2, tasks: [{ subagent_id: 'sa-1' }, { subagent_id: 'sa-2' }] }] })
    await settle()
    expect(helpers('asking')).toEqual(['running', 'running'])
  })

  it('haven’t been heard from once Hermes has none at work, until they are', async () => {
    history(sent(1))
    await openChat('quiet', 'default')
    await settle()
    expect(helpers('quiet')).toEqual(['unheard', 'unheard'])
  })

  it('aren’t vouched for by a Hermes that can’t say, nor called out working or given up on while it can’t be asked', async () => {
    roster.mockRejectedValue(Object.assign(new Error('Method not found'), { code: -32601 }))
    history(sent(1))
    await openChat('older', 'default')
    await settle()
    expect(helpers('older')).toEqual(['unheard', 'unheard'])
    roster.mockRejectedValue(new Error('socket closed'))
    history(sent(1))
    await openChat('unreachable', 'default')
    await settle()
    expect(helpers('unreachable')).toEqual(['unasked', 'unasked'])
  })
})

// ── How often Hermes is asked, and when ─────────────────────────────────────

/** Reads of a page of the chat, and looks at only its newest message. */
const reads = () => get.mock.calls.filter(([p]) => String(p).includes('/messages') && !String(p).includes('limit=1&')).length
const probes = () => get.mock.calls.filter(([p]) => String(p).includes('/messages') && String(p).includes('limit=1&')).length
const asks = () => roster.mock.calls.length
const AT_WORK = (chat: string) => ({ sessions: [{ session_id: chat, subagents: 2, tasks: [{ subagent_id: 'sa-1' }, { subagent_id: 'sa-2' }] }] })
const refused = () => Object.assign(new Error('session busy'), { code: 4009 })
const emit = (type: string, payload: Record<string, unknown> = {}, sid = 'rt-1') =>
  events.forEach((fn) => fn({ type, session_id: sid, payload } as unknown as GatewayEvent))
const plain = (id: number, role: string, content: string): Row => ({ id, role, content, timestamp: id })
const held = () => {
  let done!: (res: unknown) => void
  resume.mockReturnValue(new Promise((resolve) => (done = resolve)))
  return (res: unknown) => done(res)
}

describe('helpers read back, asked about once the chat is on', () => {
  it('Hermes is asked only once it’s known whether a turn is under way, and then once', async () => {
    let attached = false
    // (What Hermes would have said before the chat was on is out of date by the time it is.)
    roster.mockImplementation(async () => (attached ? { sessions: [] } : AT_WORK('ask-after')))
    history(sent(1))
    const done = held()
    const opening = openChat('ask-after', 'default')
    await vi.advanceTimersByTimeAsync(10)
    // You send while it attaches.
    void send('ask-after', 'hello').catch(() => {})
    await vi.advanceTimersByTimeAsync(10)
    expect(asks()).toBe(0)
    expect(helpers('ask-after')).toEqual(['unasked', 'unasked'])
    attached = true
    done({ session_id: 'rt-after', running: true })
    await opening
    await settle()
    expect(asks()).toBe(1)
    expect(helpers('ask-after')).toEqual(['unheard', 'unheard'])
  })

  it('a turn under way’s helpers are out working, though Hermes turned the chat away at first', async () => {
    // Read mid-turn: the call is saved, and Hermes may not have them on its books yet.
    history(sent(1).slice(0, 3))
    resume.mockRejectedValueOnce(refused()).mockResolvedValue({ session_id: 'rt-refused', running: true })
    void openChat('refused', 'default')
    await vi.advanceTimersByTimeAsync(5000)
    expect(resume).toHaveBeenCalledTimes(2)
    expect(getChat('refused')!.status).not.toBe('idle')
    expect(helpers('refused')).toEqual(['running', 'running'])
  })

  it('a turn under way’s helpers aren’t out working, nor not, before it’s known the turn is', async () => {
    history(sent(1).slice(0, 3))
    const done = held()
    const opening = openChat('unknown', 'default')
    await vi.advanceTimersByTimeAsync(100)
    expect(asks()).toBe(0)
    expect(helpers('unknown')).toEqual(['unasked', 'unasked'])
    done({ session_id: 'rt-unknown', running: true })
    await opening
    await settle()
    expect(helpers('unknown')).toEqual(['running', 'running'])
  })

  it('what Hermes said before the chat got back on again is asked again after', async () => {
    history(sent(1))
    let answer!: (roster: unknown) => void
    roster.mockReturnValueOnce(new Promise((resolve) => (answer = resolve))).mockResolvedValue({ sessions: [] })
    resume.mockResolvedValue({ session_id: 'rt-reask' })
    await openChat('reask', 'default')
    await vi.advanceTimersByTimeAsync(10)
    expect(asks()).toBe(1)
    // The connection drops and comes back as Hermes answers; meanwhile the helpers came back.
    reconnect()
    await settle()
    answer(AT_WORK('reask'))
    await settle()
    expect(helpers('reask')).toEqual(['unheard', 'unheard'])
  })

  it('a turn under way’s helpers aren’t given up on when an older page is read as it attaches', async () => {
    const chatter: Row[] = Array.from({ length: 600 }, (_, n) => ({ id: 10 + n, role: n % 2 ? 'assistant' : 'user', content: `Line ${n}`, timestamp: 10 + n }))
    history([...chatter, ...sent(1000).slice(0, 3)])
    const done = held()
    const opening = openChat('older-mid', 'default')
    await vi.advanceTimersByTimeAsync(10)
    await loadOlder('older-mid')
    await vi.advanceTimersByTimeAsync(10)
    expect(helpers('older-mid')).toEqual(['unasked', 'unasked'])
    done({ session_id: 'rt-older-mid', running: true })
    await opening
    await settle()
    expect(helpers('older-mid')).toEqual(['running', 'running'])
  })
})

describe('opening a chat', () => {
  it('with no helpers out reads it once, and looks once for anything newer', async () => {
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello')])
    await openChat('none-out', 'default')
    await settle()
    expect([reads(), probes(), asks()]).toEqual([1, 1, 0])
  })

  it('with old helpers out reads it once, and asks Hermes about them once', async () => {
    history([...sent(1), plain(10, 'user', 'later'), plain(11, 'assistant', 'ok')])
    await openChat('old-out', 'default')
    await settle()
    expect(helpers('old-out')).toEqual(['unheard', 'unheard'])
    expect([reads(), probes(), asks()]).toEqual([1, 1, 1])
  })

  it('opened again after it was let go, with nothing new, reads nothing again', async () => {
    history([...sent(1), plain(10, 'user', 'later'), plain(11, 'assistant', 'ok')])
    await openChat('old-again', 'default')
    await settle()
    leaveChat('old-again')
    reconnect()
    await settle()
    expect(getChat('old-again')!.runtimeId).toBeUndefined()
    get.mockClear()
    roster.mockClear()
    await openChat('old-again', 'default')
    await settle()
    expect([reads(), probes(), asks()]).toEqual([0, 1, 1])
  })

  it('mid-turn, with old helpers out, reads it once', async () => {
    history([...sent(1), plain(10, 'user', 'later')])
    resume.mockResolvedValue({ session_id: 'rt-busy-out', running: true })
    await openChat('busy-out', 'default')
    await vi.advanceTimersByTimeAsync(10_000)
    expect([reads(), probes(), asks()]).toEqual([1, 1, 1])
  })

  it('tried again after Hermes turned it away, reads a turn that came meanwhile', async () => {
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello')])
    resume.mockImplementationOnce(async () => {
      // From your phone, meanwhile.
      history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello'), plain(3, 'user', 'from phone'), plain(4, 'assistant', 'answered')])
      throw refused()
    })
    resume.mockResolvedValue({ session_id: 'rt-retry' })
    void openChat('retry', 'default')
    await vi.advanceTimersByTimeAsync(5000)
    expect(resume).toHaveBeenCalledTimes(2)
    expect(said(getChat('retry')!.items).slice(-2)).toEqual(['user: from phone', 'assistant: answered'])
  })

  it('tried again after Hermes turned it away, reads the answer to a message already shown', async () => {
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello'), plain(3, 'user', 'and then?')])
    resume.mockImplementationOnce(async () => {
      history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello'), plain(3, 'user', 'and then?'), plain(4, 'assistant', 'then this')])
      throw refused()
    })
    resume.mockResolvedValue({ session_id: 'rt-retry-reply' })
    void openChat('retry-reply', 'default')
    await vi.advanceTimersByTimeAsync(5000)
    expect(said(getChat('retry-reply')!.items)).toEqual(['user: hi', 'assistant: hello', 'user: and then?', 'assistant: then this'])
  })

  it('opened again after it was let go, reads the answer to a message already shown', async () => {
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello'), plain(3, 'user', 'and then?')])
    await openChat('again-reply', 'default')
    await settle()
    leaveChat('again-reply')
    reconnect()
    await settle()
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello'), plain(3, 'user', 'and then?'), plain(4, 'assistant', 'then this')])
    await openChat('again-reply', 'default')
    await settle()
    expect(said(getChat('again-reply')!.items).at(-1)).toBe('assistant: then this')
  })
})

describe('helpers that came in with a turn this page didn’t see start', () => {
  it('are asked about when its end brings them in', async () => {
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello')])
    resume.mockResolvedValue({ session_id: 'rt-ended' })
    await openChat('ended', 'default')
    await settle()
    roster.mockResolvedValue(AT_WORK('ended'))
    // Meanwhile (Hermes restarting, its events lost) a turn sent helpers, and another was answered.
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello'), ...sent(3), plain(7, 'user', 'and?'), plain(8, 'assistant', 'waiting on them')])
    emit('message.complete', { status: 'complete', text: 'waiting on them', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8 } }, 'rt-ended')
    await settle()
    expect(said(getChat('ended')!.items).at(-1)).toBe('assistant: waiting on them')
    expect(helpers('ended')).toEqual(['running', 'running'])
  })

  it('are asked about when its start brings them in', async () => {
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello')])
    resume.mockResolvedValue({ session_id: 'rt-started' })
    await openChat('started', 'default')
    await settle()
    roster.mockResolvedValue(AT_WORK('started'))
    history([plain(1, 'user', 'hi'), plain(2, 'assistant', 'hello'), ...sent(3), plain(7, 'user', 'and?')])
    emit('message.start', {}, 'rt-started')
    await settle()
    expect(said(getChat('started')!.items).at(-1)).toBe('user: and?')
    expect(helpers('started')).toEqual(['running', 'running'])
  })

  it('are no longer out working once Hermes has none at work, though you sent as the chat came back on', async () => {
    roster.mockResolvedValue(AT_WORK('fresher'))
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-fresher' })
    await openChat('fresher', 'default')
    await settle()
    expect(helpers('fresher')).toEqual(['running', 'running'])
    // The connection drops; meanwhile they came back and the agent answered.
    history([...sent(1), ...backAt(5)])
    roster.mockResolvedValue({ sessions: [] })
    const done = held()
    reconnect()
    await vi.advanceTimersByTimeAsync(10)
    void send('fresher', 'what now?').catch(() => {})
    await vi.advanceTimersByTimeAsync(10)
    done({ session_id: 'rt-fresher' })
    await settle()
    expect(helpers('fresher')).toEqual(['unheard', 'unheard'])
  })
})

describe('a wake that ends while a message of yours waits on Hermes', () => {
  it('Hermes holding your message for after it: the wake comes in, and your message keeps no row of the wake’s', async () => {
    roster.mockResolvedValue(AT_WORK('queued'))
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-queued' })
    await openChat('queued', 'default')
    await settle()
    expect(helpers('queued')).toEqual(['running', 'running'])
    // Hermes has just started the wake's turn: your message waits for after it.
    submit.mockResolvedValue({ status: 'queued' })
    await send('queued', 'And the wine list?')
    emit('message.start', {}, 'rt-queued')
    emit('message.delta', { text: 'Both are back: book it.' }, 'rt-queued')
    history([...sent(1), ...backAt(5)])
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, 'rt-queued')
    await settle()
    const mine = getChat('queued')!.items.find((i) => i.kind === 'user' && i.text === 'And the wine list?')
    expect(mine && mine.kind === 'user' && mine.rowId).toBeUndefined()
    expect(said(getChat('queued')!.items)).toEqual([
      'user: Look into Prado',
      'assistant: Two helpers are on it.',
      'wake: helpers',
      'assistant: Both are back: book it.',
      'user: And the wine list?',
    ])
    expect(helpers('queued')).toEqual(['done', 'done'])
    // Then Hermes answers yours, as a turn of its own.
    history([...sent(1), ...backAt(5), plain(7, 'user', 'And the wine list?'), plain(8, 'assistant', 'Natural wines.')])
    emit('message.start', {}, 'rt-queued')
    await settle()
    emit('message.complete', { status: 'complete', text: 'Natural wines.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8 } }, 'rt-queued')
    await settle()
    expect(said(getChat('queued')!.items).slice(-3)).toEqual(['assistant: Both are back: book it.', 'user: And the wine list?', 'assistant: Natural wines.'])
    expect(rowOfMine('queued', 'And the wine list?')).toBe(7)
  })

  it('Ask next: the message sent as your reply ends keeps no row of the wake that came first', async () => {
    roster.mockResolvedValue(AT_WORK('ask-next'))
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-next' })
    await openChat('ask-next', 'default')
    await settle()
    submit.mockResolvedValue({ status: 'streaming', user_row_id: 5 })
    await send('ask-next', 'Book it')
    emit('message.start', {}, 'rt-next')
    emit('message.delta', { text: 'Booking.' }, 'rt-next')
    await sendNext('ask-next', 'And the wine list?')
    // Your reply ends and the waiting message goes; Hermes runs the helpers' wake first.
    submit.mockResolvedValue({ status: 'queued' })
    emit('message.complete', { status: 'complete', text: 'Booking.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, 'rt-next')
    await vi.advanceTimersByTimeAsync(10)
    emit('message.start', {}, 'rt-next')
    emit('message.delta', { text: 'Both are back.' }, 'rt-next')
    history([...sent(1), plain(5, 'user', 'Book it'), plain(6, 'assistant', 'Booking.'), ...backAt(7)])
    emit('message.complete', { status: 'complete', text: 'Both are back.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8 } }, 'rt-next')
    await settle()
    const mine = getChat('ask-next')!.items.find((i) => i.kind === 'user' && i.text === 'And the wine list?')
    expect(mine && mine.kind === 'user' && mine.rowId).toBeUndefined()
    expect(said(getChat('ask-next')!.items).slice(-4)).toEqual(['assistant: Booking.', 'wake: helpers', 'assistant: Both are back.', 'user: And the wine list?'])
  })

  const rowOfMine = (id: string, text: string) => {
    const mine = getChat(id)!.items.find((i) => i.kind === 'user' && i.text === text)
    return mine?.kind === 'user' ? mine.rowId : null
  }

  it('a gateway Hermes taking every message queued: yours takes its row as its own turn ends, with no read', async () => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-admitted' })
    await openChat('admitted', 'default')
    await settle()
    get.mockClear()
    // Nothing under way: it's admitted, and run straight away.
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-1' })
    await send('admitted', 'And the wine list?')
    emit('message.start', {}, 'rt-admitted')
    emit('message.delta', { text: 'Natural wines.' }, 'rt-admitted')
    history([...sent(1), plain(5, 'user', 'And the wine list?'), plain(6, 'assistant', 'Natural wines.')])
    emit('message.complete', { status: 'complete', text: 'Natural wines.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, 'rt-admitted')
    await settle()
    expect(rowOfMine('admitted', 'And the wine list?')).toBe(5)
    expect(reads()).toBe(0)
  })

  it('Ask next, Hermes still wrapping the reply up: the message it held takes its row as its own turn ends, named, with no read', async () => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-wrapping' })
    await openChat('wrapping', 'default')
    await settle()
    submit.mockResolvedValue({ status: 'streaming', user_row_id: 5 })
    await send('wrapping', 'Book it')
    emit('message.start', {}, 'rt-wrapping')
    emit('message.delta', { text: 'Booking.' }, 'rt-wrapping')
    await sendNext('wrapping', 'And the wine list?')
    submit.mockResolvedValue({ status: 'queued', submission_id: 'sub-7' })
    emit('message.complete', { status: 'complete', text: 'Booking.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, 'rt-wrapping')
    await vi.advanceTimersByTimeAsync(10)
    emit('message.start', {}, 'rt-wrapping')
    emit('message.delta', { text: 'Natural wines.' }, 'rt-wrapping')
    history([...sent(1), plain(5, 'user', 'Book it'), plain(6, 'assistant', 'Booking.'), plain(7, 'user', 'And the wine list?'), plain(8, 'assistant', 'Natural wines.')])
    get.mockClear()
    emit('message.complete', { status: 'complete', text: 'Natural wines.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8, submission_id: 'sub-7' } }, 'rt-wrapping')
    await settle()
    expect(rowOfMine('wrapping', 'And the wine list?')).toBe(7)
    expect(reads()).toBe(0)
  })

  it('a gateway Hermes waking the agent as you send, its start not here yet: the wake is read in, and yours takes only its own row', async () => {
    roster.mockResolvedValue(AT_WORK('racing'))
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-racing' })
    await openChat('racing', 'default')
    await settle()
    expect(helpers('racing')).toEqual(['running', 'running'])
    // The wake's turn has begun on Hermes; its start reaches the page only after your submit is answered.
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-9', submission_id: 'sub-mine' })
    await send('racing', 'And the wine list?')
    emit('message.start', {}, 'rt-racing')
    emit('message.delta', { text: 'Both are back: book it.' }, 'rt-racing')
    roster.mockResolvedValue({ sessions: [] })
    history([...sent(1), ...backAt(5)])
    get.mockClear()
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, 'rt-racing')
    await settle()
    expect(rowOfMine('racing', 'And the wine list?')).toBeUndefined()
    expect(reads()).toBe(1)
    expect(said(getChat('racing')!.items).slice(-3)).toEqual(['wake: helpers', 'assistant: Both are back: book it.', 'user: And the wine list?'])
    expect(helpers('racing')).toEqual(['done', 'done'])
    // Then yours, named. (On a page idle since the wake, its start looks begun elsewhere.)
    emit('message.start', {}, 'rt-racing')
    emit('message.delta', { text: 'Natural wines.' }, 'rt-racing')
    await settle()
    history([...sent(1), ...backAt(5), plain(7, 'user', 'And the wine list?'), plain(8, 'assistant', 'Natural wines.')])
    get.mockClear()
    emit('message.complete', { status: 'complete', text: 'Natural wines.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8, submission_id: 'sub-mine' } }, 'rt-racing')
    await settle()
    expect(rowOfMine('racing', 'And the wine list?')).toBe(7)
    expect(reads()).toBe(0)
    expect(said(getChat('racing')!.items).filter((s) => s === 'user: And the wine list?')).toHaveLength(1)
    expect(said(getChat('racing')!.items).slice(-2)).toEqual(['user: And the wine list?', 'assistant: Natural wines.'])
  })

  it('Hermes taking your message into the turn under way: it takes neither that turn’s row nor a later one’s', async () => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-steered' })
    await openChat('steered-in', 'default')
    await settle()
    submit.mockResolvedValue({ status: 'steered' })
    await send('steered-in', 'Shorter, please')
    emit('message.start', {}, 'rt-steered')
    history([...sent(1), ...backAt(5)])
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, 'rt-steered')
    await settle()
    expect(rowOfMine('steered-in', 'Shorter, please')).toBeUndefined()
    // A turn whose start never got here (Hermes restarting, say): only its end.
    history([...sent(1), ...backAt(5), plain(9, 'user', 'From the phone'), plain(10, 'assistant', 'Hello phone.')])
    emit('message.complete', { status: 'complete', text: 'Hello phone.', persisted_turn: { user_row_id: 9, final_assistant_row_id: 10 } }, 'rt-steered')
    await settle()
    expect(rowOfMine('steered-in', 'Shorter, please')).not.toBe(9)
  })
})

describe('a turn of a widget’s', () => {
  it('ends without the chat being read again', async () => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-widget' })
    await openChat('widget', 'default')
    await settle()
    // A reply stopped earlier: its note lives only on this page.
    submit.mockResolvedValue({ status: 'streaming', user_row_id: 5 })
    await send('widget', 'Think it over')
    emit('message.start', {}, 'rt-widget')
    emit('message.delta', { text: 'Thinking about' }, 'rt-widget')
    emit('message.complete', { status: 'interrupted', text: 'Thinking about' }, 'rt-widget')
    await settle()
    get.mockClear()
    roster.mockClear()
    submit.mockResolvedValue({ status: 'streaming', user_row_id: 7 })
    expect(await sendHidden('widget', '{"widget":"pick","value":"Tuesday"}')).toBe(true)
    emit('message.start', {}, 'rt-widget')
    emit('message.delta', { text: 'Tuesday it is.' }, 'rt-widget')
    // Hermes names the hidden message as what the turn answered.
    emit('message.complete', { status: 'complete', text: 'Tuesday it is.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8 } }, 'rt-widget')
    await settle()
    expect(reads()).toBe(0)
    expect(getChat('widget')!.items.some((i) => i.kind === 'notice' && i.text === 'Stopped')).toBe(true)
  })

  // Hermes 1.0 takes it without naming its row: only the turn's end does.
  const widgetTurn = async (id: string) => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: `rt-${id}` })
    await openChat(id, 'default')
    await settle()
    get.mockClear()
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-1' })
    expect(await sendHidden(id, '{"widget":"pick","value":"Tuesday"}')).toBe(true)
    emit('message.start', {}, `rt-${id}`)
    emit('message.delta', { text: 'Tuesday it is.' }, `rt-${id}`)
    emit('message.complete', { status: 'complete', text: 'Tuesday it is.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, `rt-${id}`)
    await settle()
  }

  it('ends without the chat being read again, though Hermes named its message only then', async () => {
    await widgetTurn('widget-unnamed')
    expect(reads()).toBe(0)
    expect(said(getChat('widget-unnamed')!.items).at(-1)).toBe('assistant: Tuesday it is.')
  })

  it('leaves a turn after it that this page didn’t send to be read in', async () => {
    await widgetTurn('widget-then-wake')
    get.mockClear()
    // The helpers' wake, on Hermes's own: its end alone heard.
    history([...sent(1), { ...plain(5, 'user', '{"widget":"pick","value":"Tuesday"}'), display_kind: 'hidden' }, plain(6, 'assistant', 'Tuesday it is.'), ...backAt(7)])
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8 } }, 'rt-widget-then-wake')
    await settle()
    expect(reads()).toBe(1)
    expect(said(getChat('widget-then-wake')!.items).slice(-2)).toEqual(['wake: helpers', 'assistant: Both are back: book it.'])
  })

  // Your message after it, on a Hermes that names its row only at its turn's end.
  const yoursAfter = async (id: string) => {
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-3' })
    await send(id, 'And the wine list?')
    emit('message.start', {}, `rt-${id}`)
    emit('message.delta', { text: 'Natural wines.' }, `rt-${id}`)
    history([...sent(1), { ...plain(5, 'user', '{"widget":"pick","value":"Tuesday"}'), display_kind: 'hidden' }, plain(7, 'user', 'And the wine list?'), plain(8, 'assistant', 'Natural wines.')])
    emit('message.complete', { status: 'complete', text: 'Natural wines.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8 } }, `rt-${id}`)
    await settle()
    const mine = getChat(id)!.items.find((i) => i.kind === 'user' && i.text === 'And the wine list?')
    return mine?.kind === 'user' ? mine.rowId : null
  }

  it('that ends in an error leaves your next message its own row', async () => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-widget-failed' })
    await openChat('widget-failed', 'default')
    await settle()
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-1' })
    expect(await sendHidden('widget-failed', '{"widget":"pick","value":"Tuesday"}')).toBe(true)
    emit('message.start', {}, 'rt-widget-failed')
    emit('error', { message: 'The model is out of reach.' }, 'rt-widget-failed')
    await settle()
    expect(await yoursAfter('widget-failed')).toBe(7)
  })

  it('that ended while the connection was down leaves your next message its own row', async () => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-widget-away' })
    await openChat('widget-away', 'default')
    await settle()
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-1' })
    expect(await sendHidden('widget-away', '{"widget":"pick","value":"Tuesday"}')).toBe(true)
    emit('message.start', {}, 'rt-widget-away')
    await vi.advanceTimersByTimeAsync(10)
    // Back on, Hermes has nothing under way: the turn ended unheard.
    reconnect()
    await settle()
    expect(getChat('widget-away')!.status).toBe('idle')
    expect(await yoursAfter('widget-away')).toBe(7)
  })

  it('held behind a turn that was stopped leaves your next message its own row', async () => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-widget-stopped' })
    await openChat('widget-stopped', 'default')
    await settle()
    // Another device's turn starts; the widget answer waits behind it, and that turn is stopped.
    history([...sent(1), plain(5, 'user', 'From the phone')])
    emit('message.start', {}, 'rt-widget-stopped')
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-2' })
    await sendHidden('widget-stopped', '{"widget":"pick","value":"Tuesday"}')
    emit('message.complete', { status: 'interrupted', text: '', persisted_turn: { user_row_id: 5 } }, 'rt-widget-stopped')
    await settle()
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-3' })
    await send('widget-stopped', 'And the wine list?')
    emit('message.start', {}, 'rt-widget-stopped')
    history([...sent(1), plain(5, 'user', 'From the phone'), plain(7, 'user', 'And the wine list?'), plain(8, 'assistant', 'Natural wines.')])
    emit('message.complete', { status: 'complete', text: 'Natural wines.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8 } }, 'rt-widget-stopped')
    await settle()
    const mine = getChat('widget-stopped')!.items.find((i) => i.kind === 'user' && i.text === 'And the wine list?')
    expect(mine?.kind === 'user' && mine.rowId).toBe(7)
  })

  it('sent as the helpers’ wake begins leaves the wake to be read in, and ends unread itself', async () => {
    roster.mockResolvedValue(AT_WORK('widget-racing'))
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-widget-racing' })
    await openChat('widget-racing', 'default')
    await settle()
    // The wake's turn has begun on Hermes; its start gets here after the widget's submit is answered.
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-4', submission_id: 'sub-hidden' })
    expect(await sendHidden('widget-racing', '{"widget":"pick","value":"Tuesday"}')).toBe(true)
    emit('message.start', {}, 'rt-widget-racing')
    roster.mockResolvedValue({ sessions: [] })
    history([...sent(1), ...backAt(5)])
    get.mockClear()
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, 'rt-widget-racing')
    await settle()
    expect(reads()).toBe(1)
    expect(said(getChat('widget-racing')!.items).slice(-2)).toEqual(['wake: helpers', 'assistant: Both are back: book it.'])
    expect(helpers('widget-racing')).toEqual(['done', 'done'])
    // Then the widget's own turn, named by what it was sent under.
    emit('message.start', {}, 'rt-widget-racing')
    emit('message.delta', { text: 'Tuesday it is.' }, 'rt-widget-racing')
    await settle()
    get.mockClear()
    emit('message.complete', { status: 'complete', text: 'Tuesday it is.', persisted_turn: { user_row_id: 7, final_assistant_row_id: 8, submission_id: 'sub-hidden' } }, 'rt-widget-racing')
    await settle()
    expect(reads()).toBe(0)
    expect(said(getChat('widget-racing')!.items).at(-1)).toBe('assistant: Tuesday it is.')
  })

  it('leaves a turn begun elsewhere as it was sent to be read in', async () => {
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-widget-elsewhere' })
    await openChat('widget-elsewhere', 'default')
    await settle()
    // Another device's turn starts; this page's widget answer waits behind it.
    history([...sent(1), plain(5, 'user', 'From the phone')])
    emit('message.start', {}, 'rt-widget-elsewhere')
    submit.mockResolvedValue({ status: 'queued', admission_id: 'adm-2' })
    await sendHidden('widget-elsewhere', '{"widget":"pick","value":"Tuesday"}')
    get.mockClear()
    history([...sent(1), plain(5, 'user', 'From the phone'), plain(6, 'assistant', 'Hello phone.')])
    emit('message.complete', { status: 'complete', text: 'Hello phone.', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 } }, 'rt-widget-elsewhere')
    await settle()
    expect(said(getChat('widget-elsewhere')!.items).slice(-2)).toEqual(['user: From the phone', 'assistant: Hello phone.'])
  })
})

describe('helpers sent on an older page of a long chat', () => {
  const chatter: Row[] = Array.from({ length: 600 }, (_, n) => ({ id: 10 + n, role: n % 2 ? 'assistant' : 'user', content: `Line ${n}`, timestamp: 10 + n }))

  it('are back when you scroll up to them, though they came back after the chat was opened', async () => {
    roster.mockResolvedValue(AT_WORK('long-later'))
    history([...sent(1), ...chatter])
    resume.mockResolvedValue({ session_id: 'rt-long-later' })
    await openChat('long-later', 'default')
    await settle()
    // Back as the page watches: the wake is brought in as its turn starts.
    history([...sent(1), ...chatter, ...backAt(2000)])
    roster.mockResolvedValue({ sessions: [] })
    emit('message.start', {}, 'rt-long-later')
    await settle()
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 2000, final_assistant_row_id: 2001 } }, 'rt-long-later')
    await settle()
    expect(said(getChat('long-later')!.items).slice(-2)).toEqual(['wake: helpers', 'assistant: Both are back: book it.'])
    await loadOlder('long-later')
    await settle()
    expect(said(getChat('long-later')!.items)[0]).toBe('user: Look into Prado')
    expect(helpers('long-later')).toEqual(['done', 'done'])
  })

  it('show how they last went, though they reported twice as the chat was open', async () => {
    history([...sent(1), ...chatter])
    resume.mockResolvedValue({ session_id: 'rt-long-twice' })
    await openChat('long-twice', 'default')
    await settle()
    // One will pick up again by itself; then it does, and both are back. Only each turn's end is heard.
    const waiting = { content: REPORT.replace('status=completed, api_calls=3', 'status=waiting_to_resume, api_calls=3') }
    history([...sent(1), ...chatter, ...backAt(2000, waiting)])
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 2000, final_assistant_row_id: 2001 } }, 'rt-long-twice')
    await settle()
    history([...sent(1), ...chatter, ...backAt(2000, waiting), ...backAt(2002)])
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 2002, final_assistant_row_id: 2003 } }, 'rt-long-twice')
    await settle()
    await loadOlder('long-twice')
    await settle()
    expect(said(getChat('long-twice')!.items)[0]).toBe('user: Look into Prado')
    expect(helpers('long-twice')).toEqual(['done', 'done'])
  })

  it('on screen already, are back once the turn they woke is read', async () => {
    roster.mockResolvedValue(AT_WORK('long-shown'))
    history([...sent(1), ...chatter])
    resume.mockResolvedValue({ session_id: 'rt-long-shown' })
    await openChat('long-shown', 'default')
    await settle()
    await loadOlder('long-shown')
    await settle()
    expect(helpers('long-shown')).toEqual(['running', 'running'])
    // Only the turn's end heard (Hermes restarted): it's read then.
    history([...sent(1), ...chatter, ...backAt(2000)])
    roster.mockResolvedValue({ sessions: [] })
    emit('message.complete', { status: 'complete', text: 'Both are back: book it.', persisted_turn: { user_row_id: 2000, final_assistant_row_id: 2001 } }, 'rt-long-shown')
    await settle()
    expect(said(getChat('long-shown')!.items).slice(-2)).toEqual(['wake: helpers', 'assistant: Both are back: book it.'])
    expect(helpers('long-shown')).toEqual(['done', 'done'])
  })
})

describe('stopping a helper Hermes doesn’t have at work', () => {
  it('isn’t left stopping, and is as Hermes then says', async () => {
    roster.mockResolvedValue(AT_WORK('stop'))
    history(sent(1))
    resume.mockResolvedValue({ session_id: 'rt-stop' })
    await openChat('stop', 'default')
    await settle()
    expect(helpers('stop')).toEqual(['running', 'running'])
    // Finished since, its report maybe still on its way.
    interrupt.mockResolvedValue({ found: false, subagent_id: 'sa-1' })
    roster.mockResolvedValue({ sessions: [] })
    await stopHelper('stop', 'sa-1')
    await settle()
    const tiles = getChat('stop')!.items.flatMap((i) => (i.kind === 'helper' ? [[i.status, i.line]] : []))
    expect(tiles).toEqual([
      ['unheard', undefined],
      ['unheard', undefined],
    ])
  })

  it('shows no time on their card, though they went a moment apart', async () => {
    history([plain(1, 'user', 'Hi'), plain(2, 'assistant', 'Hello.')])
    resume.mockResolvedValue({ session_id: 'rt-stop-clock' })
    await openChat('stop-clock', 'default')
    await settle()
    submit.mockResolvedValue({ status: 'streaming', user_row_id: 3 })
    await send('stop-clock', 'Look into Prado')
    emit('message.start', {}, 'rt-stop-clock')
    emit('tool.start', { name: 'delegate_task', tool_id: 'c3' }, 'rt-stop-clock')
    emit('subagent.start', { subagent_id: 'sa-1', goal: 'Read the reviews' }, 'rt-stop-clock')
    await vi.advanceTimersByTimeAsync(1500)
    emit('subagent.start', { subagent_id: 'sa-2', goal: 'Find the menu' }, 'rt-stop-clock')
    emit('tool.complete', { name: 'delegate_task', tool_id: 'c3', result: CALL }, 'rt-stop-clock')
    emit('message.complete', { status: 'complete', text: 'Two helpers are on it.', persisted_turn: { user_row_id: 3, final_assistant_row_id: 5 } }, 'rt-stop-clock')
    await settle()
    const card = () => {
      const items = getChat('stop-clock')!.items.filter((i) => i.kind === 'helper')
      return renderToStaticMarkup(createElement(Helpers, { items, hue: 200, live: false }))
    }
    expect(helpers('stop-clock')).toEqual(['running', 'running'])
    expect(card()).toMatch(CLOCK)
    interrupt.mockResolvedValue({ found: false, subagent_id: 'sa-1' })
    roster.mockResolvedValue({ sessions: [] })
    await stopHelper('stop-clock', 'sa-1')
    await settle()
    expect(helpers('stop-clock')).toEqual(['unheard', 'unheard'])
    expect(card()).not.toMatch(CLOCK)
  })
})

it('keeps the rows above the reader when the line itself is just inside the latest page', async () => {
  const id = 'ferry'
  const place = await import('@/lib/restore')
  const row = vi.spyOn(place, 'readingRow').mockImplementation((_, edge) => edge === 'first' ? 'h121' : 'turn-h185')
  try {
    history(Array.from({ length: 680 }, (_, i) => plain(i + 1, i % 2 ? 'assistant' : 'user', 'Day ' + i)))
    await openChat(id, 'default')
    await settle()
    const chat = getChat(id)!
    expect(chat.items.some((item) => item.id === 'h121')).toBe(true)
    expect(chat.older).toBe(false)
  } finally {
    row.mockRestore()
  }
})

describe('a phone returning during a reply', () => {
  const question = { id: 1, role: 'user', content: 'Where?', timestamp: 1 }
  const preview = async (id: string) => {
    const kept = await import('./kept')
    const { findKept } = await import('./chats')
    vi.spyOn(kept, 'keptChat').mockResolvedValueOnce({
      id, profile: 'default', at: 1,
      items: [
        { kind: 'user', id: 'ask', text: question.content, at: 1 },
        { kind: 'assistant', id: 'reply', text: 'By the', at: 2, streaming: true },
      ],
    })
    await findKept(id, 'default', true)
    expect(said(getChat(id)!.items)).toEqual(['user: Where?', 'assistant: By the'])
    vi.mocked(kept.keptChat).mockRestore()
  }

  it('holds the visible words until the live reply takes over once', async () => {
    const id = 'partway'
    await preview(id)
    history([question])
    resume.mockImplementationOnce(() => {
      expect(said(getChat(id)!.preview!)).toEqual(['user: Where?', 'assistant: By the'])
      return { session_id: 'live', running: true, inflight: { assistant: 'By the river' } }
    })
    await openChat(id, 'default')
    await settle()
    expect(said(getChat(id)!.items)).toEqual(['user: Where?', 'assistant: By the river'])
    expect(getChat(id)!.preview).toBeUndefined()
  })

  it('shows the finished answer once if it arrived while away', async () => {
    const id = 'arrived'
    await preview(id)
    history([question, { id: 2, role: 'assistant', content: 'By the river.', timestamp: 2 }])
    await openChat(id, 'default')
    await settle()
    expect(said(getChat(id)!.items)).toEqual(['user: Where?', 'assistant: By the river.'])
    expect(getChat(id)!.preview).toBeUndefined()
  })

  it('drops the saved reply and late history when another server has the same question', async () => {
    const { setHermesIds } = await import('@/hermes/instance')
    const { forgetKeptFor } = await import('./kept')
    setHermesIds(['env'])
    const id = 'same-name'
    await preview(id)
    let finish!: () => void
    get.mockImplementation(async (path: string) => {
      if (!path.includes('/messages')) return {}
      await new Promise<void>((resolve) => (finish = resolve))
      return { messages: [question, plain(2, 'assistant', 'Old reply')] }
    })
    const old = openChat(id, 'default')
    forgetKeptFor('env')
    expect(getChat(id)).toBeUndefined()
    history([question])
    resume.mockResolvedValue({ session_id: 'new', running: true })
    await openChat(id, 'default')
    finish()
    await old
    await settle()
    expect(said(getChat(id)!.items)).toEqual(['user: Where?'])
    expect(getChat(id)!.preview).toBeUndefined()
    expect(resume).toHaveBeenCalledOnce()
  })
})
