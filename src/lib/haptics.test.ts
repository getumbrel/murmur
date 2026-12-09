import { afterEach, describe, expect, it, vi } from 'vitest'

const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Mobile Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'

/** The page as it loads on a device: its browser, and the iPhone app's bridge when it's inside the app. */
async function on({ userAgent, bridge, active = true }: { userAgent: string; bridge?: { haptic: (kind: string) => void }; active?: boolean }) {
  vi.resetModules()
  const vibrate = vi.fn()
  vi.stubGlobal('navigator', { userAgent, vibrate, userActivation: { hasBeenActive: active } })
  vi.stubGlobal('window', { murmurNative: bridge && { platform: 'ios', version: '1.0.0', ...bridge } })
  const { haptic } = await import('./haptics')
  return { haptic, vibrate }
}

afterEach(() => vi.unstubAllGlobals())

describe('in Murmur’s iPhone app', () => {
  it('asks the app for the tap, by kind', async () => {
    const taps: string[] = []
    const { haptic, vibrate } = await on({ userAgent: IPHONE, bridge: { haptic: (kind) => taps.push(kind) } })
    haptic()
    haptic('success')
    haptic('warning')
    expect(taps).toEqual(['tick', 'success', 'warning'])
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
  })
})

describe('in a browser', () => {
  it('vibrates on Android, on a page someone has touched', async () => {
    const { haptic, vibrate } = await on({ userAgent: ANDROID })
    haptic()
    haptic('success')
    expect(vibrate.mock.calls).toEqual([[10], [[8, 70, 12]]])
  })

  it('stays quiet on Android on a page nobody has touched yet, where the browser would refuse', async () => {
    const { haptic, vibrate } = await on({ userAgent: ANDROID, active: false })
    haptic()
    expect(vibrate).not.toHaveBeenCalled()
  })

  it('does nothing in Safari on an iPhone, which has no vibration', async () => {
    const { haptic, vibrate } = await on({ userAgent: IPHONE })
    haptic('success')
    expect(vibrate).not.toHaveBeenCalled()
  })
})
