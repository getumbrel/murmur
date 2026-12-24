// Anywhere: reaching this Murmur from away from home, with nothing to set up
// on a router. Murmur's iPhone app (ios/) is the other half.
//
//   GET    /murmur/anywhere                    → {available, on, id, relay, port, phones}, or
//                                                {available: false} where the library can’t be loaded
//   PUT    /murmur/anywhere {on}               → turns it on or off; off keeps the phones
//   DELETE /murmur/anywhere/phones/<id>        → forgets one, and hangs up on it
//   POST   /murmur/anywhere/code               → {code, expires}: a one-time code, which is how a phone
//                                                comes to know this Murmur, good for ten minutes
//   All but the code answer what GET answers. 409 {error: 'off'} is a code
//   asked for while it's turned off; 409 {error: 'unavailable'}, no library.
//
// Under it is the iroh library (anywhere-iroh.ts): Murmur's server and each
// phone have a key of their own, and two devices that know each other's get an
// encrypted connection, straight to each other when the network allows and
// through a relay when it doesn't. A phone opens a stream per request, and
// each carries one HTTP/1.1 exchange, just what it would have sent to Murmur's
// own port, which is where it's passed on (docs/ANYWHERE.md).
//
// Who may come in: a phone Murmur knows, by the id the library vouches for.
// Anyone else gets one stream for one thing, POST /murmur/anywhere/pair
// {code, name}, answered here and never passed on. A code that's good, unused
// and in time makes them a known phone, and tells them what a phone needs to
// know of this Murmur: {ok, port, address}. Anything else is 403 {error:
// 'code'} and goodbye, or 429 {error: 'busy'} while the door is shut after
// too many wrong ones. Every answer Anywhere gives itself says so in a header
// of its own (`MARK`), which Murmur's own listener never sends: so the app can
// tell "this Murmur no longer knows this device" (403, `unknown`) from any
// page of Murmur's, and never shows one of these as if it were Murmur.
//
// It never starts just because the server did. The first code asked for turns it
// on, and it stays on across restarts until it's turned off (PUT {on: false}),
// which only turning it on again undoes: Settings does, when a device is added.

import type http from 'node:http'
import net from 'node:net'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { mind, sameRelays } from './anywhere-fallback.ts'
import { loadIroh } from './anywhere-iroh.ts'
import { writeAtomicSync } from './atomic-file.ts'
import { cleanName, dataDir, setting } from './config.ts'
import { readJson, sendJson } from './http.ts'
import { claimOf, MAX_PHONES, proofOf, signVouch } from './vouch.ts'

export const ALPN = 'murmur/1'
export const PAIR_PATH = '/murmur/anywhere/pair'
/** How long a code is good for. */
export const CODE_MS = 10 * 60_000
/** Wrong codes in a minute before the door shuts to strangers, for a minute. */
export const MAX_FAILURES = 5
export const WINDOW_MS = 60_000
/** How long someone Murmur doesn't know has to hand over a code. */
export const PAIR_PATIENCE_MS = 10_000
/**
 * The header on every answer Anywhere gives itself, never on one passed on from Murmur's listener, saying which it is:
 * `paired`, `code`, `busy`, or `unknown` (this device isn't one this Murmur knows: never added, or removed since).
 * The apps go by it (Exchange in MurmurKit and the Android relay): `unknown` is the one that has them let go of a Murmur.
 */
export const MARK = 'murmur-anywhere'
/** How long a refusal has to arrive before the connection it's on is closed. */
const REFUSAL_MS = 1000
/** How long a new code waits for Anywhere to find its relay, so the code can say where to start. */
const READY_PATIENCE_MS = 4000
/** How often to try again when it's on and couldn't start (no network yet, say). */
const RETRY_MS = 30_000
/** Node's own limit on a request's headers is 16 KB; a pair's body is a code and a name. */
const HEAD_LIMIT = 32 * 1024
const BODY_LIMIT = 1024
/** Concurrency bounds so no peer or flood of strangers can exhaust sockets or memory. */
export const MAX_KNOWN_CONNECTIONS = 64
export const MAX_STRANGER_CONNECTIONS = 16
export const MAX_STREAMS_PER_CONNECTION = 64

// ── What it rides on ────────────────────────────────────────────────────────
// The little of the library this needs, so everything here runs in the tests
// on a stand-in.

/** One stream of a connection: bytes each way, each way with an end of its own. */
export type Stream = {
  /** The phone's next bytes; null once it has said all it will. Rejects when the stream breaks. */
  read(): Promise<Buffer | null>
  /** Resolves once the bytes are on their way, which is what holds a fast sender to a slow phone. */
  write(bytes: Buffer): Promise<void>
  /** Nothing more from this side. */
  finish(): Promise<void>
  /** Resolves once the phone has everything that was sent and finished, has stopped listening, or has gone. */
  left(): Promise<void>
  /** This side has stopped listening. */
  stop(): void
  /** Dropped, both ways. */
  reset(): void
}

export type Connection = {
  /** Who's calling (64 hex): the library has checked they hold the key that goes with it. */
  remoteId: string
  /** The caller's next stream; null once the connection is over. */
  accept(): Promise<Stream | null>
  /** Hangs up. The reason is a word for the other side's logs. */
  close(reason: string): void
}

export type Endpoint = {
  /** The relay it's reachable through, once it has found one. */
  relay(): string | null
  /** Resolves once it has a relay. */
  ready(): Promise<void>
  /** Where it listens on this machine, for a caller that's told (the tests). */
  addresses(): string[]
  /** Closes it, and every connection with it. */
  close(): Promise<void>
  /** Tells `told` the relays it's at home on, now and each time that changes. Returns how to stop telling. */
  watchHome(told: (relays: string[]) => void): () => void
  /** Adds the library's makers' public relays to those it may use, or takes them away again (anywhere-fallback.ts). */
  usePublic(on: boolean): Promise<void>
  /** Those public relays. */
  publicRelays(): string[]
}

