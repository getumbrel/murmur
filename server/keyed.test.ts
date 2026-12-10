import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { startServer, type RunningServer } from './app.ts'

// The Hermes Agent app on umbrelOS, from its Webapp on: its face signs a browser
// in through umbrelOS, and lets Murmur in with a key both apps' packages give
// them (MURMUR_HERMES_KEY, for MURMUR_HERMES_KEY_URL). Its old dashboard stays
// a while, for Murmur 0.19 and older, as the same Hermes at another port.
// The key goes to that one address only, and is never written down, logged
// or answered to the app.

const KEY = 'k3y-only-for-the-webapp-5b1d0c2e9f'
const INSTALL = 'install-of-the-hermes-agent-app'

type Fake = { server: http.Server; url: string; heard: string[] }

const json = (res: http.ServerResponse, status: number, body: unknown) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))

/** A Hermes at one port: `key` when it needs one, else it hands out `page` in its page as the dashboard does. */
function fakeHermes({ key, page, install }: { key?: string; page?: string; install: string }): Fake {
  const heard: string[] = []
  const server = http.createServer((req, res) => {
    // Everything a request carried that could hold a key, kept to check where the key went.
    heard.push(`${req.url} ${JSON.stringify(req.headers)}`)
    const path = new URL(req.url ?? '', 'http://x').pathname
    // A Webapp names its install only to those it lets in.
    const known = !key || req.headers['x-hermes-session-token'] === key
    if (path === '/api/status') return json(res, 200, { version: '1.0.0', auth_required: !!key, ...(known && { install_id: install }) })
    if (path === '/' && page) return res.writeHead(200).end(`<script>window.__HERMES_SESSION_TOKEN__="${page}";</script>`)
    if (path === '/api/auth/providers') return json(res, 200, { providers: [{ name: 'umbrel', supports_password: false }] })
    const given = req.headers['x-hermes-session-token']
    if (given !== (key ?? page)) return json(res, 401, { detail: 'Unauthorized' })
    if (path === '/api/sessions') return json(res, 200, { sessions: [] })
    if (path === '/api/profiles') return json(res, 200, { profiles: [{ name: 'default', is_default: true }] })
    if (path === '/api/profiles/sessions') return json(res, 200, { sessions: [], total: 3 })
    json(res, 404, {})
  })
  return { server, url: '', heard }
}

