import { addedWords } from '@/lib/added-words'
import type { Device, Murmur, Problem, RelayState } from './relay'
import type { Screen } from './flow'

// The words on the app's own page (iPhone or Android), kept apart from the
// screens so they can be tested. The app is "Murmur" and what it opens is
// "your Murmur"; the way to it is "a code", which Murmur itself shows. Nobody
// here has a "server", a "host", a "key" or a "pairing". The app runs on iPads
// and Android tablets too, so the device is always named from what the relay
// says, never assumed.

/** Where to read how Murmur is installed, for someone who has the app and no Murmur yet. */
export const GET_MURMUR_URL = 'https://github.com/getumbrel/murmur#get-murmur'

/** "this iPhone" (or "this phone" on Android), in a sentence. */
export const thisDevice = (device: Device | undefined) => `this ${device ?? 'device'}`

/** Android's devices go by what they are, "phone" and "tablet"; Apple's by their names. */
const android = (device: Device | undefined) => device === 'phone' || device === 'tablet'

/** An Android device by its web view's user agent, for before (or without) the relay saying: a phone's says "Mobile", a tablet's doesn't. */
export const androidDevice = (userAgent: string): Device => (/\bMobile\b/.test(userAgent) ? 'phone' : 'tablet')

/** The app, by name: "Murmur for iPhone", "Murmur for Android" (never "Murmur for phone"). */
export const appName = (device: Device | undefined) => `Murmur for ${android(device) ? 'Android' : (device ?? 'this device')}`

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

/**
 * "This iPhone’s Murmur": the name of the screen that says which Murmur the device opens, and of the row in Murmur's
 * Settings that leads to it. "Murmurs" once it knows more than one.
 */
export const thisDeviceTitle = (device: Device | undefined, known = 1) => `${sentence(thisDevice(device))}’s Murmur${known > 1 ? 's' : ''}`

export type ScreenWords = { title: string; body: string }

/**
 * A screen's title and the line under it. `murmur`: the Murmur this device opens; `known`: how many it knows;
 * `removed`: the Murmur that let this device go, when one has.
 */
export function screenWords(
  screen: Screen,
  { device, murmur, known, removed }: { device?: Device; murmur?: Pick<Murmur, 'name'> | null; known?: number; removed?: Pick<Murmur, 'name'> | null },
): ScreenWords {
  const here = thisDevice(device)
  switch (screen) {
    case 'connect':
      // The picture under it says where (the three places to tap, as Murmur's own Settings shows them).
      return { title: 'Connect to your Murmur', body: `Your Murmur shows a code that lets ${here} in. Here’s where to find it.` }
    case 'code':
      return { title: 'Enter the code', body: 'Copy it in Murmur’s Settings, under Devices, then Add a device, and paste it here.' }
    case 'cant-reach':
      return {
        title: 'Can’t reach your Murmur',
        body: murmur?.name
          ? `${murmur.name} isn’t answering. Check that Murmur is running there and ${here} is online, then try again.`
          : `Check that it’s running and ${here} is online, then try again.`,
      }
    case 'removed':
      // Someone removed this device in that Murmur's Settings › Devices (the person, or anyone who can open it there):
      // said as what happened, not who did it, and where the way back is. Nothing's broken, and nothing here can fix it.
      return {
        title: `${sentence(here)} was removed`,
        body: `To open ${removed?.name ?? 'your Murmur'} here again, add ${here} with a new code.`,
      }
    case 'update-app':
      // Murmur itself was updated, and this app is from before what it needs now.
      return { title: `Update Murmur on ${here}`, body: 'Your Murmur is newer than this app. Update the app to open it again.' }
    case 'update-murmur':
      return { title: 'Your Murmur needs an update', body: `This app is newer than your Murmur. Update Murmur where it runs, then try again.` }
    case 'this-device':
      return { title: thisDeviceTitle(device, known), body: `Where ${here} finds your agents.` }
    case 'scan':
      return { title: scanWords.title, body: scanWords.body }
    case 'camera-denied':
      return {
        title: 'Murmur can’t use the camera',
        body: 'To scan a code, allow the camera for Murmur in Settings. Or type the code instead.',
      }
    case 'camera-unavailable':
      // There is one, and Murmur may use it, but it didn't start: something else has it, most often.
      return {
        title: 'The camera isn’t available',
        body: `Something else on ${here} may be using it. Try again, or type the code instead.`,
      }
    case 'another':
      // Any page or message can open a code's link, so it says what the code is before it's used.
      return {
        title: 'Open a different Murmur?',
        body: `This code is for a Murmur ${here} hasn’t opened before. Go on only if you asked for the code yourself. Yours stays on ${here} too.`,
      }
  }
}

/** Meet Murmur, the first run's first screen: the line under its title, and its one button. */
export const welcomeWords = { line: 'Your agents, in your pocket.', action: 'Connect my Murmur' }

/**
 * The fine print under Meet Murmur's button, in its parts: the sentence around
 * the two links, and each link's words (agreement.tsx). No box to tick and no
 * step of its own: going on is agreeing.
 */
export const agreeWords = { before: 'By continuing, you agree to Murmur’s', terms: 'terms', and: 'and', privacy: 'privacy policy', after: '.' }

/** The fine print as one sentence, as it reads. */
export const agreeSentence = `${agreeWords.before} ${agreeWords.terms} ${agreeWords.and} ${agreeWords.privacy}${agreeWords.after}`