export type Library = {
  /** The id that goes with a secret key (64 hex). */
  idOf(key: Buffer): string
  /**
   * Opens for callers. Each one that arrives, already shown to be who it says,
   * is handed to `serve`. `relays`: null for the library's own (its makers'
   * relays, and the lookup that finds an id), or a set to use in their place.
   */
  bind(options: { key: Buffer; alpn: string; relays: string[] | null }, serve: (connection: Connection) => void): Promise<Endpoint>
}

// ── The code ────────────────────────────────────────────────────────────────
// What a phone that can't find Murmur by itself scans or pastes:
//
//   MURMUR://ANYWHERE/<BASE32>[/<RELAY NAME>]      one of Murmur's own relays, or none
//   murmur://anywhere/<base32>?r=<relay URL>         a relay of someone's own
//
// The base32 (RFC 4648's alphabet, no padding) is one version byte, the
// server's id (32 bytes) and a secret (10 random bytes). The phone calls that
// id and sends the base32 back, in lowercase, as the code. With Murmur's own
// relays (or none) the whole code is in capitals: those are all letters a code
// picture can hold in its compact alphanumeric form, so the picture is 45
// dots across instead of 61. A relay of someone's own is a URL, which can't
// be written that way, so it keeps the long form. Every reader takes either,
// in any case, and the base32 is always read (and scrambled, vouch.ts) in
// lowercase.

const CODE_START = 'murmur://anywhere/'
/** Murmur's own relays (`RELAYS`) by the short names a code calls them. */
export const RELAY_NAMES: Record<string, string> = {
  FRA: 'https://murmur-relay-fra.umbrel.com/',
  NYC: 'https://murmur-relay-nyc.umbrel.com/',
  SGP: 'https://murmur-relay-sgp.umbrel.com/',
}
const hostOf = (url: string) => {
  try {
    return new URL(url).host.toLowerCase()
  } catch {
    return null
  }
}
/** A relay's short name, when it's one of Murmur's own. */
export const relayName = (relay: string) =>
  Object.entries(RELAY_NAMES).find(([, url]) => hostOf(url) === hostOf(relay))?.[0] ?? null
const CODE_VERSION = 1
const ID_BYTES = 32
const SECRET_BYTES = 10
const CODE_BYTES = 1 + ID_BYTES + SECRET_BYTES
const CODE_LETTERS = Math.ceil((CODE_BYTES * 8) / 5)
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'

function base32(bytes: Buffer) {
  let out = ''
  let held = 0
  let bits = 0
  for (const byte of bytes) {
    held = (held << 8) | byte
    bits += 8
    while (bits >= 5) {
      bits -= 5
      out += ALPHABET[(held >>> bits) & 31]
    }
    held &= (1 << bits) - 1
  }
  return bits ? out + ALPHABET[(held << (5 - bits)) & 31] : out
}

function unbase32(text: string) {
  const out: number[] = []
  let held = 0
  let bits = 0
  for (const letter of text) {
    const value = ALPHABET.indexOf(letter)
    if (value < 0) return null
    held = (held << 5) | value
    bits += 5
    if (bits < 8) continue
    bits -= 8
    out.push((held >>> bits) & 255)
    held &= (1 << bits) - 1
  }
  return Buffer.from(out)
}

/** A code as it's scanned or pasted: who to call, the secret that says they were asked, and where to start looking. */
export function writeCode(id: string, secret: Buffer, relay?: string | null) {
  const letters = lettersOf(id, secret)
  const name = relay ? relayName(relay) : null
  if (relay && !name) return `${CODE_START}${letters}?r=${encodeURIComponent(relay)}`
  return `${CODE_START}${letters}${name ? `/${name}` : ''}`.toUpperCase()
}

/** A code's own letters: what a phone sends back, and what it shows the gate a scramble of (vouch.ts). */
const lettersOf = (id: string, secret: Buffer) => base32(Buffer.concat([Buffer.of(CODE_VERSION), Buffer.from(id, 'hex'), secret]))

/** What a code says, from the whole of it or only its base32 (what a phone sends back). Null when it isn't one. */
export function readCode(code: unknown): { id: string; secret: Buffer } | null {
  if (typeof code !== 'string' || code.length > 512) return null
  const text = code.trim()
  // (Its letters, before any relay: a name after a "/", or a URL after a "?".)
  const body = (text.toLowerCase().startsWith(CODE_START) ? text.slice(CODE_START.length) : text).split(/[?/]/)[0]
  const bytes = body.length === CODE_LETTERS ? unbase32(body.toLowerCase()) : null
  if (bytes?.length !== CODE_BYTES || bytes[0] !== CODE_VERSION) return null
  return { id: bytes.subarray(1, 1 + ID_BYTES).toString('hex'), secret: bytes.subarray(1 + ID_BYTES) }
}

const sha = (value: Buffer) => createHash('sha256').update(value).digest()

/**
 * Whether a code handed over is the one that's out. The secrets are always
 * compared, and as digests, so a code that's malformed, late or already used
 * takes as long to turn away as one that's nearly right.
 */
export function codeMatches(given: unknown, id: string, out: { secret: Buffer; expires: number } | null, now = Date.now()) {
  const read = readCode(given)
  const same = timingSafeEqual(sha(read?.secret ?? Buffer.alloc(0)), sha(out?.secret ?? randomBytes(SECRET_BYTES)))
  return same && !!read && !!out && read.id === id && out.expires > now
}

// ── What's kept ─────────────────────────────────────────────────────────────

export type Phone = {
  /** Its id (64 hex). */
  id: string
  name: string
  /** When it was added, and when it last came or went (ms since epoch). */
  added: number
  seen: number | null
}

/** DATA_DIR/anywhere.json. */
type Kept = {
  /** This server's secret key (hex), made the first time Anywhere is turned on. Never logged. */
  key?: string
  /** True once it's on; false once it's turned off by hand. Missing until either. */
  on?: boolean
  phones?: Phone[]
  /** Where this Murmur was last open in a browser when a code was asked for ("http://umbrel.local:18793"): what a phone is told of where it lives. */
  address?: string
}

export type Status =
  | { available: false }
  | { available: true; on: boolean; id?: string; relay: string | null; port: number; phones: (Phone & { here: boolean })[] }

