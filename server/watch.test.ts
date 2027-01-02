import { liveAsk } from '../shared/live.ts'
import * as sockets from './socket.ts'
import type { Hermes } from './hermes.ts'
import { gatewayWire } from '../shared/chat-wire.ts'
import { describe, expect, it, vi } from 'vitest'
import { answerOnce, createWatcher, type Moment } from './watch.ts'
import { RpcError } from './socket.ts'

// A Hermes as the watcher sees it: the socket's methods and the REST reads
// it makes, with the shapes Hermes 0.22 answers (tui_gateway/methods_session.py,
// server_requests.py, hosted rooms).

type Row = { id: string; session_key: string; status: string; title?: string; message_count?: number; turn_started_at?: number }
type Kept = { name: string; ui_meta?: Record<string, unknown>; ui_meta_revisions?: Record<string, number> }

/** What's noted on an agent's routines, as the agent keeps it. */
const notes = (state: { profiles: Record<string, unknown>[] }, agent: string) =>
  (state.profiles.find((p) => p.name === agent) as Kept | undefined)?.ui_meta?.['murmur-routines']

/** The agent most of these chats are with, as a phone shows it. */
const atlas = { id: 'atlas', name: 'Atlas', hue: 160, seed: 'atlas' }

function fakeHermes() {
  const state = {
    profiles: [
      { name: 'default', is_default: true },
      { name: 'atlas', is_default: false, display_name: 'Atlas' },
    ] as Record<string, unknown>[],
    live: [] as Row[],
    open: {} as Record<string, { id: string; method: string; params?: Record<string, unknown> }[]>,
    sessions: { default: [], atlas: [] } as Record<string, { id: string; source?: string }[]>,
    messages: {} as Record<string, { role: string; content: string | null; timestamp?: number; tool_name?: string; display_content?: string; display_kind?: string; display_metadata?: object }[]>,
    runs: { default: [], atlas: [] } as Record<
      string,
      { id: string; title?: string; started_at: number; ended_at?: number; end_reason?: string | null; cron_job_id?: string }[]
    >,
    jobs: { atlas: [] } as Record<string, ({ id: string; name?: string; deliver?: unknown } & Record<string, unknown>)[]>,
    /** What was written to Hermes: the records an agent was given to keep. */
    writes: [] as { agent: string; records: Record<string, unknown> }[],
    rooms: [] as {
      room_id: string
      name?: string
      members: { member_id: string; profile: string; handle: string; display_name?: string; target?: Record<string, string> }[]
      latest_seq: number
    }[],
    logs: {} as Record<string, { seq: number; event_id: string; kind: string; actor: { kind: string; id: string }; payload: Record<string, unknown>; created_at: number }[]>,
    pending: {} as Record<string, { kind: string; task_id: string; request_id?: string; member_id?: string }[]>,
    /** REST reads Hermes doesn't answer. */
    failing: new Set<string>(),
    status: undefined as (() => boolean) | undefined,
    beforeHistory: undefined as (() => void) | undefined,
    /** What happens while the watcher waits to look again. */
    meanwhile: undefined as (() => void) | undefined,
    calls: [] as string[],
    answers: [] as Record<string, unknown>[],
  }
  const call = async <T,>(method: string, params: Record<string, unknown> = {}): Promise<T> => {
    state.calls.push(params.session_id ? `${method} ${params.session_id}` : method)
    const answer = (value: unknown) => value as T
    switch (method) {
      case 'approval.respond':
        state.answers.push(params)
        return answer(params.prompt_id ? { status: 'resolved', prompt_id: params.prompt_id } : { resolved: 1 })
      case 'profiles.list':
        return answer({ profiles: state.profiles })
      case 'profiles.configure': {
        // Hermes takes a record only on top of the revision it was read at (tui_gateway/methods_profiles.py).
        const kept = state.profiles.find((p) => p.name === params.name) as Kept | undefined
        if (!kept) throw new RpcError(4004, 'no such profile')
        const records = params.ui_meta as Record<string, unknown>
        const expected = (params.ui_meta_expected_revisions ?? {}) as Record<string, number>
        const revisions = (kept.ui_meta_revisions ??= {})
        if (Object.keys(expected).some((key) => expected[key] !== (revisions[key] ?? 0))) return answer({ ok: false, applied: { ui_meta: false } })
        state.writes.push({ agent: kept.name, records })
        kept.ui_meta = { ...kept.ui_meta, ...records }
        for (const key of Object.keys(records)) revisions[key] = (revisions[key] ?? 0) + 1
        return answer({ ok: true, applied: { ui_meta: true } })
      }
      case 'session.active_list':
        return answer({ sessions: state.live })
      case 'session.events.since':
        if (state.failing.has(String(params.session_id))) throw Error('offline')
        return answer({ events: [], open_requests: state.open[String(params.session_id)] ?? [] })
      case 'session.list':
        return answer({ sessions: state.sessions[String(params.profile)] ?? [] })
      case 'groups.list':
        return answer({ rooms: state.rooms })
      case 'groups.log': {
        const after = (state.logs[String(params.room_id)] ?? []).filter((e) => e.seq > Number(params.since_seq ?? 0))
        return answer({ events: after.slice(0, Number(params.limit ?? 100)) })
      }
      case 'groups.state':
        return answer({ driver_status: { pending_actions: state.pending[String(params.room_id)] ?? [] } })
    }
    throw new RpcError(-32601, `unknown method ${method}`)
  }
  const get = async <T,>(path: string): Promise<T | null> => {
    if (path === '/api/status') return state.status?.() === false ? null : { version: '1.0.0' } as T
    const url = new URL(path, 'http://hermes')
    if (state.failing.has(url.pathname)) return null
    const profile = url.searchParams.get('profile') ?? ''
    const messages = /^\/api\/sessions\/([^/]+)\/messages$/.exec(url.pathname)
    // The end of the chat, oldest first, each with the id Hermes stores it under.
    if (messages) state.beforeHistory?.()
    if (messages) return { messages: (state.messages[decodeURIComponent(messages[1])] ?? []).map((m, i) => ({ id: i + 1, ...m })) } as T
    if (url.pathname === '/api/sessions' && url.searchParams.get('source') === 'cron') return { sessions: state.runs[profile] ?? [] } as T
    const session = /^\/api\/sessions\/([^/]+)$/.exec(url.pathname)
    if (session) return (state.sessions[profile]?.find((s) => s.id === decodeURIComponent(session[1])) ?? null) as T
    if (url.pathname === '/api/cron/jobs') return (state.jobs[profile] ?? []) as T
    return null
  }
  const told: Moment[] = []
  const misses: ('stale' | 'retry')[] = []
  const watcher = createWatcher({
    call, get, pause: async () => state.meanwhile?.(),
    tell: (m) => {
      if (misses.length) return misses.shift()
      told.push(m)
      return 'sent'
    },
  })
  return { state, told, watcher, misses }
}

