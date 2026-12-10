import http from 'node:http'
import type net from 'node:net'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { claimOf, idOf, proofOf, signVouch } from '../server/vouch.ts'
import { createDash } from './dash.ts'
import { createDoor } from './door.ts'
import { createRegistry } from './registry.ts'
import { createStats, FRESH_MS, KEEP_DAYS, readMetrics, RETIRE_DAYS } from './stats.ts'

const SECRET = 'a-secret-only-the-relays-know-0123456789'
const PHONE = 'a1'.repeat(32)
const LETTERS = 'ab'.repeat(34) + 'c'
const DAY = 24 * 60 * 60_000

let clock: number
const now = () => clock
const tick = (ms: number) => (clock += ms)
const murmur = () => {
  const key = randomBytes(32)
  return { id: idOf(key), vouch: (phones: string[] = [], claims: string[] = []) => signVouch(key, { at: clock, phones, claims }) }
}

/** What iroh-relay v1.6.0 shows on its metrics address, as iroh-metrics 1.0 writes it (trimmed). */
const SAMPLE = (sent: number, recv: number, accepts: number, disconnects: number, packets = { in: 830, dropped: 18 }) => `# HELP relayserver_bytes_sent Number of bytes sent.
# TYPE relayserver_bytes_sent counter
relayserver_bytes_sent_total ${sent}
# HELP relayserver_bytes_recv Number of bytes received.
# TYPE relayserver_bytes_recv counter
relayserver_bytes_recv_total ${recv}
# HELP relayserver_send_packets_sent Number of 'send' packets relayed.
# TYPE relayserver_send_packets_sent counter
relayserver_send_packets_sent_total 812
# HELP relayserver_send_packets_recv Number of 'send' packets received.
# TYPE relayserver_send_packets_recv counter
relayserver_send_packets_recv_total ${packets.in}
# HELP relayserver_send_packets_dropped Number of 'send' packets dropped.
# TYPE relayserver_send_packets_dropped counter
relayserver_send_packets_dropped_total ${packets.dropped}
# HELP relayserver_got_ping Number of times the server has received a Ping from a client.
# TYPE relayserver_got_ping counter
relayserver_got_ping_total 145
# HELP relayserver_bytes_rx_ratelimited_total .
# TYPE relayserver_bytes_rx_ratelimited_total counter
relayserver_bytes_rx_ratelimited_total 4096
# HELP relayserver_conns_rx_ratelimited_total .
# TYPE relayserver_conns_rx_ratelimited_total counter
relayserver_conns_rx_ratelimited_total 1
# HELP relayserver_accepts .
# TYPE relayserver_accepts counter
relayserver_accepts_total ${accepts}
# HELP relayserver_disconnects Number of clients that have then disconnected.
# TYPE relayserver_disconnects counter
relayserver_disconnects_total ${disconnects}
# HELP relayserver_unique_client_keys .
# TYPE relayserver_unique_client_keys counter
relayserver_unique_client_keys_total 9
# EOF
`

// 2027-03-04, a little after noon UTC.
beforeEach(() => (clock = Date.UTC(2027, 2, 4, 12, 30)))

describe('the relay’s numbers', () => {
  it('are read off its metrics page by their real names, and nothing else', () => {
    expect(readMetrics(SAMPLE(5000, 4000, 12, 5))).toEqual({ bytesOut: 5000, bytesIn: 4000, accepts: 12, disconnects: 5, uniqueClients: 9, rateLimitedBytes: 4096, rateLimitedConns: 1, packetsIn: 830, packetsOut: 812, packetsDropped: 18 })
    expect(readMetrics('nonsense\nrelayserver_accepts_total NaN\n')).toEqual({})
  })
})

