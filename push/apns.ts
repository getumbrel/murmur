// Where the forwarder hands each notification on: Apple's push service (APNs),
// which is the only way to reach Murmur's iPhone app while it's closed, or, for
// development on a Mac, a simulator. Either way it's one alert whose visible
// words are Murmur's own and the same for everyone, carrying the note still
// encrypted for the device; the app's notification extension reads it and
// shows the note in their place. A Live Activity is told how its agent is
// doing, with any private words still sealed. What either says back is turned into what a push service
// would have said, which is all Murmur's server understands.

import { spawn } from 'node:child_process'
import { createPrivateKey, createSign, type KeyObject } from 'node:crypto'
import http2 from 'node:http2'

/** One note for one device, as the forwarder took it. */
export type Alert = {
  /** The device, as Apple knows it (hex). */
  token: string
  /** Which of the device's keys the note is encrypted for. */
  kid: string
  /** The note, encrypted as Murmur's server sent it (RFC 8291, aes128gcm). */
  body: Buffer
  /** How long it's worth trying a device that's away, in seconds. */
  ttl: number
  /** The push's Topic, when it had one: a newer one with the same replaces it. */
  topic?: string
  /** The push's Urgency (RFC 8030), when it said: Google wakes a dozing phone at once for `high` alone. */
  urgency?: 'very-low' | 'low' | 'normal' | 'high'
}

/** What a Live Activity can be told: a word, a time and what only the phone can read. */
export const STATES = ['working', 'asking', 'done', 'waiting', 'gone'] as const
export type State = (typeof STATES)[number]

/** Exactly what iOS receives as content-state. */
export type Content = { state: State; rev?: number; q?: string; sealed?: string; until?: number }

export type Update = Content & {
  /** The activity, as Apple knows it (hex): its own token, not the device's. */
  token: string
  urgency?: 'low'
  /** How long it's worth trying a device that's away, in seconds. */
  ttl: number
}

/** What a push service says back: 201 sent, 410 gone (Murmur forgets the device), 429 later, 502 refused, 503 unreachable. */
export type Answer = { status: number; retryAfter?: number }

/** What a device shows when it can't read the note (or before it has). */
const ALERT = { title: 'Murmur', body: 'Something new from your agents.' }

/** What Apple is sent. `m` is the note, still encrypted; `k`, the key it's for. */
export function payloadFor({ body, kid }: Pick<Alert, 'body' | 'kid'>) {
  return JSON.stringify({ aps: { alert: ALERT, 'mutable-content': 1, sound: 'murmur.caf' }, m: body.toString('base64url'), k: kid })
}

/** How long a Live Activity's state holds: then it shows as out of touch, or, done, leaves the Lock Screen. */
const QUARTER_HOUR = 15 * 60

/**
 * iOS reads the state itself. The widget opens any sealed words on the phone.
 * Done ends it: it leaves the island and stays on the Lock Screen.
 * When `after` is given (the previous timestamp sent for this activity), the
 * new timestamp strictly advances past it so rapid updates within one second
 * never collide.
 */
export function livePayloadFor(state: State, now = Date.now(), after?: number, { sealed, until, rev, q }: Omit<Content, 'state'> = {}) {
  const content = { state, sealed, until, rev, q }
  const floor = Math.floor(now / 1000)
  const timestamp = after !== undefined && after >= floor ? after + 1 : floor
  const aps =
    state === 'done' || state === 'gone'
      ? { timestamp, event: 'end', 'content-state': content, 'dismissal-date': state === 'gone' ? floor : timestamp + QUARTER_HOUR }
      : { timestamp, event: 'update', 'content-state': content, 'stale-date': (until ?? timestamp) + QUARTER_HOUR }
  return JSON.stringify({ aps })
}

const b64 = (data: Uint8Array | string) => Buffer.from(data).toString('base64url')
const expiration = (ttl: number) => String(ttl ? Math.floor(Date.now() / 1000) + ttl : 0)

// ── Apple ───────────────────────────────────────────────────────────────────

export type ApnsOptions = {
  /** Apple's address: https://api.push.apple.com. Tests pass a stand-in's. */
  origin: string
  /**
   * Apple's other address, for the builds the first one doesn't know: a build from Xcode gets its token from Apple's
   * development service (https://api.sandbox.push.apple.com), a build from TestFlight or the App Store from the one
   * above, and nothing in a token says which. Tried when the first says the token isn't a device's.
   */
  other?: string
  /** The .p8 key Apple issued, as its text. */
  key: string
  keyId: string
  teamId: string
  /** The app's bundle id. */
  topic: string
  /** How long to wait for Apple to answer one request before dropping the connection. */
  timeoutMs?: number
  /** How long a quiet connection waits before pinging Apple to confirm it's still alive. */
  idleMs?: number
}

