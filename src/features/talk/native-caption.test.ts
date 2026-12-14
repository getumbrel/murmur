// A phone listening to a call, with the stage and the phone on one audio clock.
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest'
import type { LiveContent, LiveDetail, LiveMessage, LiveSelection } from '@shared/live.ts'
import { chatTag, type Note, type StoredMessage } from '@shared/notes.ts'
import { setHermesIds } from '@/hermes/instance'
import type { NativeCall, NativeWork } from '@/lib/native'
import type { KeptChat } from '@/state/kept'
import type { Engine, StageItem } from './talk'
import { lighting } from './spoken'

vi.mock('@/state/chats', () => ({ useChats: { getState: () => ({ chats: {} }) } }))
vi.mock('./talk', async () => {
  const { create } = await import('zustand')
  return {
    useTalk: create(() => ({ open: false, stage: [] })),
    voicePosition: vi.fn(() => performance.now() / 1000),
  }
})
const { useTalk, voicePosition } = await import('./talk')
const { nowFor, watchCall } = await import('./native-call')

const agent = { id: 'basil', name: 'Basil', hue: 28, seed: 'basil' }
const open = { open: true, profile: agent.id, startedAt: 1, muted: false, phase: 'listening' as const }
const spoken = { text: 'On the way.', id: 1, duration: 2, startedAt: 0 }
const long = { ...spoken, text: 'When we get to the coast, the next train leaves at five.', duration: 8 }
const activity = 'Searching the web'
const item = {
  kind: 'approval' as const, status: 'pending' as const, id: 'a', requestId: 'r', title: 'Ready?', choices: [],
  ask: { key: 'k', words: 'Ready?' },
}
const stage: StageItem[] = [{ key: 'a', kind: 'approval', item }]

