import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/gateway', () => ({ gateway: { stateOf: () => 'open', onEvent: vi.fn(), onState: vi.fn() }, rpc: vi.fn() }))
vi.mock('@/hermes/compat', () => ({ listEveryProfile: async () => [{ name: 'ada' }] }))
const chats: Record<string, { id?: string; status: string; items: unknown[]; runtimeId?: string }> = {}
vi.mock('@/state/chats', () => ({
  useChats: Object.assign(vi.fn(), { getState: () => ({ chats }), subscribe: vi.fn() }),
  clearUnread: vi.fn(async () => {}),
}))

const { busiest, compareSettled, localActivities, mergeActivities, sameRemote, settledAt, shareSeen, useStatus, waitingElsewhere } =
  await import('./status')
const { clearUnread } = (await import('@/state/chats')) as unknown as { clearUnread: ReturnType<typeof vi.fn> }

describe('chats mid-turn', () => {
  it('waits for the owner of a waiting chat before saying the first check is over', async () => {
    const { rpc } = await import('@/hermes/gateway')
    const { refreshActivity } = await import('./status')
    vi.mocked(rpc)
      .mockResolvedValueOnce({ sessions: [{ session_key: 'far', status: 'waiting', title: '' }] })
      .mockResolvedValueOnce({ sessions: [{ id: 'far' }] })
    const heard: unknown[] = []
    const stop = useStatus.subscribe((s) => {
      if (s.heard) heard.push([s.remote.far?.status, s.owners.far])
    })
    await refreshActivity()
    stop()
    useStatus.setState({ heard: false, remote: {}, owners: {} })
    expect(heard).toEqual([['waiting', 'ada']])
  })

  it('reads the chats on this page: working, waiting on you, or at rest once attached', () => {
    expect(
      localActivities({
        a: { id: 'a', profile: 'ada', status: 'thinking' },
        b: { id: 'b', profile: 'ada', status: 'working', runtimeId: 'r2' },
        c: { id: 'c', profile: 'ada', status: 'waiting', runtimeId: 'r3' },
        d: { id: 'd', profile: 'ada', status: 'idle', runtimeId: 'r4' },
        e: { id: 'e', profile: 'ada', status: 'idle' },
        f: { id: 'f', profile: 'ada', status: 'error', runtimeId: 'r6' },
        // Hermes woke its agent a moment ago; the page shows the turn once its message is read in.
        g: { id: 'g', profile: 'ada', status: 'idle', runtimeId: 'r7', starting: true },
      }),
    ).toEqual({
      'chat/ada/a': 'working', 'chat/ada/b': 'working', 'chat/ada/c': 'waiting',
      'chat/ada/d': 'idle', 'chat/ada/f': 'idle', 'chat/ada/g': 'working',
    })
  })

  it('takes a chat attached here at its word over Hermes’s polled list', () => {
    // d finished here a moment ago; Hermes's list hasn't caught up. x is busy in another app.
    expect(mergeActivities({ a: 'working', d: 'idle' }, { d: 'working', x: 'working', y: 'waiting' })).toEqual({
      a: 'working',
      x: 'working',
      y: 'waiting',
    })
  })
})

describe('holding a list still', () => {
  it('keeps a chat where it was until its turn ends, then lets it move', () => {
    expect(settledAt('chat-1', 1_000, undefined)).toBe(1_000)
    // Its message, then each tool call, stamps it newer: it stays put.
    expect(settledAt('chat-1', 2_000, 'working')).toBe(1_000)
    expect(settledAt('chat-1', 3_000, 'working')).toBe(1_000)
    // The reply lands.
    expect(settledAt('chat-1', 4_000, undefined)).toBe(4_000)
    expect(settledAt('chat-1', 5_000, 'working')).toBe(4_000)
  })

  it('holds a chat first seen mid-turn where it was first seen', () => {
    expect(settledAt('chat-new', 7_000, 'working')).toBe(7_000)
    expect(settledAt('chat-new', 8_000, 'working')).toBe(7_000)
    expect(settledAt('chat-new', 9_000, undefined)).toBe(9_000)
  })
})

