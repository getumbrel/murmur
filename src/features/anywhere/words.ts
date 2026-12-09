import { plural } from '@/state/setup'
import type { Anywhere, Phone } from '@/state/anywhere'

// The words of Settings › Anywhere, kept apart from the screens so they can be
// tested. On screen it's "Anywhere", a phone is "a phone" or its name, and
// what's scanned or pasted is "a code". Nothing here names what it runs on.

/** What Anywhere is, under its switch. */
export const WHAT_IT_IS =
  'Use Murmur away from home. Murmur’s app on your phone reaches this Murmur wherever you are, and nothing in between can read what’s said.'

/** Beside "Anywhere" in Settings, what's true: nothing while it's off, "On" with no phones, then how many. */
export function anywhereDetail(anywhere: Anywhere | undefined) {
  if (!anywhere?.available || !anywhere.on) return undefined
  return anywhere.phones.length ? plural(anywhere.phones.length, 'phone') : 'On'
}

/** Under the switch while it's off: the phones it knew are still there. */
export function keptWords(phones: number) {
  if (!phones) return undefined
  return `${phones === 1 ? 'Your phone is' : `Your ${phones} phones are`} kept for when you turn it back on.`
}

const day = (t: number) => new Date(t).setHours(0, 0, 0, 0)

/** "Added today", "Added yesterday", then the date ("Added 12 Oct", with the year once it's not this one). */
export function addedWords(added: number, now = Date.now()) {
  const days = Math.round((day(now) - day(added)) / 86_400_000)
  if (days <= 0) return 'Added today'
  if (days === 1) return 'Added yesterday'
  const sameYear = new Date(added).getFullYear() === new Date(now).getFullYear()
  return `Added ${new Date(added).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: sameYear ? undefined : 'numeric' })}`
}

/**
 * The line under a phone's name. The one this is running on says so, in the
 * app's own word for the device ("this iPhone", "this phone"), and needn't say it's here.
 */
export function phoneWords(phone: Pick<Phone, 'added' | 'here'>, { mine, now }: { mine?: string; now?: number } = {}) {
  const added = addedWords(phone.added, now)
  if (mine) return { lead: mine.charAt(0).toUpperCase() + mine.slice(1), rest: added }
  return phone.here ? { lead: 'Here now', rest: added, here: true } : { rest: added }
}

/**
 * Said once, when a phone has added itself at home: nobody was asked, so
 * whoever opens Murmur next is told, and shown where to take it back.
 * `mine`: this is that phone ("this iPhone").
 */
export function addedItselfWords(phone: Pick<Phone, 'name'>, mine?: string) {
  const who = mine ? mine.charAt(0).toUpperCase() + mine.slice(1) : phone.name
  return `${who} can use Murmur away from home now`
}

/** How long a code still works, a minute at a time; null once it doesn't. */
export function codeWords(expires: number, now = Date.now()) {
  const minutes = Math.ceil((expires - now) / 60_000)
  if (minutes <= 0) return null
  return `Works for ${minutes === 1 ? '1 more minute' : `${minutes} minutes`}`
}

/**
 * The phone that arrived while a code was out: one that wasn't there when the
 * code was made, or was added again since (which is how one already known
 * comes back with a code).
 */
export function arrived(before: Pick<Phone, 'id' | 'added'>[], now: Phone[]) {
  return now.find((phone) => !before.some((known) => known.id === phone.id && known.added === phone.added))
}
