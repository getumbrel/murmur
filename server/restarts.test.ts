import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startServer, type RunningServer } from './app.ts'
import { createHermes } from './hermes.ts'
import { RESTART_MS, restarting } from './restarts.ts'

// A Hermes that Murmur restarts (an agent's timezone filled in, messaging set
// up) drops every connection for the seconds that takes. Every restart goes
// through Murmur's server, asked by a page or made by the server itself, and
// each page can read which Hermes are restarting, to say so.

const TOKEN = 'a-token-for-the-fake-hermes'

describe('Hermes that Murmur is restarting', () => {
  const asked: string[] = []
  const hermes = http.createServer((req, res) => {
    const path = new URL(req.url ?? '', 'http://x').pathname
    if (req.method === 'POST') asked.push(req.url ?? '')
    res.writeHead(200, { 'content-type': 'application/json' })
    if (path === '/api/status') return res.end(JSON.stringify({ version: '1.0.0', auth_required: true }))
    res.end(JSON.stringify(path === '/api/gateway/restart' ? { ok: true, name: 'gateway-restart' } : {}))
  })
  let url = ''
  let dir = ''
  let murmur: RunningServer
  const call = async (method: string, path: string) => {
    const res = await fetch(`${murmur.url}${path}`, { method, headers: { 'content-type': 'application/json', origin: murmur.url } })
    return (await res.json()) as Record<string, unknown>
  }

  beforeAll(async () => {
    await new Promise<void>((done) => hermes.listen(0, '127.0.0.1', done))
    url = `http://127.0.0.1:${(hermes.address() as AddressInfo).port}`
    dir = mkdtempSync(join(tmpdir(), 'murmur-restarts-'))
    murmur = await startServer({ port: 0, host: '127.0.0.1', dataDir: dir, env: { HERMES_URL: url, HERMES_TOKEN: TOKEN } })
  })
  afterAll(async () => {
    await murmur?.close()
    await new Promise((done) => hermes.close(done))
    rmSync(dir, { recursive: true, force: true })
  })

  it('are listed for every page once one asks for a restart, and nothing else counts as one', async () => {
    const { id } = await call('GET', '/murmur/connection')
    expect(typeof id).toBe('string')
    expect((await call('GET', '/murmur/session')).restarting).toEqual({})

    await call('POST', '/hermes/api/gateway/restart-later')
    await call('GET', '/hermes/api/gateway/restart')
    expect((await call('GET', '/murmur/session')).restarting).toEqual({})

    await call('POST', `/hermes/api/gateway/restart?profile=coder&hermes=${id}`)
    expect(asked).toContain('/api/gateway/restart?profile=coder')
    const { restarting: listed } = await call('GET', '/murmur/session')
    expect(Object.keys(listed as object)).toEqual([id])
    expect((listed as Record<string, number>)[id as string]).toBeLessThan(5000)
  })

  it('include the ones Murmur’s server makes itself', async () => {
    const own = createHermes({ id: 'own-restart', name: 'Hermes', url, source: 'saved', token: TOKEN })
    await own.send('POST', '/api/gateway/restart?profile=default')
    expect(Object.keys(restarting())).toContain('own-restart')
  })

  it('are listed under a Hermes chosen in the app from its first restart, not only after Murmur restarts', async () => {
    const fresh = mkdtempSync(join(tmpdir(), 'murmur-restarts-added-'))
    // (As on umbrelOS: a key given for the Hermes Agent app's address, which the app then chooses.)
    const env = { MURMUR_HERMES_KEY_URL: url, MURMUR_HERMES_KEY: TOKEN }
    const other = await startServer({ port: 0, host: '127.0.0.1', dataDir: fresh, env })
    try {
      const ask = async (method: string, path: string, body?: unknown) => {
        const res = await fetch(`${other.url}${path}`, {
          method,
          headers: { 'content-type': 'application/json', origin: other.url },
          body: body === undefined ? undefined : JSON.stringify(body),
        })
        return (await res.json()) as Record<string, unknown>
      }
      const added = await ask('POST', '/murmur/connections', { url, activate: true })
      const id = (added.connection as { id?: string } | undefined)?.id
      expect(id).toMatch(/^(?!new$)./)
      await ask('POST', `/hermes/api/gateway/restart?hermes=${id}`)
      expect(Object.keys((await ask('GET', '/murmur/session')).restarting as object)).toContain(id)
      expect(Object.keys(restarting())).not.toContain('new')
    } finally {
      await other.close()
      rmSync(fresh, { recursive: true, force: true })
    }
  })

  it('are over after a while, whether or not they came back', () => {
    const later = Date.now() + RESTART_MS
    expect(restarting(later)).toEqual({})
  })
})