describe('chats', () => {
  it('tells a reply that finished, quoting it under the agent’s name', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c1', source: 'tui' }]
    state.live = [{ id: 'rt1', session_key: 'c1', status: 'working', title: 'Trip' }]
    await watcher.chats()
    expect(watcher.busy()).toBe(true)
    expect(told).toEqual([])

    state.messages.c1 = [
      { role: 'user', content: 'Plan a trip', timestamp: 1 },
      { role: 'assistant', content: '**Booked.** Lisbon, Friday to Sunday.', timestamp: 2 },
    ]
    state.live = [{ id: 'rt1', session_key: 'c1', status: 'idle', title: 'Trip' }]
    await watcher.chats()
    expect(told).toEqual([
      { kind: 'note', note: { title: 'Atlas', body: 'Booked. Lisbon, Friday to Sunday.', tag: 'murmur:chat:c1', href: '/chat/atlas/c1', agent: atlas, from: ['atlas'] } },
    ])
    expect(watcher.busy()).toBe(false)
  })

  it('tells a reply whose chat Hermes let go of as soon as it finished', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.default = [{ id: 'c2' }]
    state.live = [{ id: 'rt2', session_key: 'c2', status: 'working' }]
    await watcher.chats()
    state.messages.c2 = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hello!' }]
    state.live = []
    await watcher.chats()
    expect(told).toMatchObject([{ kind: 'note', note: { title: 'Hermes', body: 'Hello!' } }])
  })

  it('tells no note of a turn that never answered (stopped, or failed), only that it ended', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c3' }]
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'working' }]
    await watcher.chats()
    state.messages.c3 = [{ role: 'user', content: 'go' }]
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'idle' }]
    await watcher.chats()
    expect(told).toEqual([{ kind: 'ended', tag: 'murmur:chat:c3' }])
  })

  it.each([
    ['another agent’s message needed no answer', 'internal_notification', 'hidden'],
    ['a background task finished with nothing to add', 'process_complete', undefined],
    ['you said thanks', undefined, undefined],
  ])('tells no note when %s, only that it ended', async (_, asked, answered) => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c3' }]
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'working' }]
    await watcher.chats()
    state.messages.c3 = [
      { role: 'user', content: 'Tell me if the build breaks', timestamp: 1 },
      { role: 'assistant', content: 'I will.', timestamp: 2 },
      { role: 'user', content: 'All green.', timestamp: 3, ...(asked && { display_kind: asked }) },
      { role: 'assistant', content: '[SILENT]', timestamp: 4, ...(answered && { display_kind: answered }) },
    ]
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'idle' }]
    await watcher.chats()
    expect(told).toEqual([{ kind: 'ended', tag: 'murmur:chat:c3' }])
    // Nor on a later look, nor once the chat is let go of.
    state.live = []
    await watcher.chats()
    await watcher.chats()
    expect(told).toHaveLength(1)
  })

  it('says a silent turn is over even when it came and went between looks, once and without waiting', async () => {
    const { state, told, misses, watcher } = fakeHermes()
    const waited = vi.fn()
    state.meanwhile = waited
    const timestamp = Date.now() / 1000
    const row = { id: 'rt3', session_key: 'c3', status: 'idle' }
    state.sessions.atlas = [{ id: 'c3' }]
    state.messages.c3 = [{ role: 'user', content: 'Hi', timestamp: 1 }, { role: 'assistant', content: 'Hello!', timestamp: 2 }]
    state.live = [{ ...row, message_count: 2 }]
    await watcher.chats()
    state.messages.c3.push({ role: 'user', content: 'Thanks!', timestamp }, { role: 'assistant', content: '[SILENT]', timestamp })
    state.live = [{ ...row, message_count: 4 }]
    misses.push('retry')
    await watcher.chats()
    // (Where it couldn't be told at first, the next look tells it.)
    expect(told).toEqual([])
    await watcher.chats()
    expect(told).toEqual([{ kind: 'ended', tag: 'murmur:chat:c3' }])
    watcher.heard({ type: 'sessions.changed', payload: { changes: [{ session_ids: ['c3'] }] } })
    await watcher.chats()
    expect(told).toHaveLength(1)
    expect(waited).not.toHaveBeenCalled()
  })

  it('looks again at a reply Hermes is still holding back, which can turn out to be for you', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c3' }]
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'working' }]
    await watcher.chats()
    const wake = { role: 'user', content: 'The backup finished.', display_kind: 'process_complete', timestamp: 1 }
    const reply = { role: 'assistant', content: 'Your backup is done.', timestamp: 2 }
    state.messages.c3 = [wake, { ...reply, display_kind: 'hidden', display_metadata: { pending_silence_turn: 't1' } }]
    state.meanwhile = () => { state.messages.c3 = [wake, { ...reply, display_metadata: { settled_silence_turn: 't1' } }] }
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'idle' }]
    await watcher.chats()
    expect(told).toMatchObject([{ kind: 'note', note: { body: 'Your backup is done.' } }])
  })

  it('emits ended when a busy turn 2+ is cancelled or fails without a new assistant reply', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c3' }]
    // Turn 1 finishes normally and records chat.told = 100.
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'working' }]
    await watcher.chats()
    state.messages.c3 = [
      { role: 'user', content: 'First', timestamp: 90 },
      { role: 'assistant', content: 'First reply.', timestamp: 100 },
    ]
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'idle' }]
    await watcher.chats()
    expect(told).toEqual([
      { kind: 'note', note: { title: 'Atlas', body: 'First reply.', tag: 'murmur:chat:c3', href: '/chat/atlas/c3', agent: atlas, from: ['atlas'] } },
    ])

    // Turn 2 starts working, then stops without writing a new assistant reply.
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'working' }]
    await watcher.chats()
    state.messages.c3.push({ role: 'user', content: 'Second', timestamp: 110 })
    state.live = [{ id: 'rt3', session_key: 'c3', status: 'idle' }]
    await watcher.chats()
    expect(told.slice(1)).toEqual([{ kind: 'ended', tag: 'murmur:chat:c3' }])
  })

  it.each(['growth', 'replacement', 'outage'])('keeps the first inventory across %s during the history read', async (change) => {
    const { state, watcher, told } = fakeHermes()
    const timestamp = Date.now() / 1000
    const row = { id: 'r', session_key: 'c', status: 'idle', message_count: 2 }
    const old = [{ role: 'user', content: 'Hi', timestamp }, { role: 'assistant', content: 'First', timestamp }]
    state.sessions.atlas = [{ id: 'c' }]
    state.live = [row]
    state.messages.c = old
    const finish = () => {
      const answer = { role: 'assistant', content: 'Second', timestamp: timestamp + 1 }
      state.messages.c = change === 'growth' ? [...old, old[0], { ...answer, timestamp }] : [old[0], answer]
      state.live = [{ ...row, message_count: state.messages.c.length }]
      if (change !== 'growth') watcher.heard({ type: 'sessions.changed', payload: { changes: [{ session_ids: ['c'] }] } })
    }
    state.beforeHistory = () => {
      if (change === 'outage') throw Error('offline')
      state.beforeHistory = undefined
      finish()
    }
    await watcher.chats()
    state.beforeHistory = undefined
    if (change === 'outage') finish()
    await watcher.chats()
    await watcher.chats()
    expect(told).toMatchObject([{ kind: 'note', note: { body: 'Second' } }])
  })

  it('keeps a short reply across several missed looks, even with the same row and time', async () => {
    const { state, watcher, told, misses } = fakeHermes()
    const timestamp = Date.now() / 1000
    const answer = { role: 'assistant', content: 'First', timestamp }
    state.sessions.atlas = [{ id: 'c' }]
    state.messages.c = [{ role: 'user', content: 'Hi', timestamp }, answer]
    state.live = [{ id: 'r', session_key: 'c', status: 'idle', message_count: 2 }]
    await watcher.chats()
    answer.content = 'Second'
    watcher.heard({ type: 'sessions.changed' })
    misses.push('retry', 'retry')
    await watcher.chats()
    await watcher.chats()
    expect(told).toEqual([])
    expect(watcher.busy()).toBe(true)
    await watcher.chats()
    await watcher.chats()
    expect(told).toMatchObject([{ kind: 'note', note: { body: 'Second' } }])
    expect(watcher.busy()).toBe(false)
  })

  it('never tells a chat that was idle all along', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c4' }]
    state.messages.c4 = [{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Old news' }]
    state.live = [{ id: 'rt4', session_key: 'c4', status: 'idle' }]
    await watcher.chats()
    await watcher.chats()
    expect(told).toEqual([])
  })

  it('tells a reply that came and went between looks, but not a chat opened again', async () => {
    const { state, told, watcher } = fakeHermes()
    const now = Date.now() / 1000
    state.sessions.atlas = [{ id: 'c7' }, { id: 'c8' }, { id: 'c9' }]
    state.live = [{ id: 'rt7', session_key: 'c7', status: 'idle', message_count: 2 }]
    await watcher.chats()
    // c7 answered again, quickly; c8 is new and already answered; c9 is an old chat opened again.
    state.messages.c7 = [{ role: 'user', content: 'hi', timestamp: now - 600 }, { role: 'assistant', content: 'Hello', timestamp: now - 600 }, { role: 'user', content: 'And?', timestamp: now }, { role: 'assistant', content: 'And done.', timestamp: now }]
    state.messages.c8 = [{ role: 'user', content: 'Quick one', timestamp: now }, { role: 'assistant', content: 'Quick answer.', timestamp: now }]
    state.messages.c9 = [{ role: 'user', content: 'Long ago', timestamp: now - 86400 }, { role: 'assistant', content: 'Old news', timestamp: now - 86400 }]
    state.live = [
      { id: 'rt7', session_key: 'c7', status: 'idle', message_count: 4 },
      { id: 'rt8', session_key: 'c8', status: 'idle', message_count: 2 },
      { id: 'rt9', session_key: 'c9', status: 'idle', message_count: 2 },
    ]
    await watcher.chats()
    expect(told.map((m) => m.kind === 'note' && m.note.body)).toEqual(['And done.', 'Quick answer.'])
    await watcher.chats()
    expect(told).toHaveLength(2)
  })

  it.each(['named', 'empty'])('tells a short turn replacing a failure once after a %s change', async (event) => {
    const { state, told, watcher } = fakeHermes()
    const now = Date.now() / 1000
    state.sessions.default = [{ id: 'c11' }]
    state.messages.c11 = [{ role: 'user', content: 'What should I cook?', timestamp: now - 120 }]
    // The active list can keep the original start time after a rewind.
    const idle = { id: 'c11', session_key: 'c11', status: 'idle', message_count: 2, last_active: now - 120 }
    state.live = [idle]
    await watcher.chats()
    // Asked again between looks: the answer takes the failed turn's place, so the count stays.
    state.messages.c11 = [{ role: 'user', content: 'What should I cook?', timestamp: now - 120 }, { role: 'assistant', content: 'Risotto.', timestamp: now }]
    await watcher.chats()
    expect(told).toEqual([])
    const changed = { type: 'sessions.changed', payload: event === 'empty' ? {} : { changes: [{ session_ids: ['c11'] }] } }
    watcher.heard(changed)
    await watcher.chats()
    expect(told.map((m) => m.kind === 'note' && m.note.body)).toEqual(['Risotto.'])
    // Changed again (named, read), it isn't news again.
    watcher.heard(changed)
    await watcher.chats()
    expect(told).toHaveLength(1)
  })

  it('follows a long chat that Hermes compacts under a new id', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c10' }]
    state.live = [{ id: 'rt10', session_key: 'c10', status: 'working' }]
    await watcher.chats()
    state.sessions.atlas = [{ id: 'c11' }, { id: 'c10' }]
    state.messages.c11 = [{ role: 'user', content: 'Carry on' }, { role: 'assistant', content: 'All caught up.' }]
    state.live = [{ id: 'rt10', session_key: 'c11', status: 'idle' }]
    await watcher.chats()
    expect(told).toEqual([{ kind: 'note', note: { title: 'Atlas', body: 'All caught up.', tag: 'murmur:chat:c11', href: '/chat/atlas/c11', agent: atlas, from: ['atlas'] } }])
  })

  it('tells a question once, and that it was answered', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c5' }]
    state.live = [{ id: 'rt5', session_key: 'c5', status: 'waiting' }]
    state.open.rt5 = [{ id: 'srq-1', method: 'clarify', params: { session_id: 'rt5', questions: [{ qid: 'q0', question: 'Which day works?' }] } }]
    await watcher.chats()
    await watcher.chats()
    expect(told).toEqual([
      { kind: 'ask', key: 'srq-1', ask: { key: expect.any(String), words: 'Which day works?' }, note: { title: 'Atlas', body: 'Which day works?', tag: 'murmur:chat:c5', href: '/chat/atlas/c5', agent: atlas, from: ['atlas'] } },
    ])
    state.open.rt5 = []
    state.live = [{ id: 'rt5', session_key: 'c5', status: 'working' }]
    await watcher.chats()
    expect(told.at(-1)).toEqual({ kind: 'answered', tag: 'murmur:chat:c5', decision: expect.any(String), key: 'srq-1', going: true })
  })

  it('says a question was answered, but not that the agent went on, when the turn ended at once', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c5' }]
    state.live = [{ id: 'rt5', session_key: 'c5', status: 'waiting' }]
    state.open.rt5 = [{ id: 'srq-1', method: 'clarify', params: { question: 'Which day works?' } }]
    await watcher.chats()
    state.open.rt5 = []
    state.messages.c5 = [{ role: 'user', content: 'Plan it' }, { role: 'assistant', content: 'Friday it is.' }]
    state.live = [{ id: 'rt5', session_key: 'c5', status: 'idle' }]
    await watcher.chats()
    expect(told.slice(1)).toEqual([
      { kind: 'answered', tag: 'murmur:chat:c5', decision: expect.any(String), key: 'srq-1' },
      { kind: 'note', note: { title: 'Atlas', body: 'Friday it is.', tag: 'murmur:chat:c5', href: '/chat/atlas/c5', agent: atlas, from: ['atlas'] } },
    ])
  })

  it('lets only the current runtime speak for the stored conversation', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c' }]
    state.live = [{ id: 'old', session_key: 'c', turn_started_at: 100, status: 'working' }]
    state.messages.c = [{ role: 'assistant', content: 'Old reply' }]
    await watcher.chats()
    state.live = [{ id: 'new', session_key: 'c', turn_started_at: 102, status: 'waiting' }]
    state.open.new = [{ id: 'same', method: 'approval', params: { command: 'ls' } }]
    await watcher.chats()
    state.live.push({ id: 'old', session_key: 'c', turn_started_at: 100, status: 'idle' })
    state.open.new[0].params = { command: 'pwd' }
    await watcher.chats()
    state.live[0].status = 'working'
    await watcher.chats()
    expect(told.map((m) => m.kind)).toEqual(['ask', 'ask', 'answered'])
    const second = told[1]
    expect(told[2]).toMatchObject({ tag: 'murmur:chat:c', decision: second.kind === 'ask' && second.ask?.key, going: true })
  })

  it('tells the next question when one follows another', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c6' }]
    state.live = [{ id: 'rt6', session_key: 'c6', status: 'waiting' }]
    state.open.rt6 = [{ id: 'srq-1', method: 'approval', params: { command: 'rm -rf /tmp/x' } }]
    await watcher.chats()
    state.open.rt6 = [{ id: 'srq-2', method: 'vault.save_login', params: { site: 'example.com' } }]
    await watcher.chats()
    expect(told.map((m) => (m.kind === 'answered' ? `answered ${m.key}` : m.kind === 'ended' ? `ended ${m.tag}` : `${m.kind} ${m.note.body}`))).toEqual([
      'ask Wants to run “rm -rf /tmp/x”',
      'answered srq-1',
      'ask Needs your login for example.com',
    ])
  })

  it('tells the answer, not Hermes’s offer to do it again that waits under it', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c8' }]
    state.live = [{ id: 'rt8', session_key: 'c8', status: 'working' }]
    await watcher.chats()
    state.messages.c8 = [{ role: 'user', content: 'What’s in the news?' }, { role: 'assistant', content: 'Three things today.', timestamp: 2 }]
    state.live = [{ id: 'rt8', session_key: 'c8', status: 'waiting' }]
    const card = (why: string) => ({
      command: '<cronjob_manage> (schedule "Morning news")',
      description: `Schedule "Morning news" (every weekday at 8am, first run Mon Dec 28 08:00 UTC, runs until you stop it): Sum up the news.; only looks things up, never acts; results go to inbox\nWhy: ${why}`,
      choices: ['once', 'deny'],
    })
    state.open.rt8 = [{ id: 'srq-1', method: 'approval', params: card('you just had this done once; Hermes can repeat it for you') }]
    await watcher.chats()
    await watcher.chats()
    const answer = { kind: 'note', note: { title: 'Atlas', body: 'Three things today.', tag: 'murmur:chat:c8', href: '/chat/atlas/c8', agent: atlas, from: ['atlas'] } }
    expect(told).toEqual([answer])
    expect(await watcher.selection('c8')).toEqual({ state: 'gone' })
    // Taken up or not, that's the end of the turn, and the answer isn't told again.
    state.open.rt8 = []
    state.live = [{ id: 'rt8', session_key: 'c8', status: 'idle' }]
    await watcher.chats()
    expect(told).toEqual([answer, { kind: 'ended', tag: 'murmur:chat:c8' }])

    // One the agent suggests is what it's waiting on you for.
    state.live = [{ id: 'rt8', session_key: 'c8', status: 'waiting' }]
    state.open.rt8 = [{ id: 'srq-2', method: 'approval', params: card('you said "every morning"') }]
    await watcher.chats()
    expect(told.at(-1)).toMatchObject({ kind: 'ask', note: { body: 'Set up “Morning news”?' } })
    expect(await watcher.selection('c8')).toMatchObject({ state: 'asking' })
  })

  it('leaves out what Murmur can’t answer, groups’ own chats and routine runs', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c7' }, { id: 'run1', source: 'cron' }]
    state.live = [
      { id: 'rt7', session_key: 'c7', status: 'waiting' },
      { id: 'rt8', session_key: 'room-session', status: 'waiting', title: 'Group: room-1' },
      { id: 'rt9', session_key: 'run1', status: 'working' },
    ]
    state.open.rt7 = [{ id: 'srq-3', method: 'terminal.read', params: {} }]
    state.open.rt8 = [{ id: 'srq-4', method: 'approval', params: {} }]
    await watcher.chats()
    state.messages.run1 = [{ role: 'user', content: 'You are running as a scheduled cron job' }, { role: 'assistant', content: 'Found it' }]
    state.live = []
    await watcher.chats()
    // Only that the chat's turn is over, for a Live Activity: nothing of the group's chat or the run.
    expect(told).toEqual([{ kind: 'ended', tag: 'murmur:chat:c7' }])
    expect(state.calls).not.toContain('session.events.since rt8')
  })

  it('tells a routine’s run like any chat once the person replies in it', async () => {
    const { state, told, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'run2', source: 'cron' }]
    const brief = { role: 'user', content: 'You are running as a scheduled cron job. Check the weather.' }
    state.messages.run2 = [brief, { role: 'assistant', content: 'Rain at 4.' }, { role: 'user', content: 'Clear by 6?' }]
    state.live = [{ id: 'rt12', session_key: 'run2', status: 'waiting' }]
    state.open.rt12 = [{ id: 'srq-5', method: 'clarify', params: { question: 'Which town?' } }]
    await watcher.chats()
    state.open.rt12 = []
    state.messages.run2 = [...state.messages.run2, { role: 'assistant', content: 'Yes, by half five.' }]
    state.live = [{ id: 'rt12', session_key: 'run2', status: 'idle' }]
    await watcher.chats()
    expect(told.map((m) => (m.kind === 'answered' ? `answered ${m.key}` : m.kind === 'ended' ? `ended ${m.tag}` : `${m.kind} ${m.note.body}`))).toEqual([
      'ask Which town?',
      'answered srq-5',
      'note Yes, by half five.',
    ])
  })
})

