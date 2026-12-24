import { beforeEach, describe, expect, it } from 'vitest'
import type { AgentChat } from '@/features/agent-page/chats'
import { isUnread, useSeen } from './seen'
import { canBeNew, maybeNew, rosterNamed, showRows, useShown } from './whats-new'

const HOUR = 3_600_000
const now = Date.now()
const row = (id: string, ago: number, more: Partial<AgentChat> = {}): AgentChat =>
  ({ id, title: id, preview: '', startedAt: 0, at: now - ago, messageCount: 2, source: 'webapp', ...more })
const agent = (lastChat?: { id: string; at: number; routine?: boolean; routineId?: string }) =>
  ({ id: 'atlas', lastChat: lastChat && { title: '', ...lastChat } })

/** What the way back would count. */
const fresh = (...of: Parameters<typeof maybeNew>) =>
  maybeNew(...of).filter((c) => isUnread(useSeen.getState(), c.id, c.at, c.agent, c.looked)).map((c) => c.id).sort()

beforeEach(() => {
  // You've been in these, a while ago.
  const seen = { tomatoes: now - 5 * HOUR, lisbon: now - 5 * HOUR, shed: now - 5 * HOUR }
  useSeen.setState({ seen, shared: {}, since: { '': now - 24 * HOUR }, every: { '': now - 24 * HOUR }, viewing: undefined })
})

describe('what’s new from an agent', () => {
  it('is every chat that moved since you looked, not only its newest', () => {
    const shown = [row('lisbon', HOUR, { latest: true }), row('tomatoes', 2 * HOUR), row('shed', 9 * HOUR)]
    expect(fresh(agent({ id: 'lisbon', at: now - HOUR }), shown)).toEqual(['lisbon', 'tomatoes'])
    // You write in another one, which is its newest now. The two are as new as they were.
    useSeen.setState((s) => ({ seen: { ...s.seen, shed: now } }))
    expect(fresh(agent({ id: 'shed', at: now }), [row('shed', 0, { latest: true }), ...shown.slice(0, 2)])).toEqual(['lisbon', 'tomatoes'])
  })

  it('is what each of its routines found, once each', () => {
    const found = (id: string, ago: number, routineId: string) => row(id, ago, { routine: true, result: true, routineId, source: 'routine' })
    const shown = [found('brief-1', 2 * HOUR, 'brief'), found('watch-1', 3 * HOUR, 'watch'), row('shed', 9 * HOUR, { latest: true })]
    expect(fresh(agent({ id: 'brief-1', at: now - 2 * HOUR, routine: true, routineId: 'brief' }), shown)).toEqual(['brief-1', 'watch-1'])
    // It runs again before the list is next shown: that's still one line.
    expect(fresh(agent({ id: 'brief-2', at: now - HOUR, routine: true, routineId: 'brief' }), shown)).toEqual(['brief-2', 'watch-1'])
  })

  it('goes by the roster alone until its list has been shown', () => {
    expect(fresh(agent({ id: 'lisbon', at: now - HOUR }))).toEqual(['lisbon'])
    expect(fresh(agent())).toEqual([])
  })
})

