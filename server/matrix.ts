// Matrix setup, done by Murmur's server: the agent signs in to a Matrix
// account of its own, and only its owner can message it there, encrypted end
// to end.
//
//   POST /murmur/matrix/sign-in    {profile, address, password, server?, recoveryKey?, name?}
//                                  → {setup, userId, server}: signed in, nothing saved to Hermes yet;
//                                  4xx {error, field?, needs?} says what to fix or ask for
//   POST /murmur/matrix/cancel     {profile, setup} → {ok}: sign that device out again
//   POST /murmur/matrix/connect    {profile, setup, owner, name} → {account}: saved, trusted, and the
//                                  owner invited; takes up to a minute and a half
//   GET  /murmur/matrix/invite     ?profile= → {joined: boolean | null} (null: Murmur can't tell)
//   POST /murmur/matrix/disconnect {profile} → {ok}
//
// Why here and not in the tab: the password is used once, here, and never
// kept; Hermes only ever gets the sign-in it bought (an access token for one
// device). Then Murmur turns on encryption and has Hermes vouch for that
// device with the account's own keys (a new account's are made on the spot,
// an older one's come from its recovery key), because Matrix apps hide
// messages from devices nobody vouched for. Only once Hermes is listening,
// with keys others can encrypt to, does Murmur invite the owner to an
// encrypted chat; that chat is also where routines report (Hermes's "home"),
// so Hermes never asks the owner to type a command to set one.

import type http from 'node:http'
import { createCipheriv, createHmac, hkdfSync, randomUUID } from 'node:crypto'
import { hermesById, requestTarget } from './connection.ts'
import type { Hermes } from './hermes.ts'
import { readJson, sendJson } from './http.ts'

/** The little of a Hermes this needs (hermes.ts). */
export type MatrixHermes = Pick<Hermes, 'send' | 'peek'>

export type Deps = {
  hermes: (connection: string) => MatrixHermes | null
  /** How long to wait between looks while Hermes comes up, and the most to wait for each step (shortened in tests). */
  pollMs?: number
  connectMs?: number
  vouchMs?: number
}

export type Field = 'address' | 'password' | 'server' | 'recoveryKey' | 'owner'

/** Something to tell the person: which field it's about, and anything the form should now ask for. */
export class MatrixFail extends Error {
  status: number
  field: Field | null
  needs?: 'server' | 'recoveryKey'
  constructor(
    message: string,
    {
      status = 400,
      field = null,
      needs,
    }: { status?: number; field?: Field | null; needs?: 'server' | 'recoveryKey' } = {},
  ) {
    super(message)
    this.status = status
    this.field = field
    this.needs = needs
  }
}

export type Account = { userId: string; owner: string; room: string }

/** A signed-in device waiting to be saved. */
type Setup = {
  connection: string
  profile: string
  base: string
  userId: string
  token: string
  deviceId: string
  /** Whether the account already has keys of its own (made by a Matrix app): then the recovery key is needed. */
  identity: boolean
  recoveryKey?: string
  at: number
}

/** A chat whose owner hasn't joined yet, to answer "are they in?". */
type Invite = { base: string; token: string; room: string; owner: string }

const META_KEY = 'murmur-matrix'
/** Hermes's .env keys for Matrix, all of which Murmur sets or clears. */
const PLATFORM_KEYS = [
  'MATRIX_HOMESERVER',
  'MATRIX_ACCESS_TOKEN',
  'MATRIX_USER_ID',
  'MATRIX_DEVICE_ID',
  'MATRIX_ALLOWED_USERS',
  'MATRIX_PASSWORD',
  'MATRIX_RECOVERY_KEY',
] as const
const EXTRA_KEYS = ['MATRIX_E2EE_MODE', 'MATRIX_HOME_ROOM', 'MATRIX_RECOVERY_KEY_OUTPUT_FILE'] as const
/** A signed-in device nobody saved is signed out after this. */
const SETUP_TTL_MS = 20 * 60_000
/** How long Hermes gets to come up on Matrix, then to vouch for its device. */
const CONNECT_MS = 60_000
const VOUCH_MS = 30_000

