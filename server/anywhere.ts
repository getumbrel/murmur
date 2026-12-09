// Anywhere: reaching this Murmur from away from home, with nothing to set up
// on a router. Murmur's iPhone app (ios/) is the other half.
//
//   GET    /murmur/anywhere                    → {available, on, id, relay, port, phones}, or
//                                                {available: false} where the library can't be loaded
//   PUT    /murmur/anywhere {on}               → turns it on or off; off keeps the phones
//   POST   /murmur/anywhere/phones {id, name}  → makes a phone known, which the app does by itself the
//                                                first time it's on the home network
//   DELETE /murmur/anywhere/phones/<id>        → forgets one, and hangs up on it
//   POST   /murmur/anywhere/code               → {code, expires}: a one-time code for a phone that
//                                                can't find Murmur by itself, good for ten minutes
//   All but the code answer what GET answers. 409 {error: 'off'} is a phone or
//   a code asked for while it's turned off; 409 {error: 'unavailable'}, no library.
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
// and in time makes them a known phone; anything else is 403 and goodbye.
//
// It never starts just because the server did. The first phone added or code
// asked for turns it on, and it stays on across restarts until it's turned
// off in Settings, which only Settings undoes.

import type http from 'node:http'
import net from 'node:net'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { loadIroh } from './anywhere-iroh.ts'
import { cleanName, dataDir, setting } from './config.ts'
import { readJson, sendJson } from './http.ts'

export const ALPN = 'murmur/1'
export const PAIR_PATH = '/murmur/anywhere/pair'
/** How long a code is good for. */
export const CODE_MS = 10 * 60_000
/** Wrong codes in a minute before the door shuts to strangers, for a minute. */
export const MAX_FAILURES = 5
export const WINDOW_MS = 60_000
/** How long someone Murmur doesn't know has to hand over a code. */
export const PAIR_PATIENCE_MS = 10_000
/** How long a refusal has to arrive before the connection it's on is closed. */
const REFUSAL_MS = 1000
/** How long a new code waits for Anywhere to find its relay, so the code can say where to start. */
const READY_PATIENCE_MS = 4000
/** How often to try again when it's on and couldn't start (no network yet, say). */
const RETRY_MS = 30_000
/** Node's own limit on a request's headers is 16 KB; a pair's body is a code and a name. */
const HEAD_LIMIT = 32 * 1024
const BODY_LIMIT = 1024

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
//   murmur://anywhere/<base32>[?r=<relay>]
//
// The base32 (RFC 4648's alphabet, lowercase, no padding) is one version byte,
// the server's id (32 bytes) and a secret (10 random bytes). The phone calls
// that id and sends the base32 back as the code.

const CODE_START = 'murmur://anywhere/'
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
  const body = base32(Buffer.concat([Buffer.of(CODE_VERSION), Buffer.from(id, 'hex'), secret]))
  return `${CODE_START}${body}${relay ? `?r=${encodeURIComponent(relay)}` : ''}`
}

/** What a code says, from the whole of it or only its base32 (what a phone sends back). Null when it isn't one. */
export function readCode(code: unknown): { id: string; secret: Buffer } | null {
  if (typeof code !== 'string' || code.length > 512) return null
  const text = code.trim()
  const body = (text.startsWith(CODE_START) ? text.slice(CODE_START.length) : text).split('?')[0]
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
  /**
   * False for a phone that added itself at home, until Murmur has said so to whoever opens it next (the web app's
   * one-time note, src/features/anywhere/notice.ts): nobody was asked, so somebody is told. Missing for a phone
   * added with a code, which the person watched arrive.
   */
  told?: boolean
}

/** DATA_DIR/anywhere.json. */
type Kept = {
  /** This server's secret key (hex), made the first time Anywhere is turned on. Never logged. */
  key?: string
  /** True once it's on; false once it's turned off by hand. Missing until either. */
  on?: boolean
  phones?: Phone[]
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
  /** Relays to use in place of the library's own, or null. */
  relays?: () => string[] | null
}

