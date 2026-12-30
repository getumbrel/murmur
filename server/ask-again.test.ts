import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createAskAgain,
  MARGIN_MS,
  questionIn,
  REACH_TRIES,
  RETRY_MS,
  TOO_LATE_MS,
  waitHermes,
  type AskHermes,
} from './ask-again.ts'
import { gatewayWire } from '../shared/chat-wire.ts'
import { along } from '../shared/routines.ts'
import type { HermesEvent } from './socket.ts'

// A Hermes as ask-again.ts meets it: a chat's saved rows over REST, and a socket that
// resumes the chat, takes the question, and says when the reply is over.

const HOUR = 60 * 60_000
const asked = { id: 1, role: 'user', content: 'What should I cook this week?', timestamp: 1 }
const stopped = {
  id: 2,
  role: 'assistant',
  content: 'Your request was not processed.',
  display_kind: 'failed_turn',
  timestamp: 2,
}

function fakeHermes() {
  const state = {
    rows: [asked, stopped] as Record<string, unknown>[],
    up: true,
    running: false,
    dashboard: false,
    resumed: undefined as string | undefined,
    before: undefined as ((method: string) => Promise<void>) | undefined,
    calls: [] as { method: string; params: Record<string, unknown> }[],
    sockets: 0,
    closed: 0,
    /** How the reply to the next question ends. */
    receipt: undefined as Record<string, unknown> | undefined,
    ends: { status: 'complete' } as Record<string, unknown>,
  }
  const hermes: AskHermes = {
    read: async <T>() => (state.up ? ({ messages: [...state.rows] } as T) : null),
    open: (handlers) => {
      state.sockets++
      const emit = (event: HermesEvent) => handlers.onEvent(event)
      queueMicrotask(() => handlers.onOpen())
      return {
        model: state.dashboard ? 'legacy' : 'gateway',
        call: async <T>(method: string, params: Record<string, unknown> = {}) => {
          state.calls.push({ method, params })
          await state.before?.(method)
          if (method === 'session.resume') return { session_id: state.dashboard ? 'rt' : state.resumed ?? params.session_id, running: state.running, revision: 4, execution_generation: 2 } as T
          if (method === 'prompt.submit') {
            const persisted_turn = { submission_id: params.submission_id, ...(state.ends.persisted_turn ?? {}) }
            setTimeout(() => emit({ type: 'message.complete', session_id: String(params.session_id), payload: { ...state.ends, persisted_turn } }), 5000)
            return (state.receipt ?? { submission_id: params.submission_id }) as T
          }
          return {} as T
        },
        close: () => void state.closed++,
      }
    },
  }
  return { state, hermes }
}

let dir: string
let fake: ReturnType<typeof fakeHermes>
const file = () => join(dir, 'ask-again.json')
const make = (there = true) => createAskAgain({ hermes: () => (there ? fake.hermes : null), file })
const kept = () =>
  (JSON.parse(readFileSync(file(), 'utf8')) as { held: { chat: string; at: number; tries: number }[] }).held
const submits = () => fake.state.calls.filter((c) => c.method === 'prompt.submit')

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-11-13T12:00:00Z') })
  dir = mkdtempSync(join(tmpdir(), 'murmur-ask-'))
  fake = fakeHermes()
})
afterEach(() => {
  vi.useRealTimers()
  rmSync(dir, { recursive: true, force: true })
})

describe('the question to ask again', () => {
  it('is the chat’s last message, when the reply to it is what stopped', () => {
    expect(questionIn([asked, stopped])).toEqual({ row: 1, text: 'What should I cook this week?' })
  })
  it('is whole, with what Murmur added kept beside your words', () => {
    const whole = `${asked.content}\n\n${along({ found: [], note: true })}`
    expect(questionIn([{ ...asked, api_content: whole }, stopped])).toEqual({ row: 1, text: whole })
  })
  it('is nothing once the chat has moved on, or the message was more than words', () => {
    expect(questionIn([asked, stopped, { id: 3, role: 'user', content: 'Never mind' }])).toBeUndefined()
    expect(questionIn([asked, { id: 2, role: 'assistant', content: 'Pasta.' }])).toBeUndefined()
    expect(
      questionIn([asked, { id: 2, role: 'assistant', content: '', tool_calls: [{}] } as never, { ...stopped, id: 3 }]),
    ).toBeUndefined()
    expect(questionIn([{ ...asked, pictures: ['a.png'] }, stopped])).toBeUndefined()
    expect(questionIn([])).toBeUndefined()
  })
  it('is never what Hermes told the model in the middle of a reply', () => {
    const tasks = '[Your active task list was preserved across context compression]\n- [ ] 3. Book the train (pending)\n[End of preserved task list]'
    const rows = [asked, { id: 2, role: 'assistant', content: 'Let me look.' }, { id: 3, role: 'user', content: tasks }, { ...stopped, id: 4 }]
    expect(questionIn(rows)).toBeUndefined()
  })
})