const COPY = {
  unreachable: 'Can’t reach Hermes. Check that it’s running, then try again.',
  gone: 'That sign-in ran out. Start again.',
  busy: 'Matrix is already being set up for this agent.',
  noServer: 'Murmur couldn’t find that server.',
  notServer: 'Nothing answers as a Matrix server there. Check the address.',
  serverDown: 'That Matrix server isn’t answering right now. Try again in a minute.',
  ssoOnly: (domain: string) =>
    `${domain} only lets Matrix apps sign in through its own website, which Murmur can’t do yet.`,
  wrongPassword: 'That password doesn’t match this address.',
  closed: 'That Matrix account was closed.',
  slowDown: 'Matrix asked Murmur to slow down. Try again in a minute.',
  notKey: 'That isn’t a recovery key. It’s 48 letters and numbers, in groups of four.',
  wrongKey: 'That recovery key doesn’t fit this account.',
  noStorage: 'This account’s encryption was set up without a recovery key. Make a new Matrix account for your agent.',
  noOwner: (owner: string) => `There’s no Matrix account at ${owner}.`,
  sameAsAgent: 'That’s your agent’s own address. Enter yours.',
  cantRun: 'Matrix can’t run on this Hermes.',
  hermesCantReach: 'Hermes couldn’t reach that Matrix server.',
  notVouched: 'Hermes couldn’t set up encryption on Matrix. Try again in a minute.',
  notSaved: 'Hermes couldn’t save the Matrix account.',
  unknown: 'Something went wrong setting up Matrix. Try again.',
}

const keyOf = (connection: string, profile: string) => `${connection}\n${profile}`
const q = (profile: string) => `?profile=${encodeURIComponent(profile)}`
const ok = (status: number) => status >= 200 && status < 300
const enc = encodeURIComponent

// ── Matrix addresses and keys ───────────────────────────────────────────────

/** "@atlas:matrix.org" → its server's name, or null when it isn't an address. */
export function parseAddress(raw: string): { userId: string; domain: string } | null {
  const s = raw.trim().replace(/^@?/, '@')
  const m = /^@([a-z0-9._=\-/+]+):((?:\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::\d{1,5})?)$/i.exec(s)
  if (!m) return null
  return { userId: `@${m[1].toLowerCase()}:${m[2].toLowerCase()}`, domain: m[2].toLowerCase() }
}

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** The 32 bytes a Matrix recovery key holds (base58, 0x8B 0x01 first, a parity byte last), or null when it isn't one. */
export function recoveryKeyBytes(raw: string): Buffer | null {
  const s = raw.replace(/\s+/g, '')
  if (!s) return null
  let n = 0n
  for (const c of s) {
    const i = BASE58.indexOf(c)
    if (i < 0) return null
    n = n * 58n + BigInt(i)
  }
  const bytes: number[] = []
  while (n > 0n) {
    bytes.unshift(Number(n & 0xffn))
    n >>= 8n
  }
  for (const c of s) {
    if (c !== '1') break
    bytes.unshift(0)
  }
  if (bytes.length !== 35 || bytes[0] !== 0x8b || bytes[1] !== 0x01) return null
  if (bytes.reduce((x, b) => x ^ b, 0) !== 0) return null
  return Buffer.from(bytes.slice(2, 34))
}

/** Whether `key` opens the account's secret storage: it encrypts 32 zero bytes to the MAC that storage keeps (the spec's key check). */
export function keyFits(key: Buffer, stored: { iv?: unknown; mac?: unknown }) {
  if (typeof stored.iv !== 'string' || typeof stored.mac !== 'string') return false
  const derived = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(32), '', 64))
  const cipher = createCipheriv('aes-256-ctr', derived.subarray(0, 32), Buffer.from(stored.iv, 'base64'))
  const sealed = Buffer.concat([cipher.update(Buffer.alloc(32)), cipher.final()])
  const mac = createHmac('sha256', derived.subarray(32)).update(sealed).digest()
  const want = Buffer.from(stored.mac, 'base64')
  return want.length === mac.length && mac.equals(want)
}

// ── Talking to a Matrix server ──────────────────────────────────────────────

type Reply<T> = { status: number; body: T | null }

