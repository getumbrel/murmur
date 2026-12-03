import { createCipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createHermes } from './hermes.ts'
import {
  createMatrix,
  keyFits,
  MatrixFail,
  normalizeServer,
  parseAddress,
  recoveryKeyBytes,
  type MatrixHermes,
} from './matrix.ts'

// A Matrix homeserver (the client-server API calls Murmur makes) and a Hermes
// dashboard (hermes_cli/web_routers: messaging, config_env, files), both
// reached through fetch. The real pair, Synapse and Hermes 0.23.5 with Element
// as the owner, was checked by hand; these pin the order of things down.

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'

/** A recovery key as Matrix apps write it: 0x8B 0x01, the key, a parity byte, base58 in groups of four. */
function encodeKey(key: Buffer) {
  const bytes = Buffer.concat([Buffer.from([0x8b, 0x01]), key])
  const parity = bytes.reduce((x, b) => x ^ b, 0)
  let n = BigInt(`0x${Buffer.concat([bytes, Buffer.from([parity])]).toString('hex')}`)
  let s = ''
  while (n > 0n) {
    s = BASE58[Number(n % 58n)] + s
    n /= 58n
  }
  return s.match(/.{1,4}/g)!.join(' ')
}

/** What secret storage keeps to check a key with (the spec's m.secret_storage.v1.aes-hmac-sha2). */
function storageCheck(key: Buffer) {
  const iv = randomBytes(16)
  iv[8] &= 0x7f
  const derived = Buffer.from(hkdfSync('sha256', key, Buffer.alloc(32), '', 64))
  const cipher = createCipheriv('aes-256-ctr', derived.subarray(0, 32), iv)
  const sealed = Buffer.concat([cipher.update(Buffer.alloc(32)), cipher.final()])
  return {
    algorithm: 'm.secret_storage.v1.aes-hmac-sha2',
    iv: iv.toString('base64').replace(/=+$/, ''),
    mac: createHmac('sha256', derived.subarray(32)).update(sealed).digest('base64').replace(/=+$/, ''),
  }
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

type User = { password: string; identity?: { key: Buffer } }

function fakeWorld() {
  const matrix = {
    users: new Map<string, User>([
      ['@atlas:example.test', { password: 'pw' }],
      ['@me:example.test', { password: 'mine' }],
    ]),
    /** token → [user, device] */
    tokens: new Map<string, [string, string]>(),
    /** Devices someone vouched for. */
    vouched: new Set<string>(),
    rooms: new Map<string, { members: Map<string, string>; direct?: boolean; encrypted: boolean }>(),
    displayNames: new Map<string, string>(),
    loggedOut: [] as string[],
    wellKnown: true,
    next: 0,
  }
  const hermes = {
    env: new Map<string, string>(),
    files: new Map<string, string>(),
    matrix: { enabled: false, state: 'disabled' as string | null },
    meta: {} as Record<string, unknown>,
    /** Whether Hermes vouches for its device once it's up (it can't when the account's keys are out of reach). */
    vouches: true,
    calls: [] as string[],
  }

  const fetch = vi.fn(async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    const body = init.body ? JSON.parse(String(init.body)) : undefined
    const path = decodeURIComponent(url.pathname)

    if (url.host === 'hermes.test:9119') {
      hermes.calls.push(`${method} ${url.pathname}`)
      if (url.pathname === '/api/status') return json(200, { version: '0.23.5', auth_required: false })
      if (url.pathname === '/api/profiles') return json(200, { profiles: [{ name: 'default', path: '/opt/data', ui_meta: {} }] })
      if (url.pathname === '/api/env' && method === 'PUT') return hermes.env.set(body.key, body.value), json(200, { ok: true })
      if (url.pathname === '/api/env' && method === 'DELETE')
        return hermes.env.delete(body.key) ? json(200, { ok: true, found: true }) : json(404, { detail: 'not found' })
      if (url.pathname === '/api/env/reveal') {
        const value = hermes.env.get(body.key)
        return value === undefined ? json(404, { detail: 'not found' }) : json(200, { key: body.key, value })
      }
      if (url.pathname === '/api/fs/read-text') {
        const text = hermes.files.get(url.searchParams.get('path') ?? '')
        return text === undefined ? json(404, { detail: 'File not found' }) : json(200, { text, binary: false })
      }
      if (url.pathname === '/api/messaging/platforms/matrix' && method === 'PUT') {
        for (const k of body.clear_env) hermes.env.delete(k)
        for (const [k, v] of Object.entries(body.env as Record<string, string>)) hermes.env.set(k, v)
        hermes.matrix.enabled = body.enabled
        hermes.matrix.state = body.enabled ? 'connecting' : 'disabled'
        if (body.enabled) setTimeout(() => startHermes(), 5)
        return json(200, { ok: true, hot_served: true, live: { applied: true, state: hermes.matrix.state } })
      }
      if (url.pathname === '/api/messaging/platforms') {
        const on = hermes.matrix.enabled
        return json(200, { platforms: [{ id: 'matrix', enabled: on, configured: on, gateway_running: true, state: hermes.matrix.state }] })
      }
      return json(404, { detail: 'Not Found' })
    }

    if (url.host === 'example.test') {
      if (path === '/.well-known/matrix/client' && matrix.wellKnown) return json(200, { 'm.homeserver': { base_url: 'https://matrix.test/' } })
      return json(404, {})
    }
    if (url.host !== 'matrix.test') throw new TypeError('fetch failed')

    const who = matrix.tokens.get(String((init.headers as Record<string, string>)?.authorization ?? '').replace('Bearer ', ''))
    if (path === '/_matrix/client/versions') return json(200, { versions: ['v1.11'] })
    if (path === '/_matrix/client/v3/login' && method === 'GET') return json(200, { flows: [{ type: 'm.login.password' }, { type: 'm.login.sso' }] })
    if (path === '/_matrix/client/v3/login') {
      const user = matrix.users.get(body.identifier.user)
      if (!user || user.password !== body.password) return json(403, { errcode: 'M_FORBIDDEN', error: 'Invalid username or password' })
      const token = `tok-${++matrix.next}`
      const device = `DEV${matrix.next}`
      matrix.tokens.set(token, [body.identifier.user, device])
      return json(200, { access_token: token, device_id: device, user_id: body.identifier.user })
    }
    if (path.startsWith('/_matrix/client/v3/profile/') && path.endsWith('/displayname')) {
      const user = path.split('/')[5]
      if (method === 'PUT') return matrix.displayNames.set(user, body.displayname), json(200, {})
      return json(200, { displayname: matrix.displayNames.get(user) ?? user.slice(1).split(':')[0] })
    }
    if (path.startsWith('/_matrix/client/v3/profile/')) {
      return matrix.users.has(path.split('/')[5]) ? json(200, {}) : json(404, { errcode: 'M_NOT_FOUND' })
    }
    if (!who) return json(401, { errcode: 'M_UNKNOWN_TOKEN' })
    const [me, device] = who
    if (path === '/_matrix/client/v3/logout') {
      matrix.tokens.delete(String((init.headers as Record<string, string>).authorization).replace('Bearer ', ''))
      matrix.loggedOut.push(device)
      return json(200, {})
    }
    if (path === '/_matrix/client/v3/keys/query') {
      const identity = matrix.users.get(me)?.identity
      const signed = matrix.vouched.has(device)
      return json(200, {
        master_keys: identity ? { [me]: { keys: { 'ed25519:master': 'm' } } } : {},
        self_signing_keys: identity ? { [me]: { keys: { 'ed25519:self': 's' } } } : {},
        device_keys: { [me]: { [device]: { signatures: { [me]: { [`ed25519:${device}`]: 'd', ...(signed && { 'ed25519:self': 'x' }) } } } } },
      })
    }
    if (path.endsWith('/account_data/m.secret_storage.default_key')) {
      return matrix.users.get(me)?.identity ? json(200, { key: 'k1' }) : json(404, { errcode: 'M_NOT_FOUND' })
    }
    if (path.endsWith('/account_data/m.secret_storage.key.k1')) {
      const identity = matrix.users.get(me)?.identity
      return identity ? json(200, storageCheck(identity.key)) : json(404, {})
    }
    if (path.endsWith('/account_data/m.direct')) return json(200, {})
    if (path === '/_matrix/client/v3/createRoom') {
      const id = `!room${++matrix.next}`
      matrix.rooms.set(id, {
        members: new Map([[me, 'join']]),
        encrypted: body.initial_state.some((e: { type: string }) => e.type === 'm.room.encryption'),
      })
      return json(200, { room_id: id })
    }
    const room = /^\/_matrix\/client\/v3\/rooms\/([^/]+)\/(.+)$/.exec(path)
    if (room) {
      const r = matrix.rooms.get(room[1])
      if (!r) return json(404, { errcode: 'M_NOT_FOUND' })
      const [, , rest] = room
      if (rest.startsWith('state/m.room.member/') && method === 'PUT') {
        r.members.set(rest.split('/')[2], body.membership)
        r.direct = body.is_direct
        return json(200, { event_id: '$e' })
      }
      if (rest.startsWith('state/m.room.member/')) {
        const m = r.members.get(rest.split('/')[2])
        return m ? json(200, { membership: m }) : json(404, { errcode: 'M_NOT_FOUND' })
      }
      if (rest === 'leave') return r.members.set(me, 'leave'), json(200, {})
      if (rest === 'joined_members')
        return json(200, { joined: Object.fromEntries([...r.members].filter(([, m]) => m === 'join').map(([u]) => [u, {}])) })
    }
    return json(404, { errcode: 'M_UNRECOGNIZED' })
  })

  /** Hermes comes up on Matrix and vouches for its device; a new account gets keys, written once to the output file. */
  function startHermes() {
    const token = hermes.env.get('MATRIX_ACCESS_TOKEN')
    const [user, device] = (token && matrix.tokens.get(token)) || []
    if (!user) return void (hermes.matrix.state = 'fatal')
    hermes.matrix.state = 'connected'
    if (!hermes.vouches) return
    const account = matrix.users.get(user)!
    const out = hermes.env.get('MATRIX_RECOVERY_KEY_OUTPUT_FILE')
    if (!account.identity && out && !hermes.files.has(out)) {
      account.identity = { key: randomBytes(32) }
      hermes.files.set(out, `${encodeKey(account.identity.key)}\n`)
    }
    if (account.identity) matrix.vouched.add(device!)
  }

  return { matrix, hermes, fetch }
}

