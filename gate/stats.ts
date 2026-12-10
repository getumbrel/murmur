// How much Murmur's relays are used, a day at a time, for the dashboard (dash.ts).
// The list keeps it, beside who's allowed (registry.ts); each relay's door reports
// to it once a minute (door.ts).
//
// Only counts and totals, by UTC day: how many Murmurs and devices are vouched for,
// how many Murmurs are new, how many codes were used or turned away, the most
// connected at once across every relay, and for each relay how much it carried, how
// many it let in and turned away, the most it had connected at once, and how many
// packets it couldn't hand on. Never an id, scrambled or not, never an address,
// never a row for one Murmur or one device. Kept for 400 days.

import { readFileSync } from 'node:fs'
import { writeAtomicSync } from '../server/atomic-file.ts'

/**
 * What a relay's own numbers are called, as iroh-relay v1.6.0 says them on its
 * metrics address (iroh-relay/src/server/metrics.rs, group `relayserver`; iroh-metrics
 * writes a counter as `<group>_<name>_total`). All are counted since the relay started.
 */
export const RELAY_METRICS = {
  /** What devices sent through it. */
  bytesIn: 'relayserver_bytes_recv_total',
  /** What it passed on to devices: what it carried. */
  bytesOut: 'relayserver_bytes_sent_total',
  /** Connections it took, after its door said yes; and connections that ended. The difference is how many are connected. */
  accepts: 'relayserver_accepts_total',
  disconnects: 'relayserver_disconnects_total',
  /**
   * Meant to count each caller once a day, but each connection keeps its own tally
   * (iroh-relay src/server/client.rs, `ClientCounter` in each `Actor`), so it rises
   * with every connection, as `accepts` does. Kept, never shown as different callers.
   */
  uniqueClients: 'relayserver_unique_client_keys_total',
  rateLimitedBytes: 'relayserver_bytes_rx_ratelimited_total',
  rateLimitedConns: 'relayserver_conns_rx_ratelimited_total',
  /** Packets devices gave it to pass on; those it passed on; those it couldn't (nobody by that id connected to it, or they couldn't keep up). */
  packetsIn: 'relayserver_send_packets_recv_total',
  packetsOut: 'relayserver_send_packets_sent_total',
  packetsDropped: 'relayserver_send_packets_dropped_total',
} as const

export type Counter = keyof typeof RELAY_METRICS
const COUNTERS = Object.keys(RELAY_METRICS) as Counter[]
/** Counted since these were added. A day kept from before has none of them, which isn't the same as none happening. */
const LATER = ['packetsIn', 'packetsOut', 'packetsDropped'] as const satisfies readonly Counter[]
type Later = (typeof LATER)[number]
const isLater = (key: Counter): key is Later => (LATER as readonly Counter[]).includes(key)

export type RelayDay = Record<Exclude<Counter, Later>, number> & Partial<Record<Later, number>> & {
  /** The most it had connected at once. */
  peakConnected: number
  /** What its door said: let in, and turned away. */
  admitted: number
  turnedAway: number
}

export type Day = {
  /** `YYYY-MM-DD`, UTC. */
  day: string
  /** Vouched for, as last seen that day. */
  murmurs: number
  withDevices: number
  devices: number
  newMurmurs: number
  /** Codes used, and codes turned away. */
  claims: number
  refusedClaims: number
  /**
   * The most connected at once across every relay, as their reports added up at a
   * minute: what each relay last said, if it said so in the last few minutes.
   * A day kept from before this was counted has none.
   */
  peakConnected?: number
  perRelay: Record<string, RelayDay>
}

export type Totals = { murmurs: number; withDevices: number; devices: number }

/** What a door sends: its relay's counters as they stand, and its own answers since it last sent. */
export type Report = { relay: string; at: number; id?: string; connected?: number; counters?: Partial<Record<Counter, number>>; admitted?: number; turnedAway?: number }

type Last = { at: number; connected: number | null; counters: Partial<Record<Counter, number>>; reportId?: string }
type Kept = { days: Day[]; last: Record<string, Last> }

export const KEEP_DAYS = 400
/** A relay not heard from in this long is retired from `kept.last`. */
export const RETIRE_DAYS = 14
const NAME = /^[a-z0-9][a-z0-9-]{0,31}$/
const MOST_RELAYS = 16
const DAY_MS = 24 * 60 * 60_000
const RETIRE_MS = RETIRE_DAYS * DAY_MS
/** How recent a relay's word on how many are connected has to be to count towards everyone connected at once. The dashboard calls one quiet this long not heard from. */
export const FRESH_MS = 3 * 60_000

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10)
const count = (value: unknown) => (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined)

/** The relay's counters out of its metrics page (Prometheus text), by what we call them. */
export function readMetrics(text: string) {
  const wanted = new Map<string, Counter>(COUNTERS.map((key) => [RELAY_METRICS[key], key]))
  const found: Partial<Record<Counter, number>> = {}
  for (const line of text.split('\n')) {
    const match = /^([a-zA-Z_:][\w:]*)(?:\{[^}]*\})?\s+(\S+)/.exec(line.trim())
    const key = match && wanted.get(match[1])
    const value = match && Number(match[2])
    if (key && Number.isFinite(value) && value! >= 0) found[key] = (found[key] ?? 0) + Math.floor(value!)
  }
  return found
}