async function mx<T = Record<string, unknown>>(
  base: string,
  method: string,
  path: string,
  { token, body, timeout = 15_000 }: { token?: string; body?: unknown; timeout?: number } = {},
): Promise<Reply<T>> {
  const headers: Record<string, string> = { accept: 'application/json' }
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(`${base}${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
    redirect: 'follow',
  })
  const text = await res.text().catch(() => '')
  let data: T | null = null
  try {
    data = text ? (JSON.parse(text) as T) : null
  } catch {
    // Not JSON.
  }
  return { status: res.status, body: data }
}

const errcode = (body: unknown) => (body as { errcode?: unknown } | null)?.errcode

/** "matrix.example.org" or "http://10.0.0.5:8008/" → a base URL with no trailing slash, or null. */
export function normalizeServer(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
  } catch {
    return null
  }
}

/** Whether a Matrix server answers at `base`. */
async function answers(base: string) {
  try {
    const res = await mx<{ versions?: unknown }>(base, 'GET', '/_matrix/client/versions', { timeout: 8000 })
    return ok(res.status) && Array.isArray(res.body?.versions)
  } catch {
    return false
  }
}

/** Where the account's server is: the address typed, or what its domain says (.well-known), or the domain itself. */
async function findServer(domain: string, given?: string): Promise<string> {
  if (given !== undefined) {
    const base = normalizeServer(given)
    if (!base || !(await answers(base))) throw new MatrixFail(COPY.notServer, { field: 'server' })
    return base
  }
  try {
    const res = await mx<{ 'm.homeserver'?: { base_url?: unknown } }>(
      `https://${domain}`,
      'GET',
      '/.well-known/matrix/client',
      { timeout: 8000 },
    )
    const found = ok(res.status) && normalizeServer(String(res.body?.['m.homeserver']?.base_url ?? ''))
    if (found && (await answers(found))) return found
  } catch {
    // No .well-known: try the domain itself.
  }
  if (await answers(`https://${domain}`)) return `https://${domain}`
  throw new MatrixFail(COPY.noServer, { field: 'server', needs: 'server' })
}

// ── Setting up ──────────────────────────────────────────────────────────────

