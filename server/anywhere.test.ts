import http from 'node:http'
import net from 'node:net'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CODE_MS,
  MARK,
  MAX_FAILURES,
  MAX_STRANGER_CONNECTIONS,
  MAX_STREAMS_PER_CONNECTION,
  OffError,
  PAIR_PATH,
  PAIR_PATIENCE_MS,
  RELAYS,
  RELAY_NAMES,
  UnavailableError,
  WINDOW_MS,
  codeMatches,
  createAnywhere,
  fallsBack,
  handleAnywhere,
  readCode,
  startAnywhere,
  stopAnywhere,
  writeCode,
  type Connection,
  type Deps,
  type Library,
  type Status,
  type Stream,
} from './anywhere.ts'
import { loadIroh } from './anywhere-iroh.ts'
import { createRegistry } from '../gate/registry.ts'
import { claimOf, hashed, idOf, MAX_PHONES, proofOf, readVouch, type Vouch } from './vouch.ts'
import { useEnv } from './config.ts'
import { startServer } from './app.ts'
import { createProxy } from './proxy.ts'
import type { Hermes } from './hermes.ts'

// Comparing secrets is watched, to see that it's never skipped.
vi.mock('node:crypto', async (original) => {
  const crypto = await original<typeof import('node:crypto')>()
  return { ...crypto, timingSafeEqual: vi.fn(crypto.timingSafeEqual) }
})

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms))
const hex = (byte: number) => byte.toString(16).padStart(2, '0').repeat(32)
const PHONE = hex(0xa1)
const OTHER = hex(0xb2)
const STRANGER = hex(0xc3)
/** A public relay of the library's makers', as the stand-in endpoint names it. */
const PUBLIC_RELAY = 'https://euc1-1.relay.n0.iroh.link./'

// ── The library's part, played here ─────────────────────────────────────────
// Endpoints that open and close, and phones that call them: connections with
// an id that yield streams, each a pair of lanes of bytes.

type Wire = Buffer | null | Error

function lane<T>() {
  const held: T[] = []
  const waiting: ((item: T) => void)[] = []
  return {
    push(item: T) {
      const next = waiting.shift()
      if (next) next(item)
      else held.push(item)
    },
    pull: () => (held.length ? Promise.resolve(held.shift()!) : new Promise<T>((take) => waiting.push(take))),
  }
}

/** One stream, from both ends. `slow`: how long the phone takes over each piece it's sent. */
function wire(slow = 0) {
  const up = lane<Wire>()
  let down = Buffer.alloc(0)
  const state = { finished: false, reset: false, stopped: false, cut: false, deaf: false, writes: 0 }
  const watching: (() => void)[] = []
  const changed = () => watching.splice(0).forEach((look) => look())
  const stream: Stream = {
    async read() {
      const item = await up.pull()
      if (item instanceof Error) throw item
      return item
    },
    async write(bytes) {
      if (state.reset) throw new Error('reset')
      if (slow) await sleep(slow)
      state.writes++
      down = Buffer.concat([down, bytes])
      changed()
    },
    async finish() {
      state.finished = true
      changed()
    },
    left: () => until(() => state.finished || state.deaf || state.cut),
    stop: () => void (state.stopped = true),
    reset() {
      state.reset = true
      changed()
    },
  }
  async function until(ready: () => boolean) {
    while (!ready()) await new Promise<void>((look) => watching.push(look))
  }
  const phone = {
    state,
    send: (bytes: string | Buffer) => up.push(Buffer.from(bytes)),
    finish: () => up.push(null),
    reset: () => up.push(new Error('reset by the phone')),
    /** The phone stops listening. */
    stop() {
      state.deaf = true
      changed()
    },
    /** Everything Murmur sent, once it has finished or dropped the stream (or the connection has closed). */
    async answer() {
      await until(() => state.finished || state.reset || state.cut)
      return down
    },
    /** What has arrived so far, once it holds `text`. */
    async got(text: string) {
      await until(() => down.includes(text) || state.reset || state.cut)
      return down.toString('latin1')
    },
  }
  const cut = () => {
    state.cut = true
    up.push(new Error('connection closed'))
    changed()
  }
  return { stream, phone, cut }
}

function standIn() {
  type Bound = {
    options: Parameters<Library['bind']>[0]
    serve: (connection: Connection) => void
    open: boolean
    hangUps: (() => void)[]
    /** Whoever is watching its home relays, and whether the public ones are in use. */
    home: ((relays: string[]) => void) | null
    public: boolean
  }
  const bound: Bound[] = []
  const library: Library = {
    idOf: (key) => createHash('sha256').update(key).digest('hex'),
    async bind(options, serve) {
      const endpoint: Bound = { options, serve, open: true, hangUps: [], home: null, public: false }
      bound.push(endpoint)
      return {
        relay: () => 'https://relay.example/',
        ready: async () => {},
        addresses: () => [],
        async close() {
          endpoint.open = false
          for (const hangUp of endpoint.hangUps) hangUp()
        },
        watchHome(told) {
          endpoint.home = told
          return () => void (endpoint.home = null)
        },
        async usePublic(on) {
          endpoint.public = on
        },
        publicRelays: () => [PUBLIC_RELAY],
      }
    },
  }
  /** A phone calling whichever endpoint is open. */
  function call(remoteId: string) {
    const endpoint = bound.find((b) => b.open)
    if (!endpoint) throw new Error('Nothing is listening')
    const streams = lane<Stream | null>()
    const wires: ReturnType<typeof wire>[] = []
    const caller = { closed: null as string | null }
    const connection: Connection = {
      remoteId,
      accept: () => streams.pull(),
      close(reason) {
        if (caller.closed !== null) return
        caller.closed = reason
        streams.push(null)
        for (const w of wires) w.cut()
      },
    }
    endpoint.hangUps.push(() => connection.close('endpoint closed'))
    endpoint.serve(connection)
    return {
      caller,
      /** Opens a stream and says `request` on it. */
      ask(request?: string | Buffer, { slow = 0, finish = true } = {}) {
        const w = wire(slow)
        wires.push(w)
        streams.push(w.stream)
        if (request !== undefined) w.phone.send(request)
        if (request !== undefined && finish) w.phone.finish()
        return w.phone
      },
      hangUp: () => connection.close('the phone left'),
    }
  }
  return { library, bound, call }
}

// ── A Murmur for it to pass things to ───────────────────────────────────────

type Seen = { method: string; path: string; headers: http.IncomingHttpHeaders; body: string; aborted?: boolean }

let dir: string
let server: http.Server
let port: number
let seen: Seen[] = []
/** The phones Murmur said it no longer knows. */
let forgotten: string[]
let sockets: { said: string; ended: boolean }[] = []
let anywhere: ReturnType<typeof createAnywhere>
let transport: ReturnType<typeof standIn>
let files = 0

const say = (res: http.ServerResponse, body: string | Buffer, status = 200) => {
  res.writeHead(status, { 'content-type': 'text/plain', 'content-length': Buffer.byteLength(body) })
  res.end(body)
}

const BIG = randomBytes(1024 * 1024)

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'murmur-anywhere-'))
  server = http.createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://x').pathname
    const entry: Seen = { method: req.method!, path, headers: req.headers, body: '' }
    seen.push(entry)
    req.on('aborted', () => (entry.aborted = true))
    if (await anywhere.handle(req, res, path)) return
    if (path === '/hello') return say(res, 'hello')
    if (path === '/slow') return void setTimeout(() => say(res, 'worth the wait'), 80)
    if (path === '/big') return say(res, BIG)
    // Murmur's (or Hermes's) own refusal, which looks like Anywhere's in every way but the mark.
    if (path === '/forbidden') return say(res, '{"error":"unknown"}', 403)
    if (path === '/spoof-mark') {
      const body = '{"error":"unknown"}'
      res.writeHead(403, {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(body),
        'Murmur-Anywhere': 'unknown',
      })
      return void res.end(body)
    }
    if (path === '/never') return
    if (path === '/drop') return void res.socket!.resetAndDestroy()
    if (path === '/silent') return void res.socket!.destroy()
    if (path === '/echo') {
      const chunks: Buffer[] = []
      try {
        for await (const chunk of req) chunks.push(chunk as Buffer)
      } catch {
        return
      }
      entry.body = Buffer.concat(chunks).toString('latin1')
      return say(res, createHash('sha256').update(Buffer.concat(chunks)).digest('hex'))
    }
    say(res, 'not found', 404)
  })
  // A socket of its own, the way a WebSocket begins: it says back what it's told until the other side has finished.
  server.on('upgrade', (req, socket: net.Socket) => {
    const entry = { said: '', ended: false }
    sockets.push(entry)
    seen.push({ method: req.method!, path: req.url!, headers: req.headers, body: '' })
    socket.on('error', () => {})
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n')
    socket.on('data', (bytes) => {
      entry.said += bytes
      socket.write(`you said ${bytes}`)
    })
    socket.on('end', () => {
      entry.ended = true
      socket.end('goodbye')
    })
  })
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready))
  port = (server.address() as net.AddressInfo).port
})

afterAll(async () => {
  server.closeAllConnections()
  await new Promise((done) => server.close(done))
  rmSync(dir, { recursive: true, force: true })
})

let file: string
const make = (deps: Partial<Deps> = {}) =>
  createAnywhere({
    library: async () => transport.library,
    file: () => file,
    port,
    host: '127.0.0.1',
    machine: () => 'Studio.local',
    forgot: (phone) => void forgotten.push(phone),
    ...deps,
  })

beforeEach(() => {
  file = join(dir, `anywhere-${++files}.json`)
  seen = []
  forgotten = []
  sockets = []
  transport = standIn()
  anywhere = make()
})

afterEach(async () => {
  vi.useRealTimers()
  await anywhere.stop()
})

const on = async () => (await anywhere.status()) as Extract<Status, { available: true }>
const kept = () => JSON.parse(readFileSync(file, 'utf8')) as { key?: string; on?: boolean; phones?: { id: string; name: string }[]; address?: string }

const get = (path: string, headers: Record<string, string> = {}) =>
  `GET ${path} HTTP/1.1\r\nHost: localhost:${port}\r\n${Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join('')}\r\n`
const post = (path: string, body: string | Buffer, headers: Record<string, string> = {}) =>
  Buffer.concat([
    Buffer.from(
      `POST ${path} HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: ${Buffer.byteLength(body)}\r\n${Object.entries(headers)
        .map(([name, value]) => `${name}: ${value}\r\n`)
        .join('')}\r\n`,
    ),
    Buffer.from(body),
  ])
const pairWith = (code: string, name = 'Craig’s iPhone') => post(PAIR_PATH, JSON.stringify({ code, name }), { 'Content-Type': 'application/json' })
/** The part of a code a phone sends back. */
const middle = (code: string) => code.slice('murmur://anywhere/'.length).split(/[?/]/)[0]

