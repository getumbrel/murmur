import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHermes, outdatedHermes, waysIn } from './hermes.ts'
import { UNREACHABLE } from './unreachable.ts'

// A Hermes started with just `hermes dashboard`: until its gateway first runs
// there's no session store, and browsing sessions answers 503 saying so
// (hermes_cli/web_server_sessions.py).

const NO_STORE = "Session store is not initialized. Start this profile's gateway to initialize it."

/**
 * `exit`: how Hermes's own `hermes gateway start` ends (0 also when Docker turns it away).
 * `image`: it runs in one of Hermes's containers, and says so.
 */
function dashboardOnly({ starts, exit = 0, image = false }: { starts: boolean; exit?: number; image?: boolean }) {
  const state = { store: false, starts: 0 }
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/status') return json(200, { version: '1.0.0', auth_required: false, can_update_hermes: !image })
    if ((init.headers as Record<string, string>)['x-hermes-session-token'] !== 'secret') return json(401, { detail: 'Unauthorized' })
    if (url.pathname === '/api/gateway/start' && init.method === 'POST') {
      state.starts++
      // Hermes answers at once and the gateway opens the store a moment later, if it can start at all.
      if (starts) setTimeout(() => (state.store = true), 3000)
      return json(200, { ok: true, pid: 42, name: 'gateway-start' })
    }
    if (url.pathname === '/api/actions/gateway-start/status')
      return json(200, { name: 'gateway-start', running: false, exit_code: state.starts ? exit : null })
    if (url.pathname === '/api/sessions') return state.store ? json(200, { sessions: [] }) : json(503, { detail: NO_STORE })
    return json(404, { detail: 'Not Found' })
  })
  return { state, fetch }
}

let n = 0
const target = () => ({ id: 'mac', name: 'Mac', url: `http://studio${++n}.local:9119`, source: 'saved' as const, token: 'secret' })

beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('the oldest supported Hermes', () => {
  it.each([
    ['0.23.6', true],
    ['v0.23.6', true],
    ['1.0.0', false],
    ['1.0.10+canary', false],
    ['1.1.0', false],
    // A calendar tag.
    ['v2026.9.21', true],
  ] as const)('checks %s', (version, outdated) => {
    expect(outdatedHermes(version)).toBe(outdated)
  })

  it('goes by the version even when the release date stays the same through an update', async () => {
    let version = '0.23.6'
    vi.stubGlobal('fetch', async (url: string) => {
      if (!version) throw new Error('Restarting')
      return Response.json(url.endsWith('/api/status')
        ? { version, release_date: '2026.9.24', auth_required: false, can_update_hermes: false }
        : { sessions: [] })
    })
    const hermes = createHermes(target())
    const old = { hermesVersion: '0.23.6', outdated: true, minVersion: '1.0.0', fromImage: true }
    expect(await hermes.check()).toMatchObject(old)
    version = ''
    expect(await hermes.check()).toMatchObject({ ...old, status: 'unreachable' })
    for (version of ['1.0.0', '1.0.1']) {
      const updated = await hermes.check()
      expect(updated).toMatchObject({ status: 'connected', hermesVersion: version })
      expect(updated.outdated).toBeUndefined()
      expect(updated.minVersion).toBeUndefined()
    }
  })
})