export type Deps = {
  /** The library, or null where it can't be loaded. Asked for the first time it's needed. */
  library: () => Promise<Library | null>
  /** Where the key and the phones are kept between restarts. */
  file: () => string
  /** Murmur's own listener, which is where a phone's requests go. */
  port: number
  host?: string
  /** The header that listener asks of every request, in an app that keeps the server to itself: Anywhere adds it to each it passes on. */
  access?: Access
  /** Relays to use in place of the library's own, or null. */
  relays?: () => string[] | null
  /** Whether those are Murmur's own, which give way to the library's makers' public ones while none can be reached (anywhere-fallback.ts). */
  fallback?: () => boolean
  /** Whether a relay answers (the tests). */
  probe?: (relay: string) => Promise<boolean>
  /** The gate that Murmur's own relays ask who to let in (vouch.ts), or null where the relays aren't Murmur's. */
  gate?: () => string | null
  /** How the gate is told (the tests). */
  tell?: typeof fetch
  /** This machine's name on its network, in place of what it calls itself (the tests). */
  machine?: () => string
  /** Told of each phone Murmur no longer knows (its notifications stop: notifications.ts). */
  forgot?: (phone: string) => void
}

/** Turned off by hand: only turning it on in Settings changes that. */
export class OffError extends Error {}
/** No library on this machine. */
export class UnavailableError extends Error {}

const ID = /^[0-9a-f]{64}$/
/** How long the gate is waited for, how soon it's told again when it couldn't be, and how often when it could. */
const TELL_PATIENCE_MS = 4000
const TELL_RETRY_MS = 60_000
const TELL_AGAIN_MS = 12 * 60 * 60_000
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * A page's address as a phone is told it: its origin, when it's one another
 * device could use. A page on this machine itself (localhost) says nothing of
 * where Murmur is to anyone else, and neither does the app's own page, which
 * a phone's Murmur sees the same way.
 */
export function addressOf(origin: unknown) {
  if (typeof origin !== 'string' || origin.length > 300 || !URL.canParse(origin)) return null
  const url = new URL(origin)
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || LOOPBACK.has(url.hostname) || url.username || url.password) return null
  return url.origin
}

/**
 * This machine's own name on its network, for a Murmur that's only ever been
 * opened on the machine itself ("http://studio.local:3000"). A container's
 * made-up name (twelve hex digits) is nobody's name for anything.
 */
export function machineAddress(port: number, name = hostname()) {
  if (!name || LOOPBACK.has(name) || /^[0-9a-f]{12}$/.test(name) || !URL.canParse(`http://${name}`)) return null
  return `http://${name.toLowerCase()}:${port}`
}
const wait = (ms: number) => new Promise<void>((done) => void setTimeout(done, ms).unref?.())

/** Once a socket that was full has room again, or has closed. */
const drained = (socket: net.Socket) =>
  new Promise<void>((go) => {
    const done = () => {
      socket.off('drain', done).off('close', done)
      go()
    }
    socket.once('drain', done).once('close', done)
  })

// ── A request, read off a stream ────────────────────────────────────────────

type Head = {
  method: string
  path: string
  /** The body's length, when it says. */
  length: number | null
  /** Whether the request body uses chunked transfer coding. */
  chunked: boolean
  /** The head as it's passed on, and whatever of the body came with it. */
  bytes: Buffer
  rest: Buffer
  /** It asks to become something else (a WebSocket), so the stream stays open both ways. */
  upgrade: boolean
}

const END = Buffer.from('\r\n\r\n')
const CRLF = Buffer.from('\r\n')
/** Headers a proxy in front of Murmur would set. A phone isn't one, and doesn't get to say them. */
const FORWARDED = /^(x-forwarded-[^:\s]*|forwarded)\s*:/i
const CONNECTION = /^(connection|keep-alive)\s*:/i
const MARK_HEADER = new RegExp(`^${MARK}\\s*:`, 'i')

/** Strips any `murmur-anywhere` header (and folded continuations) so only Anywhere itself can ever send `MARK`. */
function stripMark(rawHead: Buffer) {
  const lines = rawHead.toString('latin1').split('\r\n')
  const kept: string[] = [lines[0]]
  let dropping = false
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (!/^[ \t]/.test(line)) dropping = MARK_HEADER.test(line)
    if (!dropping) kept.push(line)
  }
  return Buffer.from(kept.join('\r\n'), 'latin1')
}

/** Incremental HTTP/1.1 chunked body framing tracker so truncated chunked uploads don't leak loopback sockets. */
function createChunkedTracker() {
  let state: 'size' | 'data' | 'crlf' | 'trailers' | 'done' | 'invalid' = 'size'
  let remaining = 0
  let buf: Buffer = Buffer.alloc(0)
  return {
    get done() {
      return state === 'done'
    },
    feed(chunk: Buffer) {
      if (!chunk.length || state === 'done' || state === 'invalid') return
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      for (;;) {
        if (state === 'size') {
          const nl = buf.indexOf(CRLF)
          if (nl < 0) {
            if (buf.length > HEAD_LIMIT) {
              state = 'invalid'
              buf = Buffer.alloc(0)
            }
            return
          }
          const line = buf.subarray(0, nl).toString('latin1').split(';')[0].trim()
          buf = buf.subarray(nl + 2)
          if (!/^[0-9a-f]+$/i.test(line)) {
            state = 'invalid'
            buf = Buffer.alloc(0)
            return
          }
          const size = parseInt(line, 16)
          if (!Number.isSafeInteger(size)) {
            state = 'invalid'
            buf = Buffer.alloc(0)
            return
          }
          if (size === 0) {
            state = 'trailers'
          } else {
            remaining = size
            state = 'data'
          }
        } else if (state === 'data') {
          if (buf.length < remaining) {
            remaining -= buf.length
            buf = Buffer.alloc(0)
            return
          }
          buf = buf.subarray(remaining)
          remaining = 0
          state = 'crlf'
        } else if (state === 'crlf') {
          if (buf.length < 2) return
          if (buf[0] !== 13 || buf[1] !== 10) {
            state = 'invalid'
            buf = Buffer.alloc(0)
            return
          }
          buf = buf.subarray(2)
          state = 'size'
        } else if (state === 'trailers') {
          const nl = buf.indexOf(CRLF)
          if (nl < 0) {
            if (buf.length > HEAD_LIMIT) {
              state = 'invalid'
              buf = Buffer.alloc(0)
            }
            return
          }
          const line = buf.subarray(0, nl)
          buf = buf.subarray(nl + 2)
          if (line.length === 0) {
            state = 'done'
            buf = Buffer.alloc(0)
            return
          }
        } else {
          return
        }
      }
    },
  }
}