function parse(raw: Buffer) {
  const end = raw.indexOf('\r\n\r\n')
  const head = raw.subarray(0, end).toString('latin1')
  let body = raw.subarray(end + 4)
  if (/transfer-encoding: chunked/i.test(head)) {
    const pieces: Buffer[] = []
    for (let at = 0; ; ) {
      const line = body.indexOf('\r\n', at)
      const size = parseInt(body.subarray(at, line).toString(), 16)
      if (!size) break
      pieces.push(body.subarray(line + 2, line + 2 + size))
      at = line + 2 + size + 2
    }
    body = Buffer.concat(pieces)
  }
  return { status: Number(head.split(' ')[1]), head, body }
}
const answerTo = async (stream: ReturnType<ReturnType<typeof standIn>['call']>['ask'] extends (...args: never[]) => infer P ? P : never) => {
  const { status, head, body } = parse(await stream.answer())
  return { status, head, text: body.toString('utf8'), body }
}

// ── The code ────────────────────────────────────────────────────────────────

describe('the code a phone scans or pastes', () => {
  it('is the server’s id and a secret, in base32 with no padding, all in capitals', () => {
    // One version byte (1), then 42 bytes, is 344 bits: 69 letters.
    expect(writeCode(hex(0), Buffer.alloc(10))).toBe(`MURMUR://ANYWHERE/AE${'A'.repeat(67)}`)
    expect(writeCode(hex(0xff), Buffer.alloc(10, 0xff))).toBe(`MURMUR://ANYWHERE/AH${'7'.repeat(66)}6`)
    // RFC 4648's own example ("fooba" is MZXW6YTB), sat on a five-byte boundary in the secret.
    const code = writeCode(hex(0), Buffer.concat([Buffer.alloc(2), Buffer.from('fooba'), Buffer.alloc(3)]))
    expect(middle(code).slice(56, 64)).toBe('MZXW6YTB')
  })

  it('names Murmur’s own relays in a word, so it’s all characters a compact code picture holds', () => {
    expect(Object.values(RELAY_NAMES)).toEqual(RELAYS)
    for (const [name, url] of Object.entries(RELAY_NAMES)) {
      expect(writeCode(PHONE, Buffer.alloc(10, 7), url)).toMatch(new RegExp(`^MURMUR://ANYWHERE/[A-Z2-7]{69}/${name}$`))
      // However the library writes it back.
      expect(writeCode(PHONE, Buffer.alloc(10, 7), url.replace(/\/$/, ''))).toMatch(new RegExp(`/${name}$`))
    }
    // Only the characters of the QR alphanumeric set.
    expect(writeCode(PHONE, Buffer.alloc(10, 7), RELAYS[0])).toMatch(/^[0-9A-Z $%*+\-./:]+$/)
  })

  it('says where to start looking, when it’s a relay of someone’s own', () => {
    const code = writeCode(PHONE, Buffer.alloc(10, 7), 'https://relay.example/a b')
    expect(code).toMatch(/^murmur:\/\/anywhere\/[a-z2-7]{69}\?r=https%3A%2F%2Frelay\.example%2Fa%20b$/)
    expect(writeCode(PHONE, Buffer.alloc(10, 7), null)).not.toContain('?')
    expect(writeCode(PHONE, Buffer.alloc(10, 7), null)).toMatch(/^MURMUR:\/\/ANYWHERE\/[A-Z2-7]{69}$/)
  })

  it('reads back from the whole of it, or only its middle, in either form and any case', () => {
    const secret = randomBytes(10)
    for (const relay of ['https://relay.example/', RELAYS[1], null]) {
      const code = writeCode(PHONE, secret, relay)
      for (const given of [code, code.toLowerCase(), middle(code), ` ${middle(code).toUpperCase()}\n`, middle(code).toLowerCase()]) {
        const read = readCode(given)
        expect(read?.id).toBe(PHONE)
        expect(read?.secret.equals(secret)).toBe(true)
      }
    }
    // The form before the short one.
    const old = `murmur://anywhere/${middle(writeCode(PHONE, secret)).toLowerCase()}?r=${encodeURIComponent(RELAYS[0])}`
    expect(readCode(old)?.secret.equals(secret)).toBe(true)
  })

  it('is scrambled for the gate from its lowercase letters, whichever form it was written in', () => {
    // The pinned vector every reader agrees on (vouch.ts; Swift and Kotlin pin the same).
    const letters = 'ahb4hq6dypb4hq6dypb4hq6dypb4hq6dypb4hq6dypb4hq6dypb4gaabaibqibiga4eas'
    const proof = '3370fdf94318102a2127a103ff947ccffd52860f856dc575614b068412a0c944'
    expect(proofOf(letters)).toBe(proof)
    expect(proofOf(letters.toUpperCase())).toBe(proof)
    const read = readCode(`MURMUR://ANYWHERE/${letters.toUpperCase()}/FRA`)
    expect(read).not.toBeNull()
  })

  it('isn’t one when it’s anything else', () => {
    const good = middle(writeCode(PHONE, Buffer.alloc(10, 7)))
    for (const junk of ['', 'hello', good.slice(1), `${good}a`, good.replace(/^a/i, 'B'), good.replace(/.$/, '1'), 'x'.repeat(600), 7, null, undefined, {}]) {
      expect(readCode(junk)).toBeNull()
    }
  })

  it('matches only the one that’s out, for this server, in time', () => {
    const secret = randomBytes(10)
    const out = { secret, expires: 1000 }
    const code = middle(writeCode(PHONE, secret))
    expect(codeMatches(code, PHONE, out, 999)).toBe(true)
    expect(codeMatches(writeCode(PHONE, secret, 'https://relay.example/'), PHONE, out, 999)).toBe(true)
    expect(codeMatches(code, PHONE, out, 1000)).toBe(false)
    expect(codeMatches(code, OTHER, out, 999)).toBe(false)
    expect(codeMatches(middle(writeCode(PHONE, randomBytes(10))), PHONE, out, 999)).toBe(false)
    expect(codeMatches(code, PHONE, null, 999)).toBe(false)
    expect(codeMatches('nonsense', PHONE, out, 999)).toBe(false)
  })

  it('compares secrets in constant time every time, whatever is wrong with what it’s given', () => {
    const compare = vi.mocked(timingSafeEqual)
    const secret = randomBytes(10)
    const good = middle(writeCode(PHONE, secret))
    const cases: [unknown, { secret: Buffer; expires: number } | null][] = [
      [good, { secret, expires: Infinity }],
      [good, { secret, expires: 0 }],
      [good, null],
      [middle(writeCode(PHONE, randomBytes(10))), { secret, expires: Infinity }],
      ['', { secret, expires: Infinity }],
      [good.slice(4), { secret, expires: Infinity }],
      [undefined, null],
    ]
    for (const [given, out] of cases) {
      compare.mockClear()
      codeMatches(given, PHONE, out)
      expect(compare).toHaveBeenCalledTimes(1)
      // Digests: the same length whatever was given.
      expect(compare.mock.calls[0].map((side) => side.byteLength)).toEqual([32, 32])
    }
  })
})

// ── On, off and what's kept ─────────────────────────────────────────────────

