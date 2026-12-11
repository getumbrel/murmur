import type { Anywhere } from '@/state/anywhere'
import type { AppStore } from '@shared/native-app'

/** Devices is available as soon as the server confirms support. */
export const devicesShown = (anywhere: Anywhere | undefined) => anywhere?.available === true

/** Whether a device has been added to this Murmur. Unknown (undefined) until the server has said. */
export function paired(anywhere: Anywhere | undefined) {
  if (!anywhere) return undefined
  return anywhere.available && anywhere.phones.length > 0
}

/** "Murmur in your pocket", at the foot of the wide sidebar: until a device has been added. */
export const pocketCard = (anywhere: Anywhere | undefined, native: boolean) => !native && anywhere?.available === true && !anywhere.phones.length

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

/** Offer the phone's store in its browser, even if a device is already paired. */
export function phoneBanner({ userAgent, touch, native, anywhere, closed }: { userAgent: string; touch: boolean; native: boolean; anywhere: Anywhere | undefined; closed: boolean }) {
  if (native || closed || !touch || anywhere?.available !== true) return null
  return phoneStore(userAgent)
}
