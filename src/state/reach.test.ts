import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Two Hermes, "main" first, then "k3f9", each with its own socket.
type Link = { state: string; everOpened: boolean; away: boolean }
const links: Record<string, Link> = {}
let overall: 'open' | 'down' | 'idle' = 'idle'
const heard: (() => void)[] = []
let ids = ['main', 'k3f9']

vi.mock('@/hermes/gateway', () => ({
  gateway: { onState: (fn: () => void) => void heard.push(fn) },
  stateOfAll: () => overall,
  useAway: vi.fn(),
  useConnection: { getState: (hermes?: string | null) => links[hermes ?? ids[0]] ?? { state: 'idle', everOpened: false, away: false } },
}))
vi.mock('@/hermes/instance', () => ({ hermesIds: () => ids, onHermesIds: (fn: () => void) => void heard.push(fn) }))
vi.mock('@/lib/keep-app', () => ({ openedKept: false }))

let onLine = true
let answers: () => Promise<Response> = () => Promise.resolve(new Response('{}'))
vi.stubGlobal('navigator', {
  get onLine() {
    return onLine
  },
})
const page = Object.assign(new EventTarget(), { visibilityState: 'visible' })
vi.stubGlobal('window', page)
vi.stubGlobal('document', page)
vi.stubGlobal('fetch', () => answers())

const { awayFor, useReach, wireReach } = await import('./reach')
const { UNANSWERED } = await import('@/hermes/rest')
const { isRestarting, noteOpened, noteRestart } = await import('@/hermes/restarts')

/** What `useAwayOn` gives, now. */
const awayOn = (hermes: string) => awayFor(useReach.getState().away, links[hermes].away, ids.length > 1, isRestarting(hermes))

const settle = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms)
}
const change = (next: typeof overall) => {
  overall = next
  for (const fn of heard) fn()
}

beforeEach(async () => {
  vi.useFakeTimers()
  // Both reached just now: no restart from before is still under way.
  noteOpened('main')
  noteOpened('k3f9')
  await settle(1)
  ids = ['main', 'k3f9']
  links.main = { state: 'open', everOpened: true, away: false }
  links.k3f9 = { state: 'open', everOpened: true, away: false }
  onLine = true
  answers = () => Promise.resolve(new Response('{}'))
  wireReach()
  change('open')
})
afterEach(() => {
  vi.useRealTimers()
})

describe('what’s out of reach, with several Hermes', () => {
  it('leaves one Hermes that’s away on its own to its own agents', async () => {
    links.k3f9 = { state: 'closed', everOpened: true, away: true }
    // The other is still open, so nothing is away for everyone.
    change('open')
    await settle(20_000)
    expect(useReach.getState().away).toBeUndefined()
    expect(awayOn('k3f9')).toBe('hermes')
    expect(awayOn('main')).toBeUndefined()
  })

  it('says Murmur can’t be reached once every socket is down and its server doesn’t answer', async () => {
    answers = () => Promise.reject(new TypeError('Failed to fetch'))
    change('down')
    await settle(2000)
    // A blip isn't worth a word.
    expect(useReach.getState().away).toBeUndefined()
    await settle(1000)
    expect(useReach.getState().away).toBe('murmur')
    expect(awayOn('main')).toBe('murmur')
    expect(awayOn('k3f9')).toBe('murmur')
    change('open')
    expect(useReach.getState().away).toBeUndefined()
  })

  it('says Hermes isn’t answering only after a restart’s worth of waiting, when Murmur is there', async () => {
    change('down')
    await settle(6000)
    expect(useReach.getState().away).toBeUndefined()
    await settle(7000)
    expect(useReach.getState().away).toBe('hermes')
    change('open')
  })

  it('says this device is offline at once', async () => {
    onLine = false
    change('down')
    await settle(0)
    expect(useReach.getState().away).toBe('offline')
    onLine = true
    change('open')
  })
})

describe('a sign-in in front of Murmur that has run out', () => {
  /** What the browser makes of being sent on to a login. */
  const sentOn = () => Promise.resolve({ type: 'opaqueredirect', ok: false, status: 0 } as Response)

  it('is what’s said, not that Murmur can’t be reached, until Murmur answers again', async () => {
    answers = sentOn
    change('down')
    await settle(3000)
    expect(useReach.getState().away).toBe('signed-out')
    // Signed in again in another tab.
    answers = () => Promise.resolve(new Response('{}'))
    await settle(8000)
    expect(useReach.getState().away).toBeUndefined()
    change('open')
  })

  it('takes being turned down for the same', async () => {
    answers = () => Promise.resolve(new Response('Unauthorized', { status: 401 }))
    change('down')
    await settle(3000)
    expect(useReach.getState().away).toBe('signed-out')
    change('open')
  })

  it('is found by a request that went unanswered, where the connection from before it stands', async () => {
    answers = sentOn
    await settle(20_000)
    expect(useReach.getState().away).toBeUndefined()
    page.dispatchEvent(new Event(UNANSWERED))
    await settle(0)
    expect(useReach.getState().away).toBe('signed-out')
    answers = () => Promise.resolve(new Response('{}'))
    await settle(8000)
    expect(useReach.getState().away).toBeUndefined()
  })

  it('isn’t made of a request that only got lost', async () => {
    answers = () => Promise.reject(new TypeError('Failed to fetch'))
    page.dispatchEvent(new Event(UNANSWERED))
    await settle(20_000)
    expect(useReach.getState().away).toBeUndefined()
  })
})

