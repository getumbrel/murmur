import { createDecipheriv, createECDH, generateKeyPairSync, hkdfSync, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import http2 from 'node:http2'
import type net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Note } from '../shared/notes.ts'
import { useEnv } from '../server/config.ts'
import { reload } from '../server/connection.ts'
import { createNotifications } from '../server/notifications.ts'
import type { Moment } from '../server/watch.ts'
import { encrypt, generateVapidKeys, vapidAuthorization, type Subscription, type VapidKeys } from '../server/web-push.ts'
import { createApns, type Alert, type Answer, type Update } from './apns.ts'
import { createForwarder, MAX_BODY, MAX_LIVE_BODY, signed } from './forwarder.ts'

// The forwarder as Murmur's server meets it, through a real HTTP server: what
// it takes, what it turns away, and, at the end, a note from Murmur's own
// server code reaching a stand-in Apple, still readable only by the device.

const ORIGIN = 'https://push.test'
const token = 'ab'.repeat(32)
const path = `/apns/${token}/k1`

/** A device's side, as the app makes it: a key pair and a secret. */
function device() {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = randomBytes(16)
  const subscription = (endpoint: string): Subscription => ({ endpoint, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') } })
  return { ecdh, auth, subscription }
}

/** `encrypt` (server/web-push.ts) undone, as the app's notification extension does it. */
function decrypt(body: Buffer, { ecdh, auth }: ReturnType<typeof device>) {
  const salt = body.subarray(0, 16)
  const sender = body.subarray(21, 21 + body.readUInt8(20))
  const hkdf = (ikm: Buffer, salt: Buffer, info: string | Buffer, n: number) => Buffer.from(hkdfSync('sha256', ikm, salt, info, n))
  const ikm = hkdf(ecdh.computeSecret(sender), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), sender]), 32)
  const sealed = body.subarray(21 + sender.length)
  const decipher = createDecipheriv('aes-128-gcm', hkdf(ikm, salt, 'Content-Encoding: aes128gcm\0', 16), hkdf(ikm, salt, 'Content-Encoding: nonce\0', 12))
  decipher.setAuthTag(sealed.subarray(-16))
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()])
  expect(plain.at(-1)).toBe(2)
  return plain.subarray(0, -1).toString()
}

let server: http.Server
let base: string
let stop: () => void
let delivered: Alert[]
let updated: Update[]
let answer: Answer
let keys: VapidKeys
const phone = device()

async function start(origin: string | null = ORIGIN, limit?: number) {
  const forwarder = createForwarder({
    origin: origin ?? undefined,
    limit,
    deliver: async (alert) => {
      delivered.push(alert)
      return answer
    },
    update: async (update) => {
      updated.push(update)
      return answer
    },
  })
  server = http.createServer((req, res) => void forwarder.handle(req, res))
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  stop = () => {
    forwarder.stop()
    server.close()
  }
}

/** A push as Murmur's server sends one (sendPush), with anything changed that a test says. */
function push(to = path, { headers = {}, body = encrypt(phone.subscription(ORIGIN + to), Buffer.from('{"notification":{}}')), now = Date.now(), audience = ORIGIN } = {} as { headers?: Record<string, string | undefined>; body?: Buffer; now?: number; audience?: string }) {
  const all: Record<string, string | undefined> = {
    authorization: vapidAuthorization(audience + to, keys, now),
    'content-encoding': 'aes128gcm',
    'content-type': 'application/octet-stream',
    ttl: '3600',
    urgency: 'high',
    ...headers,
  }
  return fetch(base + to, { method: 'POST', headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<string, string>, body })
}

/** A Live Activity's state as Murmur's server sends it (sendState), with anything changed that a test says. */
function live(to = `/apns-live/${token}`, body: string | Buffer = '{"state":"asking"}', { headers = {}, now = Date.now(), audience = ORIGIN } = {} as { headers?: Record<string, string | undefined>; now?: number; audience?: string }) {
  const all: Record<string, string | undefined> = { authorization: vapidAuthorization(audience + to, keys, now), 'content-type': 'application/json', ttl: '300', ...headers }
  return fetch(base + to, { method: 'POST', headers: Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined)) as Record<string, string>, body })
}

beforeEach(() => {
  delivered = []
  updated = []
  answer = { status: 201 }
  keys = generateVapidKeys()
})

afterEach(() => stop?.())

