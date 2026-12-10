// The gate's list: who Murmur's relays let in (server/vouch.ts says why, and
// how it's said). One of these runs for everyone, beside nothing else.
//
//   GET  /                 → one plain line saying what this is
//   POST /vouch            {body, sig}: a Murmur, for itself, its phones and the codes it has out → 200 {"ok":true}
//   POST /claim            {murmur, phone, proof}: a phone with a code → 200 {"ok":true}, let in for a few minutes
//   GET  /allowed/<hashed> a relay's own doorkeeper asking (door.ts), with the gate's secret → {"allowed": bool}
//   POST /report           a door's numbers once a minute, with the gate's secret (stats.ts) → 200 {"ok":true}
//
// Wrong in any way is 400, 403 (not signed by who it says, or no such code),
// 413, or 429 with Retry-After. Nothing says which part was wrong.
//
// What's kept, in one file: each Murmur's id and its phones' ids, scrambled
// (`hashed`), with the day they lapse; and for a few minutes, the scramble of
// a code and the phone it let in. No name, no address, nothing that says whose
// any of it is. A Murmur that stops saying so is forgotten in five weeks.
// Addresses are counted in memory for a day, to slow anyone down, and never written.
// How many, and nothing about who, is counted by the day for the dashboard (stats.ts).