/** A header Murmur's listener asks for, as an app that keeps the server to itself sets it (app.ts, `requireHeader`). */
export type Access = { name: string; value: string }

/**
 * Reads a request's head off a stream and gets it ready to pass on: without
 * the headers only a proxy may set, and, unless it's an upgrade, asking Murmur
 * to hang up after answering, since a stream is one exchange. Null when what
 * arrives isn't a request, or the stream breaks first.
 *
 * `access`: the header the listener asks of everyone (the desktop app's). The
 * phone's own say of it, if any, is taken out and Anywhere's put in its place,
 * so a phone gets in as the app's window does without ever knowing it: it's
 * never in what goes back, since Murmur's listener takes it off every request
 * it reads (app.ts) and never says it.
 */
async function readHead(stream: Stream, access?: Access): Promise<Head | null> {
  let got = Buffer.alloc(0)
  let end = -1
  try {
    while ((end = got.indexOf(END)) < 0) {
      if (got.length >= HEAD_LIMIT) return null
      const bytes = await stream.read()
      if (!bytes) return null
      got = Buffer.concat([got, bytes])
    }
  } catch {
    return null
  }
  if (end > HEAD_LIMIT) return null
  const [line, ...headers] = got.subarray(0, end).toString('latin1').split('\r\n')
  const parts = line.split(' ')
  if (parts.length !== 3) return null
  const [method, target, version] = parts
  if (!/^[A-Z]+$/.test(method) || !target.startsWith('/') || !/^HTTP\/1\.[01]$/.test(version)) return null

  // A lone CR or LF inside a line is a line ending to some readers and not to others: nothing a browser sends, and
  // nothing to pass on, since what's taken out here must be what Murmur's listener doesn't see.
  if (/[\r\n]/.test(line) || headers.some((header) => /[\r\n]/.test(header))) return null
  const own = access && new RegExp(`^${access.name.replace(/[^a-z0-9]/gi, '\\$&')}\\s*:`, 'i')

  const kept: string[] = []
  let dropping = false
  let wantsUpgrade = false
  let hasUpgrade = false
  let length: number | null = null
  let chunked = false
  let hasTransferEncoding = false
  for (const header of headers) {
    // A line that starts with a space carries on the one before it, and goes where that went.
    if (!/^[ \t]/.test(header)) {
      dropping = FORWARDED.test(header) || CONNECTION.test(header) || !!own?.test(header)
      if (/^connection\s*:/i.test(header)) {
        const tokens = header.slice(header.indexOf(':') + 1).toLowerCase().split(',').map((t) => t.trim())
        if (tokens.includes('upgrade')) wantsUpgrade = true
      }
      if (/^upgrade\s*:/i.test(header) && header.slice(header.indexOf(':') + 1).trim().length > 0) {
        hasUpgrade = true
      }
      if (/^content-length\s*:/i.test(header)) {
        const raw = header.slice(header.indexOf(':') + 1).trim()
        if (!/^\d+$/.test(raw)) return null
        const parsed = Number(raw)
        if (!Number.isSafeInteger(parsed)) return null
        if (length !== null && length !== parsed) return null
        length = parsed
      }
      if (/^transfer-encoding\s*:/i.test(header)) {
        hasTransferEncoding = true
        const tokens = header.slice(header.indexOf(':') + 1).toLowerCase().split(',').map((t) => t.trim())
        if (tokens.includes('chunked')) chunked = true
      }
    }
    if (!dropping) kept.push(header)
  }
  if (hasTransferEncoding && length !== null) return null
  const upgrade = wantsUpgrade && hasUpgrade
  kept.push(upgrade ? 'Connection: Upgrade' : 'Connection: close')
  if (access) kept.push(`${access.name}: ${access.value}`)
  return {
    method,
    path: target.split('?')[0],
    length,
    chunked,
    bytes: Buffer.from(`${[line, ...kept].join('\r\n')}\r\n\r\n`, 'latin1'),
    rest: got.subarray(end + END.length),
    upgrade,
  }
}

/** A pair request's body: a code and a name. Null when it's too big, cut short or not JSON. */
async function readPair(stream: Stream, head: Head): Promise<{ code?: unknown; name?: unknown } | null> {
  if (head.length === null || !(head.length >= 0 && head.length <= BODY_LIMIT)) return null
  let got = head.rest
  try {
    while (got.length < head.length) {
      const bytes = await stream.read()
      if (!bytes) return null
      got = Buffer.concat([got, bytes])
    }
    const body: unknown = JSON.parse(got.subarray(0, head.length).toString('utf8'))
    return body && typeof body === 'object' ? body : null
  } catch {
    return null
  }
}

const REASONS: Record<number, string> = { 200: 'OK', 403: 'Forbidden', 429: 'Too Many Requests' }

/** An answer from Anywhere itself, written the way Murmur's own listener writes one, and marked as Anywhere's (`MARK`). */
async function answer(stream: Stream, status: number, body: { error: 'code' | 'busy' | 'unknown' } | { ok: true; port: number; address?: string }) {
  const json = Buffer.from(JSON.stringify(body))
  const head = [
    `HTTP/1.1 ${status} ${REASONS[status]}`,
    `${MARK}: ${'error' in body ? body.error : 'paired'}`,
    'content-type: application/json; charset=utf-8',
    `content-length: ${json.length}`,
    'cache-control: no-store',
    'connection: close',
  ]
  try {
    await stream.write(Buffer.concat([Buffer.from(`${head.join('\r\n')}\r\n\r\n`), json]))
    await stream.finish()
  } catch {
    // They've gone.
  }
}

