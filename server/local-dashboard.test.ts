import { createHash, randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer } from './app.ts'
import { useEnv } from './config.ts'
import { createHermes } from './hermes.ts'
import { dashboardOwner } from './local-dashboard.ts'

// The files and identity reply a plain Hermes dashboard publishes (gateway/host_rendezvous.py).
let dir: string
let locks: string
let key: string
const mint = () => randomBytes(32).toString('base64url')
const fingerprint = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 16)
const identity = { protocolVersion: 1, role: 'serve', pid: process.pid, servesSpa: true, ok: true }
const dashboard = (url = 'http://localhost:9119', token?: string) =>
  createHermes({ id: 'local', name: 'Local', source: 'saved', url, token })

function publish(port = 9119, overrides = {}) {
  const record = {
    role: 'serve',
    protocolVersion: 1,
    host: '127.0.0.1',
    port,
    pid: process.pid,
    createTime: Date.now() / 1000 - process.uptime(),
    tokenFingerprint: fingerprint(key),
    ...overrides,
  }
  writeFileSync(join(locks, 'host-serve.json'), JSON.stringify(record), { mode: 0o600 })
  writeFileSync(join(locks, 'host-serve.token'), key, { mode: 0o600 })
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-dashboard-'))
  locks = join(dir, 'hermes', 'gateway-locks')
  mkdirSync(locks, { recursive: true, mode: 0o700 })
  key = mint()
  publish()
  useEnv({ DATA_DIR: dir, XDG_STATE_HOME: dir })
})

afterEach(() => {
  vi.unstubAllGlobals()
  useEnv(process.env)
  rmSync(dir, { recursive: true, force: true })
})

function backend({ owner = identity, gated = false, page = '', initialized = true } = {}) {
  const seen: { url: string; token: string | null }[] = []
  const fetch = vi.fn(async (input: string | URL, init: RequestInit = {}) => {
    const token = new Headers(init.headers).get('x-hermes-session-token')
    const url = new URL(input)
    seen.push({ url: url.href, token })
    if (url.pathname === '/api/status') return Response.json({ version: '1.0.2', auth_required: gated })
    if (url.pathname === '/api/auth/providers') return Response.json({ providers: [{ supports_password: true }] })
    if (url.pathname === '/') return new Response(page || '<script>window.__HERMES_AUTH_REQUIRED__=false;</script>')
    if (url.pathname === '/api/host/identity') {
      expect(init.redirect).toBe('error')
      return Response.json(owner)
    }
    if (token !== key) return Response.json({}, { status: 401 })
    if (url.pathname === '/api/gateway/start' && init.method === 'POST') initialized = true
    if (url.pathname === '/api/sessions' && !initialized)
      return Response.json(
        { detail: 'Session store is not initialized. Start this profile’s gateway to initialize it.' },
        { status: 503 },
      )
    return Response.json({})
  })
  vi.stubGlobal('fetch', fetch)
  return seen
}