describe('a question kept for when the model is back', () => {
  it('is asked a minute after the limit lifts, in its own place, and then forgotten', async () => {
    const store = make()
    await store.hold('h', 'default', 'chat1', Date.now() + HOUR)
    expect(store.list('h')).toEqual([{ id: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/), profile: 'default', chat: 'chat1', at: Date.now() + HOUR, row: 1 }])
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS - 1000)
    expect(fake.state.sockets).toBe(0)
    await vi.advanceTimersByTimeAsync(2000)
    expect(fake.state.calls[1]).toMatchObject({
      method: 'session.mutate',
      params: { operation: 'rewind', expected_revision: 4, expected_generation: 2, payload: { target_message_id: 1 } },
    })
    expect(submits()).toEqual([
      {
        method: 'prompt.submit',
        params: expect.objectContaining({
          session_id: 'chat1',
          text: 'What should I cook this week?',
          profile: 'default',
        }),
      },
    ])
    // It stays on the chat until the reply is over, then lets go of everything.
    expect(fake.state.closed).toBe(0)
    await vi.advanceTimersByTimeAsync(6000)
    expect(fake.state.closed).toBe(1)
    expect(store.list('h')).toEqual([])
    expect(kept()).toEqual([])
  })

  it('goes whole, with which words are yours, and is known by them after', async () => {
    const whole = `${asked.content}\n\n${along({ found: [], note: true })}`
    fake.state.rows = [{ ...asked, api_content: whole }, stopped]
    const store = make()
    await store.hold('h', 'default', 'chat1', Date.now() + HOUR)
    store.stop()
    // (Kept by a hash of the whole, which still fits the row after a restart.)
    const again = make()
    await again.resume()
    expect(again.list('h')).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 1000)
    expect(submits()[0].params).toMatchObject({ text: whole, words: asked.content })
    again.stop()
  })

  it('is let go, unasked, when the person wrote since', async () => {
    const store = make()
    await store.hold('h', 'default', 'chat1', Date.now() + HOUR)
    fake.state.rows.push({ id: 3, role: 'user', content: 'Never mind', timestamp: 3 })
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 1000)
    expect(fake.state.sockets).toBe(0)
    expect(store.list('h')).toEqual([])
  })

  it('is let go when a later message stopped the same way: that one wasn’t asked for', async () => {
    const store = make()
    await store.hold('h', 'default', 'chat1', Date.now() + HOUR)
    fake.state.rows = [
      { ...asked, id: 5, content: 'Something else', timestamp: 5 },
      { ...stopped, id: 6, timestamp: 6 },
    ]
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 1000)
    expect(fake.state.sockets).toBe(0)
    expect(store.list('h')).toEqual([])
  })

  it('isn’t kept when the chat doesn’t end on a question that can be asked again', async () => {
    const store = make()
    fake.state.rows = [asked, { id: 2, role: 'assistant', content: 'Pasta.', timestamp: 2 }]
    expect(await store.hold('h', 'default', 'chat1', Date.now() + HOUR)).toBe(false)
    fake.state.rows = [asked, stopped]
    fake.state.up = false
    expect(await store.hold('h', 'default', 'chat1', Date.now() + HOUR)).toBe(false)
    expect(store.list('h')).toEqual([])
  })

  it('isn’t asked when it was cancelled', async () => {
    const store = make()
    await store.hold('h', 'default', 'chat1', Date.now() + HOUR)
    store.cancel('h', 'chat1')
    await vi.advanceTimersByTimeAsync(2 * HOUR)
    expect(fake.state.sockets).toBe(0)
    expect(kept()).toEqual([])
  })

  it('leaves a chat that’s already replying alone', async () => {
    const store = make()
    fake.state.running = true
    await store.hold('h', 'default', 'chat1', Date.now() + HOUR)
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 1000)
    expect(submits()).toEqual([])
    expect(store.list('h')).toEqual([])
  })

  it('waits once more when the limit is still there, then lets go', async () => {
    const store = make()
    const first = Date.now() + HOUR
    await store.hold('h', 'default', 'chat1', first, 1, 'original')
    const original = store.list('h')[0].id
    const second = first + 2 * HOUR
    fake.state.ends = { status: 'error', persisted_turn: { user_row_id: 1 }, error_surface: { code: 'rate_limit', resets_at: second / 1000 } }
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 6000)
    expect(submits()).toHaveLength(1)
    expect(kept()).toEqual([expect.objectContaining({ chat: 'chat1', at: second, tries: 1 })])
    expect(store.list('h')[0].id).not.toBe(original)
    expect(await store.outcome('h', 'original')).toBeUndefined()
    // (Hermes saved the new stopped reply in the old one's place.)
    await vi.advanceTimersByTimeAsync(2 * HOUR + 6000)
    expect(submits()).toHaveLength(2)
    expect(store.list('h')).toEqual([])
  })

  it('looks again when Hermes is out of reach, and gives up after a few tries', async () => {
    const store = make()
    await store.hold('h', 'default', 'chat1', Date.now() + HOUR)
    fake.state.up = false
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 1000)
    expect(store.list('h')).toHaveLength(1)
    fake.state.up = true
    await vi.advanceTimersByTimeAsync(RETRY_MS + 1000)
    expect(submits()).toHaveLength(1)

    fake = fakeHermes()
    fake.state.up = false
    const other = make()
    await other.hold('h', 'default', 'chat2', Date.now() + HOUR)
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + REACH_TRIES * RETRY_MS + 1000)
    expect(other.list('h')).toEqual([])
    expect(fake.state.sockets).toBe(0)
  })

  it('carries on after a restart, and drops what’s long past its time', async () => {
    const before = make()
    await before.hold('h', 'default', 'chat1', Date.now() + HOUR)
    before.stop()
    const again = make()
    await again.resume()
    expect(again.list('h')).toEqual([expect.objectContaining({ chat: 'chat1' })])
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 6000)
    expect(submits()).toHaveLength(1)

    await again.hold('h', 'default', 'chat3', Date.now() + HOUR)
    again.stop()
    vi.setSystemTime(Date.now() + HOUR + TOO_LATE_MS + 2 * MARGIN_MS)
    const late = make()
    await late.resume()
    await vi.advanceTimersByTimeAsync(1000)
    expect(late.list('h')).toEqual([])
    expect(submits()).toHaveLength(1)
  })

  it('is let go when its Hermes was removed from Murmur', async () => {
    const tell = vi.fn()
    const store = createAskAgain({ hermes: () => fake.hermes, file, tell })
    expect(await store.hold('h', 'default', 'chat1', Date.now() + HOUR)).toMatchObject({ id: expect.any(String) })
    store.drop('h')
    expect(tell).toHaveBeenLastCalledWith('h', 'chat1', 'gone', undefined, { id: expect.any(String) })
    await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 1000)
    expect(store.list('h')).toEqual([])
  })
})