describe('a chat that’s waiting on you', () => {
  const minute = 60_000
  const noon = 1_800_000_000_000

  it('is placed now for as long as it waits, whatever time Hermes gives it', () => {
    expect(settledAt('ask', noon - 3 * 60 * minute, undefined, noon)).toBe(noon - 3 * 60 * minute)
    // Hermes moves its time on every minute it waits; its place is now on every look.
    expect(settledAt('ask', noon - 40_000, 'waiting', noon)).toBe(noon)
    expect(settledAt('ask', noon + minute - 40_000, 'waiting', noon + minute)).toBe(noon + minute)
    // Answered: it's held where it was, as any chat mid-turn is, until its reply lands.
    expect(settledAt('ask', noon + 2 * minute, 'working', noon + 2 * minute)).toBe(noon + minute)
    expect(settledAt('ask', noon + 3 * minute, undefined, noon + 3 * minute)).toBe(noon + 3 * minute)
  })

  it('is placed now when it’s first seen waiting, in another app too', () => {
    // The list read before Hermes said when it last moved: only when it began.
    expect(settledAt('far', noon - 5 * 60 * minute, 'waiting', noon)).toBe(noon)
    expect(settledAt('far', noon - 20_000, 'waiting', noon + 30_000)).toBe(noon + 30_000)
    expect(settledAt('far', noon + minute, undefined, noon + minute)).toBe(noon + minute)
  })

  it('keeps newer questions ahead of older ones across a second boundary and a faster Hermes clock', () => {
    const waiting = (id: string, now: number) => ({ id, busy: 'waiting' as const, at: settledAt(id, noon, 'waiting', now) })
    const latest = { id: 'fast', at: noon + 10 * minute }
    waiting('older', noon)
    const newer = waiting('newer', noon + 999)
    const older = waiting('older', noon + 1000)
    expect([older, newer].sort(compareSettled)).toEqual([newer, older])
    expect([latest, older, newer].sort(compareSettled)).toEqual([newer, older, latest])
    const a = waiting('a', noon + minute)
    const b = waiting('b', noon + minute)
    expect([a, b].sort(compareSettled)).toEqual([b, a].sort(compareSettled))
    for (const row of [a, b, newer, older]) {
      settledAt(row.id, noon, undefined)
    }
  })

  it('keeps its order among others waiting: the one that began to wait last comes first', () => {
    const first = settledAt('one', noon, 'waiting', noon)
    const second = settledAt('two', noon, 'waiting', noon + minute)
    expect(second).toBeGreaterThan(first)
    const later = noon + 5 * minute
    const row = (id: string, now: number) => ({ id, busy: 'waiting' as const, at: settledAt(id, later, 'waiting', now) })
    // The clocks show real times. Only the question decides the order.
    const two = row('two', later + 999)
    const one = row('one', later + 1000)
    expect(two.at).toBe(later + 999)
    expect(one.at).toBe(later + 1000)
    expect([one, two].sort(compareSettled)).toEqual([two, one])
    expect([row('one', later), row('two', later)].sort(compareSettled).map((r) => r.id)).toEqual(['two', 'one'])
    settledAt('one', later, undefined)
    settledAt('two', later, undefined)
  })

  it('stops waiting the moment it’s answered here, before Hermes’s list catches up', () => {
    const remote = { a: { status: 'waiting' as const }, b: { status: 'waiting' as const }, c: { status: 'working' as const }, d: { status: 'waiting' as const } }
    const owners = { a: 'atlas', b: 'atlas', c: 'atlas' }
    // a was answered on this page and is at work; b is open in another app; nobody's known to own d.
    expect(waitingElsewhere(remote, owners, { 'chat/atlas/a': 'working' })).toEqual(['b'])
    // One that's still waiting here speaks for itself too.
    expect(waitingElsewhere(remote, owners, { 'chat/atlas/a': 'waiting', 'chat/atlas/b': 'idle' })).toEqual([])
  })
})

describe('telling Hermes a chat was read', () => {
  it('tells it once a burst of looks settles, so every device knows', () => {
    vi.useFakeTimers()
    chats.lisbon = { status: 'idle', items: [1, 2] }
    shareSeen('lisbon', 'atlas')
    shareSeen('lisbon', 'atlas')
    vi.advanceTimersByTime(500)
    shareSeen('lisbon', 'atlas')
    expect(clearUnread).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1_200)
    expect(clearUnread).toHaveBeenCalledTimes(1)
    expect(clearUnread).toHaveBeenCalledWith('lisbon', 'atlas')
    // Looking again at the same chat with nothing new in it tells Hermes nothing new.
    shareSeen('lisbon', 'atlas')
    vi.advanceTimersByTime(1_200)
    expect(clearUnread).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })

  it('shares a look at each copy even when the other was opened a moment later', async () => {
    vi.useFakeTimers()
    try {
      clearUnread.mockClear()
      shareSeen('copy', 'sky')
      shareSeen('copy', 'other~sky')
      await vi.advanceTimersByTimeAsync(1_200)
      expect(clearUnread.mock.calls).toEqual([['copy', 'sky'], ['copy', 'other~sky']])
    } finally {
      vi.useRealTimers()
    }
  })

  it('waits for a reply to land before calling it read', () => {
    vi.useFakeTimers()
    clearUnread.mockClear()
    chats.porto = { status: 'working', items: [1] }
    shareSeen('porto', 'atlas')
    vi.advanceTimersByTime(1_200)
    expect(clearUnread).not.toHaveBeenCalled()
    // The reply lands while you watch.
    chats.porto = { status: 'idle', items: [1, 2, 3] }
    shareSeen('porto', 'atlas')
    vi.advanceTimersByTime(1_200)
    expect(clearUnread).toHaveBeenCalledWith('porto', 'atlas')
    vi.useRealTimers()
  })
})

