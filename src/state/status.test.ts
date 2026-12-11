import { describe, expect, it, vi } from 'vitest'

vi.mock('@/hermes/gateway', () => ({ gateway: { onEvent: vi.fn(), onState: vi.fn() }, rpc: vi.fn() }))
vi.mock('@/hermes/compat', () => ({ listProfiles: vi.fn() }))
const chats: Record<string, { status: string; items: unknown[] }> = {}
vi.mock('@/state/chats', () => ({
  useChats: Object.assign(vi.fn(), { getState: () => ({ chats }), subscribe: vi.fn() }),
  clearUnread: vi.fn(async () => {}),
}))

const { busiest, localActivities, mergeActivities, settledAt, shareSeen } = await import('./status')
const { clearUnread } = (await import('@/state/chats')) as unknown as { clearUnread: ReturnType<typeof vi.fn> }

describe('chats mid-turn', () => {
  it('reads the chats on this page: working, waiting on you, or at rest once attached', () => {
    expect(
      localActivities({
        a: { id: 'a', status: 'thinking' },
        b: { id: 'b', status: 'working', runtimeId: 'r2' },
        c: { id: 'c', status: 'waiting', runtimeId: 'r3' },
        d: { id: 'd', status: 'idle', runtimeId: 'r4' },
        e: { id: 'e', status: 'idle' },
        f: { id: 'f', status: 'error', runtimeId: 'r6' },
        // Hermes woke its agent a moment ago; the page shows the turn once its message is read in.
        g: { id: 'g', status: 'idle', runtimeId: 'r7', starting: true },
      }),
    ).toEqual({ a: 'working', b: 'working', c: 'waiting', d: 'idle', f: 'idle', g: 'working' })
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
    expect(settledAt('chat-1', 1_000, false)).toBe(1_000)
    // Its message, then each tool call, stamps it newer: it stays put.
    expect(settledAt('chat-1', 2_000, true)).toBe(1_000)
    expect(settledAt('chat-1', 3_000, true)).toBe(1_000)
    // The reply lands.
    expect(settledAt('chat-1', 4_000, false)).toBe(4_000)
    expect(settledAt('chat-1', 5_000, true)).toBe(4_000)
  })

  it('holds a chat first seen mid-turn where it was first seen', () => {
    expect(settledAt('chat-new', 7_000, true)).toBe(7_000)
    expect(settledAt('chat-new', 8_000, true)).toBe(7_000)
    expect(settledAt('chat-new', 9_000, false)).toBe(9_000)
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
