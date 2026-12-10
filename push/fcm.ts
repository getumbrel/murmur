// Where the forwarder hands a note for Murmur's Android app on: Google's
// Firebase Cloud Messaging (FCM), the only way to wake that app while it's
// closed. Unlike Apple, Google delivers a message straight to the app's own
// code, so nothing goes in the clear at all: what Google is sent is the note
// still encrypted for the device and which of its keys it's for, as data the
// app opens and shows itself. What Google says back is turned into what a
// push service would have said, which is all Murmur's server understands.
//
// Signed in to Google as a service account (its JSON key, from the Firebase
// project's settings): a short-lived OAuth access token, got with a JWT the
// key signs (RS256), kept until shortly before it runs out.

import { createPrivateKey, createSign, type KeyObject } from 'node:crypto'
import type { Alert, Answer } from './apns.ts'

export type FcmOptions = {
  /** The service account's key, as the JSON file Google gives. */
  key: string
  /** Google's address for sending: https://fcm.googleapis.com. Tests pass a stand-in's. */
  origin?: string
  /** Clock for token expiry and sign-in backoff. Default: `Date.now`. */
  now?: () => number
  /** How long to pause after a permanent 4xx OAuth sign-in failure before asking Google again. */
  authBackoffMs?: number
}

/** The parts of a service account's key the forwarder uses. */
type ServiceAccount = { project_id: string; client_email: string; private_key: string; token_uri?: string }

/** What signing in asks for: sending messages, and nothing else. */
const SCOPE = 'https://www.googleapis.com/auth/firebase.messaging'
const TOKEN_URI = 'https://oauth2.googleapis.com/token'
/** An access token is good for an hour; one is got again this long before it runs out. */
const EARLY_MS = 5 * 60 * 1000
/** Short negative-cache pause after a permanent 4xx OAuth refusal (e.g. invalid_grant / invalid_client). */
const AUTH_BACKOFF_MS = 15_000
/** Longer than Google ever takes to answer. */
const PATIENCE_MS = 10_000
/** OAuth token errors that point at a broken credential or configuration rather than a transient blip. */
const PERMANENT_AUTH_ERRORS = new Set(['invalid_grant', 'invalid_client', 'unauthorized_client', 'invalid_scope'])

/**
 * The most a data message carries (FCM's own limit is 4,096 bytes of keys and values): the note as base64url, beside
 * its key id. The forwarder's own limit on a note (MAX_BODY) keeps well under it; this is the promise it's kept.
 */
export const MAX_DATA = 4096

/** Reads a service account's key, or says what's wrong with it, without repeating any of it. */
export function serviceAccount(text: string): ServiceAccount {
  let parsed: Partial<ServiceAccount> & { type?: string }
  try {
    parsed = JSON.parse(text) as typeof parsed
  } catch {
    throw new Error('FCM_KEY isn’t JSON: it should be the service account key file Google gives.')
  }
  const { project_id, client_email, private_key } = parsed
  if (typeof project_id !== 'string' || typeof client_email !== 'string' || typeof private_key !== 'string' || !project_id || !client_email || !private_key) {
    throw new Error('FCM_KEY is missing project_id, client_email or private_key: it should be a service account key.')
  }
  let signing: KeyObject
  try {
    signing = createPrivateKey(private_key)
  } catch {
    throw new Error('FCM_KEY’s private_key isn’t a key Node can read.')
  }
  if (signing.asymmetricKeyType !== 'rsa') {
    throw new Error('FCM_KEY’s private_key isn’t an RSA key: it should be a service account key.')
  }
  const token_uri = typeof parsed.token_uri === 'string' && /^https?:\/\//.test(parsed.token_uri) ? parsed.token_uri : undefined
  return { project_id, client_email, private_key, ...(token_uri && { token_uri }) }
}

/**
 * What Google is sent for a note: data only, so it goes to the app's own code (which opens and shows it) and never
 * shows by itself. `m` is the note, still encrypted; `k`, the key it's for. Undefined when it wouldn't fit.
 */
export function messageFor(alert: Alert) {
  const data = { m: alert.body.toString('base64url'), k: alert.kid }
  if (Object.entries(data).reduce((size, [key, value]) => size + key.length + value.length, 0) > MAX_DATA) return undefined
  return {
    message: {
      token: alert.token,
      data,
      android: {
        // High wakes a dozing phone at once, which every note is worth (server/notifications.ts sends them all so).
        // Normal may wait for a better moment.
        priority: alert.urgency === 'high' ? 'HIGH' : 'NORMAL',
        ttl: `${alert.ttl}s`,
        // A newer one with the same Topic takes the place of one still waiting.
        ...(alert.topic && { collapse_key: alert.topic }),
      },
    },
  }
}

/** Google's answer to a send, as much of it as says what happened. Its message is never logged: it may quote the token. */
type GoogleError = {
  error?: {
    status?: string
    message?: string
    details?: { '@type'?: string; errorCode?: string; fieldViolations?: { field?: string }[] }[]
  }
}