describe('the route', () => {
  it('says what it is at /', async () => {
    await start()
    const res = await fetch(base + '/')
    expect(res.status).toBe(200)
    expect(await res.text()).toMatch(/^Murmur’s notification forwarder/)
  })

  it('takes a device token and a key id, and nothing else', async () => {
    await start()
    for (const to of [
      `/apns/${'a'.repeat(63)}/k1`,
      `/apns/${'a'.repeat(201)}/k1`,
      `/apns/${'g'.repeat(64)}/k1`,
      `/apns/${token}/${'k'.repeat(33)}`,
      `/apns/${token}/k.1`,
      `/apns/${token}`,
      `/fcm/${token}/k1`,
    ]) {
      expect((await push(to)).status, to).toBe(404)
    }
    expect((await fetch(base + path)).status).toBe(404)
    expect((await push(`/apns/${'A1'.repeat(100)}/Key_1-x`)).status).toBe(201)
    expect(delivered).toHaveLength(1)
  })

  it('hands on the body as it came, with the device, key, TTL and Topic', async () => {
    await start()
    const body = encrypt(phone.subscription(ORIGIN + path), Buffer.from('{"notification":{"title":"Atlas"}}'))
    const res = await push(path, { body, headers: { ttl: '60', topic: 'chat-c1' } })
    expect(res.status).toBe(201)
    expect(delivered).toEqual([{ token, kid: 'k1', body, ttl: 60, topic: 'chat-c1' }])
  })

  it('turns away what isn’t a Web Push request', async () => {
    await start()
    expect((await push(path, { headers: { 'content-encoding': undefined } })).status).toBe(400)
    expect((await push(path, { headers: { 'content-encoding': 'aesgcm' } })).status).toBe(400)
    expect((await push(path, { headers: { ttl: undefined } })).status).toBe(400)
    expect((await push(path, { headers: { ttl: '-1' } })).status).toBe(400)
    expect((await push(path, { headers: { topic: 'not a topic!' } })).status).toBe(400)
    expect((await push(path, { body: Buffer.alloc(0) })).status).toBe(400)
    expect((await push(path, { body: Buffer.alloc(120, 0xff) })).status).toBe(400)
    expect(delivered).toEqual([])
  })

  it('turns away a body longer than Apple can carry', async () => {
    await start()
    const longest = encrypt(phone.subscription(ORIGIN + path), Buffer.alloc(MAX_BODY - 103, 'x'))
    expect(longest).toHaveLength(MAX_BODY)
    expect((await push(path, { body: longest })).status).toBe(201)
    const longer = encrypt(phone.subscription(ORIGIN + path), Buffer.alloc(MAX_BODY - 102, 'x'))
    expect((await push(path, { body: longer })).status).toBe(413)
    expect(delivered).toHaveLength(1)
  })

  it('answers as Apple did, in a push service’s words', async () => {
    await start()
    answer = { status: 410 }
    expect((await push()).status).toBe(410)
    answer = { status: 429, retryAfter: 60 }
    const busy = await push()
    expect([busy.status, busy.headers.get('retry-after')]).toEqual([429, '60'])
    answer = { status: 503 }
    expect((await push()).status).toBe(503)
  })
})

describe('a Live Activity’s door', () => {
  it('takes the activity’s token and hands on its state, with the TTL', async () => {
    await start()
    expect((await live()).status).toBe(201)
    expect(updated).toEqual([{ token, state: 'asking', ttl: 300 }])
    for (const to of [`/apns-live/${'a'.repeat(63)}`, `/apns-live/${'a'.repeat(401)}`, `/apns-live/${'g'.repeat(64)}`, `/apns-live/${token}/k1`, '/apns-live/']) {
      expect((await live(to)).status, to).toBe(404)
    }
    expect((await fetch(`${base}/apns-live/${token}`)).status).toBe(404)
    expect((await live(`/apns-live/${'Ab'.repeat(200)}`, '{"state":"done"}')).status).toBe(201)
    expect((await live(undefined, '{"state":"working"}')).status).toBe(201)
    expect(updated.map((u) => u.state)).toEqual(['asking', 'done', 'working'])
    expect(delivered).toEqual([])
  })

  it('lets nothing by but the one word', async () => {
    await start()
    for (const body of [
      '',
      'asking',
      '"asking"',
      'null',
      '[{"state":"asking"}]',
      '{"state":"sleeping"}',
      '{"state":["asking"]}',
      '{"State":"asking"}',
      '{"state":"asking","title":"Heat pump"}',
      '{"state":"asking","__proto__":{}}',
    ]) {
      expect((await live(undefined, body)).status, body).toBe(400)
    }
    // A note's worth, sealed or not, is too long to be the word.
    expect((await live(undefined, encrypt(phone.subscription(ORIGIN + path), Buffer.from('{"state":"asking"}')))).status).toBe(413)
    expect((await live(undefined, `{"state":"asking"${' '.repeat(MAX_LIVE_BODY - 17)}}`)).status).toBe(413)
    expect(updated).toEqual([])
    expect((await live(undefined, `{"state":"asking"${' '.repeat(MAX_LIVE_BODY - 18)}}`)).status).toBe(201)
  })

  it('is signed, limited and answered as the other door is', async () => {
    await start(ORIGIN, 2)
    expect((await live(undefined, undefined, { headers: { authorization: undefined } })).status).toBe(400)
    expect((await live(undefined, undefined, { audience: 'https://elsewhere.test' })).status).toBe(400)
    expect((await live(undefined, undefined, { now: Date.now() - 13 * 60 * 60 * 1000 })).status).toBe(400)
    expect((await live(undefined, undefined, { headers: { ttl: undefined } })).status).toBe(400)
    answer = { status: 410 }
    expect((await live()).status).toBe(410)
    answer = { status: 201 }
    expect((await live()).status).toBe(201)
    expect((await live()).status).toBe(429)
    expect(updated).toHaveLength(2)
  })
})

