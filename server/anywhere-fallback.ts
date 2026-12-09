// When none of Murmur's own relays can be reached (docs/ANYWHERE.md, "When
// Murmur's relays are out of reach").
//
// Murmur's server uses the three relays Umbrel runs, and the library moves
// between them by itself, so one of them failing is nothing to do here. All
// three failing at once is: a lapsed account, a name that no longer resolves,
// a bad config. Then, after a while, the library's makers' public relays are
// added to the ones the endpoint may use, and once Murmur's own answer again,
// steadily, they're taken away. They're never simply in the list: the library
// picks the quickest relay, so every Murmur would be on them every day, and
// they're for hobby use, with a limit on how much each one carries.
//
// A machine with no internet at all has none of Murmur's relays at home
// either. So before it falls back it asks, and falls back only when a public
// relay answers and either none of Murmur's own does, or they've answered at
// every look for two minutes and still none has become home (they're up, but
// turning this one away: the gate's list is down, say, and a new Murmur can't
// be vouched for). When nothing answers, the network is down, and it asks
// again next time.
//
// The apps follow the same rule (MurmurKit's Fallback.swift, the relay's
// Fallback.kt), though they don't need to for the two to meet: a phone finds
// a Murmur on any relay through the lookup by id, whatever relays it uses
// itself.

import type { Endpoint } from './anywhere.ts'

export const FALLBACK = {
  /** How long none of Murmur's own relays is the endpoint's home before the public ones are added. */
  downMs: 2 * 60_000,
  /** How long Murmur's own must answer, every time they're asked, before the public ones are let go. */
  upMs: 3 * 60_000,
  /** The most that wait grows to, each time going back didn't last. */
  upMostMs: 60 * 60_000,
  /** How long Murmur's own have to stay home after going back for it to have lasted. */
  heldMs: 10 * 60_000,
  /** How often it looks, and, when it's about to fall back or while the public ones are in use, asks whether relays answer. */
  everyMs: 30_000,
}

export type Times = typeof FALLBACK
export type Step = 'fall back' | 'go back' | null

/** A relay's host, without the dot the library sometimes ends one with ("relay.example." is "relay.example"). */
const hostOf = (relay: string) => {
  try {
    return new URL(relay).hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return null
  }
}

/** Whether a relay is one of `ours`. */
export const isOurs = (relay: string, ours: string[]) => {
  const host = hostOf(relay)
  return !!host && ours.some((own) => hostOf(own) === host)
}

/** Whether two lists name the same relays, in any order and spelling. */
export const sameRelays = (a: string[] | null, b: string[]) =>
  !!a && a.length === b.length && a.every((relay) => isOurs(relay, b))

/**
 * The rule, with no clock or network of its own: it's told what the endpoint's home is, what asking the relays found,
 * and the time, and says what to do. It starts with nothing home yet, as an endpoint does.
 */