let watch: ReturnType<typeof watchCall>
beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(voicePosition).mockClear()
  useTalk.setState(useTalk.getInitialState(), true)
  setHermesIds(['env'])
})
afterEach(() => {
  watch?.stop()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe.each<Engine>(['chained', 'chatgpt', 'openai'])('the line on %s', (engine) => {
  const call = { ...open, engine, you: 'Where are we?' }
  const speaking = { ...spoken, duration: engine === 'chained' ? spoken.duration : 0 }

  it('leaves the line to an open question, even during speech or while the card is being checked', () => {
    expect(nowFor({ ...call, phase: 'waiting', spoken: speaking }, agent)).not.toHaveProperty('saying')
    expect(nowFor({ ...call, phase: 'speaking', spoken: speaking, stage }, agent)).not.toHaveProperty('saying')
  })

  it('puts the agent’s voice ahead of yours and the step', () => {
    expect(nowFor({ ...call, phase: 'hearing', hearing: 'Hello', spoken: speaking, activity }, agent)?.saying)
      .toEqual({ by: 'agent', text: spoken.text })
    expect(nowFor({ ...call, phase: 'thinking', spoken: speaking, activity }, agent)?.saying?.by).toBe('agent')
  })

  it('takes what it hears now, with nothing yet on the ordinary voice', () => {
    const hearing = engine === 'chained' ? undefined : 'The next train'
    const now = nowFor({ ...call, phase: 'hearing', hearing, activity }, agent)
    expect(now?.saying).toEqual(hearing ? { by: 'you', text: hearing } : undefined)
  })

  it('makes way for the step when nobody speaks', () => {
    const now = nowFor({ ...call, phase: 'thinking', activity }, agent)
    expect(now?.doing).toBe(activity)
    expect(now).not.toHaveProperty('saying')
  })

  it('shows what it heard while thinking without a step', () => {
    expect(nowFor({ ...call, phase: 'thinking' }, agent)?.saying).toEqual({ by: 'you', text: call.you })
  })

  it('leaves just the state when quiet, muted or over', () => {
    for (const phase of ['listening', 'connecting', 'transcribing', 'speaking', 'ended'] as const)
      expect(nowFor({ ...call, phase }, agent)).not.toHaveProperty('saying')
    expect(nowFor({ ...call, muted: true, phase: 'hearing', hearing: '  ' }, agent)).not.toHaveProperty('saying')
    expect(nowFor({ ...call, open: false, spoken }, agent)).toBeNull()
  })
})

function listen() {
  const events = new EventTarget()
  const call = vi.fn((_now: NativeCall | null) => performance.now())
  watch = watchCall({ call }, events)
  useTalk.setState(open)
  watch.with(agent)
  call.mockClear()
  return { events, call, last: () => call.mock.lastCall?.[0] }
}

it('sends twenty changes in four reports, ending with the last words', () => {
  const { call, last } = listen()
  for (let i = 1; i <= 20; i++) {
    useTalk.setState({ phase: 'hearing', hearing: 'word ' + i })
    vi.advanceTimersByTime(50)
  }
  vi.advanceTimersByTime(300)
  expect(call.mock.results.map((r) => r.value)).toEqual([300, 600, 900, 1200])
  expect(call.mock.calls.map(([now]) => now?.saying?.text)).toEqual(['word 6', 'word 12', 'word 18', 'word 20'])
  expect(last()?.saying?.text).toBe('word 20')
  expect(vi.getTimerCount()).toBe(0)
})

it('sends mute, state, step and a question straight away and never brings old words back', () => {
  const { last, call } = listen()
  useTalk.setState({ phase: 'hearing', hearing: 'one' })
  vi.advanceTimersByTime(50)
  useTalk.setState({ muted: true })
  expect(last()).toMatchObject({ muted: true, saying: { text: 'one' } })
  useTalk.setState({ hearing: 'one more' })
  useTalk.setState({ phase: 'thinking', you: 'one more' })
  expect(last()).toMatchObject({ state: 'thinking', saying: { text: 'one more' } })
  useTalk.setState({ activity })
  expect(last()?.doing).toBe(activity)
  expect(last()).not.toHaveProperty('saying')
  useTalk.setState({ phase: 'hearing', hearing: 'again' })
  useTalk.setState({ hearing: 'again please' })
  useTalk.setState({ phase: 'waiting', stage })
  expect(last()?.state).toBe('thinking')
  expect(last()).not.toHaveProperty('saying')
  const count = call.mock.calls.length
  vi.advanceTimersByTime(500)
  expect(call).toHaveBeenCalledTimes(count)
})

it('turns the phrase as its first word lights, with no frames or microphone updates', () => {
  const { last, call } = listen()
  const { words, litAt } = lighting(long.text, long.duration)
  useTalk.setState({ phase: 'speaking', spoken: long, minimized: true })
  const first = 'When we get to the coast,'
  expect(last()?.saying?.text).toBe(first)
  const boundary = first.split(' ').length
  expect(words[boundary]).toBe('the')
  let ms = 0
  while (ms < long.duration * 1000 && litAt(ms / 1000).count <= boundary) ms++
  vi.advanceTimersByTime(ms - 1)
  expect(call).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1)
  expect(last()?.saying?.text).toBe('the next train leaves at five.')
  expect(call).toHaveBeenCalledTimes(2)
  useTalk.setState({ spoken: undefined })
  expect(last()).not.toHaveProperty('saying')
})

it('waits for the audio and uses a corrected duration even for the same sentence', () => {
  const { call, last } = listen()
  vi.mocked(voicePosition).mockReturnValueOnce(0).mockReturnValueOnce(0)
  useTalk.setState({ phase: 'speaking', spoken: long })
  vi.advanceTimersToNextTimer()
  expect(call).toHaveBeenCalledTimes(1)
  useTalk.setState({ spoken: { ...long, duration: long.duration / 2 } })
  expect(last()?.saying?.text).toBe('the next train leaves at five.')
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps up with the newest lit word on a growing live line', () => {
  const { last } = listen()
  const live = { ...long, duration: 0 }
  useTalk.setState({ phase: 'speaking', spoken: { ...live, text: 'When we get' } })
  expect(last()?.saying?.text).toBe('When we get')
  useTalk.setState({ spoken: live })
  expect(last()?.saying?.text).toBe('the next train leaves at five.')
  expect(vi.getTimerCount()).toBe(0)
})

it('says a short sentence once and ignores the microphone level', () => {
  const { call } = listen()
  useTalk.setState({ phase: 'speaking', spoken })
  for (let i = 0; i < 50; i++) useTalk.setState({ level: i / 50 })
  vi.advanceTimersByTime(3000)
  expect(call).toHaveBeenCalledTimes(1)
  expect(voicePosition).toHaveBeenCalledTimes(1)
  expect(vi.getTimerCount()).toBe(0)
})

it.each(['stop', 'pagehide', 'end', 'quiet'])('drops the next phrase and any trailing words on %s', (end) => {
  for (const talking of [true, false]) {
    const { call, events, last } = listen()
    if (talking) useTalk.setState({ phase: 'speaking', spoken: long })
    else {
      useTalk.setState({ phase: 'hearing', hearing: 'already heard', spoken: undefined })
      vi.advanceTimersByTime(300)
      useTalk.setState({ hearing: 'something newer' })
    }
    expect(vi.getTimerCount()).toBe(1)
    if (end === 'stop') watch.stop()
    if (end === 'pagehide') events.dispatchEvent(new Event('pagehide'))
    if (end === 'end') useTalk.setState({ open: false })
    if (end === 'quiet') useTalk.setState({ spoken: undefined, hearing: undefined })
    expect(vi.getTimerCount()).toBe(0)
    if (end !== 'stop') expect(last()?.saying).toBeUndefined()
    call.mockClear()
    vi.advanceTimersByTime(10000)
    expect(call).not.toHaveBeenCalled()
    watch.stop()
  }
})

it('never follows the voice without a call bridge', () => {
  watch = watchCall({}, new EventTarget())
  watch.with(agent)
  useTalk.setState({ ...open, phase: 'speaking', spoken: long })
  expect(voicePosition).not.toHaveBeenCalled()
  expect(vi.getTimerCount()).toBe(0)
})

it('keeps saying off the signed read, push bodies and saved records', () => {
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response(null, { status: 404 }))
  const save = vi.fn()
  vi.stubGlobal('fetch', fetch)
  vi.stubGlobal('indexedDB', { open: save })
  vi.stubGlobal('localStorage', { setItem: save })
  vi.stubGlobal('sessionStorage', { setItem: save })
  const { last } = listen()
  useTalk.setState({ chatId: 'c', phase: 'speaking', spoken })
  expect(last()?.saying?.text).toBe(spoken.text)
  expect(fetch).not.toHaveBeenCalled()
  expect(useTalk.getState()).not.toHaveProperty('saying')
  useTalk.setState({ phase: 'waiting', stage })
  expect(last()).not.toHaveProperty('saying')
  expect(fetch.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))])).toEqual([
    ['/murmur/notifications/live', { tag: chatTag('c'), hermes: 'env' }],
  ])
  expect(save).not.toHaveBeenCalled()

  type Keys<T> = T extends unknown ? keyof T : never
  type Outside =
    | LiveSelection | LiveContent | LiveDetail | LiveMessage | Note | NativeWork
    | StoredMessage | KeptChat | KeptChat['items'][number]
  expectTypeOf<'saying'>().not.toExtend<Keys<Outside>>()
})
