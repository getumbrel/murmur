// One Hermes backend and how to get in. Three ways, detected from the public
// /api/status (the same probe Hermes Desktop uses for remote gateways):
//
//   token     A local dashboard publishes a private token for its OS user.
//             Earlier dashboards put it in their page. REST sends it as
//             X-Hermes-Session-Token; the socket as ?token=.
//             Or it is given: HERMES_TOKEN, or the key for its address
//             (MURMUR_HERMES_KEY), as the Hermes Agent app's Webapp needs.
//   password  The dashboard is gated (auth_required). Sign in with the password
//             through Hermes's native-app sign-in, keep the access token in
//             memory, rotate it at /auth/native/refresh, send it as a Bearer
//             token, and mint a single-use ?ticket= at /api/auth/ws-ticket for
//             every socket. (The password alone gets a browser's sign-in, which
//             Hermes's Webapp takes only as that browser's cookies.)
//   sso       Gated, and signed in to with single sign-on (an OIDC provider
//             such as Authentik or Keycloak) through the same native-app
//             sign-in (sso.ts). From there it's password mode without the
//             password: the refresh token is what's kept, and when it stops
//             working someone signs in again.
//
// Nothing here ever reaches the browser.

import { createHash, randomBytes } from 'node:crypto'
import { onlyLooks } from '../shared/messengers.ts'
import { olderThan } from '../shared/native-app.ts'
import { keyFor, type Sso, type Target } from './config.ts'
import { dashboardOwner, localDashboard, type DashboardOwner } from './local-dashboard.ts'
import { noteIfRestart } from './restarts.ts'
import { asksUmbrelLogin, UMBREL_LOGIN, UNREACHABLE, whyUnreachable } from './unreachable.ts'

export type Mode = 'token' | 'password' | 'sso' | 'unknown'
/** How a gated Hermes lets people in. */
export type SignIn = 'password' | 'sso'
export type Status = 'connected' | 'unreachable' | 'needs-login' | 'bad-login'

export type ConnectionInfo = {
  url: string
  managed: boolean
  source: Target['source']
  mode: Mode
  status: Status
  hermesVersion?: string
  /** Older than MIN_HERMES_VERSION: reachable, but missing what Murmur needs. */
  outdated?: boolean
  /** The version it needs to reach, when outdated. */
  minVersion?: string
  /** It runs from an image (Docker), so it's updated by pulling a newer one, not with `hermes update`. */
  fromImage?: boolean
  /** The saved username, so a form can show who Murmur signs in as. */
  username?: string
  /** What a gated Hermes accepts, once it's been asked. */
  signIns?: SignIn[]
  /** The name in its address couldn't be looked up here (unreachable.ts): nothing's known of Hermes itself. */
  nameNotFound?: true
  /** Its Umbrel asks for the Umbrel login first (unreachable.ts), so nothing gets to Hermes from here. */
  umbrelLogin?: true
  error?: string
}

/** The oldest Hermes Murmur works with. */
export const MIN_HERMES_VERSION = '1.0.0'

/** Calendar tags predate the switch to semver. Hermes still sends the old release_date alongside its version. */
export function outdatedHermes(version: string) {
  const number = version.replace(/^v/, '')
  return /^\d{4}\./.test(number) || olderThan(number, MIN_HERMES_VERSION)
}

/** What kept a request from ever getting to Hermes, for the app to say in its own words. */
type InTheWay = Pick<ConnectionInfo, 'nameNotFound' | 'umbrelLogin'>

export class ConnectError extends Error {
  status: Status
  inTheWay: InTheWay
  constructor(status: Status, message: string, inTheWay: InTheWay = {}) {
    super(message)
    this.status = status
    this.inTheWay = inTheWay
  }
}