describe('the signature', () => {
  it('is Murmur’s VAPID, for this forwarder, current, by the key it names', async () => {
    await start()
    expect((await push()).status).toBe(201)
    const hour = 60 * 60 * 1000
    // Signed 13 hours ago, so expired an hour ago; and good for 25 hours, more than a push service takes.
    expect((await push(path, { now: Date.now() - 13 * hour })).status).toBe(400)
    expect((await push(path, { now: Date.now() + 13 * hour })).status).toBe(400)
    expect((await push(path, { audience: 'https://elsewhere.test' })).status).toBe(400)
    const other = generateVapidKeys()
    const forged = vapidAuthorization(ORIGIN + path, keys).replace(/k=.+$/, `k=${other.publicKey}`)
    expect((await push(path, { headers: { authorization: forged } })).status).toBe(400)
    expect((await push(path, { headers: { authorization: undefined } })).status).toBe(400)
    expect((await push(path, { headers: { authorization: vapidAuthorization(ORIGIN + path, keys).replace(/^vapid/, 'WebPush') } })).status).toBe(400)
    expect(delivered).toHaveLength(1)
  })

  it('takes the request’s own host, over https, when it isn’t told its address', async () => {
    await start(null)
    expect((await push(path, { audience: base.replace('http:', 'https:') })).status).toBe(201)
    expect((await push(path, { audience: base })).status).toBe(400)
  })

  it('wants ES256, and its claims in order', () => {
    const now = Date.UTC(2026, 11, 8)
    const header = vapidAuthorization(ORIGIN + path, keys, now)
    expect(signed(header, ORIGIN, now)).toBe(true)
    expect(signed(header.replace(/t=[^.]+/, `t=${Buffer.from('{"alg":"none"}').toString('base64url')}`), ORIGIN, now)).toBe(false)
    expect(signed(header, ORIGIN, now + 12 * 60 * 60 * 1000)).toBe(false)
    expect(signed('vapid t=a.b.c.d, k=x', ORIGIN, now)).toBe(false)
    expect(signed('vapid k=' + keys.publicKey + ', t=' + /t=([^,]+)/.exec(header)![1], ORIGIN, now)).toBe(true)
  })
})

describe('the limit', () => {
  it('is per device, a minute at a time', async () => {
    await start(ORIGIN, 3)
    for (let i = 0; i < 3; i++) expect((await push()).status).toBe(201)
    const over = await push()
    expect(over.status).toBe(429)
    expect(Number(over.headers.get('retry-after'))).toBeGreaterThan(0)
    expect(Number(over.headers.get('retry-after'))).toBeLessThanOrEqual(60)
    expect((await push(`/apns/${'cd'.repeat(32)}/k1`)).status).toBe(201)
    expect(delivered).toHaveLength(4)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000)
    expect((await push(path, { now })).status).toBe(201)
    vi.restoreAllMocks()
  })
})

