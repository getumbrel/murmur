import { afterEach, expect, it, vi } from 'vitest'

const denied = new DOMException('', 'NotAllowedError')

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

it('keeps the browser’s instructions on the web', async () => {
  const { micError, micSettings } = await import('./mic')
  expect(micError(denied)).toBe('Murmur can’t use the microphone. Allow it for this site in your browser’s settings, then try again.')
  expect(micSettings(micError(denied))).toBeUndefined()
})

it.each(['ios', 'android'])('opens Settings only for a blocked microphone on %s', async (platform) => {
  const openSettings = vi.fn()
  vi.stubGlobal('window', { murmurNative: { platform, openSettings } })
  const { micError, micSettings } = await import('./mic')
  micSettings(micError(denied))?.()
  expect(openSettings).toHaveBeenCalledOnce()
  expect(micSettings(micError(new DOMException('', 'NotReadableError')))).toBeUndefined()
})

it('gives directions without a button in an older app', async () => {
  vi.stubGlobal('window', { murmurNative: { platform: 'ios' } })
  const { micError, micSettings } = await import('./mic')
  const message = micError(new DOMException('', 'SecurityError'))
  expect(message).toBe('Allow Murmur to use the microphone in Settings, then try again.')
  expect(micSettings(message)).toBeUndefined()
})