describe('the day’s numbers', () => {
  let stats: ReturnType<typeof createStats>
  beforeEach(() => (stats = createStats({ now })))
  afterEach(() => stats.stop())
  const today = () => stats.snapshot().days.at(-1)!

  it('count from the first report, and turn a relay’s running totals into what happened today', () => {
    expect(stats.report({ relay: 'fra', at: clock, connected: 7, counters: { bytesOut: 1000, accepts: 10 } })).toBe(true)
    // The first word is only where it starts: what came before today isn't today's.
    expect(today().perRelay.fra).toMatchObject({ bytesOut: 0, accepts: 0, peakConnected: 7 })
    tick(60_000)
    stats.report({ relay: 'fra', at: clock, connected: 4, counters: { bytesOut: 1500, accepts: 13 }, admitted: 3, turnedAway: 1 })
    expect(today().perRelay.fra).toMatchObject({ bytesOut: 500, accepts: 3, peakConnected: 7, admitted: 3, turnedAway: 1 })
    expect(stats.snapshot().relays).toEqual({ fra: { at: clock, connected: 4 } })
  })

  it('take a counter lower than before as the relay having restarted, and count from zero', () => {
    stats.report({ relay: 'fra', at: clock, counters: { bytesOut: 10_000 } })
    tick(60_000)
    stats.report({ relay: 'fra', at: clock, counters: { bytesOut: 300 } })
    expect(today().perRelay.fra.bytesOut).toBe(300)
    tick(60_000)
    stats.report({ relay: 'fra', at: clock, counters: { bytesOut: 800 } })
    expect(today().perRelay.fra.bytesOut).toBe(800)
  })

  it('start a new day at midnight UTC, carrying on from where the old one stopped', () => {
    stats.report({ relay: 'fra', at: clock, connected: 9, counters: { bytesOut: 100 } })
    stats.counted('newMurmurs')
    clock = Date.UTC(2027, 2, 4, 23, 59, 30)
    stats.report({ relay: 'fra', at: clock, connected: 2, counters: { bytesOut: 200 } })
    clock = Date.UTC(2027, 2, 5, 0, 0, 30)
    stats.report({ relay: 'fra', at: clock, connected: 3, counters: { bytesOut: 250 } })
    const [yesterday, day] = stats.snapshot().days
    expect(yesterday).toMatchObject({ day: '2027-03-04', newMurmurs: 1, perRelay: { fra: { bytesOut: 100, peakConnected: 9 } } })
    expect(day).toMatchObject({ day: '2027-03-05', newMurmurs: 0, perRelay: { fra: { bytesOut: 50, peakConnected: 3 } } })
  })

  it('add up the most connected at once across relays, from what each said lately', () => {
    stats.report({ relay: 'fra', at: clock, connected: 5 })
    expect(today().peakConnected).toBe(5)
    tick(20_000)
    stats.report({ relay: 'nyc', at: clock, connected: 3 })
    tick(20_000)
    stats.report({ relay: 'sgp', at: clock, connected: 4 })
    // Each relay's own peak, and all of them at once: not the sum of their peaks.
    expect(today().peakConnected).toBe(12)
    tick(20_000)
    stats.report({ relay: 'fra', at: clock, connected: 1 })
    expect(today().peakConnected).toBe(12)
    tick(20_000)
    stats.report({ relay: 'nyc', at: clock, connected: 9 })
    expect(today().peakConnected).toBe(14)
    // A relay not heard from lately doesn't count, and one that can't say how many doesn't either.
    tick(FRESH_MS + 1)
    stats.report({ relay: 'sgp', at: clock, connected: 20 })
    stats.report({ relay: 'fra', at: clock })
    expect(today().peakConnected).toBe(20)
    expect(today().perRelay).toMatchObject({ fra: { peakConnected: 5 }, nyc: { peakConnected: 9 }, sgp: { peakConnected: 20 } })
  })

  it('start the peak at midnight with the day, from what each relay says then', () => {
    clock = Date.UTC(2027, 2, 4, 23, 59, 30)
    stats.report({ relay: 'fra', at: clock, connected: 30 })
    clock = Date.UTC(2027, 2, 5, 0, 0, 10)
    stats.report({ relay: 'fra', at: clock, connected: 6 })
    const [yesterday, day] = stats.snapshot().days
    expect(yesterday.peakConnected).toBe(30)
    expect(day.peakConnected).toBe(6)
  })

  it('count packets not passed on only from when a relay first says so', () => {
    stats.report({ relay: 'fra', at: clock, counters: { bytesOut: 10 } })
    expect(today().perRelay.fra.packetsDropped).toBeUndefined()
    tick(60_000)
    stats.report({ relay: 'fra', at: clock, counters: { bytesOut: 20, packetsIn: 100, packetsOut: 95, packetsDropped: 5 } })
    expect(today().perRelay.fra).toMatchObject({ packetsIn: 0, packetsOut: 0, packetsDropped: 0 })
    tick(60_000)
    stats.report({ relay: 'fra', at: clock, counters: { bytesOut: 30, packetsIn: 300, packetsOut: 285, packetsDropped: 15 } })
    expect(today().perRelay.fra).toMatchObject({ bytesOut: 20, packetsIn: 200, packetsOut: 190, packetsDropped: 10 })
  })

  it('let the oldest days go', () => {
    for (let i = 0; i < KEEP_DAYS + 20; i++) {
      stats.counted('claims')
      tick(DAY)
    }
    const days = stats.snapshot().days
    expect(days.length).toBe(KEEP_DAYS)
    expect(days.at(-1)!.day).toBe(new Date(clock).toISOString().slice(0, 10))
  })

  it('turn away what isn’t a report', () => {
    for (const junk of [null, {}, { relay: 'FRA', at: 1 }, { relay: 'fra' }, { relay: '../x', at: 1 }, { relay: 'x'.repeat(40), at: 1 }]) expect(stats.report(junk)).toBe(false)
    expect(stats.report({ relay: 'fra', at: clock, counters: { bytesOut: -5, accepts: 'many' }, connected: 1.5 })).toBe(true)
    expect(today().perRelay.fra).toMatchObject({ bytesOut: 0, accepts: 0, peakConnected: 0 })
    for (let i = 0; i < 15; i++) stats.report({ relay: `r${i}`, at: clock })
    expect(stats.report({ relay: 'one-too-many', at: clock })).toBe(false)
  })

  it('prunes retired relays after 14 days and prevents duplicate day rows when the clock steps backward', () => {
    stats.report({ relay: 'old', at: clock, connected: 2 })
    // Advance to the next day, then step clock backward across UTC midnight.
    clock = Date.UTC(2027, 2, 5, 0, 5)
    stats.counted('claims')
    clock = Date.UTC(2027, 2, 4, 23, 55)
    stats.counted('claims')
    const days = stats.snapshot().days
    expect(days.map((d) => d.day)).toEqual(['2027-03-04', '2027-03-05'])
    expect(days[0].claims).toBe(1)
    expect(days[1].claims).toBe(1)

    // Advance past RETIRE_DAYS without hearing from 'old': it is pruned from relays.
    tick((RETIRE_DAYS + 1) * DAY)
    expect(stats.snapshot().relays).toEqual({})
  })
})