describe('a phone that slept', () => {
  const onScreen = (visible: boolean) => {
    page.visibilityState = visible ? 'visible' : 'hidden'
    page.dispatchEvent(new Event('visibilitychange'))
  }

  it('says nothing of a connection that went while no one was looking and is back a moment after they are', async () => {
    answers = () => Promise.reject(new TypeError('Failed to fetch'))
    onScreen(false)
    change('down')
    await settle(60_000)
    expect(useReach.getState().away).toBeUndefined()
    onScreen(true)
    await settle(2400)
    expect(useReach.getState().away).toBeUndefined()
    change('open')
    await settle(20_000)
    expect(useReach.getState().away).toBeUndefined()
  })

  it('says it a moment after someone looks, when it stays away', async () => {
    answers = () => Promise.reject(new TypeError('Failed to fetch'))
    onScreen(false)
    change('down')
    await settle(60_000)
    onScreen(true)
    await settle(2600)
    expect(useReach.getState().away).toBe('murmur')
    change('open')
  })

  it('doesn’t hold the time no one was looking against Hermes', async () => {
    onScreen(false)
    change('down')
    await settle(60_000)
    onScreen(true)
    await settle(11_000)
    expect(useReach.getState().away).toBeUndefined()
    await settle(2000)
    expect(useReach.getState().away).toBe('hermes')
    change('open')
  })

  it('gives Hermes as long as after any drop once Murmur answers again', async () => {
    answers = () => Promise.reject(new TypeError('Failed to fetch'))
    change('down')
    await settle(30_000)
    expect(useReach.getState().away).toBe('murmur')
    answers = () => Promise.resolve(new Response('{}'))
    await settle(8000)
    expect(useReach.getState().away).toBeUndefined()
    await settle(12_000)
    expect(useReach.getState().away).toBe('hermes')
    change('open')
  })

  it('goes from offline to connected without a word between, when the network is back first', async () => {
    onLine = false
    change('down')
    await settle(0)
    answers = () => Promise.reject(new TypeError('Failed to fetch'))
    onLine = true
    page.dispatchEvent(new Event('online'))
    await settle(1000)
    expect(useReach.getState().away).toBe('offline')
    change('open')
    expect(useReach.getState().away).toBeUndefined()
  })
})

describe('a Hermes that Murmur is restarting', () => {
  it('is never away while it restarts, and is once it’s long overdue', async () => {
    noteRestart('main')
    noteRestart('k3f9')
    change('down')
    await settle(30_000)
    expect(useReach.getState().away).toBeUndefined()
    await settle(70_000)
    expect(useReach.getState().away).toBe('hermes')
    change('open')
  })

  it('is one another page asked to restart, as Murmur’s server says', async () => {
    answers = () => Promise.resolve(new Response(JSON.stringify({ restarting: { main: 400, k3f9: 400 } })))
    change('down')
    await settle(20_000)
    expect(isRestarting('main')).toBe(true)
    expect(useReach.getState().away).toBeUndefined()
    change('open')
  })

  it('isn’t one that was asked before this page last reached it', async () => {
    noteOpened('main')
    await settle(5000)
    answers = () => Promise.resolve(new Response(JSON.stringify({ restarting: { main: 30_000 } })))
    change('down')
    await settle(20_000)
    expect(isRestarting('main')).toBe(false)
    expect(useReach.getState().away).toBe('hermes')
    change('open')
  })

  it('leaves its agents awake when it’s one of several', () => {
    links.k3f9 = { state: 'closed', everOpened: true, away: true }
    noteRestart('k3f9')
    expect(awayOn('k3f9')).toBeUndefined()
  })
})

describe('with one Hermes', () => {
  it('leaves its socket’s own ups and downs to the app as a whole, as it always did', () => {
    ids = ['main']
    links.main = { state: 'closed', everOpened: true, away: true }
    expect(awayOn('main')).toBeUndefined()
  })
})
