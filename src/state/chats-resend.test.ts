import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { gatewayWire } from '@shared/chat-wire.ts'
import type { ChatItem } from '@/features/chat/types'
import type { GatewayEvent } from '@/hermes/gateway'

// Changing your last message and asking again. Where the dashboard keeps the chats, Hermes cuts the
// chat and takes the new words in one go; a gateway Hermes cuts it first, then takes them. If they
// then don't go, the chat stays as Hermes has it, the new words there to try again: not the old
// thread back, which Hermes no longer has.

const SAVED = [
  { id: 1, role: 'user', timestamp: 1, content: 'Plan a trip to Lisbon' },
  { id: 2, role: 'assistant', timestamp: 2, content: 'Day one: Alfama.' },
]
const get = vi.fn(async () => ({ messages: SAVED }))
const rpc = vi.fn()
const events: ((ev: GatewayEvent) => void)[] = []
vi.mock('@/hermes/rest', () => ({ hermesHeaders: (headers: object) => headers, api: { get: () => get() }, HermesError: class extends Error {} }))
vi.mock('@/hermes/gateway', () => ({
  gateway: { onEvent: (fn: (ev: GatewayEvent) => void) => events.push(fn), onRequest: () => {}, onModel: () => {}, onState: () => {} },
  rpc: (method: string, params: Record<string, unknown>) => rpc(method, params),
  useConnection: Object.assign(() => undefined, { getState: () => ({ state: 'open' }) }),
  whenOpen: async () => {},
  whenRestarted: async () => {},
}))
vi.stubGlobal('document', { cookie: '', addEventListener: () => {}, visibilityState: 'visible' })
vi.stubGlobal('window', { addEventListener: () => {}, setTimeout, clearTimeout })
const stored = new Map<string, string>()
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
})

const { getChat, heldBack, leaveChat, openChat, recoverQuestion, regenerate, resend, retryOnServer, sendNext, useChats, wireChats } = await import('./chats')

const shown = (items: ChatItem[]) =>
  items.flatMap((i) => (i.kind === 'user' || i.kind === 'assistant' ? [`${i.kind}: ${i.text}`] : i.kind === 'error' ? ['error'] : []))
const submits = () => rpc.mock.calls.filter(([m]) => m === 'prompt.submit').map(([, p]) => p as Record<string, unknown>)
const lost = (rewound: boolean) => Object.assign(new Error('Lost connection to Hermes'), rewound ? { rewound } : {})

let n = 0
async function opened(submit: () => unknown) {
  const id = `chat-${n++}`
  rpc.mockImplementation(async (method: string) =>
    method === 'session.resume' ? { session_id: 'rt', running: false } : method === 'prompt.submit' ? submit() : {},
  )
  await openChat(id, 'default')
  const mine = getChat(id)!.items.find((i) => i.kind === 'user')!
  return { id, mine }
}

beforeAll(() => wireChats())
beforeEach(() => {
  rpc.mockReset()
  get.mockReset()
})

describe('an edit that doesn’t go', () => {
  it('on a gateway Hermes, which cut the chat already: the chat as Hermes has it, the edit there to try again', async () => {
    const { id, mine } = await opened(() => Promise.reject(lost(true)))
    await resend(id, mine.id, 'Plan a trip to Porto')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Porto', 'error'])
    expect(getChat(id)!.status).toBe('error')

    // Try again sends the new words, with nothing more to cut.
    rpc.mockImplementation(async (method: string) => (method === 'prompt.submit' ? { status: 'streaming' } : {}))
    await regenerate(id)
    expect(submits().at(-1)).toEqual(expect.objectContaining({ text: 'Plan a trip to Porto' }))
    expect(submits().at(-1)).not.toHaveProperty('truncate_before_row_id')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Porto'])
  })

  it('where the dashboard keeps the chats, and cut nothing: the chat as it was', async () => {
    const { id, mine } = await opened(() => Promise.reject(lost(false)))
    await expect(resend(id, mine.id, 'Plan a trip to Porto')).rejects.toThrow('Lost connection')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.'])
  })
})

