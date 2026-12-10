import { createVerify, generateKeyPairSync } from 'node:crypto'
import http from 'node:http'
import type net from 'node:net'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Alert } from './apns.ts'
import { answerFor, createFcm, MAX_DATA, messageFor, serviceAccount } from './fcm.ts'
import { MAX_BODY } from './forwarder.ts'

// Google's side, against a stand-in Google: its token endpoint and its send endpoint, on one plain HTTP server.

const token = 'fcm-token_' + 'Ab9-'.repeat(30) + ':APA91b' + 'x'.repeat(20)
const alert = (more: Partial<Alert> = {}): Alert => ({ token, kid: 'k1', body: Buffer.from('sealed'), ttl: 3600, urgency: 'high', ...more })

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const b = (text: string) => Buffer.from(text, 'base64url')

type Seen = { path: string; headers: http.IncomingHttpHeaders; body: string }
let google: http.Server
let origin: string
let seen: Seen[]
let granted: number
let grant: () => { status: number; body: object; delay?: number }
let answer: () => { status: number; body?: object; headers?: Record<string, string> }
let warn: { mock: { calls: unknown[][] } }

const key = (more: object = {}) =>
  JSON.stringify({
    type: 'service_account',
    project_id: 'murmur-test',
    client_email: 'forwarder@murmur-test.iam.gserviceaccount.com',
    private_key: privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    token_uri: `${origin}/token`,
    ...more,
  })

beforeAll(async () => {
  google = http.createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString()
      seen.push({ path: req.url!, headers: req.headers, body })
      if (req.url === '/token') {
        granted++
        const { status, body: out, delay } = grant()
        if (delay) await new Promise((done) => setTimeout(done, delay))
        res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(out))
        return
      }
      const { status, body: out, headers } = answer()
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(out ?? { name: 'projects/murmur-test/messages/1' }))
    })
  })
  await new Promise<void>((done) => google.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${(google.address() as net.AddressInfo).port}`
})

afterAll(() => google.close())

beforeEach(() => {
  seen = []
  granted = 0
  grant = () => ({ status: 200, body: { access_token: 'ya29.access-1', expires_in: 3599, token_type: 'Bearer' } })
  answer = () => ({ status: 200 })
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => vi.restoreAllMocks())

const sends = () => seen.filter((s) => s.path !== '/token')

describe('what Google is sent', () => {
  it('is data alone, the note as it came and the key it’s for, at once, for as long as the push lasts', () => {
    expect(messageFor(alert({ body: Buffer.from([1, 2, 250]), topic: 'chat-c1' }))).toEqual({
      message: { token, data: { m: 'AQL6', k: 'k1' }, android: { priority: 'HIGH', ttl: '3600s', collapse_key: 'chat-c1' } },
    })
    // Nothing Android would show by itself: no notification block, no words of Murmur's.
    expect(JSON.stringify(messageFor(alert()))).not.toMatch(/notification|title|Murmur/)
  })

  it('waits for a better moment for anything less than high, and says 0 for now or never', () => {
    expect(messageFor(alert({ urgency: 'normal', ttl: 0 }))!.message.android).toEqual({ priority: 'NORMAL', ttl: '0s' })
    expect(messageFor(alert({ urgency: undefined }))!.message.android.priority).toBe('NORMAL')
  })

  it('fits in Google’s 4 KB with the longest body the forwarder takes, and nothing longer is sent', () => {
    const data = messageFor(alert({ body: Buffer.alloc(MAX_BODY, 255), kid: 'k'.repeat(32) }))!.message.data
    expect(Object.entries(data).reduce((n, [k, v]) => n + k.length + v.length, 0)).toBeLessThanOrEqual(MAX_DATA)
    expect(messageFor(alert({ body: Buffer.alloc(3100) }))).toBeUndefined()
  })

  it('goes to the project’s send address, signed in with a token Google gave for a JWT the key signed', async () => {
    const fcm = createFcm({ key: key(), origin })
    const now = Date.now()
    expect(await fcm.send(alert({ topic: 'chat-c1' }))).toEqual({ status: 201 })
    const [asked, sent] = seen
    expect(asked.path).toBe('/token')
    const form = new URLSearchParams(asked.body)
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const [head, claims, signature] = form.get('assertion')!.split('.')
    expect(JSON.parse(b(head).toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    const said = JSON.parse(b(claims).toString())
    expect(said).toEqual({
      iss: 'forwarder@murmur-test.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/firebase.messaging',
      aud: `${origin}/token`,
      iat: expect.closeTo(now / 1000, -1),
      exp: said.iat + 3600,
    })
    expect(createVerify('RSA-SHA256').update(`${head}.${claims}`).verify(publicKey, b(signature))).toBe(true)

    expect(sent.path).toBe('/v1/projects/murmur-test/messages:send')
    expect(sent.headers.authorization).toBe('Bearer ya29.access-1')
    expect(JSON.parse(sent.body)).toEqual(messageFor(alert({ topic: 'chat-c1' })))
    expect(fcm.project).toBe('murmur-test')
  })

  it('strips trailing slashes from FCM_HOST / origin before appending the send path', async () => {
    const fcm = createFcm({ key: key(), origin: `${origin}///` })
    expect(await fcm.send(alert())).toEqual({ status: 201 })
    expect(sends()[0].path).toBe('/v1/projects/murmur-test/messages:send')
  })

  it('reuses keep-alive connections across 200 OK sends by draining the response body', async () => {
    let connections = 0
    const server = http.createServer((req, res) => {
      req.resume()
      req.on('end', () => {
        if (req.url === '/token') {
          res.writeHead(200, { 'content-type': 'application/json' }).end('{"access_token":"ya29.ka","expires_in":3599}')
          return
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end('{"name":"projects/murmur-test/messages/1"}')
      })
    })
    server.on('connection', () => connections++)
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
    const addr = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    try {
      const fcm = createFcm({ key: key({ token_uri: `${addr}/token` }), origin: addr })
      expect(await fcm.send(alert())).toEqual({ status: 201 })
      const afterFirst = connections
      for (let i = 0; i < 5; i++) expect(await fcm.send(alert())).toEqual({ status: 201 })
      expect(connections).toBe(afterFirst)
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })
})