export function createMatrix(deps: Deps) {
  const poll = deps.pollMs ?? 2000
  const connectMs = deps.connectMs ?? CONNECT_MS
  const vouchMs = deps.vouchMs ?? VOUCH_MS
  const setups = new Map<string, Setup>()
  const invites = new Map<string, Invite>()
  const busy = new Set<string>()
  const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))

  function hermesFor(connection: string) {
    const hermes = deps.hermes(connection)
    if (!hermes) throw new MatrixFail('hermes_gone', { status: 409 })
    return hermes
  }

  /** Hermes, or a person-sized failure when it didn't answer. */
  async function ask<T>(hermes: MatrixHermes, method: string, path: string, body?: unknown, timeout?: number) {
    try {
      return await hermes.send<T>(method, path, body, timeout)
    } catch {
      throw new MatrixFail(COPY.unreachable, { status: 502 })
    }
  }

  async function signOut(base: string, token: string) {
    await mx(base, 'POST', '/_matrix/client/v3/logout', { token, body: {} }).catch(() => {})
  }

  /** Sign-ins nobody saved: signed out again, so they don't linger in the account's list of devices. */
  function prune() {
    for (const [id, s] of setups) {
      if (Date.now() - s.at > SETUP_TTL_MS) {
        setups.delete(id)
        void signOut(s.base, s.token)
      }
    }
  }

  async function signIn(
    connection: string,
    profile: string,
    form: { address: string; password: string; server?: string; recoveryKey?: string; name?: string },
  ): Promise<{ setup: string; userId: string; server: string }> {
    prune()
    hermesFor(connection)
    const parsed = parseAddress(form.address)
    if (!parsed) throw new MatrixFail('Enter a Matrix address, like @atlas:matrix.org.', { field: 'address' })
    if (!form.password) throw new MatrixFail('Enter its password.', { field: 'password' })
    const key = form.recoveryKey?.trim() ? recoveryKeyBytes(form.recoveryKey) : null
    if (form.recoveryKey?.trim() && !key) throw new MatrixFail(COPY.notKey, { field: 'recoveryKey' })

    const base = await findServer(parsed.domain, form.server)
    let flows: Reply<{ flows?: { type?: string }[] }>
    try {
      flows = await mx(base, 'GET', '/_matrix/client/v3/login')
    } catch {
      throw new MatrixFail(COPY.serverDown, { status: 502 })
    }
    if (ok(flows.status) && !flows.body?.flows?.some((f) => f.type === 'm.login.password'))
      throw new MatrixFail(COPY.ssoOnly(parsed.domain))

    let login: Reply<{ access_token?: string; device_id?: string; user_id?: string }>
    try {
      login = await mx(base, 'POST', '/_matrix/client/v3/login', {
        body: {
          type: 'm.login.password',
          identifier: { type: 'm.id.user', user: parsed.userId },
          password: form.password,
          initial_device_display_name: `${form.name?.trim() || 'Hermes'} (Murmur)`,
        },
      })
    } catch {
      throw new MatrixFail(COPY.serverDown, { status: 502 })
    }
    if (login.status === 429) throw new MatrixFail(COPY.slowDown, { status: 429 })
    if (errcode(login.body) === 'M_USER_DEACTIVATED') throw new MatrixFail(COPY.closed, { field: 'address' })
    if (login.status === 403 || login.status === 401) throw new MatrixFail(COPY.wrongPassword, { field: 'password' })
    const { access_token: token, device_id: deviceId, user_id: userId } = login.body ?? {}
    if (!ok(login.status) || !token || !deviceId || !userId) throw new MatrixFail(COPY.serverDown, { status: 502 })

    // Keys of its own already: Hermes can only vouch for itself with the account's recovery key.
    // The one Hermes kept from setting this account up before is tried first; a Matrix app's is asked for.
    try {
      const identity = await hasIdentity(base, token, userId)
      let recoveryKey = form.recoveryKey?.trim() || undefined
      if (identity && key) {
        const fit = await fits(base, token, userId, key)
        if (fit === 'none') throw new MatrixFail(COPY.noStorage)
        if (fit === 'wrong') throw new MatrixFail(COPY.wrongKey, { field: 'recoveryKey' })
      } else if (identity) {
        const kept = await keptKey(connection, profile)
        const bytes = kept ? recoveryKeyBytes(kept) : null
        const fit = bytes ? await fits(base, token, userId, bytes) : 'wrong'
        if (fit === 'none') throw new MatrixFail(COPY.noStorage)
        if (fit === 'wrong')
          throw new MatrixFail('Enter its recovery key.', { field: 'recoveryKey', needs: 'recoveryKey' })
        recoveryKey = kept
      }
      const setup = randomUUID()
      setups.set(setup, {
        connection,
        profile,
        base,
        userId,
        token,
        deviceId,
        identity,
        recoveryKey: identity ? recoveryKey : undefined,
        at: Date.now(),
      })
      return { setup, userId, server: base }
    } catch (error) {
      void signOut(base, token)
      throw error
    }
  }

  async function hasIdentity(base: string, token: string, userId: string) {
    const res = await mx<{ master_keys?: Record<string, unknown> }>(base, 'POST', '/_matrix/client/v3/keys/query', {
      token,
      body: { device_keys: { [userId]: [] } },
    })
    if (!ok(res.status)) throw new MatrixFail(COPY.serverDown, { status: 502 })
    return Boolean(res.body?.master_keys?.[userId])
  }

  /** Whether a recovery key opens the account's secret storage ('none': it has none to open). */
  async function fits(base: string, token: string, userId: string, key: Buffer): Promise<'fits' | 'wrong' | 'none'> {
    const data = (type: string) =>
      mx<Record<string, unknown>>(base, 'GET', `/_matrix/client/v3/user/${enc(userId)}/account_data/${enc(type)}`, {
        token,
      })
    const pointer = await data('m.secret_storage.default_key')
    const id = typeof pointer.body?.key === 'string' ? pointer.body.key : null
    if (!id) return 'none'
    const stored = await data(`m.secret_storage.key.${id}`)
    if (!ok(stored.status) || !stored.body) return 'none'
    return keyFits(key, stored.body) ? 'fits' : 'wrong'
  }

  /** The recovery key Hermes keeps for this agent, from an account it set up before (kept when Matrix is turned off). */
  async function keptKey(connection: string, profile: string) {
    const res = await deps
      .hermes(connection)
      ?.send<{ value?: string }>('POST', `/api/env/reveal${q(profile)}`, { key: 'MATRIX_RECOVERY_KEY', profile })
      .catch(() => null)
    return res && ok(res.status) && typeof res.body?.value === 'string' ? res.body.value.trim() || undefined : undefined
  }

  function cancel(connection: string, profile: string, id: string) {
    const s = setups.get(id)
    if (!s || s.connection !== connection || s.profile !== profile) return
    setups.delete(id)
    void signOut(s.base, s.token)
  }

  async function connect(
    connection: string,
    profile: string,
    id: string,
    ownerRaw: string,
    name: string,
  ): Promise<Account> {
    const s = setups.get(id)
    if (!s || s.connection !== connection || s.profile !== profile) throw new MatrixFail(COPY.gone, { status: 409 })
    const owner = parseAddress(ownerRaw)?.userId
    if (!owner) throw new MatrixFail('Enter your own Matrix address.', { field: 'owner' })
    if (owner === s.userId) throw new MatrixFail(COPY.sameAsAgent, { field: 'owner' })
    const key = keyOf(connection, profile)
    if (busy.has(key)) throw new MatrixFail(COPY.busy, { status: 409 })
    // A typo in the owner's address is theirs to fix, before anything changes.
    const lookup = await mx(s.base, 'GET', `/_matrix/client/v3/profile/${enc(owner)}`, { token: s.token }).catch(
      () => null,
    )
    if (lookup?.status === 404) throw new MatrixFail(COPY.noOwner(owner), { field: 'owner' })

    busy.add(key)
    setups.delete(id)
    const hermes = hermesFor(connection)
    let saved = false
    try {
      const room = await chatWith(s, hermes, profile, owner)
      await nameAgent(s, name)
      await save(s, hermes, profile, owner, room.id)
      saved = true
      await comeUp(hermes, profile)
      await vouched(s)
      if (!s.identity) await keepNewKey(s, hermes, profile)
      if (room.invite) await invite(s, room.id, owner)
      const account = { userId: s.userId, owner, room: room.id }
      await hermes.peek([['profiles.configure', { name: profile, ui_meta: { [META_KEY]: account } }]]).catch(() => {})
      invites.set(key, { base: s.base, token: s.token, room: room.id, owner })
      return account
    } catch (error) {
      // Nothing half-done stays: Hermes forgets the account, and the device is signed out.
      if (saved) await forget(hermes, profile).catch(() => {})
      void signOut(s.base, s.token)
      if (error instanceof MatrixFail) throw error
      console.warn(`Murmur: Matrix setup failed for ${profile} (${(error as Error).message}).`)
      throw new MatrixFail(COPY.unknown, { status: 502 })
    } finally {
      busy.delete(key)
    }
  }

  /**
   * The encrypted chat between the agent and its owner: the one it already
   * has with them (signing in again), or a new one. The owner is invited
   * later, once Hermes can read what they send.
   */
  async function chatWith(
    s: Setup,
    hermes: MatrixHermes,
    profile: string,
    owner: string,
  ): Promise<{ id: string; invite: boolean }> {
    const before = await storedAccount(hermes, profile)
    if (before?.room && before.owner === owner) {
      const members = await mx<{ joined?: Record<string, unknown> }>(
        s.base,
        'GET',
        `/_matrix/client/v3/rooms/${enc(before.room)}/joined_members`,
        { token: s.token },
      ).catch(() => null)
      if (members && ok(members.status) && members.body?.joined?.[s.userId])
        return { id: before.room, invite: !members.body.joined[owner] }
    }
    const res = await mx<{ room_id?: string }>(s.base, 'POST', '/_matrix/client/v3/createRoom', {
      token: s.token,
      body: {
        preset: 'trusted_private_chat',
        is_direct: true,
        initial_state: [{ type: 'm.room.encryption', state_key: '', content: { algorithm: 'm.megolm.v1.aes-sha2' } }],
      },
    })
    if (!ok(res.status) || !res.body?.room_id) throw new MatrixFail(COPY.serverDown, { status: 502 })
    return { id: res.body.room_id, invite: true }
  }

  /** A new account goes by the agent's name; one that already has a name of its own keeps it. */
  async function nameAgent(s: Setup, name: string) {
    const local = s.userId.slice(1).split(':')[0]
    const now = await mx<{ displayname?: string }>(
      s.base,
      'GET',
      `/_matrix/client/v3/profile/${enc(s.userId)}/displayname`,
      { token: s.token },
    ).catch(() => null)
    const current = now && ok(now.status) ? now.body?.displayname : undefined
    if (!name.trim() || (current && current !== local)) return
    await mx(s.base, 'PUT', `/_matrix/client/v3/profile/${enc(s.userId)}/displayname`, {
      token: s.token,
      body: { displayname: name.trim() },
    }).catch(() => {})
  }

  /** Who the agent was on Matrix, as the agent's ui_meta keeps it (only Hermes's socket says; its REST list leaves ui_meta out). */
  async function storedAccount(hermes: MatrixHermes, profile: string): Promise<Partial<Account> | undefined> {
    const [list] = await hermes.peek([['profiles.list', {}]], 8000).catch(() => [null])
    const profiles = (list as { profiles?: { name: string; ui_meta?: Record<string, unknown> | null }[] } | null)?.profiles
    return profiles?.find((p) => p.name === profile)?.ui_meta?.[META_KEY] as Partial<Account> | undefined
  }

  async function homeOf(hermes: MatrixHermes, profile: string) {
    const res = await ask<{ profiles?: { name: string; path?: string }[] }>(hermes, 'GET', '/api/profiles')
    const path = res.body?.profiles?.find((p) => p.name === profile)?.path
    if (!path) throw new MatrixFail(COPY.notSaved, { status: 502 })
    return path.replace(/\/+$/, '')
  }

  async function setEnv(hermes: MatrixHermes, profile: string, key: string, value: string) {
    const res = await ask(hermes, 'PUT', `/api/env${q(profile)}`, { key, value, profile })
    if (!ok(res.status)) throw new MatrixFail(COPY.notSaved, { status: 502 })
  }

  /** Save the account to Hermes: encrypted, only the owner allowed, and their chat as its home. Hermes starts it now. */
  async function save(s: Setup, hermes: MatrixHermes, profile: string, owner: string, room: string) {
    await setEnv(hermes, profile, 'MATRIX_E2EE_MODE', 'required')
    await setEnv(hermes, profile, 'MATRIX_HOME_ROOM', room)
    // A new account gets keys of its own when Hermes starts: it writes their
    // recovery key here once (it never overwrites one), and Murmur moves it into Hermes's settings.
    if (!s.identity)
      await setEnv(
        hermes,
        profile,
        'MATRIX_RECOVERY_KEY_OUTPUT_FILE',
        `${await homeOf(hermes, profile)}/matrix/recovery-key-${s.deviceId}`,
      )
    const env: Record<string, string> = {
      MATRIX_HOMESERVER: s.base,
      MATRIX_ACCESS_TOKEN: s.token,
      MATRIX_USER_ID: s.userId,
      MATRIX_DEVICE_ID: s.deviceId,
      MATRIX_ALLOWED_USERS: owner,
    }
    if (s.recoveryKey) env.MATRIX_RECOVERY_KEY = s.recoveryKey
    const res = await ask<{ hot_served?: boolean; detail?: string }>(
      hermes,
      'PUT',
      `/api/messaging/platforms/matrix${q(profile)}`,
      { env, clear_env: PLATFORM_KEYS.filter((k) => !(k in env)), enabled: true, profile },
      45_000,
    )
    if (res.status === 409 || res.status === 400)
      throw new MatrixFail(res.body?.detail || COPY.notSaved, { status: 502 })
    if (!ok(res.status)) throw new MatrixFail(COPY.notSaved, { status: 502 })
    // Hermes couldn't start it on the spot: restart its messaging so it does.
    if (res.body?.hot_served === false) await ask(hermes, 'POST', `/api/gateway/restart${q(profile)}`)
  }

  /** Wait for Hermes to be listening on Matrix. */
  async function comeUp(hermes: MatrixHermes, profile: string) {
    const until = Date.now() + connectMs
    let last: { state?: string | null; error_message?: string | null } | undefined
    while (Date.now() < until) {
      const res = await hermes
        .send<{
          platforms?: { id: string; state?: string | null; error_message?: string | null }[]
        }>('GET', `/api/messaging/platforms${q(profile)}`, undefined, 30_000)
        .catch(() => null)
      last = res?.body?.platforms?.find((p) => p.id === 'matrix') ?? last
      if (last?.state === 'connected') return
      if (last?.state === 'unavailable') throw new MatrixFail(COPY.cantRun, { status: 502 })
      await sleep(poll)
    }
    console.warn(
      `Murmur: Hermes didn’t come up on Matrix for ${profile} (${last?.state ?? 'no answer'}: ${last?.error_message ?? ''}).`,
    )
    throw new MatrixFail(COPY.hermesCantReach, { status: 502 })
  }

  /** Wait for Hermes to have vouched for its device with the account's keys, so Matrix apps encrypt to it. */
  async function vouched(s: Setup) {
    const until = Date.now() + vouchMs
    while (Date.now() < until) {
      const res = await mx<{
        device_keys?: Record<string, Record<string, { signatures?: Record<string, Record<string, string>> }>>
        self_signing_keys?: Record<string, { keys?: Record<string, string> }>
      }>(s.base, 'POST', '/_matrix/client/v3/keys/query', {
        token: s.token,
        body: { device_keys: { [s.userId]: [s.deviceId] } },
      }).catch(() => null)
      const signer = Object.keys(res?.body?.self_signing_keys?.[s.userId]?.keys ?? {})
      const signatures = res?.body?.device_keys?.[s.userId]?.[s.deviceId]?.signatures?.[s.userId] ?? {}
      if (signer.some((k) => k in signatures)) return
      await sleep(poll)
    }
    throw new MatrixFail(COPY.notVouched, { status: 502 })
  }

  /** The recovery key Hermes wrote for a new account goes into its settings, so signing in again can vouch for the next device. */
  async function keepNewKey(s: Setup, hermes: MatrixHermes, profile: string) {
    const path = `${await homeOf(hermes, profile)}/matrix/recovery-key-${s.deviceId}`
    const res = await ask<{ text?: string }>(
      hermes,
      'GET',
      `/api/fs/read-text?path=${enc(path)}&profile=${enc(profile)}`,
    )
    const key = res.body?.text?.trim()
    if (ok(res.status) && key && recoveryKeyBytes(key)) await setEnv(hermes, profile, 'MATRIX_RECOVERY_KEY', key)
    else console.warn(`Murmur: couldn’t read the Matrix recovery key Hermes made for ${profile} (${res.status}).`)
    await ask(hermes, 'DELETE', `/api/env${q(profile)}`, { key: 'MATRIX_RECOVERY_KEY_OUTPUT_FILE', profile })
  }

  async function invite(s: Setup, room: string, owner: string) {
    // Marked direct, so their Matrix app files it with people, not rooms. Servers that won't take an
    // invite this way get a plain one.
    const direct = await mx(s.base, 'PUT', `/_matrix/client/v3/rooms/${enc(room)}/state/m.room.member/${enc(owner)}`, {
      token: s.token,
      body: { membership: 'invite', is_direct: true },
    }).catch(() => null)
    const res =
      direct && ok(direct.status)
        ? direct
        : await mx(s.base, 'POST', `/_matrix/client/v3/rooms/${enc(room)}/invite`, {
            token: s.token,
            body: { user_id: owner },
          })
    if (!ok(res.status) && errcode(res.body) !== 'M_FORBIDDEN') throw new MatrixFail(COPY.serverDown, { status: 502 })
    // Marked as the agent's chat with them, as Matrix apps mark a direct chat.
    await mx(s.base, 'PUT', `/_matrix/client/v3/user/${enc(s.userId)}/account_data/m.direct`, {
      token: s.token,
      body: { [owner]: [room] },
    }).catch(() => {})
  }

  /** Hermes forgets the Matrix account and stops using it. */
  async function forget(hermes: MatrixHermes, profile: string) {
    const res = await ask<{ hot_served?: boolean }>(
      hermes,
      'PUT',
      `/api/messaging/platforms/matrix${q(profile)}`,
      // The recovery key stays: the account's keys outlive this, and setting it up again needs it.
      { env: {}, clear_env: PLATFORM_KEYS.filter((k) => k !== 'MATRIX_RECOVERY_KEY'), enabled: false, profile },
      45_000,
    )
    for (const key of EXTRA_KEYS) await ask(hermes, 'DELETE', `/api/env${q(profile)}`, { key, profile }).catch(() => {})
    if (ok(res.status) && res.body?.hot_served === false)
      await ask(hermes, 'POST', `/api/gateway/restart${q(profile)}`).catch(() => {})
    if (!ok(res.status)) throw new MatrixFail('Hermes couldn’t turn Matrix off. Try again.', { status: 502 })
  }

  /** Whether the owner has joined their chat with the agent (null: Murmur doesn't know the chat any more). */
  async function joined(connection: string, profile: string): Promise<boolean | null> {
    const i = invites.get(keyOf(connection, profile))
    if (!i) return null
    const res = await mx<{ membership?: string }>(
      i.base,
      'GET',
      `/_matrix/client/v3/rooms/${enc(i.room)}/state/m.room.member/${enc(i.owner)}`,
      { token: i.token },
    ).catch(() => null)
    if (!res || !ok(res.status)) return res?.status === 404 ? false : null
    if (res.body?.membership === 'join') {
      invites.delete(keyOf(connection, profile))
      return true
    }
    return false
  }

  /** Turn Matrix off: Hermes forgets the account, and its device signs out of Matrix. */
  async function disconnect(connection: string, profile: string) {
    const hermes = hermesFor(connection)
    invites.delete(keyOf(connection, profile))
    const reveal = async (key: string) => {
      const res = await hermes
        .send<{ value?: string }>('POST', `/api/env/reveal${q(profile)}`, { key, profile })
        .catch(() => null)
      return res && ok(res.status) ? res.body?.value : undefined
    }
    const [base, token] = [await reveal('MATRIX_HOMESERVER'), await reveal('MATRIX_ACCESS_TOKEN')]
    const room = (await storedAccount(hermes, profile))?.room
    await forget(hermes, profile)
    if (!base || !token) return
    const server = base.replace(/\/+$/, '')
    // It leaves its chat with the owner, so that chat says it's gone rather than going quiet.
    if (room) await mx(server, 'POST', `/_matrix/client/v3/rooms/${enc(room)}/leave`, { token, body: {} }).catch(() => {})
    await signOut(server, token)
  }

  function stop() {
    for (const s of setups.values()) void signOut(s.base, s.token)
    setups.clear()
    invites.clear()
  }

  return { signIn, cancel, connect, joined, disconnect, stop }
}