describe('a Hermes running without its gateway', () => {
  it('has its gateway started, then connects', async () => {
    const fake = dashboardOnly({ starts: true })
    vi.stubGlobal('fetch', fake.fetch)
    const checking = createHermes(target()).check()
    await vi.advanceTimersByTimeAsync(5000)
    expect(await checking).toMatchObject({ status: 'connected', hermesVersion: '1.0.0' })
    expect(fake.state.starts).toBe(1)
  })

  it('says how to start it when it won’t, and doesn’t ask again on every check', async () => {
    const fake = dashboardOnly({ starts: false })
    vi.stubGlobal('fetch', fake.fetch)
    const mac = target()
    const checking = createHermes(mac).check()
    await vi.advanceTimersByTimeAsync(25_000)
    expect(await checking).toMatchObject({ status: 'unreachable', error: expect.stringContaining('hermes gateway start') })

    // Checked again, even by a connection test with a Hermes of its own: told at once.
    expect(await createHermes(mac).check()).toMatchObject({ status: 'unreachable', error: expect.stringContaining('hermes gateway start') })
    expect(fake.state.starts).toBe(1)
  })

  it('gives up as soon as Hermes can’t start it either', async () => {
    const fake = dashboardOnly({ starts: false, exit: 1 })
    vi.stubGlobal('fetch', fake.fetch)
    const checking = createHermes(target()).check()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await checking).toMatchObject({ status: 'unreachable', error: expect.stringContaining('on that computer with “hermes gateway start”') })
  })

  it('says to start it in the container when Hermes runs in one', async () => {
    const fake = dashboardOnly({ starts: false, exit: 1, image: true })
    vi.stubGlobal('fetch', fake.fetch)
    const checking = createHermes(target()).check()
    await vi.advanceTimersByTimeAsync(2000)
    expect(await checking).toMatchObject({ status: 'unreachable', fromImage: true, error: expect.stringContaining('in Hermes’s container with “hermes gateway start”') })
  })
})

describe('a Hermes behind single sign-on', () => {
  /** `ways`: the providers it offers. `rotates`: each refresh hands out a new refresh token. */
  function gated({ ways = ['sso'], rotates = true }: { ways?: ('password' | 'sso')[]; rotates?: boolean } = {}) {
    const state = { refresh: new Set(['rt-1']), access: new Set<string>(), refreshes: 0, n: 1 }
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
    const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input))
      if (url.pathname === '/api/status')
        return json(200, { version: '1.0.0', auth_required: true, auth_flows: ['cookie', 'native_pkce'] })
      if (url.pathname === '/api/auth/providers')
        return json(200, {
          providers: [
            ...(ways.includes('password') ? [{ name: 'basic', supports_password: true }] : []),
            ...(ways.includes('sso') ? [{ name: 'self-hosted', supports_password: false }] : []),
          ],
        })
      if (url.pathname === '/auth/native/refresh') {
        const { refresh_token, provider } = JSON.parse(String(init.body))
        if (provider !== 'self-hosted' || !state.refresh.has(refresh_token)) return json(401, { error: 'session_expired' })
        state.refreshes++
        const access = `at-${++state.n}`
        state.access.add(access)
        if (!rotates) return json(200, { access_token: access, refresh_token, expires_at: Date.now() / 1000 + 300 })
        state.refresh.delete(refresh_token)
        const next = `rt-${state.n}`
        state.refresh.add(next)
        return json(200, { access_token: access, refresh_token: next, expires_at: Date.now() / 1000 + 300 })
      }
      const bearer = String((init.headers as Record<string, string>)?.authorization ?? '').replace(/^Bearer /, '')
      if (!state.access.has(bearer)) return json(401, { detail: 'Unauthorized' })
      if (url.pathname === '/api/sessions') return json(200, { sessions: [] })
      return json(404, { detail: 'Not Found' })
    })
    return { state, fetch }
  }
  const sso = (refresh = 'rt-1') => ({ ...target(), token: undefined, sso: { provider: 'self-hosted', refresh } })

  it('renews its sign-in, and keeps each new refresh token', async () => {
    const fake = gated()
    vi.stubGlobal('fetch', fake.fetch)
    const hermes = createHermes(sso())
    const kept: unknown[] = []
    hermes.keepSignIn((s) => kept.push(s))
    expect(await hermes.check()).toMatchObject({ status: 'connected', mode: 'sso', signIns: ['sso'] })
    expect(kept).toEqual([{ provider: 'self-hosted', refresh: 'rt-2' }])
    expect(hermes.sso()).toEqual({ provider: 'self-hosted', refresh: 'rt-2' })

    // Signed in for five minutes: past that, renewed again.
    await vi.advanceTimersByTimeAsync(300_000)
    expect((await hermes.restAuth()).headers.authorization).toBe('Bearer at-3')
    expect(kept).toEqual([
      { provider: 'self-hosted', refresh: 'rt-2' },
      { provider: 'self-hosted', refresh: 'rt-3' },
    ])
  })

  it('writes nothing down when the refresh token stays the same', async () => {
    const fake = gated({ rotates: false })
    vi.stubGlobal('fetch', fake.fetch)
    const hermes = createHermes(sso())
    const kept: unknown[] = []
    hermes.keepSignIn((s) => kept.push(s))
    expect(await hermes.check()).toMatchObject({ status: 'connected' })
    expect(kept).toEqual([])
  })

  it('starts from a fresh sign-in’s access token, without renewing it', async () => {
    const fake = gated()
    fake.state.access.add('fresh')
    vi.stubGlobal('fetch', fake.fetch)
    const hermes = createHermes({ ...sso(), sso: { provider: 'self-hosted', refresh: 'rt-1', access: 'fresh', expiresAt: Date.now() + 300_000 } })
    expect(await hermes.check()).toMatchObject({ status: 'connected', mode: 'sso' })
    expect(fake.state.refreshes).toBe(0)
  })

  it('asks for a new sign-in once its sign-in has ended', async () => {
    const fake = gated()
    vi.stubGlobal('fetch', fake.fetch)
    expect(await createHermes(sso('revoked')).check()).toMatchObject({
      status: 'needs-login',
      mode: 'sso',
      error: 'Your sign-in to this Hermes has ended. Sign in again.',
    })
  })

  it('says it signs in with single sign-on, to a Hermes that only does', async () => {
    vi.stubGlobal('fetch', gated().fetch)
    const { token: _, ...plain } = target()
    expect(await createHermes(plain).check()).toMatchObject({
      status: 'needs-login',
      mode: 'sso',
      signIns: ['sso'],
      error: 'This Hermes signs in with single sign-on.',
    })
  })

  it('offers both, password first, when Hermes takes either', async () => {
    vi.stubGlobal('fetch', gated({ ways: ['password', 'sso'] }).fetch)
    const { token: _, ...plain } = target()
    expect(await createHermes(plain).check()).toMatchObject({
      status: 'needs-login',
      mode: 'password',
      signIns: ['password', 'sso'],
    })
  })
})

