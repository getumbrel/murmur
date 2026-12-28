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
import { createFcm } from './fcm.ts'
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
let googled: Alert[]
let updated: Update[]
let answer: Answer
let keys: VapidKeys
const phone = device()

async function start(
  origin: string | null = ORIGIN,
  limit?: number,
  { apple = true, google = true, keyLimit, maxTracked }: { apple?: boolean; google?: boolean; keyLimit?: number; maxTracked?: number } = {},
) {
  const forwarder = createForwarder({
    origin: origin ?? undefined,
    limit,
    keyLimit,
    maxTracked,
    ...(apple && {
      deliver: async (alert: Alert) => {
        delivered.push(alert)
        return answer
      },
      update: async (update: Update) => {
        updated.push(update)
        return answer
      },
    }),
    ...(google && {
      fcm: async (alert: Alert) => {
        googled.push(alert)
        return answer
      },
    }),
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
  googled = []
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
    expect(delivered).toEqual([{ token, kid: 'k1', body, ttl: 60, topic: 'chat-c1', urgency: 'high' }])
    // An urgency that isn't one is as good as none.
    expect((await push(path, { headers: { urgency: 'now!' } })).status).toBe(201)
    expect(delivered[1].urgency).toBeUndefined()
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
    // Sender public key must be an uncompressed P-256 point (0x04), and ciphertext must fit in a single record.
    const valid = encrypt(phone.subscription(ORIGIN + path), Buffer.from('{"notification":{}}'))
    const badPrefix = Buffer.from(valid)
    badPrefix[21] = 0x02
    expect((await push(path, { body: badPrefix })).status).toBe(400)
    const tinyRecord = Buffer.from(valid)
    tinyRecord.writeUInt32BE(18, 16)
    expect((await push(path, { body: tinyRecord })).status).toBe(400)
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

  it('returns 413 cleanly when a chunked body without Content-Length exceeds MAX_BODY', async () => {
    await start()
    const port = (server.address() as net.AddressInfo).port
    const status = await new Promise<number>((resolve, reject) => {
      const req = http.request(
        {
          hostname: '127.0.0.1',
          port,
          method: 'POST',
          path,
          headers: {
            authorization: vapidAuthorization(ORIGIN + path, keys),
            'content-encoding': 'aes128gcm',
            'content-type': 'application/octet-stream',
            ttl: '3600',
            'transfer-encoding': 'chunked',
          },
        },
        (res) => {
          res.resume()
          res.on('end', () => resolve(res.statusCode ?? 0))
        },
      )
      req.on('error', reject)
      req.write(Buffer.alloc(1200, 0x04))
      req.write(Buffer.alloc(1200, 0x04))
      req.write(Buffer.alloc(1200, 0x04))
      req.end()
    })
    expect(status).toBe(413)
    expect(delivered).toEqual([])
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

describe('an address its app has left', () => {
  const leave = (to: string) => fetch(base + to, { method: 'DELETE' })

  it('is gone for the Murmur that still sends there, and only that one', async () => {
    await start()
    const google = `/fcm/${'Aa:-'.repeat(40)}`
    for (const door of [`/apns/${token}`, google]) {
      expect((await push(`${door}/old`)).status).toBe(201)
      expect((await leave(`${door}/old`)).status).toBe(204)
      expect((await push(`${door}/old`)).status).toBe(410)
      expect((await push(`${door}/new`)).status).toBe(201)
      // Said twice, it's as gone as it was.
      expect((await leave(`${door}/old`)).status).toBe(204)
      expect((await push(`${door}/old`)).status).toBe(410)
    }
    // Apple's token means the same in either case, and Google's doesn't.
    expect((await push(`/apns/${token.toUpperCase()}/old`)).status).toBe(410)
    expect((await push(`${google.replaceAll('Aa', 'aA')}/old`)).status).toBe(201)
    expect(delivered.map((d) => d.kid)).toEqual(['old', 'new'])
    expect(googled.map((d) => d.kid)).toEqual(['old', 'new', 'old'])
  })

  it('is only a note’s, and counts toward the limit', async () => {
    await start(ORIGIN, 2)
    expect((await leave(`/apns-live/${token}`)).status).toBe(404)
    expect((await leave('/')).status).toBe(404)
    expect((await leave(`/apns/${token}/k.1`)).status).toBe(404)
    expect((await leave(path)).status).toBe(204)
    expect((await leave(path)).status).toBe(204)
    const busy = await leave(path)
    expect([busy.status, busy.headers.get('retry-after')]).toEqual([429, '60'])
  })
})

describe('an Android phone’s door', () => {
  const fcmToken = 'dQw4w9WgXcQ:APA91b' + 'Ab9_-'.repeat(28)
  const at = `/fcm/${fcmToken}/k1`

  it('takes Google’s token and a key id, and hands the note to Google with the TTL, Topic and Urgency', async () => {
    await start()
    const body = encrypt(phone.subscription(ORIGIN + at), Buffer.from('{"notification":{"title":"Atlas"}}'))
    expect((await push(at, { body, headers: { ttl: '60', topic: 'chat-c1' } })).status).toBe(201)
    expect(googled).toEqual([{ token: fcmToken, kid: 'k1', body, ttl: 60, topic: 'chat-c1', urgency: 'high' }])
    expect(delivered).toEqual([])
    for (const to of [`/fcm/${'a'.repeat(63)}/k1`, `/fcm/${'a'.repeat(1025)}/k1`, `/fcm/${fcmToken.replace(':', '%3A')}/k1`, `/fcm/abc def${'a'.repeat(64)}/k1`, `/fcm/${fcmToken}/k.1`, `/fcm/${fcmToken}`]) {
      expect((await push(to)).status, to).toBe(404)
    }
    expect(googled).toHaveLength(1)
  })

  it('is checked and answered as Apple’s is', async () => {
    await start(ORIGIN, 2)
    expect((await push(at, { headers: { 'content-encoding': undefined } })).status).toBe(400)
    expect((await push(at, { audience: 'https://elsewhere.test' })).status).toBe(400)
    expect((await push(at, { body: encrypt(phone.subscription(ORIGIN + at), Buffer.alloc(MAX_BODY - 102, 'x')) })).status).toBe(413)
    answer = { status: 410 }
    expect((await push(at)).status).toBe(410)
    answer = { status: 429, retryAfter: 30 }
    const busy = await push(at)
    expect([busy.status, busy.headers.get('retry-after')]).toEqual([429, '30'])
    // Two a minute here: the third is the forwarder's own limit.
    expect((await push(at)).status).toBe(429)
    expect(googled).toHaveLength(2)
  })

  it('answers 501, not gone, on a forwarder without Google (and Apple’s doors likewise without Apple)', async () => {
    await start(ORIGIN, undefined, { google: false })
    expect((await push(at)).status).toBe(501)
    expect((await push()).status).toBe(201)
    stop()
    await start(ORIGIN, undefined, { apple: false })
    expect((await push()).status).toBe(501)
    expect((await live()).status).toBe(501)
    expect((await push(at)).status).toBe(201)
    expect([delivered.length, updated.length, googled.length]).toEqual([1, 0, 1])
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
    expect((await live(undefined, '{"state":"gone"}')).status).toBe(201)
    expect(updated.map((u) => u.state)).toEqual(['asking', 'done', 'working', 'gone'])
    expect(delivered).toEqual([])
  })

  it('takes sealed words and a time for a wait, and passes low urgency along', async () => {
    await start()
    const content = { state: 'waiting', sealed: 'a_-9'.repeat(256), until: Math.floor(Date.now() / 1000) + 86400 }
    expect((await live(undefined, JSON.stringify(content), { headers: { urgency: 'low' } })).status).toBe(201)
    expect(updated).toEqual([{ token, ...content, ttl: 300, urgency: 'low' }])
  })

  it('passes the question digest and revision through unchanged', async () => {
    await start()
    const content = { state: 'asking', sealed: 'abc', rev: 123, q: 'xgAqDuzF89gvhelM5ebOVw' }
    expect((await live(undefined, JSON.stringify(content))).status).toBe(201)
    expect(updated).toEqual([{ token, ...content, ttl: 300 }])
    for (const change of [{ q: 'short' }, { q: content.q + '=' }, { q: 'b'.repeat(22) }, { state: 'done' },
      { rev: -1 }, { rev: 1.2 }, { rev: '1' }, { rev: 2 ** 53 }]) {
      expect((await live(undefined, JSON.stringify({ ...content, ...change }))).status).toBe(400)
    }
  })

  it('keeps private words, starts and malformed updates out', async () => {
    await start()
    for (const body of [
      '',
      'asking',
      '{"state":"asking","sealed":"a/b="}',
      '{"state":"working","sealed":""}',
      '{"state":"done","sealed":1}',
      '{"state":"start"}',
      '{"state":"waiting"}',
      '{"state":"gone","until":1}',
      '{"state":"gone","sealed":"abc"}',
      '{"state":"waiting","until":1.5}',
      '{"state":"working","until":33}',
      '{"state":"waiting","until":"9"}',
      JSON.stringify({ state: 'asking', sealed: 'x'.repeat(1025) }),
      JSON.stringify({ state: 'waiting', until: Math.floor(Date.now() / 1000) + 90000 }),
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
    expect((await live(undefined, encrypt(phone.subscription(ORIGIN + path), Buffer.from('{"state":"asking"}')))).status).toBe(400)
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

  it('normalizes Host with uppercase or default :443 when origin is unset, and rejects malformed Host', async () => {
    await start(null)
    const port = (server.address() as net.AddressInfo).port
    const body = encrypt(phone.subscription(ORIGIN + path), Buffer.from('{"notification":{}}'))
    const raw = (host: string, audience = 'https://push.test') =>
      new Promise<number>((resolve, reject) => {
        const req = http.request(
          {
            hostname: '127.0.0.1',
            port,
            method: 'POST',
            path,
            headers: {
              host,
              authorization: vapidAuthorization(audience + path, keys),
              'content-encoding': 'aes128gcm',
              'content-type': 'application/octet-stream',
              'content-length': String(body.length),
              ttl: '3600',
            },
          },
          (res) => {
            res.resume()
            res.on('end', () => resolve(res.statusCode ?? 0))
          },
        )
        req.on('error', reject)
        req.end(body)
      })
    expect(await raw('PUSH.TEST:443')).toBe(201)
    expect(await raw('push.test:443')).toBe(201)
    expect(await raw('PUSH.TEST:8443', 'https://push.test:8443')).toBe(201)
    expect(await raw('user@push.test')).toBe(400)
    expect(await raw('push.test/evil')).toBe(400)
    expect(await raw('push.test:99999')).toBe(400)
  })

  it('wants ES256, and its claims in order', () => {
    const now = Date.UTC(2026, 11, 8)
    const header = vapidAuthorization(ORIGIN + path, keys, now)
    expect(signed(header, ORIGIN, now)).toBe(true)
    expect(signed(header.replace(/t=[^.]+/, `t=${Buffer.from('{"alg":"none"}').toString('base64url')}`), ORIGIN, now)).toBe(false)
    expect(signed(header, ORIGIN, now + 12 * 60 * 60 * 1000)).toBe(false)
    expect(signed('vapid t=a.b.c.d, k=x', ORIGIN, now)).toBe(false)
    expect(signed('vapid k=' + keys.publicKey + ', t=' + /t=([^,]+)/.exec(header)![1], ORIGIN, now)).toBe(true)
    // Non-base64url padding/characters and non-64-byte signatures are rejected.
    const jwt = /t=([^,]+)/.exec(header)![1]
    const [h, c, s] = jwt.split('.')
    expect(signed(`vapid t=${h}.${c}.${s}=, k=${keys.publicKey}`, ORIGIN, now)).toBe(false)
    expect(signed(`vapid t=${h}.${c}.${s.slice(0, -4)}, k=${keys.publicKey}`, ORIGIN, now)).toBe(false)
    expect(signed(`vapid t=${h}.${c}.${Buffer.alloc(70, 1).toString('base64url')}, k=${keys.publicKey}`, ORIGIN, now)).toBe(false)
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

  it('normalizes mixed-case APNs device and Live Activity tokens so case flips can’t bypass limits', async () => {
    await start(ORIGIN, 2)
    const upper = 'AB'.repeat(32)
    const mixed = 'Ab'.repeat(32)
    expect((await push(`/apns/${upper}/k1`)).status).toBe(201)
    expect((await push(`/apns/${mixed}/k1`)).status).toBe(201)
    expect((await push(`/apns/${token}/k1`)).status).toBe(429)
    expect(delivered.map((a) => a.token)).toEqual([token, token])

    const liveUpper = 'CD'.repeat(80)
    const liveLower = 'cd'.repeat(80)
    expect((await live(`/apns-live/${liveUpper}`)).status).toBe(201)
    expect((await live(`/apns-live/${liveLower}`)).status).toBe(201)
    expect((await live(`/apns-live/${liveUpper}`)).status).toBe(429)
    expect(updated.map((u) => u.token)).toEqual([liveLower, liveLower])
  })

  it('does not count malformed or oversized bodies against a device’s rate limit', async () => {
    await start(ORIGIN, 2)
    for (let i = 0; i < 5; i++) {
      expect((await push(path, { body: Buffer.alloc(0) })).status).toBe(400)
      expect((await push(path, { body: Buffer.alloc(120, 0xff) })).status).toBe(400)
      expect((await live(undefined, '{"state":"invalid"}')).status).toBe(400)
    }
    expect((await push()).status).toBe(201)
    expect((await push()).status).toBe(201)
    expect((await push()).status).toBe(429)
  })

  it('enforces per-(token, kid) fairness so one Murmur can’t starve another sharing the same phone', async () => {
    await start(ORIGIN, 4, { keyLimit: 2 })
    // k1 hits its per-key limit of 2; further k1 requests get 429 and do not burn the device's remaining budget.
    expect((await push(`/apns/${token}/k1`)).status).toBe(201)
    expect((await push(`/apns/${token}/k1`)).status).toBe(201)
    expect((await push(`/apns/${token}/k1`)).status).toBe(429)
    expect((await push(`/apns/${token}/k1`)).status).toBe(429)
    // k2 on the same device still gets its full share up to the device ceiling of 4.
    expect((await push(`/apns/${token}/k2`)).status).toBe(201)
    expect((await push(`/apns/${token}/k2`)).status).toBe(201)
    expect((await push(`/apns/${token}/k2`)).status).toBe(429)
    // A third key k3 is stopped by the per-device ceiling of 4.
    expect((await push(`/apns/${token}/k3`)).status).toBe(429)
    expect(delivered).toHaveLength(4)
  })

  it('caps tracked buckets in memory via FIFO eviction', async () => {
    // 4 tracked entries = 2 devices (each device+kid uses 2 buckets).
    await start(ORIGIN, 1, { maxTracked: 4 })
    const t1 = '11'.repeat(32)
    const t2 = '22'.repeat(32)
    const t3 = '33'.repeat(32)
    expect((await push(`/apns/${t1}/k1`)).status).toBe(201)
    expect((await push(`/apns/${t1}/k1`)).status).toBe(429)
    // Adding t2 and t3 exceeds maxTracked (4) and evicts t1's oldest buckets.
    expect((await push(`/apns/${t2}/k1`)).status).toBe(201)
    expect((await push(`/apns/${t3}/k1`)).status).toBe(201)
    expect((await push(`/apns/${t3}/k1`)).status).toBe(429)
    expect((await push(`/apns/${t1}/k1`)).status).toBe(201)
  })
})

describe('from Murmur’s server to Apple and Google', () => {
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

  it('carries a note the device alone can read, and the device is forgotten once it has left, or Apple says it’s gone', async () => {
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
    const signUp = async (to: string) => {
      const res = await realFetch(`${at}/murmur/notifications/devices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'https://umbrel.local' },
        body: JSON.stringify({ subscription: phone.subscription(ORIGIN + to) }),
      })
      return ((await res.json()) as { device: string }).device
    }
    const forgotten = (device: string) =>
      vi.waitFor(async () => expect(await (await realFetch(`${at}/murmur/notifications?device=${device}`)).json()).toMatchObject({ known: false }))
    const id = await signUp(path)
    expect(tell).toBeDefined()

    const note: Note = { title: 'Atlas', body: 'Booked the 9:40 to Lisbon ✓', tag: 'murmur:chat:c1', href: '/chat/atlas/c1', from: ['atlas'] }
    tell!({ kind: 'note', note })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    const [{ headers, payload }] = sent
    expect(headers).toMatchObject({ ':path': `/3/device/${token}`, 'apns-push-type': 'alert', 'apns-priority': '10', 'apns-topic': 'com.umbrel.murmur' })
    expect(Number(headers['apns-expiration'])).toBeGreaterThan(Date.now() / 1000 + 23 * 60 * 60)
    expect(payload.aps).toEqual({ alert: { title: 'Murmur', body: 'Something new from your agents.' }, 'mutable-content': 1, sound: 'murmur.caf' })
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

    // The app has forgotten this Murmur, which hears of it by its next note: that goes no further than the forwarder.
    await fetch(ORIGIN + path, { method: 'DELETE' })
    tell!({ kind: 'note', note: { ...note, body: 'And the hotel.' } })
    await forgotten(id)
    expect(sent).toHaveLength(1)

    // It comes back, with new keys, and Apple says the device is gone: so does the forwarder, and Murmur forgets it.
    const back = await signUp(`/apns/${token}/k2`)
    tell!({ kind: 'note', note: { ...note, body: 'And a table for two.' } })
    await forgotten(back)
    expect(sent).toHaveLength(2)
  })

  it('carries a note to Google the device alone can read, and the device is forgotten once Google says it’s gone', async () => {
    dir = mkdtempSync(join(tmpdir(), 'murmur-push-'))
    useEnv({ DATA_DIR: dir, HERMES_URL: 'http://hermes.test:9119' })
    reload()

    // A stand-in Google, which signs the forwarder in, takes the first note, and says the token is gone for the second.
    const sent: { headers: http.IncomingHttpHeaders; message: Record<string, any> }[] = []
    const google = http.createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => chunks.push(chunk))
      req.on('end', () => {
        if (req.url === '/token') return void res.writeHead(200, { 'content-type': 'application/json' }).end('{"access_token":"ya29.t","expires_in":3599}')
        sent.push({ headers: req.headers, message: JSON.parse(Buffer.concat(chunks).toString()).message })
        if (sent.length === 1) return void res.writeHead(200).end('{}')
        res.writeHead(404, { 'content-type': 'application/json' }).end('{"error":{"code":404,"status":"NOT_FOUND","details":[{"@type":"type.googleapis.com/google.firebase.fcm.v1.FcmError","errorCode":"UNREGISTERED"}]}}')
      })
    })
    await new Promise<void>((done) => google.listen(0, '127.0.0.1', done))
    const googleAt = `http://127.0.0.1:${(google.address() as net.AddressInfo).port}`
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const fcm = createFcm({
      origin: googleAt,
      key: JSON.stringify({ project_id: 'murmur-test', client_email: 'f@murmur-test.iam.gserviceaccount.com', private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(), token_uri: `${googleAt}/token` }),
    })
    const forwarder = createForwarder({ origin: ORIGIN, fcm: fcm.send })
    server = http.createServer((req, res) => void forwarder.handle(req, res))
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    stop = () => {
      forwarder.stop()
      server.close()
      google.close()
    }
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', (url: string | URL | Request, init?: RequestInit) =>
      realFetch(typeof url === 'string' && url.startsWith(ORIGIN) ? base + url.slice(ORIGIN.length) : url, init),
    )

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

    // The Android app signs up as the iPhone app does, with the forwarder's address for its Google token.
    const fcmToken = 'dQw4w9WgXcQ:APA91b' + 'Ab9_-'.repeat(28)
    const signUp = await realFetch(`${at}/murmur/notifications/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://umbrel.local' },
      body: JSON.stringify({ subscription: phone.subscription(`${ORIGIN}/fcm/${fcmToken}/k7`) }),
    })
    const { device: id } = (await signUp.json()) as { device: string }

    const note: Note = { title: 'Atlas', body: 'Booked the 9:40 to Lisbon ✓', tag: 'murmur:chat:c1', href: '/chat/atlas/c1', from: ['atlas'] }
    tell!({ kind: 'note', note })
    await vi.waitFor(() => expect(sent).toHaveLength(1))
    const [{ headers, message }] = sent
    expect(headers.authorization).toBe('Bearer ya29.t')
    expect(message).toMatchObject({ token: fcmToken, data: { k: 'k7' }, android: { priority: 'HIGH', ttl: expect.stringMatching(/^\d+s$/) } })
    expect(Number(message.android.ttl.slice(0, -1))).toBeGreaterThan(23 * 60 * 60)
    // Google sees nothing of the note but its ciphertext, and nothing it would show by itself.
    expect(Object.keys(message)).toEqual(['token', 'data', 'android'])
    expect(JSON.stringify(message)).not.toMatch(/Atlas|Lisbon|chat/)
    const { notification } = JSON.parse(decrypt(Buffer.from(message.data.m, 'base64url'), phone))
    expect(notification).toMatchObject({ title: 'Atlas', body: 'Booked the 9:40 to Lisbon ✓', tag: 'murmur:chat:c1', data: { href: '/chat/atlas/c1' } })

    tell!({ kind: 'note', note: { ...note, body: 'And the hotel.' } })
    await vi.waitFor(async () => {
      const known = await (await realFetch(`${at}/murmur/notifications?device=${id}`)).json()
      expect(known).toMatchObject({ known: false })
    })
    expect(sent).toHaveLength(2)
  })
})
