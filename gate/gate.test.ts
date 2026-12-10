import http from 'node:http'
import type net from 'node:net'
import { randomBytes } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { claimOf, hashed, idOf, MAX_PHONES, proofOf, readVouch, signVouch, SKEW_MS } from '../server/vouch.ts'
import { COOLDOWN_MS, createDoor, FRESH_MS, NO_MS, STALE_MS } from './door.ts'
import { CLAIM_MS, createRegistry, GUEST_MS, normalizeAddress, VOUCH_MS } from './registry.ts'

const SECRET = 'a-secret-only-the-relays-know-0123456789'
const hex = (byte: number) => byte.toString(16).padStart(2, '0').repeat(32)
const PHONE = hex(0xa1)
const OTHER = hex(0xb2)
const LETTERS = 'ab'.repeat(34) + 'c'

let clock: number
const now = () => clock
const tick = (ms: number) => (clock += ms)
const murmur = () => {
  const key = randomBytes(32)
  return { key, id: idOf(key), vouch: (phones: string[] = [], claims: string[] = [], at = clock) => signVouch(key, { at, phones, claims }) }
}

beforeEach(() => (clock = 1_800_000_000_000))

describe('a vouch', () => {
  it('is read back as it was said, when it’s signed by the id it names', () => {
    const m = murmur()
    expect(readVouch(m.vouch([PHONE], [claimOf(proofOf(LETTERS))]), clock)).toEqual({ v: 1, id: m.id, at: clock, phones: [PHONE], claims: [claimOf(proofOf(LETTERS))] })
  })

  it('is nothing when a word of it was changed, or someone else signed it', () => {
    const [m, other] = [murmur(), murmur()]
    const signed = m.vouch([PHONE])
    expect(readVouch({ ...signed, body: signed.body.replace(PHONE, OTHER) }, clock)).toBeNull()
    expect(readVouch({ ...signed, body: signed.body.replace(m.id, other.id) }, clock)).toBeNull()
    expect(readVouch({ body: signed.body, sig: other.vouch([PHONE]).sig }, clock)).toBeNull()
    expect(readVouch({ body: signed.body, sig: '' }, clock)).toBeNull()
  })

  it('is nothing out of its time, out of shape, or too long', () => {
    const m = murmur()
    expect(readVouch(m.vouch([], [], clock - SKEW_MS - 1), clock)).toBeNull()
    expect(readVouch(m.vouch([], [], clock + SKEW_MS + 1), clock)).toBeNull()
    expect(readVouch(m.vouch(['nope']), clock)).toBeNull()
    expect(readVouch(m.vouch([], ['nope']), clock)).toBeNull()
    expect(readVouch(m.vouch(Array.from({ length: MAX_PHONES + 1 }, (_, i) => hex(i))), clock)).toBeNull()
    for (const junk of [null, 'text', {}, { body: 7, sig: 7 }, { body: '{', sig: 'x' }, { body: 'x'.repeat(9000), sig: 'x' }]) expect(readVouch(junk, clock)).toBeNull()
  })

  it('scrambles a code as the apps do', () => {
    // The same code and answer the iPhone's and Android's tests pin (AnywhereTests.swift, AnywhereTest.kt).
    expect(proofOf('ahb4hq6dypb4hq6dypb4hq6dypb4hq6dypb4hq6dypb4hq6dypb4gaabaibqibiga4eas')).toBe('3370fdf94318102a2127a103ff947ccffd52860f856dc575614b068412a0c944')
  })

  it('never holds an id, or a code, as it is', () => {
    expect(hashed(PHONE)).toMatch(/^[0-9a-f]{64}$/)
    expect(hashed(PHONE)).not.toBe(PHONE)
    expect(proofOf(LETTERS)).toBe(proofOf(LETTERS.toUpperCase()))
    expect(claimOf(proofOf(LETTERS))).not.toBe(proofOf(LETTERS))
  })
})

