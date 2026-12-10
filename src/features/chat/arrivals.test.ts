import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The chats, as a store of their own: only what's read here.
vi.mock('@/state/chats', async () => {
  const { create } = await import('zustand')
  return { useChats: create(() => ({ chats: {} as Record<string, unknown> })) }
})

const { arrivalOf, lookOfChat, watchChat, groupArrivals, ROUND_SETTLES_MS } = await import('./arrivals')
const { useChats } = (await import('@/state/chats')) as unknown as {
  useChats: import('zustand').StoreApi<{ chats: Record<string, Record<string, unknown>> }>
}

type Status = 'idle' | 'thinking' | 'working' | 'waiting' | 'error'

/** Chat `id` as the store has it now. */
function chat(id: string, status: Status, extra: Record<string, unknown> = {}) {
  const was = useChats.getState().chats[id]
  useChats.setState((s) => ({
    chats: { ...s.chats, [id]: { id, profile: 'scout', items: [], ready: true, ...was, status, ...extra } },
  }))
}

/** The end of a turn, as Hermes's message.complete leaves it (state/chats.ts). */
function ends(id: string, ended: 'complete' | 'interrupted' | 'error', items?: unknown[]) {
  const turns = Number(useChats.getState().chats[id]?.turns ?? 0) + 1
  chat(id, ended === 'error' ? 'error' : 'idle', { turns, ended, ...(items && { items }) })
}

const settle = () => new Promise<void>((r) => queueMicrotask(r))

describe('what a chat’s change is felt as', () => {
  const busy = { busy: true, asking: false, turns: 2 }
  it('is nothing on the first look: that’s arriving at the chat', () => {
    expect(arrivalOf(undefined, { busy: false, asking: false, turns: 3, outcome: 'done' })).toBeUndefined()
  })
  it('is soft for a turn that came to its end', () => {
    expect(arrivalOf(busy, { busy: false, asking: false, turns: 3, outcome: 'done' })).toBe('soft')
  })
  it('is medium when the agent stops to ask', () => {
    expect(arrivalOf(busy, { busy: false, asking: true, turns: 2 })).toBe('medium')
  })
  it('is nothing for a turn that was stopped', () => {
    expect(arrivalOf(busy, { busy: false, asking: false, turns: 3, outcome: 'stopped' })).toBeUndefined()
  })
  it('is a warning for one that failed with an error to show', () => {
    expect(arrivalOf(busy, { busy: false, asking: false, turns: 2, outcome: 'failed' })).toBe('warning')
  })
  it('is nothing for a chat merely let go of, with no reply finished', () => {
    expect(arrivalOf(busy, { busy: false, asking: false, turns: 2, outcome: 'done' })).toBeUndefined()
  })
  it('reads a limit that lifts at a time as no failure', () => {
    const resting = lookOfChat({ status: 'error', turns: 1, ended: 'error', items: [{ kind: 'error', id: 'e', message: 'Resting', retryable: true, restingUntil: 5 }] })
    expect(resting.outcome).toBeUndefined()
    const failed = lookOfChat({ status: 'error', turns: 1, ended: 'error', items: [{ kind: 'error', id: 'e', message: 'No', retryable: true }] })
    expect(failed.outcome).toBe('failed')
  })
})