let world: ReturnType<typeof fakeWorld>
let hermes: MatrixHermes
const store = () => createMatrix({ hermes: (id) => (id === 'main' ? hermes : null), pollMs: 5, connectMs: 400, vouchMs: 200 })
const form = { address: '@atlas:example.test', password: 'pw', name: 'Atlas' }

beforeEach(() => {
  world = fakeWorld()
  vi.stubGlobal('fetch', world.fetch)
  const peek = vi.fn(async (calls: [string, Record<string, unknown>?][]) =>
    calls.map(([method, params]) => {
      if (method === 'profiles.list') return { profiles: [{ name: 'default', ui_meta: world.hermes.meta }] }
      if (method === 'profiles.configure') Object.assign(world.hermes.meta, params?.ui_meta)
      return { ok: true }
    }),
  )
  hermes = Object.assign(createHermes({ id: 'main', name: 'Hermes', url: 'http://hermes.test:9119', source: 'saved', token: 'secret' }), { peek })
})
afterEach(() => vi.unstubAllGlobals())

const failure = async (p: Promise<unknown>) => {
  const error = await p.then(
    () => null,
    (e: unknown) => e,
  )
  expect(error).toBeInstanceOf(MatrixFail)
  const { message, field, needs, status } = error as MatrixFail
  return { message, field, needs, status }
}