describe('from Murmur’s server to Apple', () => {
  let dir: string
  let apple: http2.Http2Server
  let notifications: ReturnType<typeof createNotifications>
  let murmur: http.Server

  afterEach(() => {
    notifications?.stop()
    murmur?.close()
    apple?.close()
    vi.unstubAllGlobals()
    useEnv(process.env)
    rmSync(dir, { recursive: true, force: true })
  })

  it('carries a note the device alone can read, and the device is forgotten once Apple says it’s gone', async () => {
    dir = mkdtempSync(join(tmpdir(), 'murmur-push-'))
    useEnv({ DATA_DIR: dir, HERMES_URL: 'http://hermes.test:9119' })
    reload()

    // A stand-in Apple, which answers the first note and says the device is gone for the second.
    const sent: { headers: http2.IncomingHttpHeaders; payload: Record<string, any> }[] = []
    apple = http2.createServer()
    apple.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
      const chunks: Buffer[] = []
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      stream.on('end', () => {
        sent.push({ headers, payload: JSON.parse(Buffer.concat(chunks).toString()) })
        stream.respond({ ':status': sent.length === 1 ? 200 : 410 })
        stream.end(sent.length === 1 ? undefined : '{"reason":"Unregistered"}')
      })
    })
    await new Promise<void>((done) => apple.listen(0, '127.0.0.1', done))
    const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    const apns = createApns({
      origin: `http://127.0.0.1:${(apple.address() as net.AddressInfo).port}`,
      key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
      keyId: 'KEY1234567',
      teamId: 'TEAM123456',
      topic: 'com.umbrel.murmur',
    })
    const forwarder = createForwarder({ origin: ORIGIN, deliver: apns.send, update: apns.update })
    server = http.createServer((req, res) => void forwarder.handle(req, res))
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    stop = () => {
      forwarder.stop()
      apns.close()
      server.close()
    }
    // Murmur's server reaches the forwarder at its https address; here that's this test's server.
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', (url: string | URL | Request, init?: RequestInit) =>
      realFetch(typeof url === 'string' && url.startsWith(ORIGIN) ? base + url.slice(ORIGIN.length) : url, init),
    )

    // Murmur's server, with its real sendPush, and Hermes watched by a stand-in.
    let tell: ((moment: Moment) => void) | undefined
    notifications = createNotifications({
      file: () => join(dir, 'notifications.json'),
      watch: (_hermes, onMoment) => ((tell = onMoment), { stop: () => (tell = undefined) }),
    })
    murmur = http.createServer(async (req, res) => {
      if (!(await notifications.handle(req, res, new URL(req.url!, 'http://x').pathname))) res.writeHead(404).end()
    })
    await new Promise<void>((done) => murmur.listen(0, '127.0.0.1', done))
    const at = `http://127.0.0.1:${(murmur.address() as net.AddressInfo).port}`

    // The app signs up as a browser would, with the forwarder's address for this device.
    const signUp = await realFetch(`${at}/murmur/notifications/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://umbrel.local' },
      body: JSON.stringify({ subscription: phone.subscription(ORIGIN + path) }),
    })
    const { device: id } = (await signUp.json()) as { device: string }
    expect(tell).toBeDefined()

    const note: Note = { title: 'Atlas', body: 'Booked the 9:40 to Lisbon ✓', tag: 'murmur:chat:c1', href: '/chat/atlas/c1' }
    tell!({ kind: 'note', note })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    const [{ headers, payload }] = sent
    expect(headers).toMatchObject({ ':path': `/3/device/${token}`, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-topic': 'com.umbrel.murmur' })
    expect(Number(headers['apns-expiration'])).toBeGreaterThan(Date.now() / 1000 + 23 * 60 * 60)
    expect(payload.aps).toEqual({ alert: { title: 'Murmur', body: 'Something new from your agents.' }, 'mutable-content': 1, sound: 'default' })
    expect(payload.k).toBe('k1')
    // Nothing of the note shows outside the ciphertext.
    expect(JSON.stringify(payload)).not.toMatch(/Atlas|Lisbon|chat/)

    const { notification } = JSON.parse(decrypt(Buffer.from(payload.m, 'base64url'), phone))
    expect(notification).toMatchObject({
      title: 'Atlas',
      body: 'Booked the 9:40 to Lisbon ✓',
      tag: 'murmur:chat:c1',
      navigate: expect.stringMatching(/^https:\/\/umbrel\.local\/chat\/atlas\/c1\?hermes=/),
      data: { id: expect.any(String), href: '/chat/atlas/c1', hermes: expect.any(String) },
    })

    // Apple says the device is gone: so does the forwarder, and Murmur forgets it.
    tell!({ kind: 'note', note: { ...note, body: 'And the hotel.' } })
    await vi.waitFor(async () => {
      const known = await (await realFetch(`${at}/murmur/notifications?device=${id}`)).json()
      expect(known).toMatchObject({ known: false })
    })
    expect(sent).toHaveLength(2)
  })
})