it('lets one phone ask early, checking the same time and row as the timer', async () => {
  const tell = vi.fn()
  const store = createAskAgain({ hermes: () => fake.hermes, file, tell })
  const at = Date.now() + HOUR
  await store.hold('h', 'default', 'c', at)
  expect(await store.tryNow('h', 'c', at - 1)).toBe('stale')
  expect(store.cancel('h', 'c', at - 1)).toBe(false)
  expect(await Promise.all([store.tryNow('h', 'c', at), store.tryNow('h', 'c', at)])).toEqual(['accepted', 'stale'])
  await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS)
  expect(submits()).toHaveLength(1)
  expect(tell.mock.calls).toEqual([['h', 'c', 'waiting', at, { id: expect.any(String) }], ['h', 'c', 'working', undefined, { id: expect.any(String) }], ['h', 'c', 'done', undefined, { id: expect.any(String) }]])
  store.stop()
})

it.each([0, 864])('rejects a replaced wait even %i milliseconds apart, across a restart', async (apart) => {
  const at = Math.floor((Date.now() + HOUR) / 1000) * 1000 + 123
  const store = make()
  await store.hold('h', 'default', 'c', at)
  const first = store.list('h')[0].id
  expect(store.cancel('h', 'c', first)).toBe(true)
  await store.hold('h', 'default', 'c', at + apart)
  const next = store.list('h')[0].id
  expect(next).not.toBe(first)
  store.stop()

  const again = make()
  await again.resume()
  expect(again.list('h')[0].id).toBe(next)
  expect(again.cancel('h', 'c', first)).toBe(false)
  expect(await again.tryNow('h', 'c', first)).toBe('stale')
  expect(fake.state.calls).toEqual([])
  expect(await again.tryNow('h', 'c', next)).toBe('accepted')
  await vi.advanceTimersByTimeAsync(6000)
  expect(submits()).toHaveLength(1)
  again.stop()
})

it('ends a cancelled or changed wait without submitting anything', async () => {
  const tell = vi.fn()
  const store = createAskAgain({ hermes: () => fake.hermes, file, tell })
  const at = Date.now() + HOUR
  await store.hold('h', 'default', 'c', at)
  store.cancel('h', 'c')
  expect(tell).toHaveBeenLastCalledWith('h', 'c', 'gone', undefined, { id: expect.any(String) })
  await store.hold('h', 'default', 'c', at)
  fake.state.rows.push({ id: 3, role: 'user', content: 'Changed', timestamp: 3 })
  await store.changed('h', 'c')
  expect(store.list('h')).toEqual([])
  expect(await store.tryNow('h', 'c', at)).toBe('stale')
  expect(tell).toHaveBeenLastCalledWith('h', 'c', 'gone', undefined, { id: expect.any(String) })
  expect(submits()).toHaveLength(0)
  store.stop()
})