describe('addresses and keys', () => {
  it('reads a Matrix address, servers, and recovery keys', () => {
    expect(parseAddress(' Atlas:Matrix.org ')).toEqual({ userId: '@atlas:matrix.org', domain: 'matrix.org' })
    expect(parseAddress('@bot:home.example:8448')?.domain).toBe('home.example:8448')
    expect(parseAddress('atlas')).toBeNull()
    expect(normalizeServer('matrix.example.org/')).toBe('https://matrix.example.org')
    expect(normalizeServer('http://10.0.0.5:8008')).toBe('http://10.0.0.5:8008')
    expect(normalizeServer('ftp://x')).toBeNull()

    const key = randomBytes(32)
    const written = encodeKey(key)
    expect(recoveryKeyBytes(written)?.equals(key)).toBe(true)
    expect(recoveryKeyBytes(written.replace(/ /g, ''))?.equals(key)).toBe(true)
    expect(recoveryKeyBytes(`${written.slice(0, -1)}${written.endsWith('a') ? 'b' : 'a'}`)).toBeNull()
    expect(recoveryKeyBytes('not a key')).toBeNull()
    expect(keyFits(key, storageCheck(key))).toBe(true)
    expect(keyFits(randomBytes(32), storageCheck(key))).toBe(false)
  })
})