import type http from 'node:http'
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { chmod, mkdir, rename, unlink, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { dirname } from 'node:path'
import { writeAtomicSync } from '../server/atomic-file.ts'
import { claimOf, hashed, MAX_CLAIMS, MAX_PHONES, readVouch } from '../server/vouch.ts'
import type { Stats } from './stats.ts'

export type RegistryOptions = {
  /** Where the list is kept between restarts. Without one, it's only in memory. */
  file?: string
  /** What a relay's doorkeeper must show to ask who's allowed. */
  secret: string
  now?: () => number
  /** The most Murmurs one address may newly vouch for in a day. */
  newPerDay?: number
  /** The most times one address may ask anything in a minute. */
  perMinute?: number
  /** Hard global caps on kept entries (defaults below; overridable in tests). */
  maxMurmurs?: number
  maxGuests?: number
  maxRateEntries?: number
  /** Where the day's numbers are counted, for the dashboard. */
  stats?: Stats
}

const DAY = 24 * 60 * 60_000
/** A Murmur says so daily; one that hasn't for this long is forgotten. */
export const VOUCH_MS = 35 * DAY
/** A code is good for ten minutes (server/anywhere.ts), and its claim a little longer for clocks that disagree. */
export const CLAIM_MS = 15 * 60_000
/** How long a phone that showed a code is let in, which is long enough for its Murmur to vouch for it. */
export const GUEST_MS = 15 * 60_000
export const MAX_MURMURS = 200_000
export const MAX_GUESTS = 50_000
export const MAX_RATE_ENTRIES = 100_000
const WRITE_DEBOUNCE_MS = 3_000
const MAX_BODY = 16 * 1024
const MAX_TOMBSTONES = 32
const HASH = /^[0-9a-f]{64}$/

type Claim = { claim: string; until: number; used?: true }
type Murmur = { until: number; at: number; phones: string[]; claims: Claim[] }
type Kept = { murmurs: Map<string, Murmur>; guests: Map<string, number> }

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** Parses an IPv6 address into 8 uint16 words, expanding `::` and any trailing IPv4 dotted quad. */
function parseIpv6(ip: string): number[] | null {
  let text = ip
  let ipv4Tail: number[] | null = null
  const lastColon = text.lastIndexOf(':')
  if (lastColon >= 0 && text.slice(lastColon + 1).includes('.')) {
    const tail = text.slice(lastColon + 1)
    if (isIP(tail) !== 4) return null
    const octets = tail.split('.').map(Number)
    ipv4Tail = [(octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]]
    text = text.slice(0, lastColon)
    if (text.endsWith(':')) text += '0'
  }
  const halves = text.split('::')
  if (halves.length > 2) return null
  const parsePart = (part: string) => {
    if (!part) return []
    const groups = part.split(':')
    if (groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null
    return groups.map((g) => parseInt(g, 16))
  }
  const left = parsePart(halves[0])
  const right = halves.length === 2 ? parsePart(halves[1]) : null
  if (!left || (halves.length === 2 && !right)) return null
  const target = ipv4Tail ? 6 : 8
  if (halves.length === 1) {
    if (left.length !== target) return null
    return ipv4Tail ? [...left, ...ipv4Tail] : left
  }
  const missing = target - left.length - right!.length
  if (missing < 1) return null
  const words = [...left, ...Array<number>(missing).fill(0), ...right!]
  return ipv4Tail ? [...words, ...ipv4Tail] : words
}

/**
 * Normalizes a client address for rate-limit bucketing: IPv4-mapped IPv6 becomes
 * plain IPv4; native IPv6 is masked to /64 (per-minute) or /48 (per-day) so a
 * caller cannot bypass limits by rotating addresses within one allocation.
 */
export function normalizeAddress(address: string, scope: 'minute' | 'day'): string {
  const cleaned = address.trim().replace(/^\[|\]$/g, '').split('%')[0]
  if (!cleaned) return ''
  const family = isIP(cleaned)
  if (family === 4) return cleaned
  if (family === 6) {
    const words = parseIpv6(cleaned)
    if (words) {
      if (words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0 && words[5] === 0xffff) {
        return `${words[6] >> 8}.${words[6] & 0xff}.${words[7] >> 8}.${words[7] & 0xff}`
      }
      const prefix = scope === 'minute' ? 4 : 3
      return `${words.slice(0, prefix).map((w) => w.toString(16)).join(':')}::/${prefix * 16}`
    }
  }
  return cleaned.toLowerCase()
}

function body(req: http.IncomingMessage) {
  return new Promise<unknown>((resolve) => {
    const declared = Number(req.headers['content-length'])
    if (Number.isFinite(declared) && declared > MAX_BODY) {
      req.pause()
      return resolve(undefined)
    }
    const chunks: Buffer[] = []
    let size = 0
    let done = false
    const finish = (value: unknown) => {
      if (done) return
      done = true
      resolve(value)
    }
    req.on('data', (chunk: Buffer) => {
      if (done) return
      size += chunk.length
      if (size > MAX_BODY) {
        chunks.length = 0
        req.pause()
        finish(undefined)
      } else {
        chunks.push(chunk)
      }
    })
    req.on('end', () => {
      if (done) return
      try {
        finish(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        finish(null)
      }
    })
    req.on('error', () => finish(null))
  })
}

export function createRegistry(options: RegistryOptions) {
  const now = options.now ?? Date.now
  const newPerDay = options.newPerDay ?? 20
  const perMinute = options.perMinute ?? 120
  const maxMurmurs = options.maxMurmurs ?? MAX_MURMURS
  const maxGuests = options.maxGuests ?? MAX_GUESTS
  const maxRateEntries = options.maxRateEntries ?? MAX_RATE_ENTRIES
  const secretDigest = createHash('sha256').update(options.secret).digest()

  const kept: Kept = load()
  /** Every phone a Murmur vouches for, and how many Murmurs do. */
  const phones = new Map<string, number>()
  let nextMurmurExpiry = Infinity
  for (const murmur of kept.murmurs.values()) {
    if (murmur.until < nextMurmurExpiry) nextMurmurExpiry = murmur.until
    for (const phone of murmur.phones) phones.set(phone, (phones.get(phone) ?? 0) + 1)
  }
  /** By normalized address: what it asked in the last minute, and the Murmurs it newly vouched for today. */
  const asked = new Map<string, number[]>()
  const added = new Map<string, number[]>()
  let saving: ReturnType<typeof setTimeout> | undefined
  let dirty = false
  let writing = false
  let stopped = false
  let writeSeq = 0
  const stats = options.stats
  stats?.track(totals)

  function load(): Kept {
    const murmurs = new Map<string, Murmur>()
    const guests = new Map<string, number>()
    if (!options.file) return { murmurs, guests }
    try {
      const saved = JSON.parse(readFileSync(options.file, 'utf8')) as unknown
      if (!isObject(saved)) return { murmurs, guests }
      const at = now()
      if (isObject(saved.murmurs)) {
        for (const [key, raw] of Object.entries(saved.murmurs)) {
          if (murmurs.size >= maxMurmurs) break
          if (!HASH.test(key) || !isObject(raw)) continue
          if (typeof raw.until !== 'number' || !Number.isFinite(raw.until) || raw.until <= at) continue
          if (typeof raw.at !== 'number' || !Number.isFinite(raw.at)) continue
          const rawPhones = Array.isArray(raw.phones) ? raw.phones : []
          const validPhones = [...new Set(rawPhones.filter((p): p is string => typeof p === 'string' && HASH.test(p)))].slice(0, MAX_PHONES)
          const rawClaims = Array.isArray(raw.claims) ? raw.claims : []
          const validClaims: Claim[] = []
          for (const c of rawClaims) {
            if (validClaims.length >= MAX_CLAIMS + MAX_TOMBSTONES) break
            if (!isObject(c) || typeof c.claim !== 'string' || !HASH.test(c.claim)) continue
            if (typeof c.until !== 'number' || !Number.isFinite(c.until) || c.until <= at) continue
            validClaims.push(c.used === true ? { claim: c.claim, until: c.until, used: true } : { claim: c.claim, until: c.until })
          }
          murmurs.set(key, { until: raw.until, at: raw.at, phones: validPhones, claims: validClaims })
        }
      }
      if (isObject(saved.guests)) {
        for (const [guest, until] of Object.entries(saved.guests)) {
          if (guests.size >= maxGuests) break
          if (!HASH.test(guest) || typeof until !== 'number' || !Number.isFinite(until) || until <= at) continue
          guests.set(guest, until)
        }
      }
    } catch {
      // Fresh start or unreadable file.
    }
    return { murmurs, guests }
  }

  function serialize() {
    return JSON.stringify({
      murmurs: Object.fromEntries(kept.murmurs),
      guests: Object.fromEntries(kept.guests),
    })
  }

  async function writeAsync() {
    saving = undefined
    if (!options.file || writing || stopped) return
    writing = true
    try {
      while (dirty && !stopped) {
        dirty = false
        const payload = serialize()
        const tmp = `${options.file}.${process.pid}.${++writeSeq}.tmp`
        try {
          await mkdir(dirname(options.file), { recursive: true, mode: 0o700 })
          await writeFile(tmp, payload, { mode: 0o600 })
          await chmod(tmp, 0o600)
          if (stopped) {
            await unlink(tmp).catch(() => {})
            return
          }
          await rename(tmp, options.file)
        } catch (error) {
          await unlink(tmp).catch(() => {})
          dirty = true
          console.warn(`Murmur gate: couldn’t save the list (${(error as Error).message}).`)
          break
        }
      }
    } finally {
      writing = false
    }
  }

  /** Soon, and once for everything that changed meanwhile. */
  function save() {
    dirty = true
    if (!options.file || stopped) return
    saving ??= setTimeout(() => void writeAsync(), WRITE_DEBOUNCE_MS)
    saving.unref?.()
  }

  function forget(key: string) {
    const murmur = kept.murmurs.get(key)
    if (!murmur) return
    for (const phone of murmur.phones) {
      const left = (phones.get(phone) ?? 1) - 1
      if (left > 0) phones.set(phone, left)
      else phones.delete(phone)
    }
    kept.murmurs.delete(key)
  }

  function recomputeNextExpiry() {
    let min = Infinity
    for (const murmur of kept.murmurs.values()) {
      if (murmur.until < min) min = murmur.until
    }
    nextMurmurExpiry = min
  }

  /** Drops murmurs whose vouch has lapsed so their phones stop being admitted immediately. */
  function pruneExpiredMurmurs(at: number) {
    let changed = false
    let min = Infinity
    for (const [key, murmur] of kept.murmurs) {
      if (murmur.until <= at) {
        forget(key)
        changed = true
      } else if (murmur.until < min) {
        min = murmur.until
      }
    }
    nextMurmurExpiry = min
    if (changed) save()
  }

  /** What has lapsed goes: Murmurs that stopped saying so, codes and guests past their minutes, and old counts. */
  function prune() {
    const at = now()
    let changed = false
    let min = Infinity
    for (const [key, murmur] of kept.murmurs) {
      if (murmur.until <= at) {
        forget(key)
        changed = true
      } else {
        if (murmur.until < min) min = murmur.until
        if (murmur.claims.some((c) => c.until <= at)) {
          murmur.claims = murmur.claims.filter((c) => c.until > at)
          changed = true
        }
      }
    }
    nextMurmurExpiry = min
    for (const [guest, until] of kept.guests) {
      if (until <= at) {
        kept.guests.delete(guest)
        changed = true
      }
    }
    for (const [counts, window] of [[asked, 60_000], [added, DAY]] as const) {
      for (const [address, times] of counts) {
        const recent = times.filter((t) => at - t < window)
        if (recent.length) counts.set(address, recent)
        else counts.delete(address)
      }
    }
    if (changed) save()
  }
  const pruning = setInterval(prune, 60_000)
  pruning.unref?.()

  /** Whether this address may go on, counting this time. */
  function within(counts: Map<string, number[]>, address: string, most: number, window: number) {
    const at = now()
    const recent = (counts.get(address) ?? []).filter((t) => at - t < window)
    if (recent.length >= most) return false
    recent.push(at)
    counts.delete(address)
    counts.set(address, recent)
    if (counts.size > maxRateEntries) {
      for (const [addr, times] of counts) {
        if (!times.some((t) => at - t < window)) counts.delete(addr)
      }
      while (counts.size > maxRateEntries) {
        const oldest = counts.keys().next().value
        if (oldest === undefined) break
        counts.delete(oldest)
      }
    }
    return true
  }

  /** How many Murmurs are vouched for, how many of them for a device, and how many devices. Counts only. */
  function totals() {
    const at = now()
    if (at >= nextMurmurExpiry) pruneExpiredMurmurs(at)
    let withDevices = 0
    for (const m of kept.murmurs.values()) {
      if (m.phones.length > 0) withDevices++
    }
    return { murmurs: kept.murmurs.size, withDevices, devices: phones.size }
  }

  function allowed(hash: string) {
    const at = now()
    if (at >= nextMurmurExpiry) pruneExpiredMurmurs(at)
    const murmur = kept.murmurs.get(hash)
    if (murmur && murmur.until > at) return true
    if (phones.has(hash)) return true
    return (kept.guests.get(hash) ?? 0) > at
  }

  /** A Murmur, for itself and its own. Says whether it was taken, and if not, why. */
  function vouch(signed: unknown, address: string): 200 | 403 | 429 {
    const said = readVouch(signed, now())
    if (!said) return 403
    const key = hashed(said.id)
    const at = now()
    if (at >= nextMurmurExpiry) pruneExpiredMurmurs(at)
    const had = kept.murmurs.get(key)
    // Said again, or an older saying sent again by someone else: the newest stands.
    if (had && said.at <= had.at) return had.at === said.at ? 200 : 403
    if (!had && !within(added, normalizeAddress(address, 'day'), newPerDay, DAY)) return 429
    if (!had && kept.murmurs.size >= maxMurmurs) {
      pruneExpiredMurmurs(at)
      if (kept.murmurs.size >= maxMurmurs) {
        // Evict the murmur closest to expiring so memory and disk stay strictly bounded.
        let oldestKey: string | undefined
        let oldestUntil = Infinity
        for (const [k, m] of kept.murmurs) {
          if (m.until < oldestUntil) {
            oldestUntil = m.until
            oldestKey = k
          }
        }
        if (oldestKey !== undefined) {
          forget(oldestKey)
          recomputeNextExpiry()
        }
      }
    }
    if (!had) stats?.counted('newMurmurs')
    forget(key)
    const mine = [...new Set(said.phones.map(hashed))]
    for (const phone of mine) phones.set(phone, (phones.get(phone) ?? 0) + 1)
    // A code's claim keeps the minutes (and consumed tombstone) it was first given:
    // saying it again doesn't make it last or resurrect a consumed claim.
    const prior = had?.claims.filter((c) => c.until > at) ?? []
    const byClaim = new Map(prior.map((c) => [c.claim, c]))
    const nextClaims: Claim[] = []
    const listed = new Set<string>()
    for (const claim of new Set(said.claims)) {
      listed.add(claim)
      const existing = byClaim.get(claim)
      nextClaims.push(existing ?? { claim, until: at + CLAIM_MS })
    }
    // Keep unexpired tombstones of consumed claims even if omitted from this vouch so a later vouch cannot resurrect them.
    for (const c of prior) {
      if (c.used && !listed.has(c.claim) && nextClaims.length < MAX_CLAIMS + MAX_TOMBSTONES) {
        nextClaims.push(c)
      }
    }
    const until = at + VOUCH_MS
    kept.murmurs.set(key, { until, at: said.at, phones: mine, claims: nextClaims.filter((c) => c.until > at) })
    if (until < nextMurmurExpiry) nextMurmurExpiry = until
    save()
    return 200
  }

  /** A phone with a code: let in for a few minutes, once for each code. */
  function claim(asks: unknown): 200 | 403 {
    const { murmur, phone, proof } = (asks ?? {}) as Record<string, unknown>
    if (typeof murmur !== 'string' || typeof phone !== 'string' || typeof proof !== 'string') return 403
    if (!HASH.test(murmur) || !HASH.test(phone) || !HASH.test(proof)) return 403
    const at = now()
    if (at >= nextMurmurExpiry) pruneExpiredMurmurs(at)
    const theirs = kept.murmurs.get(hashed(murmur))
    const wanted = Buffer.from(claimOf(proof), 'hex')
    const found = theirs?.claims.find((c) => {
      if (c.used || c.until <= at) return false
      const actual = Buffer.from(c.claim, 'hex')
      return actual.length === wanted.length && timingSafeEqual(actual, wanted)
    })
    if (!theirs || !found) {
      stats?.counted('refusedClaims')
      return 403
    }
    stats?.counted('claims')
    // Tombstone until expiry so a repeat vouch within CODE_MS cannot resurrect a consumed claim.
    found.used = true
    const guestHash = hashed(phone)
    kept.guests.delete(guestHash)
    if (kept.guests.size >= maxGuests) {
      for (const [g, until] of kept.guests) if (until <= at) kept.guests.delete(g)
      while (kept.guests.size >= maxGuests) {
        const oldest = kept.guests.keys().next().value
        if (oldest === undefined) break
        kept.guests.delete(oldest)
      }
    }
    kept.guests.set(guestHash, at + GUEST_MS)
    save()
    return 200
  }

  const reply = (
    res: http.ServerResponse,
    status: number,
    value?: unknown,
    headers: Record<string, string> = {},
    onEnd?: () => void,
  ) => {
    const text = value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value)
    res.writeHead(status, {
      'Content-Type': typeof value === 'string' ? 'text/plain; charset=utf-8' : 'application/json',
      'Cache-Control': 'no-store',
      ...headers,
    })
    res.end(text, onEnd)
  }

  /** Whether it's a relay's door asking: it shows the secret. */
  function door(req: http.IncomingMessage) {
    const shown = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? ''
    const shownDigest = createHash('sha256').update(shown).digest()
    return timingSafeEqual(shownDigest, secretDigest)
  }

  /** `address`: who's asking, as the proxy in front says (index.ts). */
  async function handle(req: http.IncomingMessage, res: http.ServerResponse, address: string) {
    const path = (req.url ?? '/').split('?')[0]
    if (req.method === 'GET' && path === '/') return reply(res, 200, 'Murmur’s gate: who Murmur’s relays let in. See github.com/getumbrel/murmur.\n')

    if (req.method === 'GET' && path.startsWith('/allowed/')) {
      if (!door(req)) return reply(res, 403)
      const hash = path.slice('/allowed/'.length)
      if (!HASH.test(hash)) return reply(res, 400)
      return reply(res, 200, { allowed: allowed(hash) })
    }

    if (req.method === 'POST' && path === '/report' && stats) {
      if (!door(req)) return reply(res, 403)
      const sent = await body(req)
      if (sent === undefined) return reply(res, 413, undefined, { Connection: 'close' }, () => req.destroy())
      return stats.report(sent) ? reply(res, 200, { ok: true }) : reply(res, 400)
    }

    if (req.method !== 'POST' || (path !== '/vouch' && path !== '/claim')) return reply(res, 404)
    if (!within(asked, normalizeAddress(address, 'minute'), perMinute, 60_000)) return reply(res, 429, undefined, { 'Retry-After': '60' })
    const asks = await body(req)
    if (asks === undefined) return reply(res, 413, undefined, { Connection: 'close' }, () => req.destroy())
    if (asks === null) return reply(res, 400)
    const status = path === '/vouch' ? vouch(asks, address) : claim(asks)
    if (status === 429) return reply(res, 429, undefined, { 'Retry-After': '3600' })
    return reply(res, status, status === 200 ? { ok: true } : undefined)
  }

  function stop() {
    stopped = true
    clearInterval(pruning)
    if (saving) {
      clearTimeout(saving)
      saving = undefined
    }
    // (A save under way is let go of once it sees the stop, so what it carried is written here too.)
    if ((dirty || writing) && options.file) {
      dirty = false
      try {
        writeAtomicSync(options.file, serialize(), 0o600)
      } catch (error) {
        console.warn(`Murmur gate: couldn’t save the list (${(error as Error).message}).`)
      }
    }
  }

  return { handle, allowed, vouch, claim, prune, totals, stop }
}
