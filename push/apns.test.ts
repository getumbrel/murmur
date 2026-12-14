import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createVerify, generateKeyPairSync } from 'node:crypto'
import http2 from 'node:http2'
import type net from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { answerFor, createApns, createSimulator, livePayloadFor, payloadFor, type Alert } from './apns.ts'
import { MAX_BODY } from './forwarder.ts'

// Apple's side, against a stand-in Apple over HTTP/2 (without TLS, as only the
// address differs), and a simulator's, against a stand-in xcrun.

const token = 'ab'.repeat(32)
const alert = (more: Partial<Alert> = {}): Alert => ({ token, kid: 'k1', body: Buffer.from('sealed'), ttl: 3600, ...more })

const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const key = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
const b = (text: string) => Buffer.from(text, 'base64url')

type Seen = { headers: http2.IncomingHttpHeaders; body: string }
let apple: http2.Http2Server
let origin: string
let seen: Seen[]
let sessions: number
let answer: () => { status: number; reason?: string }

beforeAll(async () => {
  apple = http2.createServer()
  apple.on('session', () => sessions++)
  apple.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
    const chunks: Buffer[] = []
    stream.on('data', (chunk: Buffer) => chunks.push(chunk))
    stream.on('end', () => {
      seen.push({ headers, body: Buffer.concat(chunks).toString() })
      const { status, reason } = answer()
      stream.respond({ ':status': status, 'content-type': 'application/json' })
      stream.end(reason ? JSON.stringify({ reason }) : undefined)
    })
  })
  await new Promise<void>((done) => apple.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${(apple.address() as net.AddressInfo).port}`
})

afterAll(() => apple.close())

beforeEach(() => {
  seen = []
  sessions = 0
  answer = () => ({ status: 200 })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

describe('what Apple is sent', () => {
  it('is an alert in Murmur’s own words, carrying the note as it came and the key it’s for', () => {
    expect(JSON.parse(payloadFor({ body: Buffer.from([1, 2, 250]), kid: 'k1' }))).toEqual({
      aps: { alert: { title: 'Murmur', body: 'Something new from your agents.' }, 'mutable-content': 1, sound: 'murmur.caf' },
      m: 'AQL6',
      k: 'k1',
    })
  })

  it('fits in Apple’s 4 KB with the longest body the forwarder takes', () => {
    const payload = payloadFor({ body: Buffer.alloc(MAX_BODY, 255), kid: 'k'.repeat(32) })
    expect(Buffer.byteLength(payload)).toBeLessThanOrEqual(4096)
  })

  it('goes at once, as an alert for the app, expiring with the push, signed with a provider token', async () => {
    const apns = createApns({ origin, key, keyId: 'KEY1234567', teamId: 'TEAM123456', topic: 'com.umbrel.murmur' })
    const now = Date.now()
    expect(await apns.send(alert({ topic: 'chat-c1' }))).toEqual({ status: 201 })
    const [{ headers, body }] = seen
    expect(headers).toMatchObject({
      ':method': 'POST',
      ':path': `/3/device/${token}`,
      'apns-push-type': 'alert',
      'apns-topic': 'com.umbrel.murmur',
      'apns-priority': '10',
      'apns-collapse-id': 'chat-c1',
    })
    expect(Number(headers['apns-expiration'])).toBeCloseTo(Math.floor(now / 1000) + 3600, -1)
    expect(JSON.parse(body)).toMatchObject({ m: Buffer.from('sealed').toString('base64url'), k: 'k1' })

    const [head, claims, signature] = String(headers.authorization).replace(/^bearer /, '').split('.')
    expect(JSON.parse(b(head).toString())).toEqual({ alg: 'ES256', kid: 'KEY1234567' })
    expect(JSON.parse(b(claims).toString())).toEqual({ iss: 'TEAM123456', iat: expect.closeTo(now / 1000, -1) })
    expect(createVerify('SHA256').update(`${head}.${claims}`).verify({ key: publicKey, dsaEncoding: 'ieee-p1363' }, b(signature))).toBe(true)
    apns.close()
  })

  it('says 0 for a push that’s now or never, and no collapse id without a Topic', async () => {
    const apns = createApns({ origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    await apns.send(alert({ ttl: 0 }))
    expect(seen[0].headers['apns-expiration']).toBe('0')
    expect(seen[0].headers['apns-collapse-id']).toBeUndefined()
    apns.close()
  })
})

describe('what a Live Activity is sent', () => {
  it('is its state alone: an update that goes stale in a quarter of an hour, or an end that stays as long', () => {
    const now = Date.UTC(2026, 11, 8, 12)
    const at = now / 1000
    expect(JSON.parse(livePayloadFor('asking', now))).toEqual({ aps: { timestamp: at, event: 'update', 'content-state': { state: 'asking' }, 'stale-date': at + 900 } })
    expect(JSON.parse(livePayloadFor('working', now))).toEqual({ aps: { timestamp: at, event: 'update', 'content-state': { state: 'working' }, 'stale-date': at + 900 } })
    expect(JSON.parse(livePayloadFor('gone', now, at))).toEqual({ aps: { timestamp: at + 1, event: 'end', 'content-state': { state: 'gone' }, 'dismissal-date': at } })
    expect(JSON.parse(livePayloadFor('done', now))).toEqual({ aps: { timestamp: at, event: 'end', 'content-state': { state: 'done' }, 'dismissal-date': at + 900 } })
    expect(JSON.parse(livePayloadFor('done', now, at))).toEqual({ aps: { timestamp: at + 1, event: 'end', 'content-state': { state: 'done' }, 'dismissal-date': at + 901 } })
  })

  it('monotonically advances Live Activity timestamps per activity token within the same wall-clock second', async () => {
    const apns = createApns({ origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    const liveA = 'cd'.repeat(80)
    const liveB = 'ef'.repeat(80)
    const frozen = Date.UTC(2026, 11, 8, 12, 0, 0, 250)
    vi.spyOn(Date, 'now').mockReturnValue(frozen)
    expect(await apns.update({ token: liveA, state: 'asking', ttl: 300 })).toEqual({ status: 201 })
    expect(await apns.update({ token: liveA, state: 'done', ttl: 300 })).toEqual({ status: 201 })
    expect(await apns.update({ token: liveB, state: 'working', ttl: 300 })).toEqual({ status: 201 })
    // Delivered newest first, then the delayed question. The timestamp
    // that wins still belongs to the end, even with the clock frozen.
    const [end, late] = seen.slice(0, 2).reverse().map((s) => JSON.parse(s.body).aps)
    expect(end.timestamp > late.timestamp ? end : late).toMatchObject({
      event: 'end', 'content-state': { state: 'done' },
    })
    const timestamps = seen.map((s) => JSON.parse(s.body).aps.timestamp as number)
    expect(timestamps).toEqual([Math.floor(frozen / 1000), Math.floor(frozen / 1000) + 1, Math.floor(frozen / 1000)])
    apns.close()
  })

  it('lets a quiet wait go stale a quarter hour after its time', async () => {
    const apns = createApns({ origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    const content = { state: 'waiting' as const, until: Math.floor(Date.now() / 1000) + 600, sealed: 'abc_DEF' }
    await apns.update({ token: 'ab'.repeat(80), ...content, ttl: 300, urgency: 'low' })
    expect(seen[0].headers['apns-priority']).toBe('5')
    expect(JSON.parse(seen[0].body).aps).toMatchObject({ event: 'update', 'content-state': content, 'stale-date': content.until + 900 })
    apns.close()
  })

  it('goes at once, to the activity’s token, as a Live Activity of the app’s', async () => {
    const apns = createApns({ origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    const live = 'cd'.repeat(80)
    const now = Date.now()
    expect(await apns.update({ token: live, state: 'done', ttl: 300 })).toEqual({ status: 201 })
    const [{ headers, body }] = seen
    expect(headers).toMatchObject({
      ':path': `/3/device/${live}`,
      'apns-push-type': 'liveactivity',
      'apns-topic': 'com.umbrel.murmur.push-type.liveactivity',
      'apns-priority': '10',
    })
    expect(headers['apns-collapse-id']).toBeUndefined()
    expect(Number(headers['apns-expiration'])).toBeCloseTo(Math.floor(now / 1000) + 300, -1)
    expect(JSON.parse(body).aps).toMatchObject({ event: 'end', 'content-state': { state: 'done' } })
    answer = () => ({ status: 410, reason: 'Unregistered' })
    expect(await apns.update({ token: live, state: 'asking', ttl: 300 })).toEqual({ status: 410 })
    apns.close()
  })
})

describe('Apple', () => {
  it('is one connection, kept, and opened again when it drops', async () => {
    const apns = createApns({ origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    for (let i = 0; i < 3; i++) expect(await apns.send(alert())).toEqual({ status: 201 })
    expect(sessions).toBe(1)
    // Apple closes it (as it does after a while, or with GOAWAY).
    apns.close()
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect(sessions).toBe(2)
    apns.close()
  })

  it('signs with one provider token, renewed every 50 minutes, and at once when Apple says it’s expired', async () => {
    const apns = createApns({ origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    const tokens = () => seen.map((s) => s.headers.authorization)
    await apns.send(alert())
    await apns.send(alert())
    expect(new Set(tokens()).size).toBe(1)
    const now = Date.now()
    vi.spyOn(Date, 'now').mockReturnValue(now + 51 * 60 * 1000)
    await apns.send(alert())
    expect(new Set(tokens()).size).toBe(2)
    answer = () => ({ status: 403, reason: 'ExpiredProviderToken' })
    expect(await apns.send(alert())).toEqual({ status: 502 })
    answer = () => ({ status: 200 })
    vi.spyOn(Date, 'now').mockReturnValue(now + 52 * 60 * 1000)
    await apns.send(alert())
    expect(new Set(tokens()).size).toBe(3)
    apns.close()
  })

  it('answers as a push service: gone for a device that will never work, later when it’s busy, refused otherwise', async () => {
    const apns = createApns({ origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    const cases: [number, string | undefined, { status: number; retryAfter?: number }][] = [
      [200, undefined, { status: 201 }],
      [410, 'Unregistered', { status: 410 }],
      [400, 'BadDeviceToken', { status: 410 }],
      [400, 'DeviceTokenNotForTopic', { status: 410 }],
      [400, 'PayloadTooLarge', { status: 502 }],
      [403, 'InvalidProviderToken', { status: 502 }],
      [429, 'TooManyRequests', { status: 429, retryAfter: 60 }],
      [500, 'InternalServerError', { status: 502 }],
      [503, 'ServiceUnavailable', { status: 502 }],
    ]
    for (const [status, reason, expected] of cases) {
      answer = () => ({ status, reason })
      expect(await apns.send(alert()), `${status} ${reason}`).toEqual(expected)
    }
    apns.close()
    // Murmur's server forgets a device on 404 and 410 (server/web-push.ts), and nothing else.
    expect(answerFor(404)).toEqual({ status: 502 })
  })

  it('validates APNS_KEY eagerly at startup without repeating the key', () => {
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    const p384 = generateKeyPairSync('ec', { namedCurve: 'P-384' }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    for (const bad of ['not-a-pem-secret', rsa, p384]) {
      expect(() => createApns({ origin, key: bad, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })).toThrow(/APNS_KEY/)
      try {
        createApns({ origin, key: bad, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
      } catch (error) {
        expect((error as Error).message).not.toMatch(/BEGIN|not-a-pem-secret/)
      }
    }
  })

  it('rotates once without stomping on concurrent 403 ExpiredProviderToken responses, and retries transparently', async () => {
    const seenTokens: string[] = []
    let expiredToken: string | undefined
    const waiting: http2.ServerHttp2Stream[] = []
    const server = http2.createServer()
    server.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
      stream.on('data', () => {})
      stream.on('end', () => {
        const auth = String(headers.authorization)
        seenTokens.push(auth)
        if (!expiredToken) {
          stream.respond({ ':status': 200, 'content-type': 'application/json' })
          stream.end()
          return
        }
        if (auth === expiredToken) {
          waiting.push(stream)
          if (waiting.length === 5) {
            for (const s of waiting.splice(0)) {
              s.respond({ ':status': 403, 'content-type': 'application/json' })
              s.end(JSON.stringify({ reason: 'ExpiredProviderToken' }))
            }
          }
          return
        }
        stream.respond({ ':status': 200, 'content-type': 'application/json' })
        stream.end()
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const addr = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    const apns = createApns({ origin: addr, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    try {
      expect(await apns.send(alert())).toEqual({ status: 201 })
      expiredToken = seenTokens[0]
      const results = await Promise.all(Array.from({ length: 5 }, () => apns.send(alert())))
      expect(results).toEqual(Array.from({ length: 5 }, () => ({ status: 201 })))
      // Exactly 2 distinct provider tokens total: the original expired one and one replacement shared by all 5 retries.
      expect(new Set(seenTokens).size).toBe(2)
    } finally {
      apns.close()
      server.close()
    }
  })

  it('destroys and evicts a blackholed HTTP/2 session on stream timeout so the next push opens a fresh connection', async () => {
    let blackholeSessions = 0
    let requests = 0
    const server = http2.createServer()
    server.on('session', () => blackholeSessions++)
    server.on('stream', (stream: http2.ServerHttp2Stream) => {
      stream.on('data', () => {})
      stream.on('end', () => {
        requests++
        if (requests === 1) return // Hang forever to simulate a blackholed/half-open connection.
        stream.respond({ ':status': 200, 'content-type': 'application/json' })
        stream.end()
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const addr = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    const apns = createApns({ origin: addr, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur', timeoutMs: 80 })
    try {
      expect(await apns.send(alert())).toEqual({ status: 503 })
      expect(blackholeSessions).toBe(1)
      expect(await apns.send(alert())).toEqual({ status: 201 })
      expect(blackholeSessions).toBe(2)
    } finally {
      apns.close()
      server.close()
    }
  })

  it('is unreachable when Apple doesn’t answer', async () => {
    const closed = http2.createServer()
    await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done))
    const port = (closed.address() as net.AddressInfo).port
    await new Promise((done) => closed.close(done))
    const apns = createApns({ origin: `http://127.0.0.1:${port}`, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    expect(await apns.send(alert())).toEqual({ status: 503 })
    apns.close()
  })
})

