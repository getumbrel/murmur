// The forwarder's doors: a push service's, as far as Murmur's server can
// tell. Murmur's iPhone and Android apps sign up with an address here that
// names the device (its Apple or Google token) and which of its keys to use,
// and Murmur's server
// sends each note there as it would to any browser's push service: encrypted
// for the device alone, signed with that Murmur's own key (server/web-push.ts).
// A Live Activity's address names the activity's own token, and is sent one
// word in the clear, as iOS reads it itself: this door lets nothing else by.
//
//   GET  /                     → one plain line saying what this is
//   POST /apns/<token>/<kid>   a Web Push request → 201, or 400/404/410/413/429/501/502/503
//   POST /fcm/<token>/<kid>    the same, for an Android phone, through Google → the same answers
//   POST /apns-live/<token>    {"state": "working" | "asking" | "done"}, signed the same → the same answers
//
// A note goes on to Apple (apns.ts) or Google (fcm.ts) as it came; a Live
// Activity's word, in a payload the forwarder makes itself. A door whose
// service isn't set up answers 501. Nothing is kept but a count
// of each device's last minute, in memory; nothing anyone sent is logged.

import type http from 'node:http'
import { createPublicKey, createVerify } from 'node:crypto'
import { STATES, type Alert, type Answer, type State, type Update } from './apns.ts'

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
}

/** Apple and Google take 4 KB, and the body goes as base64, a third bigger, beside a few words of Murmur's. */
export const MAX_BODY = 2800
/** A push service keeps trying for four weeks at most. */
const MAX_TTL = 28 * 24 * 60 * 60
/** Murmur's server signs for 12 hours; a push service takes up to a day. */
const MAX_SIGNED_MS = 24 * 60 * 60 * 1000
const MINUTE = 60_000

/** `{"state":"working"}` with room to spare, and nothing as long as a sentence. */
export const MAX_LIVE_BODY = 64

const ROUTE = /^\/apns\/([0-9a-fA-F]{64,200})\/([A-Za-z0-9_-]{1,32})$/
/** Google's registration token: about 160 of these characters, with a colon in it; room to spare either way. */
const FCM = /^\/fcm\/([A-Za-z0-9_:-]{64,1024})\/([A-Za-z0-9_-]{1,32})$/
const URGENCIES = ['very-low', 'low', 'normal', 'high'] as const
/** A Live Activity's token is longer than a device's. */
const LIVE = /^\/apns-live\/([0-9a-fA-F]{64,400})$/
const unb64 = (text: string) => Buffer.from(text, 'base64url')

/**
 * Whether a request is signed as a push service asks (VAPID, RFC 8292): a
 * token for this forwarder, not yet expired and not good for more than a day,
 * signed by the key it names. It proves little about who's asking (anyone can
 * make a key), but it keeps junk out; the device's token is the secret.
 */
export function signed(authorization: string | undefined, origin: string, now = Date.now()) {
  const scheme = /^vapid\s+(.+)$/i.exec(authorization ?? '')
  if (!scheme) return false
  const params = new Map(scheme[1].split(',').map((part) => {
    const at = part.indexOf('=')
    return [part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim()] as const
  }))
  const [t, k] = [params.get('t'), params.get('k')]
  if (!t || !k || !/^[A-Za-z0-9_-]+$/.test(k)) return false
  const [head, claims, signature, ...more] = t.split('.')
  if (!head || !claims || !signature || more.length) return false
  try {
    if ((JSON.parse(unb64(head).toString()) as { alg?: unknown }).alg !== 'ES256') return false
    const { aud, exp } = JSON.parse(unb64(claims).toString()) as { aud?: unknown; exp?: unknown }
    if (aud !== origin || typeof exp !== 'number' || exp * 1000 <= now || exp * 1000 > now + MAX_SIGNED_MS) return false
    const point = unb64(k)
    if (point.length !== 65 || point[0] !== 4) return false
    const key = createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') }, format: 'jwk' })
    return createVerify('SHA256').update(`${head}.${claims}`).verify({ key, dsaEncoding: 'ieee-p1363' }, unb64(signature))
  } catch {
    return false
  }
}