/** Apple asks for a new provider token at most every 20 minutes, and takes one for an hour. */
const TOKEN_MS = 50 * 60 * 1000
/** Minimum spacing between forced provider-token refreshes so clock skew can't trigger a regeneration storm. */
const REFRESH_BACKOFF_MS = 30_000
/** Longer than Apple ever takes to answer. */
const PATIENCE_MS = 10_000
/** Quiet connections are pinged on this cadence to catch half-open TCP sockets before traffic hits them. */
const IDLE_MS = 60_000
const PING_TIMEOUT_MS = 5_000
/** Apple's JSON error bodies are a single short object; cap what we buffer. */
const MAX_RESPONSE_BYTES = 4096

/** How many tokens it remembers the right address for (a development build's, mostly: a handful, ever). */
const REMEMBERED = 10_000

/** Apple's reasons for a device token that will never work: not a device's, or not this app's. */
const GONE = new Set(['BadDeviceToken', 'DeviceTokenNotForTopic'])

/** Apple's answer as a push service's. */
export function answerFor(status: number, reason?: string): Answer {
  if (status === 200) return { status: 201 }
  // 410: the token is no longer the device's (the app was removed, say).
  if (status === 410 || (status === 400 && reason && GONE.has(reason))) return { status: 410 }
  // Apple says nothing of when to try again; a minute is what the forwarder's own limit works in.
  if (status === 429) return { status: 429, retryAfter: 60 }
  return { status: status ? 502 : 503 }
}

/**
 * Apple, over one HTTP/2 connection, kept open as Apple asks and opened again
 * when it drops. Signed with the provider token Apple's key makes, made once
 * and renewed before it expires.
 */