describe('routines', () => {
  it('tells a run that lands with something to say, under the routine’s name', async () => {
    const { state, told, watcher } = fakeHermes()
    state.runs.atlas = [{ id: 'cron_old', title: 'Brief · Oct 25 08:00', started_at: 100, end_reason: 'cron_complete', cron_job_id: 'j1' }]
    state.jobs.atlas = [{ id: 'j1', name: 'Morning brief', deliver: 'local' }]
    await watcher.runs()
    expect(told).toEqual([])

    state.runs.atlas = [{ id: 'cron_new', title: 'Brief · Oct 26 08:00', started_at: 200, end_reason: 'cron_complete', cron_job_id: 'j1' }, ...state.runs.atlas]
    state.messages.cron_new = [
      { role: 'user', content: 'You are running as a scheduled cron job. Brief me.' },
      { role: 'assistant', content: '## Rain at 4\nTake an umbrella.' },
    ]
    await watcher.runs()
    expect(told).toEqual([{ kind: 'note', note: { title: 'Morning brief', body: 'Rain at 4', tag: 'murmur:chat:cron_new', href: '/chat/atlas/cron_new', agent: atlas, from: ['atlas'] } }])
  })

  it('tells a run that Hermes shows with only what the routine asks (since 1.1.3) as the routine’s, not as a chat of yours', async () => {
    const { state, told, watcher } = fakeHermes()
    await watcher.runs()
    state.jobs.atlas = [{ id: 'j1', name: 'Morning brief', deliver: 'local' }]
    state.runs.atlas = [{ id: 'cron_a', started_at: 300, end_reason: 'cron_complete', cron_job_id: 'j1' }]
    state.sessions.atlas = [{ id: 'cron_a', source: 'cron' }]
    state.messages.cron_a = [
      { role: 'user', content: '[IMPORTANT: You are running as a scheduled cron job.]\n\nBrief me.', display_content: 'Brief me.', display_metadata: { job_prompt: 'Brief me.' } },
      { role: 'assistant', content: 'Rain at 4.' },
    ]
    state.live = [{ id: 'rt1', session_key: 'cron_a', status: 'working' }]
    await watcher.chats()
    state.live = []
    await watcher.chats()
    expect(told).toEqual([])
    await watcher.runs()
    expect(told.map((m) => m.kind === 'note' && [m.note.title, m.note.body])).toEqual([['Morning brief', 'Rain at 4.']])
  })

  it('tells a run Hermes put a word in for the model as the routine’s, not as a chat of yours', async () => {
    const { state, told, watcher } = fakeHermes()
    await watcher.runs()
    state.runs.atlas = [{ id: 'cron_a', started_at: 300, end_reason: 'cron_complete', cron_job_id: 'j1' }]
    state.jobs.atlas = [{ id: 'j1', name: 'Morning brief', deliver: 'local' }]
    state.messages.cron_a = [
      { role: 'user', content: 'You are running as a scheduled cron job. Brief me.' },
      { role: 'assistant', content: 'On it.' },
      { role: 'user', content: "You've reached the maximum number of tool-calling iterations allowed. Please provide a final response summarizing what you've found and accomplished so far, without calling any more tools." },
      { role: 'assistant', content: 'Rain at 4.' },
    ]
    await watcher.runs()
    expect(told.map((m) => m.kind === 'note' && [m.note.title, m.note.body])).toEqual([['Morning brief', 'Rain at 4.']])
  })

  it('stays quiet for nothing to report, and for results Telegram already has', async () => {
    const { state, told, watcher } = fakeHermes()
    await watcher.runs()
    state.runs.atlas = [
      { id: 'cron_a', started_at: 300, end_reason: 'cron_complete', cron_job_id: 'j1' },
      { id: 'cron_b', started_at: 301, end_reason: 'cron_complete', cron_job_id: 'j2' },
    ]
    state.jobs.atlas = [{ id: 'j1', name: 'Quiet one' }, { id: 'j2', name: 'Sent elsewhere', deliver: 'telegram' }]
    state.messages.cron_a = [{ role: 'assistant', content: '[SILENT]' }]
    state.messages.cron_b = [{ role: 'assistant', content: 'News!' }]
    await watcher.runs()
    expect(told).toEqual([])
  })

  it('notes the chat a routine was set up in, once', async () => {
    const { state, watcher } = fakeHermes()
    state.sessions.atlas = [{ id: 'c9', source: 'tui' }]
    state.jobs.atlas = [{ id: 'j9', name: 'Watch for AIS replies', deliver: 'local' }, { id: 'j8', name: 'Older', murmur_chat: 'c0' }]
    state.live = [{ id: 'rt9', session_key: 'c9', status: 'working' }]
    await watcher.chats()
    const made = (id: string) => JSON.stringify({ success: true, job_id: id, schedule: 'every 15m', next_run_at: 'soon' }, null, 2)
    state.messages.c9 = [
      { role: 'user', content: 'Watch my Gmail for AIS' },
      { role: 'tool', content: made('j9'), tool_name: 'tool_call' },
      { role: 'tool', content: made('j8'), tool_name: 'cronjob_manage' },
      { role: 'assistant', content: 'Done.' },
    ]
    state.live = [{ id: 'rt9', session_key: 'c9', status: 'idle' }]
    await watcher.chats()
    // One Murmur noted already keeps its chat.
    expect(state.writes).toEqual([{ agent: 'atlas', records: { 'murmur-routines': { j9: { chat: 'c9' } } } }])
  })

  it('tells what a routine set up in a chat found as that chat’s, and keeps it with the routine’s notes', async () => {
    const { state, told, watcher } = fakeHermes()
    // Noted by an older Murmur on the routine itself, where Hermes 0.23.2 takes no more: still read, and brought along.
    state.jobs.atlas = [{ id: 'j9', name: 'Watch for AIS replies', deliver: 'local', murmur_chat: 'c9', murmur_findings: [{ run: 'r0', at: 1000 }] }]
    await watcher.runs()
    state.runs.atlas = [
      { id: 'r2', started_at: 600, ended_at: 620, end_reason: 'cron_complete', cron_job_id: 'j9' },
      { id: 'r1', started_at: 500, ended_at: 510, end_reason: 'cron_complete', cron_job_id: 'j9' },
    ]
    const brief = { role: 'user', content: 'You are running as a scheduled cron job. Check Gmail.' }
    state.messages.r1 = [brief, { role: 'assistant', content: '[SILENT]' }]
    state.messages.r2 = [brief, { role: 'assistant', content: '**AIS replied.** Priya approved it.' }]
    await watcher.runs()
    expect(told).toEqual([
      {
        kind: 'note',
        note: { title: 'Watch for AIS replies', body: 'AIS replied. Priya approved it.', tag: 'murmur:chat:c9', href: '/chat/atlas/c9', agent: atlas, from: ['atlas'] },
      },
    ])
    expect(notes(state, 'atlas')).toEqual({
      j9: {
        findings: [
          { run: 'r2', at: 620_000 },
          { run: 'r0', at: 1000 },
        ],
      },
    })
    expect(state.jobs.atlas[0].murmur_findings).toEqual([{ run: 'r0', at: 1000 }])
  })

  it('tells it as the chat’s it was set up in when only Hermes knows which, unless that’s behind a group', async () => {
    const { state, told, watcher } = fakeHermes()
    const origin = (chat_id: string) => ({ platform: 'local', chat_id })
    state.jobs.atlas = [
      { id: 'j1', name: 'Plants', deliver: 'inbox', origin: origin('c9') },
      { id: 'j2', name: 'Rent', deliver: 'inbox', origin: origin('room') },
      { id: 'j3', name: 'News', deliver: 'inbox', origin: { platform: 'telegram', chat_id: 'c9' } },
    ]
    state.sessions.atlas = [{ id: 'c9', source: 'desktop' }, { id: 'room', source: 'bot_room' }]
    await watcher.runs()
    state.runs.atlas = ['j3', 'j2', 'j1'].map((job, i) => ({ id: `r-${job}`, started_at: 603 - i, ended_at: 610, end_reason: 'cron_complete', cron_job_id: job }))
    for (const job of ['j1', 'j2', 'j3']) state.messages[`r-${job}`] = [{ role: 'user', content: 'You are running as a scheduled cron job.' }, { role: 'assistant', content: 'Now.' }]
    await watcher.runs()
    expect(told.map((m) => m.kind === 'note' && m.note.tag).sort()).toEqual(['murmur:chat:c9', 'murmur:chat:r-j2', 'murmur:chat:r-j3'])
    expect(notes(state, 'atlas')).toMatchObject({ j1: { chat: 'c9' } })
    expect((notes(state, 'atlas') as Record<string, { chat?: string }>).j2?.chat).toBeUndefined()
  })

  it('tells once when a routine starts failing, and never as something it found', async () => {
    const { state, told, watcher } = fakeHermes()
    const failing = (streak: number, at: number) => ({
      last_status: 'error',
      last_error: 'RuntimeError: HTTP 401: Invalid API key',
      last_failure: { at: new Date(at * 1000).toISOString(), detail: 'RuntimeError: HTTP 401: Invalid API key' },
      failure_streak: streak,
      last_run_at: new Date(at * 1000).toISOString(),
    })
    state.jobs.atlas = [{ id: 'j9', name: 'Watch for AIS replies', deliver: 'local', murmur_chat: 'c9' }]
    await watcher.runs()
    const brief = { role: 'user', content: 'You are running as a scheduled cron job. Check Gmail.' }
    // Hermes's stock apology is the run's answer: what failed says why.
    const apology = {
      role: 'assistant',
      content: 'Your request was not processed. Send it again if you still want me to carry it out.',
      display_kind: 'failed_turn',
      display_metadata: { error: 'HTTP 401: Invalid API key' },
    }
    state.runs.atlas = [{ id: 'r1', started_at: 500, ended_at: 502, end_reason: 'cron_complete', cron_job_id: 'j9' }]
    state.messages.r1 = [brief, apology]
    Object.assign(state.jobs.atlas[0], failing(1, 502))
    await watcher.runs()
    expect(told).toEqual([
      {
        kind: 'note',
        note: { title: 'Watch for AIS replies', body: 'Couldn’t run: HTTP 401: Invalid API key', tag: 'murmur:chat:c9', href: '/chat/atlas/c9', agent: atlas, from: ['atlas'] },
      },
    ])
    // Still failing: already told.
    state.runs.atlas = [{ id: 'r2', started_at: 600, ended_at: 602, end_reason: 'cron_complete', cron_job_id: 'j9' }, ...state.runs.atlas]
    state.messages.r2 = [brief, apology]
    Object.assign(state.jobs.atlas[0], failing(2, 602))
    await watcher.runs()
    expect(told).toHaveLength(1)
    expect(notes(state, 'atlas')).toBeUndefined()
  })

  it('waits for Hermes to count a failed run on its routine before telling it', async () => {
    const { state, told, watcher } = fakeHermes()
    const now = Date.now() / 1000
    state.jobs.atlas = [{ id: 'j9', name: 'Morning note', deliver: 'local', last_status: 'ok', last_run_at: new Date((now - 3600) * 1000).toISOString() }]
    await watcher.runs()
    state.runs.atlas = [{ id: 'r1', started_at: now - 2, ended_at: now - 1, end_reason: 'cron_complete', cron_job_id: 'j9' }]
    state.messages.r1 = [
      { role: 'user', content: 'You are running as a scheduled cron job. Write the note.' },
      { role: 'assistant', content: '[CRON_FAILURE]\nThe calendar wouldn’t open.' },
    ]
    await watcher.runs()
    expect(told).toEqual([])
    Object.assign(state.jobs.atlas[0], {
      last_status: 'error',
      last_error: 'The calendar wouldn’t open.',
      failure_streak: 1,
      last_run_at: new Date(now * 1000).toISOString(),
    })
    await watcher.runs()
    expect(told).toMatchObject([{ kind: 'note', note: { title: 'Morning note', body: 'Couldn’t run: The calendar wouldn’t open.', href: '/chat/atlas/r1' } }])
  })

  it('tries a run again when Hermes didn’t answer about it', async () => {
    const { state, told, watcher } = fakeHermes()
    await watcher.runs()
    state.runs.atlas = [{ id: 'cron_c', started_at: 400, end_reason: 'cron_complete', cron_job_id: 'j1' }]
    state.jobs.atlas = [{ id: 'j1', name: 'Flight watch' }]
    state.messages.cron_c = [{ role: 'assistant', content: 'Your flight moved to 14:10.' }]
    state.failing.add('/api/sessions/cron_c/messages')
    await watcher.runs()
    expect(told).toEqual([])
    state.failing.clear()
    await watcher.runs()
    await watcher.runs()
    expect(told).toMatchObject([{ kind: 'note', note: { title: 'Flight watch', body: 'Your flight moved to 14:10.' } }])
  })
})

