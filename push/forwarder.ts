// The forwarder's doors: a push service's, as far as Murmur's server can
// tell. Murmur's iPhone and Android apps sign up with an address here that
// names the device (its Apple or Google token) and which of its keys to use,
// and Murmur's server
// sends each note there as it would to any browser's push service: encrypted
// for the device alone, signed with that Murmur's own key (server/web-push.ts).
// A Live Activity's address names the activity's own token, and takes a
// state and a time in the clear, with private words sealed for that phone.
//
//   GET  /                     → one plain line saying what this is
//   POST /apns/<token>/<kid>   a Web Push request → 201, or 400/404/410/413/429/501/502/503
//   POST /fcm/<token>/<kid>    the same, for an Android phone, through Google → the same answers
//   DELETE, at either          the app no longer has those keys → 204: what's still sent there is 410
//   POST /apns-live/<token>    {state, sealed?, until?}, signed the same → the same answers
//
// A note goes on to Apple (apns.ts) or Google (fcm.ts) as it came; a Live
// Activity's state, in a payload the forwarder makes itself. A door whose
// service isn't set up answers 501. Nothing is kept but a count
// of each device's last minute, and the addresses its app has left, hashed and
// in memory; nothing anyone sent is logged.

import type http from 'node:http'
import { createHash, createPublicKey, createVerify } from 'node:crypto'
import { STATES, type Alert, type Answer, type Content, type State, type Update } from './apns.ts'

export type ForwarderOptions = {
  /** Hands a note for an iPhone on: to Apple, or a simulator (apns.ts). Without it, those doors answer 501. */
  deliver?: (alert: Alert) => Promise<Answer>
  /** Hands a Live Activity its new state, the same way. */
  update?: (update: Update) => Promise<Answer>
  /** Hands a note for an Android phone on, to Google (fcm.ts). Without it, that door answers 501. */
  fcm?: (alert: Alert) => Promise<Answer>
  /** This forwarder's own address, which Murmur signs its requests for. Default: the request's Host, over https. */
  origin?: string
  /** The most notes one device is sent in a minute. */
  limit?: number
  /** The most notes one Murmur key may send one device in a minute, so one can't starve another. */
  keyLimit?: number
  /** The most rate-limit buckets kept in memory at once. */
  maxTracked?: number
}

/** Apple and Google take 4 KB, and the body goes as base64, a third bigger, beside a few words of Murmur's. */
export const MAX_BODY = 2800
/** A push service keeps trying for four weeks at most. */
const MAX_TTL = 28 * 24 * 60 * 60
/** Murmur's server signs for 12 hours; a push service takes up to a day. */
const MAX_SIGNED_MS = 24 * 60 * 60 * 1000
const MINUTE = 60_000
/** Hard cap on in-memory rate-limit entries so random tokens can't exhaust RAM. */
export const MAX_TRACKED = 100_000
/** How many of the addresses apps have left it remembers: each is needed only until its Murmur next sends something. */
const MAX_LEFT = 10_000

/** Room for 1024 base64url characters beside the state and time. */
export const MAX_LIVE_BODY = 1400

const ROUTE = /^\/apns\/([0-9a-fA-F]{64,200})\/([A-Za-z0-9_-]{1,32})$/
/** Google's registration token: about 160 of these characters, with a colon in it; room to spare either way. */
const FCM = /^\/fcm\/([A-Za-z0-9_:-]{64,1024})\/([A-Za-z0-9_-]{1,32})$/
const URGENCIES = ['very-low', 'low', 'normal', 'high'] as const
/** A Live Activity's token is longer than a device's. */
const LIVE = /^\/apns-live\/([0-9a-fA-F]{64,400})$/
const B64URL = /^[A-Za-z0-9_-]+$/
const unb64 = (text: string) => Buffer.from(text, 'base64url')
const digest = (value: string) => createHash('sha256').update(value).digest('base64url')