describe('signing in', () => {
  it('finds the server from the address, and asks for it when it can’t', async () => {
    await expect(store().signIn('main', 'default', form)).resolves.toMatchObject({ userId: '@atlas:example.test', server: 'https://matrix.test' })
    world.matrix.wellKnown = false
    expect(await failure(store().signIn('main', 'default', form))).toMatchObject({ field: 'server', needs: 'server' })
    await expect(store().signIn('main', 'default', { ...form, server: 'matrix.test' })).resolves.toMatchObject({ server: 'https://matrix.test' })
  })

  it('says which field is wrong', async () => {
    expect(await failure(store().signIn('main', 'default', { ...form, password: 'nope' }))).toMatchObject({ field: 'password' })
    expect(await failure(store().signIn('main', 'default', { ...form, address: 'atlas' }))).toMatchObject({ field: 'address' })
    expect(await failure(store().signIn('main', 'default', { ...form, recoveryKey: 'abc' }))).toMatchObject({ field: 'recoveryKey' })
  })

  it('asks for the recovery key of an account a Matrix app set up, and signs that try out again', async () => {
    const key = randomBytes(32)
    world.matrix.users.get('@atlas:example.test')!.identity = { key }
    expect(await failure(store().signIn('main', 'default', form))).toMatchObject({ field: 'recoveryKey', needs: 'recoveryKey' })
    expect(world.matrix.loggedOut).toEqual(['DEV1'])
    expect(await failure(store().signIn('main', 'default', { ...form, recoveryKey: encodeKey(randomBytes(32)) }))).toMatchObject({
      field: 'recoveryKey',
      message: 'That recovery key doesn’t fit this account.',
    })
    await expect(store().signIn('main', 'default', { ...form, recoveryKey: encodeKey(key) })).resolves.toMatchObject({ userId: '@atlas:example.test' })
  })

  it('uses the recovery key Hermes kept for this agent without asking', async () => {
    const key = randomBytes(32)
    world.matrix.users.get('@atlas:example.test')!.identity = { key }
    world.hermes.env.set('MATRIX_RECOVERY_KEY', encodeKey(key))
    await expect(store().signIn('main', 'default', form)).resolves.toMatchObject({ userId: '@atlas:example.test' })
  })
})