it.each(['session.resume', 'prompt.submit'])('allows just one winner during %s', async (stage) => {
  const tell = vi.fn()
  const store = createAskAgain({ hermes: () => fake.hermes, file, tell })
  const at = Date.now() + HOUR
  await store.hold('h', 'default', 'c', at)
  let release!: () => void
  fake.state.before = async (method) => {
    if (stage === method) await new Promise<void>((resolve) => { release = resolve })
  }
  const { id } = store.list('h')[0]
  const asking = store.tryNow('h', 'c', id)
  await vi.advanceTimersByTimeAsync(1)
  const late = stage === 'prompt.submit'
  expect(store.list('h')).toHaveLength(late ? 0 : 1)
  expect(store.cancel('h', 'c', id)).toBe(!late)
  expect(store.tooLate('h', 'c', id)).toBe(late)
  expect(store.tooLate('h', 'c', 'another')).toBe(false)
  expect(await store.tryNow('h', 'c', at)).toBe('stale')
  release()
  expect(await asking).toBe(late ? 'accepted' : 'stale')
  expect(store.cancel('h', 'c', at)).toBe(false)
  expect(submits()).toHaveLength(late ? 1 : 0)
  await vi.advanceTimersByTimeAsync(6000)
  expect(tell.mock.calls.map((c) => c[2])).toEqual(late ? ['waiting', 'working', 'done'] : ['waiting', 'gone'])
  store.stop()
})

it.each(['first', 'after resume', 'changed', 'cancelled', 'slow', 'offline'])('rechecks only the read on an early press (%s)', async (stage) => {
  const store = make()
  const at = Date.now() + HOUR
  await store.hold('h', 'default', 'c', at)
  const read = fake.hermes.read
  let calls = 0
  fake.hermes.read = async (path) => {
    calls++
    if (stage === 'slow') {
      await new Promise((done) => setTimeout(done, 4000))
      return read(path)
    }
    await new Promise((done) => setTimeout(done, 10))
    if (stage === 'offline') return null
    if (calls === (stage === 'after resume' ? 2 : 1)) return null
    return read(path)
  }
  const press = store.tryNow('h', 'c', at)
  await vi.advanceTimersByTimeAsync(1)
  expect(await store.tryNow('h', 'c', at)).toBe('stale')
  if (stage === 'changed') fake.state.rows[0] = { ...asked, content: 'Different' }
  if (stage === 'cancelled') expect(store.cancel('h', 'c', at)).toBe(true)
  await vi.advanceTimersByTimeAsync(8100)
  const sent = stage === 'first' || stage === 'after resume' || stage === 'slow'
  if (stage === 'slow') expect(calls).toBe(2)
  expect(await press).toBe(sent ? 'accepted' : stage === 'offline' ? 'unreachable' : 'stale')
  expect(submits()).toHaveLength(sent ? 1 : 0)
  expect(fake.state.calls.filter((c) => c.method === 'session.mutate')).toHaveLength(sent ? 1 : 0)
  expect(store.list('h')).toHaveLength(stage === 'offline' ? 1 : 0)
  store.stop()
})

it.each(['same', 'other', 'different words', 'duplicate', 'busy'])('checks the saved turn after losing the submit receipt (%s)', async (stage) => {
  const store = make()
  const at = Date.now() + HOUR
  await store.hold('h', 'default', 'c', at)
  fake.state.before = async (method) => {
    if (method !== 'prompt.submit') return
    const submission = submits()[0].params.submission_id
    fake.state.rows = [
      { ...asked, id: 3, content: stage === 'different words' ? 'Other' : asked.content,
        display_metadata: { submission_id: stage === 'other' ? 'another' : submission } },
      { id: 4, role: 'assistant', content: 'Finished', timestamp: 2 },
    ]
    if (stage === 'duplicate') fake.state.rows.unshift({ ...fake.state.rows[0], id: 1 })
    if (stage === 'busy') fake.hermes.busy = async () => true
    throw Error('Lost receipt')
  }
  expect(await store.tryNow('h', 'c', at)).toBe(stage === 'same' ? 'accepted' : 'unreachable')
  expect(submits()).toHaveLength(1)
  expect(store.list('h')).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(JSON.parse(readFileSync(file(), 'utf8')).recovery).toHaveLength(stage === 'same' ? 0 : 1)
  store.stop()
})

