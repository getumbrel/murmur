import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Readiness } from '@/state/readiness'
import { atWelcome, firstOpen, pastWelcome, settler } from './first-open'
import { clearArrived, markArrived, readArrived } from './arrival'

const readinesses: Readiness[] = ['loading', 'ready', 'needs-welcome', 'needs-setup', 'unknown']
const paths = ['/', '/chat/scout/abc', '/chat/default/new', '/group/trip', '/agent/basil', '/agents', '/settings/anywhere', '/new', '/welcome', '/welcome/here']
const freshness = [undefined, true, false]

describe('the first open, in a browser', () => {
  it('is exactly as before: a Murmur in use counts as welcomed and goes straight in, wherever it opened', () => {
    for (const readiness of readinesses)
      for (const inUse of [false, true])
        for (const path of paths) {
          // Before: `if (readiness === 'needs-welcome' && inUse) markWelcomed()`, and nothing else.
          expect(firstOpen(readiness, inUse, path, false)).toEqual({ welcomed: readiness === 'needs-welcome' && inUse, gather: false })
        }
  })

  it('plays the welcome, whatever is known yet', () => {
    for (const readiness of readinesses) for (const fresh of freshness) expect(atWelcome(readiness, fresh, false)).toBe('play')
  })

  it('starts the setup steps at the welcome', () => {
    expect(pastWelcome(false)).toBe(false)
  })
})

describe('the first open, in Murmur’s own app', () => {
  it('gathers the agents of a Murmur in use when it opens at Home', () => {
    expect(firstOpen('needs-welcome', true, '/', true)).toEqual({ welcomed: true, gather: true })
  })

  it('goes straight in when it opens anywhere else, a tapped notification’s chat above all', () => {
    for (const path of paths.filter((p) => p !== '/')) expect(firstOpen('needs-welcome', true, path, true)).toEqual({ welcomed: true, gather: false })
  })

  it('never gathers for a new Murmur, one already welcomed here, or before Hermes has answered', () => {
    for (const readiness of readinesses)
      for (const inUse of [false, true]) {
        if (readiness === 'needs-welcome' && inUse) continue
        expect(firstOpen(readiness, inUse, '/', true)).toEqual({ welcomed: false, gather: false })
      }
  })

  it('never plays the welcome: it waits for where things stand, then passes it', () => {
    for (const readiness of readinesses) for (const fresh of freshness) expect(atWelcome(readiness, fresh, true)).not.toBe('play')
    // No model yet: on to connecting one, at once.
    expect(atWelcome('needs-setup', undefined, true)).toBe('pass')
    // Ready: once it's known whether the Hermes is brand new (its first agent) or not (Home).
    expect(atWelcome('needs-welcome', undefined, true)).toBe('wait')
    expect(atWelcome('needs-welcome', true, true)).toBe('pass')
    expect(atWelcome('ready', false, true)).toBe('pass')
    expect(atWelcome('loading', true, true)).toBe('wait')
    // Hermes didn't answer: Home, where the banner says why.
    expect(atWelcome('unknown', undefined, true)).toBe('leave')
  })

  it('starts the setup steps past the welcome', () => {
    expect(pastWelcome(true)).toBe(true)
  })
})

describe('who came along', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('is noted for this tab and read back until it’s cleared', () => {
    const kept = new Map<string, string>()
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    })
    expect(readArrived()).toBeNull()
    markArrived({ chats: 3 })
    expect(readArrived()).toEqual({ chats: 3 })
    clearArrived()
    expect(readArrived()).toBeNull()
  })

  it('is nothing at all where storage is refused', () => {
    vi.stubGlobal('sessionStorage', {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      },
      removeItem: () => {
        throw new Error('denied')
      },
    })
    expect(() => markArrived({ chats: 1 })).not.toThrow()
    expect(readArrived()).toBeNull()
    expect(() => clearArrived()).not.toThrow()
  })
})

describe('saying Murmur is on screen', () => {
  it('is said once a page, only once the splash and anything under /welcome have gone', () => {
    const settled = vi.fn()
    const settle = settler({ settled })
    // The splash, then the first run or the gathering: not yet.
    expect(settle({ booting: true, onboarding: false })).toBe(false)
    expect(settle({ booting: true, onboarding: true })).toBe(false)
    expect(settle({ booting: false, onboarding: true })).toBe(false)
    expect(settled).not.toHaveBeenCalled()
    // Home (or wherever it opened) has taken over.
    expect(settle({ booting: false, onboarding: false })).toBe(true)
    expect(settled).toHaveBeenCalledTimes(1)
    // And never again on this page, wherever it goes.
    expect(settle({ booting: false, onboarding: false })).toBe(false)
    expect(settle({ booting: false, onboarding: true })).toBe(false)
    expect(settled).toHaveBeenCalledTimes(1)
  })

  it('is never said in a browser, or to an app too old to listen', () => {
    expect(settler(undefined)({ booting: false, onboarding: false })).toBe(false)
    expect(settler({})({ booting: false, onboarding: false })).toBe(false)
  })
})
