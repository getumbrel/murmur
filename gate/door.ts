// A relay's own doorkeeper: what the relay asks about everyone who connects
// (its `access.http`: a POST naming the caller's id, answered "true" or not).
// One runs beside each relay, on the same machine, and asks the gate's list
// (registry.ts) in turn.
//
// It remembers what it was told, on disk too, so the list being out of reach
// changes nothing for anyone already let in: they're let in on what was last
// known, for as long as a Murmur's word lasts. Only someone new waits. A no
// is remembered for a few seconds, which is how long a phone with a fresh
// code might be ahead of the list.
//
// Given its relay's name, it also tells the list once a minute how much the
// relay is used (stats.ts): the relay's own counters, read off its metrics
// address on this machine, and how many it said yes and no to. Counts only.
// If that fails it's tried again the next minute, and it never holds up an answer.

import type http from 'node:http'
import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { writeAtomicSync } from '../server/atomic-file.ts'
import { hashed } from '../server/vouch.ts'
import { readMetrics } from './stats.ts'

export type DoorOptions = {
  /** The gate's list, and what to show it. */
  registry: string
  secret: string
  /** Where what's known is kept between restarts. */
  file?: string
  now?: () => number
  ask?: typeof fetch
  /** This relay's name, to tell the list how much it's used; and where the relay shows its counters (`http://127.0.0.1:9090/metrics`). */
  relay?: string
  metrics?: string
  /** Hard caps on cached entries (defaults below; overridable in tests). */
  maxYes?: number
  maxNo?: number
}

/** How often the list is told how much the relay is used. */
export const REPORT_MS = 60_000

/** A yes is taken as good for this long before the list is asked again. */
export const FRESH_MS = 60 * 60_000
/** With the list out of reach, a yes stands this long: as long as a Murmur's own word does. */
export const STALE_MS = 35 * 24 * 60 * 60_000
/** A no, before asking again. */
export const NO_MS = 5_000
/** Circuit-breaker cooldown after consecutive registry failures so reconnects don't each stall for ASK_MS. */
export const COOLDOWN_MS = 15_000
export const MAX_YES = 200_000
export const MAX_NO = 10_000
const FAIL_THRESHOLD = 3
const ASK_MS = 4_000
const ID = /^[0-9a-f]{64}$/
const HASH = /^[0-9a-f]{64}$/

type PendingReport = { id: string; admitted: number; turnedAway: number }