const COPY = {
  notHermes: 'That doesn’t look like a Hermes dashboard.',
  needsLogin: 'This Hermes needs a username and password.',
  badLogin: 'That username or password didn’t work.',
  rateLimited: 'Too many sign-in attempts. Wait a minute, then try again.',
  unsupported: 'This Hermes signs in a way Murmur doesn’t support yet. Turn on its username and password sign-in.',
  needsSso: 'This Hermes signs in with single sign-on.',
  ssoEnded: 'Your sign-in to this Hermes has ended. Sign in again.',
  badToken: 'Hermes didn’t accept Murmur’s access key.',
  noToken: 'Hermes didn’t let Murmur in. If it runs on another computer, give it a username and password and sign in here.',
  privateDashboard: 'Run Murmur and “hermes dashboard” under the same user account on this computer, then try again.',
  noGateway: 'Hermes is running without its gateway, which Murmur needs. Start it on that computer with “hermes gateway start”, then try again.',
  noGatewayImage: 'Hermes is running without its gateway, which Murmur needs. Start it in Hermes’s container with “hermes gateway start”, then try again.',
}

/** How long a gateway Murmur started may take to open the session store. */
const GATEWAY_START_MS = 20_000
/** Asked to start at most this often, so a Hermes that can't isn't asked on every check. */
const GATEWAY_RETRY_MS = 5 * 60_000
/** When each Hermes was last asked, by address: a connection test makes a Hermes of its own each time. */
const gatewayAsked = new Map<string, number>()

const REFRESH_MARGIN_MS = 60_000
const FRESH_MS = 10_000

type Session = { access: string; refresh: string | null; expiresAt: number }
/** What Hermes answers a native-app sign-in or its renewal with. */
type Tokens = { access_token: string; refresh_token?: string | null; expires_at: number }

/** A native-app sign-in Hermes has begun, which it knows by the cookie it set. */
type Begun = { verifier: string; cookie: string }
/**
 * The ones a wrong password left open, by address, for the next try to finish (a connection test makes
 * a Hermes of its own each time): Hermes lets each address begin only eight in ten minutes.
 */
const leftOpen = new Map<string, Begun>()

const couldNotSignIn = (status: number) =>
  new ConnectError('unreachable', `Hermes couldn’t sign in right now (${status}). Try again in a moment.`)

export type Hermes = ReturnType<typeof createHermes>

/**
 * Whether to ask once more. Hermes hangs up after an error without saying so, and whatever went down that connection
 * next gets no answer. Reading again does no harm, but anything else may have been done all the same.
 */
const mayAskAgain = (error: unknown, path: string, { method = 'GET' }: RequestInit) =>
  (['GET', 'HEAD'].includes(method) || onlyLooks(path)) &&
  ['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE'].includes((error as { cause?: { code?: string } }).cause?.code ?? '')

// Bound a whole audio response as it arrives, including a chunked reply.
async function limitedText(res: Response, limit: number) {
  if (!res.body) return ''
  const parts: Uint8Array[] = []
  let bytes = 0
  for await (const part of res.body) {
    bytes += part.byteLength
    if (bytes > limit) return ''
    parts.push(part)
  }
  return Buffer.concat(parts).toString()
}