/** Turned off by hand: only turning it on in Settings changes that. */
export class OffError extends Error {}
/** No library on this machine. */
export class UnavailableError extends Error {}

const ID = /^[0-9a-f]{64}$/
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
  /** The head as it's passed on, and whatever of the body came with it. */
  bytes: Buffer
  rest: Buffer
  /** It asks to become something else (a WebSocket), so the stream stays open both ways. */
  upgrade: boolean
}

const END = Buffer.from('\r\n\r\n')
/** Headers a proxy in front of Murmur would set. A phone isn't one, and doesn't get to say them. */
const FORWARDED = /^(x-forwarded-[^:\s]*|forwarded)\s*:/i
const CONNECTION = /^(connection|keep-alive)\s*:/i

/**
 * Reads a request's head off a stream and gets it ready to pass on: without
 * the headers only a proxy may set, and, unless it's an upgrade, asking Murmur
 * to hang up after answering, since a stream is one exchange. Null when what
 * arrives isn't a request, or the stream breaks first.
 */
async function readHead(stream: Stream): Promise<Head | null> {
  let got = Buffer.alloc(0)
  let end = -1
  try {
    while ((end = got.indexOf(END)) < 0) {
      if (got.length > HEAD_LIMIT) return null
      const bytes = await stream.read()
      if (!bytes) return null
      got = Buffer.concat([got, bytes])
    }
  } catch {
    return null
  }
  const [line, ...headers] = got.subarray(0, end).toString('latin1').split('\r\n')
  const [method, target, version] = line.split(' ')
  if (!method || !target?.startsWith('/') || !version?.startsWith('HTTP/1.')) return null

  const kept: string[] = []
  let dropping = false
  let upgrade = false
  let length: number | null = null
  for (const header of headers) {
    // A line that starts with a space carries on the one before it, and goes where that went.
    if (!/^[ \t]/.test(header)) dropping = FORWARDED.test(header) || CONNECTION.test(header)
    if (/^upgrade\s*:/i.test(header)) upgrade = true
    if (/^content-length\s*:/i.test(header)) length = Number(header.slice(header.indexOf(':') + 1).trim())
    if (!dropping) kept.push(header)
  }
  kept.push(upgrade ? 'Connection: Upgrade' : 'Connection: close')
  return {
    method,
    path: target.split('?')[0],
    length,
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

const REASONS: Record<number, string> = { 200: 'OK', 403: 'Forbidden' }

/** An answer from Anywhere itself, written the way Murmur's own listener writes one. */
async function answer(stream: Stream, status: number, body: unknown) {
  const json = Buffer.from(JSON.stringify(body))
  const head = [
    `HTTP/1.1 ${status} ${REASONS[status]}`,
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
  let kept = load()
  let library: Promise<Library | null> | undefined
  let endpoint: Endpoint | null = null
  let id: string | undefined
  /** The one code that's out, until it's used, replaced or late. */
  let code: { secret: Buffer; expires: number } | null = null
  /** Everyone connected right now, known or not yet. */
  const calls = new Set<Connection>()
  /** When codes were wrong lately, and until when the door is shut to strangers because of it. */
  let failures: number[] = []
  let shutUntil = 0
  let retry: ReturnType<typeof setTimeout> | undefined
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
    try {
      const saved = JSON.parse(readFileSync(deps.file(), 'utf8')) as Kept
      const phones = (Array.isArray(saved.phones) ? saved.phones : []).filter((p) => p && ID.test(p.id) && typeof p.name === 'string')
      return { key: typeof saved.key === 'string' ? saved.key : undefined, on: typeof saved.on === 'boolean' ? saved.on : undefined, phones }
    } catch {
      return {}
    }
  }

  /** Atomic, owner-only, like murmur.json: it holds the server's secret key. */
  function save() {
    const file = deps.file()
    try {
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      const tmp = `${file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(kept, null, 2) + '\n', { mode: 0o600 })
      chmodSync(tmp, 0o600)
      renameSync(tmp, file)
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

  /** This server's key, made the first time it's wanted. */
  function theKey() {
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
      : { id, name: named, added: now, seen: again ? now : null, ...(!again && { told: false }) }
    kept = { ...kept, phones: had ? phones().map((p) => (p.id === id ? phone : p)) : [...phones(), phone] }
    save()
  }

  function seen(id: string) {
    if (!known(id)) return
    kept = { ...kept, phones: phones().map((p) => (p.id === id ? { ...p, seen: Date.now() } : p)) }
    save()
  }

  // ── On and off ────────────────────────────────────────────────────────────

  async function open() {
    if (endpoint || stopped) return
    const lib = await theLibrary()
    if (!lib) throw new UnavailableError()
    endpoint = await lib.bind({ key: theKey(), alpn: ALPN, relays: deps.relays?.() ?? null }, (connection) => void serve(connection).catch(() => {}))
  }

  async function shut() {
    clearTimeout(retry)
    code = null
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
   * it a known phone, and is spent. Resolves to whether it did.
   */
  async function pair(connection: Connection, stream: Stream, head: Head) {
    const body = await readPair(stream, head)
    const lib = await theLibrary()
    if (!lib || !codeMatches(body?.code, myId(lib), code)) {
      wrongCode()
      await answer(stream, 403, { error: 'code' })
      return false
    }
    code = null
    remember(connection.remoteId, body?.name, true)
    await answer(stream, 200, { ok: true, port: deps.port })
    return true
  }

  /** Someone Murmur doesn't know, and their one stream: a pair with a good code, or goodbye. */
  async function stranger(connection: Connection, stream: Stream) {
    const head = await readHead(stream)
    if (head?.method !== 'POST' || head.path !== PAIR_PATH) await answer(stream, 403, { error: 'unknown' })
    else if (await pair(connection, stream, head)) return true
    // Hung up on once they've been told why, or near enough.
    await Promise.race([stream.left(), wait(REFUSAL_MS)])
    connection.close('refused')
    return false
  }

  /** One request from a known phone, passed to Murmur's own listener and back. */
  async function exchange(connection: Connection, stream: Stream) {
    const head = await readHead(stream)
    if (!head) return stream.reset()
    if (head.method === 'POST' && head.path === PAIR_PATH) return void (await pair(connection, stream, head))

    const socket = net.connect(deps.port, host)
    /** The piece on its way to the phone; Murmur has answered in full; the socket has closed. */
    let sending: Promise<void> | null = null
    let answered = false
    let closed = false
    socket.on('error', () => {
      if (!answered) stream.reset()
    })
    socket.on('data', (bytes: Buffer) => {
      // One piece at a time: Murmur waits for the phone to take each.
      socket.pause()
      sending = stream.write(bytes)
      sending.then(
        () => socket.resume(),
        () => socket.destroy(),
      )
    })
    socket.on('end', () => {
      // Hanging up without a word isn't an answer.
      if (!sending) return stream.reset()
      answered = true
      sending.then(() => stream.finish()).catch(() => {})
    })
    socket.on('close', () => {
      closed = true
      stream.stop()
    })
    // The phone no longer listening, or gone altogether, is the end of it for Murmur too.
    void stream.left().then(() => socket.destroy())
    socket.write(Buffer.concat([head.bytes, head.rest]))
    try {
      for (;;) {
        const bytes = await stream.read()
        if (!bytes || closed) break
        // And the phone waits for Murmur.
        if (!socket.write(bytes)) await drained(socket)
      }
      // The phone has said all it will. On a stream that became a socket of its own, that's passed on. On a plain
      // request it's held until Murmur has answered, which hangs up by itself (Connection: close): Node's server
      // drops a request whose sender has hung up, and a phone is right to finish as soon as it has asked.
      if (head.upgrade) socket.end()
    } catch {
      socket.destroy()
      stream.reset()
    }
  }

  async function serve(connection: Connection) {
    const { remoteId } = connection
    // After too many wrong codes the door is shut to everyone Murmur doesn't know, for a minute.
    if (!known(remoteId) && doorShut()) return connection.close('busy')
    calls.add(connection)
    seen(remoteId)
    // A stranger gets a few seconds to hand over a code, not a connection to sit on.
    const patience = setTimeout(() => !known(remoteId) && connection.close('refused'), PAIR_PATIENCE_MS)
    patience.unref?.()
    try {
      for (;;) {
        const stream = await connection.accept()
        if (!stream) break
        // (Asked each time: a phone added or forgotten while it's connected is that from its next stream.)
        if (known(remoteId)) void exchange(connection, stream).catch(() => stream.reset())
        else if (!(await stranger(connection, stream))) break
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

  /** Makes a phone known, or renames one that is. */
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
    for (const call of calls) if (call.remoteId === id) call.close('forgotten')
  }

  /** It's been said that a phone added itself. */
  function toldOf(id: string) {
    if (!phones().some((p) => p.id === id && p.told === false)) return
    kept = { ...kept, phones: phones().map((p) => (p.id === id ? { ...p, told: true } : p)) }
    save()
  }

  /** A new code, in place of any that was out. */
  const newCode = () =>
    inTurn(async () => {
      await wanted()
      const lib = (await theLibrary())!
      // A moment to find its relay, when it has only just been turned on, so the code can say where to start.
      await Promise.race([endpoint!.ready(), wait(READY_PATIENCE_MS)])
      code = { secret: randomBytes(SECRET_BYTES), expires: Date.now() + CODE_MS }
      return { code: writeCode(myId(lib), code.secret, endpoint?.relay()), expires: code.expires }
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
    const told = path.startsWith(`${root}/phones/`) && path.endsWith('/told')
    const phone = path.startsWith(`${root}/phones/`) ? path.slice(`${root}/phones/`.length, told ? -'/told'.length : undefined).toLowerCase() : null
    try {
      if (path === root && req.method === 'GET') return reply(res, 200, await status())
      if (path === root && req.method === 'PUT') {
        const body = (await readJson(req, 4096).catch(() => null)) as { on?: unknown } | null
        if (typeof body?.on !== 'boolean') return reply(res, 400, { error: 'bad_request' })
        await turn(body.on)
      } else if (path === `${root}/phones` && req.method === 'POST') {
        const body = (await readJson(req, 4096).catch(() => null)) as { id?: unknown; name?: unknown } | null
        const id = typeof body?.id === 'string' ? body.id.toLowerCase() : ''
        if (!ID.test(id)) return reply(res, 400, { error: 'bad_request' })
        await addPhone(id, body?.name)
      } else if (phone !== null && told && req.method === 'POST') {
        if (!ID.test(phone)) return reply(res, 400, { error: 'bad_request' })
        toldOf(phone)
      } else if (phone !== null && !told && req.method === 'DELETE') {
        if (!ID.test(phone)) return reply(res, 400, { error: 'bad_request' })
        removePhone(phone)
      } else if (path === `${root}/code` && req.method === 'POST') {
        return reply(res, 200, await newCode())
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

const relays = () => {
  const urls = (setting('MURMUR_ANYWHERE_RELAYS') ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  return urls.length ? urls : null
}

/**
 * Once Murmur's own listener is up, since that's where a phone's requests go.
 * If Anywhere was on, it's on again. `embedded`: an app has the server to
 * itself (app.ts, requireHeader), and nothing outside its window gets in.
 */
export function startAnywhere(listener: { port: number; host?: string; embedded?: boolean }) {
  void anywhere?.stop()
  anywhere = createAnywhere({
    library: listener.embedded ? async () => null : loadIroh,
    file: () => join(dataDir(), 'anywhere.json'),
    port: listener.port,
    host: listener.host,
    relays,
  })
  void anywhere.resume()
}

export function stopAnywhere() {
  void anywhere?.stop()
  anywhere = null
}

export async function handleAnywhere(req: http.IncomingMessage, res: http.ServerResponse, path: string) {
  if (anywhere) return anywhere.handle(req, res, path)
  // (Asked before the listener is up, which only a test does.)
  if (path !== '/murmur/anywhere' || req.method !== 'GET') return false
  sendJson(res, 200, { available: false } satisfies Status)
  return true
}
