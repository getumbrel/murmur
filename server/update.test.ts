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
    'version: 0.22.0  # the package',
    "name: Murmur\r\nversion: '0.22.0'\r\n",
    'other:\n  version: 9.9.9\nversion: 0.22.0\n',
  ])('reads %j', (text) => {
    expect(storeVersion(text)).toBe('0.22.0')
  })

  it.each(['name: Murmur', 'other:\n  version: 9.9.9', 'version: [1, 2]', '<html></html>'])('finds no version in %j', (text) => {
    expect(storeVersion(text)).toBeUndefined()
  })
})

describe('whether the App Store has a newer Murmur', () => {
  it.each([
    ['0.23.0', '0.22.0', true],
    ['0.10.0', '0.9.0', true],
    ['0.22.0', '0.22.0', false],
    ['0.22.0-patch.2', '0.23.0', false],
    // The same Murmur, packaged again.
    ['0.22.0-patch.1', '0.22.0', true],
    ['0.22.0-patch.10', '0.22.0-patch.2', true],
    ['0.22.0-2', '0.22.0-patch.1', true],
    ['0.22.0', '0.22.0-patch.1', false],
    ['0.22.1', '0.22.0-patch.2', true],
    // One it can't read is never newer, nor older.
    ['0.22.0-beta', '0.22.0', false],
    ['0.22.0-2', '0.22.0-beta', false],
    ['latest', '0.22.0', false],
  ])('%s against %s → %s', (store, mine, newer) => {
    expect(storeNewer(store, mine)).toBe(newer)
  })
})

describe('asking the store', () => {
  let now = 0
  const fetch = vi.fn<typeof globalThis.fetch>()
  const checker = (more: Partial<Parameters<typeof createUpdateCheck>[0]> = {}) =>
    createUpdateCheck({ onUmbrel: () => true, ownVersion: () => '0.22.0', fetch, now: () => now, ...more })
  beforeEach(() => {
    now = 0
    fetch.mockReset().mockImplementation(async () => new Response('version: "0.23.0"'))
  })

  it('never asks off Umbrel, or without a version of its own', async () => {
    expect(await checker({ onUmbrel: () => false })()).toBeNull()
    expect(await checker({ ownVersion: () => null })()).toBeNull()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('says which newer version is ready, and nothing when it’s the one installed', async () => {
    expect(await checker()()).toBe('0.23.0')
    expect(await checker({ ownVersion: () => '0.23.0' })()).toBeNull()
    expect(fetch.mock.calls[0][0]).toBe('https://raw.githubusercontent.com/getumbrel/umbrel-apps/refs/heads/master/murmur/umbrel-app.yml')
  })

  it('says nothing when the store can’t be read', async () => {
    fetch.mockImplementationOnce(async () => new Response('version: "0.23.0"', { status: 404 }))
    expect(await checker()()).toBeNull()
    fetch.mockImplementationOnce(async () => new Response('garbage'))
    expect(await checker()()).toBeNull()
  })

  it('shares a request and keeps the answer for five minutes', async () => {
    const check = checker()
    expect(await Promise.all([check(), check()])).toEqual(['0.23.0', '0.23.0'])
    now = 299_999
    expect(await check()).toBe('0.23.0')
    expect(fetch).toHaveBeenCalledTimes(1)
    now = 300_000
    fetch.mockImplementationOnce(async () => new Response('version: 0.24.0'))
    expect(await check()).toBe('0.24.0')
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('keeps even a failed request for five minutes, then tries again', async () => {
    fetch.mockImplementationOnce(async () => { throw new Error('offline') })
    const check = checker()
    expect(await check()).toBeNull()
    expect(await check()).toBeNull()
    expect(fetch).toHaveBeenCalledTimes(1)
    now = 300_000
    expect(await check()).toBe('0.23.0')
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