// ── Anywhere ────────────────────────────────────────────────────────────────

export function createAnywhere(deps: Deps) {
  const host = !deps.host || deps.host === '0.0.0.0' || deps.host === '::' ? '127.0.0.1' : deps.host
  /** True when anywhere.json existed on disk but could not be read or parsed; prevents silently overwriting it with a fresh key. */
  let loadFailed = false
  let kept = load()
  let library: Promise<Library | null> | undefined
  let endpoint: Endpoint | null = null
  let id: string | undefined
  /** The one code that's out, until it's used, replaced or late. */
  let code: { secret: Buffer; expires: number; letters: string } | null = null
  /**
   * The code last spent and the phone it let in, until the code would have run out: that phone showing it again is only
   * asking because its answer was lost on the way, so it's answered again. Forgotten with a new code, or when it's off.
   */
  let spent: { secret: Buffer; expires: number; phone: string } | null = null
  /** Everyone connected right now, known or not yet. */
  const calls = new Set<Connection>()
  /** When codes were wrong lately, and until when the door is shut to strangers because of it. */
  let failures: number[] = []
  let shutUntil = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  /** Stops keeping to the fallback rule for the endpoint that's open (anywhere-fallback.ts). */
  let unmind: (() => void) | undefined
  let stopped = false
  /** Turning on, off and making a code happen one at a time. */
  let last: Promise<unknown> = Promise.resolve()
  const inTurn = <T>(fn: () => Promise<T>) => {
    const next = last.then(fn, fn)
    last = next.catch(() => {})
    return next
  }

  // ── Keeping ───────────────────────────────────────────────────────────────

  function load(): Kept {
    const file = deps.file()
    let raw: string
    try {
      raw = readFileSync(file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {}
      loadFailed = true
      console.warn(`Murmur: couldn’t read Anywhere’s settings at ${file} (${(error as Error).message}); leaving the file untouched.`)
      return {}
    }
    try {
      const parsed = JSON.parse(raw) as unknown
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('unexpected format')
      const saved = parsed as Kept
      if (saved.key !== undefined && (typeof saved.key !== 'string' || !ID.test(saved.key))) {
        throw new Error('invalid server key')
      }
      const phones = (Array.isArray(saved.phones) ? saved.phones : [])
        .filter((p) => p && ID.test(p.id) && typeof p.name === 'string')
        .slice(-MAX_PHONES)
      return {
        key: saved.key,
        on: typeof saved.on === 'boolean' ? saved.on : undefined,
        phones,
        ...(addressOf(saved.address) && { address: addressOf(saved.address)! }),
      }
    } catch (error) {
      loadFailed = true
      console.warn(`Murmur: Anywhere’s settings at ${file} are unreadable (${(error as Error).message}); leaving the file untouched.`)
      return {}
    }
  }

  /** Atomic, owner-only, like murmur.json: it holds the server's secret key. */
  function save() {
    if (loadFailed) return
    const file = deps.file()
    try {
      writeAtomicSync(file, JSON.stringify(kept, null, 2) + '\n', 0o600)
    } catch (error) {
      console.warn(`Murmur: couldn’t save Anywhere’s settings to ${file} (${(error as Error).message}).`)
    }
  }

  const theLibrary = () => (library ??= deps.library().catch(() => null))
  /** This server's id, which never changes once its key is made. */
  const myId = (lib: Library) => (id ??= lib.idOf(theKey()))
  const phones = () => kept.phones ?? []
  const known = (id: string) => phones().some((p) => p.id === id)
  const here = (id: string) => [...calls].some((c) => c.remoteId === id)

  /** This server's key, made the first time it's wanted. Refuses to generate a new key over an unreadable settings file. */
  function theKey() {
    if (loadFailed) throw new Error(`Anywhere’s settings at ${deps.file()} couldn’t be read; refusing to overwrite with a new key`)
    if (!kept.key || !ID.test(kept.key)) {
      kept = { ...kept, key: randomBytes(32).toString('hex') }
      save()
    }
    return Buffer.from(kept.key!, 'hex')
  }

  function remember(id: string, name: unknown, again = false) {
    const had = phones().find((p) => p.id === id)
    const named = cleanName(name) ?? had?.name ?? 'iPhone'
    const now = Date.now()
    // A phone that comes back with a code was added again, and says so: that's how a screen waiting on the code knows.
    const phone: Phone = had
      ? { ...had, name: named, ...(again && { added: now, seen: now }) }
      : { id, name: named, added: now, seen: again ? now : null }
    let next: Phone[]
    if (had) {
      next = phones().map((p) => (p.id === id ? phone : p))
    } else {
      const current = phones()
      const drop = current.length >= MAX_PHONES ? current.length - (MAX_PHONES - 1) : 0
      const evicted = drop ? current.slice(0, drop) : []
      next = [...current.slice(drop), phone]
      for (const gone of evicted) letGo(gone.id)
    }
    kept = { ...kept, phones: next }
    save()
  }

  /** A phone Murmur no longer knows is hung up on at once, and told nothing more. */
  function letGo(id: string) {
    for (const call of calls) if (call.remoteId === id) call.close('forgotten')
    deps.forgot?.(id)
  }

  function seen(id: string) {
    if (!known(id)) return
    kept = { ...kept, phones: phones().map((p) => (p.id === id ? { ...p, seen: Date.now() } : p)) }
    save()
  }

  // ── The gate ──────────────────────────────────────────────────────────────
  // Murmur's own relays let in only who a Murmur has vouched for (vouch.ts): this one says who's its own, signed
  // with its key, whenever that changes and again twice a day. Never waited on for long, and never in the way:
  // a gate that can't be told is told again shortly, and what it knew stands meanwhile.

  let telling: ReturnType<typeof setTimeout> | undefined
  /** Serialized so rapid changes coalesce cleanly and timestamps never arrive out of order. */
  let vouching: Promise<void> | null = null
  let vouchAgain = false
  /** When it last spoke: the gate takes the newest saying and lets a same-dated one lie, so no two share a time. */
  let saidAt = 0

  function vouch(): Promise<void> {
    clearTimeout(telling)
    telling = undefined
    if (vouching) {
      vouchAgain = true
      return vouching
    }
    vouching = (async () => {
      try {
        for (;;) {
          vouchAgain = false
          clearTimeout(telling)
          telling = undefined
          const gate = deps.gate?.()
          if (!gate || kept.on !== true || stopped) return
          const out = code && code.expires > Date.now() ? [claimOf(proofOf(code.letters))] : []
          saidAt = Math.max(Date.now(), saidAt + 1)
          const signed = signVouch(theKey(), { at: saidAt, phones: phones().slice(-MAX_PHONES).map((p) => p.id), claims: out })
          const told = await (deps.tell ?? fetch)(`${gate.replace(/\/$/, '')}/vouch`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(signed),
            signal: AbortSignal.timeout(TELL_PATIENCE_MS),
          }).then(
            (res) => res.ok,
            () => false,
          )
          if (stopped || kept.on !== true) return
          if (vouchAgain) continue
          clearTimeout(telling)
          telling = setTimeout(() => void vouch(), told ? TELL_AGAIN_MS : TELL_RETRY_MS)
          telling.unref?.()
          return
        }
      } finally {
        vouching = null
      }
    })()
    return vouching
  }

  // ── On and off ────────────────────────────────────────────────────────────

  async function open() {
    if (endpoint || stopped) return
    const lib = await theLibrary()
    if (stopped) return
    if (!lib) throw new UnavailableError()
    const key = theKey()
    // Before the relays are called, so they know this Murmur when it does.
    await vouch()
    if (stopped) return
    const relays = deps.relays?.() ?? null
    const bound = await lib.bind({ key, alpn: ALPN, relays }, (connection) => void serve(connection).catch(() => {}))
    if (stopped) {
      await bound.close().catch(() => {})
      return
    }
    endpoint = bound
    // Murmur's own relays, all out of reach for a while, give way to the public ones until they answer again.
    if (relays?.length && deps.fallback?.()) unmind = mind(endpoint, relays, { probe: deps.probe })
  }

  async function shut() {
    clearTimeout(retry)
    retry = undefined
    clearTimeout(telling)
    telling = undefined
    unmind?.()
    unmind = undefined
    code = null
    spent = null
    const was = endpoint
    endpoint = null
    for (const call of calls) call.close('off')
    await was?.close().catch(() => {})
  }

  async function turnOn() {
    const before = kept.on
    kept = { ...kept, on: true }
    try {
      await open()
    } catch (error) {
      kept = { ...kept, on: before }
      throw error
    }
    save()
  }

  /** On, as far as what's kept says: open it, and keep trying while something's in the way. */
  async function resume() {
    if (kept.on !== true || stopped) return
    try {
      await inTurn(async () => {
        if (kept.on === true) await open()
      })
    } catch (error) {
      // No library here now (data that came from another machine): it stays as it was kept.
      if (error instanceof UnavailableError) return
      console.warn(`Murmur: Anywhere couldn’t start (${(error as Error).message}); trying again shortly.`)
      retry = setTimeout(() => void resume(), RETRY_MS)
      retry.unref?.()
    }
  }

  // ── The door ──────────────────────────────────────────────────────────────

  const doorShut = () => Date.now() < shutUntil

  function wrongCode() {
    const now = Date.now()
    failures = [...failures.filter((t) => now - t < WINDOW_MS), now]
    if (failures.length < MAX_FAILURES) return
    failures = []
    shutUntil = now + WINDOW_MS
  }

  /**
   * A pair request, from anyone: answered here. A good code makes whoever sent
   * it a known phone, and is spent; the phone it let in can show it again, and
   * is answered again, until it would have run out. Resolves to whether it did.
   */
  async function pair(connection: Connection, stream: Stream, head: Head, isKnown = false) {
    const body = await readPair(stream, head)
    const lib = await theLibrary()
    const good = !!lib && codeMatches(body?.code, myId(lib), code)
    // The code that let this phone in, while it's the last one spent: shown again, it's because the answer was lost.
    const theirs = spent?.phone === connection.remoteId && known(spent.phone) ? spent : null
    const again = !good && !!lib && codeMatches(body?.code, myId(lib), theirs)
    if (!good && !again) {
      if (!isKnown) wrongCode()
      await answer(stream, 403, { error: 'code' })
      return false
    }
    if (good && code) {
      spent = { secret: code.secret, expires: code.expires, phone: connection.remoteId }
      code = null
      remember(connection.remoteId, body?.name, true)
      // The few minutes its code got it at the relays become its own, now that it's this Murmur's.
      void vouch()
    }
    // What a phone needs to know of this Murmur: the port its requests name, and where its person opens it in a browser
    // (for show, and for what Murmur's page works out from where it lives; a phone never calls it there).
    const address = kept.address ?? machineAddress(deps.port, deps.machine?.())
    await answer(stream, 200, { ok: true, port: deps.port, ...(address && { address }) })
    return true
  }

  /** Someone Murmur doesn't know, and their one stream: a pair with a good code, or goodbye. */
  async function stranger(connection: Connection, stream: Stream) {
    const head = await readHead(stream)
    // After too many wrong codes the door is shut to everyone Murmur doesn't know, for a minute: no code is looked at,
    // right or wrong, and they're told to wait rather than that theirs was wrong.
    if (doorShut()) await answer(stream, 429, { error: 'busy' })
    else if (head?.method !== 'POST' || head.path !== PAIR_PATH) await answer(stream, 403, { error: 'unknown' })
    else if (await pair(connection, stream, head, false)) return true
    // Hung up on once they've been told why, or near enough.
    await Promise.race([stream.left(), wait(REFUSAL_MS)])
    connection.close('refused')
    return false
  }

  /** One request from a known phone, passed to Murmur's own listener and back. */
  async function exchange(connection: Connection, stream: Stream) {
    const head = await readHead(stream, deps.access)
    if (!head) return stream.reset()
    if (head.method === 'POST' && head.path === PAIR_PATH) return void (await pair(connection, stream, head, true))

    const socket = net.connect(deps.port, host)
    /** The piece on its way to the phone; Murmur has answered in full; the socket has closed. */
    let sending: Promise<void> | null = null
    let writeChain: Promise<void> = Promise.resolve()
    let answered = false
    let closed = false
    let resHead: Buffer = Buffer.alloc(0)
    let headDone = false
    let notifyClosed!: () => void
    const socketClosed = new Promise<null>((done) => (notifyClosed = () => done(null)))

    const enqueueWrite = (chunk: Buffer) => {
      socket.pause()
      const next = writeChain.then(() => stream.write(chunk))
      sending = next
      writeChain = next.then(
        () => {
          socket.resume()
        },
        () => {
          socket.destroy()
        },
      )
    }

    socket.on('error', () => {
      if (!answered) stream.reset()
    })
    socket.on('data', (bytes: Buffer) => {
      // One piece at a time: Murmur waits for the phone to take each. Parse the response head first
      // so we strip any spoofed `murmur-anywhere` header before forwarding to the phone.
      if (headDone) {
        enqueueWrite(bytes)
        return
      }
      resHead = resHead.length ? Buffer.concat([resHead, bytes]) : bytes
      while (!headDone) {
        const end = resHead.indexOf(END)
        if (end < 0) {
          if (resHead.length > HEAD_LIMIT) {
            socket.destroy()
            stream.reset()
          }
          return
        }
        const rawHead = resHead.subarray(0, end)
        const cleaned = stripMark(rawHead)
        const firstEnd = rawHead.indexOf(CRLF)
        const statusLine = rawHead.subarray(0, firstEnd >= 0 ? firstEnd : rawHead.length).toString('latin1')
        const isInterim = /^HTTP\/1\.[01] 1(?!01)\d\d\b/.test(statusLine)
        resHead = resHead.subarray(end + END.length)
        if (isInterim) {
          enqueueWrite(Buffer.concat([cleaned, END]))
          continue
        }
        headDone = true
        const out = resHead.length ? Buffer.concat([cleaned, END, resHead]) : Buffer.concat([cleaned, END])
        resHead = Buffer.alloc(0)
        enqueueWrite(out)
      }
    })
    socket.on('end', () => {
      // Hanging up without a word isn't an answer.
      if (!sending) return stream.reset()
      answered = true
      sending.then(() => stream.finish()).catch(() => {})
    })
    socket.on('close', () => {
      closed = true
      notifyClosed()
      stream.stop()
    })
    // The phone no longer listening, or gone altogether, is the end of it for Murmur too.
    void stream.left().then(() => socket.destroy())

    let bodyReceived = head.rest.length
    const chunked = head.chunked ? createChunkedTracker() : null
    if (chunked && head.rest.length) chunked.feed(head.rest)

    try {
      if (!socket.write(Buffer.concat([head.bytes, head.rest]))) await drained(socket)
      let peerFinished = false
      for (;;) {
        if (closed) break
        const bytes = await Promise.race([stream.read(), socketClosed])
        if (closed) break
        if (!bytes) {
          peerFinished = true
          break
        }
        bodyReceived += bytes.length
        if (chunked) chunked.feed(bytes)
        // And the phone waits for Murmur.
        if (!socket.write(bytes)) await drained(socket)
      }
      // The phone has said all it will. On a stream that became a socket of its own, that's passed on. On a plain
      // request with a complete (or absent) body, it's held until Murmur has answered (Connection: close). If the
      // phone sent FIN prematurely on a truncated POST body, tear down the loopback socket so it can't hang forever.
      if (head.upgrade) {
        socket.end()
      } else if (peerFinished && !closed && !answered) {
        const truncated = (head.length !== null && bodyReceived < head.length) || (chunked !== null && !chunked.done)
        if (truncated) {
          socket.destroy()
          stream.reset()
        }
      }
    } catch {
      socket.destroy()
      stream.reset()
    }
  }

  async function serve(connection: Connection) {
    const { remoteId } = connection
    let knownCount = 0
    let strangerCount = 0
    for (const c of calls) {
      if (known(c.remoteId)) knownCount++
      else strangerCount++
    }
    if (known(remoteId) ? knownCount >= MAX_KNOWN_CONNECTIONS : strangerCount >= MAX_STRANGER_CONNECTIONS) {
      connection.close('busy')
      return
    }
    calls.add(connection)
    seen(remoteId)
    // A stranger gets a few seconds to hand over a code, not a connection to sit on.
    const patience = setTimeout(() => !known(remoteId) && connection.close('refused'), PAIR_PATIENCE_MS)
    patience.unref?.()
    let activeStreams = 0
    try {
      for (;;) {
        const stream = await connection.accept()
        if (!stream) break
        // (Asked each time: a phone added or forgotten while it's connected is that from its next stream.)
        if (known(remoteId)) {
          if (activeStreams >= MAX_STREAMS_PER_CONNECTION) {
            stream.reset()
            continue
          }
          activeStreams++
          void exchange(connection, stream)
            .catch(() => stream.reset())
            .finally(() => {
              activeStreams--
            })
        } else if (!(await stranger(connection, stream))) break
      }
    } finally {
      clearTimeout(patience)
      calls.delete(connection)
      seen(remoteId)
    }
  }

  // ── For Settings, and for a phone at home ─────────────────────────────────

  async function status(): Promise<Status> {
    const lib = await theLibrary()
    if (!lib) return { available: false }
    const on = kept.on === true
    return {
      available: true,
      on,
      ...(on && { id: myId(lib) }),
      relay: endpoint?.relay() ?? null,
      port: deps.port,
      phones: phones().map((p) => ({ ...p, here: here(p.id) })),
    }
  }

  /** On or off, by hand. Off hangs up on everyone and keeps the phones for next time. */
  const turn = (on: boolean) =>
    inTurn(async () => {
      if (on) return turnOn()
      if (!(await theLibrary())) throw new UnavailableError()
      kept = { ...kept, on: false }
      save()
      await shut()
    })

  /** On by itself the first time it's needed; never again once it's been turned off by hand. */
  async function wanted() {
    if (!(await theLibrary())) throw new UnavailableError()
    if (kept.on === false) throw new OffError()
    if (kept.on !== true || !endpoint) await turnOn()
  }

  /** Makes a phone known, or renames one that is. (Nothing outside asks this: a phone comes to be known by a code. It's for the tests.) */
  const addPhone = (id: string, name: unknown) =>
    inTurn(async () => {
      await wanted()
      remember(id, name)
    })

  /** Forgets a phone, and hangs up on it at once. */
  function removePhone(id: string) {
    if (!known(id)) return
    kept = { ...kept, phones: phones().filter((p) => p.id !== id) }
    save()
    letGo(id)
    void vouch()
  }

  /** A new code, in place of any that was out. `origin`: the page that asked for it, which is where this Murmur is open. */
  const newCode = (origin?: unknown) =>
    inTurn(async () => {
      await wanted()
      const address = addressOf(origin)
      if (address && address !== kept.address) {
        kept = { ...kept, address }
        save()
      }
      const lib = (await theLibrary())!
      // A moment to find its relay, when it has only just been turned on, so the code can say where to start.
      if (endpoint) await Promise.race([endpoint.ready(), wait(READY_PATIENCE_MS)])
      const secret = randomBytes(SECRET_BYTES)
      const fresh = { secret, expires: Date.now() + CODE_MS, letters: lettersOf(myId(lib), secret) }
      code = fresh
      spent = null
      // The relays let the phone in on the strength of this code, so the gate hears of it before anyone can scan it.
      await vouch()
      return { code: writeCode(myId(lib), fresh.secret, endpoint?.relay()), expires: fresh.expires }
    })

  async function stop() {
    stopped = true
    await shut()
  }

  // ── HTTP ──────────────────────────────────────────────────────────────────

  const reply = (res: http.ServerResponse, status: number, body: unknown) => (sendJson(res, status, body), true)

  async function handle(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
    const root = '/murmur/anywhere'
    if (path !== root && !path.startsWith(`${root}/`)) return false
    const phone = path.startsWith(`${root}/phones/`) ? path.slice(`${root}/phones/`.length).toLowerCase() : null
    try {
      if (path === root && req.method === 'GET') return reply(res, 200, await status())
      if (path === root && req.method === 'PUT') {
        const body = (await readJson(req, 4096).catch(() => null)) as { on?: unknown } | null
        if (typeof body?.on !== 'boolean') return reply(res, 400, { error: 'bad_request' })
        await turn(body.on)
      } else if (phone !== null && req.method === 'DELETE') {
        if (!ID.test(phone)) return reply(res, 400, { error: 'bad_request' })
        removePhone(phone)
      } else if (path === `${root}/code` && req.method === 'POST') {
        return reply(res, 200, await newCode(req.headers.origin))
      } else {
        return false
      }
      return reply(res, 200, await status())
    } catch (error) {
      if (error instanceof OffError) return reply(res, 409, { error: 'off' })
      if (error instanceof UnavailableError) return reply(res, 409, { error: 'unavailable' })
      console.warn(`Murmur: Anywhere couldn’t start (${(error as Error).message}).`)
      return reply(res, 500, { error: 'failed' })
    }
  }

  return { status, turn, addPhone, removePhone, newCode, resume, stop, handle }
}

