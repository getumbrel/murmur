import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer } from './app.ts'
import { useEnv } from './config.ts'
import { createUpdateCheck, handleUpdate, storeNewer, storeVersion } from './update.ts'

describe('the version in umbrel-app.yml', () => {
  it.each([
    'version: "0.22.0"',
    "version: '0.22.0'",
    'version: 0.22.0',
    'version: 0.22.0  # the package',
    'name: Murmur\r\nversion: "0.22.0" # release\r\n',
    'other:\n  version: 9.9.9\nversion: 0.22.0\n',
  ])('reads %j', (text) => {
    expect(storeVersion(text)).toBe('0.22.0')
  })

  it.each([
    'name: Murmur',
    'other:\n  version: 9.9.9',
    'version:\n  9.9.9',
    'version: [1, 2]',
    'version: "0.22.0',
    'version: 0.22.0 extra',
    'version: ' + '1'.repeat(33),
    '<html>\nversion: 9.9.9\n</html>',
    'garbage',
  ])('finds no version in %j', (text) => {
    expect(storeVersion(text)).toBeNull()
  })

  it('can read “latest” but can’t compare it', () => {
    expect(storeVersion('version: latest')).toBe('latest')
    expect(storeNewer('latest', '0.22.0')).toBe(false)
  })
})

describe('whether the App Store has a newer Murmur', () => {
  it.each([
    ['0.23.0', '0.22.0', true],
    ['0.22.0', '0.22.0', false],
    ['0.22.0', '0.23.0', false],
    ['0.22.0-1', '0.22.0', true],
    ['0.22.0-2', '0.22.0-1', true],
    ['0.22.0-10', '0.22.0-2', true],
    ['0.22.1', '0.22.0-2', true],
    ['0.22.0-patch.1', '0.22.0', true],
    ['0.22.0-patch.2', '0.22.0-patch.1', true],
    ['0.22.0-patch.1', '0.22.0-patch.1', false],
    ['0.22.0', '0.22.0-patch.1', false],
    ['0.22.0-PATCH-10', '0.22.0-patch.2', true],
    ['0.22.0-patch.2', '0.22.0-2', false],
    ['0.22.0-2', '0.22.0-patch.1', true],
    ['v0.23.0', '0.22.0', true],
    [' 0.23.0 ', ' v0.22.0 ', true],
    ['0.22', '0.22.0', false],
    ['0.22.0', '0.22', false],
    ['0.22.0-beta', '0.22.0', false],
    ['0.22.0-rc.1', '0.22.0-beta', false],
    ['0.22.0-2', '0.22.0-build-1', false],
    ['0.23.0', '0.22.0-beta', true],
    ['latest', '0.22.0', false],
    ['0.23.0', '', false],
    ['garbage', '0.22.0', false],
    ['0.10.0', '0.9.0', true],
  ])('%s against %s → %s', (store, mine, newer) => {
    expect(storeNewer(store, mine)).toBe(newer)
  })
})

const listed = 'version: "0.23.0"'
const deps = {
  onUmbrel: () => true,
  ownVersion: () => '0.22.0',
  fetch: async () => new Response(listed),
}
const none = { newer: null }
const ready = { newer: '0.23.0' }