describe('a file kept before the newer numbers', () => {
  it('loads as it was, and today carries on with them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-stats-'))
    const file = join(dir, 'stats.json')
    const relay = { bytesIn: 900, bytesOut: 1000, accepts: 4, disconnects: 2, uniqueClients: 4, rateLimitedBytes: 0, rateLimitedConns: 0, peakConnected: 3, admitted: 4, turnedAway: 1 }
    const old = {
      days: [
        { day: '2027-03-03', murmurs: 2, withDevices: 1, devices: 2, newMurmurs: 1, claims: 1, refusedClaims: 0, perRelay: { fra: relay } },
        { day: '2027-03-04', murmurs: 2, withDevices: 1, devices: 2, newMurmurs: 0, claims: 0, refusedClaims: 0, perRelay: { fra: { ...relay, bytesOut: 400 } } },
        'not a day',
      ],
      last: { fra: { at: clock - 30_000, connected: 2, counters: { bytesOut: 5000, accepts: 9 } } },
    }
    writeFileSync(file, JSON.stringify(old))
    const stats = createStats({ now, file })
    try {
      const [before, today] = stats.snapshot().days
      expect(stats.snapshot().days).toHaveLength(2)
      expect(before).toEqual(old.days[0])
      expect(before.peakConnected).toBeUndefined()
      expect(today.perRelay.fra.packetsDropped).toBeUndefined()
      stats.report({ relay: 'fra', at: clock, connected: 4, counters: { bytesOut: 5100, packetsIn: 50, packetsDropped: 1 } })
      expect(stats.snapshot().days.at(-1)).toMatchObject({ day: '2027-03-04', peakConnected: 4, perRelay: { fra: { bytesOut: 500, peakConnected: 4, packetsIn: 0, packetsDropped: 0 } } })
    } finally {
      stats.stop()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('or starts afresh when it isn’t one', () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-stats-'))
    const file = join(dir, 'stats.json')
    try {
      for (const text of ['{', 'null', '[]', '{"days":"x","last":[]}']) {
        writeFileSync(file, text)
        const stats = createStats({ now, file })
        expect(stats.snapshot()).toMatchObject({ days: [{ day: '2027-03-04' }], relays: {} })
        stats.stop()
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('the list counting', () => {
  let stats: ReturnType<typeof createStats>
  let list: ReturnType<typeof createRegistry>
  beforeEach(() => {
    stats = createStats({ now })
    list = createRegistry({ secret: SECRET, now, stats })
  })
  afterEach(() => {
    list.stop()
    stats.stop()
  })

  it('new Murmurs, devices, and codes used and turned away', () => {
    const [a, b] = [murmur(), murmur()]
    list.vouch(a.vouch([PHONE], [claimOf(proofOf(LETTERS))]), '203.0.113.9')
    list.vouch(b.vouch(), '203.0.113.9')
    tick(1000)
    list.vouch(a.vouch([PHONE], [claimOf(proofOf(LETTERS))]), '203.0.113.9')
    list.claim({ murmur: a.id, phone: 'c3'.repeat(32), proof: proofOf(LETTERS) })
    list.claim({ murmur: a.id, phone: 'c3'.repeat(32), proof: proofOf(LETTERS) })
    expect(stats.snapshot().days.at(-1)).toMatchObject({ murmurs: 2, withDevices: 1, devices: 1, newMurmurs: 2, claims: 1, refusedClaims: 1 })
  })

  it('keeps it in a file only it can read, with no id in it, scrambled or not', () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-stats-'))
    const file = join(dir, 'stats.json')
    try {
      list.stop()
      stats.stop()
      stats = createStats({ now, file })
      list = createRegistry({ secret: SECRET, now, stats })
      const m = murmur()
      list.vouch(m.vouch([PHONE]), '203.0.113.9')
      stats.report({ relay: 'fra', at: clock, connected: 2, counters: { bytesOut: 10 } })
      stats.stop()
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
      const text = readFileSync(file, 'utf8')
      expect(text).not.toMatch(/[0-9a-f]{64}/i)
      expect(text).not.toContain('203.0.113.9')
      stats = createStats({ now, file })
      expect(stats.snapshot().days.at(-1)).toMatchObject({ newMurmurs: 1, devices: 1 })
      stats.report({ relay: 'fra', at: clock, counters: { bytesOut: 25 } })
      // Where the relay's counter stood is kept too, so a restart of the list loses nothing.
      expect(stats.snapshot().days.at(-1)!.perRelay.fra.bytesOut).toBe(15)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('over HTTP', () => {
  let stats: ReturnType<typeof createStats>
  let list: ReturnType<typeof createRegistry>
  let servers: http.Server[]
  const listen = async (handle: http.RequestListener) => {
    const server = http.createServer(handle)
    servers.push(server)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
  }

  beforeEach(() => {
    servers = []
    stats = createStats({ now })
    list = createRegistry({ secret: SECRET, now, stats })
  })
  afterEach(async () => {
    list.stop()
    stats.stop()
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  })

  it('takes a report only from a door with the secret', async () => {
    const origin = await listen((req, res) => void list.handle(req, res, '203.0.113.9'))
    const report = (secret?: string) => fetch(`${origin}/report`, { method: 'POST', headers: secret ? { Authorization: `Bearer ${secret}` } : {}, body: JSON.stringify({ relay: 'fra', at: clock, connected: 3 }) })
    expect((await report()).status).toBe(403)
    expect((await report(`${SECRET}x`)).status).toBe(403)
    expect(stats.snapshot().relays).toEqual({})
    expect((await report(SECRET)).status).toBe(200)
    expect(stats.snapshot().relays.fra.connected).toBe(3)
  })

  it('shows the page and the numbers on the dashboard’s listener, and neither on the public one', async () => {
    const origin = await listen((req, res) => void list.handle(req, res, '203.0.113.9'))
    const dash = await listen(createDash(stats))
    const page = await fetch(`${dash}/`)
    expect(page.status).toBe(200)
    expect(page.headers.get('content-type')).toContain('text/html')
    expect(page.headers.get('x-frame-options')).toBe('DENY')
    expect(page.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const html = await page.text()
    expect(html).toContain('Murmur’s relays')
    for (const id of ['c-people', 'c-new', 'c-bytes', 'c-each', 'c-peak', 'c-door', 'c-drop']) expect(html).toContain(`id="${id}"`)
    // Everything is in the page: nothing is fetched from anywhere else.
    expect(html).not.toMatch(/(src|href)="(https?:)?\/\//)
    const numbers = await fetch(`${dash}/stats.json`)
    expect(numbers.status).toBe(200)
    expect(numbers.headers.get('x-frame-options')).toBe('DENY')
    expect(numbers.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    expect(((await numbers.json()) as { days: unknown[] }).days).toHaveLength(1)
    expect((await fetch(`${origin}/stats.json`)).status).toBe(404)
    expect(await (await fetch(`${origin}/`)).text()).not.toContain('<html')
    expect((await fetch(`${dash}/report`, { method: 'POST' })).status).toBe(404)

    // DNS-rebinding guard: rejects non-local Host headers on the dashboard listener.
    const dashPort = new URL(dash).port
    const rebind = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: Number(dashPort), path: '/stats.json', headers: { Host: 'evil.example' } }, (res) => {
        res.resume()
        resolve(res.statusCode ?? 0)
      })
      req.on('error', reject)
      req.end()
    })
    expect(rebind).toBe(403)
  })

  it('hears from a door once a minute: its relay’s numbers and its own answers', async () => {
    const origin = await listen((req, res) => void list.handle(req, res, '203.0.113.9'))
    let sample = SAMPLE(1000, 900, 10, 4)
    const relay = await listen((_req, res) => void res.end(sample))
    const door = createDoor({ registry: origin, secret: SECRET, now, relay: 'fra', metrics: `${relay}/metrics` })
    const doorway = await listen((req, res) => void door.handle(req, res))
    try {
      await fetch(doorway, { method: 'POST', headers: { 'X-Iroh-Endpoint-Id': PHONE } })
      await door.report()
      sample = SAMPLE(3500, 1900, 12, 4)
      tick(60_000)
      await door.report()
      expect(stats.snapshot().days.at(-1)!.perRelay.fra).toMatchObject({ bytesOut: 2500, bytesIn: 1000, accepts: 2, peakConnected: 8, turnedAway: 1, admitted: 0, packetsIn: 0, packetsDropped: 0 })
      expect(stats.snapshot().days.at(-1)!.peakConnected).toBe(8)
    } finally {
      door.stop()
    }
  })

  it('keeps a door’s answers for the next minute when the list can’t be told, and never holds up the relay', async () => {
    const origin = await listen((req, res) => void list.handle(req, res, '203.0.113.9'))
    let reachable = false
    const ask: typeof fetch = async (url, init) => {
      if (!reachable && String(url).endsWith('/report')) throw new Error('out of reach')
      return fetch(url, init)
    }
    // No metrics address that answers: the door's own answers still go.
    const door = createDoor({ registry: origin, secret: SECRET, now, ask, relay: 'fra', metrics: 'http://127.0.0.1:9/metrics' })
    try {
      expect(await door.allowed(PHONE)).toBe(false)
      const doorway = await listen((req, res) => void door.handle(req, res))
      await fetch(doorway, { method: 'POST', headers: { 'X-Iroh-Endpoint-Id': PHONE } })
      await door.report()
      expect(stats.snapshot().relays).toEqual({})
      reachable = true
      await fetch(doorway, { method: 'POST', headers: { 'X-Iroh-Endpoint-Id': PHONE } })
      await door.report()
      expect(stats.snapshot().days.at(-1)!.perRelay.fra).toMatchObject({ turnedAway: 2, peakConnected: 0 })
      await door.report()
      expect(stats.snapshot().days.at(-1)!.perRelay.fra.turnedAway).toBe(2)
    } finally {
      door.stop()
    }
  })

  it('does not double-count door answers when a /report request times out after the list applied it', async () => {
    const origin = await listen((req, res) => void list.handle(req, res, '203.0.113.9'))
    let dropOnce = true
    const ask: typeof fetch = async (url, init) => {
      const res = await fetch(url, init)
      if (dropOnce && String(url).endsWith('/report')) {
        dropOnce = false
        await res.body?.cancel()
        throw new Error('timed out after server applied report')
      }
      return res
    }
    const door = createDoor({ registry: origin, secret: SECRET, now, ask, relay: 'fra' })
    const doorway = await listen((req, res) => void door.handle(req, res))
    try {
      await fetch(doorway, { method: 'POST', headers: { 'X-Iroh-Endpoint-Id': PHONE } })
      await door.report()
      // Server already recorded 1, even though the door saw a timeout.
      expect(stats.snapshot().days.at(-1)!.perRelay.fra.turnedAway).toBe(1)
      // Another knock arrives, and the door retries the timed-out batch + sends the new count.
      await fetch(doorway, { method: 'POST', headers: { 'X-Iroh-Endpoint-Id': PHONE } })
      await door.report()
      expect(stats.snapshot().days.at(-1)!.perRelay.fra.turnedAway).toBe(2)
    } finally {
      door.stop()
    }
  })
})