// ── The server's own ────────────────────────────────────────────────────────

let anywhere: ReturnType<typeof createAnywhere> | null = null

/** The relays Umbrel runs for Murmur, and the gate they ask who to let in (vouch.ts, gate/README.md). */
export const RELAYS = ['https://murmur-relay-fra.umbrel.com/', 'https://murmur-relay-nyc.umbrel.com/', 'https://murmur-relay-sgp.umbrel.com/']
export const GATE = 'https://murmur-gate.umbrel.com'

/** `MURMUR_ANYWHERE_RELAYS`: relays of someone's own, or `iroh` for the library's makers' public ones. */
const ownRelays = () => {
  const said = setting('MURMUR_ANYWHERE_RELAYS') ?? ''
  if (said.trim().toLowerCase() === 'iroh') return { urls: null }
  const urls = said
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return urls.length ? { urls } : null
}

const relays = () => {
  const own = ownRelays()
  return own ? own.urls : RELAYS
}

/** Only Murmur's own relays ask the gate, so nobody else's are a reason to tell it anything. */
const gate = () => (ownRelays() ? null : (setting('MURMUR_GATE') ?? GATE))

/** Only Murmur's own relays fall back on the public ones: someone's own are theirs to keep up, and `iroh` already is them. */
export const fallsBack = (relays: string[] | null) => sameRelays(relays, RELAYS)

