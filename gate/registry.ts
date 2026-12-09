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
import { timingSafeEqual } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { claimOf, hashed, readVouch } from '../server/vouch.ts'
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
const MAX_BODY = 16 * 1024
const HASH = /^[0-9a-f]{64}$/

type Murmur = { until: number; at: number; phones: string[]; claims: { claim: string; until: number }[] }
type Kept = { murmurs: Record<string, Murmur>; guests: Record<string, number> }

function body(req: http.IncomingMessage) {
  return new Promise<unknown>((resolve) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (chunk: Buffer) => {
      size += chunk.length
      // Too much is answered at once, and the rest of it let go by unread.
      if (size > MAX_BODY) resolve(undefined)
      else chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')))
      } catch {
        resolve(null)
      }
    })
    req.on('error', () => resolve(null))
  })
}

export function createRegistry(options: RegistryOptions) {
  const now = options.now ?? Date.now
  const newPerDay = options.newPerDay ?? 20
  const perMinute = options.perMinute ?? 120
  let kept: Kept = load()
  /** Every phone a Murmur vouches for, and how many Murmurs do. */
  const phones = new Map<string, number>()
  for (const murmur of Object.values(kept.murmurs)) for (const phone of murmur.phones) phones.set(phone, (phones.get(phone) ?? 0) + 1)
  /** By address: what it asked in the last minute, and the Murmurs it newly vouched for today. */
  const asked = new Map<string, number[]>()
  const added = new Map<string, number[]>()
  let saving: ReturnType<typeof setTimeout> | undefined
  const stats = options.stats
  stats?.track(totals)

  function load(): Kept {
    try {
      const saved = JSON.parse(readFileSync(options.file!, 'utf8')) as Kept
      return { murmurs: saved.murmurs ?? {}, guests: saved.guests ?? {} }
    } catch {
      return { murmurs: {}, guests: {} }
    }
  }

  function write() {
    saving = undefined
    if (!options.file) return
    try {
      mkdirSync(dirname(options.file), { recursive: true, mode: 0o700 })
      const tmp = `${options.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(kept), { mode: 0o600 })
      chmodSync(tmp, 0o600)
      renameSync(tmp, options.file)
    } catch (error) {
      console.warn(`Murmur gate: couldn’t save the list (${(error as Error).message}).`)
    }
  }

  /** Soon, and once for everything that changed meanwhile. */
  function save() {
    saving ??= setTimeout(write, 1000)
    saving.unref?.()
  }

  function forget(key: string) {
    const murmur = kept.murmurs[key]
    if (!murmur) return
    for (const phone of murmur.phones) {
      const left = (phones.get(phone) ?? 1) - 1
      if (left > 0) phones.set(phone, left)
      else phones.delete(phone)
    }
    delete kept.murmurs[key]
  }

  /** What has lapsed goes: Murmurs that stopped saying so, codes and guests past their minutes, and old counts. */
  function prune() {
    const at = now()
    let changed = false
    for (const [key, murmur] of Object.entries(kept.murmurs)) {
      if (murmur.until <= at) {
        forget(key)
        changed = true
      } else if (murmur.claims.some((c) => c.until <= at)) {
        murmur.claims = murmur.claims.filter((c) => c.until > at)
        changed = true
      }
    }
    for (const [guest, until] of Object.entries(kept.guests)) {
      if (until <= at) {
        delete kept.guests[guest]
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
    counts.set(address, recent)
    return true
  }

  /** How many Murmurs are vouched for, how many of them for a device, and how many devices. Counts only. */
  function totals() {
    const at = now()
    const live = Object.values(kept.murmurs).filter((m) => m.until > at)
    return { murmurs: live.length, withDevices: live.filter((m) => m.phones.length > 0).length, devices: phones.size }
  }

  function allowed(hash: string) {
    const at = now()
    const murmur = kept.murmurs[hash]
    if (murmur && murmur.until > at) return true
    if (phones.has(hash)) return true
    return (kept.guests[hash] ?? 0) > at
  }

  /** A Murmur, for itself and its own. Says whether it was taken, and if not, why. */
  function vouch(signed: unknown, address: string): 200 | 403 | 429 {
    const said = readVouch(signed, now())
    if (!said) return 403
    const key = hashed(said.id)
    const had = kept.murmurs[key]
    // Said again, or an older saying sent again by someone else: the newest stands.
    if (had && said.at <= had.at) return had.at === said.at ? 200 : 403
    if (!had && !within(added, address, newPerDay, DAY)) return 429
    const at = now()
    if (!had) stats?.counted('newMurmurs')
    forget(key)
    const mine = [...new Set(said.phones.map(hashed))]
    for (const phone of mine) phones.set(phone, (phones.get(phone) ?? 0) + 1)
    // A code's claim keeps the minutes it was first given: saying it again doesn't make it last.
    const claims = [...new Set(said.claims)].map((claim) => had?.claims.find((c) => c.claim === claim) ?? { claim, until: at + CLAIM_MS })
    kept.murmurs[key] = { until: at + VOUCH_MS, at: said.at, phones: mine, claims: claims.filter((c) => c.until > at) }
    save()
    return 200
  }

  /** A phone with a code: let in for a few minutes, once for each code. */
  function claim(asks: unknown): 200 | 403 {
    const { murmur, phone, proof } = (asks ?? {}) as Record<string, unknown>
    if (typeof murmur !== 'string' || typeof phone !== 'string' || typeof proof !== 'string') return 403
    if (!HASH.test(murmur) || !HASH.test(phone) || !HASH.test(proof)) return 403
    const at = now()
    const theirs = kept.murmurs[hashed(murmur)]
    const wanted = Buffer.from(claimOf(proof), 'hex')
    const found = theirs?.claims.find((c) => c.until > at && timingSafeEqual(Buffer.from(c.claim, 'hex'), wanted))
    if (!theirs || !found) {
      stats?.counted('refusedClaims')
      return 403
    }
    stats?.counted('claims')
    theirs.claims = theirs.claims.filter((c) => c !== found)
    kept.guests[hashed(phone)] = at + GUEST_MS
    save()
    return 200
  }

  const reply = (res: http.ServerResponse, status: number, value?: unknown, headers: Record<string, string> = {}) => {
    const text = value === undefined ? '' : typeof value === 'string' ? value : JSON.stringify(value)
    res.writeHead(status, { 'Content-Type': typeof value === 'string' ? 'text/plain; charset=utf-8' : 'application/json', 'Cache-Control': 'no-store', ...headers })
    res.end(text)
  }

  /** Whether it's a relay's door asking: it shows the secret. */
  function door(req: http.IncomingMessage) {
    const shown = Buffer.from(/^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? '')
    const secret = Buffer.from(options.secret)
    return shown.length === secret.length && timingSafeEqual(shown, secret)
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
      if (sent === undefined) return reply(res, 413, undefined, { Connection: 'close' })
      return stats.report(sent) ? reply(res, 200, { ok: true }) : reply(res, 400)
    }

    if (req.method !== 'POST' || (path !== '/vouch' && path !== '/claim')) return reply(res, 404)
    if (!within(asked, address, perMinute, 60_000)) return reply(res, 429, undefined, { 'Retry-After': '60' })
    const asks = await body(req)
    if (asks === undefined) return reply(res, 413, undefined, { Connection: 'close' })
    if (asks === null) return reply(res, 400)
    const status = path === '/vouch' ? vouch(asks, address) : claim(asks)
    if (status === 429) return reply(res, 429, undefined, { 'Retry-After': '3600' })
    return reply(res, status, status === 200 ? { ok: true } : undefined)
  }

  function stop() {
    clearInterval(pruning)
    if (saving) {
      clearTimeout(saving)
      write()
    }
  }

  return { handle, allowed, vouch, claim, prune, totals, stop }
}
