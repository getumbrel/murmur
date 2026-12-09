// Where the forwarder hands each notification on: Apple's push service (APNs),
// which is the only way to reach Murmur's iPhone app while it's closed, or, for
// development on a Mac, a simulator. Either way it's one alert whose visible
// words are Murmur's own and the same for everyone, carrying the note still
// encrypted for the device; the app's notification extension reads it and
// shows the note in their place. A Live Activity is told only how its agent is
// doing, in one word. What either says back is turned into what a push service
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

/** What a Live Activity can be told: how the agent it shows is doing, and nothing else. */
export const STATES = ['working', 'asking', 'done'] as const
export type State = (typeof STATES)[number]

/** One Live Activity's new state, as the forwarder took it. */
export type Update = {
  /** The activity, as Apple knows it (hex): its own token, not the device's. */
  token: string
  state: State
  /** How long it's worth trying a device that's away, in seconds. */
  ttl: number
}

/** What a push service says back: 201 sent, 410 gone (Murmur forgets the device), 429 later, 502 refused, 503 unreachable. */
export type Answer = { status: number; retryAfter?: number }

/** What a device shows when it can't read the note (or before it has). */
const ALERT = { title: 'Murmur', body: 'Something new from your agents.' }

/** What Apple is sent. `m` is the note, still encrypted; `k`, the key it's for. */
export function payloadFor({ body, kid }: Pick<Alert, 'body' | 'kid'>) {
  return JSON.stringify({ aps: { alert: ALERT, 'mutable-content': 1, sound: 'default' }, m: body.toString('base64url'), k: kid })
}

/** How long a Live Activity's state holds: then it shows as out of touch, or, done, leaves the Lock Screen. */
const QUARTER_HOUR = 15 * 60

/**
 * What Apple is sent for a Live Activity: the word alone. iOS reads it itself,
 * so it can't be encrypted, and the phone has the rest from when the activity
 * began. Done ends it: it leaves the island and stays on the Lock Screen.
 */
export function livePayloadFor(state: State, now = Date.now()) {
  const timestamp = Math.floor(now / 1000)
  const aps =
    state === 'done'
      ? { timestamp, event: 'end', 'content-state': { state }, 'dismissal-date': timestamp + QUARTER_HOUR }
      : { timestamp, event: 'update', 'content-state': { state }, 'stale-date': timestamp + QUARTER_HOUR }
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
}