/** Google's answer as a push service's, and a few words for the log that say nothing of anyone's. */
export function answerFor(status: number, body: GoogleError | undefined, retryAfter?: number): Answer & { why?: string } {
  if (status >= 200 && status < 300) return { status: 201 }
  const error = body?.error
  const code = error?.details?.find((d) => d.errorCode)?.errorCode
  const why = [status || 'unreachable', code ?? error?.status].filter(Boolean).join(' ')
  // Gone for good (Murmur forgets the device): the app was removed or its token renewed, or it's another Firebase
  // project's. Only when Google names it so: a bare 404 can be the project or the service missing, the forwarder's own
  // fault, and no reason for every Murmur to forget its phones.
  if (code === 'UNREGISTERED' || code === 'SENDER_ID_MISMATCH') return { status: 410, why }
  if (status === 400 && (code ?? error?.status) === 'INVALID_ARGUMENT') {
    const aboutToken = error?.details?.some((d) => d.fieldViolations?.some((v) => v.field === 'message.token')) || /registration token/i.test(error?.message ?? '')
    if (aboutToken) return { status: 410, why: `${why} (the token)` }
  }
  // Busy, or not well: passed on as Google said it, with when to try again.
  if (status === 429) return { status: 429, retryAfter: retryAfter ?? 60, why }
  if (status >= 500) return { status, ...(retryAfter && { retryAfter }), why }
  if (!status) return { status: 503, why }
  return { status: 502, why }
}

/** Retry-After in seconds, from either of its forms. */
function seconds(header: string | null) {
  if (!header) return undefined
  const n = /^\d+$/.test(header) ? Number(header) : Math.ceil((Date.parse(header) - Date.now()) / 1000)
  return Number.isFinite(n) && n > 0 ? Math.min(n, 3600) : undefined
}

const b64 = (data: Uint8Array | string) => Buffer.from(data).toString('base64url')

/**
 * Google, over the connections Node's fetch keeps open, signed in with the service account's key. One access token at a
 * time, got again shortly before it runs out (or at once when Google says it no longer takes it), and only one asked for
 * at a time however many notes are waiting on it.
 */
export function createFcm(options: FcmOptions) {
  const account = serviceAccount(options.key)
  const origin = (options.origin ?? 'https://fcm.googleapis.com').replace(/\/+$/, '')
  const tokenUri = account.token_uri ?? TOKEN_URI
  const sendTo = `${origin}/v1/projects/${encodeURIComponent(account.project_id)}/messages:send`
  const clock = options.now ?? (() => Date.now())
  const authBackoffMs = options.authBackoffMs ?? AUTH_BACKOFF_MS
  const signing = createPrivateKey(account.private_key)
  let access: { value: string; until: number } | undefined
  let asking: Promise<string | undefined> | undefined
  let backoffUntil = 0

  function assertion(now: number) {
    const iat = Math.floor(now / 1000)
    const unsigned = `${b64(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64(JSON.stringify({ iss: account.client_email, scope: SCOPE, aud: tokenUri, iat, exp: iat + 3600 }))}`
    return `${unsigned}.${b64(createSign('RSA-SHA256').update(unsigned).sign(signing))}`
  }

  /** The access token, got if there's none or it's nearly out. Undefined when Google wouldn't give one. */
  async function accessToken(): Promise<string | undefined> {
    const now = clock()
    if (access && now < access.until) return access.value
    if (now < backoffUntil) return undefined
    asking ??= (async () => {
      try {
        const at = clock()
        const res = await fetch(tokenUri, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: assertion(at) }).toString(),
          signal: AbortSignal.timeout(PATIENCE_MS),
        })
        const answer = (await res.json().catch(() => ({}))) as { access_token?: unknown; expires_in?: unknown; error?: unknown }
        if (!res.ok || typeof answer.access_token !== 'string') {
          const code = typeof answer.error === 'string' ? answer.error : undefined
          if ((res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) || (code && PERMANENT_AUTH_ERRORS.has(code))) {
            backoffUntil = at + authBackoffMs
          }
          // (Google's error is a word like invalid_grant; its description, which could say more, isn't logged.)
          console.warn(`Murmur push: Google wouldn’t sign the forwarder in (${res.status}${code ? ` ${code}` : ''}). Check FCM_KEY and the service account’s role.`)
          return undefined
        }
        backoffUntil = 0
        const lasts = typeof answer.expires_in === 'number' && answer.expires_in > 0 ? answer.expires_in * 1000 : 3600_000
        access = { value: answer.access_token, until: at + Math.max(lasts - EARLY_MS, lasts / 2) }
        return access.value
      } catch (error) {
        console.warn(`Murmur push: Google couldn’t be reached to sign in (${(error as Error).name}).`)
        return undefined
      } finally {
        asking = undefined
      }
    })()
    return asking
  }

  /** One send: Google's status (0 when it couldn't be reached), what it said, and when to try again. */
  async function post(payload: string, token: string): Promise<[number, GoogleError | undefined, number | undefined]> {
    try {
      const res = await fetch(sendTo, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: payload,
        signal: AbortSignal.timeout(PATIENCE_MS),
      })
      // Drain 2xx bodies rather than canceling them so Undici preserves TCP/TLS keep-alive pooling.
      const body = res.ok ? (await res.arrayBuffer().catch(() => {}), undefined) : ((await res.json().catch(() => undefined)) as GoogleError | undefined)
      return [res.status, body, seconds(res.headers.get('retry-after'))]
    } catch {
      return [0, undefined, undefined]
    }
  }

  async function send(alert: Alert): Promise<Answer> {
    const message = messageFor(alert)
    if (!message) return { status: 413 }
    const payload = JSON.stringify(message)
    let token = await accessToken()
    if (!token) return { status: 502 }
    let [status, body, retryAfter] = await post(payload, token)
    // Google no longer takes the token (revoked, or the clock moved): once more, with a new one.
    if (status === 401) {
      if (access?.value === token) access = undefined
      token = await accessToken()
      if (!token) return { status: 502 }
      ;[status, body, retryAfter] = await post(payload, token)
    }
    const { why, ...answer } = answerFor(status, body, retryAfter)
    if (answer.status !== 201) console.warn(`Murmur push: Google ${status ? `answered ${why}` : 'couldn’t be reached'}.`)
    return answer
  }

  return {
    send,
    /** The project notes are sent through, for the log. */
    project: account.project_id,
    close() {},
  }
}
