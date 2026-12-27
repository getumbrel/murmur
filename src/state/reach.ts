// What's out of reach, when something is. Murmur talks to its own server,
// which talks to each Hermes, so four things can be away, and each wants its
// own words: this device has no connection, Murmur's server doesn't answer
// (the phone has left home, the Umbrel is off), a sign-in stands in front of
// Murmur and this browser's has run out (umbrelOS's does after a week), or
// Murmur is there and Hermes isn't.
//
// The first three take every agent with them, and so does the last when no
// Hermes answers. With several, one Hermes away on its own is only its own
// agents' business: they doze off where they are and the rest carry on
// (`useAwayOn`, features/connection/unreachable.ts).
//
// While anything is, the Buddies sleep, the island says which (screens/
// connection-banner.tsx), and chats show as they were last seen (state/kept.ts).
//
// A Hermes that Murmur is restarting isn't away: the island says it's
// restarting, for as long as that takes (hermes/restarts.ts).

import { useEffect, useState, useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { gateway, stateOfAll, useAway as useHermesAway, useConnection } from '@/hermes/gateway'
import { hermesIds, onHermesIds } from '@/hermes/instance'
import { everyHermes } from '@/hermes/kept'
import { UNANSWERED } from '@/hermes/rest'
import { isRestarting, noteRestarts, useRestarting } from '@/hermes/restarts'
import { openedKept } from '@/lib/keep-app'
import { isNative } from '@/lib/native'
import { useVisible } from '@/lib/use-visible'

export type Away = 'offline' | 'murmur' | 'signed-out' | 'hermes'

/** Whether it's Murmur itself that's out of reach, or anything is: then no Hermes is to blame. */
export const murmurAway = (away: Away | undefined) => !!away && away !== 'hermes'

const online = () => typeof navigator === 'undefined' || navigator.onLine !== false
const seen = () => document.visibilityState === 'visible'

/**
 * `away` is set once it's worth saying: at once when the page itself came
 * from the device because the server didn't answer, a moment after the
 * connection drops when the device or Murmur is out of reach, and after the
 * few seconds a restart takes when it's only Hermes. A connection that drops
 * while the page isn't on screen (the phone sleeps) gets its moment once it is.
 */
export const useReach = create<{ away?: Away }>(() => ({ away: startsAway() }))

/**
 * In a browser the saved page opens only because the server didn't answer. Murmur's app opens it sooner than that,
 * while its way to Murmur is still being made, so there it says nothing by itself: the connection says so if it
 * doesn't come up, a moment later, like any other drop.
 */
function startsAway(): Away | undefined {
  if (!openedKept) return undefined
  if (!online()) return 'offline'
  return isNative ? undefined : 'murmur'
}

/** What's out of reach for every agent right now, if anything. */
export const useAway = () => useReach((s) => s.away)
const away = () => useReach.getState().away

const several = () => hermesIds().length > 1

/** What's out of reach for one Hermes's agents: whatever is for all of them, or, with several, that Hermes alone. */
export const awayFor = (all: Away | undefined, alone: boolean, many: boolean, restarting: boolean): Away | undefined =>
  all ?? (alone && many && !restarting ? 'hermes' : undefined)

export const useAwayOn = (hermes: string | null | undefined) =>
  awayFor(useAway(), useHermesAway(hermes), useSyncExternalStore(onHermesIds, several), useRestarting(hermes))

/** Whether any Hermes has ever been reached on this page. */
const everOpened = () => everyHermes().some((hermes) => useConnection.getState(hermes).everOpened)

/** Blips shorter than this are never mentioned. A phone that slept is mostly back within two seconds. */
export const BLIP_MS = 2500
/** Whether something has been out of reach for longer than that, with someone looking all the while. */
export function usePastBlip(lost: boolean) {
  const seen = useVisible()
  const [past, setPast] = useState(false)
  useEffect(() => {
    if (!lost || !seen) return
    const timer = setTimeout(() => setPast(true), BLIP_MS)
    return () => {
      clearTimeout(timer)
      setPast(false)
    }
  }, [lost, seen])
  return past
}
/** How long Hermes alone may be away before it's said: longer once it has been reached, as a restart is likelier. */
const hermesPatience = (everOpened: boolean) => (everOpened ? 12_000 : 6000)
const LOOK_AGAIN_MS = 8000

/** Asks Murmur's server the smallest thing it answers, to tell which side of it the trouble is. */
async function whatsAway(): Promise<Away> {
  if (!online()) return 'offline'
  try {
    const res = await fetch('/murmur/session', { cache: 'no-store', redirect: 'manual', signal: AbortSignal.timeout(4000) })
    // Murmur answers this to anyone and never sends it elsewhere: being sent on, or turned down, is a sign-in in front of it.
    if (res.type === 'opaqueredirect' || res.status === 401) return 'signed-out'
    // Something in front of Murmur answering for it (a proxy's error page) isn't Murmur.
    if (!res.ok) return 'murmur'
    // Which Hermes Murmur is restarting, from whichever page asked.
    noteRestarts(((await res.json().catch(() => null)) as { restarting?: unknown } | null)?.restarting)
    return 'hermes'
  } catch {
    return online() ? 'murmur' : 'offline'
  }
}

let wired = false

/** Follows the connections to Hermes; mount once, before they're dialled. */
export function wireReach() {
  if (wired) return
  wired = true
  /** Since when it has been down, as far as anyone could see; 0 while it's up (or not dialled yet). */
  let since = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let looks = 0
  const say = (next?: Away) => {
    if (useReach.getState().away !== next) useReach.setState({ away: next })
  }
  /** (What's still being asked no longer counts.) */
  const lookIn = (ms: number) => {
    looks++
    clearTimeout(timer)
    timer = setTimeout(look, ms)
  }
  async function look() {
    clearTimeout(timer)
    if (!since || !seen()) return
    const mine = ++looks
    const found = await whatsAway()
    if (mine !== looks || !since) return
    // Murmur answers again: its Hermes gets as long to do the same as after any drop.
    if (found === 'hermes' && murmurAway(away())) {
      since = Date.now()
      say(undefined)
    }
    const waited = Date.now() - since
    // Every Hermes restarting is nothing away: the island says so, and this looks again until it's back.
    const restarting = found === 'hermes' && everyHermes().every(isRestarting)
    const patience = restarting ? Infinity : found === 'hermes' && !away() ? hermesPatience(everOpened()) : 0
    if (waited >= patience) say(found)
    lookIn(waited < patience && !restarting ? patience - waited : LOOK_AGAIN_MS)
  }
  // Every Hermes as one: down while none is open and one is being dialled.
  const follow = () => {
    const state = stateOfAll()
    if (state !== 'down') {
      since = 0
      looks++
      clearTimeout(timer)
      // Not dialled yet: what the page knew when it opened still stands.
      if (state === 'open') say(undefined)
    } else if (!since) {
      since = Date.now()
      lookIn(away() || !online() ? 0 : BLIP_MS)
    }
  }
  follow()
  gateway.onState(follow)
  onHermesIds(follow)
  /** The network is back, or someone is: the connection may well be too, in a moment. */
  const back = () => {
    if (!since) return
    since = Date.now()
    lookIn(BLIP_MS)
  }
  /**
   * Requests go unanswered while the connection stands: it was made before the sign-in ran out, and some never close it.
   * Only that is said here, until Murmur answers again. Anything else, the connection says itself.
   */
  let doubting = false
  const doubt = async () => {
    if (doubting) return
    doubting = true
    while (!since && stateOfAll() === 'open') {
      const signedOut = (await whatsAway()) === 'signed-out'
      if (since || (!signedOut && !away())) break
      say(signedOut ? 'signed-out' : undefined)
      if (!signedOut) break
      await new Promise((resolve) => setTimeout(resolve, LOOK_AGAIN_MS))
    }
    doubting = false
  }
  window.addEventListener(UNANSWERED, () => void doubt())
  window.addEventListener('offline', () => void look())
  window.addEventListener('online', back)
  document.addEventListener('visibilitychange', () => seen() && back())
}