describe('a private local dashboard', () => {
  it('uses the same private key to start a fresh profile’s gateway and check its session store', async () => {
    const seen = backend({ initialized: false })
    expect(await dashboard().check()).toMatchObject({ status: 'connected' })
    expect(seen.filter((r) => r.token === key).map((r) => new URL(r.url).pathname)).toEqual([
      '/api/host/identity',
      '/api/sessions',
      '/api/gateway/start',
      '/api/sessions',
    ])
  })

  it('shares one owner check across REST and sockets, pins localhost and follows a restart even on a socket-only reconnect', async () => {
    const seen = backend()
    const h = dashboard()
    const [auth, socket] = await Promise.all([h.restAuth(), h.socketUrl()])
    expect(auth.headers['x-hermes-session-token']).toBe(key)
    expect(socket.hostname).toBe('127.0.0.1')
    expect(socket.searchParams.get('token')).toBe(key)
    expect(await h.check()).toMatchObject({ status: 'connected', mode: 'token', url: 'http://localhost:9119' })
    expect(seen.filter((r) => r.url.endsWith('/identity'))).toHaveLength(1)
    expect(seen.some((r) => new URL(r.url).pathname === '/')).toBe(false)
    expect(seen.filter((r) => r.token).every((r) => r.url.startsWith('http://127.0.0.1:9119/'))).toBe(true)
    key = mint()
    publish()
    expect((await h.socketUrl()).searchParams.get('token')).toBe(key)
    h.reject(auth.credential) // A late rejection of the old token cannot forget the new one.
    expect((await h.restAuth()).credential).toBe(key)
    expect(seen.filter((r) => r.url.endsWith('/identity'))).toHaveLength(2)
    publish(9120)
    await expect(h.socketAuth()).rejects.toMatchObject({ status: 'needs-login' })
  })

  it('never tries a local key on a different origin, loopback address, reverse proxy or Docker host', async () => {
    const seen = backend()
    for (const url of [
      'http://localhost:9120',
      'http://localhost:9119/path',
      'https://localhost:9119',
      'http://[::1]:9119',
      'http://127.0.0.2:9119',
      'http://127.example.com:9119',
      'http://localhost.example.com:9119',
      'http://host.docker.internal:9119',
    ]) {
      expect(await dashboardOwner(new URL(url))).toBeUndefined()
    }
    expect(seen).toEqual([])
  })

  it('keeps an IPv6 dashboard on its recorded address', async () => {
    publish(9119, { host: '::1' })
    const seen = backend()
    const h = dashboard('http://[::1]:9119')
    expect(await h.check()).toMatchObject({ status: 'connected' })
    expect((await h.socketUrl()).hostname).toBe('[::1]')
    expect(seen.every((r) => r.url.startsWith('http://[::1]:9119/'))).toBe(true)
  })

  it('rejects mismatched, absent and corrupt records before sending anything', async () => {
    const seen = backend()
    const url = new URL('http://127.0.0.1:9119')
    for (const change of [
      { pid: -1 },
      { pid: 2147483647 },
      { createTime: 1 },
      { role: 'desktop-serve' },
      { protocolVersion: 2 },
      { host: '0.0.0.0' },
      { host: 'remote' },
      { tokenFingerprint: fingerprint(mint()) },
    ]) {
      publish(9119, change)
      expect(await dashboardOwner(url)).toBeUndefined()
    }
    writeFileSync(join(locks, 'host-serve.json'), '{')
    expect(await dashboardOwner(url)).toBeUndefined()
    rmSync(join(locks, 'host-serve.json'))
    expect(await dashboardOwner(url)).toBeUndefined()
    expect(seen).toEqual([])
  })

  it.skipIf(process.platform === 'win32')('ignores a shared directory, readable key or symlink', async () => {
    const seen = backend()
    const url = new URL('http://localhost:9119')
    const file = join(locks, 'host-serve.token')
    chmodSync(locks, 0o755)
    expect(await dashboardOwner(url)).toBeUndefined()
    chmodSync(locks, 0o700)
    chmodSync(file, 0o644)
    expect(await dashboardOwner(url)).toBeUndefined()
    rmSync(file)
    writeFileSync(join(dir, 'other'), key, { mode: 0o600 })
    symlinkSync(join(dir, 'other'), file)
    expect(await dashboardOwner(url)).toBeUndefined()
    expect(seen).toEqual([])
  })

  it('refuses a different process or headless serve before any session requests', async () => {
    for (const change of [
      { pid: process.pid + 1 },
      { servesSpa: false },
      { role: 'gateway' },
      { protocolVersion: 2 },
    ]) {
      const seen = backend({ owner: { ...identity, ...change } })
      expect(await dashboard().check()).toMatchObject({
        status: 'needs-login',
        error: expect.stringContaining('same user'),
      })
      expect(seen.map((r) => new URL(r.url).pathname)).not.toContain('/api/sessions')
    }
  })

  it('keeps configured credentials, sign-in gates and legacy dashboards independent of the host record', async () => {
    const given = mint()
    const seen = backend()
    expect((await dashboard(undefined, given).restAuth()).credential).toBe(given)
    expect(seen.map((r) => new URL(r.url).pathname)).toEqual(['/api/status'])
    const gated = backend({ gated: true })
    expect(await dashboard().check()).toMatchObject({ mode: 'password', status: 'needs-login' })
    expect(gated.some((r) => r.token)).toBe(false)
    rmSync(join(locks, 'host-serve.json'))
    const legacy = backend({ page: '<script>window.__HERMES_SESSION_TOKEN__="old";</script>' })
    expect((await dashboard().restAuth()).credential).toBe('old')
    expect(legacy.some((r) => r.token)).toBe(false)
  })
})

it.each(['standalone Node without a password', 'desktop'])(
  'finds, adds and proxies a dashboard on %s without returning or saving the key',
  async (runtime) => {
    const requireHeader = runtime === 'desktop' ? { name: 'x-private', value: 'test' } : undefined
    const server = http.createServer((req, res) => {
      const path = new URL(req.url!, 'http://x').pathname
      const json = (data: unknown) =>
        res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data))
      if (path === '/api/status') return json({ version: '1.0.2', auth_required: false })
      if (path === '/') return res.end('<html>Use the one-time link</html>')
      if (req.headers['x-hermes-session-token'] !== key) return res.writeHead(401).end()
      if (path === '/api/host/identity') return json(identity)
      if (path === '/api/profiles/sessions') return json({ total: 7 })
      if (path === '/api/sessions') return json({ sessions: [] })
      res.writeHead(404).end()
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const port = (server.address() as AddressInfo).port
    const url = `http://localhost:${port}`
    publish(port)
    const murmur = await startServer({
      host: '127.0.0.1',
      port: 0,
      dataDir: dir,
      requireHeader,
      env: { MURMUR_FIND_HERMES: url, HERMES_GATEWAY_LOCK_DIR: locks },
    })
    const request = async (path: string, data?: unknown) => {
      const res = await fetch(murmur.url + path, {
        headers: {
          ...(requireHeader && { [requireHeader.name]: requireHeader.value }),
          'content-type': 'application/json',
        },
        method: data ? 'POST' : 'GET',
        body: JSON.stringify(data),
      })
      const text = await res.text()
      expect(text).not.toContain(key)
      expect(res.status).toBe(200)
      return JSON.parse(text)
    }
    try {
      if (requireHeader) expect((await fetch(murmur.url + '/murmur/setup')).status).toBe(403)
      const { found } = await request('/murmur/setup?again=1')
      expect(found[0]).toMatchObject({ url, chats: 7 })
      expect(found[0].needsSignIn).toBeUndefined()
      const added = await request('/murmur/setup', { use: 'found', id: found[0].id })
      expect(added.connection).toMatchObject({ url, mode: 'token', status: 'connected' })
      expect(await request('/hermes/api/sessions')).toEqual({ sessions: [] })
      expect(readFileSync(join(dir, 'murmur.json'), 'utf8')).not.toContain(key)
    } finally {
      await murmur.close()
      server.close()
    }
  },
)