// ── Murmur's own ────────────────────────────────────────────────────────────

let matrix: ReturnType<typeof createMatrix> | null = null

export function stopMatrix() {
  matrix?.stop()
  matrix = null
}

const cleanProfile = (raw: unknown) => (typeof raw === 'string' ? raw.trim().slice(0, 128) : '')
const text = (raw: unknown, max = 512) => (typeof raw === 'string' ? raw.slice(0, max) : '')
const reply = (res: http.ServerResponse, status: number, body: unknown) => (sendJson(res, status, body), true)

export async function handleMatrix(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (!path.startsWith('/murmur/matrix/')) return false
  matrix ??= createMatrix({ hermes: hermesById })
  const store = matrix
  const target = requestTarget(req)
  if (!target) return reply(res, 409, { error: 'hermes_gone' })

  try {
    if (path === '/murmur/matrix/invite' && req.method === 'GET') {
      const profile = cleanProfile(new URL(req.url ?? '', 'http://murmur').searchParams.get('profile'))
      if (!profile) return reply(res, 422, { error: 'Say which agent.' })
      return reply(res, 200, { joined: await store.joined(target.id, profile) })
    }
    if (req.method !== 'POST') return false
    const body = (await readJson(req).catch(() => ({}))) as Record<string, unknown>
    const profile = cleanProfile(body.profile)
    if (!profile) return reply(res, 422, { error: 'Say which agent.' })

    switch (path) {
      case '/murmur/matrix/sign-in':
        return reply(
          res,
          200,
          await store.signIn(target.id, profile, {
            address: text(body.address, 256),
            password: text(body.password, 1024),
            server: typeof body.server === 'string' ? text(body.server, 512) : undefined,
            recoveryKey: typeof body.recoveryKey === 'string' ? text(body.recoveryKey, 128) : undefined,
            name: text(body.name, 64),
          }),
        )
      case '/murmur/matrix/cancel':
        store.cancel(target.id, profile, text(body.setup, 64))
        return reply(res, 200, { ok: true })
      case '/murmur/matrix/connect':
        return reply(res, 200, {
          account: await store.connect(
            target.id,
            profile,
            text(body.setup, 64),
            text(body.owner, 256),
            text(body.name, 64),
          ),
        })
      case '/murmur/matrix/disconnect':
        await store.disconnect(target.id, profile)
        return reply(res, 200, { ok: true })
    }
    return false
  } catch (error) {
    if (!(error instanceof MatrixFail)) throw error
    return reply(res, error.status, {
      error: error.message,
      field: error.field,
      ...(error.needs && { needs: error.needs }),
    })
  }
}
