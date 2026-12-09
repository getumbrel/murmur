import type { AppStore } from '@shared/native-app'

// The words that offer Murmur's own app, kept apart from the screens so they
// can be tested. It's "Murmur's app" or "the app", for "iPhone" and
// "Android"; what's scanned is "a code". The store isn't named: the links go
// wherever the app is listed. A phone is named only once the app can be got
// for it (server/stores.ts), so every line that names them goes through `phonesFor`.

/** The phones the app is for, as the switch names them. */
export const PHONES: Record<AppStore, string> = { ios: 'iPhone', android: 'Android' }

/** The phones the app can be got for, as a sentence names them: "iPhone and Android", "iPhone", "Android", or null for none yet. */
export function phonesFor(stores: readonly AppStore[]) {
  const named = (['ios', 'android'] as const).filter((store) => stores.includes(store)).map((store) => PHONES[store])
  return named.length ? named.join(' and ') : null
}

/** Murmur's app as a headline names it: "Murmur for iPhone and Android", "Murmur for iPhone", "Murmur for Android". */
export const murmurFor = (stores: readonly AppStore[]) => `Murmur for ${phonesFor(stores) ?? 'your phone'}`

/** At the foot of the wide sidebar, while no device has been added (drawn only once the app can be got). */
export const pocketWords = { title: 'Murmur in your pocket', line: (stores: readonly AppStore[]) => `Get the app for ${phonesFor(stores) ?? 'your phone'}.` }

/** At the top of Home in a phone's browser. */
export const bannerWords = { title: 'Get Murmur’s app', line: 'Open your Murmur from anywhere.', action: 'Get', close: 'Close' }

/** Get the app, the sheet's first step: the code to the store, and the way on. */
export const getAppWords = {
  title: 'Get the app',
  which: 'Which phone',
  scan: (store: AppStore) => `Scan this with your ${store === 'ios' ? 'iPhone' : 'Android phone'}’s camera to get Murmur’s app.`,
  have: 'Next',
  /** The second step's name: Add a device, as in Settings › Devices. */
  add: 'Add a device',
  /** The second step is Add a device itself (features/anywhere/add-phone-sheet.tsx), with this the way back. */
  back: 'Get the app',
  failed: 'Couldn’t get a code. Try again.',
}
