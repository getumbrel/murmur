import http from 'node:http'
import type net from 'node:net'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CODE_MS,
  MAX_FAILURES,
  OffError,
  PAIR_PATH,
  PAIR_PATIENCE_MS,
  UnavailableError,
  WINDOW_MS,
  codeMatches,
  createAnywhere,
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
import { useEnv } from './config.ts'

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
  const bound: { options: Parameters<Library['bind']>[0]; serve: (connection: Connection) => void; open: boolean; hangUps: (() => void)[] }[] = []
  const library: Library = {
    idOf: (key) => createHash('sha256').update(key).digest('hex'),
    async bind(options, serve) {
      const endpoint = { options, serve, open: true, hangUps: [] as (() => void)[] }
      bound.push(endpoint)
      return {
        relay: () => 'https://relay.example/',
        ready: async () => {},
        addresses: () => [],
        async close() {
          endpoint.open = false
          for (const hangUp of endpoint.hangUps) hangUp()
        },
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
    if (path === '/never') return
    if (path === '/drop') return void res.socket!.resetAndDestroy()
    if (path === '/silent') return void res.socket!.destroy()
    if (path === '/echo') {
      const chunks: Buffer[] = []
      for await (const chunk of req) chunks.push(chunk as Buffer)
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
const make = (deps: Partial<Deps> = {}) => createAnywhere({ library: async () => transport.library, file: () => file, port, host: '127.0.0.1', ...deps })

beforeEach(() => {
  file = join(dir, `anywhere-${++files}.json`)
  seen = []
  sockets = []
  transport = standIn()
  anywhere = make()
})

afterEach(async () => {
  vi.useRealTimers()
  await anywhere.stop()
})

const on = async () => (await anywhere.status()) as Extract<Status, { available: true }>
const kept = () => JSON.parse(readFileSync(file, 'utf8')) as { key?: string; on?: boolean; phones?: { id: string; name: string }[] }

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
const middle = (code: string) => code.slice('murmur://anywhere/'.length).split('?')[0]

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
  it('is the server’s id and a secret, in lowercase base32 with no padding', () => {
    // One version byte (1), then 42 bytes, is 344 bits: 69 letters.
    expect(writeCode(hex(0), Buffer.alloc(10))).toBe(`murmur://anywhere/ae${'a'.repeat(67)}`)
    expect(writeCode(hex(0xff), Buffer.alloc(10, 0xff))).toBe(`murmur://anywhere/ah${'7'.repeat(66)}6`)
    // RFC 4648's own example ("fooba" is mzxw6ytb), sat on a five-byte boundary in the secret.
    const code = writeCode(hex(0), Buffer.concat([Buffer.alloc(2), Buffer.from('fooba'), Buffer.alloc(3)]))
    expect(middle(code).slice(56, 64)).toBe('mzxw6ytb')
  })

  it('says where to start looking, when there’s a relay', () => {
    const code = writeCode(PHONE, Buffer.alloc(10, 7), 'https://relay.example/a b')
    expect(code).toMatch(/^murmur:\/\/anywhere\/[a-z2-7]{69}\?r=https%3A%2F%2Frelay\.example%2Fa%20b$/)
    expect(writeCode(PHONE, Buffer.alloc(10, 7), null)).not.toContain('?')
  })

  it('reads back from the whole of it, or only its middle', () => {
    const secret = randomBytes(10)
    const code = writeCode(PHONE, secret, 'https://relay.example/')
    for (const given of [code, middle(code), ` ${middle(code).toUpperCase()}\n`]) {
      const read = readCode(given)
      expect(read?.id).toBe(PHONE)
      expect(read?.secret.equals(secret)).toBe(true)
    }
  })

  it('isn’t one when it’s anything else', () => {
    const good = middle(writeCode(PHONE, Buffer.alloc(10, 7)))
    for (const junk of ['', 'hello', good.slice(1), `${good}a`, good.replace(/^a/, 'b'), good.replace(/.$/, '1'), 'x'.repeat(600), 7, null, undefined, {}]) {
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
    expect(good).toMatchObject({ status: 200, text: JSON.stringify({ ok: true, port }) })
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
    expect(paired).toMatchObject({ status: 200, text: JSON.stringify({ ok: true, port }) })
    expect(paired.head).toContain('content-type: application/json')
    expect((await on()).phones).toMatchObject([{ id: STRANGER, name: 'Craig’s iPhone', here: true }])
    expect((await on()).phones[0].seen).not.toBeNull()
    expect(await answerTo(phone.ask(get('/hello')))).toMatchObject({ status: 200, text: 'hello' })
    expect(seen.map((s) => s.path)).toEqual(['/hello'])
    expect(phone.caller.closed).toBeNull()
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
    // Not so much as read: even the right code waits.
    const shut = transport.call(STRANGER)
    expect(shut.caller.closed).toBe('busy')
    expect((await answerTo(transport.call(PHONE).ask(get('/hello')))).status).toBe(200)

    vi.setSystemTime(Date.now() + WINDOW_MS - 1)
    expect(transport.call(STRANGER).caller.closed).toBe('busy')
    vi.setSystemTime(Date.now() + 1)
    expect((await answerTo(transport.call(STRANGER).ask(pairWith(middle(code))))).status).toBe(200)
  })

  it('doesn’t shut the door over a few wrong codes spread out', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    for (let i = 0; i < MAX_FAILURES * 2; i++) {
      await answerTo(transport.call(hex(0xd0 + i)).ask(pairWith('nonsense')))
      vi.setSystemTime(Date.now() + WINDOW_MS / (MAX_FAILURES - 1))
    }
    expect(transport.call(STRANGER).caller.closed).toBeNull()
  })
})

// ── HTTP ────────────────────────────────────────────────────────────────────

describe('the API for Settings, and for a phone at home', () => {
  const api = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    })
    return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null }
  }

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

  it('makes a phone known, which turns it on the first time, and renames one that is', async () => {
    const added = await api('POST', '/murmur/anywhere/phones', { id: PHONE.toUpperCase(), name: 'Craig’s iPhone' })
    expect(added).toMatchObject({ status: 200, body: { on: true, phones: [{ id: PHONE, name: 'Craig’s iPhone', seen: null, here: false }] } })
    const renamed = await api('POST', '/murmur/anywhere/phones', { id: PHONE, name: 'Pocket' })
    expect(renamed.body?.phones).toMatchObject([{ id: PHONE, name: 'Pocket' }])
    for (const bad of [{}, { id: 'abc' }, { id: `${PHONE}0` }, { id: 7 }]) expect((await api('POST', '/murmur/anywhere/phones', bad)).status).toBe(400)
  })

  it('answers 409 "off" to a phone or a code once it’s been turned off by hand', async () => {
    await api('PUT', '/murmur/anywhere', { on: true })
    await api('PUT', '/murmur/anywhere', { on: false })
    expect(await api('POST', '/murmur/anywhere/phones', { id: PHONE, name: 'x' })).toEqual({ status: 409, body: { error: 'off' } })
    expect(await api('POST', '/murmur/anywhere/code')).toEqual({ status: 409, body: { error: 'off' } })
    expect((await api('GET', '/murmur/anywhere')).body).toMatchObject({ on: false, phones: [] })
  })

  it('forgets a phone', async () => {
    await api('POST', '/murmur/anywhere/phones', { id: PHONE, name: 'Craig’s iPhone' })
    const phone = transport.call(PHONE)
    expect(await api('DELETE', `/murmur/anywhere/phones/${PHONE}`)).toMatchObject({ status: 200, body: { on: true, phones: [] } })
    expect(phone.caller.closed).toBe('forgotten')
    // One that isn't there is as gone as it was asked to be.
    expect((await api('DELETE', `/murmur/anywhere/phones/${OTHER}`)).status).toBe(200)
    expect((await api('DELETE', '/murmur/anywhere/phones/nope')).status).toBe(400)
  })

  it('marks a phone that added itself until it’s been said, once for every device', async () => {
    const added = await api('POST', '/murmur/anywhere/phones', { id: PHONE, name: 'Craig’s iPhone' })
    expect((added.body!.phones as { told?: boolean }[])[0].told).toBe(false)
    // Adding itself again (the app does, daily) doesn't make it news again, nor does it stop being news.
    await api('POST', '/murmur/anywhere/phones', { id: PHONE, name: 'Craig’s iPhone' })
    expect(((await api('GET', '/murmur/anywhere')).body!.phones as { told?: boolean }[])[0].told).toBe(false)

    const told = await api('POST', `/murmur/anywhere/phones/${PHONE}/told`)
    expect(told.status).toBe(200)
    expect((told.body!.phones as { told?: boolean }[])[0].told).toBe(true)
    await api('POST', '/murmur/anywhere/phones', { id: PHONE, name: 'Craig’s iPhone' })
    expect(((await api('GET', '/murmur/anywhere')).body!.phones as { told?: boolean }[])[0].told).toBe(true)

    // One that isn't there has nothing to say, and something that isn't an id isn't asked about.
    expect((await api('POST', `/murmur/anywhere/phones/${OTHER}/told`)).status).toBe(200)
    expect((await api('POST', '/murmur/anywhere/phones/nope/told')).status).toBe(400)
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
      ['POST', '/murmur/anywhere/phones', { id: PHONE, name: 'x' }],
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
  it('says it isn’t available, with or without the library, and carries on', async () => {
    useEnv({ DATA_DIR: dir })
    const own = http.createServer(async (req, res) => {
      if (!(await handleAnywhere(req, res, new URL(req.url!, 'http://x').pathname))) res.writeHead(404).end()
    })
    await new Promise<void>((ready) => own.listen(0, '127.0.0.1', ready))
    const at = `http://127.0.0.1:${(own.address() as net.AddressInfo).port}/murmur/anywhere`
    try {
      // Before the listener has said it's up, and after, in an app.
      expect(await (await fetch(at)).json()).toEqual({ available: false })
      startAnywhere({ port: 1, embedded: true })
      expect(await (await fetch(at)).json()).toEqual({ available: false })
      const turned = await fetch(at, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{"on":true}' })
      expect([turned.status, await turned.json()]).toEqual([409, { error: 'unavailable' }])
    } finally {
      stopAnywhere()
      useEnv(process.env)
      await new Promise((done) => own.close(done))
    }
  })
})

// ── The real thing ──────────────────────────────────────────────────────────
// Two endpoints on this machine, with no relay and no lookup: the phone is told
// where Murmur is listening. Skipped where the library isn't installed.

const real = await loadIroh()

describe.skipIf(!real)('with the library itself', () => {
  type Iroh = typeof import('@number0/iroh')
  let iroh: Iroh
  let phone: Awaited<ReturnType<ReturnType<Iroh['Endpoint']['builder']>['bind']>>
  let where: string[] = []
  const bytes = (text: string | Buffer) => Array.from(Buffer.from(text))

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

    expect(await ask(connection, pairWith(middle(code), 'Test iPhone'))).toEqual({ status: 200, text: JSON.stringify({ ok: true, port }) })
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
  })
})