describe('on and off', () => {
  it('never starts just because the server did, and doesn’t so much as load the library', async () => {
    const library = vi.fn(async () => transport.library)
    anywhere = make({ library })
    await anywhere.resume()
    expect(library).not.toHaveBeenCalled()
    expect(transport.bound).toHaveLength(0)
    expect(await anywhere.status()).toEqual({ available: true, on: false, relay: null, port, phones: [] })
  })

  it('turns on by itself with the first phone, and is on again after a restart with the same id', async () => {
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    const first = await on()
    expect(first.on).toBe(true)
    expect(first.id).toMatch(/^[0-9a-f]{64}$/)
    expect(first.relay).toBe('https://relay.example/')
    expect(transport.bound).toHaveLength(1)
    expect(transport.bound[0].options).toMatchObject({ alpn: 'murmur/1', relays: null })

    await anywhere.stop()
    anywhere = make()
    await anywhere.resume()
    expect(transport.bound).toHaveLength(2)
    expect(transport.bound[1].open).toBe(true)
    expect(transport.bound[1].options.key.equals(transport.bound[0].options.key)).toBe(true)
    expect((await on()).id).toBe(first.id)
    expect((await on()).phones.map((p) => p.name)).toEqual(['Craig’s iPhone'])
  })

  it('turns on by itself when a code is asked for', async () => {
    const { code, expires } = await anywhere.newCode()
    expect((await on()).on).toBe(true)
    expect(readCode(code)?.id).toBe((await on()).id)
    expect(code).toContain(`?r=${encodeURIComponent('https://relay.example/')}`)
    expect(expires - Date.now()).toBeGreaterThan(CODE_MS - 5000)
    expect(expires - Date.now()).toBeLessThanOrEqual(CODE_MS)
  })

  it('turned off by hand, hangs up on everyone, keeps the phones, and stays off', async () => {
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    const phone = transport.call(PHONE)
    await anywhere.turn(false)
    expect(transport.bound[0].open).toBe(false)
    expect(phone.caller.closed).toBe('off')
    expect(await anywhere.status()).toMatchObject({ on: false, relay: null, phones: [{ id: PHONE, here: false }] })
    expect(await anywhere.status()).not.toHaveProperty('id')

    // Neither a phone at home nor a code turns it back on, now or after a restart.
    await expect(anywhere.addPhone(OTHER, 'Another')).rejects.toBeInstanceOf(OffError)
    await expect(anywhere.newCode()).rejects.toBeInstanceOf(OffError)
    await anywhere.stop()
    anywhere = make()
    await anywhere.resume()
    expect(transport.bound).toHaveLength(1)
    await expect(anywhere.addPhone(OTHER, 'Another')).rejects.toBeInstanceOf(OffError)
    expect((await on()).phones.map((p) => p.id)).toEqual([PHONE])

    // Only turning it on does.
    await anywhere.turn(true)
    expect(transport.bound).toHaveLength(2)
    expect((await on()).on).toBe(true)
    expect((await on()).phones.map((p) => p.id)).toEqual([PHONE])
  })

  it('keeps its key, whether it’s on and the phones in one file only its owner can read', async () => {
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    expect(kept()).toMatchObject({ on: true, phones: [{ id: PHONE, name: 'Craig’s iPhone' }] })
    expect(kept().key).toMatch(/^[0-9a-f]{64}$/)
    expect(transport.bound[0].options.key.toString('hex')).toBe(kept().key)
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
    const key = kept().key
    await anywhere.turn(false)
    await anywhere.turn(true)
    expect(kept().key).toBe(key)
  })

  it('uses relays of its own when it’s given some', async () => {
    anywhere = make({ relays: () => ['https://relay.home.example'] })
    await anywhere.turn(true)
    expect(transport.bound[0].options.relays).toEqual(['https://relay.home.example'])
  })

  it('says it isn’t available where the library can’t be loaded, and nothing breaks', async () => {
    anywhere = make({ library: async () => null })
    await anywhere.resume()
    expect(await anywhere.status()).toEqual({ available: false })
    await expect(anywhere.turn(true)).rejects.toBeInstanceOf(UnavailableError)
    await expect(anywhere.addPhone(PHONE, 'x')).rejects.toBeInstanceOf(UnavailableError)
    await expect(anywhere.newCode()).rejects.toBeInstanceOf(UnavailableError)
    anywhere = make({
      library: async () => {
        throw new Error('no such module')
      },
    })
    expect(await anywhere.status()).toEqual({ available: false })
  })

  it('isn’t on if it couldn’t start when asked', async () => {
    const bind = vi.spyOn(transport.library, 'bind').mockRejectedValueOnce(new Error('no network'))
    await expect(anywhere.turn(true)).rejects.toThrow('no network')
    expect((await on()).on).toBe(false)
    await anywhere.turn(true)
    expect(bind).toHaveBeenCalledTimes(2)
    expect((await on()).on).toBe(true)
  })

  it('keeps trying after a restart, when it was on and something’s in the way', async () => {
    await anywhere.turn(true)
    await anywhere.stop()
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(transport.library, 'bind').mockRejectedValueOnce(new Error('no network'))
    anywhere = make()
    await anywhere.resume()
    expect(warn).toHaveBeenCalledOnce()
    expect(transport.bound.filter((b) => b.open)).toHaveLength(0)
    expect((await on()).on).toBe(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(transport.bound.filter((b) => b.open)).toHaveLength(1)
    warn.mockRestore()
  })
})

// ── The phones ──────────────────────────────────────────────────────────────

describe('the phones it knows', () => {
  it('adds one, and the same one again only changes its name', async () => {
    await anywhere.addPhone(PHONE, '  Craig’s   iPhone ')
    const [first] = (await on()).phones
    expect(first).toMatchObject({ id: PHONE, name: 'Craig’s iPhone', seen: null, here: false })
    expect(Date.now() - first.added).toBeLessThan(5000)
    await sleep(5)
    await anywhere.addPhone(PHONE, 'Pocket')
    expect((await on()).phones).toEqual([{ ...first, name: 'Pocket' }])
    // No name is still a phone.
    await anywhere.addPhone(OTHER, '')
    expect((await on()).phones.map((p) => p.name)).toEqual(['Pocket', 'iPhone'])
  })

  it('says a phone is here while it’s connected, and when it last was', async () => {
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    await anywhere.addPhone(OTHER, 'Another')
    const phone = transport.call(PHONE)
    expect((await on()).phones.map((p) => p.here)).toEqual([true, false])
    expect((await on()).phones[0].seen).toBeGreaterThan(Date.now() - 5000)
    phone.hangUp()
    await sleep(0)
    expect((await on()).phones.map((p) => p.here)).toEqual([false, false])
  })

  it('forgets one, and hangs up on it at once, and only on it', async () => {
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    await anywhere.addPhone(OTHER, 'Another')
    const [gone, again, stays] = [transport.call(PHONE), transport.call(PHONE), transport.call(OTHER)]
    anywhere.removePhone(PHONE)
    expect(gone.caller.closed).toBe('forgotten')
    expect(again.caller.closed).toBe('forgotten')
    expect(stays.caller.closed).toBeNull()
    expect((await on()).phones.map((p) => p.id)).toEqual([OTHER])
    expect(kept().phones?.map((p) => p.id)).toEqual([OTHER])
    // And it's a stranger from now on.
    const back = transport.call(PHONE)
    expect((await answerTo(back.ask(get('/hello')))).status).toBe(403)
    await vi.waitFor(() => expect(back.caller.closed).toBe('refused'))
  })
})

// ── Who may come in ─────────────────────────────────────────────────────────

describe('a phone it knows', () => {
  beforeEach(() => anywhere.addPhone(PHONE, 'Craig’s iPhone'))

  it('has each stream passed to Murmur’s own listener and back, one request apiece', async () => {
    const phone = transport.call(PHONE)
    const [one, two] = await Promise.all([answerTo(phone.ask(get('/hello'))), answerTo(phone.ask(get('/missing')))])
    expect(one).toMatchObject({ status: 200, text: 'hello' })
    expect(two).toMatchObject({ status: 404, text: 'not found' })
    expect(seen.map((s) => s.path).sort()).toEqual(['/hello', '/missing'])
    expect(seen[0].headers.host).toBe(`localhost:${port}`)
    // A stream is one exchange: Murmur is asked to hang up after it, and says it will.
    expect(seen[0].headers.connection).toBe('close')
    expect(one.head.toLowerCase()).toContain('connection: close')
  })

  it('can’t say it’s a proxy: forwarding headers are taken out', async () => {
    const phone = transport.call(PHONE)
    const request = get('/hello', {
      'X-Forwarded-For': '203.0.113.9',
      'x-forwarded-proto': 'https',
      'X-Forwarded-Host': 'evil.example',
      Forwarded: 'for=203.0.113.9;\r\n proto=https',
      Origin: `http://localhost:${port}`,
      Cookie: 'murmur_session=abc',
      'Keep-Alive': 'timeout=5',
      Connection: 'keep-alive',
    })
    expect((await answerTo(phone.ask(request))).status).toBe(200)
    const { headers } = seen[0]
    expect(Object.keys(headers).filter((name) => /forwarded/.test(name))).toEqual([])
    expect(headers).toMatchObject({ origin: `http://localhost:${port}`, cookie: 'murmur_session=abc', connection: 'close' })
    expect(headers['keep-alive']).toBeUndefined()
  })

  it('gets its answer even when it finished asking long before', async () => {
    // (Node's server drops a request whose sender has hung up, so the phone's finish is held until the answer.)
    const phone = transport.call(PHONE)
    expect(await answerTo(phone.ask(get('/slow')))).toMatchObject({ status: 200, text: 'worth the wait' })
    expect(seen[0].aborted).toBeUndefined()
  })

  it('gets its answer when it hasn’t finished asking at all', async () => {
    const phone = transport.call(PHONE)
    const stream = phone.ask(get('/hello'), { finish: false })
    expect(await answerTo(stream)).toMatchObject({ status: 200, text: 'hello' })
    // Murmur has hung up, so it's told nobody is listening.
    await vi.waitFor(() => expect(stream.state.stopped).toBe(true))
  })

  it('sends a body up whole, in pieces, however it arrives', async () => {
    const phone = transport.call(PHONE)
    const request = post('/echo', BIG)
    const stream = phone.ask()
    // The head split mid-line, then the body in uneven pieces.
    stream.send(request.subarray(0, 20))
    stream.send(request.subarray(20, 300))
    for (let at = 300; at < request.length; at += 70_001) stream.send(request.subarray(at, at + 70_001))
    stream.finish()
    expect(await answerTo(stream)).toMatchObject({ status: 200, text: createHash('sha256').update(BIG).digest('hex') })
  })

  it('brings a big answer down whole, at the pace the phone takes it', async () => {
    const phone = transport.call(PHONE)
    const stream = phone.ask(get('/big'), { slow: 2 })
    const { status, body } = await answerTo(stream)
    expect(status).toBe(200)
    expect(body.equals(BIG)).toBe(true)
    // Murmur waited on each piece: nothing was handed over while the one before was still going.
    expect(stream.state.writes).toBeGreaterThan(4)
  })

  it('keeps a stream that becomes a socket open both ways, until either side is done', async () => {
    const phone = transport.call(PHONE)
    const stream = phone.ask(
      get('/hermes/api/ws', { Upgrade: 'websocket', Connection: 'keep-alive, Upgrade', 'X-Forwarded-Proto': 'https' }),
      { finish: false },
    )
    expect(await stream.got('\r\n\r\n')).toMatch(/^HTTP\/1\.1 101 /)
    expect(seen[0].headers).toMatchObject({ upgrade: 'websocket', connection: 'Upgrade' })
    expect(seen[0].headers['x-forwarded-proto']).toBeUndefined()
    stream.send('one')
    expect(await stream.got('you said one')).toContain('you said one')
    await sleep(60)
    expect(stream.state.finished).toBe(false)
    stream.send('two')
    expect(await stream.got('you said two')).toContain('you said two')
    // The phone finishing is passed on, and so is Murmur finishing after it.
    stream.finish()
    expect((await stream.answer()).toString()).toMatch(/goodbye$/)
    expect(sockets[0]).toEqual({ said: 'onetwo', ended: true })
  })

  it('has its stream dropped when Murmur’s side breaks, or hangs up without a word', async () => {
    const phone = transport.call(PHONE)
    for (const path of ['/drop', '/silent']) {
      const stream = phone.ask(get(path))
      await stream.answer()
      expect(stream.state).toMatchObject({ reset: true, finished: false })
    }
  })

  it('drops Murmur’s side when its own stream breaks', async () => {
    const phone = transport.call(PHONE)
    const stream = phone.ask(get('/never'), { finish: false })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    stream.reset()
    await vi.waitFor(() => expect(seen[0].aborted).toBe(true))
    expect(stream.state.reset).toBe(true)
  })

  it('drops Murmur’s side when it stops listening, though it finished asking long ago', async () => {
    const phone = transport.call(PHONE)
    const stream = phone.ask(get('/never'))
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    stream.stop()
    await vi.waitFor(() => expect(seen[0].aborted).toBe(true))
  })

  it('drops everything it had open when it hangs up', async () => {
    const phone = transport.call(PHONE)
    phone.ask(get('/never'))
    phone.ask(get('/never'), { finish: false })
    await vi.waitFor(() => expect(seen).toHaveLength(2))
    phone.hangUp()
    await vi.waitFor(() => expect(seen.map((s) => s.aborted)).toEqual([true, true]))
  })

  it('is turned away, stream by stream, when what it sends isn’t a request', async () => {
    const phone = transport.call(PHONE)
    const stream = phone.ask('hello there\r\n\r\n')
    await stream.answer()
    expect(stream.state.reset).toBe(true)
    expect(seen).toHaveLength(0)
    // The connection is still good.
    expect((await answerTo(phone.ask(get('/hello')))).status).toBe(200)
  })

  it('has a pair answered by Anywhere itself, never passed on', async () => {
    const { code } = await anywhere.newCode()
    const phone = transport.call(PHONE)
    expect(await answerTo(phone.ask(pairWith('nonsense')))).toMatchObject({ status: 403, text: '{"error":"code"}' })
    const good = await answerTo(phone.ask(pairWith(middle(code), 'Pocket')))
    expect(good).toMatchObject({ status: 200, text: JSON.stringify({ ok: true, port, address: `http://studio.local:${port}` }) })
    expect(seen).toHaveLength(0)
    // Still connected, and renamed by the pair.
    expect(phone.caller.closed).toBeNull()
    expect((await on()).phones[0].name).toBe('Pocket')
  })
})

describe('someone it doesn’t know', () => {
  beforeEach(() => anywhere.turn(true))

  it('becomes a known phone with a good code, on the same connection', async () => {
    const { code } = await anywhere.newCode()
    const phone = transport.call(STRANGER)
    const paired = await answerTo(phone.ask(pairWith(middle(code))))
    expect(paired).toMatchObject({ status: 200, text: JSON.stringify({ ok: true, port, address: `http://studio.local:${port}` }) })
    expect(paired.head).toContain('content-type: application/json')
    expect((await on()).phones).toMatchObject([{ id: STRANGER, name: 'Craig’s iPhone', here: true }])
    expect((await on()).phones[0].seen).not.toBeNull()
    expect(await answerTo(phone.ask(get('/hello')))).toMatchObject({ status: 200, text: 'hello' })
    expect(seen.map((s) => s.path)).toEqual(['/hello'])
    expect(phone.caller.closed).toBeNull()
  })

  it('tells the phone where it was open when the code was asked for, and remembers', async () => {
    const pairedAt = async (origin?: string, id = STRANGER) => {
      const { code } = await anywhere.newCode(origin)
      return JSON.parse((await answerTo(transport.call(id).ask(pairWith(middle(code))))).text) as { address?: string }
    }
    expect((await pairedAt('http://umbrel.local:18793')).address).toBe('http://umbrel.local:18793')
    expect(kept().address).toBe('http://umbrel.local:18793')
    // A code asked for on the machine itself, or from a phone's own app, says nothing new of where Murmur is.
    expect((await pairedAt(`http://localhost:${port}`, OTHER)).address).toBe('http://umbrel.local:18793')
    expect((await pairedAt('https://murmur.example.com/', hex(0xe1))).address).toBe('https://murmur.example.com')
    // After a restart it still knows.
    await anywhere.stop()
    anywhere = make()
    await anywhere.turn(true)
    expect((await pairedAt(undefined, hex(0xe2))).address).toBe('https://murmur.example.com')
  })

  it('names nowhere when it has only a container’s made-up name to go by', async () => {
    await anywhere.stop()
    anywhere = make({ machine: () => '3f2a9c0d1e4b' })
    await anywhere.turn(true)
    const { code } = await anywhere.newCode('http://127.0.0.1:3000')
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).text).toBe(JSON.stringify({ ok: true, port }))
  })

  it('takes the whole code too, as it was scanned', async () => {
    const { code } = await anywhere.newCode()
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(code)))).status).toBe(200)
  })

  it('can use a code once', async () => {
    const { code } = await anywhere.newCode()
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(200)
    const second = transport.call(OTHER)
    expect(await answerTo(second.ask(pairWith(middle(code))))).toMatchObject({ status: 403, text: '{"error":"code"}' })
    await vi.waitFor(() => expect(second.caller.closed).toBe('refused'))
    expect((await on()).phones.map((p) => p.id)).toEqual([STRANGER])
  })

  it('is answered again when it shows the code that let it in, as when the answer never reached it', async () => {
    const { code } = await anywhere.newCode()
    const first = await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))
    const [before] = (await on()).phones
    await sleep(5)
    const again = await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))
    expect(again).toMatchObject({ status: 200, text: first.text })
    // Let in once: the same phone, added when it was.
    expect((await on()).phones).toMatchObject([{ id: STRANGER, added: before.added }])
    expect(kept().phones).toHaveLength(1)
  })

  it('counts a code another phone used as a wrong one, as ever', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { code } = await anywhere.newCode()
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(200)
    for (let i = 0; i < MAX_FAILURES; i++) {
      const phone = transport.call(hex(0xd0 + i))
      expect(await answerTo(phone.ask(pairWith(middle(code))))).toMatchObject({ status: 403, text: '{"error":"code"}' })
      await vi.waitFor(() => expect(phone.caller.closed).toBe('refused'))
    }
    const next = await anywhere.newCode()
    expect((await answerTo(transport.call(OTHER).ask(pairWith(middle(next.code))))).status).toBe(429)
    expect((await on()).phones.map((p) => p.id)).toEqual([STRANGER])
  })

  it('answers that phone again only until the code would have run out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const { code, expires } = await anywhere.newCode()
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(200)
    vi.setSystemTime(expires - 1)
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(200)
    vi.setSystemTime(expires)
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(403)
  })

  it('forgets a spent code once there’s a new one, or once it’s been turned off', async () => {
    const first = await anywhere.newCode()
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(first.code))))).status).toBe(200)
    await anywhere.newCode()
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(first.code))))).status).toBe(403)

    const second = await anywhere.newCode()
    expect((await answerTo(transport.call(OTHER).ask(pairWith(middle(second.code))))).status).toBe(200)
    await anywhere.turn(false)
    await anywhere.turn(true)
    expect((await answerTo(transport.call(OTHER).ask(pairWith(middle(second.code))))).status).toBe(403)
  })

  it('can’t use a code that has run out, or one a newer code replaced', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const late = await anywhere.newCode()
    vi.setSystemTime(late.expires - 1)
    const replaced = await anywhere.newCode()
    const fresh = await anywhere.newCode()
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(replaced.code))))).status).toBe(403)
    vi.setSystemTime(fresh.expires)
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(fresh.code))))).status).toBe(403)
    vi.setSystemTime(fresh.expires - 1)
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(fresh.code))))).status).toBe(200)
  })

  it('is told who it paired again as, when a phone that’s known brings a new code', async () => {
    const first = await anywhere.newCode()
    await answerTo(transport.call(STRANGER).ask(pairWith(middle(first.code))))
    const [before] = (await on()).phones
    await sleep(5)
    const second = await anywhere.newCode()
    await answerTo(transport.call(STRANGER).ask(pairWith(middle(second.code), 'Renamed')))
    const [after] = (await on()).phones
    expect(after.name).toBe('Renamed')
    expect(after.added).toBeGreaterThan(before.added)
  })

  it('gets 403 and goodbye for anything else, and never reaches Murmur', async () => {
    await anywhere.newCode()
    for (const request of [get('/murmur/session'), get(PAIR_PATH), post('/murmur/anywhere/phones', '{}'), 'gibberish\r\n\r\n', pairWith('nonsense')]) {
      const phone = transport.call(STRANGER)
      expect((await answerTo(phone.ask(request))).status).toBe(403)
      await vi.waitFor(() => expect(phone.caller.closed).toBe('refused'))
    }
    expect(seen).toHaveLength(0)
    expect((await on()).phones).toEqual([])
  })

  it('gets one stream: a second, opened beside the first, goes nowhere', async () => {
    const phone = transport.call(STRANGER)
    const first = phone.ask(get('/hello'))
    const second = phone.ask(get('/hello'))
    expect((await answerTo(first)).status).toBe(403)
    await second.answer()
    expect(phone.caller.closed).toBe('refused')
    expect(seen).toHaveLength(0)
  })

  it('is hung up on if it says nothing', async () => {
    vi.useFakeTimers()
    const phone = transport.call(STRANGER)
    phone.ask()
    await vi.advanceTimersByTimeAsync(PAIR_PATIENCE_MS - 1)
    expect(phone.caller.closed).toBeNull()
    await vi.advanceTimersByTimeAsync(1)
    expect(phone.caller.closed).toBe('refused')
  })

  it('finds the door shut for a minute after five wrong codes, while known phones come and go', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    const { code } = await anywhere.newCode()
    for (let i = 0; i < MAX_FAILURES; i++) {
      // (Each from a different id: the count is everyone's, so it's any one id's too.)
      const phone = transport.call(hex(0xd0 + i))
      expect((await answerTo(phone.ask(pairWith(middle(writeCode((await on()).id!, randomBytes(10))))))).status).toBe(403)
    }
    // Not so much as looked at: even the right code is told to wait, and is still good afterwards.
    const shut = await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))
    expect(shut.status).toBe(429)
    expect(JSON.parse(String(shut.body))).toEqual({ error: 'busy' })
    expect((await answerTo(transport.call(PHONE).ask(get('/hello')))).status).toBe(200)

    vi.setSystemTime(Date.now() + WINDOW_MS - 1)
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(429)
    vi.setSystemTime(Date.now() + 1)
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(200)
  })

  it('doesn’t shut the door over a few wrong codes spread out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    for (let i = 0; i < MAX_FAILURES * 2; i++) {
      await answerTo(transport.call(hex(0xd0 + i)).ask(pairWith('nonsense')))
      vi.setSystemTime(Date.now() + WINDOW_MS / (MAX_FAILURES - 1))
    }
    expect((await answerTo(transport.call(STRANGER).ask(pairWith('nonsense')))).status).toBe(403)
  })
})