describe('connecting', () => {
  it('saves the sign-in (never the password), waits for Hermes to vouch for itself, then invites the owner to an encrypted chat', async () => {
    const s = store()
    const { setup } = await s.signIn('main', 'default', form)
    const account = await s.connect('main', 'default', setup, '@me:example.test', 'Atlas')

    expect(account).toEqual({ userId: '@atlas:example.test', owner: '@me:example.test', room: expect.stringMatching(/^!room/) })
    const env = Object.fromEntries(world.hermes.env)
    expect(env).toMatchObject({
      MATRIX_HOMESERVER: 'https://matrix.test',
      MATRIX_ACCESS_TOKEN: expect.any(String),
      MATRIX_USER_ID: '@atlas:example.test',
      MATRIX_DEVICE_ID: 'DEV1',
      MATRIX_ALLOWED_USERS: '@me:example.test',
      MATRIX_E2EE_MODE: 'required',
      MATRIX_HOME_ROOM: account.room,
    })
    expect(Object.values(env)).not.toContain('pw')
    // The new account's recovery key moved into Hermes's settings, and the one-time file setting went.
    expect(recoveryKeyBytes(env.MATRIX_RECOVERY_KEY)).not.toBeNull()
    expect(env).not.toHaveProperty('MATRIX_RECOVERY_KEY_OUTPUT_FILE')

    const room = world.matrix.rooms.get(account.room)!
    expect(room).toMatchObject({ encrypted: true, direct: true })
    expect(room.members.get('@me:example.test')).toBe('invite')
    expect(world.matrix.displayNames.get('@atlas:example.test')).toBe('Atlas')
    expect(world.hermes.meta['murmur-matrix']).toEqual(account)

    // Hermes was told only once it could read what the owner sends.
    expect(world.matrix.vouched.has('DEV1')).toBe(true)
    await expect(s.joined('main', 'default')).resolves.toBe(false)
    room.members.set('@me:example.test', 'join')
    await expect(s.joined('main', 'default')).resolves.toBe(true)
  })

  it('stops at an owner who isn’t there, before anything changes', async () => {
    const s = store()
    const { setup } = await s.signIn('main', 'default', form)
    expect(await failure(s.connect('main', 'default', setup, '@nobody:example.test', 'Atlas'))).toMatchObject({ field: 'owner' })
    expect(await failure(s.connect('main', 'default', setup, '@atlas:example.test', 'Atlas'))).toMatchObject({ field: 'owner' })
    expect(world.hermes.env.size).toBe(0)
    // The sign-in is still good for the right address.
    await expect(s.connect('main', 'default', setup, '@me:example.test', 'Atlas')).resolves.toMatchObject({ owner: '@me:example.test' })
  })

  it('undoes everything when Hermes can’t vouch for its device', async () => {
    world.hermes.vouches = false
    const s = store()
    const { setup } = await s.signIn('main', 'default', form)
    expect(await failure(s.connect('main', 'default', setup, '@me:example.test', 'Atlas'))).toMatchObject({ status: 502, field: null })
    expect(world.hermes.matrix.enabled).toBe(false)
    expect([...world.hermes.env.keys()]).toEqual([])
    expect(world.matrix.loggedOut).toContain('DEV1')
    expect([...world.matrix.rooms.values()].every((r) => !r.members.has('@me:example.test'))).toBe(true)
  })

  it('goes back to the chat it already has with the owner when signing in again', async () => {
    const s = store()
    const first = await s.connect('main', 'default', (await s.signIn('main', 'default', form)).setup, '@me:example.test', 'Atlas')
    world.matrix.rooms.get(first.room)!.members.set('@me:example.test', 'join')
    const again = await s.connect('main', 'default', (await s.signIn('main', 'default', form)).setup, '@me:example.test', 'Atlas')
    expect(again.room).toBe(first.room)
    expect(world.matrix.rooms.size).toBe(1)
  })
})

describe('disconnecting', () => {
  it('turns Matrix off in Hermes, keeps the recovery key, leaves the chat and signs the device out', async () => {
    const s = store()
    const account = await s.connect('main', 'default', (await s.signIn('main', 'default', form)).setup, '@me:example.test', 'Atlas')
    await s.disconnect('main', 'default')
    expect(world.hermes.matrix.enabled).toBe(false)
    expect([...world.hermes.env.keys()]).toEqual(['MATRIX_RECOVERY_KEY'])
    expect(world.matrix.rooms.get(account.room)!.members.get('@atlas:example.test')).toBe('leave')
    expect(world.matrix.loggedOut).toContain('DEV1')
  })
})