describe('signing in', () => {
  it('is once for many notes, and again shortly before the token runs out', async () => {
    const fcm = createFcm({ key: key(), origin })
    await fcm.send(alert())
    await fcm.send(alert())
    expect(granted).toBe(1)
    const now = Date.now()
    // 3599 seconds, got again five minutes early: still good at 54 minutes, not at 56.
    vi.spyOn(Date, 'now').mockReturnValue(now + 54 * 60 * 1000)
    await fcm.send(alert())
    expect(granted).toBe(1)
    grant = () => ({ status: 200, body: { access_token: 'ya29.access-2', expires_in: 3599 } })
    vi.spyOn(Date, 'now').mockReturnValue(now + 56 * 60 * 1000)
    await fcm.send(alert())
    expect(granted).toBe(2)
    expect(sends().at(-1)!.headers.authorization).toBe('Bearer ya29.access-2')
  })

  it('asks once however many notes are waiting on it', async () => {
    grant = () => ({ status: 200, body: { access_token: 'ya29.slow', expires_in: 3599 }, delay: 50 })
    const fcm = createFcm({ key: key(), origin })
    const answers = await Promise.all(Array.from({ length: 8 }, () => fcm.send(alert())))
    expect(answers.every((a) => a.status === 201)).toBe(true)
    expect(granted).toBe(1)
    expect(sends()).toHaveLength(8)
  })

  it('tries again with a new token when Google no longer takes the one it has', async () => {
    const fcm = createFcm({ key: key(), origin })
    await fcm.send(alert())
    let first = true
    answer = () => (first ? ((first = false), { status: 401, body: { error: { status: 'UNAUTHENTICATED' } } }) : { status: 200 })
    grant = () => ({ status: 200, body: { access_token: 'ya29.access-2', expires_in: 3599 } })
    expect(await fcm.send(alert())).toEqual({ status: 201 })
    expect(granted).toBe(2)
    expect(sends().map((s) => s.headers.authorization)).toEqual(['Bearer ya29.access-1', 'Bearer ya29.access-1', 'Bearer ya29.access-2'])
  })

  it('turned away permanently, sends nothing, pauses briefly, and asks again once backoff elapses', async () => {
    let now = Date.UTC(2026, 11, 8, 12)
    grant = () => ({ status: 400, body: { error: 'invalid_grant', error_description: 'Invalid JWT Signature for forwarder@murmur-test' } })
    const fcm = createFcm({ key: key(), origin, now: () => now })
    expect(await fcm.send(alert())).toEqual({ status: 502 })
    expect(granted).toBe(1)
    expect(sends()).toHaveLength(0)
    expect(String(warn.mock.calls[0][0])).toMatch(/400 invalid_grant/)
    expect(String(warn.mock.calls[0][0])).not.toMatch(/forwarder@|Signature|BEGIN/)
    // During the negative-cache backoff window, Google is not hammered again.
    grant = () => ({ status: 200, body: { access_token: 'ya29.access-1', expires_in: 3599 } })
    expect(await fcm.send(alert())).toEqual({ status: 502 })
    expect(granted).toBe(1)
    // Once the backoff passes, it asks Google again and recovers.
    now += 16_000
    expect(await fcm.send(alert())).toEqual({ status: 201 })
    expect(granted).toBe(2)
  })

  it('does not negative-cache transient 5xx OAuth failures', async () => {
    grant = () => ({ status: 503, body: { error: 'temporarily_unavailable' } })
    const fcm = createFcm({ key: key(), origin })
    expect(await fcm.send(alert())).toEqual({ status: 502 })
    expect(granted).toBe(1)
    grant = () => ({ status: 200, body: { access_token: 'ya29.access-1', expires_in: 3599 } })
    expect(await fcm.send(alert())).toEqual({ status: 201 })
    expect(granted).toBe(2)
  })
})