export function createApns(options: ApnsOptions) {
  // Validate the .p8 key eagerly at startup rather than masking bad keys as 503 on send.
  let signing: KeyObject
  try {
    signing = createPrivateKey(options.key)
  } catch {
    throw new Error('APNS_KEY isn’t a key Node can read.')
  }
  if (signing.asymmetricKeyType !== 'ec' || signing.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('APNS_KEY isn’t a P-256 key: it should be the .p8 key Apple issued.')
  }

  const patienceMs = options.timeoutMs ?? PATIENCE_MS
  const idleMs = options.idleMs ?? IDLE_MS
  const pingTimeoutMs = Math.min(patienceMs, PING_TIMEOUT_MS)

  let token: { value: string; at: number } | undefined
  let refreshedAt = -Infinity
  const sessions = new Map<string, http2.ClientHttp2Session>()
  const pingTimers = new Set<ReturnType<typeof setTimeout>>()
  /** Tokens the other address took: asked there first from then on. Only in memory, and only so many. */
  const elsewhere = new Set<string>()
  /** Last Live Activity timestamp sent per activity token, so rapid updates within one second stay strictly monotonic. */
  const liveTimestamps = new Map<string, number>()

  function providerToken() {
    const now = Date.now()
    if (token && now - token.at < TOKEN_MS) return token.value
    const unsigned = `${b64(JSON.stringify({ alg: 'ES256', kid: options.keyId }))}.${b64(JSON.stringify({ iss: options.teamId, iat: Math.floor(now / 1000) }))}`
    // JWTs take the signature as r‖s, not DER.
    const signature = createSign('SHA256').update(unsigned).sign({ key: signing, dsaEncoding: 'ieee-p1363' })
    token = { value: `${unsigned}.${b64(signature)}`, at: now }
    return token.value
  }

  /**
   * Rotates past an expired provider token without letting concurrent 403s stomp on a fresher one,
   * and refuses rapid back-to-back regenerations. Returns the token to retry with, or undefined if backed off.
   */
  function rotateToken(usedToken: string): string | undefined {
    const now = Date.now()
    if (token?.value === usedToken) {
      if (now - refreshedAt < REFRESH_BACKOFF_MS) return undefined
      token = undefined
      refreshedAt = now
    }
    return providerToken()
  }

  function connection(origin: string) {
    const session = sessions.get(origin)
    if (session && !session.closed && !session.destroyed) return session
    const opened = http2.connect(origin)
    let pingTimer: ReturnType<typeof setTimeout> | undefined
    const clearPing = () => {
      if (!pingTimer) return
      clearTimeout(pingTimer)
      pingTimers.delete(pingTimer)
      pingTimer = undefined
    }
    const drop = () => {
      if (sessions.get(origin) === opened) sessions.delete(origin)
    }
    const kill = () => {
      clearPing()
      drop()
      if (!opened.destroyed) opened.destroy()
    }
    // A request on it fails, and the next one opens another.
    opened.on('error', (error) => console.warn(`Murmur push: the connection to Apple failed (${error.message}).`))
    opened.on('close', () => {
      clearPing()
      drop()
    })
    // Apple is closing it: what's under way finishes, and what's next goes on a new one.
    opened.on('goaway', drop)
    // Probe quiet connections with an HTTP/2 PING so half-open/blackholed sockets are evicted proactively.
    opened.setTimeout(idleMs, () => {
      if (opened.closed || opened.destroyed || pingTimer) return
      pingTimer = setTimeout(kill, pingTimeoutMs)
      pingTimer.unref?.()
      pingTimers.add(pingTimer)
      try {
        opened.ping((error) => {
          clearPing()
          if (error) kill()
        })
      } catch {
        kill()
      }
    })
    sessions.set(origin, opened)
    return opened
  }

  /**
   * One request for one token, answered in a push service's words: to the address that token is known at, and to the
   * other one when that says it isn't a device's (it may be the other's). Whichever takes it is asked first next time.
   */
  async function post(to: string, headers: http2.OutgoingHttpHeaders, payload: string): Promise<Answer> {
    const { other } = options
    if (!other) {
      const answer = answerFor(...(await ask(options.origin, to, headers, payload)))
      if (answer.status === 410) liveTimestamps.delete(to)
      return answer
    }
    const [first, second] = elsewhere.has(to) ? [other, options.origin] : [options.origin, other]
    const [status, reason] = await ask(first, to, headers, payload)
    if (!(status === 400 && reason === 'BadDeviceToken')) {
      const answer = answerFor(status, reason)
      if (answer.status === 410) {
        elsewhere.delete(to)
        liveTimestamps.delete(to)
      }
      return answer
    }
    const [again, why] = await ask(second, to, headers, payload)
    const answer = answerFor(again, why)
    if (again === 200) {
      if (second === other) {
        if (!elsewhere.has(to) && elsewhere.size >= REMEMBERED) {
          const oldest = elsewhere.values().next().value
          if (oldest !== undefined) elsewhere.delete(oldest)
        }
        elsewhere.add(to)
      } else elsewhere.delete(to)
    } else if (answer.status === 410) {
      elsewhere.delete(to)
      liveTimestamps.delete(to)
    }
    return answer
  }

  /** One HTTP/2 request attempt to one of Apple's addresses using a specific provider token. */
  function askOnce(origin: string, to: string, headers: http2.OutgoingHttpHeaders, payload: string, usedToken: string): Promise<[number, string | undefined]> {
    return new Promise((resolve) => {
      let status = 0
      let settled = false
      let buffered = 0
      const chunks: Buffer[] = []
      const done = () => {
        if (settled) return
        settled = true
        let reason: string | undefined
        try {
          reason = (JSON.parse(Buffer.concat(chunks).toString() || '{}') as { reason?: string }).reason
        } catch {
          // Not Apple's JSON: the status says enough.
        }
        resolve([status, reason])
      }
      let session: http2.ClientHttp2Session | undefined
      let stream: http2.ClientHttp2Stream
      try {
        session = connection(origin)
        stream = session.request({
          ':method': 'POST',
          ':path': `/3/device/${to}`,
          authorization: `bearer ${usedToken}`,
          ...headers,
          'content-type': 'application/json',
        })
      } catch {
        if (session && sessions.get(origin) === session) sessions.delete(origin)
        return done()
      }
      stream.setTimeout(patienceMs, () => {
        status = 0
        stream.close(http2.constants.NGHTTP2_CANCEL)
        // A timed-out stream often means a blackholed/half-open socket: evict and destroy it so the next push opens fresh.
        if (sessions.get(origin) === session) sessions.delete(origin)
        if (session && !session.destroyed) session.destroy()
      })
      stream.on('response', (headers) => (status = Number(headers[':status']) || 0))
      stream.on('data', (chunk: Buffer) => {
        if (buffered >= MAX_RESPONSE_BYTES) return
        chunks.push(chunk)
        buffered += chunk.length
      })
      // Once, whichever way it ends: answered, cut off or timed out.
      stream.on('close', done)
      stream.on('error', () => {})
      stream.end(payload)
    })
  }

  /** One request to one of Apple's addresses: its status (0 when it couldn't be reached) and its reason, if it gave one. */
  async function ask(origin: string, to: string, headers: http2.OutgoingHttpHeaders, payload: string): Promise<[number, string | undefined]> {
    // Compute the provider token outside stream-creation error handling so signing errors aren't masked as 503.
    const usedToken = providerToken()
    let [status, reason] = await askOnce(origin, to, headers, payload, usedToken)
    if (status === 403 && reason === 'ExpiredProviderToken') {
      const fresh = rotateToken(usedToken)
      if (fresh) {
        ;[status, reason] = await askOnce(origin, to, headers, payload, fresh)
      }
    }
    // (A token of the other address's is no news: only the answer that's passed on is worth a line.)
    const quiet = options.other && status === 400 && reason === 'BadDeviceToken' && origin === (elsewhere.has(to) ? options.other : options.origin)
    if (status !== 200 && !quiet) console.warn(`Murmur push: Apple ${status ? `answered ${status}${reason ? ` (${reason})` : ''}` : 'couldn’t be reached'}.`)
    return [status, reason]
  }

  const send = (alert: Alert) =>
    post(
      alert.token,
      {
        'apns-push-type': 'alert',
        'apns-topic': options.topic,
        // Always at once: the extension can only rewrite an alert that's shown, and one held back for a
        // better moment (priority 5) is shown late or, with the device on low power, not at all.
        'apns-priority': '10',
        'apns-expiration': expiration(alert.ttl),
        ...(alert.topic && { 'apns-collapse-id': alert.topic }),
      },
      payloadFor(alert),
    )

  /** A Live Activity's new state, to the activity's own token. */
  const update = (u: Update) => {
    const now = Date.now()
    const prev = liveTimestamps.get(u.token)
    const floor = Math.floor(now / 1000)
    const timestamp = prev !== undefined && prev >= floor ? prev + 1 : floor
    liveTimestamps.delete(u.token)
    if (liveTimestamps.size >= REMEMBERED) {
      const oldest = liveTimestamps.keys().next().value
      if (oldest !== undefined) liveTimestamps.delete(oldest)
    }
    liveTimestamps.set(u.token, timestamp)
    return post(
      u.token,
      {
        'apns-push-type': 'liveactivity',
        'apns-topic': `${options.topic}.push-type.liveactivity`,
        // News that can wait needn't spend an immediate update.
        'apns-priority': u.urgency === 'low' ? '5' : '10',
        'apns-expiration': expiration(u.ttl),
      },
      livePayloadFor(u.state, now, prev, u),
    )
  }

  return {
    send,
    update,
    close() {
      for (const timer of pingTimers) clearTimeout(timer)
      pingTimers.clear()
      for (const session of sessions.values()) session.close()
      sessions.clear()
      liveTimestamps.clear()
    },
  }
}

