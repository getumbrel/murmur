import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Filling in an agent's timezone that Hermes has already read means restarting
// Hermes's background service, and from Hermes 1.0 that takes every
// conversation down for a few seconds and cuts off any reply under way. So
// Murmur does it only once this page is out of sight and Hermes is idle, and
// never for an agent it has just made (Hermes hasn't read that one's yet).

const calls: string[] = []
let config: Record<string, string> = {}
let busy = false

vi.mock('@/hermes/rest', () => ({
  api: {
    get: vi.fn(async (path: string) => {
      const profile = /profile=([^&]+)/.exec(path)?.[1] ?? 'default'
      return config[profile] ? { timezone: config[profile] } : {}
    }),
    put: vi.fn(async (path: string, body: { config: { timezone: string } }) => {
      const profile = /profile=([^&]+)/.exec(path)?.[1] ?? 'default'
      calls.push(`zone ${profile}`)
      config[profile] = body.config.timezone
    }),
  },
}))
vi.mock('@/hermes/at', () => ({
  at: () => ({
    get: vi.fn(async () => ({ gateway_running: true, gateway_busy: busy })),
    post: vi.fn(async (path: string) => void calls.push(path)),
  }),
}))
vi.mock('@/hermes/gateway', () => ({ openSoon: vi.fn(async () => true) }))
vi.mock('@/hermes/kept', () => ({ everyHermes: () => [null] }))
vi.mock('@/hermes/compat', () => ({ listProfiles: vi.fn(async () => [{ name: 'default' }]) }))
vi.mock('@/hermes/instance', () => ({
  hermesOf: () => null,
  isMain: (id: string) => id === 'default',
  mainFor: () => 'default',
  mainOn: () => 'default',
  scoped: (key: string) => key,
}))
vi.mock('@/lib/upkeep', () => ({
  upkeep: (job: () => Promise<unknown>) => job(),
  rememberedSet: () => {
    const ids = new Set<string>()
    return { has: (id: string) => ids.has(id), add: (id: string) => void ids.add(id) }
  },
}))

const listeners: Record<string, (() => void)[]> = {}
const on = (type: string, fn: () => void) => void (listeners[type] ??= []).push(fn)
const stored = new Map<string, string>()
let visibility: 'visible' | 'hidden' = 'visible'
vi.stubGlobal('document', {
  get visibilityState() {
    return visibility
  },
  addEventListener: on,
})
vi.stubGlobal('window', { addEventListener: on })
vi.stubGlobal('localStorage', {
  getItem: (k: string) => stored.get(k) ?? null,
  setItem: (k: string, v: string) => void stored.set(k, v),
  removeItem: (k: string) => void stored.delete(k),
})

const { ensureAgentTimezone, ensureTimezone, madeHere } = await import('./timezone')
const { listProfiles } = await import('@/hermes/compat')

const restarts = () => calls.filter((c) => c === '/api/gateway/restart').length
const hide = async () => {
  visibility = 'hidden'
  for (const fn of listeners.visibilitychange ?? []) fn()
  await vi.advanceTimersByTimeAsync(0)
}
const show = () => {
  visibility = 'visible'
  for (const fn of listeners.visibilitychange ?? []) fn()
}

beforeEach(() => {
  vi.useFakeTimers()
  calls.length = 0
  config = {}
  busy = false
  visibility = 'visible'
})
afterEach(async () => {
  // Whatever's still due is done, so the next test starts clean.
  busy = false
  await hide()
  show()
  vi.useRealTimers()
})

describe('an agent’s timezone, filled in', () => {
  it('restarts Hermes only once the page is out of sight', async () => {
    expect(await ensureAgentTimezone('default')).toBeTruthy()
    expect(calls).toEqual(['zone default'])
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(restarts()).toBe(0)
    await hide()
    expect(restarts()).toBe(1)
    // Done: putting the page away again restarts nothing more.
    show()
    await hide()
    expect(restarts()).toBe(1)
  })

  it('waits while Hermes is busy, and goes once it isn’t', async () => {
    busy = true
    // (Another agent: what's been read is remembered a while.)
    await ensureAgentTimezone('wren')
    await hide()
    expect(restarts()).toBe(0)
    busy = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(restarts()).toBe(1)
  })

  it('never restarts for an agent made here, even with a read of it racing the write', async () => {
    const reading = ensureAgentTimezone('coder')
    const making = ensureAgentTimezone('coder', { restart: false })
    await Promise.all([reading, making])
    expect(calls).toEqual(['zone coder'])
    await hide()
    expect(restarts()).toBe(0)
  })

  it('never restarts for an agent made here that the pass at start-up fills in first', async () => {
    // The main agent has its zone, so only the new one needs one.
    config.default = 'Asia/Bangkok'
    vi.mocked(listProfiles).mockResolvedValueOnce([
      { name: 'default', is_default: true },
      { name: 'scout', is_default: false },
    ])
    madeHere('scout')
    await ensureTimezone()
    expect(calls).toEqual(['zone scout'])
    expect(config.scout).toBeTruthy()
    await hide()
    expect(restarts()).toBe(0)
  })
})
