// Murmur's own apps for iPhone and Android, as this Murmur knows them. An app
// is a small shell around this Murmur's own page (ios/, android/), so the two
// are updated apart: Murmur where it runs, the app from wherever the device
// gets its apps. These say how far apart they may drift.

/**
 * The oldest app this Murmur works with. Murmur says it on every page
 * (`Murmur-App-Floor`), and an app older than it shows its own page in
 * Murmur's place, asking to be updated. Raise it only when a change here
 * would break an app that's out there: everything else an older app simply
 * doesn't have.
 */
export const APP_FLOOR = '0.1.0'

/**
 * The newest app there is, as of this Murmur. An app older than it is offered
 * the update, quietly, in Settings. Raised with each app release.
 */
export const APP_LATEST = '0.1.0'

/**
 * The Murmur release that brings the apps. Their arrival isn't announced with
 * it, but once a store has them (server/stores.ts,
 * src/features/whats-new/decide.ts): this names the folder their slides'
 * pictures are in (public/whats-new/<version>/), and where they stand among
 * releases in Settings' What's new.
 */
export const NATIVE_APPS_RELEASE = '0.19.0'

/**
 * Where each app is got, one link per store, so a code or a button never goes
 * stale when a listing moves: Umbrel's own links, which send on to the store.
 */
export const APP_STORE_LINKS = {
  ios: 'https://link.umbrel.com/murmur-ios-app',
  android: 'https://link.umbrel.com/murmur-android-app',
} as const

export type AppStore = keyof typeof APP_STORE_LINKS

/**
 * The apps' terms and privacy policy, which the app's first screen links to
 * under its button (src/features/native/agreement.tsx), opened in the phone's
 * browser.
 *
 * PLACEHOLDERS, to be confirmed by the owner before the apps ship: neither page
 * is up yet, and their text is still being drafted.
 */
export const APP_POLICY_LINKS = {
  terms: 'https://umbrel.com/murmur/terms',
  privacy: 'https://umbrel.com/murmur/privacy',
} as const

/** "1.2.0" against "1.10.0": whether a version came before another, part by part. One that isn't numbers ("dev") is never older. */
export function olderThan(version: string | undefined, than: string) {
  const parts = (text: string) => text.split('-')[0].split('.').map(Number)
  if (!version) return false
  const [a, b] = [parts(version), parts(than)]
  if ([...a, ...b].some((n) => !Number.isInteger(n))) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0)
  }
  return false
}
