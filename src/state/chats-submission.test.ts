import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatItem } from '@/features/chat/types'
import type { GatewayEvent } from '@/hermes/gateway'

// Which saved message is yours. Where the dashboard keeps the chats, Hermes says so when it takes
// it; a gateway Hermes can't yet, and names it at its turn's end instead, by the name it was sent
// under. Of two sent before the first reply starts, the first reply's is the first one's.

const get = vi.fn(async () => ({ messages: [] as unknown[] }))
const rpc = vi.fn()
const events: ((ev: GatewayEvent) => void)[] = []
vi.mock('@/hermes/rest', () => ({ api: { get: () => get() }, HermesError: class extends Error {} }))
vi.mock('@/hermes/gateway', () => ({
  gateway: { onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn), onRequest: () => {}, onModel: () => {}, onState: () => {} },
  rpc: (...args: unknown[]) => rpc(...args),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: async () => {},
  whenRestarted: vi.fn(async () => {}),
}))
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, visibilityState: 'visible' })
vi.stubGlobal('window', { addEventListener: () => {}, setTimeout, clearTimeout })
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
})

const { getChat, openChat, send, sendNext, wireChats } = await import('./chats')

const emit = (type: string, payload: Record<string, unknown> = {}) =>
  events.forEach((fn) => fn({ type, session_id: 'rt', payload } as unknown as GatewayEvent))
const yours = (items: ChatItem[]) => items.flatMap((i) => (i.kind === 'user' ? [[i.text, i.rowId]] : []))

let n = 0
beforeAll(() => wireChats())
beforeEach(() => {
  get.mockResolvedValue({ messages: [] })
  let sent = 0
  rpc.mockReset()
  rpc.mockImplementation(async (method: string) => {
    if (method === 'session.resume') return { session_id: 'rt', running: false }
    // The reply under way can't take it in yet: it goes as a message of its own.
    if (method === 'session.redirect' || method === 'session.steer') throw Object.assign(new Error('not running'), { code: 4009 })
    if (method === 'prompt.submit') return { status: sent++ ? 'queued' : 'streaming', submission_id: `sub-${sent}` }
    return {}
  })
})

describe('two messages sent before the first reply starts, on a gateway Hermes', () => {
  it('the first reply’s saved message is the first one’s, not the one sent after it', async () => {
    const id = `chat-${n++}`
    await openChat(id, 'default')
    await send(id, 'Find a flight to Lisbon')
    await send(id, 'And a hotel near the river')
    expect(rpc.mock.calls.filter(([m]) => m === 'prompt.submit')).toHaveLength(2)

    emit('message.start')
    emit('message.delta', { text: 'TAP at 9:40.' })
    emit('message.complete', { text: 'TAP at 9:40.', status: 'complete', persisted_turn: { user_row_id: 11, final_assistant_row_id: 12, submission_id: 'sub-1' } })
    expect(yours(getChat(id)!.items)).toEqual([
      ['Find a flight to Lisbon', 11],
      ['And a hotel near the river', undefined],
    ])
  })
})

it('puts the other device’s correction above its own answer, even when both answers name the first submission', async () => {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  await send(id, 'Tea')
  const original = getChat(id)!.items[0].id
  emit('message.start')
  await sendNext(id, 'And a biscuit')
  emit('message.delta', { text: 'No milk' })
  // A first step again in the same turn. The other question isn't in history yet.
  get.mockResolvedValue({ messages: [{ id: 11, role: 'user', content: 'Tea', timestamp: 1 }] })
  emit('message.complete', { status: 'complete', continuing: true })
  emit('message.start')
  emit('message.delta', { text: 'More milk' })
  expect(getChat(id)!.items.some((i) => i.kind === 'next')).toBe(true)
  const rows = [
    { id: 11, role: 'user', content: 'Tea', timestamp: 1 },
    { id: 12, role: 'assistant', content: 'No milk', timestamp: 2 },
    { id: 13, role: 'user', content: 'Coffee', timestamp: 3 },
    { id: 14, role: 'assistant', content: 'More milk', timestamp: 4 },
  ]
  get.mockResolvedValue({ messages: rows })
  emit('message.complete', { status: 'complete', text: 'More milk', persisted_turn: { user_row_id: 13, final_assistant_row_id: 14, submission_id: 'sub-1' } })
  await vi.waitFor(() => expect(yours(getChat(id)!.items)).toEqual([['Tea', 11], ['Coffee', 13], ['And a biscuit', undefined]]))
  expect(getChat(id)!.items).toMatchObject([
    { id: original, rowId: 11, text: 'Tea' },
    { rowId: 12, text: 'No milk' },
    { rowId: 13, text: 'Coffee' },
    { rowId: 14, text: 'More milk' },
    { kind: 'user', text: 'And a biscuit' },
  ])
})