describe('a scheduled send that didn’t go after a rewind', () => {
  const text = 'Two lines\n  with spaces.'
  const question = { text, key: 'copy', row: 3 }
  const fetchPage = vi.fn()
  beforeEach(() => {
    vi.stubGlobal('fetch', fetchPage.mockReset())
    fetchPage.mockResolvedValueOnce(Response.json({ question }))
  })

  it('replaces the stopped turn on screen and Try again sends its words without another cut', async () => {
    const { id } = await opened(() => ({ status: 'streaming' }))
    const chat = getChat(id)!
    useChats.setState({ chats: { [id]: { ...chat, items: [...chat.items,
      { kind: 'user', id: 'mine', text, at: 3000, rowId: 3 },
      { kind: 'thinking', id: 'step', text: 'Waiting', streaming: false, startedAt: 3001 },
      { kind: 'error', id: 'rest', message: 'Resting', restingUntil: 10_000 },
    ] } } })
    fetchPage.mockResolvedValueOnce(Response.json({ ok: true }))
    await Promise.all([recoverQuestion(id, 'default'), recoverQuestion(id, 'default')])
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.', 'user: ' + text, 'error'])
    expect(getChat(id)?.items.at(-1)).toMatchObject({ message: 'Something went wrong.', retryable: true })
    expect(fetchPage).toHaveBeenCalledTimes(2)
    expect(submits()).toEqual([])
    await regenerate(id)
    expect(submits()[0].text).toBe(text)
    expect(submits()[0]).not.toHaveProperty('truncate_before_row_id')
  })

  it('leaves the copy for the page that opens that conversation, even after the resting note has gone', async () => {
    const { id } = await opened(() => ({}))
    leaveChat(id)
    await recoverQuestion(id, 'default')
    await openChat(id, 'default')
    await recoverQuestion(id, 'other')
    expect(fetchPage).not.toHaveBeenCalled()
    fetchPage.mockResolvedValueOnce(Response.json({ ok: true })).mockResolvedValueOnce(Response.json({}))
    await recoverQuestion(id, 'default')
    await recoverQuestion(id, 'default')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.', 'user: ' + text, 'error'])
    expect(JSON.parse(fetchPage.mock.calls[1][1].body)).toMatchObject({ chat: id, profile: 'default', key: 'copy' })
    expect(heldBack(id)).toEqual([])
  })

  it('leaves the only copy on the server when the outbox is full', async () => {
    const { id } = await opened(() => ({}))
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('full') })
    try {
      await recoverQuestion(id, 'default')
      expect(fetchPage).toHaveBeenCalledTimes(1)
    } finally {
      write.mockRestore()
    }
  })

  it('does not overwrite a receipt another tab saved while the offer was on its way', async () => {
    const { id } = await opened(() => ({}))
    const winner = JSON.stringify({ id: 'other-tab', text, recovery: { profile: 'default', key: question.key, row: question.row } })
    const read = vi.spyOn(localStorage, 'getItem')
    try {
      fetchPage.mockReset().mockImplementationOnce(async () => {
        const slot = read.mock.calls.find(([key]) => key.includes('murmur:recovery:'))![0]
        stored.set(slot, winner)
        return Response.json({ question })
      })
      await recoverQuestion(id, 'default')
      expect(fetchPage).toHaveBeenCalledTimes(1)
      fetchPage.mockResolvedValueOnce(Response.json({ ok: true }))
      await recoverQuestion(id, 'default')
      expect(JSON.parse(fetchPage.mock.calls[1][1].body).receipt).toBe('other-tab')
      expect(shown(getChat(id)!.items).slice(-2)).toEqual(['user: ' + text, 'error'])
    } finally {
      read.mockRestore()
    }
  })

  it('checks newer saved rows on return from a lost acknowledgement', async () => {
    const { id } = await opened(() => ({}))
    fetchPage.mockRejectedValueOnce(lost(false)).mockResolvedValueOnce(Response.json({ ok: true }))
    await recoverQuestion(id, 'default')
    const chat = getChat(id)!
    useChats.setState({ chats: { [id]: { ...chat, items: [...chat.items,
      { kind: 'user', id: 'saved', text, at: 3000, rowId: 5 },
    ] } } })
    await recoverQuestion(id, 'default')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.', 'user: ' + text])
  })

  it('finishes the handoff on return when the page left during acknowledgement', async () => {
    const { id } = await opened(() => ({}))
    fetchPage.mockImplementationOnce(async () => {
      leaveChat(id)
      return Response.json({ ok: true })
    })
    await recoverQuestion(id, 'default')
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.'])
    await openChat(id, 'default')
    fetchPage.mockResolvedValueOnce(Response.json({ ok: true }))
    await recoverQuestion(id, 'default')
    expect(shown(getChat(id)!.items).slice(-2)).toEqual(['user: ' + text, 'error'])
    expect(fetchPage.mock.calls[2][1].body).toBe(fetchPage.mock.calls[1][1].body)
  })

  it('checks the same receipt after a lost answer and leaves the words out when another page won', async () => {
    const { id } = await opened(() => ({}))
    fetchPage.mockRejectedValueOnce(lost(false)).mockResolvedValueOnce(Response.json({ ok: false }))
    await recoverQuestion(id, 'default')
    expect(heldBack(id)).toEqual([])
    await recoverQuestion(id, 'default')
    expect(fetchPage.mock.calls[2][1].body).toBe(fetchPage.mock.calls[1][1].body)
    expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon', 'assistant: Day one: Alfama.'])
    expect(heldBack(id)).toEqual([])
  })

  it('lets one tab finish a shared receipt, showing just the words but keeping the whole prompt for Try again', async () => {
    const { id } = await opened(() => ({ status: 'streaming' }))
    const prompt = text + '\n--- From Murmur ---\nA routine reported here.'
    fetchPage.mockReset().mockResolvedValueOnce(Response.json({ question: { ...question, text: prompt } }))
      .mockRejectedValueOnce(lost(false)).mockResolvedValueOnce(Response.json({ ok: true }))
    await recoverQuestion(id, 'default')
    let busy = true
    const request = vi.fn((_name, options, receive) => (receive ?? options)(busy ? null : {}))
    const previous = globalThis.navigator
    vi.stubGlobal('navigator', { locks: { request } })
    try {
      await recoverQuestion(id, 'default')
      expect(fetchPage).toHaveBeenCalledTimes(2)
      busy = false
      await recoverQuestion(id, 'default')
      expect(request.mock.calls[0][0]).toBe(request.mock.calls[1][0])
      expect(fetchPage.mock.calls[2][1].body).toBe(fetchPage.mock.calls[1][1].body)
      expect(shown(getChat(id)!.items).slice(-2)).toEqual(['user: ' + text, 'error'])
      await regenerate(id)
      expect(submits()[0].text).toBe(prompt)
    } finally {
      vi.stubGlobal('navigator', previous)
    }
  })
})