// ── A simulator ─────────────────────────────────────────────────────────────

export type SimulatorOptions = {
  /** The simulator's UDID. */
  udid: string
  /** The app's bundle id. */
  topic: string
  /** The command that reaches it. Tests pass a stand-in. */
  xcrun?: string
  /** How long to wait for simctl before killing it. */
  timeoutMs?: number
  /** The most simctl processes allowed to run at once. */
  maxConcurrent?: number
}

/**
 * A simulator on this Mac, for developing the app: each note is handed to
 * `xcrun simctl push`, as Apple would deliver it. The device token is the
 * app's made-up one and goes nowhere.
 */
export function createSimulator({ udid, topic, xcrun = 'xcrun', timeoutMs = PATIENCE_MS, maxConcurrent = 8 }: SimulatorOptions) {
  let active = 0

  function send(alert: Alert): Promise<Answer> {
    if (active >= maxConcurrent) {
      console.warn('Murmur push: too many simulator notifications at once.')
      return Promise.resolve({ status: 503 })
    }
    active++
    return new Promise((resolve) => {
      let settled = false
      let child: ReturnType<typeof spawn> | undefined
      const finish = (answer: Answer) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        active--
        resolve(answer)
      }
      const timer = setTimeout(() => {
        console.warn('Murmur push: the simulator took too long to answer.')
        child?.kill('SIGKILL')
        finish({ status: 503 })
      }, timeoutMs)
      timer.unref?.()
      try {
        child = spawn(xcrun, ['simctl', 'push', udid, topic, '-'], { stdio: ['pipe', 'ignore', 'ignore'] })
      } catch (error) {
        console.warn(`Murmur push: couldn’t reach the simulator (${(error as Error).message}).`)
        return finish({ status: 503 })
      }
      // No xcrun here (not a Mac with Xcode): as good as Apple being away.
      child.on('error', (error) => {
        console.warn(`Murmur push: couldn’t reach the simulator (${error.message}).`)
        finish({ status: 503 })
      })
      child.on('exit', (code) => {
        if (code !== 0) console.warn(`Murmur push: the simulator turned a notification away (simctl exited ${code}).`)
        finish({ status: code === 0 ? 201 : 502 })
      })
      child.stdin?.on('error', () => {})
      child.stdin?.end(payloadFor(alert))
    })
  }
  /** simctl push takes only an app's own notifications, not a Live Activity's (`xcrun simctl help push`): let go, as if sent. */
  function update(): Promise<Answer> {
    console.log('Murmur push: a Live Activity update was let go (a simulator can’t be sent one).')
    return Promise.resolve({ status: 201 })
  }
  return { send, update, close() {} }
}
