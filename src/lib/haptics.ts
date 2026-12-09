// Taps you can feel, by what they mean (docs/MOTION.md, "Haptics"). In Murmur's iPhone and Android apps they're the
// phone's own, asked for through the app's bridge (src/lib/native.ts); in a browser on Android, a few milliseconds of
// vibration; iOS Safari has no vibration API and desktops have nothing to buzz, so there they do nothing.
//
//   tick     something you did took hold: Send, Allow, a switch, Stop, Copy, Pin.
//   select   moving between choices: a segment, a model, a voice, a swipe crossing to its action.
//   soft     something arrived that you didn't do, while you watched: the reply in the chat on screen, a call ending.
//   medium   a connection made, or something that wants you: a call picking up, the agent asking in the chat on screen.
//   success  a setting-up moment done: an agent made, an app connected, signed in.
//   warning  refused, or it didn't work: a wrong password, a connection that failed.
//
// One moment, one tap: two within COALESCE_MS are one. Nothing while the page isn't in front. Arrivals (`arrival`) are
// quieter still: never while the person's hands are busy (a finger down, scrolling, typing), and never just after a
// tap they felt, which was that moment's.
//
// An app from before a kind existed plays its default for it, a light tap (iPhone) or a clock tick (Android): close
// enough for every kind here, so nothing is mapped by the app's version.

import { native } from '@/lib/native'

export type Haptic = 'tick' | 'select' | 'soft' | 'medium' | 'success' | 'warning'

/** Kinds that come to the person rather than from their hand: the rules for arrivals apply. */
export type Arrival = Extract<Haptic, 'soft' | 'medium' | 'warning'>

/** Android browsers: small enough to feel as a tap, distinct enough to tell apart. */
const patterns: Record<Haptic, number | number[]> = {
  select: 4,
  tick: 10,
  soft: 16,
  medium: 24,
  success: [8, 70, 12],
  warning: [14, 90, 14],
}

/** Two taps this close together are one moment: the second is dropped. */
export const COALESCE_MS = 60
/** An arrival this soon after a tap the person felt belongs to that tap's moment (a reply that came back at once). */
export const QUIET_MS = 1000
/** Hands this recently busy (a finger moving, a wheel, a key) are still busy. */
export const HANDS_MS = 600
/** A finger down longer than this was lifted somewhere the page didn't hear. */
const HELD_MS = 10_000

const android = typeof navigator !== 'undefined' && /android/i.test(navigator.userAgent)

let last = -Infinity
/** Fingers (or a mouse button) down on the page right now, and since when (a lift the page never heard expires). */
let down = 0
let downAt = -Infinity
/** When the person last scrolled or typed. */
let busy = -Infinity

if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  const opts = { capture: true, passive: true }
  const lift = () => (down = Math.max(0, down - 1))
  const moved = () => (busy = Date.now())
  document.addEventListener(
    'pointerdown',
    () => {
      down++
      downAt = Date.now()
    },
    opts,
  )
  document.addEventListener('pointerup', lift, opts)
  document.addEventListener('pointercancel', lift, opts)
  // Scrolling the person does (not the thread following a reply, which scrolls too), and typing.
  for (const type of ['touchmove', 'wheel', 'keydown', 'input']) document.addEventListener(type, moved, opts)
  // A touch that went with the page (a swipe to another app) never says it lifted.
  document.addEventListener('visibilitychange', () => (down = 0), opts)
}

const hidden = () => typeof document !== 'undefined' && document.visibilityState === 'hidden'

function play(kind: Haptic, now: number) {
  if (hidden() || now - last < COALESCE_MS) return false
  if (native) {
    try {
      // The app plays it whenever it lands, a moment after the tap that led to it included.
      native.haptic(kind)
    } catch {
      // A build of the app that can't: the moment passes without it.
      return false
    }
    last = now
    return true
  }
  // Browsers refuse (and log) vibration on a page nobody has touched yet. One that has may buzz for
  // what a touch led to, however long it took (a held row's menu, an agent that took a while to make).
  if (!android || !navigator.userActivation?.hasBeenActive || !navigator.vibrate) return false
  navigator.vibrate(patterns[kind])
  last = now
  return true
}

/** A tap for something the person did, or what it led to. Says whether it played. */
export function haptic(kind: Haptic = 'tick') {
  return play(kind, Date.now())
}

/**
 * A tap for something that came to the person while they watched: the reply in the chat on screen, the agent asking.
 * Not while their hands are busy, and not right after a tap they felt. Says whether it played.
 */
export function arrival(kind: Arrival) {
  const now = Date.now()
  const pressing = down > 0 && now - downAt < HELD_MS
  if (pressing || now - busy < HANDS_MS || now - last < QUIET_MS) return false
  return play(kind, now)
}