it.each([true, false])('keeps both replies in order when two devices send together (history first: %s)', async (first) => {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  await send(id, 'Second cup')
  const rows = [
    { id: 11, role: 'user', content: 'Tea', timestamp: 1 },
    { id: 12, role: 'assistant', content: 'No milk', timestamp: 2 },
    { id: 13, role: 'user', content: 'Second cup', timestamp: 3 },
    { id: 14, role: 'assistant', content: 'More milk', timestamp: 4 },
  ]
  // The other device got there first. Its completion reaches us while the local message waits.
  let land!: () => void
  get.mockImplementationOnce(() => new Promise((resolve) => {
    land = () => resolve({ messages: first ? rows : rows.slice(0, 2) })
  }))
  emit('message.start')
  emit('message.delta', { text: 'No milk' })
  emit('message.complete', { text: 'No milk', persisted_turn: { user_row_id: 11, final_assistant_row_id: 12, submission_id: 'other' } })
  await vi.waitFor(() => expect(land).toBeDefined())
  get.mockResolvedValue({ messages: rows.slice(0, 3) })
  emit('message.start')
  await vi.waitFor(() => expect(yours(getChat(id)!.items)).toContainEqual(['Second cup', 13]))
  emit('message.delta', { text: 'More milk' })
  const streaming = getChat(id)!.items.at(-1)!.id
  get.mockResolvedValue({ messages: rows })
  if (first) {
    land()
    await vi.waitFor(() => expect(getChat(id)!.items.some((i) => i.kind === 'assistant' && i.rowId === 14)).toBe(true))
  }
  emit('message.complete', { text: 'More milk', persisted_turn: { user_row_id: 13, final_assistant_row_id: 14, submission_id: 'sub-1' } })
  if (!first) land()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await vi.waitFor(() => expect(getChat(id)!.items.map((i) => 'text' in i && i.text)).toEqual(rows.map((r) => r.content)))
  if (first) expect(getChat(id)!.items.at(-1)).toMatchObject({ id: streaming, rowId: 14, streaming: false })
})

it('brings in a correction from the other screen between two steps of one reply', async () => {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  await send(id, 'Find a flight')
  emit('message.start')
  emit('agent.step', { iteration: 1 })
  emit('tool.start', { name: 'web_search', tool_id: 'search' })
  emit('tool.complete', { name: 'web_search', tool_id: 'search' })
  emit('agent.step', { iteration: 2 })
  emit('message.delta', { text: 'TAP at 9:40.' })
  const rows = [
    { id: 11, role: 'user', content: 'Find a flight', timestamp: 1 },
    { id: 12, role: 'assistant', tool_calls: [{ id: 'search', function: { name: 'web_search', arguments: '{}' } }], timestamp: 2 },
    { id: 13, role: 'tool', tool_call_id: 'search', content: 'Done', timestamp: 3 },
    { id: 14, role: 'user', display_kind: 'steer', content: 'Before noon', timestamp: 4 },
    { id: 15, role: 'assistant', content: 'TAP at 9:40.', timestamp: 5 },
  ]
  get.mockResolvedValue({ messages: rows })
  emit('message.complete', {
    status: 'complete', text: 'TAP at 9:40.',
    persisted_turn: { user_row_id: 11, user_row_ids: [11, 14], final_assistant_row_id: 15, submission_id: 'sub-1' },
  })
  await vi.waitFor(() => expect(yours(getChat(id)!.items)).toEqual([['Find a flight', 11], ['Before noon', 14]]))
  expect(getChat(id)!.items.slice(-2)).toMatchObject([{ rowId: 14, steered: true }, { rowId: 15, text: 'TAP at 9:40.' }])
  expect(getChat(id)!.items.filter((i) => i.kind === 'assistant')).toHaveLength(1)
})