it('starts a kept gateway try immediately and restores the thread on a failed claim', async () => {
  const { id } = await opened(() => ({}))
  const before = getChat(id)!
  const trying = retryOnServer(id, async () => { throw lost(false) })
  expect(getChat(id)?.status).toBe('thinking')
  expect(shown(getChat(id)!.items)).toEqual(['user: Plan a trip to Lisbon'])
  await expect(trying).rejects.toThrow()
  expect(getChat(id)?.items).toEqual(before.items)
  expect(getChat(id)?.status).toBe(before.status)
  expect(submits()).toEqual([])
})

describe('a draft after a cut', () => {
  const text = 'Keep my question'
  const later = { id: 5, role: 'user', timestamp: 5, content: 'A different turn' }
  const reply = { id: 6, role: 'assistant', timestamp: 6, content: 'New reply' }
  const emit = (type: string, payload = {}) => events.forEach((on) => on({ type, session_id: 'rt', payload } as GatewayEvent))
  const durable = () => [...stored.values()].some((value) => value.includes(text))

  beforeEach(() => {
    stored.clear()
    get.mockResolvedValue({ messages: SAVED })
    let offered = true
    vi.stubGlobal('fetch', async (path: string) => {
      if (path.endsWith('/recover')) return Response.json(offered ? { question: { key: 'k', row: 3, text, submission: 'our-id' } } : {})
      offered = false
      return Response.json({ ok: true })
    })
  })

  it.each(['saved', 'different id', 'different words'])('keeping a plain send through a lost reply (%s)', async (stage) => {
    const { id } = await opened(() => ({}))
    await recoverQuestion(id, 'default')
    const wire = gatewayWire(async (method, params) => {
      if (method !== 'prompt.submit') throw Error(method)
      const submission_id = stage === 'different id' ? 'another' : params.submission_id
      const row = { ...later, content: stage === 'different words' ? text + '!' : text, display_metadata: { submission_id } }
      get.mockResolvedValue({ messages: [...SAVED, row, reply] })
      throw lost(false)
    })
    rpc.mockImplementation(async (method, params) => method === 'session.resume' ? { session_id: 'rt' } : method === 'prompt.submit' ? wire.call(method, params) : {})
    await regenerate(id)
    leaveChat(id)
    useChats.setState({ chats: {} })
    await openChat(id, 'default')
    await recoverQuestion(id, 'default')
    expect(!!getChat(id)?.draft).toBe(stage === 'different id')
    expect(durable()).toBe(stage !== 'saved')
    expect(submits()).toHaveLength(1)
    expect(submits()[0].submission_id).toEqual(expect.any(String))
    expect(submits()[0]).not.toHaveProperty('truncate_before_row_id')
  })

  it.each(['edit', 'regenerate'])('keeps the page usable through a full or unavailable store on %s', async (action) => {
    const { id, mine } = await opened(() => { throw lost(true) })
    const words = action === 'edit' ? 'Edited' : SAVED[0].content
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('full') })
    try {
      if (action === 'edit') await resend(id, mine.id, words)
      else await regenerate(id)
      expect(shown(getChat(id)!.items)).toEqual(['user: ' + words, 'error'])
      rpc.mockResolvedValue({ status: 'streaming' })
      await regenerate(id)
      expect(submits()).toHaveLength(2)
      expect(submits()[0]).toMatchObject({ submission_id: expect.any(String), truncate_before_row_id: 1 })
      expect(submits()[1]).toMatchObject({ submission_id: submits()[0].submission_id, text: words })
      expect(submits()[1]).not.toHaveProperty('truncate_before_row_id')
    } finally {
      write.mockRestore()
    }
  })

  it.each(['edit', 'regenerate'])('sends before the page closes during a slow read at quota (%s)', async (action) => {
    const { id, mine } = await opened(() => { throw lost(true) })
    const words = action === 'edit' ? 'Revised' : SAVED[0].content
    const write = vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error('full') })
    let release!: () => void
    const slow = new Promise<void>((done) => { release = done })
    get.mockImplementation(async () => { await slow; throw Error('offline') })
    try {
      if (action === 'edit') await resend(id, mine.id, words)
      else await regenerate(id)
      const reads = get.mock.calls.length
      rpc.mockImplementation(async (method) => {
        if (method === 'prompt.submit') get.mockResolvedValue({ messages: [{ ...later, content: words }, reply] })
        return { session_id: 'rt', running: false }
      })
      const tap = regenerate(id)
      await new Promise((done) => setTimeout(done, 100))
      const atClose = submits().length
      leaveChat(id)
      useChats.setState({ chats: {} })
      release()
      await tap
      expect(atClose).toBe(2)
      expect(get.mock.calls).toHaveLength(reads)
      expect(submits()[1]).toMatchObject({ text: words, submission_id: submits()[0].submission_id })
      expect(submits()[1]).not.toHaveProperty('truncate_before_row_id')
      await openChat(id, 'default')
      expect(shown(getChat(id)!.items)).toEqual(['user: ' + words, 'assistant: New reply'])
    } finally {
      release()
      write.mockRestore()
    }
  })

  it.each(['edit', 'regenerate'])('sends through an idle check still reading the saved %s', async (action) => {
    const { id, mine } = await opened(() => { throw lost(true) })
    let release!: () => void
    const slow = new Promise<void>((done) => { release = done })
    const previous = globalThis.navigator
    const request = vi.fn((_name, options, receive) => (receive ?? options)({}))
    vi.stubGlobal('navigator', { locks: { request } })
    get.mockImplementation(async () => { await slow; return { messages: [] } })
    try {
      if (action === 'edit') await resend(id, mine.id, 'Revised')
      else await regenerate(id)
      const checking = recoverQuestion(id, 'default')
      const reads = get.mock.calls.length
      rpc.mockResolvedValue({ status: 'streaming' })
      const tap = regenerate(id)
      await new Promise((done) => setTimeout(done, 0))
      expect(request).toHaveBeenCalledTimes(1)
      expect(get.mock.calls).toHaveLength(reads)
      expect(submits()).toHaveLength(2)
      expect(submits()[1].submission_id).toBe(submits()[0].submission_id)
      expect(submits()[1]).not.toHaveProperty('truncate_before_row_id')
      release()
      await Promise.all([checking, tap])
      expect(getChat(id)?.draft).toBeUndefined()
    } finally {
      release()
      vi.stubGlobal('navigator', previous)
    }
  })

  it.each(['ignored', 'occupied', 'unreadable'])('still sends an edit with storage %s', async (stage) => {
    const { id, mine } = await opened(() => ({ status: 'streaming' }))
    const spy = stage === 'ignored' ? vi.spyOn(localStorage, 'setItem').mockImplementation(() => {})
      : vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
        if (stage === 'unreadable') throw Error()
        return 'another receipt'
      })
    try {
      await resend(id, mine.id, 'Revised')
      expect(submits()).toHaveLength(1)
      expect(submits()[0].text).toBe('Revised')
    } finally {
      spy.mockRestore()
    }
  })

  it.each(['retry', 'idle', 'reopen', 'no history', 'full', 'full and saved'])('brings a saved turn back before releasing its copy (%s)', async (stage) => {
    const { id, mine } = await opened(() => ({}))
    const edit = stage !== 'reopen'
    const words = edit ? 'Revised' : SAVED[0].content
    let calls = 0
    const wire = gatewayWire(async <T,>(method: string, p: Record<string, unknown>) => {
      if (method === 'session.resume') return { session_id: 'rt', revision: 1, execution_generation: 1 } as T
      if (method === 'session.mutate') {
        get.mockResolvedValue({ messages: [] })
        return { revision: 2, execution_generation: 1 } as T
      }
      if (method !== 'prompt.submit') return {} as T
      calls++
      if (calls > 1 || stage !== 'no history') {
        const row = { ...later, content: words, display_metadata: { submission_id: p.submission_id } }
        get.mockResolvedValue({ messages: [row, reply] })
      }
      if (calls === 1) throw lost(false)
      return { status: 'streaming', submission_id: p.submission_id } as T
    })
    rpc.mockImplementation(async (m, p) => m === 'session.resume' ? { session_id: 'rt', running: false } : wire.call(m, p))
    const quota = stage.startsWith('full') && vi.spyOn(localStorage, 'setItem').mockImplementation(() => { throw Error() })
    try {
      if (edit) await resend(id, mine.id, words)
      else await regenerate(id)
      if (stage === 'reopen') {
        leaveChat(id)
        useChats.setState({ chats: {} })
        await openChat(id, 'default')
      }
      if (stage === 'no history') get.mockRejectedValueOnce(Error())
      if (['retry', 'no history', 'full'].includes(stage)) await regenerate(id)
      else await recoverQuestion(id, 'default')
      expect(calls).toBe(stage === 'no history' ? 2 : 1)
      if (stage === 'no history') expect(getChat(id)?.status).toBe('thinking')
      else expect(shown(getChat(id)!.items)).toEqual(['user: ' + words, 'assistant: New reply'])
      expect(getChat(id)?.draft).toBeUndefined()
    } finally {
      if (quota) quota.mockRestore()
    }
  })

  it.each(['reload', 'new turn', 'completion alone', 'same words'])('keeps the original after %s and retries without cutting', async (mode) => {
    const { id } = await opened(() => ({ status: 'streaming' }))
    await recoverQuestion(id, 'default')
    const other = mode === 'same words' ? { ...later, content: text } : later
    if (mode === 'reload') {
      leaveChat(id)
      useChats.setState({ chats: {} })
      await openChat(id, 'default')
    } else {
      get.mockResolvedValue({ messages: [...SAVED, other, reply] })
      if (mode === 'new turn') {
        emit('message.start')
        await vi.waitFor(() => expect(shown(getChat(id)!.items)).toContain('user: ' + other.content))
      }
      emit('message.complete', { status: 'complete', text: reply.content, persisted_turn: {
        user_row_id: 5, final_assistant_row_id: 6, submission_id: 'different',
      } })
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
    await recoverQuestion(id, 'default')
    const items = getChat(id)!.items
    expect.soft(shown(items)).toEqual(['user: ' + SAVED[0].content, 'assistant: ' + SAVED[1].content,
      ...(mode === 'reload' ? [] : ['user: ' + other.content, 'assistant: ' + reply.content]), 'user: ' + text, 'error'])
    expect.soft(items.flatMap((i) => i.kind === 'user' ? [i.rowId] : [])).toEqual(mode === 'reload' ? [1, undefined] : [1, 5, undefined])
    expect.soft(durable()).toBe(true)
    expect(submits()).toHaveLength(0)
    await regenerate(id)
    expect(submits()).toHaveLength(1)
    expect.soft(submits()[0].text).toBe(text)
    for (const field of ['truncate_before_row_id', 'confirm_truncate', 'confirm_empty_truncate'])
      expect.soft(submits()[0]).not.toHaveProperty(field)
    expect(durable()).toBe(false)
    if (mode !== 'reload') expect(getChat(id)!.items).toContainEqual(expect.objectContaining({ rowId: 5, text: other.content }))
  })

  it('places the accepted draft ahead of a reply that started before its receipt', async () => {
    const { id } = await opened(() => {
      emit('message.start')
      emit('message.delta', { text: 'Already replying' })
      return { status: 'streaming', user_row_id: 7 }
    })
    await recoverQuestion(id, 'default')
    await regenerate(id)
    expect(shown(getChat(id)!.items).slice(-2)).toEqual(['user: ' + text, 'assistant: Already replying'])
    expect(getChat(id)!.items.at(-2)).toMatchObject({ rowId: 7 })
    expect(durable()).toBe(false)
  })

  it('keeps the words when the plain send fails too', async () => {
    const { id } = await opened(() => Promise.reject(lost(false)))
    await recoverQuestion(id, 'default')
    await regenerate(id)
    expect(durable()).toBe(true)
    expect(shown(getChat(id)!.items).slice(-2)).toEqual(['user: ' + text, 'error'])
  })
})