describe('what an agent is doing', () => {
  const chat = (id: string, status: string, items: unknown[] = []) => ({ id, profile: 'atlas', status, items }) as never
  const held = [{ kind: 'user', id: 'u1', text: 'Plan my week', pending: true }]

  it('isn’t thinking about a message Hermes hasn’t got while it’s away or restarting', () => {
    const chats = { a: chat('a', 'thinking', held), b: chat('b', 'idle') }
    expect(busiest(chats, 'atlas', false)).toBeUndefined()
    // Back, the message goes: it's thinking about it.
    expect(busiest(chats, 'atlas', true)?.id).toBe('a')
  })

  it('still says a chat needs you, or a reply that was under way, while Hermes is away', () => {
    expect(busiest({ a: chat('a', 'thinking', held), c: chat('c', 'waiting') }, 'atlas', false)?.id).toBe('c')
    expect(busiest({ a: chat('a', 'thinking', [{ kind: 'user', id: 'u1', text: 'Hi' }]) }, 'atlas', false)?.id).toBe('a')
  })
})

describe('asking again what’s mid-turn', () => {
  it('is the same answer when the same chats are doing the same under the same names', () => {
    const before = { a: { status: 'working' as const, title: 'Kyoto' }, b: { status: 'waiting' as const, title: 'Pictures' } }
    expect(sameRemote(before, { b: { ...before.b }, a: { ...before.a } })).toBe(true)
    expect(sameRemote({}, {})).toBe(true)
  })

  it('is another when a chat has begun, finished, changed what it’s doing, or been renamed', () => {
    const before = { a: { status: 'working' as const, title: 'Kyoto' } }
    expect(sameRemote(before, { ...before, b: { status: 'working', title: 'Sourdough' } })).toBe(false)
    expect(sameRemote(before, {})).toBe(false)
    expect(sameRemote(before, { a: { status: 'waiting', title: 'Kyoto' } })).toBe(false)
    expect(sameRemote(before, { a: { status: 'working', title: 'Five days in Kyoto' } })).toBe(false)
    expect(sameRemote(before, { b: { status: 'working', title: 'Kyoto' } })).toBe(false)
  })
})

it('keeps the source of each active list and forgets positions when a server is replaced', async () => {
  const { setHermesIds } = await import('@/hermes/instance')
  const { forgetKeptFor } = await import('./kept')
  const { refreshActivity, placeAt } = await import('./status')
  const { rpc } = await import('@/hermes/gateway')
  setHermesIds(['env', 'office'])
  vi.mocked(rpc)
    .mockResolvedValueOnce({ sessions: [{ session_key: 'same', status: 'waiting', title: 'Home' }] })
    .mockResolvedValueOnce({ sessions: [{ session_key: 'same', status: 'working', title: 'Office' }] })
    .mockResolvedValue({ sessions: [{ id: 'same' }] })
  try {
    await refreshActivity()
    expect(useStatus.getState().remote).toMatchObject({
      same: { status: 'waiting' }, 'office~same': { status: 'working' },
    })
    settledAt('before', 1000, undefined)
    forgetKeptFor('env')
    expect(placeAt('before', 5000, 'working')).toBe(5000)
    expect(useStatus.getState().remote).toEqual({ 'office~same': { status: 'working', title: 'Office' } })
    setHermesIds(['env'])
    expect(useStatus.getState().remote).toEqual({})
  } finally {
    setHermesIds(['env'])
  }
})

it('shares a completed activity check with later listeners to the same change', async () => {
  const { rpc } = await import('@/hermes/gateway')
  const { refreshActivity } = await import('./status')
  vi.mocked(rpc).mockClear().mockResolvedValue({ sessions: [] })
  const change = { type: 'sessions.changed', payload: {} } as const
  await refreshActivity(change)
  await refreshActivity(change)
  await refreshActivity(change)
  expect(rpc).toHaveBeenCalledTimes(1)
  await refreshActivity({ ...change })
  await refreshActivity()
  expect(rpc).toHaveBeenCalledTimes(3)
})