export function fallback(ours: string[], now: number, times: Times = FALLBACK) {
  /** The public relays are in use. */
  let using = false
  /** One of ours is home right now; since when none has been. */
  let ourHome = false
  let lostSince: number | null = now
  /** Since when ours have answered every time they were asked (while the public ones are in use). */
  let answeringSince: number | null = null
  /** When it last went back, until that has lasted; and how long ours must answer before going back. */
  let backAt: number | null = null
  let patience = times.upMs
  /** What asking found when it was last due to fall back: a reason to, and a public relay that answered. */
  let confirmed = false
  /** Since when ours have answered at every look while it was due, with none of them home (they're turning it away). */
  let refusedSince: number | null = null

  /** It would fall back now, if asking the relays says it's ours that are out of reach and not the network. */
  const due = (at: number) => !using && lostSince !== null && at - lostSince >= times.downMs

  return {
    get using() {
      return using
    },
    /** The relays the endpoint is at home on now. */
    home(relays: string[], at: number) {
      ourHome = relays.some((relay) => isOurs(relay, ours))
      if (ourHome) {
        lostSince = null
        refusedSince = null
      } else lostSince ??= at
    },
    /** Whether any of ours answered just now, while the public ones are in use. */
    answered(yes: boolean, at: number) {
      answeringSince = yes ? (answeringSince ?? at) : null
    },
    due,
    /** What asking found, when it was due: whether any of ours answered, and whether any public one did. */
    checked(own: boolean, anyPublic: boolean, at: number) {
      refusedSince = own ? (refusedSince ?? at) : null
      // None of ours answers; or they do, and have at every look for two minutes, and none has become home.
      confirmed = anyPublic && (!own || at - refusedSince! >= times.downMs)
    },
    /** What to do now, if anything. */
    step(at: number): Step {
      if (!using && backAt !== null && ourHome && at - backAt >= times.heldMs) {
        backAt = null
        patience = times.upMs
      }
      // (Asked afresh each time: nothing answering is a network that's down, which is no reason, and still counts as lost.)
      const fallBack = confirmed && due(at)
      confirmed = false
      if (fallBack) {
        using = true
        answeringSince = null
        refusedSince = null
        // Going back didn't last (ours stopped answering, or answer but still won't carry it): it waits longer next time.
        if (backAt !== null) patience = Math.min(patience * 2, times.upMostMs)
        backAt = null
        return 'fall back'
      }
      if (using && answeringSince !== null && at - answeringSince >= patience) {
        using = false
        answeringSince = null
        backAt = at
        // Ours have as long again to become home before it falls back once more.
        lostSince = ourHome ? null : at
        refusedSince = null
        return 'go back'
      }
      return null
    },
  }
}

/** Whether a relay answers its own probe (`/ping`, which the library asks too), soon. */
export async function answers(relay: string) {
  try {
    const res = await fetch(new URL('ping', relay), { signal: AbortSignal.timeout(5000) })
    await res.body?.cancel()
    return res.ok
  } catch {
    return false
  }
}

const FELL_BACK =
  'Murmur: none of Murmur’s relays can be reached; Anywhere is using the public ones as well until they can.'
const WENT_BACK = 'Murmur: Murmur’s relays answer again; Anywhere has stopped using the public ones.'

/** One that's well known, where the library's own list of public relays can't be had. */
export const A_PUBLIC_RELAY = 'https://euc1-1.relay.n0.iroh.link./'

const anyAnswers = async (relays: string[], probe: (relay: string) => Promise<boolean>) =>
  (await Promise.all(relays.map(probe))).some(Boolean)

/**
 * Keeps to the rule for an endpoint that uses `ours`: watches its home, asks the relays whether they answer when it's
 * about to fall back and while the public relays are in use, and adds or takes away the public ones. Connections stay as they are either way: the endpoint
 * isn't rebuilt. Returns how to stop.
 */
export function mind(endpoint: Endpoint, ours: string[], { probe = answers, times = FALLBACK } = {}) {
  const rule = fallback(ours, Date.now(), times)
  const unwatch = endpoint.watchHome((relays) => rule.home(relays, Date.now()))
  let stopped = false
  let looking = false
  async function look() {
    if (looking || stopped) return
    looking = true
    try {
      if (rule.using) rule.answered(await anyAnswers(ours, probe), Date.now())
      else if (rule.due(Date.now())) {
        const spare = endpoint.publicRelays()
        const [own, open] = await Promise.all([
          anyAnswers(ours, probe),
          anyAnswers(spare.length ? spare : [A_PUBLIC_RELAY], probe),
        ])
        rule.checked(own, open, Date.now())
      }
      if (stopped) return
      const step = rule.step(Date.now())
      if (step === 'fall back') console.warn(FELL_BACK)
      if (step === 'go back') console.log(WENT_BACK)
      if (step) await endpoint.usePublic(step === 'fall back')
    } catch {
      // Closed under it: it's being stopped.
    } finally {
      looking = false
    }
  }
  const timer = setInterval(() => void look(), times.everyMs)
  timer.unref?.()
  return () => {
    stopped = true
    clearInterval(timer)
    unwatch()
  }
}
