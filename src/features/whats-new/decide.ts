import { olderThan, type AppStore } from '@shared/native-app'
import { appSlide, appsSlides, APPS_VERSION, type Slide } from './releases'

// When "What's new" rises, and with what, kept apart from the screens so it
// can be tested. Murmur's server remembers the last release whose news was
// seen (server/news.ts), and which stores have Murmur's app and whose arrival
// has been announced (server/stores.ts); the app holds the slides (releases.ts).

/** Where this page is: what it can show, and what it knows. */
export type Where = {
  /** This Murmur's version (the app's own, baked in at build time). */
  current: string
  /** Inside Murmur's own app on a phone. */
  native: boolean
  /** Whether this Murmur can have Devices: known only once the server has said. */
  devices: boolean | undefined
}

/**
 * What rises: a release's slides, or the apps' arrival. `version`: the
 * release whose folder holds the pictures. `stores`: for the apps' arrival,
 * the stores it announces, which closing it marks announced (the release's
 * record is left alone).
 */
export type News = { version: string; slides: Slide[]; stores?: AppStore[] }

/** A release's slides as this page shows them: some aren't for an app, or for a Murmur without Devices. */
export function slidesFor(slides: Slide[], { native, devices }: Pick<Where, 'native' | 'devices'>) {
  return slides.filter((slide) => !(slide.browserOnly && native) && !(slide.devices && devices !== true))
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

/** Which stores have Murmur's app, and which of their arrivals have been announced here (server/stores.ts). */
export type Stores = { open: AppStore[]; announced: AppStore[] }

/**
 * The apps' arrival: what to announce, the stores to mark announced without a
 * word (`quietly`), or null for nothing. A store that has the app and hasn't
 * been announced is news once: all the apps' slides the first time, worded
 * for the phones it's out for; a store after that, the first slide alone, for
 * its phone, and only while no device has been added (someone whose iPhone is
 * already here needn't hear about Android). A brand-new Murmur never gets here
 * with news: its server announces what was out at its start quietly. Never
 * inside the app, and not before the server has said whether a device has
 * been added.
 */
export function appsNews(
  stores: Stores,
  where: Pick<Where, 'native' | 'devices'> & { paired: boolean | undefined; phone?: AppStore | null },
): News | { quietly: AppStore[] } | null {
  const arriving = stores.open.filter((store) => !stores.announced.includes(store))
  if (!arriving.length || where.devices !== true || where.native || where.paired === undefined) return null
  const first = !stores.announced.length
  if (!first && where.paired) return { quietly: arriving }
  // On a phone browser, don't announce an app that isn't out for that phone yet (e.g. iPhone-only on Android).
  if (where.phone && !arriving.includes(where.phone)) return null
  const slides = slidesFor(first ? appsSlides(arriving) : [appSlide(arriving)], where)
  return slides.length ? { version: APPS_VERSION, slides, stores: arriving } : null
}

/**
 * Settings' "What's new": the newest release with something to show here,
 * whether or not it's been seen, the apps' arrival counting as the release
 * that brought them once a store has them (and not before).
 */
export function replayable(releases: Record<string, Slide[]>, where: Where, open: readonly AppStore[] = []): News | null {
  const apps = open.length ? slidesFor(appsSlides(open), where) : []
  for (const version of upTo(releases, where.current)) {
    if (apps.length && olderThan(version, APPS_VERSION)) break
    const slides = slidesFor(releases[version], where)
    if (slides.length) return { version, slides }
  }
  return apps.length ? { version: APPS_VERSION, slides: apps, stores: [...open] } : null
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

/**
 * Where the last button goes: a slide's own action while it holds (Get the
 * app, while there's no device yet, this isn't the app, and the app can be got
 * from here: `offer`, get-app/where.ts), else Next, and Done on the last slide.
 */
export function lastButton(slide: Pick<Slide, 'action'>, { last, paired, native, offer }: { last: boolean; paired: boolean; native: boolean; offer: boolean }) {
  if (slide.action === 'get-app' && !paired && !native && offer) return 'get-app' as const
  return last ? ('done' as const) : ('next' as const)
}