describe('a Hermes with a password', () => {
  /**
   * Its sign-in as Hermes keeps it (hermes_cli/dashboard_auth, hermes_cli/webapp_sign_in.py), on
   * its Webapp: a password sent alone is a browser's sign-in, whose tokens work only as that
   * browser's cookies. Begun as an app's, it ends in a code for tokens that work on their own.
   */
  function withPassword({ publicUrl = '' } = {}) {
    const state = { password: 'right', frozen: false, begun: new Map<string, string>(), codes: new Map<string, string>(), access: new Set<string>(), refresh: new Set<string>(), asks: 0, n: 0 }
    const json = (status: number, body: unknown, cookies: string[] = []) =>
      new Response(JSON.stringify(body), { status, headers: [['content-type', 'application/json'], ...cookies.map((c): [string, string] => ['set-cookie', c])] })
    const tokens = () => {
      const n = ++state.n
      state.access.add(`at-${n}`)
      state.refresh.add(`rt-${n}`)
      return json(200, { access_token: `at-${n}`, refresh_token: `rt-${n}`, expires_at: Date.now() / 1000 + 43_200, provider: 'basic' })
    }
    const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
      const url = new URL(String(input))
      const headers = new Headers(init.headers)
      const body = init.body ? JSON.parse(String(init.body)) : {}
      switch (url.pathname) {
        case '/api/status':
          return json(200, { version: '1.1.1', auth_required: true, auth_flows: ['cookie', 'native_pkce'] })
        case '/api/auth/providers':
          return json(200, { providers: [{ name: 'basic', supports_password: true }] })
        case '/auth/native/authorize': {
          // A browser goes on to the public address first.
          if (publicUrl && !url.searchParams.get('public_host_hop'))
            return new Response(null, { status: 302, headers: { location: `${publicUrl}${url.pathname}${url.search}&public_host_hop=1` } })
          if (state.begun.size >= 8) return json(503, { detail: 'too many pending native authorizations from this address' })
          const id = `begun-${++state.n}`
          state.begun.set(id, url.searchParams.get('code_challenge')!)
          return new Response(null, { status: 302, headers: { location: '/login', 'set-cookie': `hermes_session_pkce_b7dd404ef0fcd08f=${id}; HttpOnly; Max-Age=600; Path=/; SameSite=lax` } })
        }
        case '/auth/password-login': {
          // It never answers, until the request is given up on.
          if (state.frozen) throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
          state.asks++
          if (body.password !== state.password) return json(401, { detail: 'Invalid credentials' })
          const id = headers.get('cookie')?.match(/^hermes_session_pkce_b7dd404ef0fcd08f=([^;]+)$/)?.[1]
          if (!id) return json(200, { ok: true, next: '/' }, ['hermes_session_at_b7dd404ef0fcd08f=browsers-only; HttpOnly; Max-Age=43200; Path=/; SameSite=lax'])
          const challenge = state.begun.get(id)
          if (!challenge) return json(400, { detail: 'Native login expired or unknown; restart sign-in.' })
          state.begun.delete(id)
          state.codes.set(`code-${id}`, challenge)
          return json(200, { ok: true, next: `http://127.0.0.1/?code=code-${id}&state=` })
        }
        case '/auth/native/token': {
          const challenge = state.codes.get(body.code)
          state.codes.delete(body.code)
          return challenge && challenge === createHash('sha256').update(body.code_verifier).digest('base64url') ? tokens() : json(400, { detail: 'Invalid or expired authorization code.' })
        }
        case '/auth/native/refresh':
          return state.refresh.delete(body.refresh_token) ? tokens() : json(401, { error: 'session_expired' })
      }
      if (!state.access.has(headers.get('authorization')?.replace(/^Bearer /, '') ?? '')) return json(401, { error: 'session_expired' })
      return url.pathname === '/api/sessions' ? json(200, { sessions: [] }) : json(404, { detail: 'Not Found' })
    })
    /** Hermes restarting: what's begun and who's signed in are forgotten. */
    const restart = () => [state.begun, state.codes, state.access, state.refresh].forEach((kept) => kept.clear())
    return { state, fetch, restart }
  }
  const me = (password = 'right', to = target()) => ({ ...to, token: undefined, credentials: { username: 'me', password } })
  const connected = { status: 'connected', mode: 'password', signIns: ['password'] }
  const wrong = { status: 'bad-login', error: 'That username or password didn’t work.' }

  it('signs in as an app does, and stays signed in', async () => {
    const fake = withPassword()
    vi.stubGlobal('fetch', fake.fetch)
    const hermes = createHermes(me())
    expect(await hermes.check()).toMatchObject(connected)
    expect((await hermes.restAuth()).headers).toEqual({ authorization: 'Bearer at-2' })

    // Renewed half a day later, with no password.
    await vi.advanceTimersByTimeAsync(43_200_000)
    expect(await hermes.check()).toMatchObject(connected)
    expect(fake.state.asks).toBe(1)
  })

  it('signs in at the address it was given when Hermes has a public one', async () => {
    const fake = withPassword({ publicUrl: 'https://hermes.example.com' })
    vi.stubGlobal('fetch', fake.fetch)
    const to = target()
    expect(await createHermes(me('right', to)).check()).toMatchObject(connected)
    for (const [asked] of fake.fetch.mock.calls) expect(String(asked)).toContain(to.url)
  })

  it('takes the right password after any number of wrong ones', async () => {
    const fake = withPassword()
    vi.stubGlobal('fetch', fake.fetch)
    const to = target()
    // Each try from the form is a Hermes of its own. Hermes lets an address begin eight sign-ins in ten minutes.
    for (let i = 0; i < 12; i++) expect(await createHermes(me(`guess ${i}`, to)).check()).toMatchObject(wrong)
    expect(fake.state.begun.size).toBe(1)
    expect(await createHermes(me('right', to)).check()).toMatchObject(connected)
    expect(fake.state.begun.size).toBe(0)
  })

  it('signs in once Hermes answers again, however often it hasn’t', async () => {
    const fake = withPassword()
    vi.stubGlobal('fetch', fake.fetch)
    const to = { ...target(), url: 'http://192.0.2.7:9119' }
    fake.state.frozen = true
    for (let i = 0; i < 12; i++) expect(await createHermes(me('right', to)).check()).toMatchObject({ status: 'unreachable', error: UNREACHABLE })
    // The one it began the first time is still good, and stays the only one.
    expect(fake.state.begun.size).toBe(1)
    fake.state.frozen = false
    expect(await createHermes(me('right', to)).check()).toMatchObject(connected)
    expect(fake.state.begun.size).toBe(0)
  })

  it('begins again when Hermes has forgotten the sign-in a wrong password left open', async () => {
    const fake = withPassword()
    vi.stubGlobal('fetch', fake.fetch)
    const to = target()
    expect(await createHermes(me('wrong', to)).check()).toMatchObject(wrong)
    fake.restart()
    expect(await createHermes(me('right', to)).check()).toMatchObject(connected)
  })

  it('signs in again by itself after Hermes restarts', async () => {
    const fake = withPassword()
    vi.stubGlobal('fetch', fake.fetch)
    const hermes = createHermes(me())
    await hermes.check()
    fake.restart()
    expect(await hermes.check()).toMatchObject(connected)
    // Until its password changes.
    fake.restart()
    fake.state.password = 'new'
    expect(await hermes.check()).toMatchObject(wrong)
  })
})

