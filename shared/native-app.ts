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
 * The newest app in each store, as of this Murmur. An app older than that is
 * offered the update, quietly, in Settings. Raised with each app release, once
 * its store has it, to the number the app gives itself: the App Store lists the
 * iPhone app under numbers of its own (its 1.4 is 0.2.4).
 */
export const APP_LATEST: Record<AppStore, string> = { ios: '0.2.4', android: '0.2.5' }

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
 */
export const APP_POLICY_LINKS = {
  terms: 'https://umbrel.com/legal/murmur/tos',
  privacy: 'https://umbrel.com/legal/murmur/privacy',
} as const

/** Where the apps' "Send feedback" writes to: the people who make Murmur. */
export const APP_FEEDBACK = 'support@umbrel.com'

/** A letter to them, begun: which Murmur and which app it's about are under where the person writes, so nobody has to ask. */
export function feedbackLink({
  murmur,
  app,
  platform,
}: {
  murmur: string
  app: string | undefined
  /** None: a computer, in a browser or (with `app`) in Murmur's desktop app. */
  platform: 'ios' | 'android' | undefined
}) {
  const which = platform === 'ios' ? 'iPhone app' : platform === 'android' ? 'Android app' : app ? 'desktop app' : ''
  const about = `Murmur ${murmur}${which ? `, ${which}${app ? ` ${app}` : ''}` : ''}`
  return `mailto:${APP_FEEDBACK}?subject=${encodeURIComponent('Murmur feedback')}&body=${encodeURIComponent(`\n\n\n${about}`)}`
}

/** "1.2.0" against "1.10.0": whether a version came before another, part by part. One that isn't numbers ("dev") is never older. */
export function olderThan(version: string | undefined, than: string) {
  const parts = (text: string) => {
    const raw = text.split(/[-+]/)[0].split('.')
    return raw.every((part) => /^\d+$/.test(part)) ? raw.map(Number) : null
  }
  if (!version) return false
  const [a, b] = [parts(version), parts(than)]
  if (!a || !b) return false
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) < (b[i] ?? 0)
  }
  return false
}