/**
 * Once Murmur's own listener is up, since that's where a phone's requests go.
 * If Anywhere was on, it's on again. `access`: the header that listener asks
 * of every request, in an app that keeps the server to itself (app.ts,
 * `requireHeader`), which Anywhere adds to a known phone's. `irohDir`: where
 * that app carries the library, when it isn't in node_modules. `forgot`: told
 * of each phone Murmur no longer knows.
 */
export function startAnywhere(listener: { port: number; host?: string; access?: Access; irohDir?: string; forgot?: Deps['forgot'] }) {
  void anywhere?.stop()
  anywhere = createAnywhere({
    library: () => loadIroh(listener.irohDir),
    file: () => join(dataDir(), 'anywhere.json'),
    port: listener.port,
    host: listener.host,
    access: listener.access,
    relays,
    gate,
    fallback: () => fallsBack(relays()),
    forgot: listener.forgot,
  })
  void anywhere.resume()
}

/** Hangs up on every phone and closes the endpoint; resolves once it has. */
export function stopAnywhere() {
  const stopping = anywhere?.stop() ?? Promise.resolve()
  anywhere = null
  return stopping
}

export async function handleAnywhere(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (anywhere) return anywhere.handle(req, res, path)
  // (Asked before the listener is up, which only a test does.)
  if (path !== '/murmur/anywhere' || req.method !== 'GET') return false
  sendJson(res, 200, { available: false } satisfies Status)
  return true
}