export function createHermes(target: Target) {
  const base = new URL(target.url)
  const prefix = base.pathname.replace(/\/+$/, '')
  const endpoint = (path: string) => `${base.origin}${prefix}${path}`

  let mode: Mode = 'unknown'
  let version: string | undefined
  let fromImage = false
  // A key Murmur was given for this Hermes: HERMES_TOKEN, or the one for its address.
  const given = target.token ?? keyFor(target.url)
  let pageToken: string | undefined
  let owner: DashboardOwner | undefined
  // A single sign-on starts from its refresh token, or straight from a fresh sign-in's access token.
  let session: Session | null = target.sso
    ? { access: target.sso.access ?? '', refresh: target.sso.refresh, expiresAt: target.sso.expiresAt ?? 0 }
    : null
  let provider = target.sso?.provider ?? 'basic'
  let signIns: SignIn[] | undefined
  /** Told whenever a single sign-on's refresh token changes, so the new one outlives a restart. */
  let keep: ((sso: Sso) => void) | undefined

  // Concurrent callers share one probe / sign-in / refresh. Hermes rotates
  // refresh tokens, so two parallel refreshes would be one too many.
  const flights = new Map<string, Promise<unknown>>()
  function once<T>(key: string, run: () => Promise<T>): Promise<T> {
    let flight = flights.get(key) as Promise<T> | undefined
    if (!flight) {
      flight = run().finally(() => flights.delete(key))
      flights.set(key, flight)
    }
    return flight
  }

  async function call(path: string, init: RequestInit = {}, timeout = 8000) {
    let res: Response
    try {
      const deadline = AbortSignal.timeout(timeout)
      const signal = init.signal ? AbortSignal.any([init.signal, deadline]) : deadline
      const ask = () => fetch(endpoint(path), { redirect: 'manual', ...init, signal })
      res = await ask().catch((error) => {
        if (mayAskAgain(error, path, init)) return ask()
        throw error
      })
    } catch (error) {
      const { error: words, ...inTheWay } = await whyUnreachable(error, target.url)
      throw new ConnectError('unreachable', words, inTheWay)
    }
    if (asksUmbrelLogin(res)) throw new ConnectError('unreachable', UMBREL_LOGIN, { umbrelLogin: true })
    return res
  }

  const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    call(path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

  // ── Detection ─────────────────────────────────────────────────────────────

  function detect(): Promise<Mode> {
    return once('detect', async () => {
      const res = await call('/api/status', {}, 5000)
      // Something in front of Hermes answered: that it's down (or still starting, as Hermes itself says too)…
      if (res.status >= 502 && res.status <= 504) throw new ConnectError('unreachable', UNREACHABLE)
      // …or that it's at the same address, with https.
      const to = res.headers.get('location') ?? ''
      if (base.protocol === 'http:' && /^https:.*\/api\/status$/.test(to) && URL.canParse(to) && new URL(to).hostname === base.hostname)
        throw new ConnectError('unreachable', `Couldn’t reach Hermes there. Try ${to.slice(0, -'/api/status'.length)} instead.`)
      const body = (await res.json().catch(() => null)) as { version?: unknown; auth_required?: unknown; auth_flows?: unknown; can_update_hermes?: unknown } | null
      if (!res.ok || !body || typeof body.version !== 'string' || typeof body.auth_required !== 'boolean') {
        throw new ConnectError('unreachable', COPY.notHermes)
      }
      version = body.version
      // Hermes says so when it's in a container, where `hermes update` can't apply.
      fromImage = body.can_update_hermes === false
      if (given || !body.auth_required) {
        signIns = undefined
        return (mode = 'token')
      }
      pageToken = owner = undefined
      signIns = await offered(Array.isArray(body.auth_flows) && body.auth_flows.includes('native_pkce'))
      mode = target.credentials ? 'password' : target.sso ? 'sso' : (signIns[0] ?? 'password')
      return mode
    })
  }

  /** A gated Hermes's ways in: a password, single sign-on (`native` when it can hand one to an app), or both. */
  async function offered(native: boolean): Promise<SignIn[]> {
    const res = await call('/api/auth/providers').catch(() => null)
    return waysIn(await res?.json().catch(() => null), native)
  }

  const ensureMode = async () => (mode === 'unknown' ? detect() : mode)

  // ── Token mode ────────────────────────────────────────────────────────────

  function sessionToken(): Promise<string> {
    return once('token', async () => {
      if (given) return given
      if (pageToken) return pageToken
      owner = await dashboardOwner(base, owner)
      if (owner) {
        base.hostname = owner.host
        return owner.token
      }
      // Older dashboards, including older Umbrel images, hand out a page token.
      const res = await call('/')
      const html = await res.text().catch(() => '')
      if (res.status === 302 || /__HERMES_AUTH_REQUIRED__\s*=\s*true/.test(html)) {
        mode = 'unknown' // It went gated since we last looked.
        throw new ConnectError('needs-login', COPY.noToken)
      }
      const found = html.match(/__HERMES_SESSION_TOKEN__\s*=\s*"([^"]+)"/)?.[1]
      if (res.ok && found) return (pageToken = found)
      throw new ConnectError('needs-login', localDashboard(base) ? COPY.privateDashboard : COPY.noToken)
    })
  }

  // ── Password mode ─────────────────────────────────────────────────────────

  async function pickProvider() {
    const res = await call('/api/auth/providers')
    const body = (await res.json().catch(() => null)) as { providers?: { name: string; supports_password?: boolean }[] } | null
    const providers = body?.providers ?? []
    const password = providers.find((p) => p.supports_password)
    if (providers.length && !password)
      throw new ConnectError('needs-login', signIns?.includes('sso') ? COPY.needsSso : COPY.unsupported)
    return password?.name ?? 'basic'
  }

  /** Begin a native-app sign-in, for the password to finish. */
  async function begin(): Promise<Begun> {
    const verifier = randomBytes(32).toString('base64url')
    const res = await call(authorizePath(verifier, { provider, redirect_uri: 'http://127.0.0.1/', public_host_hop: '1' }))
    const cookie = res.headers.getSetCookie().map((line) => line.split(';')[0]).join('; ')
    if (!cookie) throw couldNotSignIn(res.status)
    return { verifier, cookie }
  }

  function signIn(): Promise<void> {
    return once('auth', async () => {
      if (!target.credentials) {
        if (target.sso) throw new ConnectError('needs-login', COPY.ssoEnded)
        const ways = signIns ?? ['password']
        throw new ConnectError(
          'needs-login',
          ways.includes('password') ? COPY.needsLogin : ways.includes('sso') ? COPY.needsSso : COPY.unsupported,
        )
      }
      provider = await pickProvider()
      // Kept until Hermes has used it: an answer that never came may have left it open there too.
      let begun = leftOpen.get(target.url) ?? (await begin())
      leftOpen.set(target.url, begun)
      const ask = () => postJson('/auth/password-login', { provider, ...target.credentials }, { cookie: begun.cookie })
      let res = await ask()
      if (res.status === 400) {
        // Used, timed out, or Hermes has restarted since.
        leftOpen.set(target.url, (begun = await begin()))
        res = await ask()
      }
      if (res.ok) leftOpen.delete(target.url)
      if (res.status === 401) throw new ConnectError('bad-login', COPY.badLogin)
      if (res.status === 429) throw new ConnectError('bad-login', COPY.rateLimited)
      if (res.status === 404) throw new ConnectError('needs-login', COPY.unsupported)
      // It answers with where a browser would go next: back to the app, with a code for its tokens.
      const { next } = (await res.json().catch(() => ({}))) as { next?: string }
      const code = next && URL.canParse(next) ? new URL(next).searchParams.get('code') : null
      if (!code) throw couldNotSignIn(res.status)
      const traded = await postJson('/auth/native/token', { code, code_verifier: begun.verifier })
      if (!traded.ok) throw couldNotSignIn(traded.status)
      const tokens = (await traded.json()) as Tokens
      session = { access: tokens.access_token, refresh: tokens.refresh_token || null, expiresAt: tokens.expires_at * 1000 }
    })
  }

  function refresh(): Promise<void> {
    return once('auth', async () => {
      const rt = session?.refresh
      if (rt) {
        const res = await postJson('/auth/native/refresh', { refresh_token: rt, provider })
        if (res.ok) {
          const body = (await res.json()) as Tokens
          session = { access: body.access_token, refresh: body.refresh_token || rt, expiresAt: body.expires_at * 1000 }
          // Hermes may rotate it: a single sign-on has nothing else to come back with.
          if (target.sso && session.refresh !== rt) keep?.({ provider, refresh: session.refresh! })
          return
        }
        if (res.status !== 400 && res.status !== 401) throw couldNotSignIn(res.status)
      }
      // A single sign-on's refresh token stays saved: signing in again replaces it.
      session = null
    }).then(() => (session ? undefined : signIn()))
  }

  async function bearer(): Promise<string> {
    if (session && session.expiresAt - Date.now() > REFRESH_MARGIN_MS) return session.access
    await (session ? refresh() : signIn())
    return session!.access
  }

  // ── What the proxy uses ───────────────────────────────────────────────────

  /** Headers that authenticate a REST call, plus the credential they carry (for `reject`). */
  const gated = (m: Mode) => m === 'password' || m === 'sso'

  async function restAuth(): Promise<{ headers: Record<string, string>; credential: string }> {
    if (gated(await ensureMode())) {
      const access = await bearer()
      return { headers: { authorization: `Bearer ${access}` }, credential: access }
    }
    const value = await sessionToken()
    return { headers: { 'x-hermes-session-token': value }, credential: value }
  }

  /** The query parameter that admits one WebSocket upgrade. */
  async function socketAuth(): Promise<{ param: [string, string]; credential: string }> {
    if (gated(await ensureMode())) {
      for (let attempt = 0; ; attempt++) {
        const access = await bearer()
        const res = await postJson('/api/auth/ws-ticket', {}, { authorization: `Bearer ${access}` })
        if (res.ok) {
          const { ticket } = (await res.json()) as { ticket: string }
          return { param: ['ticket', ticket], credential: access }
        }
        if (attempt || (res.status !== 401 && res.status !== 403)) {
          throw new ConnectError('unreachable', `Hermes refused a connection (${res.status}).`)
        }
        reject(access)
      }
    }
    const value = await sessionToken()
    return { param: ['token', value], credential: value }
  }

  /** The socket's address, with what admits one upgrade on it (a single-use ticket, or the session token). */
  async function socketUrl(): Promise<URL> {
    const auth = await socketAuth()
    const url = new URL(endpoint('/api/ws'))
    url.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
    url.searchParams.set(...auth.param)
    return url
  }

  /** Hermes turned this credential away: forget it so the next call gets a fresh one. */
  function reject(credential: string) {
    if (session?.access === credential) session.expiresAt = 0
    if (pageToken === credential || owner?.token === credential) {
      pageToken = owner = undefined
      mode = 'unknown' // re-detect: the dashboard may have restarted gated
    }
  }

  // ── Health ────────────────────────────────────────────────────────────────

  let checked: { info: ConnectionInfo; at: number } | null = null

  /**
   * A Hermes started with just `hermes dashboard` has no session store until
   * its gateway (which also runs routines and messaging) first runs, and says
   * so with a 503. Umbrel's image always runs the gateway; elsewhere Murmur
   * starts it the way Hermes's own dashboard does, then waits for the store.
   * Where that doesn't bring it up, it says where to start it by hand.
   */
  async function startGateway(headers: Record<string, string>) {
    if (Date.now() - (gatewayAsked.get(target.url) ?? -Infinity) < GATEWAY_RETRY_MS) return false
    gatewayAsked.set(target.url, Date.now())
    const res = await postJson('/api/gateway/start', {}, headers).catch(() => null)
    if (!res?.ok) return false
    const deadline = Date.now() + GATEWAY_START_MS
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 1000))
      const probe = await call('/api/sessions?limit=1', { headers }).catch(() => null)
      if (probe?.ok) return true
      // Hermes's `hermes gateway start` gave up: no use waiting for it.
      const action = await call('/api/actions/gateway-start/status', { headers })
        .then((r) => (r.ok ? (r.json() as Promise<{ running?: boolean; exit_code?: number | null }>) : null))
        .catch(() => null)
      if (action?.running === false && action.exit_code) return false
    }
    return false
  }

  const gatewayOff = async (res: Response) =>
    res.status === 503 && /session store is not initialized/i.test(await res.text().catch(() => ''))

  async function check(): Promise<ConnectionInfo> {
    const info: ConnectionInfo = {
      url: target.url,
      managed: target.source === 'env' || target.source === 'builtin',
      source: target.source,
      mode,
      status: 'connected',
      username: target.credentials?.username,
    }
    try {
      await detect()
      info.mode = mode
      if (signIns) info.signIns = signIns
      for (let attempt = 0; ; attempt++) {
        const { headers, credential } = await restAuth()
        const res = await call('/api/sessions?limit=1', { headers })
        if (res.ok) break
        if (await gatewayOff(res)) {
          if (await startGateway(headers)) break
          throw new ConnectError('unreachable', fromImage ? COPY.noGatewayImage : COPY.noGateway)
        }
        if (attempt || (res.status !== 401 && res.status !== 403)) {
          if (res.status === 401 || res.status === 403) {
            if (mode === 'sso') throw new ConnectError('needs-login', COPY.ssoEnded)
            throw new ConnectError('bad-login', mode === 'password' ? COPY.badLogin : given ? COPY.badToken : COPY.noToken)
          }
          throw new ConnectError('unreachable', `Hermes isn’t answering properly (${res.status}). Try again in a moment.`)
        }
        reject(credential)
        if (mode === 'unknown') await detect()
      }
    } catch (error) {
      info.mode = mode
      if (signIns) info.signIns = signIns
      info.status = error instanceof ConnectError ? error.status : 'unreachable'
      info.error = error instanceof ConnectError ? error.message : UNREACHABLE
      if (error instanceof ConnectError) Object.assign(info, error.inTheWay)
    }
    // An update can take Hermes offline. Keep asking for it until a newer version answers.
    info.hermesVersion = version
    if (fromImage) info.fromImage = true
    if (version && outdatedHermes(version)) Object.assign(info, { outdated: true, minVersion: MIN_HERMES_VERSION })
    checked = { info, at: Date.now() }
    return info
  }

  /** The last check if it's recent, else a new one: lists of several Hermes stay quick. */
  const status = (): Promise<ConnectionInfo> =>
    checked && Date.now() - checked.at < FRESH_MS ? Promise.resolve(checked.info) : once('check', check)

  // ── A quick look ──────────────────────────────────────────────────────────

  /** A signed-in REST read, or null when it didn't answer with JSON (setup.ts). */
  async function read<T>(path: string, timeout = 3000): Promise<T | null> {
    try {
      const { headers } = await restAuth()
      const res = await call(path, { headers }, timeout)
      return res.ok ? ((await res.json()) as T) : null
    } catch {
      return null
    }
  }

  /**
   * The same read, of something Hermes tags as it stands (its lists of chats).
   * Told the tag it had last time (`have`), Hermes says in a few bytes that
   * nothing has changed, and that's `same`. `gone` is Hermes saying there's no
   * such thing (a 404), which isn't the same as not answering.
   */
  async function readTagged<T>(path: string, have?: string, timeout = 3000): Promise<{ body: T; tag?: string } | { same: true } | { gone: true } | null> {
    try {
      const { headers } = await restAuth()
      const res = await call(path, { headers: have ? { ...headers, 'if-none-match': have } : headers }, timeout)
      if (res.status === 304 && have) return { same: true }
      if (res.status === 404) return { gone: true }
      return res.ok ? { body: (await res.json()) as T, tag: res.headers.get('etag') ?? undefined } : null
    } catch {
      return null
    }
  }

  /** A signed-in JSON write: whether Hermes took it. */
  async function write(method: string, path: string, body: unknown, timeout = 8000): Promise<boolean> {
    try {
      const { headers } = await restAuth()
      const res = await call(path, { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }, timeout)
      return res.ok
    } catch {
      return false
    }
  }

  /**
   * A signed-in JSON call that keeps Hermes's answer: its status and body
   * (null when it wasn't JSON). A stale credential is swapped once. Throws a
   * ConnectError when Hermes couldn't be reached or signed in to (telegram.ts).
   */
  async function send<T>(method: string, path: string, body?: unknown, timeout = 15_000,
    options?: { signal: AbortSignal; limit: number },
  ): Promise<{ status: number; body: T | null }> {
    noteIfRestart(target.id, method, path)
    for (let attempt = 0; ; attempt++) {
      const { headers, credential } = await restAuth()
      const init: RequestInit =
        body === undefined
          ? { method, headers }
          : { method, headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) }
      if (options) init.signal = options.signal
      const res = await call(path, init, timeout)
      if ((res.status === 401 || res.status === 403) && !attempt) {
        await res.body?.cancel().catch(() => {})
        reject(credential)
        continue
      }
      const text = await (options ? limitedText(res, options.limit) : res.text()).catch(() => '')
      let data: T | null = null
      try {
        data = text ? (JSON.parse(text) as T) : null
      } catch {
        // Not JSON: the status says enough.
      }
      return { status: res.status, body: data }
    }
  }

  /**
   * A few JSON-RPC calls over one short-lived socket, then it closes: what
   * only the socket tells (agents' colours, whether a model is set up). Each
   * answer is its result, or null when it failed or time ran out.
   */
  async function peek(calls: [method: string, params?: Record<string, unknown>][], timeout = 3000): Promise<unknown[]> {
    const results: unknown[] = calls.map(() => null)
    const deadline = Date.now() + timeout
    let url: URL
    try {
      url = await Promise.race([socketUrl(), new Promise<never>((_, fail) => setTimeout(fail, timeout))])
    } catch {
      return results
    }
    return new Promise((done) => {
      const answered = new Set<number>()
      let socket: WebSocket | undefined
      let finished = false
      // Once: closing a socket whose handshake was refused fires its error and close again, at once.
      const finish = () => {
        if (finished) return
        finished = true
        clearTimeout(timer)
        try {
          socket?.close()
        } catch {
          // Already gone.
        }
        done(results)
      }
      const timer = setTimeout(finish, Math.max(0, deadline - Date.now()))
      try {
        socket = new WebSocket(url)
      } catch {
        return finish()
      }
      socket.addEventListener('open', () => {
        calls.forEach(([method, params = {}], i) => socket?.send(JSON.stringify({ jsonrpc: '2.0', id: i + 1, method, params })))
      })
      socket.addEventListener('message', (event) => {
        let data: { id?: unknown; method?: unknown; result?: unknown } | null
        try {
          data = JSON.parse(String(event.data)) as typeof data
        } catch {
          return
        }
        // Answers only: Hermes's own requests and events carry a method.
        const i = typeof data?.id === 'number' && data.method === undefined ? data.id - 1 : -1
        if (!data || i < 0 || i >= calls.length || answered.has(i)) return
        answered.add(i)
        if ('result' in data) results[i] = data.result
        if (answered.size === calls.length) finish()
      })
      socket.addEventListener('error', finish)
      socket.addEventListener('close', finish)
    })
  }

  /** Keep a single sign-on's refresh token wherever this Hermes is saved, from now on (connection.ts). */
  function keepSignIn(fn: (sso: Sso) => void) {
    keep = fn
  }

  /** The single sign-on as it stands now: what to save, or null. */
  const sso = (): Sso | null => (target.sso && session?.refresh ? { provider, refresh: session.refresh } : null)

  return { url: base, prefix, target, check: () => once('check', check), status, restAuth, socketAuth, socketUrl, reject, read, readTagged, write, send, peek, keepSignIn, sso }
}