describe('a claim in flight', () => {
  async function stopped() {
    const { id } = await opened(() => ({}))
    const chat = getChat(id)!
    useChats.setState({ chats: { [id]: { ...chat, status: 'error', items: [
      chat.items[0], { kind: 'error', id: 'err', message: 'Resting', restingUntil: Date.now() + 60000 },
    ] } } })
    return id
  }

  it('shows the resting note during a slow claim and keeps the stream clear for its answer', async () => {
    const id = await stopped()
    const { retryItems } = await import('./chats')
    rpc.mockClear().mockResolvedValue({ session_id: 'rt', running: true })
    await retryOnServer(id, async (checked) => {
      expect(retryItems(getChat(id)!).map((item) => item.kind)).toEqual(['user'])
      await sendNext(id, 'Next question')
      checked()
      const chat = getChat(id)!
      expect(retryItems(chat).map((item) => item.kind)).toEqual(['user', 'error', 'next'])
      expect(retryItems(chat)[1]).toMatchObject({ id: 'err' })
      expect(chat.items.map((item) => item.kind)).toEqual(['user', 'next'])
    })
    expect(retryItems(getChat(id)!).map((item) => item.kind)).toEqual(['user', 'next'])
  })

  it.each([true, false])('keeps words queued during a claim (accepted %s)', async (accepted) => {
    const id = await stopped()
    rpc.mockClear().mockResolvedValue({ session_id: 'rt', running: true })
    const pending = retryOnServer(id, async () => {
      await sendNext(id, 'Next question')
      if (!accepted) throw lost(false)
    })
    if (accepted) await pending
    else await expect(pending).rejects.toThrow()
    const result = getChat(id)!
    expect(result.status).toBe(accepted ? 'working' : 'error')
    expect(result.items.map((i) => i.kind)).toEqual(accepted ? ['user', 'next'] : ['user', 'error', 'next'])
    expect(result.items.at(-1)).toMatchObject({ text: 'Next question' })
    expect(rpc.mock.calls.filter(([m]) => m === 'session.resume')).toHaveLength(accepted ? 1 : 0)
    expect(submits()).toEqual([])
  })

  it('sends from the dashboard only after cancellation, once for two taps', async () => {
    const id = await stopped()
    let release!: () => void
    const gate = new Promise<void>((done) => { release = done })
    const cancel = vi.fn(() => gate)
    const first = retryOnServer(id, cancel, true)
    const second = retryOnServer(id, cancel, true)
    expect(getChat(id)?.status).toBe('thinking')
    expect(submits()).toEqual([])
    release()
    await Promise.all([first, second])
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(submits()).toHaveLength(1)
  })

  it('keeps a reaction and restores the error when the claim fails', async () => {
    const id = await stopped()
    await expect(retryOnServer(id, async () => {
      events.forEach((on) => on({ type: 'message.reaction', session_id: 'rt', payload: {
        row_id: 1, role: 'user', reactions: [{ emoji: '👍', author: 'agent' }],
      } } as unknown as GatewayEvent))
      throw lost(false)
    })).rejects.toThrow()
    expect(getChat(id)?.status).toBe('error')
    expect(getChat(id)?.items).toMatchObject([{ reactions: [{ emoji: '👍' }] }, { kind: 'error', id: 'err' }])
    expect(submits()).toEqual([])
  })

  it('reads the saved answer when a lost submit left no wait', async () => {
    const id = await stopped()
    const { askAgainAt, tryKept, useAskAgain, waitKey } = await import('./ask-again')
    const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async (path, init) => {
      if (init?.method === 'GET') return Response.json({ held: [], outcome: { result: 'unreachable' } })
      return Response.json(String(path).endsWith('/now') ? { result: 'unreachable' } : { ok: true, id: 'wait' })
    })
    try {
      await askAgainAt('default', id, Date.now() + 60000, 1)
      get.mockResolvedValue({ messages: [{ ...SAVED[0], id: 5 }, { ...SAVED[1], id: 6, content: 'Finished' }] })
      await retryOnServer(id, () => tryKept('default', id))
      expect(useAskAgain.getState().held[waitKey('default', id)]).toBeUndefined()
      expect(shown(getChat(id)!.items)).toEqual(['user: ' + SAVED[0].content, 'assistant: Finished'])
      expect(submits()).toEqual([])
    } finally {
      fetch.mockRestore()
    }
  })

  it('keeps the question once when the reply beats the retry receipt', async () => {
    const id = await stopped()
    get.mockResolvedValue({ messages: [{ ...SAVED[0], id: 5 }, { ...SAVED[1], id: 6, content: 'Finished' }] })
    await retryOnServer(id, async () => {
      for (const on of events) {
        on({ type: 'message.start', session_id: 'rt', payload: {} } as GatewayEvent)
        on({ type: 'message.complete', session_id: 'rt', payload: {
          status: 'complete', text: 'Finished', persisted_turn: { user_row_id: 5, final_assistant_row_id: 6 },
        } } as GatewayEvent)
      }
    })
    await vi.waitFor(() => expect(getChat(id)?.items[0]).toMatchObject({ rowId: 5 }))
    expect(shown(getChat(id)!.items)).toEqual(['user: ' + SAVED[0].content, 'assistant: Finished'])
    expect(getChat(id)?.claim).toBeUndefined()
  })

  it('brings in an accepted retry even when the first history read fails', async () => {
    const id = await stopped()
    rpc.mockResolvedValue({ session_id: 'rt', running: false })
    get.mockRejectedValueOnce(Error('offline')).mockResolvedValue({ messages: [
      { ...SAVED[0], id: 5 }, { ...SAVED[1], id: 6, content: 'Finished' },
    ] })
    const claim = vi.fn(async () => {})
    await retryOnServer(id, claim)
    await new Promise((done) => setTimeout(done, 0))
    expect(shown(getChat(id)!.items)).toEqual(['user: ' + SAVED[0].content, 'assistant: Finished'])
    expect(claim).toHaveBeenCalledTimes(1)
    expect(submits()).toEqual([])
  })

  it.each([false, true])('retries only the read after acceptance (comes back %s)', async (back) => {
    const id = await stopped()
    let attempts = 0
    rpc.mockImplementation(async (method: string) => {
      if (method !== 'session.resume') return {}
      if (++attempts === 1 || !back) throw lost(false)
      return { session_id: 'rt', running: false }
    })
    const claim = vi.fn(async () => {})
    await retryOnServer(id, claim)
    await vi.waitFor(() => expect(getChat(id)?.status).not.toBe('thinking'))
    expect(attempts).toBeGreaterThan(1)
    expect(claim).toHaveBeenCalledTimes(1)
    expect(submits()).toEqual([])
  })
})
