import { plural } from '@/state/setup'
import type { Anywhere, Phone } from '@/state/anywhere'
import { addedWords } from '@/lib/added-words'
import type { DesktopPlatform } from '@/lib/desktop'
import { phonesFor } from '@/features/get-app/words'
import type { AppStore } from '@shared/native-app'

// The words of Settings › Devices, kept apart from the screens so they can be
// tested. On screen it's "Devices": the phones and tablets Murmur's own app
// runs on. One is "a device" or its name, and what's scanned or pasted is
// "a code". Nothing here names what it runs on. (In the code it's Anywhere,
// for what it does: docs/ANYWHERE.md.)

/** Murmur's app, named for the phones it can be got for yet: "Murmur’s app for iPhone", or just "Murmur’s app" before it's out. */
const theApp = (stores: readonly AppStore[]) => {
  const phones = phonesFor(stores)
  return phones ? `Murmur’s app for ${phones}` : 'Murmur’s app'
}

/** What it is, under the list, with both apps out. */
export const WHAT_IT_IS =
  'Murmur’s app for iPhone and Android connects to this Murmur and works from anywhere, on any network. Nothing in between can read what’s said.'

/**
 * What it is in the desktop app, where this Murmur lives in an app on the
 * computer in front of the person, not on a server that's always on: a device
 * reaches it only while the computer is awake and Murmur is running. On a Mac
 * that's so with its window closed too (closing it only hides it; quitting is
 * what stops Murmur), and elsewhere closing the window quits it, so "open" is
 * true of both (desktop/main.ts).
 */
export function whatItIs(desktop?: DesktopPlatform, stores: readonly AppStore[] = ['ios', 'android']) {
  const computer = desktop === 'darwin' ? 'this Mac' : 'this computer'
  const when = desktop ? `, while ${computer} is awake and Murmur is open` : ''
  return `${theApp(stores)} connects to this Murmur and works from anywhere, on any network${when}. Nothing in between can read what’s said.`
}

/** Beside "Devices" in Settings: how many, once there are any. */
export function anywhereDetail(anywhere: Anywhere | undefined) {
  if (!anywhere?.available || !anywhere.on) return undefined
  return anywhere.phones.length ? plural(anywhere.phones.length, 'device') : undefined
}

export { addedWords }

/**
 * The line under a phone's name. The one this is running on says so, in the
 * app's own word for the device ("this iPhone", "this phone"), and needn't say it's here.
 */
export function phoneWords(phone: Pick<Phone, 'added' | 'here'>, { mine, now }: { mine?: string; now?: number } = {}) {
  const added = addedWords(phone.added, now)
  if (mine) return { lead: mine.charAt(0).toUpperCase() + mine.slice(1), rest: added }
  return phone.here ? { lead: 'Here now', rest: added, here: true } : { rest: added }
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
