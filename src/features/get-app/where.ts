import type { Anywhere } from '@/state/anywhere'
import { APP_STORE_LINKS, type AppStore } from '@shared/native-app'

// Where Murmur's own app is offered, kept apart from the screens so it can be
// tested. It's offered only where it would work (Devices is available on this
// Murmur), only from a store it can be got from yet (server/stores.ts), never
// inside the app itself, and only until a device has been added: after that,
// the person knows. Until the app is in a store, and while no device has been
// added, Murmur looks as if Devices didn't exist at all.

const STORES = Object.keys(APP_STORE_LINKS) as AppStore[]

/** The stores Murmur's app can be got from yet, on a Murmur that can have Devices: none until the server has said. */
export function storesOpen(anywhere: Anywhere | undefined): AppStore[] {
  if (!anywhere?.available) return []
  return STORES.filter((store) => anywhere.stores?.[store] === true)
}

/** Whether Murmur's app can be got at all yet. */
export const appsOut = (anywhere: Anywhere | undefined) => storesOpen(anywhere).length > 0

/**
 * Settings › Devices: once the app can be got, or once a device has been
 * added whether or not it can (someone on a test build keeps what they have).
 * Never where Devices can't be had, or before the server has said.
 */
export const devicesShown = (anywhere: Anywhere | undefined) => anywhere?.available === true && (appsOut(anywhere) || anywhere.phones.length > 0)

/** Whether a device has been added to this Murmur. Unknown (undefined) until the server has said. */
export function paired(anywhere: Anywhere | undefined) {
  if (!anywhere) return undefined
  return anywhere.available && anywhere.phones.length > 0
}

/** "Murmur in your pocket", at the foot of the wide sidebar: once the app can be got, until a device has been added. */
export const pocketCard = (anywhere: Anywhere | undefined, native: boolean) => !native && appsOut(anywhere) && anywhere?.available === true && !anywhere.phones.length

/** Which store a phone gets its apps from, by its browser: an iPhone's, or an Android phone's (its says "Mobile"; a tablet's doesn't). */
export function phoneStore(userAgent: string): AppStore | null {
  if (/\biP(hone|od)\b/.test(userAgent)) return 'ios'
  if (/\bAndroid\b/.test(userAgent) && /\bMobile\b/.test(userAgent)) return 'android'
  return null
}

/** Which store a tablet gets its apps from, by its browser: an iPad's (including desktop-mode Safari with touch) or an Android tablet's. */
export function tabletStore(userAgent: string, maxTouchPoints = 0): AppStore | null {
  if (/\biPad\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1)) return 'ios'
  if (/\bAndroid\b/.test(userAgent) && !/\bMobile\b/.test(userAgent)) return 'android'
  return null
}

/**
 * "Get Murmur's app", at the top of Home in a phone's browser: which store it
 * sends to, or null for no banner. Only where that phone's own store has the
 * app (an Android phone hears nothing while the app is only for iPhone). Not
 * in the app, not on a tablet or a computer, not where Devices can't be had
 * (or the server hasn't said), and not once it's been closed on this visit. A phone that's already a device
 * may be someone's second browser on it: the banner still offers the app,
 * which is what they'd want there.
 */
export function phoneBanner({ userAgent, touch, native, anywhere, closed }: { userAgent: string; touch: boolean; native: boolean; anywhere: Anywhere | undefined; closed: boolean }) {
  if (native || closed || !touch || anywhere?.available !== true) return null
  const store = phoneStore(userAgent)
  return store && storesOpen(anywhere).includes(store) ? store : null
}

/**
 * Whether Get the app goes anywhere from this page: on a phone, to its own
 * store, once the app is there; anywhere else, to the code for any store it's in.
 */
export function getAppHere(anywhere: Anywhere | undefined, userAgent: string) {
  const open = storesOpen(anywhere)
  const own = phoneStore(userAgent)
  return own ? open.includes(own) : open.length > 0
}
