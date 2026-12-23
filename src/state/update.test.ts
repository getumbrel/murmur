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
  it.each(['umbrel.local', '192.168.1.20', '100.64.0.5', 'umbrel.tail1234.ts.net'])('opens over http at %s, even from Murmur over https, so no browser warns about it', (host) => {
    for (const protocol of ['http:', 'https:']) {
      vi.stubGlobal('location', new URL(`${protocol}//${host}:2105`))
      expect(murmurInStore()).toBe(`http://${host}/app-store/murmur`)
    }
  })

  it.each(['umbrel.example.com', 'fdroid.example.com'])('stays on https at a public name, which has a certificate of its own (%s)', (host) => {
    vi.stubGlobal('location', new URL(`https://${host}`))
    expect(murmurInStore()).toBe(`https://${host}/app-store/murmur`)
  })

  it.each(['http', 'https'])('uses the connected Murmur in the phone app, where the page is on the phone itself (%s)', async (scheme) => {
    vi.stubGlobal('location', new URL('http://127.0.0.1:49153'))
    vi.stubGlobal('window', { murmurNative: { address: `${scheme}://umbrel.local:2105` } })
    vi.resetModules()
    const phone = await import('./update')
    expect(phone.murmurInStore()).toBe('http://umbrel.local/app-store/murmur')
  })
})