const listen = async (fake: Fake) => {
  await new Promise<void>((done) => fake.server.listen(0, '127.0.0.1', done))
  fake.url = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`
}

describe('the key for the Hermes Agent app', () => {
  const webapp = fakeHermes({ key: KEY, install: INSTALL })
  const dashboard = fakeHermes({ page: 'the-dashboards-own-page-key', install: INSTALL })
  const stranger = fakeHermes({ key: 'someone-elses', install: 'another-install' })
  /** An address where nothing answers: the Hermes Agent app before its Webapp. */
  let nothing = ''

  let dir = ''
  let murmur: RunningServer
  let logged: string[] = []
  const start = async (env: Record<string, string> = {}) =>
    (murmur = await startServer({
      port: 0,
      host: '127.0.0.1',
      dataDir: dir,
      env: { MURMUR_HERMES_KEY_URL: webapp.url, MURMUR_HERMES_KEY: KEY, ...env },
    }))
  const file = () => readFileSync(join(dir, 'murmur.json'), 'utf8')
  const saved = () => JSON.parse(file()).connections as { id: string; name: string; url: string }[]
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${murmur.url}${path}`, {
      method,
      headers: { 'content-type': 'application/json', origin: murmur.url },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
    const text = await res.text()
    expect(text).not.toContain(KEY)
    return { status: res.status, body: JSON.parse(text) }
  }
  /** Until `ready` holds, for up to two seconds. */
  const until = async (ready: () => boolean) => {
    for (let i = 0; i < 40 && !ready(); i++) await new Promise((done) => setTimeout(done, 50))
    expect(ready()).toBe(true)
  }

  beforeAll(async () => {
    await Promise.all([webapp, dashboard, stranger].map(listen))
    const closed = http.createServer()
    await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done))
    nothing = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`
    await new Promise((done) => closed.close(done))
  })
  afterAll(() => {
    for (const fake of [webapp, dashboard, stranger]) fake.server.close()
  })
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'murmur-keyed-'))
    for (const fake of [webapp, dashboard, stranger]) fake.heard.length = 0
    logged = []
    for (const level of ['log', 'warn', 'error', 'info'] as const)
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
  })
  afterEach(async () => {
    await murmur?.close()
    vi.restoreAllMocks()
    // Nothing Murmur logged, kept or sent anywhere else carries the key.
    expect(logged.join('\n')).not.toContain(KEY)
    expect(dashboard.heard.join('\n')).not.toContain(KEY)
    expect(stranger.heard.join('\n')).not.toContain(KEY)
    try {
      expect(file()).not.toContain(KEY)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    rmSync(dir, { recursive: true, force: true })
  })

  it('finds the app at its Webapp, once, and connects with the key', async () => {
    await start({ MURMUR_FIND_HERMES: `Hermes Agent=${webapp.url},Hermes Agent=${dashboard.url},Studio=${stranger.url}` })
    const { body: setup } = await call('GET', '/murmur/setup')
    // One Hermes at two addresses is offered once, at the first; a stranger is only asked how it signs in.
    expect(setup.found).toHaveLength(2)
    const [app, other] = setup.found
    expect(app).toMatchObject({ name: 'Hermes Agent', url: webapp.url, chats: 3 })
    expect(app.needsSignIn).toBeUndefined()
    expect(other).toMatchObject({ name: 'Studio', needsSignIn: true })

    const chosen = await call('POST', '/murmur/setup', { use: 'found', id: app.id })
    expect(chosen.body.connection).toMatchObject({ name: 'Hermes Agent', url: webapp.url, status: 'connected', mode: 'token' })
    expect(saved()).toEqual([{ id: 'main', name: 'Hermes Agent', url: webapp.url }])
    expect(webapp.heard.join('\n')).toContain(KEY)
  })

  it('moves a saved Hermes Agent app from its dashboard to its Webapp, as the same Hermes', async () => {
    writeFileSync(join(dir, 'murmur.json'), JSON.stringify({ setupSeen: true, connections: [{ id: 'main', name: 'Hermes Agent', url: dashboard.url }] }))
    await start()
    await until(() => saved()[0].url === webapp.url)
    expect(saved()).toEqual([{ id: 'main', name: 'Hermes Agent', url: webapp.url }])
    const { body } = await call('GET', '/murmur/connections')
    expect(body.connections).toEqual([expect.objectContaining({ id: 'main', url: webapp.url, status: 'connected', mode: 'token' })])
  })

  it('moves it too once the dashboard is gone, while the Webapp answers', async () => {
    // Saved at a port of the same host where nothing answers any more.
    writeFileSync(join(dir, 'murmur.json'), JSON.stringify({ setupSeen: true, connections: [{ id: 'main', name: 'Hermes Agent', url: nothing }] }))
    await start()
    await until(() => saved()[0].url === webapp.url)
  })

  it('stays at the dashboard while the app has no Webapp (an older Hermes Agent app)', async () => {
    writeFileSync(join(dir, 'murmur.json'), JSON.stringify({ setupSeen: true, connections: [{ id: 'main', name: 'Hermes Agent', url: dashboard.url }] }))
    await start({ MURMUR_HERMES_KEY_URL: nothing })
    await new Promise((done) => setTimeout(done, 300))
    expect(saved()[0].url).toBe(dashboard.url)
    const { body } = await call('GET', '/murmur/connections')
    expect(body.connections[0]).toMatchObject({ url: dashboard.url, status: 'connected', mode: 'token' })
  })

  it('leaves another Hermes on the same host where it is, and never sends it the key', async () => {
    writeFileSync(join(dir, 'murmur.json'), JSON.stringify({ setupSeen: true, connections: [{ id: 'main', name: 'Studio', url: stranger.url }] }))
    await start()
    await new Promise((done) => setTimeout(done, 300))
    expect(saved()[0].url).toBe(stranger.url)
    // Typed in by hand, too: asked how it signs in, nothing more.
    const typed = await call('POST', '/murmur/connection/test', { url: stranger.url })
    expect(typed.body).toMatchObject({ status: 'needs-login' })
  })
})