describe('Google’s answers', () => {
  const fcmError = (status: number, errorCode: string | undefined, more: object = {}) => ({
    error: { code: status, status: errorCode === 'UNREGISTERED' ? 'NOT_FOUND' : errorCode, message: `Requested entity ${token}`, details: errorCode ? [{ '@type': 'type.googleapis.com/google.firebase.fcm.v1.FcmError', errorCode }] : [], ...more },
  })

  it('are a push service’s: gone for a token that will never work, later when busy, refused otherwise', async () => {
    const fcm = createFcm({ key: key(), origin })
    const cases: [number, object | undefined, Record<string, string> | undefined, { status: number; retryAfter?: number }][] = [
      [200, undefined, undefined, { status: 201 }],
      [404, fcmError(404, 'UNREGISTERED'), undefined, { status: 410 }],
      // A bare 404 is the forwarder's own trouble (the project, the service), never a reason to forget a phone.
      [404, undefined, undefined, { status: 502 }],
      [403, fcmError(403, 'SENDER_ID_MISMATCH'), undefined, { status: 410 }],
      [400, fcmError(400, 'INVALID_ARGUMENT', { message: 'The registration token is not a valid FCM registration token' }), undefined, { status: 410 }],
      [400, { error: { status: 'INVALID_ARGUMENT', details: [{ '@type': 'type.googleapis.com/google.rpc.BadRequest', fieldViolations: [{ field: 'message.token' }] }] } }, undefined, { status: 410 }],
      [400, fcmError(400, 'INVALID_ARGUMENT', { message: 'Invalid value at message.android.ttl' }), undefined, { status: 502 }],
      [403, fcmError(403, 'THIRD_PARTY_AUTH_ERROR'), undefined, { status: 502 }],
      [403, { error: { status: 'PERMISSION_DENIED' } }, undefined, { status: 502 }],
      [429, fcmError(429, 'QUOTA_EXCEEDED'), { 'retry-after': '30' }, { status: 429, retryAfter: 30 }],
      [429, fcmError(429, 'QUOTA_EXCEEDED'), undefined, { status: 429, retryAfter: 60 }],
      [503, fcmError(503, 'UNAVAILABLE'), { 'retry-after': '10' }, { status: 503, retryAfter: 10 }],
      [500, fcmError(500, 'INTERNAL'), undefined, { status: 500 }],
    ]
    for (const [status, body, headers, expected] of cases) {
      answer = () => ({ status, body, headers })
      expect(await fcm.send(alert()), `${status} ${JSON.stringify(body)}`).toEqual(expected)
    }
    // What was logged says what happened, and nothing of anyone's: no token, no note, not Google's message.
    const logged = warn.mock.calls.map((c) => String(c[0])).join('\n')
    expect(logged).toMatch(/404 UNREGISTERED/)
    expect(logged).not.toMatch(/fcm-token|APA91b|sealed|c2VhbGVk|Requested entity/)
  })

  it('reads as unreachable when Google doesn’t answer', async () => {
    const closed = http.createServer()
    await new Promise<void>((done) => closed.listen(0, '127.0.0.1', done))
    const port = (closed.address() as net.AddressInfo).port
    await new Promise((done) => closed.close(done))
    expect(await createFcm({ key: key(), origin: `http://127.0.0.1:${port}` }).send(alert())).toEqual({ status: 503 })
    expect(answerFor(0, undefined)).toMatchObject({ status: 503 })
  })

  it('a note too long for Google is refused without asking it', async () => {
    const fcm = createFcm({ key: key(), origin })
    expect(await fcm.send(alert({ body: Buffer.alloc(3100) }))).toEqual({ status: 413 })
    expect(seen).toHaveLength(0)
  })
})

describe('the key', () => {
  it('is a service account’s, read without repeating it', () => {
    expect(serviceAccount(key()).project_id).toBe('murmur-test')
    const ecKey = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
    for (const bad of ['not json', '{}', key({ private_key: 'nope' }), key({ private_key: ecKey }), key({ client_email: '' })]) {
      expect(() => serviceAccount(bad)).toThrow(/FCM_KEY/)
      try {
        serviceAccount(bad)
      } catch (error) {
        expect((error as Error).message).not.toMatch(/BEGIN|nope|forwarder@/)
      }
    }
    // Google's own token address unless the key says another.
    expect(serviceAccount(key({ token_uri: undefined })).token_uri).toBeUndefined()
  })
})