it('asks for the missing reply even when the question is already on screen', async () => {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  const question = { id: 21, role: 'user', content: 'Tea', timestamp: 1 }
  get.mockResolvedValue({ messages: [question] })
  emit('message.start')
  await vi.waitFor(() => expect(yours(getChat(id)!.items)).toContainEqual(['Tea', 21]))
  get.mockResolvedValue({ messages: [question, { id: 22, role: 'assistant', content: 'No milk', timestamp: 2 }] })
  emit('message.complete', { persisted_turn: { user_row_id: 21, final_assistant_row_id: 22, submission_id: 'other' } })
  await vi.waitFor(() => expect(getChat(id)!.items.at(-1)).toMatchObject({ kind: 'assistant', text: 'No milk', rowId: 22 }))
})

it('tries again when the read of the other device’s question is interrupted', async () => {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  get.mockRejectedValueOnce(new Error('Connection dropped')).mockResolvedValue({
    messages: [
      { id: 31, role: 'user', content: 'Tea', timestamp: 1 },
      { id: 32, role: 'assistant', content: 'No milk', timestamp: 2 },
    ],
  })
  emit('message.complete', { text: 'No milk', persisted_turn: { user_row_id: 31, final_assistant_row_id: 32, submission_id: 'other' } })
  await vi.waitFor(() => expect(getChat(id)!.items.map((i) => 'text' in i && i.text)).toEqual(['Tea', 'No milk']))
})

it.each(['edit', 'back', 'now', 'wait'] as const)('shows where the other screen changed course while a local message was picked (%s)', async (action) => {
  const { changeNext } = await import('./chats')
  const id = `chat-${n++}`
  await openChat(id, 'default')
  await send(id, 'Tea')
  emit('message.start')
  emit('message.delta', { text: 'No milk' })
  await sendNext(id, 'A biscuit')
  const held = getChat(id)!.items.at(-1)!.id
  if (action === 'now') rpc.mockResolvedValueOnce({ status: 'queued' })
  if (action !== 'wait') expect(await changeNext(id, held, action)).toBe(action === 'edit' ? 'A biscuit' : undefined)
  if (action === 'now') await vi.waitFor(() => expect(rpc.mock.calls.filter(([m]) => m === 'session.steer')).toHaveLength(1))
  const rows = [
    { id: 11, role: 'user', content: 'Tea', timestamp: 1 },
    { id: 12, role: 'assistant', content: 'No milk', timestamp: 13 },
    { id: 13, role: 'user', content: 'Coffee', timestamp: 13, api_content: '[Context from the interrupted assistant response]\n[This response was interrupted by a user correction.]\n\nCoffee' },
  ]
  // The checkpoint can trail the live boundary by more than one read.
  if (action === 'edit') get.mockResolvedValueOnce({ messages: rows.slice(0, 2) }).mockResolvedValueOnce({ messages: rows.slice(0, 2) })
  get.mockResolvedValue({ messages: rows })
  emit('message.complete', { status: 'complete', continuing: true })
  emit('message.start')
  emit('message.delta', { text: 'More milk' })
  const changed = () => getChat(id)!.items.find((i) => i.kind === 'user' && i.text === 'Coffee')
  await vi.waitFor(() => expect(changed()).toMatchObject({ rowId: 13, stoppedAfter: 12 }))
  expect(getChat(id)!.items.at(-1)).toMatchObject({ text: 'More milk', streaming: true })
  expect(getChat(id)!.items.filter((i) => i.kind === 'next')).toHaveLength(action === 'wait' ? 1 : 0)
  expect(rpc.mock.calls.filter(([m]) => m === 'prompt.submit')).toHaveLength(1)
  get.mockResolvedValue({ messages: [...rows, { id: 14, role: 'assistant', content: 'More milk', timestamp: 15 }] })
  emit('message.complete', { status: 'complete', text: 'More milk', persisted_turn: { user_row_id: 13, final_assistant_row_id: 14, submission_id: 'sub-1' } })
  await vi.waitFor(() => expect(getChat(id)!.items.some((i) => i.kind === 'assistant' && i.rowId === 14)).toBe(true))
  expect(changed()).toMatchObject({ stoppedAfter: 12 })
  const other = `chat-${n++}`
  await openChat(other, 'default')
  expect(getChat(other)!.items[2]).toMatchObject({ text: 'Coffee', stoppedAfter: 12 })
})