describe('a build from Xcode', () => {
  // Its tokens are the development service's: the first address says they're no device's, and the other takes them.
  const standIn = async (answers: () => { status: number; reason?: string }) => {
    const asked: string[] = []
    const server = http2.createServer()
    server.on('stream', (stream: http2.ServerHttp2Stream, headers) => {
      stream.on('data', () => {})
      stream.on('end', () => {
        asked.push(String(headers[':path']))
        const { status, reason } = answers()
        stream.respond({ ':status': status, 'content-type': 'application/json' })
        stream.end(reason ? JSON.stringify({ reason }) : undefined)
      })
    })
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    return { asked, origin: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, close: () => server.close() }
  }

  it('is reached at Apple’s other address, which is asked first from then on', async () => {
    answer = () => ({ status: 400, reason: 'BadDeviceToken' })
    const other = await standIn(() => ({ status: 200 }))
    const apns = createApns({ origin, other: other.origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect([seen.length, other.asked.length]).toEqual([1, 1])
    // Known now: the first address isn't troubled again, for an alert or for a Live Activity.
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect(await apns.update({ token, state: 'working', ttl: 0 })).toEqual({ status: 201 })
    expect([seen.length, other.asked.length]).toEqual([1, 3])
    // Another device's is asked at the first as ever.
    answer = () => ({ status: 200 })
    expect(await apns.send(alert({ token: 'cd'.repeat(32) }))).toEqual({ status: 201 })
    expect([seen.length, other.asked.length]).toEqual([2, 3])
    apns.close()
    other.close()
  })

  it('is gone only when neither address knows the token, and nothing else is asked twice', async () => {
    answer = () => ({ status: 400, reason: 'BadDeviceToken' })
    const other = await standIn(() => ({ status: 400, reason: 'BadDeviceToken' }))
    const apns = createApns({ origin, other: other.origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    expect(await apns.send(alert())).toEqual({ status: 410 })
    expect([seen.length, other.asked.length]).toEqual([1, 1])
    for (const [status, reason, is] of [[410, 'Unregistered', 410], [429, 'TooManyRequests', 429], [403, 'InvalidProviderToken', 502], [400, 'DeviceTokenNotForTopic', 410]] as const) {
      answer = () => ({ status, reason })
      expect((await apns.send(alert())).status).toBe(is)
    }
    expect([seen.length, other.asked.length]).toEqual([5, 1])
    apns.close()
    other.close()
  })

  it('that later comes from the store is found at the first address again', async () => {
    answer = () => ({ status: 400, reason: 'BadDeviceToken' })
    let takes = true
    const other = await standIn(() => (takes ? { status: 200 } : { status: 400, reason: 'BadDeviceToken' }))
    const apns = createApns({ origin, other: other.origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    expect(await apns.send(alert())).toEqual({ status: 201 })
    takes = false
    answer = () => ({ status: 200 })
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect([seen.length, other.asked.length]).toEqual([3, 2])
    apns.close()
    other.close()
  })

  it('evicts a remembered token from elsewhere on 410 or BadDeviceToken on both hosts', async () => {
    answer = () => ({ status: 400, reason: 'BadDeviceToken' })
    let otherAnswer: { status: number; reason?: string } = { status: 200 }
    const other = await standIn(() => otherAnswer)
    const apns = createApns({ origin, other: other.origin, key, keyId: 'K', teamId: 'T', topic: 'com.umbrel.murmur' })
    // Learned at `other`.
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect([seen.length, other.asked.length]).toEqual([1, 1])
    // `other` says 410 Unregistered: evicted from `elsewhere`.
    otherAnswer = { status: 410, reason: 'Unregistered' }
    expect(await apns.send(alert())).toEqual({ status: 410 })
    expect([seen.length, other.asked.length]).toEqual([1, 2])
    // Next send tries `origin` first again, not `other`.
    answer = () => ({ status: 200 })
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect([seen.length, other.asked.length]).toEqual([2, 2])

    // Re-learn at `other`, then return BadDeviceToken on both hosts: evicted from `elsewhere`.
    answer = () => ({ status: 400, reason: 'BadDeviceToken' })
    otherAnswer = { status: 200 }
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect([seen.length, other.asked.length]).toEqual([3, 3])
    otherAnswer = { status: 400, reason: 'BadDeviceToken' }
    expect(await apns.send(alert())).toEqual({ status: 410 })
    expect([seen.length, other.asked.length]).toEqual([4, 4])
    answer = () => ({ status: 200 })
    expect(await apns.send(alert())).toEqual({ status: 201 })
    expect([seen.length, other.asked.length]).toEqual([5, 4])
    apns.close()
    other.close()
  })
})

describe('a simulator', () => {
  let dir: string
  beforeEach(() => (dir = mkdtempSync(join(tmpdir(), 'murmur-push-'))))
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  /** A stand-in xcrun that keeps what it was asked and given, and exits with `code`. */
  function standIn(code = 0) {
    const path = join(dir, 'xcrun')
    writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$@" > "${path}.args"\ncat > "${path}.stdin"\nexit ${code}\n`)
    chmodSync(path, 0o755)
    return path
  }

  it.skipIf(process.platform === 'win32')('hands each note to simctl push, for the app, as Apple would deliver it', async () => {
    const xcrun = standIn()
    const simulator = createSimulator({ udid: 'SIM-UDID', topic: 'com.umbrel.murmur', xcrun })
    expect(await simulator.send(alert())).toEqual({ status: 201 })
    expect(readFileSync(`${xcrun}.args`, 'utf8').trim().split('\n')).toEqual(['simctl', 'push', 'SIM-UDID', 'com.umbrel.murmur', '-'])
    expect(readFileSync(`${xcrun}.stdin`, 'utf8')).toBe(payloadFor(alert()))
  })

  it.skipIf(process.platform === 'win32')('lets a Live Activity’s state go, which simctl push can’t carry, and says so', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const xcrun = standIn()
    expect(await createSimulator({ udid: 'SIM-UDID', topic: 'com.umbrel.murmur', xcrun }).update()).toEqual({ status: 201 })
    expect(existsSync(`${xcrun}.args`)).toBe(false)
    expect(log).toHaveBeenCalledOnce()
    expect(String(log.mock.calls[0][0])).not.toMatch(/SIM-UDID|asking|cd/)
  })

  it.skipIf(process.platform === 'win32')('is refused when simctl fails, and unreachable without xcrun', async () => {
    expect(await createSimulator({ udid: 'SIM-UDID', topic: 'com.umbrel.murmur', xcrun: standIn(1) }).send(alert())).toEqual({ status: 502 })
    const missing = join(dir, 'nothing-here')
    expect(await createSimulator({ udid: 'SIM-UDID', topic: 'com.umbrel.murmur', xcrun: missing }).send(alert())).toEqual({ status: 503 })
    expect(existsSync(missing)).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('enforces a timeout and concurrency cap on simctl processes', async () => {
    const slow = join(dir, 'xcrun-slow')
    writeFileSync(slow, '#!/bin/sh\nexec sleep 2\n')
    chmodSync(slow, 0o755)
    expect(await createSimulator({ udid: 'SIM-UDID', topic: 'com.umbrel.murmur', xcrun: slow, timeoutMs: 80 }).send(alert())).toEqual({ status: 503 })

    const brief = join(dir, 'xcrun-brief')
    writeFileSync(brief, '#!/bin/sh\ncat > /dev/null\nsleep 0.15\n')
    chmodSync(brief, 0o755)
    const simulator = createSimulator({ udid: 'SIM-UDID', topic: 'com.umbrel.murmur', xcrun: brief, maxConcurrent: 1 })
    const [first, second] = await Promise.all([simulator.send(alert()), simulator.send(alert())])
    expect([first.status, second.status]).toEqual([201, 503])
    expect(await simulator.send(alert())).toEqual({ status: 201 })
  })
})