describe('an answer from in front of Hermes', () => {
  /** What's at an address when asked how Hermes is. */
  const asked = async (url: string, answer: () => Response) => {
    vi.stubGlobal('fetch', vi.fn(async () => answer()))
    const { status, error } = await createHermes({ ...target(), url }).check()
    return { status, error }
  }
  const sentOn = (location: string) => () => new Response(null, { status: 301, headers: { location } })
  const NOT_HERMES = { status: 'unreachable', error: 'That doesn’t look like a Hermes dashboard.' }

  it('is a Hermes that’s down, or still starting', async () => {
    for (const status of [502, 503, 504])
      expect(await asked('https://hermes.example.com', () => new Response('<h1>Bad gateway</h1>', { status }))).toEqual({ status: 'unreachable', error: UNREACHABLE })
  })

  it('says to use https where that’s all it takes', async () => {
    const better = (to: string) => ({ status: 'unreachable', error: `Couldn’t reach Hermes there. Try ${to} instead.` })
    expect(await asked('http://hermes.example.com', sentOn('https://hermes.example.com/api/status'))).toEqual(better('https://hermes.example.com'))
    expect(await asked('http://example.com/hermes', sentOn('https://example.com/hermes/api/status'))).toEqual(better('https://example.com/hermes'))
    // Never to somewhere else.
    for (const to of ['https://evil.example/api/status', 'https://hermes.example.com/login', '/api/status', 'https://'])
      expect(await asked('http://hermes.example.com', sentOn(to))).toEqual(NOT_HERMES)
  })
})

describe('the ways into a Hermes behind a sign-in', () => {
  const basic = { name: 'basic', supports_password: true }
  const oidc = { name: 'self-hosted', supports_password: false }
  it('read from its providers', () => {
    expect(waysIn({ providers: [basic] }, true)).toEqual(['password'])
    expect(waysIn({ providers: [oidc] }, true)).toEqual(['sso'])
    expect(waysIn({ providers: [basic, oidc] }, true)).toEqual(['password', 'sso'])
  })

  it('leave out single sign-on it can’t hand to an app, and fall back to a password when it can’t say', () => {
    expect(waysIn({ providers: [oidc] }, false)).toEqual([])
    expect(waysIn(null, true)).toEqual(['password'])
    expect(waysIn({ detail: 'Not Found' }, true)).toEqual(['password'])
  })
})