/** A Web Push body's shape (RFC 8291): salt, record size, the sender's key (65 bytes of it), then at least the tag. */
const sealed = (body: Buffer) => body.length >= 21 + 65 + 17 && body.readUInt32BE(16) >= 18 && body[20] === 65

/** The word in a Live Activity's body, when the body is exactly `{"state": <one of them>}` and nothing more. */
export function stateOf(body: Buffer): State | undefined {
  try {
    const value = JSON.parse(body.toString()) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
    const keys = Object.keys(value)
    const state = (value as { state?: unknown }).state
    return keys.length === 1 && keys[0] === 'state' && STATES.includes(state as State) ? (state as State) : undefined
  } catch {
    return undefined
  }
}

export function createForwarder(options: ForwarderOptions) {
  const limit = options.limit ?? 120
  /** Notes each device was sent this minute, by token. */
  const counts = new Map<string, { since: number; count: number }>()
  const sweep = setInterval(() => {
    const cutoff = Date.now() - MINUTE
    for (const [token, count] of counts) if (count.since <= cutoff) counts.delete(token)
  }, MINUTE)
  sweep.unref?.()

  /** Seconds until a device may be sent another, or 0 now (and counted). */
  function wait(token: string) {
    const now = Date.now()
    let count = counts.get(token)
    if (!count || count.since <= now - MINUTE) counts.set(token, (count = { since: now, count: 0 }))
    if (count.count >= limit) return Math.ceil((count.since + MINUTE - now) / 1000)
    count.count++
    return 0
  }

  const reply = (res: http.ServerResponse, status: number, headers: http.OutgoingHttpHeaders = {}) =>
    void res.writeHead(status, { 'cache-control': 'no-store', ...headers }).end()

  /** The body, or null once it's longer than `max`. */
  async function read(req: http.IncomingMessage, max: number) {
    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of req) {
      size += (chunk as Buffer).length
      if (size > max) return null
      chunks.push(chunk as Buffer)
    }
    return Buffer.concat(chunks)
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
    if ((!route && !live) || req.method !== 'POST') return reply(res, 404)
    // A door this forwarder wasn't given the key for. (Not 404 or 410: Murmur's server would forget every phone that
    // signed up here, for a forwarder that's only set up wrong.)
    const to = live ? options.update : google ? options.fcm : options.deliver
    if (!to) return reply(res, 501)
    const [, token, kid] = (route ?? live)!
    const max = live ? MAX_LIVE_BODY : MAX_BODY

    const ttl = Number(req.headers.ttl)
    const topic = req.headers.topic === undefined ? undefined : String(req.headers.topic)
    const said = String(req.headers.urgency ?? '').toLowerCase()
    const urgency = URGENCIES.find((u) => u === said)
    // A Live Activity's word goes as it is: iOS reads it, not the app.
    if (!live && String(req.headers['content-encoding']).toLowerCase() !== 'aes128gcm') return reply(res, 400)
    if (!/^\d+$/.test(String(req.headers.ttl)) || ttl > MAX_TTL) return reply(res, 400)
    if (topic !== undefined && !/^[A-Za-z0-9_-]{1,32}$/.test(topic)) return reply(res, 400)
    if (Number(req.headers['content-length']) > max) return reply(res, 413, { connection: 'close' })
    const origin = options.origin ?? (req.headers.host ? `https://${req.headers.host}` : '')
    // (Not 401: Murmur's server forgets a device its push service keeps refusing, and a forwarder set up with the wrong
    // address of its own would then make every Murmur forget its phones.)
    if (!signed(req.headers.authorization, origin)) return reply(res, 400)

    // (Apple's and Google's tokens never look alike, so they share the count.)
    const later = wait(token)
    if (later) return reply(res, 429, { 'retry-after': String(later) })
    const body = await read(req, max).catch(() => null)
    if (!body) return reply(res, 413, { connection: 'close' })
    const state = live && stateOf(body)
    if (live ? !state : !sealed(body)) return reply(res, 400)

    const answer = state
      ? await options.update!({ token, state, ttl })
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