export function createDoor(options: DoorOptions) {
  const now = options.now ?? Date.now
  const ask = options.ask ?? fetch
  const maxYes = options.maxYes ?? MAX_YES
  const maxNo = options.maxNo ?? MAX_NO
  /** When each was last said yes to, by its scrambled id. */
  const yes = new Map<string, number>(load())
  const no = new Map<string, number>()
  const asking = new Map<string, Promise<boolean | null>>()
  let saving: ReturnType<typeof setTimeout> | undefined
  /** Circuit breaker for an unreachable registry. */
  let failures = 0
  let openUntil = 0
  /** Answers given since the list was last told, plus any unacknowledged batch being retried idempotently. */
  let admitted = 0
  let turnedAway = 0
  let pending: PendingReport | null = null
  let reporting = false

  function load(): [string, number][] {
    if (!options.file) return []
    try {
      const at = now()
      const entries = Object.entries(JSON.parse(readFileSync(options.file, 'utf8')) as Record<string, unknown>)
      return entries
        .filter((entry): entry is [string, number] => HASH.test(entry[0]) && typeof entry[1] === 'number' && Number.isFinite(entry[1]) && at - entry[1] <= STALE_MS)
        .slice(-maxYes)
    } catch {
      return []
    }
  }

  function prune() {
    const at = now()
    for (const [hash, when] of yes) if (at - when > STALE_MS) yes.delete(hash)
    for (const [hash, when] of no) if (at - when >= NO_MS) no.delete(hash)
  }

  const pruning = setInterval(prune, 60_000)
  pruning.unref?.()

  function write() {
    saving = undefined
    prune()
    if (!options.file) return
    try {
      writeAtomicSync(options.file, JSON.stringify(Object.fromEntries(yes)), 0o600)
    } catch (error) {
      console.warn(`Murmur gate: couldn’t save what the door knows (${(error as Error).message}).`)
    }
  }

  function rememberYes(hash: string, at: number) {
    yes.delete(hash)
    yes.set(hash, at)
    if (yes.size > maxYes) {
      prune()
      while (yes.size > maxYes) {
        const oldest = yes.keys().next().value
        if (oldest === undefined) break
        yes.delete(oldest)
      }
    }
  }

  function rememberNo(hash: string, at: number) {
    no.delete(hash)
    no.set(hash, at)
    while (no.size > maxNo) {
      const oldest = no.keys().next().value
      if (oldest === undefined) break
      no.delete(oldest)
    }
  }

  /** What the list says, or null when it can't be asked. One asking at a time for each. */
  function listSays(hash: string) {
    if (now() < openUntil) return Promise.resolve(null)
    let going = asking.get(hash)
    if (!going) {
      going = ask(`${options.registry.replace(/\/$/, '')}/allowed/${hash}`, {
        headers: { Authorization: `Bearer ${options.secret}` },
        redirect: 'manual',
        signal: AbortSignal.timeout(ASK_MS),
      })
        .then(async (res) => (res.ok ? ((await res.json()) as { allowed?: unknown }).allowed === true : null))
        .catch(() => null)
        .then((result) => {
          if (result === null) {
            failures++
            if (failures >= FAIL_THRESHOLD) openUntil = now() + COOLDOWN_MS
          } else {
            failures = 0
            openUntil = 0
          }
          return result
        })
        .finally(() => asking.delete(hash))
      asking.set(hash, going)
    }
    return going
  }

  async function allowed(id: string) {
    if (!ID.test(id)) return false
    const hash = hashed(id)
    const at = now()
    const known = yes.get(hash)
    if (known !== undefined && at - known < FRESH_MS) return true
    if (at - (no.get(hash) ?? -Infinity) < NO_MS) return false
    const said = await listSays(hash)
    if (said === null) return known !== undefined && at - known < STALE_MS
    if (said) {
      rememberYes(hash, now())
      no.delete(hash)
    } else {
      yes.delete(hash)
      rememberNo(hash, now())
    }
    if (said || known !== undefined) {
      saving ??= setTimeout(write, 5000)
      saving.unref?.()
    }
    return said
  }

  /** The relay's question: who's at the door is in the header it sends. */
  async function handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const id = String(req.headers['x-iroh-endpoint-id'] ?? '').toLowerCase()
    req.resume()
    const ok = req.method === 'POST' && (await allowed(id))
    if (ok) admitted++
    else turnedAway++
    res.writeHead(ok ? 200 : 403, { 'Content-Type': 'text/plain' }).end(ok ? 'true' : 'false')
  }

  async function sendReport(payload: Record<string, unknown>) {
    const res = await ask(`${options.registry.replace(/\/$/, '')}/report`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${options.secret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(ASK_MS),
    })
    await res.body?.cancel().catch(() => {})
    return res.ok
  }

  /**
   * Tells the list how much the relay is used. Quietly does nothing when it can't,
   * and retries an unacknowledged batch with the same id so a timeout after the
   * list processed it never double-counts answers.
   */
  async function report() {
    if (!options.relay || reporting) return
    reporting = true
    try {
      let counters: ReturnType<typeof readMetrics> | undefined
      if (options.metrics) {
        try {
          const res = await ask(options.metrics, { redirect: 'manual', signal: AbortSignal.timeout(ASK_MS) })
          if (res.ok) counters = readMetrics(await res.text())
          else await res.body?.cancel().catch(() => {})
        } catch {}
      }
      const connected = counters?.accepts !== undefined && counters.disconnects !== undefined ? Math.max(0, counters.accepts - counters.disconnects) : undefined

      // Retry any previously unacknowledged batch first with its original id.
      if (pending) {
        const hasNew = admitted > 0 || turnedAway > 0
        const ok = await sendReport({
          relay: options.relay,
          at: now(),
          id: pending.id,
          ...(hasNew ? {} : { connected, counters }),
          admitted: pending.admitted,
          turnedAway: pending.turnedAway,
        })
        if (!ok) return
        pending = null
        // If there were no newer counts, we already sent connected + counters above.
        if (!hasNew) return
      }

      const batch: PendingReport = { id: randomBytes(8).toString('hex'), admitted, turnedAway }
      admitted -= batch.admitted
      turnedAway -= batch.turnedAway
      pending = batch
      const ok = await sendReport({
        relay: options.relay,
        at: now(),
        id: batch.id,
        connected,
        counters,
        admitted: batch.admitted,
        turnedAway: batch.turnedAway,
      })
      if (ok) pending = null
    } catch {
      // Unreachable or timed out: `pending` stays queued for the next report with the same id.
    } finally {
      reporting = false
    }
  }
  const reports = options.relay ? setInterval(() => void report(), REPORT_MS) : undefined
  reports?.unref?.()

  function stop() {
    clearInterval(pruning)
    if (reports) clearInterval(reports)
    if (saving) {
      clearTimeout(saving)
      write()
    }
  }

  return { handle, allowed, report, prune, stop }
}