it.each(['changed', 'conflict', 'lost'])('never repeats a destructive write after a %s response', async (stage) => {
  const store = make()
  const at = Date.now() + HOUR
  await store.hold('h', 'default', 'c', at)
  fake.state.before = async (method) => {
    if (method === 'session.resume' && stage === 'changed') fake.state.rows[0] = { ...asked, content: 'Different' }
    if (method === 'session.mutate' && stage === 'conflict')
      throw Object.assign(new Error('Changed'), { data: { reason: 'stale_revision', revision: 5 } })
    if (method === 'prompt.submit' && stage === 'lost') {
      fake.state.rows = []
      throw new Error('Disconnected')
    }
  }
  expect(await store.tryNow('h', 'c', at)).toBe(stage === 'lost' ? 'unreachable' : 'stale')
  expect(fake.state.calls.filter((c) => c.method === 'session.mutate')).toHaveLength(stage === 'changed' ? 0 : 1)
  expect(submits()).toHaveLength(stage === 'lost' ? 1 : 0)
  expect(kept()).toEqual([])
  if (stage === 'lost') {
    const restarted = make()
    await restarted.resume()
    expect(restarted.list('h')).toEqual([])
    expect(JSON.parse(readFileSync(file(), 'utf8')).recovery).toMatchObject([{ chat: 'c', text: asked.content }])
  }
  store.stop()
})

it.each(['', 'different'])('requires the held gateway session before a cut (%s)', async (resumed) => {
  fake.state.resumed = resumed
  const store = make()
  const wait = await store.hold('h', 'default', 'c', Date.now() + HOUR)
  if (!wait) throw Error()
  expect(await store.tryNow('h', 'c', wait.id)).toBe(resumed ? 'stale' : 'unreachable')
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.state.calls.map((c) => c.method)).toEqual(['session.resume'])
  expect(kept()).toHaveLength(resumed ? 0 : 1)
  store.stop()
})

it.each([0, undefined])('does not sort a newer user row behind a failure (%s)', async (timestamp) => {
  const store = make()
  const wait = await store.hold('h', 'default', 'c', Date.now() + HOUR)
  if (!wait) throw Error()
  fake.state.rows.push({ ...asked, id: 3, timestamp })
  expect(await store.tryNow('h', 'c', wait.id)).toBe('stale')
  expect(fake.state.calls).toEqual([])
  store.stop()
})

it('keeps the copy when a different submission finishes on the same connection', async () => {
  fake.state.ends.persisted_turn = { user_row_id: 444, submission_id: undefined }
  const tell = vi.fn()
  const store = createAskAgain({ file, hermes: () => fake.hermes, tell })
  await store.hold('h', 'default', 'c', Date.now() + HOUR)
  await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 6000)
  expect(tell.mock.calls.map((c) => c[2])).toEqual(['waiting', 'working'])
  expect(JSON.parse(readFileSync(file(), 'utf8')).recovery[0].text).toBe(asked.content)
  store.stop()
})

it('never assigns a second wait to an unknown row', async () => {
  const store = make()
  const at = Date.now() + HOUR
  fake.state.ends = { status: 'error', error_surface: { resets_at: (at + HOUR) / 1000 } }
  await store.hold('h', 'default', 'c', at)
  await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 6000)
  expect(store.list('h')).toEqual([])
  fake.state.rows[0] = { ...asked, id: 9, content: 'Different' }
  await vi.advanceTimersByTimeAsync(HOUR)
  expect(submits()).toHaveLength(1)
})

it('does not replay a saved wait until its row checks out, and retries a temporary failure', async () => {
  const store = make()
  const at = Date.now() + HOUR
  await store.hold('h', 'default', 'c', at)
  store.stop()
  fake.state.up = false
  const tell = vi.fn()
  const next = createAskAgain({ hermes: () => fake.hermes, file, tell })
  await next.resume()
  expect(next.list('h')).toEqual([])
  expect(tell).not.toHaveBeenCalled()
  fake.state.up = true
  await vi.advanceTimersByTimeAsync(RETRY_MS)
  expect(tell).toHaveBeenLastCalledWith('h', 'c', 'waiting', at, { id: next.list('h')[0].id })
  fake.state.rows = []
  await next.changed('h', 'c')
  expect(tell).toHaveBeenLastCalledWith('h', 'c', 'gone', undefined, { id: expect.any(String) })
  next.stop()
})

it('treats a deleted conversation differently from an interrupted read', async () => {
  let status = 503
  const hermes = waitHermes({
    socketUrl: async () => new URL('ws://di-wirefix.invalid'),
    send: async () => ({ status, body: null }),
  })
  expect(await hermes.read('/messages')).toBeNull()
  status = 404
  expect(await hermes.read('/messages')).toEqual({ messages: [] })
})

