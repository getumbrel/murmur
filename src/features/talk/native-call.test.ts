import { questionTag } from '@shared/live.ts'
import { setHermesIds } from '@/hermes/instance'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The call, as a store of its own: only what the island reads, and the two buttons it presses.
const cards = vi.hoisted(() => ({ answer: vi.fn(), items: [] as unknown[] }))
vi.mock('@/state/chats', () => ({
  answerApproval: cards.answer,
  useChats: { getState: () => ({ chats: { c: { profile: 'basil', status: 'waiting', items: cards.items } } }) },
}))

const talk = vi.hoisted(() => ({ endCall: vi.fn(), setMuted: vi.fn(), setMinimized: vi.fn() }))
vi.mock('./talk', async () => {
  const { create } = await import('zustand')
  return {
    useTalk: create(() => ({ open: false, profile: undefined as string | undefined, phase: 'connecting', startedAt: 0, muted: false, level: 0 })),
    endCall: talk.endCall,
    setMuted: talk.setMuted,
    setMinimized: talk.setMinimized,
  }
})

const { callMyAgent, callState, nowFor, watchCall } = await import('./native-call')
const { useTalk } = await import('./talk')

const basil = { id: 'basil', name: 'Basil', hue: 28, seed: 'basil' }

const chosen = {
  tag: 'murmur:chat:c', hermes: 'env',
  live: { state: 'asking', rev: 17, q: questionTag('k'), detail: { v: 1, ask: { key: 'k', words: 'Server words', answers: ['once', 'deny'] } } },
}
afterEach(() => vi.unstubAllGlobals())

describe('Call my agent', () => {
  it('opens a blank chat with the main agent, without a callable link', () => {
    useTalk.setState({ open: false })
    const go = vi.fn()
    callMyAgent('home~default', go)
    expect(go).toHaveBeenCalledWith('/chat/home~default/new', { replace: true, call: true })
  })

  it('never guesses another agent when the main one is missing', () => {
    useTalk.setState({ open: false })
    const go = vi.fn()
    callMyAgent(undefined, go)
    expect(go).not.toHaveBeenCalled()
  })

  it('brings back an existing call with any agent, keeping it muted', () => {
    useTalk.setState({ open: true, profile: 'basil', minimized: true, muted: true })
    const go = vi.fn()
    callMyAgent('default', go)
    expect(go).not.toHaveBeenCalled()
    expect(talk.setMinimized).toHaveBeenCalledWith(false)
    expect(talk.setMuted).not.toHaveBeenCalled()
    expect(talk.endCall).not.toHaveBeenCalled()
  })
})