// ── The mark ────────────────────────────────────────────────────────────────

/** The mark on an answer's head, or null. */
const markOf = (head: string) => new RegExp(`^${MARK}: (.*)$`, 'im').exec(head)?.[1]?.trim() ?? null

describe('the mark on Anywhere’s own answers', () => {
  beforeEach(() => anywhere.turn(true))

  it('says "unknown" to a device it doesn’t know, whatever it asks for, so an app can tell it’s been let go', async () => {
    for (const request of [get('/'), get('/murmur/session'), post('/murmur/chat', '{}'), 'gibberish\r\n\r\n']) {
      const phone = transport.call(STRANGER)
      const answer = await answerTo(phone.ask(request))
      expect(answer.status).toBe(403)
      expect(markOf(answer.head)).toBe('unknown')
      expect(JSON.parse(answer.text)).toEqual({ error: 'unknown' })
      await vi.waitFor(() => expect(phone.caller.closed).toBe('refused'))
    }
  })

  it('says it to a phone the moment it’s removed, on its next connection, first page and all', async () => {
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    expect(markOf((await answerTo(transport.call(PHONE).ask(get('/hello')))).head)).toBeNull()
    anywhere.removePhone(PHONE)
    const back = await answerTo(transport.call(PHONE).ask(get('/', { Accept: 'text/html' })))
    expect([back.status, markOf(back.head)]).toEqual([403, 'unknown'])
  })

  it('is never on what Murmur itself answers, not even a 403 that reads the same', async () => {
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    const phone = transport.call(PHONE)
    const refused = await answerTo(phone.ask(get('/forbidden')))
    expect([refused.status, refused.text]).toEqual([403, '{"error":"unknown"}'])
    expect(markOf(refused.head)).toBeNull()
    // Even if a backend response attempts to spoof Murmur-Anywhere, exchange() strips it.
    const spoofed = await answerTo(phone.ask(get('/spoof-mark')))
    expect([spoofed.status, spoofed.text]).toEqual([403, '{"error":"unknown"}'])
    expect(markOf(spoofed.head)).toBeNull()
    for (const path of ['/hello', '/missing']) expect(markOf((await answerTo(phone.ask(get(path)))).head)).toBeNull()
  })

  it('says which of its own answers each is: a code that didn’t work, a door that’s shut, a pair', async () => {
    const wrong = await answerTo(transport.call(STRANGER).ask(pairWith('nonsense')))
    expect([wrong.status, markOf(wrong.head)]).toEqual([403, 'code'])

    const { code } = await anywhere.newCode()
    const paired = await answerTo(transport.call(OTHER).ask(pairWith(middle(code))))
    expect([paired.status, markOf(paired.head)]).toEqual([200, 'paired'])

    vi.useFakeTimers({ toFake: ['Date'] })
    for (let i = 0; i < MAX_FAILURES; i++) await answerTo(transport.call(hex(0xd0 + i)).ask(pairWith('nonsense')))
    // While the door is shut, a removed device asking for a page is told to wait, never that it's unknown: it isn't let go of for that.
    const shut = await answerTo(transport.call(STRANGER).ask(get('/')))
    expect([shut.status, markOf(shut.head)]).toEqual([429, 'busy'])
  })
})