describe('a chat that was its agent’s newest', () => {
  type Newest = Parameters<typeof agent>[0]
  /** What the way back counts as the roster names one after another, with what a list shows in between. */
  const after = (id: string, ...heard: (Newest | AgentChat[])[]) => {
    for (const [i, next] of heard.entries()) {
      if (Array.isArray(next)) showRows(id, next, now + i)
      else rosterNamed([{ ...agent(next), id }], now + i)
    }
    const last = heard.findLast((next) => !Array.isArray(next)) as Newest
    return fresh({ ...agent(last), id }, useShown.getState()[id])
  }

  it('is as new as it was when another takes over, before any list has shown it', () => {
    expect(after('a', { id: 'tomatoes', at: now - 9_000 }, { id: 'lisbon', at: now - 8_000 })).toEqual(['lisbon', 'tomatoes'])
    // One still at work on what you asked it has nothing new of its own yet.
    useSeen.setState((s) => ({ seen: { ...s.seen, shed: now } }))
    expect(after('b', { id: 'lisbon', at: now - 9_000 }, { id: 'shed', at: now })).toEqual(['lisbon'])
  })

  it('counts from its latest reply, though the list last showed an older one', () => {
    const shown = [row('lisbon', 6 * HOUR), row('shed', 9 * HOUR)]
    expect(after('c', shown, { id: 'lisbon', at: now - HOUR }, { id: 'tomatoes', at: now })).toEqual(['lisbon', 'tomatoes'])
  })

  it('keeps one line for a routine, however often it has run', () => {
    const run = (id: string, ago: number) => ({ id, at: now - ago, routine: true, routineId: 'brief' })
    expect(after('d', run('brief-1', 2 * HOUR), run('brief-2', HOUR), { id: 'lisbon', at: now })).toEqual(['brief-2', 'lisbon'])
  })

  it('is kept though it’s the newer one, as Hermes names the one asked last', () => {
    expect(after('e', { id: 'lisbon', at: now }, { id: 'tomatoes', at: now - 9_000 })).toEqual(['lisbon', 'tomatoes'])
  })

  it('is kept while a list still shows it as it was before, and goes by a later one', () => {
    const before = [row('lisbon', 9 * HOUR), row('tomatoes', 9 * HOUR)]
    showRows('h', before, now)
    // Both get a reply, heard live, by this device's clock (an hour ahead of the server's).
    rosterNamed([{ ...agent({ id: 'lisbon', at: now + HOUR }), id: 'h' }], now + 1_000)
    rosterNamed([{ ...agent({ id: 'tomatoes', at: now + HOUR }), id: 'h' }], now + 2_000)
    const lisbon = () => maybeNew({ ...agent({ id: 'tomatoes', at: now }), id: 'h' }, useShown.getState().h).find((c) => c.id === 'lisbon')
    // Half of a list's answer comes in: another chat has moved, but these are as they were.
    showRows('h', [row('shed', 0), ...before], now)
    expect(lisbon()?.at).toBe(now + HOUR)
    // Then all of it does.
    showRows('h', [row('shed', 0), row('lisbon', 0), row('tomatoes', 0)], now + 3_000)
    expect(lisbon()?.at).toBe(now)
  })

  it('isn’t kept once a list has left it out', () => {
    const left = [row('tomatoes', HOUR)]
    // Deleted on another device, whichever of the two hears first.
    expect(after('f', { id: 'lisbon', at: now }, left, { id: 'tomatoes', at: now - HOUR })).toEqual(['tomatoes'])
    expect(after('g', { id: 'lisbon', at: now }, { id: 'tomatoes', at: now - HOUR }, left)).toEqual(['tomatoes'])
  })
})

describe('two lists that show an agent’s chats', () => {
  it('are gone by for the latest look, whichever is on screen', () => {
    const count = () => fresh({ ...agent({ id: 'shed', at: now - 9 * HOUR }), id: 'i' }, useShown.getState().i)
    const before = [row('tomatoes', 9 * HOUR), row('shed', 9 * HOUR)]
    const after = [row('tomatoes', HOUR), row('shed', 9 * HOUR)]
    // Home shows the reply. Then the agent's own list comes up, first with the copy it has from before.
    showRows('i', after, now - 60_000)
    showRows('i', before, now - 2 * HOUR)
    expect(count()).toEqual(['tomatoes'])
    // It asks again, and it's the latest look now.
    showRows('i', [row('lisbon', 0), ...after], now)
    expect(count()).toEqual(['lisbon', 'tomatoes'])
  })
})

describe('a chat you’ve never opened', () => {
  it('is new as its agent’s newest, or where a routine reported, and not otherwise', () => {
    const shown = [row('a', HOUR, { latest: true }), row('b', HOUR), row('c', HOUR, { reported: true })]
    expect(fresh(agent(), shown)).toEqual(['a', 'c'])
  })
})

describe('a chat you have in another app', () => {
  it('is read there', () => {
    expect(canBeNew(row('t', HOUR, { source: 'telegram' }))).toBeUndefined()
    expect(canBeNew(row('t', HOUR, { source: 'telegram', latest: true }))).toBe('any')
  })

  it('isn’t a routine’s run you’ve replied in, which goes on here', () => {
    expect(canBeNew(row('r', HOUR, { routine: true, source: 'routine' }))).toBe('looked')
  })
})
