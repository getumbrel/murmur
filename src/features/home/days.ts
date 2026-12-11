// Home's chats by day, the way Messages and Mail shelve what's recent: Today,
// Yesterday, Previous 7 days (the five days before yesterday: the week that
// ends today, less the two days with shelves of their own) and Earlier. Days
// are this device's own, midnight to midnight, counted on the calendar and not
// in hours, so the day the clocks change is still one day.

import { clockTime, shortTime } from './time'

export type Day = 'today' | 'yesterday' | 'week' | 'earlier'

export const DAY_NAMES: Record<Day, string> = {
  today: 'Today',
  yesterday: 'Yesterday',
  // (Not "This week": on a Friday it holds last Saturday, which would read as the coming one.)
  week: 'Previous 7 days',
  earlier: 'Earlier',
}

const startOfDay = (ms: number) => {
  const d = new Date(ms)
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/**
 * How many midnights lie between `at` and `now`. (A day the clocks change is
 * 23 or 25 hours long: rounding absorbs it.)
 */
const daysAgo = (at: number, now: number) => Math.round((startOfDay(now) - startOfDay(at)) / 86_400_000)

/** The shelf something that last moved at `at` belongs on. A clock that's a little ahead still means today. */
export function dayOf(at: number, now = Date.now()): Day {
  const days = daysAgo(at, now)
  if (days <= 0) return 'today'
  if (days === 1) return 'yesterday'
  if (days < 7) return 'week'
  return 'earlier'
}

export type DayGroup<T> = { day: Day; items: T[] }

/** `items` on their shelves, in the order given; only the shelves that hold something. */
export function byDay<T extends { at: number }>(items: T[], now = Date.now()): DayGroup<T>[] {
  const groups: DayGroup<T>[] = []
  for (const day of ['today', 'yesterday', 'week', 'earlier'] as const) {
    const held = items.filter((item) => dayOf(item.at, now) === day)
    if (held.length) groups.push({ day, items: held })
  }
  return groups
}

/**
 * When a row last moved, for its right-hand end: as every list in the app
 * writes it (`shortTime`: "now", "38m", "2h", then "Yesterday", the weekday,
 * the date), but for a row under "Yesterday" (`shelved`), where the shelf has
 * said the day and the time of day says more.
 */
export function rowTime(at: number, { shelved = false, now = Date.now() } = {}) {
  if (!at) return ''
  return shelved && dayOf(at, now) === 'yesterday' ? clockTime(at) : shortTime(at, now)
}