/**
 * Where the code is, as Murmur's own Settings names each place on the way to
 * it, and the line under that for someone with the app and no Murmur yet.
 */
export const whereWords = {
  trail: ['Settings', 'Devices', 'Add a device'] as const,
  /** The picture of the trail, as a sentence: what a screen reader hears in its place. */
  said: 'In Murmur, open Settings, then Devices, then Add a device.',
  none: 'No Murmur yet?',
  get: 'How to get Murmur',
}

/**
 * Scanning the code a Murmur shows (Settings › Devices › Add a device): what
 * offers it, the screen's own words over the camera, what's said under the
 * window about a code that isn't Murmur's, the way to type it instead, and
 * what's said while the code it caught is being used, right there.
 */
export const scanWords = {
  offer: 'Scan the code',
  title: 'Scan the code',
  body: 'It’s in Murmur’s Settings, under Devices, then Add a device.',
  notOurs: 'That isn’t a Murmur code.',
  type: 'Enter the code',
  /** Under the title once the code is caught, while its Murmur is asked to let this device in. */
  connecting: 'Connecting to your Murmur…',
  /**
   * Under a code being sent from where it's typed, once its Murmur has been a while answering: so it isn't given up on.
   * Up to a minute is as long as the app waits (Relay.kt, Relay.swift).
   */
  still: 'Still connecting to your Murmur. This can take up to a minute.',
  /** The same wait under the camera's window, where the line over it already says it's connecting. */
  stillScan: 'This can take up to a minute.',
  /** For a screen reader, the check that says it worked. */
  joined: 'Connected',
}

/** The answers to a code for a Murmur this device doesn't know. Keeping is the big one: it's the safe one. */
export const anotherWords = { keep: 'Keep my Murmur', other: 'Open the other one' }

/**
 * What a Murmur is, in the person's words. The only one is "Your Murmur",
 * with where it lives under it. Among several, each goes by where it lives
 * (that's what tells them apart), with when it was added under that; one that
 * couldn't say where it lives is "Murmur" and its date.
 */
export function murmurWords(m: Pick<Murmur, 'name' | 'added'>, known = 1, now?: number): { title: string; detail?: string } {
  if (known <= 1) return { title: 'Your Murmur', detail: m.name ?? undefined }
  return { title: m.name ?? 'Murmur', detail: addedWords(m.added, now) }
}

/**
 * How the Murmur this device opens stands, on its row among this device's
 * Murmurs, when the page is standing in for it: so the list never shows a
 * Murmur that isn't answering as if all were well.
 */
export function standingWords(reach: RelayState['reach']) {
  switch (reach) {
    case 'unreachable':
      return 'Isn’t answering'
    case 'app-too-old':
      return 'Needs a newer app'
    case 'murmur-too-old':
      return 'Needs an update'
    default:
      return undefined
  }
}

/**
 * The ways on from "This iPhone was removed": adding it again (to Connect to your Murmur, where the code is), and, when
 * the device knows another Murmur, opening that one, which is the big one then.
 */
export const removedWords = {
  again: (device: Device | undefined) => `Add ${thisDevice(device)} again`,
  carryOn: (other: Pick<Murmur, 'name'>) => (other.name ? `Open ${other.name}` : 'Open your other Murmur'),
}

/** The quiet way to one more, under the ones this device knows. */
export const addAnotherWords = 'Add another Murmur'

/** Why a code didn't work, under its field: what happened, and what to do. */
export function codeProblem(problem: Problem | undefined, device: Device | undefined): string {
  switch (problem) {
    case 'invalid':
      return 'That isn’t a Murmur code. Copy the whole code from Murmur’s Settings, under Devices.'
    case 'device':
      return `Couldn’t save a connection on ${thisDevice(device)}. Unlock it and try again.`
    case 'unreachable':
      return `Couldn’t reach your Murmur. Check that it’s running and ${thisDevice(device)} is online, then try again.`
    case 'code':
      return 'That code didn’t work. A code works once, for ten minutes. Get a new one in Murmur’s Settings, under Devices.'
    case 'busy':
      // Too many wrong codes in a minute, and Murmur takes none for the next one: this code may be perfectly good.
      return 'Your Murmur has had too many wrong codes. Wait a minute, then try again.'
    default:
      return 'Something went wrong. Try again.'
  }
}

/** Why another of this device's Murmurs didn't open, under the list. */
export const openProblem = 'Couldn’t open it. Try again.'

/** What forgetting asks first. Its Murmur is told too, so this device is no longer one it lets in. */
export const forgetWords = (device: Device | undefined) => ({
  label: 'Forget this Murmur',
  title: 'Forget this Murmur?',
  body: `${sentence(thisDevice(device))} will stop opening it. Your agents and chats stay where they are.`,
  confirm: 'Forget',
})

/**
 * The way to a newer app, when the app knows one: its button. An iPhone's or iPad's apps come from the App Store; an
 * Android device's from wherever this one did, which the device knows and the page doesn't.
 */
export const updateWords = (device: Device | undefined) => (device === 'iPhone' || device === 'iPad' ? 'Open the App Store' : 'Update')

/** Under "Update Murmur on this iPhone" in Settings, when a newer app is out: it's an offer, and everything still works. */
export const updateOffer = 'A newer version of the app is out.'
