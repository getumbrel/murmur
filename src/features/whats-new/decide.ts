import { olderThan } from '@shared/native-app'
import type { Slide } from './releases'

// When "What's new" rises, and with what, kept apart from the screens so it
// can be tested. Murmur's server remembers the last release whose news was
// seen (server/news.ts). The app holds the slides (releases.ts).

/** Where this page is: what it can show, and what it knows. */
export type Where = {
  /** This Murmur's version (the app's own, baked in at build time). */
  current: string
  /** Inside Murmur's own app on a phone. */
  native: boolean
  /** Which phone that app is on. */
  platform?: 'ios' | 'android'
  /** Whether this Murmur can have Devices: known only once the server has said. */
  devices: boolean | undefined
  /** Whether a Hermes here can keep projects: known only once they've said how old they are. */
  projects: boolean | undefined
  /** Whether an agent here suggests routines by itself: known only once each Hermes has said how old it is. */
  suggests: boolean | undefined
  /** Whether there's a screen here to take over an agent's browser on: known only once its Hermes has said. */
  hands: boolean | undefined
  /** Whether the Hermes here can keep a card for any website: known only once it has said. */
  cards: boolean | undefined
  /** Whether an app can be signed in to here, for an agent besides the main one: known only once the agents are. */
  apps: boolean | undefined
}

/** What a slide can be about that isn't everywhere, by the name it has in both `Slide` and `Where`. */
const NEEDS = ['devices', 'projects', 'suggests', 'hands', 'cards', 'apps'] as const

/** Everything the slides depend on has answered: before that, one could be left out that belongs. */
export const settled = (where: Where) => NEEDS.every((need) => where[need] !== undefined)

export type News = { version: string; slides: Slide[] }

/** A release's slides as this page shows them: some aren't for an app, or for a Murmur without what they're about, and the Android app has its own way to show a few. */
export function slidesFor(slides: Slide[], { native, platform, ...has }: Omit<Where, 'current'>) {
  return slides
    .filter(
      (slide) =>
        !(slide.browserOnly && native) &&
        !(slide.iphone && platform === 'android') &&
        NEEDS.every((need) => !slide[need] || has[need]),
    )
    .map((slide) => (platform === 'android' && slide.android ? { ...slide, ...slide.android } : slide))
}

/** The releases up to this one, newest first. */
const upTo = (releases: Record<string, Slide[]>, current: string) =>
  Object.keys(releases)
    .filter((version) => !olderThan(current, version))
    .sort((a, b) => (olderThan(a, b) ? 1 : olderThan(b, a) ? -1 : 0))

/**
 * What to show after an update, or null for nothing. A fresh Murmur sees
 * nothing (it's all new); an updated one sees the newest release's slides
 * once, whichever releases it skipped. A release that says nothing here (no
 * slides, or none for this page) shows nothing, and leaves the record alone.
 */
export function newsToShow(releases: Record<string, Slide[]>, record: { seen: string | null; fresh: boolean }, where: Where): News | null {
  if (record.fresh) return null
  // The newest release is the one that speaks, or nothing does: an older one's news is old news.
  const [version] = upTo(releases, where.current)
  if (!version || (record.seen && !olderThan(record.seen, version))) return null
  const slides = slidesFor(releases[version], where)
  return slides.length ? { version, slides } : null
}

/** Settings can replay the latest applicable slides, even after dismissal. */
export function replayable(releases: Record<string, Slide[]>, where: Where): News | null {
  for (const version of upTo(releases, where.current)) {
    const slides = slidesFor(releases[version], where)
    if (slides.length) return { version, slides }
  }
  return null
}

/** What's going on that the news mustn't interrupt. */
export type Moment = {
  /** On Home: the list on a phone, and on a wide screen the pane beside the sidebar (a new chat, with one agent). */
  home: boolean
  /** A reply on its way, or an agent waiting on the person. */
  busy: boolean
  /** On a call, or reading a reply aloud. */
  talking: boolean
  /** A sheet or an offer up already. */
  covered: boolean
}

/** Rises only into a quiet Home. */
export const quiet = (moment: Moment) => moment.home && !moment.busy && !moment.talking && !moment.covered

export function lastButton(slide: Pick<Slide, 'action'>, { last, paired, native }: { last: boolean; paired: boolean; native: boolean }) {
  if (slide.action === 'get-app' && !paired && !native) return 'get-app' as const
  return last ? ('done' as const) : ('next' as const)
}