// ── HTTP ────────────────────────────────────────────────────────────────────

const api = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  })
  return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null }
}

describe('the API for Settings', () => {
  it('says where things stand', async () => {
    expect(await api('GET', '/murmur/anywhere')).toEqual({ status: 200, body: { available: true, on: false, relay: null, port, phones: [] } })
  })

  it('turns it on and off', async () => {
    const turnedOn = await api('PUT', '/murmur/anywhere', { on: true })
    expect(turnedOn).toMatchObject({ status: 200, body: { available: true, on: true, relay: 'https://relay.example/', port, phones: [] } })
    expect(turnedOn.body?.id).toMatch(/^[0-9a-f]{64}$/)
    expect((await api('PUT', '/murmur/anywhere', { on: false })).body).toEqual({ available: true, on: false, relay: null, port, phones: [] })
    for (const bad of [{}, { on: 'yes' }, 'not json']) expect((await api('PUT', '/murmur/anywhere', bad)).status).toBe(400)
  })

  it('takes no phone without a code: there’s no asking to be let in over HTTP', async () => {
    await api('PUT', '/murmur/anywhere', { on: true })
    expect((await api('POST', '/murmur/anywhere/phones', { id: PHONE, name: 'Craig’s iPhone' })).status).toBe(404)
    expect((await api('POST', `/murmur/anywhere/phones/${PHONE}/told`)).status).toBe(404)
    expect((await api('GET', '/murmur/anywhere')).body).toMatchObject({ on: true, phones: [] })
  })

  it('answers 409 "off" to a code once it’s been turned off by hand', async () => {
    await api('PUT', '/murmur/anywhere', { on: true })
    await api('PUT', '/murmur/anywhere', { on: false })
    expect(await api('POST', '/murmur/anywhere/code')).toEqual({ status: 409, body: { error: 'off' } })
    expect((await api('GET', '/murmur/anywhere')).body).toMatchObject({ on: false, phones: [] })
  })

  it('forgets a phone', async () => {
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
    const phone = transport.call(PHONE)
    expect(await api('DELETE', `/murmur/anywhere/phones/${PHONE}`)).toMatchObject({ status: 200, body: { on: true, phones: [] } })
    expect(phone.caller.closed).toBe('forgotten')
    // One that isn't there is as gone as it was asked to be.
    expect((await api('DELETE', `/murmur/anywhere/phones/${OTHER}`)).status).toBe(200)
    // Nor is it notified any more.
    expect(forgotten).toEqual([PHONE])
    expect((await api('DELETE', '/murmur/anywhere/phones/nope')).status).toBe(400)
  })

  it('makes a code, which turns it on the first time', async () => {
    const { status, body } = await api('POST', '/murmur/anywhere/code')
    expect(status).toBe(200)
    expect(Object.keys(body!).sort()).toEqual(['code', 'expires'])
    const id = (await api('GET', '/murmur/anywhere')).body?.id
    expect(readCode(body!.code)?.id).toBe(id)
    expect((body!.expires as number) - Date.now()).toBeGreaterThan(CODE_MS - 5000)
    // It's the code a phone can pair with.
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(body!.code as string))))).status).toBe(200)
  })

  it('leaves everything else alone, the pair most of all: that’s never served over HTTP', async () => {
    for (const [method, path] of [
      ['POST', PAIR_PATH],
      ['GET', '/murmur/anywhere/phones'],
      ['GET', '/murmur/anywhere/code'],
      ['DELETE', '/murmur/anywhere'],
      ['GET', '/murmur/anywhere-else'],
    ]) {
      expect((await api(method, path, method === 'POST' ? {} : undefined)).status).toBe(404)
    }
  })

  it('offers nothing where the library can’t be loaded', async () => {
    anywhere = make({ library: async () => null })
    expect(await api('GET', '/murmur/anywhere')).toEqual({ status: 200, body: { available: false } })
    for (const [method, path, body] of [
      ['PUT', '/murmur/anywhere', { on: true }],
      ['POST', '/murmur/anywhere/code', undefined],
    ] as const) {
      expect(await api(method, path, body)).toEqual({ status: 409, body: { error: 'unavailable' } })
    }
  })

  it('says so when it couldn’t start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(transport.library, 'bind').mockRejectedValueOnce(new Error('no network'))
    expect(await api('PUT', '/murmur/anywhere', { on: true })).toEqual({ status: 500, body: { error: 'failed' } })
    expect((await api('GET', '/murmur/anywhere')).body).toMatchObject({ on: false })
    warn.mockRestore()
  })
})

describe('inside an app that keeps the server to itself', () => {
  // The desktop app's server answers only requests that carry its header (app.ts, requireHeader). A known phone's are
  // passed on with it, put there by Anywhere: the phone never says it, and never learns it.
  const ACCESS = { name: 'x-murmur-desktop', value: 'the-app-s-own-header-for-this-launch' }
  beforeEach(async () => {
    await anywhere.stop()
    anywhere = make({ access: ACCESS })
    await anywhere.addPhone(PHONE, 'Craig’s iPhone')
  })

  it('passes a known phone’s request on with the app’s header in place of any it sent', async () => {
    const phone = transport.call(PHONE)
    const request = get('/hello', { 'X-Murmur-Desktop': 'a guess', 'x-murmur-desktop ': 'another', Origin: `http://localhost:${port}` })
    expect(await answerTo(phone.ask(request))).toMatchObject({ status: 200, text: 'hello' })
    expect(seen[0].headers['x-murmur-desktop']).toBe(ACCESS.value)
    expect(seen[0].headers.origin).toBe(`http://localhost:${port}`)
  })

  it('does the same for a stream that becomes a socket', async () => {
    const phone = transport.call(PHONE)
    const stream = phone.ask(get('/hermes/api/ws', { Upgrade: 'websocket', Connection: 'Upgrade', 'X-MURMUR-DESKTOP': 'a guess' }), { finish: false })
    expect(await stream.got('\r\n\r\n')).toMatch(/^HTTP\/1\.1 101 /)
    expect(seen[0].headers['x-murmur-desktop']).toBe(ACCESS.value)
    stream.finish()
    await stream.answer()
  })

  it('passes on nothing with a line ending inside a line, which could carry a header past it', async () => {
    const phone = transport.call(PHONE)
    for (const request of [
      `GET /hello HTTP/1.1\r\nHost: localhost:${port}\r\nX-Note: hi\nX-Murmur-Desktop: a guess\r\n\r\n`,
      `GET /hello HTTP/1.1\r\nHost: localhost:${port}\r\nX-Note: hi\rX-Murmur-Desktop: a guess\r\n\r\n`,
    ]) {
      const stream = phone.ask(request)
      await stream.answer()
      expect(stream.state.reset).toBe(true)
    }
    expect(seen).toHaveLength(0)
  })

  it('never gives a stranger’s request anything: it isn’t passed on at all', async () => {
    const stranger = transport.call(STRANGER)
    expect((await answerTo(stranger.ask(get('/hello', { 'X-Murmur-Desktop': ACCESS.value })))).status).toBe(403)
    expect(seen).toHaveLength(0)
  })

  it('gets a phone through the desktop app’s own server, which still turns away everyone else', async () => {
    const data = mkdtempSync(join(tmpdir(), 'murmur-desktop-'))
    const murmur = await startServer({ port: 0, host: '127.0.0.1', dataDir: data, staticDir: data, requireHeader: ACCESS })
    try {
      await anywhere.stop()
      anywhere = make({ port: murmur.port, access: ACCESS })
      await anywhere.addPhone(PHONE, 'Craig’s iPhone')
      const phone = transport.call(PHONE)
      // Without the header, nothing on this computer gets in, and with a guess, nothing either.
      expect((await fetch(`${murmur.url}/murmur/anywhere`)).status).toBe(403)
      expect((await fetch(`${murmur.url}/murmur/anywhere`, { headers: { 'x-murmur-desktop': 'a guess' } })).status).toBe(403)
      // Through Anywhere, the phone is answered as the app's window is, whatever it says of the header.
      const through = await answerTo(phone.ask(get('/murmur/anywhere', { 'X-Murmur-Desktop': 'a guess' })))
      expect(through.status).toBe(200)
      expect(JSON.parse(through.text)).toHaveProperty('available')
      // And what comes back never says it.
      expect(`${through.head}${through.text}`).not.toContain(ACCESS.value)
    } finally {
      await murmur.close()
      useEnv(process.env)
      rmSync(data, { recursive: true, force: true })
    }
  })
})

describe('where the library isn’t where the app says it is', () => {
  it('says it isn’t available, and carries on', async () => {
    useEnv({ DATA_DIR: dir })
    const empty = mkdtempSync(join(tmpdir(), 'murmur-iroh-'))
    const own = http.createServer(async (req, res) => {
      if (!(await handleAnywhere(req, res, new URL(req.url!, 'http://x').pathname))) res.writeHead(404).end()
    })
    await new Promise<void>((ready) => own.listen(0, '127.0.0.1', ready))
    const at = `http://127.0.0.1:${(own.address() as net.AddressInfo).port}/murmur/anywhere`
    try {
      // Before the listener has said it's up, and after, in an app built for a machine the library has no binary for.
      expect(await (await fetch(at)).json()).toEqual({ available: false })
      startAnywhere({ port: 1, irohDir: empty, access: { name: 'x-murmur-desktop', value: 'launch' } })
      expect(await (await fetch(at)).json()).toEqual({ available: false })
      const turned = await fetch(at, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"on":true}' })
      expect([turned.status, await turned.json()]).toEqual([409, { error: 'unavailable' }])
    } finally {
      await stopAnywhere()
      useEnv(process.env)
      rmSync(empty, { recursive: true, force: true })
      await new Promise((done) => own.close(done))
    }
  })
})

