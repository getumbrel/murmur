import { afterEach, describe, expect, it, vi } from 'vitest'
import { murmurInStore, murmurUpdate } from './update'

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the update Home hears about', () => {
  it('asks Murmur directly and keeps the version including a package build', async () => {
    const fetch = vi.fn(async () => Response.json({ newer: '0.22.0-patch.1' }))
    vi.stubGlobal('fetch', fetch)
    expect(await murmurUpdate()).toBe('0.22.0-patch.1')
    expect(fetch).toHaveBeenCalledWith('/murmur/update', { method: 'GET', cache: 'no-store', signal: expect.any(AbortSignal) })
  })

  it('stays quiet about a failed request, a sign-in or unreadable JSON', async () => {
    const dispatchEvent = vi.fn()
    vi.stubGlobal('window', { dispatchEvent })
    const fetch = vi.fn()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(Response.json({ error: 'signed_out', newer: '0.23.0' }, { status: 401 }))
      .mockResolvedValueOnce(new Response('not json'))
    vi.stubGlobal('fetch', fetch)
    expect(await murmurUpdate()).toBeNull()
    expect(await murmurUpdate()).toBeNull()
    expect(await murmurUpdate()).toBeNull()
    expect(dispatchEvent).not.toHaveBeenCalled()
  })

  it.each([null, undefined, 1, ['0.22.0'], {}, '', 'a b', '<html>', '1'.repeat(33)])('ignores an odd version (%j)', async (newer) => {
    vi.stubGlobal('fetch', async () => Response.json({ newer }))
    expect(await murmurUpdate()).toBeNull()
  })
})

describe('Murmur in this Umbrel’s App Store', () => {
  it.each(['http://umbrel.local', 'http://192.168.1.20', 'https://umbrel.tail1234.ts.net'])('keeps %s without Murmur’s port', (origin) => {
    vi.stubGlobal('location', new URL(origin + ':2105'))
    expect(murmurInStore()).toBe(origin + '/app-store/murmur')
  })

  it('uses the connected Murmur in the phone app, where the page is on the phone itself', async () => {
    vi.stubGlobal('location', new URL('http://127.0.0.1:49153'))
    vi.stubGlobal('window', { murmurNative: { address: 'http://umbrel.local:2105' } })
    vi.resetModules()
    const phone = await import('./update')
    expect(phone.murmurInStore()).toBe('http://umbrel.local/app-store/murmur')
  })
})