it.each([true, false])('reads the other screen’s change on an older chat (asked here: %s)', async (here) => {
  const id = `chat-${n++}`
  await openChat(id, 'default')
  if (here) await send(id, 'Tea')
  const first = { id: 11, role: 'user', content: 'Tea', timestamp: 1 }
  get.mockResolvedValue({ messages: [first] })
  emit('message.start')
  if (!here) await vi.waitFor(() => expect(yours(getChat(id)!.items)).toEqual([['Tea', 11]]))
  emit('message.delta', { text: 'No milk' })
  const rows = [
    first,
    { id: 12, role: 'assistant', content: 'No milk', timestamp: 13 },
    {
      id: 13, role: 'user', content: 'Coffee', timestamp: 13,
      api_content: '[Context from the interrupted assistant response]\n[This response was interrupted by a user correction.]\n\nCoffee',
    },
  ]
  get.mockResolvedValue({ messages: rows })
  emit('thinking.delta', { text: 'Thinking' })
  await vi.waitFor(() => expect(getChat(id)!.items.at(-1)).toMatchObject({ rowId: 13, stoppedAfter: 12 }))
  emit('message.delta', { text: 'More milk' })
  get.mockResolvedValue({ messages: [...rows, { id: 14, role: 'assistant', content: 'More milk', timestamp: 15 }] })
  emit('message.complete', { text: 'More milk', status: 'complete' })
  await vi.waitFor(() => expect(getChat(id)!.items.at(-1)).toMatchObject({ rowId: 14 }))
  expect(yours(getChat(id)!.items)).toEqual([['Tea', 11], ['Coffee', 13]])
})

