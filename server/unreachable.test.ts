// @vitest-environment node
import http from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { lookup } from 'node:dns/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useEnv } from './config.ts'
import { createHermes } from './hermes.ts'
import { asksUmbrelLogin, UMBREL_LOGIN, UNREACHABLE, whyUnreachable } from './unreachable.ts'

vi.mock('node:dns/promises', () => ({ lookup: vi.fn() }))

afterEach(() => {
  vi.mocked(lookup).mockReset()
  vi.unstubAllGlobals()
  useEnv(process.env)
})

/** What Node's fetch really says of an address, as what's read out of it is Node's own. */
const failure = (url: string) => fetch(url).then(() => expect.fail(`${url} answered`), (error: unknown) => error)
/** Never registered to anyone, on any network (RFC 6761). */
const NAME = 'studio.invalid'

describe('an address nothing answered at', () => {
  it('names a name that can’t be looked up, with an IP address to try on Hermes’s own port', async () => {
    const lost = await failure(`http://${NAME}:9119`)
    expect(await whyUnreachable(lost, `http://${NAME}:9119`)).toEqual({
      nameNotFound: true,
      error: 'Murmur couldn’t find “studio.invalid”. Check the spelling, or try its IP address, like http://192.168.1.20:9119.',
    })
    expect((await whyUnreachable(lost, `http://${NAME}:18790/hermes`)).error).toContain('like http://192.168.1.20:18790/hermes.')
  })

  it.each([`https://${NAME}`, `https://${NAME}:9119`, `http://${NAME}`])('never offers one where only the name does: %s', async (url) => {
    expect(await whyUnreachable(await failure(url), url)).toEqual({
      nameNotFound: true,
      error: 'Murmur couldn’t find “studio.invalid”. Check the spelling, and that the name works on the computer running Murmur.',
    })
  })

  it('has Hermes checked on when it was found but turned away', async () => {
    const closed = createServer()
    await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done))
    const url = `http://127.0.0.1:${(closed.address() as AddressInfo).port}`
    await new Promise((done) => closed.close(done))
    expect(await whyUnreachable(await failure(url), url)).toEqual({ error: UNREACHABLE })
    expect(lookup).not.toHaveBeenCalled()
  })

  it('never shows a container’s name: Docker knows it only while Hermes runs', async () => {
    const lost = await failure(`http://${NAME}:9119`)
    expect(await whyUnreachable(lost, 'http://hermes-agent_web_1:9120')).toEqual({ error: UNREACHABLE })
    useEnv({ MURMUR_BUILTIN_HERMES_URL: 'http://hermes:9119' })
    expect(await whyUnreachable(lost, 'http://hermes:9119')).toEqual({ error: UNREACHABLE })
  })
})

describe('an address that ran out of time', () => {
  const late = new DOMException('The operation was aborted due to timeout', 'TimeoutError')
  const slow = Object.assign(new TypeError('fetch failed'), { cause: { code: 'UND_ERR_CONNECT_TIMEOUT' } })

  it.each([late, slow])('is down when its name is known', async (error) => {
    vi.mocked(lookup).mockResolvedValue({ address: '192.168.1.20', family: 4 })
    expect(await whyUnreachable(error, 'http://studio.local:9119')).toEqual({ error: UNREACHABLE })
    expect(await whyUnreachable(error, 'http://[fd00::1]:9119')).toEqual({ error: UNREACHABLE })
    expect(vi.mocked(lookup).mock.calls).toEqual([['studio.local'], ['fd00::1']])
  })

  it('is a name nobody answers for when that’s still so', async () => {
    vi.mocked(lookup).mockReturnValue(new Promise(() => {}) as never)
    expect(await whyUnreachable(late, 'http://studio.local:9119')).toMatchObject({ nameNotFound: true })
    vi.mocked(lookup).mockRejectedValue(new Error('getaddrinfo ENOTFOUND studio.local'))
    expect(await whyUnreachable(late, 'http://studio.local:9119')).toMatchObject({ nameNotFound: true })
  })
})

