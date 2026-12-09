import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

/** A page: something to touch, scroll and type on, in front or not. */
class Page extends EventTarget {
  visibilityState: 'visible' | 'hidden' = 'visible'
  do(type: string) {
    this.dispatchEvent(new Event(type))
  }
}

/** The page as it loads on a device: its browser, and the app's bridge when it's inside Murmur's app. */
async function on({ userAgent, bridge, active = true }: { userAgent: string; bridge?: { haptic: (kind: string) => void }; active?: boolean }) {
  vi.resetModules()
  const vibrate = vi.fn()
  const page = new Page()
  vi.stubGlobal('navigator', { userAgent, vibrate, userActivation: { hasBeenActive: active } })
  vi.stubGlobal('window', { murmurNative: bridge && { platform: 'ios', version: '1.0.0', ...bridge } })
  vi.stubGlobal('document', page)
  const { haptic, arrival, COALESCE_MS, QUIET_MS, HANDS_MS } = await import('./haptics')
  return { haptic, arrival, vibrate, page, COALESCE_MS, QUIET_MS, HANDS_MS }
}

/** In Murmur's app: every kind it was asked for, in order. */
async function inApp() {
  const taps: string[] = []
  const page = await on({ userAgent: IPHONE, bridge: { haptic: (kind) => taps.push(kind) } })
  return { ...page, taps }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(1_000_000)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const later = (ms: number) => vi.advanceTimersByTime(ms)

describe('in Murmur’s app', () => {
  it('asks the app for the tap, by kind', async () => {
    const { haptic, taps, vibrate } = await inApp()
    for (const kind of ['tick', 'select', 'soft', 'medium', 'success', 'warning'] as const) {
      haptic(kind)
      later(100)
    }
    haptic()
    expect(taps).toEqual(['tick', 'select', 'soft', 'medium', 'success', 'warning', 'tick'])
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('plays one that lands a moment after the tap that led to it', async () => {
    const taps: string[] = []
    const { haptic } = await on({ userAgent: IPHONE, bridge: { haptic: (kind) => taps.push(kind) }, active: false })
    haptic('success')
    expect(taps).toEqual(['success'])
  })

  it('carries on when the app can’t', async () => {
    const { haptic } = await on({
      userAgent: IPHONE,
      bridge: {
        haptic: () => {
          throw new Error('no taptic engine')
        },
      },
    })
    expect(() => haptic()).not.toThrow()
    expect(haptic()).toBe(false)
  })

  it('asks an app from before the new kinds for them all the same: its default for one it doesn’t know is a light tap', async () => {
    // The app's side is its own (WebScreen.swift, Page.kt): the page never maps a kind by the app's version.
    const taps: string[] = []
    const { haptic } = await on({ userAgent: IPHONE, bridge: { haptic: (kind) => taps.push(kind) } })
    haptic('medium')
    expect(taps).toEqual(['medium'])
  })
})

describe('one moment, one tap', () => {
  it('plays the first of two that land together, and not the second', async () => {
    const { haptic, taps, COALESCE_MS } = await inApp()
    expect(haptic('tick')).toBe(true)
    later(COALESCE_MS - 1)
    expect(haptic('success')).toBe(false)
    later(1)
    expect(haptic('success')).toBe(true)
    expect(taps).toEqual(['tick', 'success'])
  })

  it('plays nothing while the page isn’t in front', async () => {
    const { haptic, arrival, taps, page } = await inApp()
    page.visibilityState = 'hidden'
    haptic('tick')
    arrival('soft')
    page.visibilityState = 'visible'
    haptic('tick')
    expect(taps).toEqual(['tick'])
  })
})

describe('arrivals', () => {
  it('play while the person is only watching', async () => {
    const { arrival, taps } = await inApp()
    expect(arrival('soft')).toBe(true)
    expect(taps).toEqual(['soft'])
  })

  it('belong to the tap just before them: a reply back within a second of Send isn’t felt again', async () => {
    const { haptic, arrival, taps, QUIET_MS } = await inApp()
    haptic('tick')
    later(QUIET_MS - 100)
    expect(arrival('soft')).toBe(false)
    later(100)
    expect(arrival('soft')).toBe(true)
    expect(taps).toEqual(['tick', 'soft'])
  })

  it('wait for no one while a finger is down, and play once it’s lifted', async () => {
    const { arrival, taps, page } = await inApp()
    page.do('pointerdown')
    expect(arrival('medium')).toBe(false)
    page.do('pointerup')
    expect(arrival('medium')).toBe(true)
    expect(taps).toEqual(['medium'])
  })

  it('aren’t felt mid-scroll or mid-sentence', async () => {
    const { arrival, taps, page, HANDS_MS } = await inApp()
    page.do('touchmove')
    expect(arrival('soft')).toBe(false)
    later(HANDS_MS)
    page.do('input')
    expect(arrival('soft')).toBe(false)
    later(HANDS_MS)
    expect(arrival('soft')).toBe(true)
    expect(taps).toEqual(['soft'])
  })

  it('forget a touch that went with the page, and one held impossibly long', async () => {
    const { arrival, taps, page } = await inApp()
    page.do('pointerdown')
    page.do('visibilitychange')
    expect(arrival('soft')).toBe(true)
    later(2000)
    page.do('pointerdown')
    later(10_000)
    expect(arrival('soft')).toBe(true)
    expect(taps).toEqual(['soft', 'soft'])
  })
})

describe('in a browser', () => {
  it('vibrates on Android, on a page someone has touched, a little differently for each kind', async () => {
    const { haptic, vibrate } = await on({ userAgent: ANDROID })
    for (const kind of ['tick', 'select', 'soft', 'medium', 'success', 'warning'] as const) {
      haptic(kind)
      later(100)
    }
    const patterns = vibrate.mock.calls.map(([p]) => JSON.stringify(p))
    expect(patterns).toEqual(['10', '4', '16', '24', '[8,70,12]', '[14,90,14]'])
    expect(new Set(patterns).size).toBe(6)
  })

  it('stays quiet on Android on a page nobody has touched yet, where the browser would refuse', async () => {
    const { haptic, vibrate } = await on({ userAgent: ANDROID, active: false })
    haptic()
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('does nothing in Safari on an iPhone, which has no vibration', async () => {
    const { haptic, vibrate } = await on({ userAgent: IPHONE })
    expect(haptic('success')).toBe(false)
    expect(vibrate).not.toHaveBeenCalled()
  })
})