it('keeps the same row on the dashboard, with Cancel alone, even after a restart', async () => {
  fake.state.dashboard = true
  fake.hermes.canTryNow = async () => false
  const store = make()
  const at = Date.now() + HOUR
  expect(await store.hold('h', 'default', 'c', at, 5)).toBe(false)
  expect(await store.hold('h', 'default', 'c', at, 1)).toMatchObject({ id: expect.any(String) })
  expect(await store.tryNow('h', 'c', at)).toBe('stale')
  expect(store.cancel('h', 'c', at)).toBe(true)
  expect(await store.hold('h', 'default', 'c', at, 1)).toMatchObject({ id: expect.any(String) })
  store.stop()
  const tell = vi.fn()
  const restarted = createAskAgain({ file, hermes: () => fake.hermes, tell })
  await restarted.resume()
  expect(restarted.list('h')[0]).toMatchObject({ row: 1, now: false })
  expect(tell.mock.calls).toEqual([['h', 'c', 'waiting', at, { id: restarted.list('h')[0].id, now: false }]])
  expect(await restarted.tryNow('h', 'c', at)).toBe('stale')
  expect(fake.state.calls).toEqual([])
  await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS + 6000)
  expect(fake.state.calls.map((c) => c.method)).toEqual(['session.resume', 'prompt.submit'])
  expect(submits()[0].params).toMatchObject({
    text: asked.content, truncate_before_row_id: 1, confirm_truncate: true, confirm_empty_truncate: true,
  })
  restarted.stop()
})

it('reads the dashboard tail again after resume, including the words on the same row', async () => {
  fake.state.dashboard = true
  fake.hermes.canTryNow = async () => false
  const tell = vi.fn()
  const store = createAskAgain({ file, hermes: () => fake.hermes, tell })
  await store.hold('h', 'default', 'c', Date.now() + HOUR)
  fake.state.before = async () => { fake.state.rows[0] = { ...asked, content: 'Changed' } }
  await vi.advanceTimersByTimeAsync(HOUR + MARGIN_MS)
  expect(tell).toHaveBeenLastCalledWith('h', 'c', 'gone', undefined, { id: expect.any(String), now: false })
  expect(submits()).toHaveLength(0)
  store.stop()
})

describe('a wait from before Murmur kept a hash of the words', () => {
  const old = (at: number, row?: number) => writeFileSync(file(), JSON.stringify({
    held: [{ connection: 'h', profile: 'default', chat: 'c', row, at, tries: 1 }],
  }))

  it('binds once, even if Hermes is away until after the wait is due', async () => {
    const at = Date.now() + 1000
    old(at, 1)
    const store = make()
    fake.state.up = false
    await store.resume()
    await vi.advanceTimersByTimeAsync(MARGIN_MS + 2000)
    expect(store.list('h')).toEqual([])
    expect(kept()).toHaveLength(1)
    fake.state.up = true
    await vi.advanceTimersByTimeAsync(RETRY_MS)
    expect(submits()[0].params.text).toBe(asked.content)
    store.stop()
  })

  it('saves the hash before replay and never binds the row again', async () => {
    const at = Date.now() + HOUR
    old(at, 1)
    const read = vi.spyOn(fake.hermes, 'read')
    const store = make()
    await store.resume()
    expect(read).toHaveBeenCalledTimes(1)
    expect(kept()).toEqual([expect.objectContaining({ row: 1, tries: 1, digest: expect.stringMatching(/^[a-f0-9]{64}$/) })])
    store.stop()
    fake.state.rows[0] = { ...asked, content: 'Other words' }
    const again = make()
    await again.resume()
    expect(kept()).toEqual([])
    again.stop()
  })

  it.each([undefined, 5])('lets go when row %s cannot be identified at the end', async (row) => {
    old(Date.now() + HOUR, row)
    const tell = vi.fn()
    const store = createAskAgain({ file, hermes: () => fake.hermes, tell })
    await store.resume()
    expect(tell.mock.calls).toEqual([['h', 'c', 'gone', undefined, { id: expect.any(String) }]])
    expect(kept()).toEqual([])
    store.stop()
  })
})