describe.skipIf(!(await loadIroh()))('the library carried beside an app', () => {
  it('loads from a folder that holds it, and is quietly missing from one that doesn’t or has no binary for this machine', async () => {
    const from = mkdtempSync(join(tmpdir(), 'murmur-iroh-'))
    const empty = mkdtempSync(join(tmpdir(), 'murmur-iroh-'))
    const bare = mkdtempSync(join(tmpdir(), 'murmur-iroh-'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const modules = join(process.cwd(), 'node_modules/@number0')
      cpSync(join(modules, 'iroh/index.js'), join(from, 'index.js'))
      for (const pkg of readdirSync(modules).filter((name) => name.startsWith('iroh-'))) {
        for (const file of readdirSync(join(modules, pkg)).filter((name) => name.endsWith('.node'))) cpSync(join(modules, pkg, file), join(from, file))
      }
      const lib = await loadIroh(from)
      expect(lib).not.toBeNull()
      const key = randomBytes(32)
      expect(lib!.idOf(key)).toBe(idOf(key))
      expect(await loadIroh(empty)).toBeNull()
      // The loader alone, as a Mac app for both kinds of Mac carries it on an Intel Mac.
      cpSync(join(modules, 'iroh/index.js'), join(bare, 'index.js'))
      expect(await loadIroh(bare)).toBeNull()
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      try {
        rmSync(from, { recursive: true, force: true })
      } catch {
        // Windows locks loaded .node DLLs until the test process exits.
      }
      rmSync(empty, { recursive: true, force: true })
      rmSync(bare, { recursive: true, force: true })
    }
  })
})

describe('when none of Murmur’s own relays can be reached', () => {
  const PUBLIC = PUBLIC_RELAY
  /** Whether Murmur's own relays answer when asked, and whether the public ones do (false for both: no network). */
  let answering: boolean
  let publicUp: boolean
  let probe: ReturnType<typeof vi.fn<(relay: string) => Promise<boolean>>>
  let elapsed: number
  const endpoint = () => transport.bound.find((b) => b.open)!
  /** On to that many minutes after it was turned on. */
  const until = async (minutes: number) => {
    await vi.advanceTimersByTimeAsync(minutes * 60_000 - elapsed)
    elapsed = minutes * 60_000
  }

  beforeEach(async () => {
    vi.useFakeTimers()
    answering = false
    publicUp = true
    elapsed = 0
    probe = vi.fn(async (relay: string) => (relay === PUBLIC ? publicUp : answering))
    anywhere = make({ relays: () => RELAYS, fallback: () => true, probe })
    await anywhere.turn(true)
  })

  it('uses the public relays as well after two minutes with none of its own at home, and lets them go once its own have answered for three', async () => {
    await until(1.75)
    expect(endpoint().public).toBe(false)
    // Nothing is asked anything until then.
    expect(probe).not.toHaveBeenCalled()
    await until(2.25)
    // It asked first: its own didn't answer, and a public one did.
    expect(probe.mock.calls.map(([relay]) => relay)).toEqual([...RELAYS, PUBLIC])
    expect(endpoint().public).toBe(true)
    // At home on a public one, which isn't Murmur's.
    endpoint().home!([PUBLIC])
    await until(12.25)
    expect(endpoint().public).toBe(true)
    expect(probe.mock.calls.map(([relay]) => relay).slice(4, 7)).toEqual(RELAYS)
    answering = true
    await until(15.25)
    expect(endpoint().public).toBe(true)
    await until(15.75)
    expect(endpoint().public).toBe(false)
  })

  it('never does while one of its own is home, whichever it is', async () => {
    endpoint().home!([RELAYS[2]])
    await until(30)
    expect(endpoint().public).toBe(false)
    expect(probe).not.toHaveBeenCalled()
  })

  it('counts again from the start when its own don’t answer, even once', async () => {
    await until(2.25)
    answering = true
    await until(4.75)
    expect(endpoint().public).toBe(true)
    answering = false
    await until(5.25)
    answering = true
    await until(8.25)
    expect(endpoint().public).toBe(true)
    await until(8.75)
    expect(endpoint().public).toBe(false)
  })

  it('waits twice as long after going back didn’t last, and as long as before once it has', async () => {
    await until(2.25)
    answering = true
    await until(5.75)
    expect(endpoint().public).toBe(false)
    // None of its own becomes home, and they stop answering: back on the public ones two minutes later.
    answering = false
    await until(7.75)
    expect(endpoint().public).toBe(true)
    answering = true
    await until(13.75)
    expect(endpoint().public).toBe(true)
    await until(14.25)
    expect(endpoint().public).toBe(false)
    // This time one does, and stays for ten minutes and more.
    endpoint().home!([RELAYS[0]])
    await until(25)
    endpoint().home!([])
    answering = false
    await until(27.25)
    answering = true
    expect(endpoint().public).toBe(true)
    await until(30.25)
    expect(endpoint().public).toBe(true)
    await until(30.75)
    expect(endpoint().public).toBe(false)
  })

  it('goes back without waiting for a home that’s its own already', async () => {
    await until(2.25)
    // The library may pick one of Murmur's own as home while the public ones are there too, if it's quicker.
    endpoint().home!([RELAYS[1]])
    answering = true
    await until(5.75)
    expect(endpoint().public).toBe(false)
    await until(60)
    expect(endpoint().public).toBe(false)
  })

  it('doesn’t fall back for a network that’s down, for however long, and never once it’s back with its own', async () => {
    publicUp = false
    await until(10)
    expect(endpoint().public).toBe(false)
    // It asked, every half minute from two minutes on, and nothing answered.
    expect(probe.mock.calls.filter(([relay]) => relay === PUBLIC)).toHaveLength(17)
    answering = true
    publicUp = true
    // A look finds its own answering, and the library settles on one of them moments later.
    await until(10.75)
    endpoint().home!([RELAYS[0]])
    await until(30)
    expect(endpoint().public).toBe(false)
  })

  it('falls back when its own answer but turn it away for two minutes, and stays on public relays until one of its own becomes home', async () => {
    // The gate's list is down (or clock skew > 5m): the relays answer /ping, but none will carry this Murmur.
    answering = true
    await until(3.75)
    expect(endpoint().public).toBe(false)
    await until(4.25)
    expect(endpoint().public).toBe(true)
    // /ping returning 200 OK while refused must NOT tear down public relays and cause recurring 4-minute blackouts.
    await until(7.75)
    expect(endpoint().public).toBe(true)
    await until(18.25)
    expect(endpoint().public).toBe(true)
    await until(34.75)
    expect(endpoint().public).toBe(true)
    // Once one of its own relays actually becomes home again, it stays for three minutes and then drops public relays cleanly.
    endpoint().home!([RELAYS[0]])
    await until(37.25)
    expect(endpoint().public).toBe(true)
    await until(38.25)
    expect(endpoint().public).toBe(false)
  })

  it('falls back at the first look a public relay answers, once the network is back and its own still aren’t', async () => {
    publicUp = false
    await until(6.25)
    expect(endpoint().public).toBe(false)
    publicUp = true
    await until(6.4)
    expect(endpoint().public).toBe(false)
    await until(6.6)
    expect(endpoint().public).toBe(true)
  })

  it('stops watching once it’s turned off', async () => {
    const was = endpoint()
    expect(was.home).not.toBeNull()
    await anywhere.turn(false)
    expect(was.home).toBeNull()
    await until(10)
    expect(was.public).toBe(false)
  })

  it('keeps no watch on relays that aren’t Murmur’s own', async () => {
    await anywhere.stop()
    anywhere = make({ relays: () => ['https://relay.mine.example/'], fallback: () => fallsBack(['https://relay.mine.example/']), probe })
    await anywhere.turn(true)
    expect(endpoint().home).toBeNull()
    await until(10)
    expect(endpoint().public).toBe(false)
  })

  it('falls back only from Umbrel’s own list, however it’s written, and not from someone’s own or the public ones', () => {
    expect(fallsBack(RELAYS)).toBe(true)
    expect(fallsBack(['https://murmur-relay-sgp.umbrel.com.', 'HTTPS://MURMUR-RELAY-FRA.UMBREL.COM', 'https://murmur-relay-nyc.umbrel.com/'])).toBe(true)
    expect(fallsBack(RELAYS.slice(1))).toBe(false)
    expect(fallsBack([RELAYS[0], RELAYS[0], RELAYS[0]])).toBe(false)
    expect(fallsBack([...RELAYS, 'https://relay.mine.example/'])).toBe(false)
    expect(fallsBack(['https://relay.mine.example/'])).toBe(false)
    // `MURMUR_ANYWHERE_RELAYS=iroh`: the public ones already.
    expect(fallsBack(null)).toBe(false)
  })

  it('rolls back fallback state when usePublic fails, and retries on the next tick', async () => {
    await anywhere.stop()
    let failOnce = true
    const flakyLibrary: Library = {
      idOf: transport.library.idOf,
      async bind(options, serve) {
        const ep = await transport.library.bind(options, serve)
        return {
          ...ep,
          async usePublic(enable) {
            if (failOnce) {
              failOnce = false
              throw new Error('transient relay error')
            }
            await ep.usePublic(enable)
          },
        }
      },
    }
    anywhere = make({ library: async () => flakyLibrary, relays: () => RELAYS, fallback: () => true, probe })
    elapsed = 0
    await anywhere.turn(true)
    // At 2.25m the first usePublic(true) throws -> state rolls back, endpoint stays non-public.
    await until(2.25)
    expect(endpoint().public).toBe(false)
    // Next tick retries and succeeds.
    await until(2.75)
    expect(endpoint().public).toBe(true)
  })

  it('resets fallback timers on sleep/wake clock jumps and seeds initial home from endpoint.relay()', async () => {
    await anywhere.stop()
    const seededLibrary: Library = {
      idOf: transport.library.idOf,
      async bind(options, serve) {
        const ep = await transport.library.bind(options, serve)
        return { ...ep, relay: () => RELAYS[0] }
      },
    }
    anywhere = make({ library: async () => seededLibrary, relays: () => RELAYS, fallback: () => true, probe })
    elapsed = 0
    await anywhere.turn(true)
    // Seeded as home on RELAYS[0]: even without watchHome firing, never falls back.
    await until(10)
    expect(endpoint().public).toBe(false)
    expect(probe).not.toHaveBeenCalled()

    // Lose home, then simulate a 10-minute sleep jump (wall clock jumps without intermediate 30s ticks).
    endpoint().home!([])
    vi.setSystemTime(Date.now() + 10 * 60_000)
    await vi.advanceTimersByTimeAsync(30_000)
    // Sleep jump reset lostSince to now, so it must NOT immediately fall back.
    expect(endpoint().public).toBe(false)
  })
})

describe('production hardening regressions', () => {
  it('moves an anywhere.json it can’t read aside, whole, before it makes a new key, and only if it still can’t', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await anywhere.addPhone(PHONE, 'iPhone')
    await anywhere.stop()
    const good = readFileSync(file, 'utf8')
    const corrupt = good.slice(0, -9)
    writeFileSync(file, corrupt)
    anywhere = make()
    expect(await anywhere.status()).toMatchObject({ on: false, phones: [] })
    expect(readFileSync(file, 'utf8')).toBe(corrupt)
    // Readable again by the time it's turned on: the same key, and the phones that know it.
    writeFileSync(file, good)
    await anywhere.turn(true)
    expect(kept()).toMatchObject({ key: JSON.parse(good).key, phones: [{ id: PHONE }] })
    await anywhere.stop()

    writeFileSync(file, corrupt)
    anywhere = make()
    await anywhere.turn(true)
    expect(kept().key).not.toBe(JSON.parse(good).key)
    const aside = readdirSync(dir).filter((name) => name.includes('.unreadable-'))
    expect(aside.map((name) => readFileSync(join(dir, name), 'utf8'))).toEqual([corrupt])
    warn.mockRestore()
  })

  it('enforces strict request-line, Content-Length, HEAD_LIMIT, and Upgrade header rules', async () => {
    await anywhere.addPhone(PHONE, 'iPhone')
    const phone = transport.call(PHONE)
    for (const bad of [
      `GET /a /b HTTP/1.1\r\nHost: localhost:${port}\r\n\r\n`,
      `get /hello HTTP/1.1\r\nHost: localhost:${port}\r\n\r\n`,
      `GET /hello HTTP/2.0\r\nHost: localhost:${port}\r\n\r\n`,
      `POST /echo HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 5abc\r\n\r\nhello`,
      `POST /echo HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 5\r\nContent-Length: 6\r\n\r\nhello`,
      `GET /hello HTTP/1.1\r\nHost: localhost:${port}\r\nX-Pad: ${'a'.repeat(33 * 1024)}\r\n\r\n`,
    ]) {
      const stream = phone.ask(bad)
      await stream.answer()
      expect(stream.state.reset).toBe(true)
    }
    expect(seen).toHaveLength(0)

    // Upgrade header without `Connection: upgrade` is NOT treated as an upgrade.
    const fakeUpgrade = await answerTo(phone.ask(get('/hello', { Upgrade: 'websocket', Connection: 'keep-alive' })))
    expect(fakeUpgrade.status).toBe(200)
    expect(seen[0].headers.connection).toBe('close')
  })

  it('destroys the loopback socket on truncated Content-Length and chunked POST bodies', async () => {
    await anywhere.addPhone(PHONE, 'iPhone')
    const phone = transport.call(PHONE)

    const truncatedCL = phone.ask(`POST /echo HTTP/1.1\r\nHost: localhost:${port}\r\nContent-Length: 100\r\n\r\nshort`, { finish: false })
    await vi.waitFor(() => expect(seen).toHaveLength(1))
    truncatedCL.finish()
    await truncatedCL.answer()
    expect(truncatedCL.state.reset).toBe(true)
    await vi.waitFor(() => expect(seen[0].aborted).toBe(true))

    const truncatedChunked = phone.ask(`POST /echo HTTP/1.1\r\nHost: localhost:${port}\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhel`, { finish: false })
    await vi.waitFor(() => expect(seen).toHaveLength(2))
    truncatedChunked.finish()
    await truncatedChunked.answer()
    expect(truncatedChunked.state.reset).toBe(true)
    await vi.waitFor(() => expect(seen[1].aborted).toBe(true))
  })

  it('caps stranger connections and per-connection streams, evicts oldest phone past MAX_PHONES, and keeps known pair failures from locking strangers out', async () => {
    await anywhere.addPhone(PHONE, 'First')
    // Known phone sending wrong codes does NOT trigger stranger lockout.
    const knownPhone = transport.call(PHONE)
    for (let i = 0; i < MAX_FAILURES + 2; i++) {
      expect((await answerTo(knownPhone.ask(pairWith('nonsense')))).status).toBe(403)
    }
    const { code } = await anywhere.newCode()
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(200)

    // Stranger connection cap closes excess strangers with 'busy'.
    const strangers = Array.from({ length: MAX_STRANGER_CONNECTIONS }, (_, i) => transport.call(hex(0x40 + i)))
    const overflow = transport.call(hex(0x99))
    expect(overflow.caller.closed).toBe('busy')
    for (const s of strangers) s.hangUp()

    // Per-connection stream cap resets excess concurrent streams.
    const streams = Array.from({ length: MAX_STREAMS_PER_CONNECTION }, () => knownPhone.ask(get('/never'), { finish: false }))
    await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(MAX_STREAMS_PER_CONNECTION))
    const extra = knownPhone.ask(get('/hello'))
    await extra.answer()
    expect(extra.state.reset).toBe(true)
    for (const s of streams) s.reset()

    // Adding phones past MAX_PHONES evicts the oldest phone and closes its active connection.
    for (let i = 0; i < MAX_PHONES; i++) {
      await anywhere.addPhone(hex(0x60 + i), `Phone ${i}`)
    }
    expect((await on()).phones).toHaveLength(MAX_PHONES)
    expect((await on()).phones.some((p) => p.id === PHONE)).toBe(false)
    expect(knownPhone.caller.closed).toBe('forgotten')
    expect(forgotten).toContain(PHONE)
  })

  it('handles stop() racing with lib.bind() and newCode() without leaking endpoints or throwing TypeError', async () => {
    let resolveBind!: () => void
    const slowBind = new Promise<void>((done) => (resolveBind = done))
    const racingLibrary: Library = {
      idOf: transport.library.idOf,
      async bind(options, serve) {
        await slowBind
        return transport.library.bind(options, serve)
      },
    }
    anywhere = make({ library: async () => racingLibrary })
    const turning = anywhere.turn(true)
    await sleep(5)
    const stopping = anywhere.stop()
    resolveBind()
    await Promise.all([turning, stopping])
    expect(transport.bound.every((b) => !b.open)).toBe(true)

    // stop() during newCode()'s await vouch() must not throw TypeError on cleared code.
    let releaseGate!: () => void
    const slowGate = new Promise<void>((done) => (releaseGate = done))
    anywhere = make({
      gate: () => 'https://gate.example',
      tell: async () => {
        await slowGate
        return new Response('{"ok":true}', { status: 200 })
      },
    })
    const codeReq = anywhere.newCode()
    await sleep(5)
    const stopReq = anywhere.stop()
    releaseGate()
    const [result] = await Promise.all([codeReq, stopReq])
    expect(result.code).toMatch(/^murmur:\/\/anywhere\//i)
  })

  it('strips Murmur-Anywhere in proxyHttp/proxyUpgrade, caps proxyHttp bodies, rejects OAuth WS upgrades, and serves /murmur/shell.json', async () => {
    const hermesServer = http.createServer((req, res) => {
      res.writeHead(403, { 'content-type': 'application/json', 'Murmur-Anywhere': 'unknown' })
      res.end('{"error":"unknown"}')
    })
    hermesServer.on('upgrade', (_req, socket) => {
      socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nMurmur-Anywhere: unknown\r\n\r\n')
      socket.end()
    })
    await new Promise<void>((done) => hermesServer.listen(0, '127.0.0.1', done))
    const hermesPort = (hermesServer.address() as net.AddressInfo).port
    const target: Hermes = {
      target: { id: 'hermes' },
      url: new URL(`http://127.0.0.1:${hermesPort}`),
      prefix: '',
      restAuth: async () => ({ headers: {}, credential: 'c' }),
      socketAuth: async () => ({ param: ['token', 't'] as [string, string], credential: 'c' }),
      reject: () => {},
    } as unknown as Hermes
    const proxy = createProxy(() => target, { maxBody: 1024 })
    const proxyServer = http.createServer((req, res) => void proxy.proxyHttp(req, res, new URL(req.url!, 'http://x')))
    proxyServer.on('upgrade', (req, socket: net.Socket, head) => void proxy.proxyUpgrade(req, socket, head, new URL(req.url!, 'http://x'), null))
    await new Promise<void>((done) => proxyServer.listen(0, '127.0.0.1', done))
    const proxyPort = (proxyServer.address() as net.AddressInfo).port

    const staticDir = mkdtempSync(join(tmpdir(), 'murmur-shell-'))
    const dataDir = mkdtempSync(join(tmpdir(), 'murmur-data-'))
    const manifest = { version: 'abc123def456', files: [{ path: '/index.html', sha256: 'a'.repeat(64) }] }
    writeFileSync(join(staticDir, 'murmur-shell.json'), JSON.stringify(manifest))
    writeFileSync(join(staticDir, 'index.html'), '<html></html>')
    const murmur = await startServer({
      port: 0,
      host: '127.0.0.1',
      dataDir,
      staticDir,
      env: { MURMUR_PASSWORD: 'secret' },
    })

    try {
      // proxyHttp strips Murmur-Anywhere
      const httpRes = await fetch(`http://127.0.0.1:${proxyPort}/hermes/api/test`)
      expect(httpRes.status).toBe(403)
      expect(httpRes.headers.get('murmur-anywhere')).toBeNull()

      // proxyHttp caps non-GET body size with 413
      const bigRes = await fetch(`http://127.0.0.1:${proxyPort}/hermes/api/upload`, { method: 'POST', body: 'x'.repeat(2048) })
      expect(bigRes.status).toBe(413)

      // proxyUpgrade strips Murmur-Anywhere from raw 101 response headers
      const rawUpgrade = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(proxyPort, '127.0.0.1', () => {
          sock.write(`GET /hermes/api/ws HTTP/1.1\r\nHost: 127.0.0.1:${proxyPort}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`)
        })
        let out = ''
        sock.on('data', (chunk) => (out += chunk.toString('latin1')))
        sock.on('end', () => resolve(out))
        sock.on('error', reject)
      })
      expect(rawUpgrade).toMatch(/^HTTP\/1\.1 101 /)
      expect(rawUpgrade.toLowerCase()).not.toContain('murmur-anywhere')

      // app.ts rejects WebSocket upgrade requests on OAuth callback paths
      const oauthUpgrade = await new Promise<string>((resolve, reject) => {
        const sock = net.connect(murmur.port, '127.0.0.1', () => {
          sock.write(
            `GET /hermes/api/mcp/oauth/callback/notion HTTP/1.1\r\nHost: 127.0.0.1:${murmur.port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n`,
          )
        })
        let out = ''
        sock.on('data', (chunk) => (out += chunk.toString('latin1')))
        sock.on('end', () => resolve(out))
        sock.on('error', reject)
      })
      expect(oauthUpgrade).toMatch(/^HTTP\/1\.1 404 /)

      // app.ts serves /murmur/shell.json with Content-Type: application/json and Cache-Control: no-cache even when signed out
      const shellRes = await fetch(`${murmur.url}/murmur/shell.json`)
      expect(shellRes.status).toBe(200)
      expect(shellRes.headers.get('content-type')).toBe('application/json')
      expect(shellRes.headers.get('cache-control')).toBe('no-cache')
      expect(await shellRes.json()).toEqual(manifest)

      // Only a navigation with a current sign-in may draw the saved screen while the app checks again.
      const page = await fetch(murmur.url)
      expect(page.headers.get('server-timing')).toBeNull()
      const login = await fetch(`${murmur.url}/murmur/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ password: 'secret' }),
      })
      const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
      const chat = await fetch(`${murmur.url}/chat/default/river`, { headers: { cookie } })
      expect(chat.headers.get('server-timing')).toBe('murmur-in')
      expect(chat.headers.get('cache-control')).toBe('private, no-cache')
    } finally {
      await murmur.close()
      useEnv(process.env)
      proxyServer.closeAllConnections()
      hermesServer.closeAllConnections()
      await Promise.all([new Promise((done) => proxyServer.close(done)), new Promise((done) => hermesServer.close(done))])
      rmSync(staticDir, { recursive: true, force: true })
      rmSync(dataDir, { recursive: true, force: true })
    }
  })

  it('quietly returns null from loadIroh when no native binary exists for this platform without logging npm bug warnings', async () => {
    const fakeDir = mkdtempSync(join(tmpdir(), 'murmur-iroh-missing-'))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      writeFileSync(
        join(fakeDir, 'index.js'),
        `const err = new Error('Cannot find native binding. npm has a bug related to optional dependencies.');
         const cause = Object.assign(new Error("Cannot find module './iroh.darwin-x64.node'"), { code: 'MODULE_NOT_FOUND' });
         err.cause = cause;
         throw err;`,
      )
      expect(await loadIroh(fakeDir)).toBeNull()
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
      rmSync(fakeDir, { recursive: true, force: true })
    }
  })
})

// ── The real thing ──────────────────────────────────────────────────────────
// Two endpoints on this machine, with no relay and no lookup: the phone is told
// where Murmur is listening. Skipped where the library isn't installed.

const real = await loadIroh()

describe('telling the gate who’s its own', () => {
  const GATE_AT = 'https://gate.example'
  let list: ReturnType<typeof createRegistry>
  let told: Vouch[]
  let up: boolean
  /** The gate's list itself, behind what the server sends. */
  const tell: typeof fetch = async (url, init) => {
    if (!up) throw new Error('out of reach')
    expect(String(url)).toBe(`${GATE_AT}/vouch`)
    const said = readVouch(JSON.parse(String(init!.body)))
    expect(said).not.toBeNull()
    told.push(said!)
    return new Response(null, { status: list.vouch(JSON.parse(String(init!.body)), '203.0.113.9') })
  }

  beforeEach(() => {
    list = createRegistry({ secret: 's'.repeat(32) })
    told = []
    up = true
    anywhere = make({ gate: () => GATE_AT, tell })
  })
  afterEach(() => list.stop())

  it('says nothing until it’s on, then vouches for itself before its relays are called', async () => {
    expect(told).toHaveLength(0)
    await api('PUT', '/murmur/anywhere', { on: true })
    expect(told).toHaveLength(1)
    // Signed by its own key: the id is the key's, whatever the library calls it.
    expect(told[0].id).toBe(idOf(Buffer.from(kept().key!, 'hex')))
    expect(told[0]).toMatchObject({ phones: [], claims: [] })
    expect(list.allowed(hashed(told[0].id))).toBe(true)
  })

  it('leaves a code’s scramble with the gate, which lets the phone that shows it in, once', async () => {
    const { body } = await api('POST', '/murmur/anywhere/code')
    const letters = middle(body!.code as string)
    const murmur = told.at(-1)!.id
    expect(told.at(-1)!.claims).toEqual([claimOf(proofOf(letters))])
    // The gate never saw the code, and what it holds isn't what the phone shows.
    expect(JSON.stringify(told)).not.toContain(letters)
    expect(told.at(-1)!.claims[0]).not.toBe(proofOf(letters))

    expect(list.allowed(hashed(STRANGER))).toBe(false)
    expect(list.claim({ murmur, phone: STRANGER, proof: proofOf(`${letters[0] === 'b' ? 'c' : 'b'}${letters.slice(1)}`) })).toBe(403)
    expect(list.claim({ murmur, phone: STRANGER, proof: proofOf(letters) })).toBe(200)
    expect(list.allowed(hashed(STRANGER))).toBe(true)
    expect(list.claim({ murmur, phone: OTHER, proof: proofOf(letters) })).toBe(403)
  })

  it('vouches for a phone the moment its code is taken, and stops when it’s removed', async () => {
    const { body } = await api('POST', '/murmur/anywhere/code')
    expect((await answerTo(transport.call(PHONE).ask(pairWith(middle(body!.code as string))))).status).toBe(200)
    await vi.waitFor(() => expect(told.at(-1)!.phones).toEqual([PHONE]))
    expect(list.allowed(hashed(PHONE))).toBe(true)

    await api('DELETE', `/murmur/anywhere/phones/${PHONE}`)
    await vi.waitFor(() => expect(told.at(-1)!.phones).toEqual([]))
    expect(list.allowed(hashed(PHONE))).toBe(false)
  })

  it('goes on as it was when the gate can’t be told, and tells it again shortly', async () => {
    vi.useFakeTimers()
    up = false
    await anywhere.turn(true)
    expect(await anywhere.status()).toMatchObject({ on: true })
    expect((await anywhere.newCode()).code).toBeTruthy()
    expect(told).toHaveLength(0)
    up = true
    await vi.advanceTimersByTimeAsync(61_000)
    expect(told).toHaveLength(1)
    // And again twice a day, so its word never lapses.
    await vi.advanceTimersByTimeAsync(12 * 60 * 60_000 + 1000)
    expect(told).toHaveLength(2)
  })

  it('tells nobody once it’s turned off', async () => {
    vi.useFakeTimers()
    await anywhere.turn(true)
    await anywhere.turn(false)
    const before = told.length
    await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
    expect(told).toHaveLength(before)
  })

  it('tells no gate where the relays aren’t Murmur’s own', async () => {
    await anywhere.stop()
    anywhere = make({ gate: () => null, tell })
    await api('POST', '/murmur/anywhere/code')
    expect(told).toHaveLength(0)
  })
})

describe.skipIf(!real)('with the library itself', () => {
  type Iroh = typeof import('@number0/iroh')
  let iroh: Iroh
  let phone: Awaited<ReturnType<ReturnType<Iroh['Endpoint']['builder']>['bind']>>
  let where: string[] = []
  const bytes = (text: string | Buffer) => Buffer.from(text)

  beforeAll(async () => {
    iroh = await import('@number0/iroh')
  })

  beforeEach(async () => {
    anywhere = make({
      // The library as it is, but found only by a caller that's told where.
      library: async () => ({
        ...real!,
        async bind(options, serve) {
          const endpoint = await real!.bind({ ...options, relays: [] }, serve)
          where = endpoint.addresses().map((address) => `127.0.0.1:${address.split(':').pop()}`)
          return endpoint
        },
      }),
    })
    const builder = iroh.Endpoint.builder()
    builder.applyMinimal()
    phone = await builder.bind()
  })

  afterEach(() => phone.close())

  const dial = async () => phone.connect(new iroh.EndpointAddr(iroh.EndpointId.fromString((await on()).id!), null, where), bytes('murmur/1'))
  type Dialed = Awaited<ReturnType<typeof dial>>
  const ask = async (connection: Dialed, request: string | Buffer) => {
    const stream = await connection.openBi()
    await stream.send.writeAll(bytes(request))
    await stream.send.finish()
    const { status, body } = parse(Buffer.from(await stream.recv.readToEnd(1_000_000)))
    return { status, text: body.toString('utf8') }
  }

  it('pairs a phone with a code, passes its requests on, keeps a socket open, and lets go when it’s forgotten', async () => {
    const { code } = await anywhere.newCode()
    const connection = await dial()
    const myId = Buffer.from(phone.id().toBytes()).toString('hex')

    expect(await ask(connection, pairWith(middle(code), 'Test iPhone'))).toEqual({ status: 200, text: JSON.stringify({ ok: true, port, address: `http://studio.local:${port}` }) })
    expect((await on()).phones).toMatchObject([{ id: myId, name: 'Test iPhone', here: true }])

    expect(await ask(connection, get('/hello', { 'X-Forwarded-Proto': 'https' }))).toEqual({ status: 200, text: 'hello' })
    expect(await ask(connection, get('/slow'))).toEqual({ status: 200, text: 'worth the wait' })
    expect(seen.map((s) => s.path)).toEqual(['/hello', '/slow'])
    expect(seen[0].headers['x-forwarded-proto']).toBeUndefined()
    // (Asked through Anywhere, of Anywhere: the API is an ordinary request like any other.)
    expect(JSON.parse((await ask(connection, get('/murmur/anywhere'))).text)).toMatchObject({ on: true, phones: [{ id: myId }] })

    const socket = await connection.openBi()
    const read = async () => Buffer.from(await socket.recv.read(65536)).toString()
    await socket.send.writeAll(bytes(get('/hermes/api/ws', { Upgrade: 'websocket', Connection: 'Upgrade' })))
    expect(await read()).toMatch(/^HTTP\/1\.1 101 /)
    await socket.send.writeAll(bytes('one'))
    expect(await read()).toBe('you said one')
    await sleep(150)
    await socket.send.writeAll(bytes('two'))
    expect(await read()).toBe('you said two')
    await socket.send.finish()
    expect(await read()).toBe('goodbye')
    expect(await read()).toBe('')
    expect(sockets[0]).toEqual({ said: 'onetwo', ended: true })

    anywhere.removePhone(myId)
    expect(await connection.closed()).toContain('forgotten')
  })

  it('refuses someone it doesn’t know, and tells them so before it hangs up', async () => {
    await anywhere.turn(true)
    const connection = await dial()
    expect(await ask(connection, get('/murmur/session'))).toEqual({ status: 403, text: '{"error":"unknown"}' })
    expect(await connection.closed()).toContain('refused')
    expect(seen).toHaveLength(0)

    const again = await dial()
    expect(await ask(again, pairWith('a'.repeat(69)))).toEqual({ status: 403, text: '{"error":"code"}' })
    expect(await again.closed()).toContain('refused')
    expect((await on()).phones).toEqual([])
  })

  it('has the id the gate works out from its key', async () => {
    const key = randomBytes(32)
    expect(idOf(key)).toBe(real!.idOf(key))
  })

  it('brings a megabyte each way through whole', async () => {
    const { code } = await anywhere.newCode()
    const connection = await dial()
    await ask(connection, pairWith(middle(code)))
    expect((await ask(connection, post('/echo', BIG))).text).toBe(createHash('sha256').update(BIG).digest('hex'))
    const stream = await connection.openBi()
    await stream.send.writeAll(bytes(get('/big')))
    await stream.send.finish()
    const { status, body } = parse(Buffer.from(await stream.recv.readToEnd(2_000_000)))
    expect(status).toBe(200)
    expect(body.equals(BIG)).toBe(true)
    // (A machine busy with other things takes its time over two megabytes of encryption.)
  }, 20_000)
})