describe('groups', () => {
  const at = Date.now() / 1000
  const ev = (seq: number, kind: string, payload: Record<string, unknown> = {}) => ({
    seq,
    event_id: `e${seq}`,
    kind,
    actor: { kind: 'member', id: String(payload.member_id ?? 'you') },
    payload,
    created_at: at,
  })

  it('settles a round only after the sender accepts the end of its question', async () => {
    const { state, told, watcher, misses } = fakeHermes()
    state.rooms = [{ room_id: 'r', members: [{ member_id: 'a', profile: 'atlas', handle: 'atlas' }], latest_seq: 1 }]
    state.logs.r = [ev(1, 'message.user', { text: 'Hello' })]
    state.pending.r = [{ kind: 'approval', task_id: 't', member_id: 'a' }]
    misses.push('retry')
    await watcher.groups()
    await watcher.groups()
    expect(told.map((m) => m.kind)).toEqual(['ask'])
    state.rooms[0].latest_seq = 2
    state.logs.r.push(ev(2, 'room.activity'))
    misses.push('retry')
    await watcher.groups()
    expect(watcher.rounds()).toBe(true)
    await watcher.groups()
    expect(told.map((m) => m.kind)).toEqual(['ask', 'answered', 'ended'])
    expect(watcher.rounds()).toBe(false)
  })

  it('tells a round that ended with the last word from its agents', async () => {
    const { state, told, watcher } = fakeHermes()
    state.rooms = [{ room_id: 'room-1', name: 'Trip', members: [{ member_id: 'm1', profile: 'atlas', handle: 'atlas' }, { member_id: 'm2', profile: 'default', handle: 'hermes' }], latest_seq: 1 }]
    state.logs['room-1'] = [ev(1, 'message.user', { text: '@atlas thoughts?' })]
    await watcher.groups()
    expect(watcher.rounds()).toBe(true)

    state.pending['room-1'] = [{ kind: 'approval', task_id: 't1', request_id: 'apr-1', member_id: 'm1' }]
    await watcher.groups()
    expect(told).toEqual([{ kind: 'ask', key: 'group:room-1:apr-1', note: { title: 'Trip', body: 'Atlas needs your OK', tag: 'murmur:group:room-1', href: '/group/room-1', from: ['atlas', 'default'] } }])

    state.pending['room-1'] = []
    state.rooms[0].latest_seq = 3
    state.logs['room-1'] = [...state.logs['room-1'], ev(2, 'message.member', { member_id: 'm1', text: 'Lisbon, @hermes?' }), ev(3, 'room.activity')]
    await watcher.groups()
    expect(told.slice(1)).toEqual([
      { kind: 'answered', tag: 'murmur:group:room-1', decision: 'group:room-1:apr-1', key: 'group:room-1:apr-1' },
      { kind: 'note', note: { title: 'Trip', body: 'Atlas: Lisbon, @Hermes?', tag: 'murmur:group:room-1', href: '/group/room-1', from: ['atlas', 'default'] } },
    ])
    expect(watcher.rounds()).toBe(false)
  })

  it('says an OK given mid-round let the round go on, and when a round ends with nothing new', async () => {
    const { state, told, watcher } = fakeHermes()
    state.rooms = [{ room_id: 'room-3', name: 'Trip', members: [{ member_id: 'm1', profile: 'atlas', handle: 'atlas' }], latest_seq: 1 }]
    state.logs['room-3'] = [ev(1, 'message.user', { text: '@atlas book it' })]
    state.pending['room-3'] = [{ kind: 'approval', task_id: 't1', request_id: 'apr-1', member_id: 'm1' }]
    await watcher.groups()
    state.pending['room-3'] = []
    state.rooms[0].latest_seq = 2
    state.logs['room-3'].push(ev(2, 'message.member', { member_id: 'm1', text: 'On it' }))
    await watcher.groups()
    expect(told.slice(1)).toEqual([{ kind: 'answered', tag: 'murmur:group:room-3', decision: 'group:room-3:apr-1', key: 'group:room-3:apr-1', going: true }])

    state.rooms[0].latest_seq = 4
    state.logs['room-3'].push(ev(3, 'message.user', { text: 'Thanks' }), ev(4, 'room.activity'))
    await watcher.groups()
    expect(told.slice(2)).toEqual([{ kind: 'ended', tag: 'murmur:group:room-3' }])
  })

  it('follows a round longer than its last few messages until it ends', async () => {
    const { state, told, watcher } = fakeHermes()
    state.rooms = [{ room_id: 'room-2', name: 'Debate', members: [{ member_id: 'm1', profile: 'atlas', handle: 'atlas' }, { member_id: 'm2', profile: 'default', handle: 'hermes' }], latest_seq: 1 }]
    state.logs['room-2'] = [ev(1, 'message.user', { text: '@atlas @hermes trains or planes?' })]
    await watcher.groups()
    for (let seq = 2; seq <= 30; seq++) state.logs['room-2'].push(ev(seq, 'message.member', { member_id: seq % 2 ? 'm1' : 'm2', text: `Point ${seq}` }))
    state.rooms[0].latest_seq = 30
    await watcher.groups()
    expect(watcher.rounds()).toBe(true)
    expect(told).toEqual([])

    state.logs['room-2'].push(ev(31, 'room.activity'))
    state.rooms[0].latest_seq = 31
    await watcher.groups()
    expect(told).toEqual([{ kind: 'note', note: { title: 'Debate', body: 'Hermes: Point 30', tag: 'murmur:group:room-2', href: '/group/room-2', from: ['atlas', 'default'] } }])
  })

  it('names an agent from another server by its own name, though one of ours shares it', async () => {
    // Every Hermes calls its first agent `default`: Hermes seats the other server's as a peer.
    const { state, told, watcher } = fakeHermes()
    const elsewhere = { kind: 'peer', peer_id: 'b', installation_id: 'b', profile: 'default', capability_digest: 'f'.repeat(64) }
    state.rooms = [
      {
        room_id: 'room-4',
        name: 'Two homes',
        members: [
          // The room wrote ours down under the name it had then: ours goes by the one it has now.
          { member_id: 'hermes', profile: 'default', handle: 'hermes', display_name: 'Old name', target: { kind: 'local', profile: 'default' } },
          { member_id: 'alice', profile: 'default', handle: 'alice', display_name: 'Alice', target: elsewhere },
        ],
        latest_seq: 1,
      },
    ]
    state.logs['room-4'] = [ev(1, 'message.user', { text: 'Can you both hear me?' })]
    await watcher.groups()
    state.rooms[0].latest_seq = 3
    state.logs['room-4'].push(ev(2, 'message.member', { member_id: 'alice', text: 'Here, loud and clear.' }), ev(3, 'room.activity'))
    await watcher.groups()
    state.rooms[0].latest_seq = 4
    state.logs['room-4'].push(ev(4, 'message.user', { text: 'And you?' }))
    await watcher.groups()
    state.rooms[0].latest_seq = 6
    state.logs['room-4'].push(ev(5, 'message.member', { member_id: 'hermes', text: 'Same here.' }), ev(6, 'room.activity'))
    await watcher.groups()
    expect(told.map((m) => m.kind === 'note' && m.note.body)).toEqual(['Alice: Here, loud and clear.', 'Hermes: Same here.'])
  })

  it('says whose a group is: the agents of yours still in it, not another server’s nor one since deleted', async () => {
    const { state, told, watcher } = fakeHermes()
    const elsewhere = { kind: 'peer', peer_id: 'b', installation_id: 'b', profile: 'default', capability_digest: 'f'.repeat(64) }
    state.rooms = [
      {
        room_id: 'room-5',
        name: 'Trip',
        members: [
          { member_id: 'm1', profile: 'atlas', handle: 'atlas' },
          { member_id: 'm2', profile: 'let-go', handle: 'let-go' },
          { member_id: 'm3', profile: 'default', handle: 'alice', display_name: 'Alice', target: elsewhere },
        ],
        latest_seq: 1,
      },
    ]
    state.logs['room-5'] = [ev(1, 'message.user', { text: 'Where to?' })]
    state.pending['room-5'] = [{ kind: 'approval', task_id: 't1', request_id: 'apr-1', member_id: 'm1' }]
    await watcher.groups()
    state.pending['room-5'] = []
    state.rooms[0].latest_seq = 3
    state.logs['room-5'].push(ev(2, 'message.member', { member_id: 'm1', text: 'Lisbon' }), ev(3, 'room.activity'))
    await watcher.groups()
    expect(told.flatMap((m) => ('note' in m ? [[m.kind, m.note.from]] : []))).toEqual([['ask', ['atlas']], ['note', ['atlas']]])
  })

  it('counts in an agent made since it last looked at who there is', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { state, told, watcher } = fakeHermes()
      const atlasIn = { member_id: 'm1', profile: 'atlas', handle: 'atlas' }
      state.rooms = [{ room_id: 'room-6', name: 'Trip', members: [atlasIn], latest_seq: 1 }]
      state.logs['room-6'] = [ev(1, 'message.user', { text: 'Where to?' })]
      await watcher.groups()

      vi.advanceTimersByTime(10_000)
      state.profiles = [...state.profiles, { name: 'wren', is_default: false, display_name: 'Grandma Wren' }]
      state.rooms.push({ room_id: 'room-7', name: 'Post', members: [atlasIn, { member_id: 'm2', profile: 'wren', handle: 'wren' }], latest_seq: 1 })
      state.logs['room-7'] = [ev(1, 'message.user', { text: 'Anything today?' })]
      await watcher.groups()
      state.rooms[1].latest_seq = 3
      state.logs['room-7'].push(ev(2, 'message.member', { member_id: 'm2', text: 'Two letters' }), ev(3, 'room.activity'))
      await watcher.groups()
      expect(told).toMatchObject([{ kind: 'note', note: { title: 'Post', body: 'Grandma Wren: Two letters', from: ['atlas', 'wren'] } }])
      expect(state.calls.filter((c) => c === 'profiles.list')).toHaveLength(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('leaves groups as they are when Hermes answers without a list of them', async () => {
    const { state, watcher } = fakeHermes()
    state.rooms = undefined as never
    await expect(watcher.groups()).resolves.toBeUndefined()
  })
})

it('only answers the exact approval and uses the live id and inner id', async () => {
  const { state, watcher } = fakeHermes()
  state.sessions.atlas = [{ id: 'c' }]
  state.live = [{ session_key: 'c', id: 'runtime', status: 'waiting', turn_started_at: 100 }]
  const first = { method: 'approval', id: 'outer', params: { pattern_key: 'delete in root path', pattern_keys: ['delete in root path'], request_id: 'inner', command: 'rm -rf /tmp/demo', choices: ['once', 'deny'] } }
  const next = { ...first, id: 'new', params: { ...first.params, request_id: 'second' } }
  state.open.runtime = [first, next]
  const key = (await watcher.selection('c'))!.ask!.key
  expect(await watcher.answer('c', 'new', 'once')).toBe('stale')
  expect(await watcher.answer('c', key, 'deny')).toBe('accepted')
  state.open.runtime = [next]
  expect(await watcher.answer('c', key, 'once')).toBe('stale')
  state.open.runtime = [{ ...first, params: { ...first.params, choices: ['deny'] } }]
  expect(await watcher.answer('c', key, 'once')).toBe('stale')
  state.open.runtime = [{ ...first, params: { command: 'ls' } }]
  expect(await watcher.answer('c', key, 'once')).toBe('stale')
  expect(state.answers).toEqual([{ session_id: 'runtime', request_id: 'inner', choice: 'deny' }])
})

it('keeps looking past a failed pending read and refreshes corrected questions', async () => {
  const { state, watcher, told } = fakeHermes()
  state.sessions.atlas = [{ id: 'c' }, { id: 'd' }]
  state.live = [{ id: 'c', session_key: 'c', status: 'waiting' }, { id: 'd', session_key: 'd', status: 'working' }]
  const p = { command: 'ls', request_id: 'a', execution_generation: 1, choices: ['once', 'deny'] }
  state.open.c = [{ id: 'a', method: 'approval', params: p }]
  await watcher.chats()
  p.execution_generation++
  await watcher.chats()
  p.command = 'ls /tmp'
  await watcher.chats()
  const asks = told.filter((m) => m.kind === 'ask')
  expect(new Set(asks.map((a) => a.ask?.key)).size).toBe(3)
  expect(asks.at(-1)?.ask?.words).toBe('ls /tmp')
  state.failing.add('c')
  state.live[1].status = 'idle'
  state.messages.d = [{ role: 'assistant', content: 'Finished' }]
  await watcher.chats()
  expect(told.at(-1)).toMatchObject({ kind: 'note', note: { body: 'Finished' } })
  await expect(watcher.answer('c', asks.at(-1)!.ask!.key, 'once')).rejects.toThrow()
  expect(state.answers).toEqual([])
})

it.each(['new generation', 'queued', 'detach failed', 'resume lost'])('refuses gateway answers before attaching, even with %s', async (failure) => {
  const source = { hermes: 'h', chat: 'c' }
  const pending = { request_id: 'a', command: 'ls', execution_generation: 4, choices: ['once', 'deny'] }
  const key = liveAsk('a', 'approval', pending, source)!.key
  const calls: string[] = []
  const wire = gatewayWire(async <T,>(method: string) => {
    calls.push(method)
    if (method === 'profiles.list') return { profiles: [{ name: 'atlas' }] } as T
    if (method === 'session.list') return { sessions: [{ id: 'c' }] } as T
    if (method === 'session.active_list') return { sessions: [{ id: 'c', session_key: 'c', status: 'waiting' }] } as T
    if (method === 'approval.pending') return { approvals: [pending] } as T
    if (method === 'session.resume') {
      if (failure === 'resume lost') throw Error('timeout')
      return { session_id: 'c', subscription_id: 'sub', prompts: [{ ...pending, kind: 'approval',
        prompt_id: failure === 'queued' ? 'b' : 'a', execution_generation: failure === 'new generation' ? 5 : 4 }] } as T
    }
    if (method === 'session.detach' && failure === 'detach failed') throw Error('timeout')
    if (method === 'approval.respond') return { status: 'resolved', prompt_id: 'a' } as T
    return {} as T
  })
  const close = vi.fn()
  const open = vi.spyOn(sockets, 'openSocket').mockImplementation((_, handlers) => {
    queueMicrotask(() => handlers?.onOpen?.())
    return { call: wire.call, close }
  })
  try {
    const result = answerOnce({ target: { id: 'h' } } as Hermes, 'c', key, 'once')
    await expect(result).resolves.toBe('stale')
    expect(calls).not.toContain('approval.respond')
    expect(calls).not.toContain('session.resume')
    expect(close).toHaveBeenCalledOnce()
  } finally {
    open.mockRestore()
  }
})

it('shares an owner refresh and publishes it only after every agent answers', async () => {
  const lists: unknown[] = []
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const watcher = createWatcher({
    get: async () => null, tell: () => {},
    call: async <T,>(method: string, params = {} as Record<string, unknown>) => {
      if (method === 'profiles.list') return { profiles: [{ name: 'atlas' }, { name: 'ada' }] } as T
      if (method === 'session.list') {
        lists.push(params.profile)
        if (params.profile === 'ada') await gate
        return { sessions: [{ id: params.profile + '-session' }] } as T
      }
      throw Error(method)
    },
  })
  const first = watcher.identity('ada-session')
  await vi.waitFor(() => expect(lists).toEqual(['atlas', 'ada']))
  const settled = vi.fn()
  const second = watcher.identity('atlas-session').then(settled)
  await Promise.resolve()
  expect(settled).not.toHaveBeenCalled()
  release()
  expect((await first)?.agent.id).toBe('ada')
  await second
  expect(settled.mock.calls[0][0].agent.id).toBe('atlas')
  expect(lists).toEqual(['atlas', 'ada'])
})

it.each([false, true])('withholds a question replaced while reading its version (missed first read: %s)', async (miss) => {
  const { state, watcher } = fakeHermes()
  state.sessions.atlas = [{ id: 'c' }]
  state.live = [{ session_key: 'c', id: 'r', status: 'waiting', turn_started_at: 100 }]
  const request = (command: string) => ({ id: 'same', method: 'approval', params: { command, request_id: 'inner' } })
  state.open.r = [request('first')]
  let reads = 0
  state.status = () => {
    if (miss && !reads++) return false
    state.open.r = [request('second')]
    return true
  }
  expect(await watcher.selection('c')).toBeUndefined()
  expect((await watcher.selection('c'))?.ask?.words).toBe('second')
})

it('asks only who changed, retains missing turns and retries just the missing and busy agents', async () => {
  let now = 100_000
  const asked: string[] = []
  const told: Moment[] = []
  let failing = false
  const states = new Map([['ada', 'working'], ['atlas', 'waiting']])
  const wire = gatewayWire(async <T,>(method: string, params: Record<string, unknown>) => {
    if (method === 'profiles.list') return { profiles: ['ada', 'atlas', 'sky'].map(name => ({ name })) } as T
    if (method === 'approval.pending') return { approvals: [] } as T
    if (method === 'session.events.since') return { open_requests: [{ id: 'ask', method: 'approval', params: { command: 'ls' } }] } as T
    if (method !== 'session.active_list') throw Error(method)
    const profile = String(params.profile)
    asked.push(profile)
    if (failing && profile === 'atlas') return { sessions: [], partial: true } as T
    const status = states.get(profile)
    return { sessions: status ? [{ id: profile, session_key: profile, source: 'gui', status, message_count: 2 }] : [] } as T
  })
  const watcher = createWatcher({
    call: wire.call, byProfile: () => true, now: () => now, tell: m => void told.push(m),
    get: async <T,>(path: string) => path.endsWith('/status') ? null : {
      messages: [{ role: 'assistant', content: 'Done', timestamp: 101 }],
    } as T,
  })
  await watcher.chats()
  expect(asked.splice(0)).toEqual(['ada', 'atlas', 'sky'])
  expect(told.map(m => m.kind)).toEqual(['ask'])
  now += 300
  failing = true
  watcher.heard({ type: 'sessions.changed', payload: { profiles: ['atlas'] } })
  await watcher.chats()
  expect(asked.splice(0)).toEqual(['atlas'])
  expect(told.map(m => m.kind)).toEqual(['ask'])
  now += 1700
  states.set('ada', 'idle')
  await watcher.chats()
  expect(asked.splice(0).sort()).toEqual(['ada', 'atlas'])
  expect(told.map(m => m.kind)).toEqual(['ask', 'note'])
  expect(watcher.busy()).toBe(true)
  expect(watcher.nextLook()).toBe(8000)
  failing = false
  now += 2000
  watcher.heard({ type: 'sessions.changed', payload: { profiles: ['atlas'] } })
  await watcher.chats()
  expect(asked.splice(0)).toEqual(['atlas'])
  expect(watcher.nextLook()).toBe(2000)
  expect(told.map(m => m.kind)).toEqual(['ask', 'note'])
  now += 6000
  states.set('sky', 'idle')
  await watcher.chats()
  expect(asked.splice(0)).toEqual(['ada', 'atlas', 'sky'])
  // Sky's short reply was before the last look at Atlas, but after the last one at Sky.
  expect(told.at(-1)).toMatchObject({ kind: 'note', note: { href: '/chat/sky/sky' } })
  watcher.reconnect()
  await watcher.chats()
  expect(asked.splice(0)).toEqual(['ada', 'atlas', 'sky'])
  watcher.heard({ type: 'sessions.changed', payload: { changes: [{ profile: 'ada', full_refresh: true }] } })
  await watcher.chats()
  expect(asked).toEqual(['ada', 'atlas', 'sky'])
})

it('announces a question returned in a partial list right away and leaves an omitted turn alone', async () => {
  const told: Moment[] = []
  const observed = vi.fn()
  const first = { id: 'one', session_key: 'a', source: 'gui', status: 'working' }
  const other = { ...first, id: 'two', session_key: 'b' }
  let partial = false
  const wire = gatewayWire(async <T,>(method: string) => {
    if (method === 'profiles.list') return { profiles: [{ name: 'atlas' }] } as T
    if (method === 'approval.pending') return { approvals: [] } as T
    if (method === 'session.events.since') return { open_requests: [{ id: 'ask', method: 'approval', params: { command: 'ls' } }] } as T
    if (method === 'session.active_list') return { partial, sessions: partial ? [{ ...first, status: 'waiting' }] : [first, other] } as T
    throw Error(method)
  })
  const watcher = createWatcher({
    call: wire.call, byProfile: () => true, get: async () => null, tell: m => void told.push(m), observed,
  })
  await watcher.chats()
  partial = true
  watcher.heard({ type: 'sessions.changed', payload: { profiles: ['atlas'] } })
  await watcher.chats()
  expect(told.map(m => m.kind)).toEqual(['ask'])
  const current = observed.mock.calls.at(-1)![0]
  expect(current.get('a')).toMatchObject({ status: 'waiting' })
  expect(current.has('b')).toBe(true)
  expect(current.get('b')).toBeUndefined()
  expect((await watcher.selection('a'))?.state).toBe('asking')
  await expect(watcher.selection('b')).rejects.toThrow('Incomplete active list')
})

it('waits before polling again when a change throws after the active list arrived', async () => {
  const watcher = createWatcher({
    call: async <T,>() => ({ sessions: [] }) as T, get: async () => null, tell: () => {},
    changedChat: () => { throw Error('could not deliver') },
  })
  watcher.heard({ type: 'sessions.changed', payload: { changes: [{ profile: 'ada', session_ids: ['c'] }] } })
  await expect(watcher.chats()).rejects.toThrow('could not deliver')
  expect(watcher.nextLook()).toBeGreaterThan(0)
})

it('retries a missing agent once, then waits for whole checks even while another agent is busy', async () => {
  let now = 100_000
  const asked: string[] = []
  let working = true
  const wire = gatewayWire(async <T,>(method: string, params: Record<string, unknown>) => {
    if (method === 'profiles.list') return { profiles: [{ name: 'ada' }, { name: 'atlas' }] } as T
    if (method !== 'session.active_list') throw Error(method)
    asked.push(String(params.profile))
    if (params.profile === 'atlas') throw Error('away')
    return { sessions: [{ id: 'c', session_key: 'c', source: 'gui', status: working ? 'working' : 'idle' }] } as T
  })
  const watcher = createWatcher({
    call: wire.call, byProfile: () => true, now: () => now, tell: () => {},
    get: async <T,>() => ({ messages: [{ role: 'assistant', content: 'Done' }] }) as T,
  })
  const poll = async () => {
    now += watcher.nextLook()
    await watcher.chats()
    return asked.splice(0).sort()
  }
  expect(await poll()).toEqual(['ada', 'atlas'])
  expect(watcher.nextLook()).toBe(2000)
  expect(await poll()).toEqual(['ada', 'atlas'])
  working = false
  expect(await poll()).toEqual(['ada'])
  expect(watcher.nextLook()).toBe(6000)
  expect(await poll()).toEqual(['ada', 'atlas'])
  expect(watcher.nextLook()).toBe(10_000)
})