describe('a question cut away before the send', () => {
  // A copy left by an earlier version, before there were receipts.
  function restart() {
    const store = make()
    return store.resume().then(() => store)
  }

  beforeEach(() => {
    const copy = { connection: 'h', profile: 'default', chat: 'c', row: 3, text: asked.content, tries: 0, at: Date.now() }
    writeFileSync(file(), JSON.stringify({ held: [], recovery: [copy] }))
  })

  it('belongs to one Hermes, agent and conversation and only one page can take it', async () => {
    const store = await restart()
    expect(await store.recover('other', 'default', 'c')).toBeUndefined()
    expect(await store.recover('h', 'other', 'c')).toBeUndefined()
    expect(await store.recover('h', 'default', 'other')).toBeUndefined()
    // The same words on an earlier row are another question.
    const copy = await store.recover('h', 'default', 'c')
    expect(copy?.text).toBe(asked.content)
    expect(await store.acknowledge('other', 'default', 'c', copy!.key, 'first')).toBe(false)
    expect(await store.acknowledge('h', 'default', 'other', copy!.key, 'first')).toBe(false)
    expect(await store.acknowledge('h', 'default', 'c', copy!.key, 'first')).toBe(true)
    expect(await store.acknowledge('h', 'default', 'c', copy!.key, 'second')).toBe(false)
    store.stop()
    const next = await restart()
    expect(await next.recover('h', 'default', 'c')).toBeUndefined()
    expect(await next.acknowledge('h', 'default', 'c', copy!.key, 'first')).toBe(true)
    expect(readFileSync(file(), 'utf8')).not.toContain(asked.content)
    next.stop()
  })

  it('checks the winning receipt again on return and retires it after delivery', async () => {
    const store = await restart()
    const copy = await store.recover('h', 'default', 'c')
    const check = () => store.acknowledge('h', 'default', 'c', copy!.key, 'first')
    expect(await check()).toBe(true)
    fake.state.up = false
    expect(await check()).toBeUndefined()
    fake.state.up = true
    fake.state.rows.push({ ...asked, id: 4 })
    expect(await check()).toBe(false)
    expect(JSON.parse(readFileSync(file(), 'utf8')).taken).toEqual([])
    store.stop()
  })

  it('does not put back words that reached Hermes while the page was away', async () => {
    const store = await restart()
    const copy = await store.recover('h', 'default', 'c')
    fake.state.rows.push({ ...asked, id: 4 })
    expect(await store.acknowledge('h', 'default', 'c', copy!.key, 'late')).toBe(false)
    expect(readFileSync(file(), 'utf8')).not.toContain(asked.content)
    store.stop()
  })

  it('keeps the copy through a busy turn or unread history, then finds the saved question pages back', async () => {
    const store = await restart()
    const look = () => store.recover('h', 'default', 'c')
    fake.hermes.busy = async () => true
    expect(await look()).toBeUndefined()
    fake.hermes.busy = async () => false
    fake.state.up = false
    expect(await look()).toBeUndefined()
    expect(readFileSync(file(), 'utf8')).toContain(asked.content)
    const read = vi.spyOn(fake.hermes, 'read')
      .mockResolvedValueOnce({ messages: Array.from({ length: 100 }, (_, i) => ({ ...stopped, id: i + 5 })) })
      .mockResolvedValueOnce({ messages: [{ ...asked, id: 4 }] })
    expect(await look()).toBeUndefined()
    expect(read.mock.calls[1][0]).toContain('offset=100')
    expect(readFileSync(file(), 'utf8')).not.toContain(asked.content)
    store.stop()
  })
})