function emptyRelay(): RelayDay {
  return { ...(Object.fromEntries(COUNTERS.filter((key) => !isLater(key)).map((key) => [key, 0])) as Record<Exclude<Counter, Later>, number>), peakConnected: 0, admitted: 0, turnedAway: 0 }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export type StatsOptions = { file?: string; now?: () => number }

export function createStats(options: StatsOptions = {}) {
  const now = options.now ?? Date.now
  let lastWritten = ''
  let kept: Kept = load()
  let totals: (() => Totals) | undefined
  let saving: ReturnType<typeof setTimeout> | undefined

  function load(): Kept {
    if (!options.file) return { days: [], last: {} }
    try {
      const raw = readFileSync(options.file, 'utf8')
      const saved = JSON.parse(raw) as Partial<Kept>
      // A file from before a number was counted loads as it is: what it lacks is left out, not taken as zero.
      const days = (Array.isArray(saved.days) ? saved.days : []).filter((d) => isObject(d) && typeof d.day === 'string' && isObject(d.perRelay))
      const loaded: Kept = { days, last: isObject(saved.last) ? saved.last : {} }
      lastWritten = JSON.stringify(loaded)
      return loaded
    } catch {
      return { days: [], last: {} }
    }
  }

  function write() {
    saving = undefined
    if (!options.file) return
    const serialized = JSON.stringify(kept)
    if (serialized === lastWritten) return
    try {
      writeAtomicSync(options.file, serialized, 0o600)
      lastWritten = serialized
    } catch (error) {
      console.warn(`Murmur gate: couldn’t save the numbers (${(error as Error).message}).`)
    }
  }

  function save() {
    if (!options.file) return
    saving ??= setTimeout(write, 5000)
    saving.unref?.()
  }

  /** Drops relays that haven't reported in RETIRE_DAYS so retired names don't linger forever. */
  function pruneRelays(at: number) {
    let changed = false
    for (const [name, last] of Object.entries(kept.last)) {
      if (at - last.at > RETIRE_MS) {
        delete kept.last[name]
        changed = true
      }
    }
    return changed
  }

  /** Today's row, started if it's a new day (and the oldest let go). It carries today's totals as they stand. */
  function today() {
    const at = now()
    let changed = pruneRelays(at)
    const day = dayOf(at)
    let row = kept.days.find((d) => d.day === day)
    if (!row) {
      const prev = kept.days.at(-1)
      row = { day, murmurs: prev?.murmurs ?? 0, withDevices: prev?.withDevices ?? 0, devices: prev?.devices ?? 0, newMurmurs: 0, claims: 0, refusedClaims: 0, perRelay: {} }
      kept.days.push(row)
      kept.days.sort((a, b) => a.day.localeCompare(b.day))
      const oldest = dayOf(at - (KEEP_DAYS - 1) * DAY_MS)
      kept.days = kept.days.filter((d) => d.day >= oldest)
      changed = true
    }
    if (totals) {
      const next = totals()
      if (row.murmurs !== next.murmurs || row.withDevices !== next.withDevices || row.devices !== next.devices) {
        Object.assign(row, next)
        changed = true
      }
    }
    return { row, changed }
  }

  /** Who's vouched for right now: the list says (registry.ts). */
  function track(said: () => Totals) {
    totals = said
  }

  /** Something the list saw happen today. */
  function counted(what: 'newMurmurs' | 'claims' | 'refusedClaims') {
    today().row[what]++
    save()
  }

  /** A door's report. False when it isn't one. */
  function report(sent: unknown) {
    const { relay, at, id, connected, counters, admitted, turnedAway } = (sent ?? {}) as Record<string, unknown>
    if (typeof relay !== 'string' || !NAME.test(relay) || count(at) === undefined) return false
    const { row } = today()
    if (!kept.last[relay] && Object.keys(kept.last).length >= MOST_RELAYS) return false
    const mine = (row.perRelay[relay] ??= emptyRelay())
    const last = (kept.last[relay] ??= { at: 0, connected: null, counters: {} })
    const given = (counters && typeof counters === 'object' ? counters : {}) as Record<string, unknown>
    for (const key of COUNTERS) {
      const value = count(given[key])
      if (value === undefined) continue
      if (isLater(key)) mine[key] ??= 0
      const before = last.counters[key]
      // The first we hear of a counter is where it starts; lower than before, the relay restarted and it counts from zero.
      if (before !== undefined) mine[key]! += value >= before ? value - before : value
      last.counters[key] = value
    }
    const current = count(connected) ?? null
    if (current !== null) mine.peakConnected = Math.max(mine.peakConnected, current)
    const reportId = typeof id === 'string' && id.length > 0 && id.length <= 64 ? id : undefined
    const duplicate = Boolean(reportId && last.reportId === reportId)
    if (!duplicate) {
      mine.admitted += count(admitted) ?? 0
      mine.turnedAway += count(turnedAway) ?? 0
      if (reportId) last.reportId = reportId
    }
    last.at = now()
    last.connected = current
    // Everyone connected at once: what each relay last said, if it's said so lately. Each relay's
    // word is up to a minute old, and one connected to two relays is counted on both.
    const fresh = Object.values(kept.last).filter((l) => l.connected !== null && now() - l.at <= FRESH_MS)
    if (fresh.length) row.peakConnected = Math.max(row.peakConnected ?? 0, fresh.reduce((n, l) => n + l.connected!, 0))
    save()
    return true
  }

  /** Every day kept, oldest first, and when each relay was last heard from and how many it had connected. */
  function snapshot() {
    today()
    const relays = Object.fromEntries(Object.entries(kept.last).map(([name, last]) => [name, { at: last.at, connected: last.connected }]))
    return { now: now(), days: kept.days, relays }
  }

  // Today's totals are written down once a minute when anything changed, so a quiet day still has its row without thrashing disk.
  const ticking = setInterval(() => {
    if (today().changed) save()
  }, 60_000)
  ticking.unref?.()

  function stop() {
    clearInterval(ticking)
    if (saving) {
      clearTimeout(saving)
      write()
    }
  }

  return { track, counted, report, snapshot, stop }
}

export type Stats = ReturnType<typeof createStats>