/** Normalizes a request's Host header to an https origin, or undefined if malformed. */
function originFrom(host: string | undefined): string | undefined {
  if (!host || /[/?#@\\\s]/.test(host)) return undefined
  try {
    const url = new URL(`https://${host}`)
    return url.origin !== 'null' ? url.origin : undefined
  } catch {
    return undefined
  }
}

/**
 * Whether a request is signed as a push service asks (VAPID, RFC 8292): a
 * token for this forwarder, not yet expired and not good for more than a day,
 * signed by the key it names. It proves little about who's asking (anyone can
 * make a key), but it keeps junk out; the device's token is the secret.
 */
export function signed(authorization: string | undefined, origin: string, now = Date.now()) {
  if (!origin) return false
  const scheme = /^vapid\s+(.+)$/i.exec(authorization ?? '')
  if (!scheme) return false
  const params = new Map(
    scheme[1].split(',').map((part) => {
      const at = part.indexOf('=')
      return at > 0 ? ([part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()] as const) : (['', ''] as const)
    }),
  )
  const [t, k] = [params.get('t'), params.get('k')]
  if (!t || !k || !B64URL.test(k)) return false
  const [head, claims, signature, ...more] = t.split('.')
  if (!head || !claims || !signature || more.length) return false
  if (!B64URL.test(head) || !B64URL.test(claims) || !B64URL.test(signature)) return false
  try {
    if ((JSON.parse(unb64(head).toString()) as { alg?: unknown } | null)?.alg !== 'ES256') return false
    const { aud, exp } = (JSON.parse(unb64(claims).toString()) as { aud?: unknown; exp?: unknown } | null) ?? {}
    if (aud !== origin || typeof exp !== 'number' || !Number.isFinite(exp) || exp * 1000 <= now || exp * 1000 > now + MAX_SIGNED_MS) return false
    const sig = unb64(signature)
    if (sig.length !== 64) return false
    const point = unb64(k)
    if (point.length !== 65 || point[0] !== 4) return false
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' })
    return createVerify('SHA256').update(`${head}.${claims}`).verify({ key, dsaEncoding: 'ieee-p1363' }, sig)
  } catch {
    return false
  }
}

/** A Web Push body's shape (RFC 8291): salt, record size, the sender's uncompressed P-256 key (65 bytes), then one record. */
function sealed(body: Buffer) {
  if (body.length < 21 + 65 + 17) return false
  const rs = body.readUInt32BE(16)
  return rs >= 18 && body[20] === 65 && body[21] === 0x04 && body.length - 86 <= rs
}

/** Only what iOS reads and the seal. No attributes, alert or way to start one. */
export function contentOf(body: Buffer): Content | undefined {
  try {
    const value = JSON.parse(body.toString()) as Record<string, unknown>
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    if (Object.keys(value).some((key) => !['state', 'sealed', 'until', 'rev', 'q'].includes(key))) return undefined
    const { state, sealed, until, rev, q } = value
    if (rev !== undefined && (typeof rev !== 'number' || !Number.isSafeInteger(rev) || rev < 1)) return undefined
    if (q !== undefined && (state !== 'asking' || typeof q !== 'string' || !/^[A-Za-z0-9_-]{21}[AQgw]$/.test(q))) return undefined
    if (!STATES.includes(state as State)) return undefined
    if (state === 'gone' && sealed !== undefined) return undefined
    if (state === 'waiting' && until === undefined) return undefined
    if (sealed !== undefined && (typeof sealed !== 'string' || sealed.length > 1024 || !B64URL.test(sealed))) return undefined
    if (until !== undefined && (state !== 'waiting' || typeof until !== 'number' || !Number.isSafeInteger(until) ||
      until < 0 || until > Math.floor(Date.now() / 1000) + 86400)) return undefined
    return value as Content
  } catch {
    return undefined
  }
}

export function createForwarder(options: ForwarderOptions) {
  const limit = options.limit ?? 120
  const keyLimit = options.keyLimit ?? (options.limit === undefined ? 60 : limit)
  const maxTracked = Math.max(2, options.maxTracked ?? MAX_TRACKED)
  const configuredOrigin = options.origin ? new URL(options.origin).origin : undefined
  /** Notes each hashed device (and device+key pair) was sent this minute. */
  const counts = new Map<string, { since: number; count: number }>()
  const sweep = setInterval(() => {
    const cutoff = Date.now() - MINUTE
    for (const [key, count] of counts) if (count.since <= cutoff) counts.delete(key)
  }, MINUTE)
  sweep.unref?.()

  function active(key: string, now: number) {
    const entry = counts.get(key)
    if (entry && entry.since > now - MINUTE) return entry
    if (entry) counts.delete(key)
    return undefined
  }

  function bump(key: string, existing: { since: number; count: number } | undefined, now: number) {
    if (existing) {
      existing.count++
      return
    }
    while (counts.size >= maxTracked) {
      const oldest = counts.keys().next().value
      if (oldest === undefined) break
      counts.delete(oldest)
    }
    counts.set(key, { since: now, count: 1 })
  }

  /** The addresses apps have left, hashed, the newest last. */
  const left = new Set<string>()
  const addressKey = (token: string, kid: string) => digest(`k\0${token}\0${kid}`)

  function leave(token: string, kid: string) {
    left.add(addressKey(token, kid))
    if (left.size > MAX_LEFT) left.delete(left.values().next().value!)
  }

  /** Seconds until a device (or device+key pair) may be sent another, or 0 now (and counted). */
  function wait(token: string, kid?: string) {
    const now = Date.now()
    const tokenKey = digest(`t\0${token}`)
    const tokenEntry = active(tokenKey, now)
    if (tokenEntry && tokenEntry.count >= limit) return Math.ceil((tokenEntry.since + MINUTE - now) / 1000)
    const pairKey = kid ? addressKey(token, kid) : undefined
    const pairEntry = pairKey ? active(pairKey, now) : undefined
    if (pairEntry && pairEntry.count >= keyLimit) return Math.ceil((pairEntry.since + MINUTE - now) / 1000)
    bump(tokenKey, tokenEntry, now)
    if (pairKey) bump(pairKey, pairEntry, now)
    return 0
  }

  const reply = (res: http.ServerResponse, status: number, headers: http.OutgoingHttpHeaders = {}) =>
    void res.writeHead(status, { 'cache-control': 'no-store', ...headers }).end()

  /** The body, `'too-large'` once it passes `max`, or `null` if the stream fails before ending. */
  function read(req: http.IncomingMessage, max: number): Promise<Buffer | 'too-large' | null> {
    if (req.readableEnded) return Promise.resolve(Buffer.alloc(0))
    return new Promise((resolve) => {
      const chunks: Buffer[] = []
      let size = 0
      let settled = false
      const finish = (value: Buffer | 'too-large' | null) => {
        if (settled) return
        settled = true
        req.off('data', onData)
        req.off('end', onEnd)
        req.off('error', onError)
        req.off('close', onClose)
        if (value === 'too-large') req.on('error', () => {})
        resolve(value)
      }
      const onData = (chunk: Buffer | string) => {
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        size += buf.length
        if (size > max) {
          // Pause instead of destroying req so the 413 response flushes before the socket closes.
          req.pause()
          finish('too-large')
          return
        }
        chunks.push(buf)
      }
      const onEnd = () => finish(Buffer.concat(chunks))
      const onError = () => finish(null)
      const onClose = () => {
        if (!req.complete) finish(null)
      }
      req.on('data', onData)
      req.on('end', onEnd)
      req.on('error', onError)
      req.on('close', onClose)
    })
  }

  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const path = (req.url ?? '/').split('?')[0]
    if (path === '/' && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' })
      return void res.end('Murmur’s notification forwarder: it passes notes Murmur has encrypted for its apps on to Apple and Google, and can’t read them.\n')
    }
    const apple = ROUTE.exec(path)
    const google = FCM.exec(path)
    const route = apple ?? google
    const live = LIVE.exec(path)
    const leaving = !!route && req.method === 'DELETE'
    if ((!route && !live) || (req.method !== 'POST' && !leaving)) return reply(res, 404)
    const [, rawToken, kid] = (route ?? live)!
    // Apple's hex tokens are case-insensitive; normalize early so mixed case can't bypass limits or split caches.
    const token = google ? rawToken : rawToken.toLowerCase()
    // As a browser unsubscribes: a phone that has forgotten a Murmur, which may still be sending. Only the two of them
    // know the address.
    if (leaving) {
      const later = wait(token, kid)
      if (later) return reply(res, 429, { 'retry-after': String(later) })
      leave(token, kid)
      return reply(res, 204)
    }
    // A door this forwarder wasn't given the key for. (Not 404 or 410: Murmur's server would forget every phone that
    // signed up here, for a forwarder that's only set up wrong.)
    const to = live ? options.update : google ? options.fcm : options.deliver
    if (!to) return reply(res, 501)
    const max = live ? MAX_LIVE_BODY : MAX_BODY

    const ttl = Number(req.headers.ttl)
    const topic = req.headers.topic === undefined ? undefined : String(req.headers.topic)
    const said = String(req.headers.urgency ?? '').toLowerCase()
    const urgency = URGENCIES.find((u) => u === said)
    // A Live Activity's content state goes as it is: iOS reads it, not the app.
    if (!live && String(req.headers['content-encoding']).toLowerCase() !== 'aes128gcm') return reply(res, 400)
    if (!/^\d+$/.test(String(req.headers.ttl)) || ttl > MAX_TTL) return reply(res, 400)
    if (topic !== undefined && !/^[A-Za-z0-9_-]{1,32}$/.test(topic)) return reply(res, 400)
    if (Number(req.headers['content-length']) > max) return reply(res, 413, { connection: 'close' })
    const origin = configuredOrigin ?? originFrom(req.headers.host)
    // (Not 401: Murmur's server forgets a device its push service keeps refusing, and a forwarder set up with the wrong
    // address of its own would then make every Murmur forget its phones.)
    if (!origin || !signed(req.headers.authorization, origin)) return reply(res, 400)

    const body = await read(req, max)
    if (body === 'too-large') return reply(res, 413, { connection: 'close' })
    if (!body) {
      if (!res.writableEnded && !res.destroyed) reply(res, 400, { connection: 'close' })
      return
    }
    const content = live ? contentOf(body) : undefined
    if (live ? !content : !sealed(body)) return reply(res, 400)
    if (route && left.has(addressKey(token, kid))) return reply(res, 410)

    // Count only after the request and body are valid so malformed traffic can't pollute rate-limit state.
    // (Apple's and Google's tokens never look alike, so they share the map.)
    const later = wait(token, kid)
    if (later) return reply(res, 429, { 'retry-after': String(later) })

    const answer = content
      ? await options.update!({ token, ...content, ttl, ...(urgency === 'low' && { urgency }) })
      : await (to as (alert: Alert) => Promise<Answer>)({ token, kid, body, ttl, ...(topic && { topic }), ...(urgency && { urgency }) })
    reply(res, answer.status, answer.retryAfter ? { 'retry-after': String(answer.retryAfter) } : {})
  }

  return {
    handle,
    stop() {
      clearInterval(sweep)
    },
  }
}