/** Apple asks for a new provider token at most every 20 minutes, and takes one for an hour. */
const TOKEN_MS = 50 * 60 * 1000
/** Longer than Apple ever takes to answer. */
const PATIENCE_MS = 10_000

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
  let signing: KeyObject | undefined
  let token: { value: string; at: number } | undefined
  const sessions = new Map<string, http2.ClientHttp2Session>()
  /** Tokens the other address took: asked there first from then on. Only in memory, and only so many. */
  const elsewhere = new Set<string>()

  function providerToken() {
    const now = Date.now()
    if (token && now - token.at < TOKEN_MS) return token.value
    signing ??= createPrivateKey(options.key)
    const unsigned = `${b64(JSON.stringify({ alg: 'ES256', kid: options.keyId }))}.${b64(JSON.stringify({ iss: options.teamId, iat: Math.floor(now / 1000) }))}`
    // JWTs take the signature as r‖s, not DER.
    const signature = createSign('SHA256').update(unsigned).sign({ key: signing, dsaEncoding: 'ieee-p1363' })
    token = { value: `${unsigned}.${b64(signature)}`, at: now }
    return token.value
  }

  function connection(origin: string) {
    const session = sessions.get(origin)
    if (session && !session.closed && !session.destroyed) return session
    const opened = http2.connect(origin)
    // A request on it fails, and the next one opens another.
    opened.on('error', (error) => console.warn(`Murmur push: the connection to Apple failed (${error.message}).`))
    const drop = () => {
      if (sessions.get(origin) === opened) sessions.delete(origin)
    }
    opened.on('close', drop)
    // Apple is closing it: what's under way finishes, and what's next goes on a new one.
    opened.on('goaway', drop)
    sessions.set(origin, opened)
    return opened
  }

  /**
   * One request for one token, answered in a push service's words: to the address that token is known at, and to the
   * other one when that says it isn't a device's (it may be the other's). Whichever takes it is asked first next time.
   */
  async function post(to: string, headers: http2.OutgoingHttpHeaders, payload: string): Promise<Answer> {
    const { other } = options
    if (!other) return answerFor(...(await ask(options.origin, to, headers, payload)))
    const [first, second] = elsewhere.has(to) ? [other, options.origin] : [options.origin, other]
    const [status, reason] = await ask(first, to, headers, payload)
    if (!(status === 400 && reason === 'BadDeviceToken')) return answerFor(status, reason)
    const [again, why] = await ask(second, to, headers, payload)
    if (again === 200) {
      if (second === other) {
        if (elsewhere.size >= REMEMBERED) elsewhere.clear()
        elsewhere.add(to)
      } else elsewhere.delete(to)
    }
    return answerFor(again, why)
  }

  /** One request to one of Apple's addresses: its status (0 when it couldn't be reached) and its reason, if it gave one. */
  function ask(origin: string, to: string, headers: http2.OutgoingHttpHeaders, payload: string): Promise<[number, string | undefined]> {
    return new Promise((resolve) => {
      let status = 0
      const chunks: Buffer[] = []
      const done = () => {
        let reason: string | undefined
        try {
          reason = (JSON.parse(Buffer.concat(chunks).toString() || '{}') as { reason?: string }).reason
        } catch {
          // Not Apple's JSON: the status says enough.
        }
        if (status === 403 && reason === 'ExpiredProviderToken') token = undefined
        // (A token of the other address's is no news: only the answer that's passed on is worth a line.)
        const quiet = options.other && status === 400 && reason === 'BadDeviceToken' && origin === (elsewhere.has(to) ? options.other : options.origin)
        if (status !== 200 && !quiet) console.warn(`Murmur push: Apple ${status ? `answered ${status}${reason ? ` (${reason})` : ''}` : 'couldn’t be reached'}.`)
        resolve([status, reason])
      }
      let stream: http2.ClientHttp2Stream
      try {
        stream = connection(origin).request({
          ':method': 'POST',
          ':path': `/3/device/${to}`,
          authorization: `bearer ${providerToken()}`,
          ...headers,
          'content-type': 'application/json',
        })
      } catch {
        return done()
      }
      stream.setTimeout(PATIENCE_MS, () => stream.close(http2.constants.NGHTTP2_CANCEL))
      stream.on('response', (headers) => (status = Number(headers[':status']) || 0))
      stream.on('data', (chunk: Buffer) => chunks.push(chunk))
      // Once, whichever way it ends: answered, cut off or timed out.
      stream.on('close', done)
      stream.on('error', () => {})
      stream.end(payload)
    })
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
  const update = (update: Update) =>
    post(
      update.token,
      {
        'apns-push-type': 'liveactivity',
        'apns-topic': `${options.topic}.push-type.liveactivity`,
        // At once too: a state held back for a better moment is the wrong one by then.
        'apns-priority': '10',
        'apns-expiration': expiration(update.ttl),
      },
      livePayloadFor(update.state),
    )

  return {
    send,
    update,
    close() {
      for (const session of sessions.values()) session.close()
      sessions.clear()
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
}

/**
 * A simulator on this Mac, for developing the app: each note is handed to
 * `xcrun simctl push`, as Apple would deliver it. The device token is the
 * app's made-up one and goes nowhere.
 */
export function createSimulator({ udid, topic, xcrun = 'xcrun' }: SimulatorOptions) {
  function send(alert: Alert): Promise<Answer> {
    return new Promise((resolve) => {
      const child = spawn(xcrun, ['simctl', 'push', udid, topic, '-'], { stdio: ['pipe', 'ignore', 'ignore'] })
      // No xcrun here (not a Mac with Xcode): as good as Apple being away.
      child.on('error', (error) => {
        console.warn(`Murmur push: couldn’t reach the simulator (${error.message}).`)
        resolve({ status: 503 })
      })
      child.on('exit', (code) => {
        if (code !== 0) console.warn(`Murmur push: the simulator turned a notification away (simctl exited ${code}).`)
        resolve({ status: code === 0 ? 201 : 502 })
      })
      child.stdin.on('error', () => {})
      child.stdin.end(payloadFor(alert))
    })
  }
  /** simctl push takes only an app's own notifications, not a Live Activity's (`xcrun simctl help push`): let go, as if sent. */
  function update(): Promise<Answer> {
    console.log('Murmur push: a Live Activity update was let go (a simulator can’t be sent one).')
    return Promise.resolve({ status: 201 })
  }
  return { send, update, close() {} }
}