it('tells the app, until the name is known again', async () => {
  const hermes = createHermes({ id: 'studio', name: 'Studio', url: `http://${NAME}:9119`, source: 'saved', token: 'secret' })
  expect(await hermes.check()).toMatchObject({ status: 'unreachable', nameNotFound: true, error: expect.stringContaining(NAME) })
  vi.stubGlobal('fetch', async (url: string) => Response.json(url.endsWith('/api/status') ? { version: '1.1.1', auth_required: false } : { sessions: [] }))
  const back = await hermes.check()
  expect(back.status).toBe('connected')
  expect(back.nameNotFound).toBeUndefined()
})

describe('an Umbrel that asks for its login first', () => {
  const asked = 'http://umbrel.local:18790/api/sessions?limit=1'
  /** The answer to a request for `asked` that sends it on to `to`. */
  const sentOn = (to: string, status = 302) =>
    Object.defineProperty(new Response(null, { status, headers: { location: to } }), 'url', { value: asked })
  const login = (query: Record<string, string> = {}) =>
    new URLSearchParams({ origin: 'host', app: 'hermes-agent', path: '/api/sessions?limit=1', ...query })

  it('is known by where it sends every request: umbrelOS 2, and the ones before it', () => {
    expect(asksUmbrelLogin(sentOn(`http://umbrel.local:2000/app-auth?${login()}`))).toBe(true)
    expect(asksUmbrelLogin(sentOn(`https://umbrel.local:2000/app-auth?${login()}`))).toBe(true)
    expect(asksUmbrelLogin(sentOn(`http://umbrel.local:2000/?${login()}`))).toBe(true)
  })

  it.each([
    ['Hermes’s own sign-in', '/login?next=%2Fapi%2Fsessions'],
    ['another app’s port on the Umbrel', `http://umbrel.local:2000/app-auth?${login({ app: 'nextcloud' })}`],
    ['another login', `https://auth.example.com/app-auth?${login()}`],
    ['another page at that port', 'http://umbrel.local:2000/'],
    ['a login for something else', `http://umbrel.local:2000/app-auth?${login({ path: '/' })}`],
    ['its https address', 'https://umbrel.local:18790/api/sessions?limit=1'],
    ['nowhere', 'http://'],
  ])('is never made out of %s', (_, to) => {
    expect(asksUmbrelLogin(sentOn(to))).toBe(false)
  })

  it('keeps the sign-in, and is connected again once the login is off', async () => {
    let on = false
    const paths: string[] = []
    const umbrel = http.createServer((req, res) => {
      paths.push(req.url!)
      const json = (body: unknown) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
      if (on) return res.writeHead(302, { location: `http://umbrel.local:2000/app-auth?${login({ path: req.url! })}` }).end()
      if (req.url === '/api/status') return json({ version: '1.1.1', auth_required: true, auth_flows: ['native_pkce'] })
      if (req.url === '/api/auth/providers') return json({ providers: [{ name: 'umbrel', supports_password: false }] })
      if (req.url === '/auth/native/refresh') return json({ access_token: 'a2', refresh_token: 'r2', expires_at: Date.now() / 1000 + 3600 })
      json({ sessions: [] })
    })
    await new Promise<void>((done) => umbrel.listen(0, '127.0.0.1', done))
    const url = `http://127.0.0.1:${(umbrel.address() as AddressInfo).port}`
    const hermes = createHermes({ id: 'umbrel', name: 'Umbrel', url, source: 'saved', sso: { provider: 'umbrel', refresh: 'r1' } })
    try {
      expect((await hermes.check()).status).toBe('connected')
      on = true
      // (Hermes turned its access away meanwhile, so it's due a new one: the login answers that too.)
      hermes.reject((await hermes.restAuth()).credential)
      expect(await hermes.check()).toMatchObject({ status: 'unreachable', umbrelLogin: true, error: UMBREL_LOGIN, mode: 'sso' })
      await expect(hermes.socketAuth()).rejects.toMatchObject({ status: 'unreachable', message: UMBREL_LOGIN })
      expect(paths).toContain('/auth/native/refresh')
      on = false
      const back = await hermes.check()
      expect(back.status).toBe('connected')
      expect(back).not.toHaveProperty('umbrelLogin')
    } finally {
      umbrel.closeAllConnections()
      umbrel.close()
    }
  })
})