describe('asking the store', () => {
  it('never asks off Umbrel', async () => {
    const fetch = vi.fn(deps.fetch)
    const check = createUpdateCheck({ ...deps, fetch, onUmbrel: () => false })
    expect(await check()).toEqual(none)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('asks for the package alone and says which newer version is ready', async () => {
    const fetch = vi.fn(deps.fetch)
    const check = createUpdateCheck({ ...deps, fetch })
    expect(await check()).toEqual(ready)
    expect(fetch).toHaveBeenCalledWith(
      'https://raw.githubusercontent.com/getumbrel/umbrel-apps/refs/heads/master/murmur/umbrel-app.yml',
      {
        method: 'GET',
        redirect: 'follow',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'user-agent': 'Murmur' },
        signal: expect.any(AbortSignal),
      },
    )
  })

  it('has nothing to show when the package is already installed', async () => {
    const check = createUpdateCheck({ ...deps, ownVersion: () => '0.23.0' })
    expect(await check()).toEqual(none)
  })

  it('doesn’t ask without a version of its own', async () => {
    const fetch = vi.fn(deps.fetch)
    const check = createUpdateCheck({ ...deps, fetch, ownVersion: () => null })
    expect(await check()).toEqual(none)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('stays quiet when it can’t tell where it’s running or which version it has', async () => {
    const failed = () => {
      throw new Error('unavailable')
    }
    const unknownHost = createUpdateCheck({ ...deps, onUmbrel: failed })
    const unknownVersion = createUpdateCheck({ ...deps, ownVersion: failed })
    expect(await unknownHost()).toEqual(none)
    expect(await unknownVersion()).toEqual(none)
  })

  it('ignores a 404 even if it names a newer version', async () => {
    const check = createUpdateCheck({ ...deps, fetch: async () => new Response(listed, { status: 404 }) })
    expect(await check()).toEqual(none)
  })

  it('ignores an unreadable answer', async () => {
    const check = createUpdateCheck({ ...deps, fetch: async () => new Response('garbage') })
    expect(await check()).toEqual(none)
  })

  it('counts bytes, even after the version line, and stops over 64 KB', async () => {
    const full = (listed + '\n#').padEnd(64 * 1024, 'a')
    const check = (body: string) => createUpdateCheck({ ...deps, fetch: async () => new Response(body) })()
    expect(await check(full)).toEqual(ready)
    expect(await check(full.slice(0, -1) + 'é')).toEqual(none)
  })

  it('stops waiting even for a fetch that never settles', async () => {
    const check = createUpdateCheck({ ...deps, fetch: () => new Promise<Response>(() => {}), timeoutMs: 10 })
    expect(await check()).toEqual(none)
  })

  it('shares a request and keeps the answer for five minutes', async () => {
    let now = 0
    const fetch = vi.fn(deps.fetch)
    const check = createUpdateCheck({ ...deps, fetch, now: () => now })
    expect(await Promise.all([check(), check()])).toEqual([ready, ready])
    expect(fetch).toHaveBeenCalledTimes(1)
    now = 299_999
    expect(await check()).toEqual(ready)
    expect(fetch).toHaveBeenCalledTimes(1)
    now = 300_000
    fetch.mockResolvedValueOnce(new Response('version: 0.24.0'))
    expect(await check()).toEqual({ newer: '0.24.0' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps even a failed request for five minutes, then tries again', async () => {
    let now = 0
    const fetch = vi.fn(deps.fetch).mockRejectedValueOnce(new Error('offline'))
    const check = createUpdateCheck({ ...deps, fetch, now: () => now })
    expect(await check()).toEqual(none)
    expect(await check()).toEqual(none)
    expect(fetch).toHaveBeenCalledTimes(1)
    now += 300_000
    expect(await check()).toEqual(ready)
  })
})

describe('/murmur/update', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'murmur-update-'))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    useEnv(process.env)
    rmSync(dir, { recursive: true, force: true })
  })

  it.each([
    ['0.22.0-patch.1', '0.22.0', null],
    ['', '0.22.0', '0.22.0-patch.1'],
    [undefined, '0.22.0', '0.22.0-patch.1'],
    [undefined, null, null],
  ])('uses the package (%j) before the image (%j), leaving the page header alone', async (installed, version, newer) => {
    if (version) writeFileSync(join(dir, 'version.json'), JSON.stringify({ version }))
    writeFileSync(join(dir, 'index.html'), '<html></html>')
    const request = fetch
    vi.stubGlobal('fetch', async () => new Response('version: 0.22.0-patch.1'))
    const murmur = await startServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: dir,
      staticDir: dir,
      env: { HERMES_URL: 'http://hermes-agent_web_1:9120', MURMUR_UMBREL_VERSION: installed },
    })
    try {
      const res = await request(murmur.url + '/murmur/update')
      expect(res.status).toBe(200)
      expect(await res.json()).toEqual({ newer })
      const page = await request(murmur.url, { method: 'HEAD' })
      expect(page.headers.get('murmur-version')).toBe(version)
    } finally {
      await murmur.close()
    }
  })

  it('leaves other paths and methods to the other handlers', async () => {
    const req = (method: string) => ({ method }) as http.IncomingMessage
    const res = {} as http.ServerResponse
    expect(await handleUpdate(req('GET'), res, '/murmur/news')).toBe(false)
    expect(await handleUpdate(req('HEAD'), res, '/murmur/update')).toBe(false)
    expect(await handleUpdate(req('POST'), res, '/murmur/update')).toBe(false)
  })
})