describe('evidence of the same send', () => {
  const copies = () => JSON.parse(readFileSync(file(), 'utf8')).recovery

  it.each(['matching', 'paged', 'second end', 'adapter', 'refused', 'early conflict', 'early match'])('keeps disputed evidence through %s', async (stage) => {
    const tell = vi.fn()
    const open = fake.hermes.open
    fake.hermes.open = (handlers) => {
      const socket = open(handlers)
      return stage === 'adapter' ? { ...socket, call: gatewayWire(socket.call).call } : socket
    }
    fake.state.rows[0] = { ...asked, display_metadata: { submission_id: 'original' } }
    fake.state.before = async (method) => {
      if (method === 'session.mutate' && stage === 'refused')
        throw Object.assign(Error(), { data: { reason: 'stale_revision' } })
      if (method !== 'prompt.submit') return
      const submission_id = submits()[0].params.submission_id
      fake.state.rows = [{ ...asked, id: 5, content: stage === 'paged' ? 'Other' : asked.content, display_metadata: { submission_id } },
        ...Array.from({ length: 221 }, (_, i) => ({ id: 6 + i, role: 'tool', timestamp: 6 + i }))]
      fake.state.receipt = { user_row_id: 5, submission_id: stage === 'adapter' ? 'other' : submission_id }
      fake.state.ends.persisted_turn = { user_row_id: 5 }
    }
    const original = fake.hermes.open
    if (stage.startsWith('early')) fake.hermes.open = (handlers) => {
      const socket = original(handlers)
      return { ...socket, call: async <T,>(method: string, params: Record<string, unknown> = {}) => {
        const result = await socket.call<T>(method, params)
        if (method === 'prompt.submit') {
          const ids = ['other', params.submission_id]
          if (stage === 'early match') ids.reverse()
          for (const submission_id of ids) handlers.onEvent({ type: 'message.complete', session_id: 'c',
            payload: { status: 'complete', persisted_turn: { user_row_id: 5, submission_id } } })
        }
        return result
      } }
    }
    if (stage === 'second end') fake.hermes.open = (handlers) => original({
      ...handlers,
      onEvent: (end) => {
        handlers.onEvent({ ...end, payload: { persisted_turn: { user_row_id: 5, submission_id: 'other' } } })
        handlers.onEvent(end)
      },
    })
    fake.hermes.read = async <T,>(path: string) => {
      const query = new URL(path, 'http://localhost').searchParams
      const end = fake.state.rows.length - Number(query.get('offset'))
      return { messages: fake.state.rows.slice(Math.max(0, end - Number(query.get('limit'))), end) } as T
    }
    const store = createAskAgain({ file, hermes: () => fake.hermes, tell })
    await store.hold('h', 'default', 'c', Date.now() + HOUR)
    expect(await store.tryNow('h', 'c', store.list('h')[0].id)).toBe(
      stage === 'refused' ? 'stale' : stage === 'adapter' ? 'unreachable' : 'accepted')
    await vi.advanceTimersByTimeAsync(6000)
    expect(submits()).toHaveLength(stage === 'refused' ? 0 : 1)
    expect(await store.recover('h', 'default', 'c')).toBeUndefined()
    expect(copies()).toMatchObject(['matching', 'refused'].includes(stage) ? [] : [{ text: asked.content, conflict: true }])
    expect(tell.mock.calls.some((c) => c[2] === 'done')).toBe(stage === 'matching')
    store.stop()
  })

  it.each(['matching', 'other id', 'other words', 'other saved id'])('checks a row-only receipt against the send and saved row (%s)', async (stage) => {
    const tell = vi.fn()
    const store = createAskAgain({ file, hermes: () => fake.hermes, tell })
    fake.state.receipt = { user_row_id: 5 }
    fake.state.ends.persisted_turn = { user_row_id: 5, ...(stage === 'other id' && { submission_id: 'different' }) }
    await store.hold('h', 'default', 'c', Date.now() + HOUR)
    expect(await store.tryNow('h', 'c', store.list('h')[0].id)).toBe('accepted')
    const sent = submits()[0].params.submission_id
    fake.state.rows = [{ ...asked, id: 5, content: stage === 'other words' ? 'Other' : asked.content,
      submission_id: stage === 'other saved id' ? 'another' : sent }]
    await vi.advanceTimersByTimeAsync(6000)
    expect(tell.mock.calls.map((c) => c[2])).toEqual(stage === 'matching' ? ['waiting', 'working', 'done'] : ['waiting', 'working'])
    expect(copies()).toHaveLength(stage === 'matching' ? 0 : 1)
    store.stop()
  })

  it.each(['first', 'returning', 'matching'])('checks the words even when history names the submission (%s)', async (stage) => {
    const store = make()
    fake.state.before = async (method) => {
      if (method === 'prompt.submit') {
        fake.state.rows = []
        throw Error('lost')
      }
    }
    await store.hold('h', 'default', 'c', Date.now() + HOUR)
    expect(await store.tryNow('h', 'c', store.list('h')[0].id)).toBe('unreachable')
    const copy = (await store.recover('h', 'default', 'c'))!
    const ack = () => store.acknowledge('h', 'default', 'c', copy.key, 'page')
    if (stage === 'returning') expect(await ack()).toBe(true)
    fake.state.rows = [{ ...asked, id: 5, display_metadata: { submission_id: copy.submission },
      content: stage === 'matching' ? asked.content : 'Other' }]
    if (stage === 'returning') expect(await ack()).toBeUndefined()
    else {
      expect(await store.recover('h', 'default', 'c')).toBeUndefined()
      expect(copies()).toHaveLength(stage === 'matching' ? 0 : 1)
    }
    store.stop()
  })
})

it('joins a pending operation once and remembers the winning hold across restart', async () => {
  const store = make()
  const work = vi.fn(async () => {
    const wait = await store.hold('h', 'default', 'c', Date.now() + HOUR, 1, 'first')
    if (!wait) throw Error()
    return { ok: true, ...wait }
  })
  const one = store.once('h', 'first', work)
  const two = store.once('h', 'first', work)
  expect(await store.outcome('h', 'first')).toEqual(await one)
  expect(await two).toEqual(await one)
  expect(work).toHaveBeenCalledTimes(1)
  expect(await store.outcome('other', 'first')).toBeUndefined()
  store.stop()
  const restored = make()
  await restored.resume()
  expect(await restored.outcome('h', 'first')).toEqual(await one)
  expect(await restored.outcome('h', 'another')).toBeUndefined()
  restored.stop()
})