/**
 * A gated Hermes's ways in, from its public /api/auth/providers: a password,
 * single sign-on (`native`: its /api/status lists the native_pkce flow, so it
 * hands one to an app), or both.
 */
export function waysIn(body: unknown, native: boolean): SignIn[] {
  const providers = (body as { providers?: { supports_password?: unknown }[] } | null)?.providers
  // Couldn't tell: a password.
  if (!Array.isArray(providers)) return ['password']
  const ways: SignIn[] = []
  if (providers.some((p) => p?.supports_password)) ways.push('password')
  if (native && providers.some((p) => p && !p.supports_password)) ways.push('sso')
  return ways
}

/**
 * Where a native-app sign-in begins (RFC 8252 with PKCE), the one Hermes Desktop uses. It ends at
 * `redirect_uri`, always on this computer, with a code that only the holder of `verifier` can trade
 * for tokens, at /auth/native/token. Hermes first sends a browser on to its public address, if it
 * has one. `public_host_hop` says that's been done, so whoever asks stays at the address they have.
 */
export function authorizePath(verifier: string, query: { redirect_uri: string; provider?: string; state?: string; public_host_hop?: '1' }) {
  const code_challenge = createHash('sha256').update(verifier).digest('base64url')
  return `/auth/native/authorize?${new URLSearchParams({ ...query, code_challenge, code_challenge_method: 'S256' })}`
}
