// Compact, Messages-style times for list rows: "now", "4m", "3h", "Yesterday",
// "Tue", "12 Oct". A row's time keeps itself true (`useTimeLabel`): the list
// around it doesn't render again for a minute to pass.

import { useSyncExternalStore } from 'react'

const day = (t: number) => new Date(t).setHours(0, 0, 0, 0)

// ── Formats ─────────────────────────────────────────────────────────────────
// `toLocaleDateString` builds a formatter every time it's called, which costs more than everything else
// a row does: a list of three hundred chats paid for three hundred of them whenever it rendered. One of
// each is kept instead. A formatter holds the time zone it was made in, so they're made again when the
// device's clock moves to another (a flight, the clocks changing).

const formats = new Map<string, Intl.DateTimeFormat>()
let madeAt: number | undefined

function format(name: string, options: Intl.DateTimeFormatOptions, at: number) {
  const offset = new Date().getTimezoneOffset()
  if (offset !== madeAt) {
    formats.clear()
    madeAt = offset
  }
  let made = formats.get(name)
  if (!made) formats.set(name, (made = new Intl.DateTimeFormat(undefined, options)))
  return made.format(at)
}

const weekday = (at: number, long = false) =>
  long ? format('weekday', { weekday: 'long' }, at) : format('wkd', { weekday: 'short' }, at)
const date = (at: number, year: boolean) =>
  year
    ? format('date+year', { day: 'numeric', month: 'short', year: 'numeric' }, at)
    : format('date', { day: 'numeric', month: 'short' }, at)

/** "14:05", the way the device writes it (as `clock` in features/chat/times.ts does, from a kept formatter). */
export const clockTime = (at: number) => format('clock', { hour: 'numeric', minute: '2-digit' }, at)

export function shortTime(at: number, now = Date.now()) {
  if (!at) return ''
  const mins = Math.floor((now - at) / 60_000)
  if (mins < 1) return 'now'
  if (mins < 60) return `${mins}m`
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  if (days === 0) return `${Math.floor(mins / 60)}h`
  if (days === 1) return 'Yesterday'
  if (days < 7) return weekday(at)
  return date(at, new Date(at).getFullYear() !== new Date(now).getFullYear())
}

/** When, as you'd say it: "a moment ago", "20 minutes ago", "yesterday", "on Tuesday", "on 12 Oct". */
export function sinceWords(at: number, now = Date.now()) {
  const mins = Math.floor((now - at) / 60_000)
  if (mins < 2) return 'a moment ago'
  if (mins < 60) return `${mins} minutes ago`
  const days = Math.round((day(now) - day(at)) / 86_400_000)
  if (days === 0) return mins < 120 ? 'an hour ago' : `${Math.floor(mins / 60)} hours ago`
  if (days === 1) return 'yesterday'
  if (days < 7) return `on ${weekday(at, true)}`
  return `on ${date(at, new Date(at).getFullYear() !== new Date(now).getFullYear())}`
}

// ── Staying true ────────────────────────────────────────────────────────────
// "38m" becomes "39m" by itself. One clock for every time on screen, looked at twice a minute and when
// the app comes back to the front; each label reads its own words off it, and only one whose words have
// changed renders again. (The list used to render whole, every row of it, to move a few of them on.)

const TICK_MS = 30_000
const labels = new Set<() => void>()
let clock: ReturnType<typeof setInterval> | undefined

const tick = () => labels.forEach((label) => label())
const front = () => document.visibilityState === 'visible' && tick()

function watch(label: () => void) {
  labels.add(label)
  if (labels.size === 1) {
    clock = setInterval(tick, TICK_MS)
    document.addEventListener('visibilitychange', front)
  }
  return () => {
    labels.delete(label)
    if (labels.size) return
    clearInterval(clock)
    document.removeEventListener('visibilitychange', front)
  }
}

/** Words that say when, kept true while they're on screen. `read` gives them as they'd be now. */
export function useTimeLabel(read: () => string) {
  return useSyncExternalStore(watch, read)
}