describe('the list', () => {
  let list: ReturnType<typeof createRegistry>
  const from = '203.0.113.9'
  beforeEach(() => (list = createRegistry({ secret: SECRET, now })))
  afterEach(() => list.stop())

  it('lets in a Murmur that says so, and its phones, and nobody else', () => {
    const m = murmur()
    expect(list.allowed(hashed(m.id))).toBe(false)
    expect(list.vouch(m.vouch([PHONE]), from)).toBe(200)
    expect(list.allowed(hashed(m.id))).toBe(true)
    expect(list.allowed(hashed(PHONE))).toBe(true)
    expect(list.allowed(hashed(OTHER))).toBe(false)
    // Asked by an id as it is, it knows nobody: it only ever holds the scramble.
    expect(list.allowed(m.id)).toBe(false)
  })

  it('takes the newest word as the whole of it', () => {
    const m = murmur()
    list.vouch(m.vouch([PHONE, OTHER]), from)
    tick(1000)
    expect(list.vouch(m.vouch([OTHER]), from)).toBe(200)
    expect(list.allowed(hashed(PHONE))).toBe(false)
    expect(list.allowed(hashed(OTHER))).toBe(true)
  })

  it('keeps a phone two Murmurs vouch for until both have stopped', () => {
    const [a, b] = [murmur(), murmur()]
    list.vouch(a.vouch([PHONE]), from)
    list.vouch(b.vouch([PHONE]), from)
    tick(1000)
    list.vouch(a.vouch([]), from)
    expect(list.allowed(hashed(PHONE))).toBe(true)
    list.vouch(b.vouch([]), from)
    expect(list.allowed(hashed(PHONE))).toBe(false)
  })

  it('turns away an older word sent again, so nobody can put back what a Murmur took away', () => {
    const m = murmur()
    const old = m.vouch([PHONE])
    list.vouch(old, from)
    tick(1000)
    list.vouch(m.vouch([]), from)
    expect(list.vouch(old, from)).toBe(403)
    expect(list.allowed(hashed(PHONE))).toBe(false)
  })

  it('forgets a Murmur that stops saying so, and its phones', () => {
    const m = murmur()
    list.vouch(m.vouch([PHONE]), from)
    tick(VOUCH_MS - 1000)
    expect(list.allowed(hashed(m.id))).toBe(true)
    tick(2000)
    expect(list.allowed(hashed(m.id))).toBe(false)
    list.prune()
    expect(list.allowed(hashed(PHONE))).toBe(false)
  })

  it('lets a phone in for a few minutes on a code its Murmur left, once', () => {
    const m = murmur()
    list.vouch(m.vouch([], [claimOf(proofOf(LETTERS))]), from)
    expect(list.claim({ murmur: m.id, phone: PHONE, proof: proofOf('zz'.repeat(34) + 'z') })).toBe(403)
    expect(list.claim({ murmur: OTHER, phone: PHONE, proof: proofOf(LETTERS) })).toBe(403)
    // What the Murmur left isn't what gets a phone in: only what it's the scramble of.
    expect(list.claim({ murmur: m.id, phone: PHONE, proof: claimOf(proofOf(LETTERS)) })).toBe(403)
    expect(list.claim({ murmur: m.id, phone: PHONE, proof: proofOf(LETTERS) })).toBe(200)
    expect(list.allowed(hashed(PHONE))).toBe(true)
    expect(list.claim({ murmur: m.id, phone: OTHER, proof: proofOf(LETTERS) })).toBe(403)
    tick(GUEST_MS + 1)
    expect(list.allowed(hashed(PHONE))).toBe(false)
  })

  it('doesn’t let a code last by being said again', () => {
    const m = murmur()
    const claim = claimOf(proofOf(LETTERS))
    list.vouch(m.vouch([], [claim]), from)
    tick(CLAIM_MS - 1000)
    list.vouch(m.vouch([], [claim]), from)
    tick(2000)
    expect(list.claim({ murmur: m.id, phone: PHONE, proof: proofOf(LETTERS) })).toBe(403)
  })

  it('takes only so many new Murmurs from one address in a day, and goes on hearing the ones it knows', () => {
    list = createRegistry({ secret: SECRET, now, newPerDay: 2 })
    const [a, b, c] = [murmur(), murmur(), murmur()]
    expect(list.vouch(a.vouch(), from)).toBe(200)
    expect(list.vouch(b.vouch(), from)).toBe(200)
    expect(list.vouch(c.vouch(), from)).toBe(429)
    expect(list.vouch(c.vouch(), '198.51.100.7')).toBe(200)
    tick(1000)
    expect(list.vouch(a.vouch([PHONE]), from)).toBe(200)
    tick(24 * 60 * 60_000)
    expect(list.vouch(murmur().vouch(), from)).toBe(200)
  })

  it('keeps what it knows across a restart, in a file only it can read, with no id in it', () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-gate-'))
    const file = join(dir, 'list.json')
    try {
      const m = murmur()
      list = createRegistry({ secret: SECRET, now, file })
      list.vouch(m.vouch([PHONE]), from)
      list.stop()
      if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600)
      const text = readFileSync(file, 'utf8')
      expect(text).not.toContain(m.id)
      expect(text).not.toContain(PHONE)
      expect(text).not.toContain(from)
      list = createRegistry({ secret: SECRET, now, file })
      expect(list.allowed(hashed(m.id))).toBe(true)
      expect(list.allowed(hashed(PHONE))).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('normalizes IPv6 to /64 per minute, /48 per day, and IPv4-mapped addresses to IPv4', () => {
    expect(normalizeAddress('::ffff:203.0.113.9', 'minute')).toBe('203.0.113.9')
    expect(normalizeAddress('::ffff:cb00:7109', 'day')).toBe('203.0.113.9')
    expect(normalizeAddress('2001:db8:abcd:1234::1', 'minute')).toBe('2001:db8:abcd:1234::/64')
    expect(normalizeAddress('2001:db8:abcd:1234::ffff', 'minute')).toBe('2001:db8:abcd:1234::/64')
    expect(normalizeAddress('2001:db8:abcd:1234::1', 'day')).toBe('2001:db8:abcd::/48')
    expect(normalizeAddress('2001:db8:abcd:9999::2', 'day')).toBe('2001:db8:abcd::/48')

    list = createRegistry({ secret: SECRET, now, newPerDay: 2 })
    expect(list.vouch(murmur().vouch(), '2001:db8:abcd:0001::1')).toBe(200)
    expect(list.vouch(murmur().vouch(), '2001:db8:abcd:0002::2')).toBe(200)
    // Same /48 allocation hits the daily cap even across different /64s.
    expect(list.vouch(murmur().vouch(), '2001:db8:abcd:0003::3')).toBe(429)
    // IPv4-mapped IPv6 shares the IPv4 bucket.
    expect(list.vouch(murmur().vouch(), '198.51.100.1')).toBe(200)
    expect(list.vouch(murmur().vouch(), '::ffff:198.51.100.1')).toBe(200)
    expect(list.vouch(murmur().vouch(), '198.51.100.1')).toBe(429)
  })

  it('tombstones consumed claims so repeat vouches cannot resurrect them', () => {
    const m = murmur()
    const claim = claimOf(proofOf(LETTERS))
    expect(list.vouch(m.vouch([], [claim]), from)).toBe(200)
    expect(list.claim({ murmur: m.id, phone: PHONE, proof: proofOf(LETTERS) })).toBe(200)
    // Repeat vouch listing the same claim (and another omitting then re-listing it) must not resurrect it.
    tick(1000)
    expect(list.vouch(m.vouch([], [claim]), from)).toBe(200)
    expect(list.claim({ murmur: m.id, phone: OTHER, proof: proofOf(LETTERS) })).toBe(403)
    tick(1000)
    expect(list.vouch(m.vouch([], []), from)).toBe(200)
    tick(1000)
    expect(list.vouch(m.vouch([], [claim]), from)).toBe(200)
    expect(list.claim({ murmur: m.id, phone: OTHER, proof: proofOf(LETTERS) })).toBe(403)
  })

  it('prunes expired murmurs’ phones immediately on allowed(), totals(), and load()', () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-gate-exp-'))
    const file = join(dir, 'list.json')
    try {
      const m = murmur()
      list = createRegistry({ secret: SECRET, now, file })
      list.vouch(m.vouch([PHONE]), from)
      list.stop()
      // Even without calling prune(), expired murmur's phone is rejected on allowed() and excluded from totals().
      tick(VOUCH_MS + 1)
      expect(list.allowed(hashed(PHONE))).toBe(false)
      expect(list.totals()).toEqual({ murmurs: 0, withDevices: 0, devices: 0 })
      // Reloading an already-expired file drops the expired murmur and its phones immediately.
      const reloaded = createRegistry({ secret: SECRET, now, file })
      expect(reloaded.allowed(hashed(m.id))).toBe(false)
      expect(reloaded.allowed(hashed(PHONE))).toBe(false)
      expect(reloaded.totals()).toEqual({ murmurs: 0, withDevices: 0, devices: 0 })
      reloaded.stop()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('keeps what a save under way was carrying when it’s stopped mid-save', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-gate-'))
    const file = join(dir, 'list.json')
    vi.useFakeTimers()
    try {
      const m = murmur()
      list = createRegistry({ secret: SECRET, now, file })
      list.vouch(m.vouch([PHONE]), from)
      // The save begins (its file work is still to come), and the stop lands in the middle of it.
      vi.advanceTimersByTime(10_000)
      list.stop()
      vi.useRealTimers()
      await new Promise((done) => setTimeout(done, 100))
      const reloaded = createRegistry({ secret: SECRET, now, file })
      expect(reloaded.allowed(hashed(PHONE))).toBe(true)
      reloaded.stop()
    } finally {
      vi.useRealTimers()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('ignores malformed claim lengths loaded from disk without crashing timingSafeEqual', () => {
    const dir = mkdtempSync(join(tmpdir(), 'murmur-gate-bad-'))
    const file = join(dir, 'list.json')
    try {
      const m = murmur()
      writeFileSync(
        file,
        JSON.stringify({
          murmurs: {
            [hashed(m.id)]: {
              until: clock + VOUCH_MS,
              at: clock,
              phones: ['not-a-hash', hashed(PHONE)],
              claims: [{ claim: 'abcd', until: clock + CLAIM_MS }],
            },
          },
          guests: {},
        }),
      )
      list = createRegistry({ secret: SECRET, now, file })
      expect(list.allowed(hashed(PHONE))).toBe(true)
      expect(list.claim({ murmur: m.id, phone: OTHER, proof: proofOf(LETTERS) })).toBe(403)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('enforces global caps on murmurs and guests by evicting the oldest entries', () => {
    list = createRegistry({ secret: SECRET, now, maxMurmurs: 2, maxGuests: 2, newPerDay: 100 })
    const [a, b, c] = [murmur(), murmur(), murmur()]
    list.vouch(a.vouch([], [claimOf(proofOf(LETTERS))]), from)
    tick(1000)
    list.vouch(b.vouch([], [claimOf(proofOf('cd'.repeat(34) + 'e'))]), from)
    tick(1000)
    list.vouch(c.vouch([], [claimOf(proofOf('ef'.repeat(34) + 'g'))]), from)
    expect(list.allowed(hashed(a.id))).toBe(false)
    expect(list.allowed(hashed(b.id))).toBe(true)
    expect(list.allowed(hashed(c.id))).toBe(true)

    const [p1, p2, p3] = [hex(0x01), hex(0x02), hex(0x03)]
    expect(list.claim({ murmur: b.id, phone: p1, proof: proofOf('cd'.repeat(34) + 'e') })).toBe(200)
    expect(list.claim({ murmur: c.id, phone: p2, proof: proofOf('ef'.repeat(34) + 'g') })).toBe(200)
    tick(1000)
    list.vouch(c.vouch([], [claimOf(proofOf('gh'.repeat(34) + 'i'))]), from)
    expect(list.claim({ murmur: c.id, phone: p3, proof: proofOf('gh'.repeat(34) + 'i') })).toBe(200)
    expect(list.allowed(hashed(p1))).toBe(false)
    expect(list.allowed(hashed(p2))).toBe(true)
    expect(list.allowed(hashed(p3))).toBe(true)
  })
})

describe('over HTTP, and a relay’s door', () => {
  let list: ReturnType<typeof createRegistry>
  let server: http.Server
  let origin: string
  let reachable: boolean
  let asked: number
  /** The door's way to the list, which can be cut. */
  const ask: typeof fetch = async (url, init) => {
    asked++
    if (!reachable) throw new Error('out of reach')
    return fetch(url, init)
  }
  const post = (path: string, body: unknown) => fetch(origin + path, { method: 'POST', body: typeof body === 'string' ? body : JSON.stringify(body) })

  beforeEach(async () => {
    list = createRegistry({ secret: SECRET, now, perMinute: 8 })
    server = http.createServer((req, res) => void list.handle(req, res, '203.0.113.9'))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    origin = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`
    reachable = true
    asked = 0
  })
  afterEach(async () => {
    list.stop()
    await new Promise((resolve) => server.close(resolve))
  })

  it('takes a vouch and a claim, and says nothing of why it turned one away', async () => {
    const m = murmur()
    expect((await fetch(origin + '/')).status).toBe(200)
    const taken = await post('/vouch', m.vouch([], [claimOf(proofOf(LETTERS))]))
    expect([taken.status, await taken.json()]).toEqual([200, { ok: true }])
    expect((await post('/claim', { murmur: m.id, phone: PHONE, proof: proofOf(LETTERS) })).status).toBe(200)
    for (const [path, body] of [
      ['/vouch', { body: '{}', sig: 'x' }],
      ['/claim', { murmur: m.id, phone: PHONE, proof: proofOf(LETTERS) }],
      ['/claim', {}],
    ] as const) {
      const res = await post(path, body)
      expect([res.status, await res.text()]).toEqual([403, ''])
    }
    expect((await post('/vouch', 'not json')).status).toBe(400)
    expect((await post('/vouch', 'x'.repeat(20_000))).status).toBe(413)
    expect((await post('/elsewhere', {})).status).toBe(404)
  })

  it('slows down an address that asks too much', async () => {
    const statuses = []
    for (let i = 0; i < 10; i++) statuses.push((await post('/claim', {})).status)
    expect(statuses.slice(0, 8)).toEqual(Array(8).fill(403))
    expect(statuses.slice(8)).toEqual([429, 429])
  })

  it('tells who’s allowed only to someone with the relays’ secret', async () => {
    const m = murmur()
    list.vouch(m.vouch(), '203.0.113.9')
    const allowed = (hash: string, secret?: string) => fetch(`${origin}/allowed/${hash}`, { headers: secret ? { Authorization: `Bearer ${secret}` } : {} })
    expect((await allowed(hashed(m.id))).status).toBe(403)
    expect((await allowed(hashed(m.id), `${SECRET}x`)).status).toBe(403)
    expect(await (await allowed(hashed(m.id), SECRET)).json()).toEqual({ allowed: true })
    expect(await (await allowed(hashed(PHONE), SECRET)).json()).toEqual({ allowed: false })
    expect((await allowed('nope', SECRET)).status).toBe(400)
  })

  describe('the door', () => {
    let door: ReturnType<typeof createDoor>
    let doorway: http.Server
    let at: string
    /** As the relay asks: a POST naming who's at the door. */
    const knock = async (id: string, method = 'POST') => {
      const res = await fetch(at, { method, headers: { 'X-Iroh-Endpoint-Id': id } })
      return [res.status, await res.text()]
    }

    beforeEach(async () => {
      door = createDoor({ registry: origin, secret: SECRET, now, ask })
      doorway = http.createServer((req, res) => void door.handle(req, res))
      await new Promise<void>((resolve) => doorway.listen(0, '127.0.0.1', resolve))
      at = `http://127.0.0.1:${(doorway.address() as net.AddressInfo).port}/`
    })
    afterEach(async () => {
      door.stop()
      await new Promise((resolve) => doorway.close(resolve))
    })

    it('answers the relay "true" for who the list knows, and no for anyone else', async () => {
      const m = murmur()
      list.vouch(m.vouch([PHONE]), '203.0.113.9')
      expect(await knock(m.id)).toEqual([200, 'true'])
      expect(await knock(PHONE.toUpperCase())).toEqual([200, 'true'])
      expect(await knock(OTHER)).toEqual([403, 'false'])
      expect(await knock('not an id')).toEqual([403, 'false'])
      expect(await knock(m.id, 'GET')).toEqual([403, 'false'])
    })

    it('doesn’t ask again for an hour about someone it let in', async () => {
      const m = murmur()
      list.vouch(m.vouch(), '203.0.113.9')
      await knock(m.id)
      await knock(m.id)
      expect(asked).toBe(1)
      tick(FRESH_MS + 1)
      await knock(m.id)
      expect(asked).toBe(2)
    })

    it('asks again within seconds about someone it turned away: a phone with a new code is let in as soon as the list knows', async () => {
      const m = murmur()
      list.vouch(m.vouch([], [claimOf(proofOf(LETTERS))]), '203.0.113.9')
      expect(await knock(PHONE)).toEqual([403, 'false'])
      list.claim({ murmur: m.id, phone: PHONE, proof: proofOf(LETTERS) })
      expect(await knock(PHONE)).toEqual([403, 'false'])
      tick(NO_MS + 1)
      expect(await knock(PHONE)).toEqual([200, 'true'])
    })

    it('goes on letting in who it knew while the list is out of reach, and nobody new', async () => {
      const m = murmur()
      list.vouch(m.vouch([PHONE]), '203.0.113.9')
      await knock(m.id)
      reachable = false
      tick(FRESH_MS + 1)
      expect(await knock(m.id)).toEqual([200, 'true'])
      expect(await knock(PHONE)).toEqual([403, 'false'])
      // For as long as a Murmur's own word lasts, and no longer.
      tick(STALE_MS)
      expect(await knock(m.id)).toEqual([403, 'false'])
    })

    it('stops letting in someone the list no longer knows, once it has asked', async () => {
      const m = murmur()
      list.vouch(m.vouch([PHONE]), '203.0.113.9')
      await knock(PHONE)
      tick(1000)
      list.vouch(m.vouch([]), '203.0.113.9')
      expect(await knock(PHONE)).toEqual([200, 'true'])
      tick(FRESH_MS)
      expect(await knock(PHONE)).toEqual([403, 'false'])
    })

    it('remembers across a restart, without an id on disk', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'murmur-door-'))
      const file = join(dir, 'door.json')
      try {
        const m = murmur()
        list.vouch(m.vouch(), '203.0.113.9')
        const first = createDoor({ registry: origin, secret: SECRET, now, ask, file })
        expect(await first.allowed(m.id)).toBe(true)
        first.stop()
        expect(readFileSync(file, 'utf8')).not.toContain(m.id)
        reachable = false
        tick(FRESH_MS + 1)
        const second = createDoor({ registry: origin, secret: SECRET, now, ask, file })
        expect(await second.allowed(m.id)).toBe(true)
        second.stop()
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })

    it('bounds cached yes/no entries with FIFO eviction and opens a circuit breaker on consecutive failures', async () => {
      const m1 = murmur()
      const m2 = murmur()
      const m3 = murmur()
      list.vouch(m1.vouch(), '203.0.113.9')
      list.vouch(m2.vouch(), '203.0.113.9')
      list.vouch(m3.vouch(), '203.0.113.9')

      const redirectsSeen: string[] = []
      const trackedAsk: typeof fetch = async (url, init) => {
        if (init?.redirect) redirectsSeen.push(init.redirect)
        return ask(url, init)
      }

      const capped = createDoor({ registry: origin, secret: SECRET, now, ask: trackedAsk, maxYes: 2, maxNo: 2 })
      try {
        expect(await capped.allowed(m1.id)).toBe(true)
        expect(await capped.allowed(m2.id)).toBe(true)
        expect(await capped.allowed(m3.id)).toBe(true)
        expect(redirectsSeen.every((r) => r === 'manual')).toBe(true)

        // m1 was evicted from the 2-slot yes cache, so re-checking m1 asks the list again while m2/m3 stay cached.
        const before = asked
        expect(await capped.allowed(m2.id)).toBe(true)
        expect(await capped.allowed(m3.id)).toBe(true)
        expect(asked).toBe(before)
        expect(await capped.allowed(m1.id)).toBe(true)
        expect(asked).toBe(before + 1)

        // FIFO eviction on `no` keeps the newest denials cached instead of wiping the whole map.
        const [d1, d2, d3] = [hex(0x11), hex(0x12), hex(0x13)]
        expect(await capped.allowed(d1)).toBe(false)
        expect(await capped.allowed(d2)).toBe(false)
        expect(await capped.allowed(d3)).toBe(false)
        const afterNo = asked
        expect(await capped.allowed(d2)).toBe(false)
        expect(await capped.allowed(d3)).toBe(false)
        expect(asked).toBe(afterNo)
        expect(await capped.allowed(d1)).toBe(false)
        expect(asked).toBe(afterNo + 1)

        // Three consecutive registry failures open the circuit breaker for COOLDOWN_MS.
        reachable = false
        const failStart = asked
        expect(await capped.allowed(hex(0x21))).toBe(false)
        expect(await capped.allowed(hex(0x22))).toBe(false)
        expect(await capped.allowed(hex(0x23))).toBe(false)
        expect(asked).toBe(failStart + 3)
        // While circuit is open, lookups short-circuit immediately without hitting `ask`.
        expect(await capped.allowed(hex(0x24))).toBe(false)
        expect(asked).toBe(failStart + 3)
        // After COOLDOWN_MS, circuit closes on the next successful probe.
        reachable = true
        tick(COOLDOWN_MS + 1)
        expect(await capped.allowed(m2.id)).toBe(true)
        expect(asked).toBe(failStart + 4)
        // Subsequent fresh lookup hits cache without asking again.
        expect(await capped.allowed(m2.id)).toBe(true)
        expect(asked).toBe(failStart + 4)
      } finally {
        capped.stop()
      }
    })
  })
})
