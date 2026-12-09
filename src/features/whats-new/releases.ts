import { NATIVE_APPS_RELEASE, type AppStore } from '@shared/native-app'
import { murmurFor } from '@/features/get-app/words'

// What's new in Murmur, release by release: the few slides an updated Murmur
// shows once, the first time it's opened and idle on Home (whats-new.tsx).
//
// Adding a release's slides:
//   1. Its pictures go in public/whats-new/<version>/, a light and a dark one
//      each, WebP, 4:3 (they're drawn in a 4:3 box, so nothing moves as they
//      load), about 800×600 and well under 200 KB. Real screens of Murmur, not
//      drawings of things it doesn't do.
//   2. Add `'<version>': [...]` below: at most four slides, each one picture,
//      one short headline and one sentence.
// Only the newest release's slides are ever shown, so a release with nothing
// to say needs no entry, and someone who skipped a few sees only the latest.

export type Slide = {
  /** Its pictures' name in public/whats-new/<version>/: `<picture>-light.webp` and `<picture>-dark.webp`. */
  picture: string
  /** What the picture shows, for a screen reader. */
  alt: string
  title: string
  body: string
  /** Its own last button, in place of Next while it holds: Get the app opens the way to Murmur's app (features/get-app). */
  action?: 'get-app'
  /** About something only a browser needs to hear: left out in Murmur's own app. */
  browserOnly?: true
  /** About Devices, so left out where this Murmur can't have them (the desktop app), or can't say. */
  devices?: true
}

export const RELEASES: Record<string, Slide[]> = {}

// ── Murmur's apps ────────────────────────────────────────────────────────────
// Murmur's iPhone and Android apps aren't news of a release: they're news the
// day one can be got (server/stores.ts), which may be well after the release
// that brings them, and one store may open before the other. So their slides
// are told apart from the releases' and rise on their own (decide.ts,
// `appsNews`), worded for the phones the app is out for. Their pictures are in
// public/whats-new/<NATIVE_APPS_RELEASE>/: the ones with a phone in them come
// as both phones (`apps`), and one alone (`apps-ios`, `apps-android`).

/** The release whose folder holds the apps' pictures. */
export const APPS_VERSION = NATIVE_APPS_RELEASE

const one = (stores: readonly AppStore[]) => (stores.length === 1 ? stores[0] : null)

/** The first slide alone: the app, for these phones. It's all a second store's arrival needs. */
export function appSlide(stores: readonly AppStore[]): Slide {
  const only = one(stores)
  return {
    picture: only ? `apps-${only}` : 'apps',
    alt:
      only === 'ios'
        ? 'Murmur’s app on an iPhone, open at Home with its chats.'
        : only === 'android'
          ? 'Murmur’s app on an Android phone, open at Home with its chats.'
          : 'Murmur’s app on an iPhone and on an Android phone, each open at Home with its chats.',
    title: murmurFor(stores),
    body: 'Your agents, in your pocket, from anywhere.',
    action: 'get-app',
    browserOnly: true,
    devices: true,
  }
}

/** The apps' arrival, for the phones they're out for. */
export function appsSlides(stores: readonly AppStore[]): Slide[] {
  const only = one(stores)
  return [
    appSlide(stores),
    {
      picture: 'devices',
      alt: 'Add a device on a computer, showing its code, and a phone’s camera on the code.',
      title: 'Add a device with a code',
      body: 'Open Settings, Devices, Add a device, and scan the code with your phone.',
      devices: true,
    },
    {
      picture: only ? `private-${only}` : 'private',
      alt: 'The same chat in Murmur’s app on a phone at home and on one out, with a lock between them.',
      title: 'Works at home and away',
      body: 'It just connects, with nothing to set up, encrypted all the way to your Murmur.',
      devices: true,
    },
  ]
}

/** A slide's picture, light or dark, from wherever the page's files are served. */
export const pictureOf = (version: string, slide: Pick<Slide, 'picture'>, dark: boolean) =>
  `${import.meta.env.BASE_URL}whats-new/${version}/${slide.picture}-${dark ? 'dark' : 'light'}.webp`