describe('the chat on screen', () => {
  let felt: string[]
  let stop: () => void
  let quiet = false
  beforeEach(() => {
    useChats.setState({ chats: {} })
    felt = []
    quiet = false
    chat('c1', 'idle', { turns: 4, ended: 'complete' })
    stop = watchChat('c1', { play: (k) => felt.push(k), quiet: () => quiet })
  })
  afterEach(() => stop())

  it('is felt once as its turn ends, however many steps and words came before', async () => {
    chat('c1', 'thinking')
    await settle()
    for (const words of ['Let me', 'Let me look', 'Let me look that up.']) {
      chat('c1', 'working', { items: [{ kind: 'assistant', id: 'a', text: words, streaming: true }] })
      await settle()
    }
    ends('c1', 'complete')
    await settle()
    expect(felt).toEqual(['soft'])
    // Nothing more happens: nothing more is felt.
    chat('c1', 'idle', { title: 'Heat pumps' })
    await settle()
    expect(felt).toEqual(['soft'])
  })

  it('is felt once for a reply that goes straight on to the message you queued, at the very end', async () => {
    chat('c1', 'working')
    await settle()
    // The reply ends, and the queued message goes at once (afterReply): one change after the other, in one go.
    ends('c1', 'complete')
    chat('c1', 'thinking')
    await settle()
    expect(felt).toEqual([])
    ends('c1', 'complete')
    await settle()
    expect(felt).toEqual(['soft'])
  })

  it('is not felt for a turn you stopped', async () => {
    chat('c1', 'working')
    await settle()
    ends('c1', 'interrupted')
    await settle()
    expect(felt).toEqual([])
  })

  it('is felt firmly as the agent asks, and softly as it finishes after your answer', async () => {
    chat('c1', 'working')
    await settle()
    chat('c1', 'waiting')
    await settle()
    chat('c1', 'working')
    await settle()
    ends('c1', 'complete')
    await settle()
    expect(felt).toEqual(['medium', 'soft'])
  })

  it('warns of a reply that failed', async () => {
    chat('c1', 'working')
    await settle()
    ends('c1', 'error', [{ kind: 'error', id: 'e1', message: 'Something went wrong with that reply.', retryable: true }])
    await settle()
    expect(felt).toEqual(['warning'])
  })

  it('is never felt for another chat: those are what notifications are for', async () => {
    chat('c2', 'working')
    await settle()
    ends('c2', 'complete')
    await settle()
    expect(felt).toEqual([])
  })

  it('is not felt for a turn that was over when the chat opened, or while its history is read', async () => {
    stop()
    chat('c3', 'working', { ready: false })
    stop = watchChat('c3', { play: (k) => felt.push(k) })
    ends('c3', 'complete')
    await settle()
    chat('c3', 'idle', { ready: true })
    await settle()
    expect(felt).toEqual([])
  })

  it('is left to the call while one is on', async () => {
    quiet = true
    chat('c1', 'working')
    await settle()
    ends('c1', 'complete')
    await settle()
    expect(felt).toEqual([])
  })

  it('stops being felt once the chat is left', async () => {
    stop()
    chat('c1', 'working')
    await settle()
    ends('c1', 'complete')
    await settle()
    expect(felt).toEqual([])
  })

  it('drops an already-queued microtask arrival when unsubscribed before it runs', async () => {
    chat('c1', 'working')
    await settle()
    ends('c1', 'complete')
    // Unsubscribe synchronously before the microtask flushes.
    stop()
    await settle()
    expect(felt).toEqual([])
  })
})

describe('a group on screen', () => {
  type View = Parameters<ReturnType<typeof groupArrivals>['see']>[0]
  const at = (extra: Partial<View> = {}): View => ({ loaded: true, working: false, stopping: false, active: undefined, items: [], ...extra })
  const member = { id: 'scout', name: 'Scout', hue: 250, profile: 'scout', handle: 'scout', role: '' }
  let felt: string[]
  beforeEach(() => {
    vi.useFakeTimers()
    felt = []
  })
  afterEach(() => vi.useRealTimers())

  it('is felt once, as the last agent of the round finishes, not as each does', () => {
    const g = groupArrivals({ play: (k) => felt.push(k) })
    g.see(at())
    g.see(at({ working: true, active: { member, phase: 'replying' } }))
    // Between two agents a look catches the room at rest for a moment.
    g.see(at())
    vi.advanceTimersByTime(ROUND_SETTLES_MS / 2)
    g.see(at({ working: true, active: { member, phase: 'thinking' } }))
    vi.advanceTimersByTime(ROUND_SETTLES_MS * 2)
    expect(felt).toEqual([])
    g.see(at())
    vi.advanceTimersByTime(ROUND_SETTLES_MS)
    expect(felt).toEqual(['soft'])
  })

  it('is felt at once when an agent asks, and not for a round that was stopped', () => {
    const g = groupArrivals({ play: (k) => felt.push(k) })
    g.see(at())
    g.see(at({ working: true }))
    g.see(at({ working: true, active: { member, phase: 'waiting' } }))
    expect(felt).toEqual(['medium'])
    g.see(at({ working: true, stopping: true }))
    g.see(at())
    vi.advanceTimersByTime(ROUND_SETTLES_MS)
    expect(felt).toEqual(['medium'])
    // The next round is felt again.
    g.see(at({ working: true }))
    g.see(at())
    vi.advanceTimersByTime(ROUND_SETTLES_MS)
    expect(felt).toEqual(['medium', 'soft'])
  })

  it('is nothing while the group first loads, and stops with the screen', () => {
    const g = groupArrivals({ play: (k) => felt.push(k) })
    g.see(at({ loaded: false, working: true }))
    g.see(at())
    g.see(at({ working: true }))
    g.see(at())
    g.stop()
    vi.advanceTimersByTime(ROUND_SETTLES_MS)
    expect(felt).toEqual([])
  })
})