describe('two servers with a copy of the same chat', () => {
  beforeEach(async () => {
    const { setHermesIds } = await import('@/hermes/instance')
    setHermesIds(['env', 'vps'])
    rpc.mockImplementation(async (method, params) => {
      if (method === 'session.resume') return { session_id: params.profile === 'default' ? 'first' : 'rt', running: true }
      if (method === 'session.steer') return { status: 'queued' }
      if (method === 'session.redirect') return { status: 'redirected', execution_generation: 2 }
      return {}
    })
  })

  it('keeps Ask next with the open copy even when the other list arrives last and its reply finishes first', async () => {
    const { noteAnswer } = await import('@/hermes/route')
    const { leaveChat } = await import('./chats')
    const id = 'copied'
    await openChat(id, 'default')
    noteAnswer('vps', { sessions: [{ id, profile: 'default' }] })
    await sendNext(id, 'For first only')
    expect(stored.get('murmur:outbox:copied')).toContain('For first only')
    expect(stored.has('murmur@vps:outbox:copied')).toBe(false)
    leaveChat(id)
    await openChat(id, 'vps~default')
    events.forEach((fn) => fn({ type: 'message.complete', session_id: 'rt', hermes: 'vps', payload: { text: 'Done', status: 'complete' } } as GatewayEvent))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(getChat(id)?.status).toBe('idle')
    expect(rpc.mock.calls.filter(([method]) => method === 'prompt.submit')).toEqual([])
    await openChat(id, 'default')
    expect(getChat(id)?.items).toMatchObject([{ kind: 'next', text: 'For first only' }])
  })

  it.each(['default', 'vps~default'])('changes only the waiting messages for %s', async (profile) => {
    const { noteAnswer } = await import('@/hermes/route')
    const { changeNext, changeCourse } = await import('./chats')
    const [here, there] = profile === 'default' ? ['env', 'vps'] : ['vps', 'env']
    const id = 'waiting-' + here
    const key = (server: string) => (server === 'env' ? 'murmur:' : 'murmur@vps:') + 'outbox:' + id
    await openChat(id, profile)
    noteAnswer(there, { sessions: [{ id, profile: 'default' }] })
    const other = JSON.stringify([{ id: 'other', text: 'Leave this alone', next: true }])
    stored.set(key(there), other)
    for (const action of ['edit', 'back', 'now'] as const) {
      await sendNext(id, 'Pack lunch')
      const waiting = getChat(id)!.items.at(-1)!
      expect(stored.get(key(here))).toContain('Pack lunch')
      expect(await changeNext(id, waiting.id, action)).toBe(action === 'edit' ? 'Pack lunch' : undefined)
      if (action === 'now') {
        await vi.waitFor(() => expect(getChat(id)?.items.at(-1)).toMatchObject({ checkingAfter: 0, pending: false }))
        expect(JSON.parse(stored.get(key(here))!)).toMatchObject([{ text: 'Pack lunch', checking: true }])
      } else expect(stored.has(key(here))).toBe(false)
      expect(stored.get(key(there))).toBe(other)
    }
    expect(changeCourse(id, 'Have lunch here')).toBe(true)
    expect(stored.get(key(here))).toContain('Have lunch here')
    await vi.waitFor(() => expect(stored.get(key(here))).not.toContain('Have lunch here'))
    get.mockResolvedValue({ messages: [
      { role: 'user', content: 'Pack lunch', id: 1, timestamp: 1 },
      { role: 'user', content: 'Have lunch here', id: 2, timestamp: 2 },
      { role: 'assistant', content: 'Done', id: 3, timestamp: 3 },
    ] })
    events.forEach((fn) => fn({
      type: 'message.complete', session_id: here === 'env' ? 'first' : 'rt', hermes: here,
      payload: { text: 'Done', persisted_turn: { user_row_id: 2, final_assistant_row_id: 3 } },
    } as GatewayEvent))
    await vi.waitFor(() => expect(stored.has(key(here))).toBe(false))
    expect(stored.get(key(there))).toBe(other)
    expect(rpc.mock.calls.filter(([method]) => ['session.steer', 'session.redirect', 'prompt.submit'].includes(method))
      .map(([method, params, , server]) => [method, params.text, server])).toEqual([
      ['session.steer', 'Pack lunch', here],
      ['session.redirect', 'Have lunch here', here],
    ])
  })

  it.each(['now', 'change', 'after'])('never forwards %s to the other copy when the connection returns', async (action) => {
    const { whenRestarted } = await import('@/hermes/gateway')
    const { changeNext, changeCourse } = await import('./chats')
    let connect!: () => void
    const wait = new Promise<void>((resolve) => { connect = resolve })
    const id = 'drop-' + action
    await openChat(id, 'vps~default')
    vi.mocked(whenRestarted).mockReturnValueOnce(wait)
    if (action === 'change') {
      expect(changeCourse(id, 'Lunch')).toBe(true)
    } else {
      await sendNext(id, 'Lunch')
      if (action === 'now') changeNext(id, getChat(id)!.items.at(-1)!.id, 'now')
      else events.forEach((fn) => fn({ type: 'message.complete', session_id: 'rt', hermes: 'vps', payload: { status: 'complete' } } as GatewayEvent))
    }
    await vi.waitFor(() => expect(vi.mocked(whenRestarted).mock.results.at(-1)?.value).toBe(wait))
    await openChat(id, 'default')
    connect()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(rpc.mock.calls.filter(([method]) => ['session.redirect', 'session.steer', 'prompt.submit'].includes(method))).toEqual([])
    expect(stored.get('murmur@vps:outbox:' + id)).toContain('Lunch')
    expect(getChat(id)?.items).toEqual([])
  })

  it('ignores the previous server’s events when both copies have the same live name', async () => {
    rpc.mockImplementation(async () => ({ session_id: 'same', running: true }))
    await openChat('twins', 'default')
    await openChat('twins', 'vps~default')
    await sendNext('twins', 'Pack lunch')
    const say = (hermes: string, text: string) => events.forEach((fn) =>
      fn({ type: 'message.delta', session_id: 'same', hermes, payload: { text } } as GatewayEvent))
    say('env', 'Other')
    say('vps', 'Mine')
    expect(getChat('twins')?.items.filter((item) => item.kind === 'assistant')).toMatchObject([{ text: 'Mine' }])
    expect(getChat('twins')?.items.find((item) => item.kind === 'next')?.text).toBe('Pack lunch')
  })
})
