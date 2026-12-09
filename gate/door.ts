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
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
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
}

/** How often the list is told how much the relay is used. */
export const REPORT_MS = 60_000

/** A yes is taken as good for this long before the list is asked again. */
export const FRESH_MS = 60 * 60_000
/** With the list out of reach, a yes stands this long: as long as a Murmur's own word does. */
export const STALE_MS = 35 * 24 * 60 * 60_000
/** A no, before asking again. */
export const NO_MS = 5_000
const ASK_MS = 4_000
const ID = /^[0-9a-f]{64}$/

export function createDoor(options: DoorOptions) {
  const now = options.now ?? Date.now
  const ask = options.ask ?? fetch
  /** When each was last said yes to, by its scrambled id. */
  const yes = new Map<string, number>(load())
  const no = new Map<string, number>()
  const asking = new Map<string, Promise<boolean | null>>()
  let saving: ReturnType<typeof setTimeout> | undefined
  /** Answers given since the list was last told. */
  let admitted = 0
  let turnedAway = 0
  let reporting = false

  function load(): [string, number][] {
    try {
      return Object.entries(JSON.parse(readFileSync(options.file!, 'utf8')) as Record<string, number>)
    } catch {
      return []
    }
  }

  function write() {
    saving = undefined
    if (!options.file) return
    const at = now()
    for (const [hash, when] of yes) if (at - when > STALE_MS) yes.delete(hash)
    try {
      mkdirSync(dirname(options.file), { recursive: true, mode: 0o700 })
      const tmp = `${options.file}.${process.pid}.tmp`
      writeFileSync(tmp, JSON.stringify(Object.fromEntries(yes)), { mode: 0o600 })
      chmodSync(tmp, 0o600)
      renameSync(tmp, options.file)
    } catch (error) {
      console.warn(`Murmur gate: couldn’t save what the door knows (${(error as Error).message}).`)
    }
  }

  /** What the list says, or null when it can't be asked. One asking at a time for each. */
  function listSays(hash: string) {
    let going = asking.get(hash)
    if (!going) {
      going = ask(`${options.registry.replace(/\/$/, '')}/allowed/${hash}`, { headers: { Authorization: `Bearer ${options.secret}` }, signal: AbortSignal.timeout(ASK_MS) })
        .then(async (res) => (res.ok ? ((await res.json()) as { allowed?: unknown }).allowed === true : null))
        .catch(() => null)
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
      yes.set(hash, now())
      no.delete(hash)
    } else {
      yes.delete(hash)
      no.set(hash, now())
      if (no.size > 10_000) no.clear()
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

  /** Tells the list how much the relay is used. Quietly does nothing when it can't, and the next try sends what this one didn't. */
  async function report() {
    if (!options.relay || reporting) return
    reporting = true
    try {
      let counters: ReturnType<typeof readMetrics> | undefined
      if (options.metrics) {
        try {
          const res = await ask(options.metrics, { signal: AbortSignal.timeout(ASK_MS) })
          if (res.ok) counters = readMetrics(await res.text())
        } catch {}
      }
      const [yes, no] = [admitted, turnedAway]
      const connected = counters?.accepts !== undefined && counters.disconnects !== undefined ? Math.max(0, counters.accepts - counters.disconnects) : undefined
      const sent = { relay: options.relay, at: now(), connected, counters, admitted: yes, turnedAway: no }
      const res = await ask(`${options.registry.replace(/\/$/, '')}/report`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${options.secret}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(sent),
        signal: AbortSignal.timeout(ASK_MS),
      })
      if (res.ok) {
        admitted -= yes
        turnedAway -= no
      }
    } catch {
    } finally {
      reporting = false
    }
  }
  const reports = options.relay ? setInterval(() => void report(), REPORT_MS) : undefined
  reports?.unref?.()

  function stop() {
    if (reports) clearInterval(reports)
    if (saving) {
      clearTimeout(saving)
      write()
    }
  }

  return { handle, allowed, report, stop }
}