describe('the call in the island', () => {
  beforeEach(() => {
    useTalk.setState({ open: false, profile: undefined, phase: 'connecting', startedAt: 0, muted: false, level: 0 })
    useTalk.setState({ stage: [], chatId: undefined, activity: undefined })
    cards.items = []
    cards.answer.mockReset()
    talk.endCall.mockClear()
    talk.setMuted.mockClear()
  })

  it('puts every phase of the call into one of five words', () => {
    expect(callState('connecting')).toBe('connecting')
    expect(callState('listening')).toBe('listening')
    expect(callState('hearing')).toBe('listening')
    expect(callState('transcribing')).toBe('thinking')
    expect(callState('thinking')).toBe('thinking')
    expect(callState('waiting')).toBe('thinking')
    expect(callState('speaking')).toBe('speaking')
    expect(callState('ended')).toBe('ended')
  })

  it('says nothing for a call with another agent, or none', () => {
    const call = { open: true, profile: 'scout', phase: 'listening' as const, startedAt: 5, muted: false }
    expect(nowFor(call, basil)).toBeNull()
    expect(nowFor({ ...call, profile: 'basil', open: false }, basil)).toBeNull()
    expect(nowFor({ ...call, profile: 'basil' }, undefined)).toBeNull()
    expect(nowFor({ ...call, profile: 'basil' }, basil)).toEqual({ agent: basil, state: 'listening', since: 5, muted: false })
  })

  it('speaks only when what the island shows changes, then null once the call is gone', () => {
    const call = vi.fn()
    const events = new EventTarget()
    const watch = watchCall({ call }, events)
    useTalk.setState({ open: true, profile: 'basil', phase: 'connecting', startedAt: 1000 })
    watch.with(basil)
    expect(call).toHaveBeenLastCalledWith({ agent: basil, state: 'connecting', since: 1000, muted: false })
    useTalk.setState({ phase: 'listening' })
    // Your voice, many times a second: nothing the island shows.
    for (let i = 0; i < 50; i++) useTalk.setState({ level: i / 50 })
    useTalk.setState({ phase: 'hearing' })
    expect(call).toHaveBeenCalledTimes(2)
    useTalk.setState({ muted: true })
    useTalk.setState({ phase: 'thinking' })
    useTalk.setState({ phase: 'transcribing' })
    useTalk.setState({ phase: 'speaking' })
    useTalk.setState({ phase: 'ended' })
    expect(call.mock.calls.map(([now]) => now && `${now.state}${now.muted ? ' muted' : ''}`)).toEqual([
      'connecting',
      'listening',
      'listening muted',
      'thinking muted',
      'speaking muted',
      'ended muted',
    ])
    useTalk.setState({ open: false })
    expect(call).toHaveBeenLastCalledWith(null)
    useTalk.setState({ level: 0 })
    expect(call).toHaveBeenCalledTimes(7)
    watch.stop()
  })

  it('passes the call’s own words and checks a press against the still-open card', async () => {
    setHermesIds(['env'])
    vi.stubGlobal('fetch', vi.fn(async () => Response.json(chosen)))
    const call = vi.fn()
    const events = new EventTarget()
    const watch = watchCall({ call }, events)
    watch.with(basil)
    const press = (action: string, key: string) => events.dispatchEvent(new CustomEvent('murmur:call', { detail: { action, key } }))
    useTalk.setState({ open: true, profile: 'basil', chatId: 'c', phase: 'thinking', activity: 'Searching the web' })
    expect(call.mock.lastCall?.[0].doing).toBe('Searching the web')
    const item = {
      kind: 'approval', status: 'pending', requestId: 'r',
      ask: { words: 'Update the list?', key: 'k', answers: ['once', 'deny'] },
    }
    const preview = { ...item, requestId: 'preview', ask: { words: 'Open the app', key: 'preview' } }
    const later = { ...item, requestId: 'later', ask: { ...item.ask, key: 'later' } }
    cards.items = [preview, item, later]
    useTalk.setState({ phase: 'waiting', activity: 'Needs you',
      stage: cards.items.map((i, index) => ({ kind: 'approval', key: String(index), item: i as never })) })
    expect(call.mock.lastCall?.[0].ask).toBeUndefined()
    press('allow', 'k')
    expect(cards.answer).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(call.mock.lastCall?.[0]).toMatchObject({
      state: 'thinking', ask: chosen.live.detail.ask, q: chosen.live.q, rev: 17, tag: chosen.tag, hermes: 'env',
    }))
    expect(call.mock.lastCall?.[0].doing).toBeUndefined()
    press('allow', 'later')
    press('allow', 'other')
    press('allow', 'k')
    cards.items = []
    press('deny', 'k')
    expect(cards.answer.mock.calls).toEqual([['c', 'r', 'once', 'k', chosen]])
    watch.stop()
  })

  it('names the same conversation as work, including the first Hermes when its name arrives', async () => {
    const call = vi.fn()
    const watch = watchCall({ call }, new EventTarget())
    useTalk.setState({ open: true, profile: basil.id })
    watch.with(basil)
    expect(call.mock.lastCall?.[0].tag).toBeUndefined()
    setHermesIds(['env', 'two'])
    expect(call.mock.lastCall?.[0].hermes).toBe('env')
    useTalk.setState({ chatId: 'c' })
    expect(call.mock.lastCall?.[0]).toMatchObject({ tag: 'murmur:chat:c', hermes: 'env' })
    useTalk.setState({ profile: 'two~basil' })
    watch.with({ ...basil, id: 'two~basil' })
    expect(call.mock.lastCall?.[0]).toMatchObject({ tag: 'murmur:chat:c', hermes: 'two' })
    watch.stop()
  })

  it('returns a numbered receipt to its own call and key, even when the answer arrives late', async () => {
    const callResult = vi.fn()
    const events = new EventTarget()
    const call = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...chosen, card: 'local' })))
    setHermesIds(['env'])
    const watch = watchCall({ call, callResult }, events)
    watch.with(basil)
    const item = {
      kind: 'approval', status: 'pending', requestId: 'r',
      ask: { words: 'Update the list?', key: 'local', answers: ['once', 'deny'] },
    }
    cards.items = [item]
    useTalk.setState({ open: true, startedAt: 20, profile: 'basil', chatId: 'c', phase: 'waiting',
      stage: [{ kind: 'approval', key: 'a', item: item as never }] })
    await vi.waitFor(() => expect(call.mock.lastCall?.[0]?.rev).toBe(17))
    let attempt = 0
    const press = (action: string, key = 'k', since = 20) =>
      events.dispatchEvent(new CustomEvent('murmur:call', { detail: { action, key, since, attempt: String(++attempt) } }))
    press('allow', 'old')
    press('deny', 'k', 10)
    expect(cards.answer).not.toHaveBeenCalled()
    expect(callResult.mock.calls.map(([reply]) => reply)).toEqual([
      { action: 'allow', since: 20, key: 'old', attempt: '1', result: 'stale' },
      { action: 'deny', since: 10, key: 'k', attempt: '2', result: 'stale' },
    ])
    const live = { state: 'waiting', rev: 18, until: 400, detail: { v: 1, wait: { id: 'x', now: false } } }
    cards.answer.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ result: 'stale', live })
    press('allow')
    press('deny')
    await vi.waitFor(() => expect(callResult).toHaveBeenCalledTimes(4))
    expect(callResult).toHaveBeenCalledWith({ action: 'allow', since: 20, key: 'k', attempt: '3', result: 'unreachable' })
    expect(callResult).toHaveBeenCalledWith({ action: 'deny', since: 20, key: 'k', attempt: '4', result: 'stale', live })
    let finish!: (result: { result: string }) => void
    cards.answer.mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    press('deny')
    expect(cards.answer).toHaveBeenLastCalledWith('c', 'r', 'deny', 'k', { ...chosen, card: 'local' })
    expect(callResult).toHaveBeenCalledTimes(4)
    useTalk.setState({ startedAt: 30 })
    finish({ result: 'accepted' })
    await vi.waitFor(() => expect(callResult).toHaveBeenLastCalledWith({ action: 'deny', since: 20, key: 'k', attempt: '5', result: 'accepted' }))
    watch.stop()
  })

  it('waits for a late microphone and leaves the next call alone', async () => {
    const { callMic, releasedMic } = await import('./call-mic')
    const events = new EventTarget()
    const callResult = vi.fn()
    const watch = watchCall({ call: vi.fn(), callResult }, events)
    const press = (since: number) => events.dispatchEvent(new CustomEvent('murmur:call', { detail: { action: 'end', since, ...(since === 4 && { attempt: 'hang-up' }) } }))
    const track = () => ({ readyState: 'live', stop() { this.readyState = 'ended' } })
    const late = track()
    const next = track()
    let grant!: (stream: unknown) => void
    const getUserMedia = vi.fn().mockReturnValueOnce(new Promise((resolve) => { grant = resolve }))
      .mockResolvedValueOnce({ getTracks: () => [next] })
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia } })
    try {
      useTalk.setState({ open: true, startedAt: 4 })
      void callMic({ audio: true })
      talk.endCall.mockImplementationOnce(releasedMic)
      press(3)
      expect(talk.endCall).not.toHaveBeenCalled()
      press(4)
      await callMic({ audio: true })
      expect(callResult).not.toHaveBeenCalled()
      grant({ getTracks: () => [late] })
      await vi.waitFor(() => expect(callResult).toHaveBeenCalledWith({ action: 'end', since: 4, attempt: 'hang-up', result: 'released' }))
      expect(late.readyState).toBe('ended')
      expect(next.readyState).toBe('live')
      talk.endCall.mockResolvedValueOnce(false)
      press(4)
      await vi.waitFor(() => expect(callResult).toHaveBeenLastCalledWith({ action: 'end', since: 4, attempt: 'hang-up', result: 'unreachable' }))
    } finally {
      watch.stop()
      await releasedMic()
      vi.unstubAllGlobals()
    }
  })

  it('returns the attempt for microphone controls, even for an earlier call', () => {
    const events = new EventTarget()
    const callResult = vi.fn()
    const watch = watchCall({ callResult }, events)
    useTalk.setState({ open: true, startedAt: 5 })
    for (const [action, since, attempt, result] of [
      ['mute', 5, 'a', 'accepted'], ['unmute', 4, 'b', 'stale'], ['end', 4, 'c', 'stale'],
    ]) {
      events.dispatchEvent(new CustomEvent('murmur:call', { detail: { action, since, attempt } }))
      expect(callResult).toHaveBeenLastCalledWith({ action, since, attempt, result })
    }
    expect(talk.setMuted.mock.calls).toEqual([[true]])
    expect(talk.endCall).not.toHaveBeenCalled()
    watch.stop()
  })

  it('ends and mutes through the call’s own buttons when the island asks', () => {
    const events = new EventTarget()
    const watch = watchCall({ call: vi.fn() }, events)
    const press = (action: string) => events.dispatchEvent(new CustomEvent('murmur:call', { detail: { action } }))
    // No call: nothing to do.
    press('end')
    expect(talk.endCall).not.toHaveBeenCalled()
    useTalk.setState({ open: true, profile: 'basil' })
    press('mute')
    press('unmute')
    press('end')
    press('something else')
    expect(talk.setMuted.mock.calls).toEqual([[true], [false]])
    expect(talk.endCall).toHaveBeenCalledTimes(1)
    watch.stop()
    press('end')
    expect(talk.endCall).toHaveBeenCalledTimes(1)
  })

  it('clears an active call on pagehide so a reload never leaves a zombie Live Activity', () => {
    const call = vi.fn()
    const events = new EventTarget()
    const watch = watchCall({ call }, events)
    // No active call: pagehide says nothing.
    events.dispatchEvent(new Event('pagehide'))
    expect(call).not.toHaveBeenCalled()
    // Active call: pagehide clears it once.
    useTalk.setState({ open: true, profile: 'basil', phase: 'listening', startedAt: 1000 })
    watch.with(basil)
    expect(call).toHaveBeenCalledTimes(1)
    events.dispatchEvent(new Event('pagehide'))
    expect(call).toHaveBeenLastCalledWith(null)
    expect(call).toHaveBeenCalledTimes(2)
    // Already cleared: a second pagehide does nothing.
    events.dispatchEvent(new Event('pagehide'))
    expect(call).toHaveBeenCalledTimes(2)
    // Stopped: pagehide listener is removed.
    useTalk.setState({ phase: 'speaking' })
    expect(call).toHaveBeenCalledTimes(3)
    watch.stop()
    events.dispatchEvent(new Event('pagehide'))
    expect(call).toHaveBeenCalledTimes(3)
  })
})

it('keeps a call plain when the selected clarification has no card on stage', async () => {
  setHermesIds(['env'])
  const ask = { key: 'colour', words: 'Which colour?' }
  const fetch = vi.fn(async () => Response.json({ ...chosen, live: { ...chosen.live, q: questionTag(ask.key), detail: { v: 1, ask } } }))
  vi.stubGlobal('fetch', fetch)
  const call = vi.fn()
  useTalk.setState({ open: false })
  const watch = watchCall({ call }, new EventTarget())
  watch.with(basil)
  cards.items = [{ kind: 'clarify', status: 'pending', question: ask }, { kind: 'approval', status: 'pending', ask: { key: 'later', words: 'echo one' } }]
  useTalk.setState({ open: true, profile: basil.id, phase: 'waiting', chatId: 'c', stage: [] })
  await vi.waitFor(() => expect(fetch).toHaveBeenCalled())
  expect(call.mock.lastCall?.[0].ask).toBeUndefined()
  watch.stop()
})
