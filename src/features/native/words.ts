import type { Device, Found, Problem } from './relay'
import type { Screen } from './flow'

// The words on the app's own page (iPhone or Android), kept apart from the
// screens so they can be tested. The app is "Murmur" and what it's looking for
// is "your Murmur"; where that lives is "your Umbrel" or its address. Nobody
// here has a "server", a "host" or a "port". The app runs on iPads and Android
// tablets too, so the device is always named from what the relay says, never
// assumed.

/** Where to read how Murmur is installed, for someone who only has Hermes. */
export const GET_MURMUR_URL = 'https://github.com/getumbrel/murmur#get-murmur'

/** What the address field shows before anything is typed: the address Murmur has on an Umbrel. */
export const ADDRESS_EXAMPLE = 'umbrel.local:18793'

/** "this iPhone" (or "this phone" on Android), in a sentence. */
export const thisDevice = (device: Device | undefined) => `this ${device ?? 'device'}`

/** Android's devices go by what they are, "phone" and "tablet"; Apple's by their names. */
const android = (device: Device | undefined) => device === 'phone' || device === 'tablet'

/** An Android device by its web view's user agent, for before (or without) the relay saying: a phone's says "Mobile", a tablet's doesn't. */
export const androidDevice = (userAgent: string): Device => (/\bMobile\b/.test(userAgent) ? 'phone' : 'tablet')

/** The app, by name: "Murmur for iPhone", "Murmur for Android" (never "Murmur for phone"). */
export const appName = (device: Device | undefined) => `Murmur for ${android(device) ? 'Android' : (device ?? 'this device')}`

/** What lets Murmur onto the network, as the device's Settings names it: Local Network on Apple's, Nearby devices on Android. */
const allow = (device: Device | undefined) =>
  android(device) ? 'allow Nearby devices for Murmur in Settings' : 'turn on Local Network for Murmur in Settings'

const sentence = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)

/** "This iPhone’s Murmur": the name of the screen that says which Murmur the device opens, and of the row in Murmur's Settings that leads to it. */
export const thisDeviceTitle = (device: Device | undefined) => `${sentence(thisDevice(device))}’s Murmur`

/** What the device is on: a Mac may be on a cable, so there it's the network. */
const network = (device: Device | undefined) => (device === 'Mac' ? 'network' : 'Wi-Fi')

export type ScreenWords = { title: string; body: string }

/** A screen's title and the line under it. `found`: what a search turned up; `server`: the Murmur this device opens. */
export function screenWords(
  screen: Screen,
  { device, found = [], server }: { device?: Device; found?: Found[]; server?: Pick<Found, 'host' | 'where'> | null },
): ScreenWords {
  const here = thisDevice(device)
  const net = network(device)
  switch (screen) {
    case 'looking':
      return {
        title: 'Looking for your Murmur',
        body: `Checking your ${net} for your Umbrel, or wherever your Murmur lives.`,
      }
    case 'found':
      return found.length > 1
        ? { title: 'Which Murmur is yours?', body: `${sentence(here)} found ${found.length} on your ${net}.` }
        : { title: 'Found your Murmur', body: `Open it to talk to your agents from ${here}.` }
    case 'nothing':
      return {
        title: 'Couldn’t find your Murmur',
        body: `Check that it’s running and ${here} is on the same ${net}, then look again.`,
      }
    case 'not-allowed':
      return {
        title: 'Murmur isn’t allowed on your network',
        body: server
          ? `To open ${theMurmur(server)}, ${allow(device)}.`
          : `To look for your Murmur, ${allow(device)}.`,
      }
    case 'address':
      return { title: 'Enter an address', body: 'The one you open Murmur at in a browser, or a code from its Settings.' }
    case 'cant-reach':
      return {
        title: 'Can’t reach your Murmur',
        body: !server || server.where === 'anywhere'
          ? `Check that it’s running and ${here} is online, then try again.`
          : server.where === 'umbrel'
            ? `${server.host} isn’t answering. Check that your Umbrel is on and ${here} is on the same ${net}, then try again.`
            : `${server.host} isn’t answering. Check that Murmur is running there and ${here} is online, then try again.`,
      }
    case 'changed':
      // An Umbrel's certificate is how the app knows it's the same one. A different one is only right after a reset.
      return {
        title: 'Can’t confirm this is your Umbrel',
        body: `${server?.host ?? 'It'} answered, but not as the Umbrel ${here} knows. If you reset its certificate, connect to it again.`,
      }
    case 'this-device':
      return { title: thisDeviceTitle(device), body: `Where ${here} finds your agents.` }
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
    case 'switch':
      // Any page or message can open a code's link, so it says what the code would cost before it's used.
      return {
        title: 'Switch to a different Murmur?',
        body: `This code is for another Murmur. ${sentence(here)} would stop opening ${server ? theMurmur(server) : 'the one it opens now'}.`,
      }
  }
}

/** Meet Murmur, the first run's first screen: the line under its title, and its one button. */
export const welcomeWords = { line: 'Your agents, in your pocket.', action: 'Find my Murmur' }

/**
 * Scanning the code a Murmur shows (Settings › Anywhere › Add a phone): what
 * offers it, the screen's own words over the camera, what's said under the
 * window about a code that isn't Murmur's, the way to type it instead, and
 * what's said while the code it caught is being used, right there.
 */
export const scanWords = {
  offer: 'Scan a code',
  title: 'Scan the code',
  body: 'It’s in Murmur’s Settings, under Anywhere, then Add a phone.',
  notOurs: 'That isn’t a Murmur code.',
  type: 'Enter the code',
  /** Under the title once the code is caught, while its Murmur is asked to let this device in. */
  connecting: 'Connecting to your Murmur…',
  /** For a screen reader, the check that says it worked. */
  joined: 'Connected',
}

/** The answers to a code for another Murmur. Keeping is the big one: it's the safe one. */
export const switchWords = { keep: 'Keep my Murmur', other: 'Switch to the other one' }

/** A Murmur in a sentence: "the Murmur on your Umbrel", "your Murmur at studio.local". */
const theMurmur = (m: Pick<Found, 'host' | 'where'>) =>
  m.where === 'umbrel' ? 'the Murmur on your Umbrel' : m.where === 'anywhere' ? 'your Murmur' : `your Murmur at ${m.host}`

/** What a Murmur is, in the person's words: "On your Umbrel" with where under it, or just where it is. */
export function murmurWords(m: Pick<Found, 'host' | 'where'>): { title: string; detail?: string } {
  // One a code led to has no address worth showing: what's true of it is that it's reached from anywhere.
  if (m.where === 'anywhere') return { title: 'Your Murmur', detail: 'Wherever you are' }
  return m.where === 'umbrel' ? { title: 'On your Umbrel', detail: m.host } : { title: m.host }
}

/** The quiet line under the Murmur this device opens, once it can be reached away from home as well as at it. */
export const anywhereWords = 'Works away from home too.'

/**
 * The same, as one of several to choose from. With more than one Umbrel in the
 * house, none of them is "your Umbrel" yet: each goes by where it is, and says
 * it's an Umbrel under that.
 */
export function choiceWords(m: Pick<Found, 'host' | 'where'>, all: Pick<Found, 'where'>[]): { title: string; detail?: string } {
  const umbrels = all.filter((f) => f.where === 'umbrel').length
  return m.where === 'umbrel' && umbrels > 1 ? { title: m.host, detail: 'An Umbrel' } : murmurWords(m)
}

/** A Murmur's Open button, by name, where several are on screen and "Open" alone doesn't say which. */
export const openWords = (m: Pick<Found, 'host' | 'where'>, all: Pick<Found, 'where'>[] = [m]) =>
  m.where === 'umbrel' && all.filter((f) => f.where === 'umbrel').length > 1 ? `Open the Murmur on ${m.host}` : `Open ${theMurmur(m)}`

/** The quiet line on a Murmur that asks who you are before it opens. */
export const signInWords = (m: Pick<Found, 'where'>) =>
  m.where === 'umbrel' ? 'You’ll sign in to your Umbrel next.' : 'You’ll sign in next.'

/** The quiet line on the Murmur this device already opens, when looking for a different one finds it too. */
export const currentWords = (device: Device | undefined) => `${sentence(thisDevice(device))} opens this one now.`

/**
 * Why an address didn't work, under its field: what happened, and what to do.
 * A Hermes typed in by mistake gets the longer answer, and "How to get
 * Murmur" beside it (GET_MURMUR_URL).
 */
export function addressProblem(problem: Problem | undefined, device: Device | undefined): string {
  switch (problem) {
    case 'invalid':
      return `That doesn’t look like an address. It’s usually something like ${ADDRESS_EXAMPLE}.`
    case 'unreachable':
      return 'Couldn’t reach that address. Check that Murmur is running and the address is right.'
    case 'not-murmur':
      return 'That doesn’t look like Murmur. Use the address you open Murmur at in a browser.'
    case 'hermes':
      return `That’s Hermes itself. ${appName(device)} opens Murmur, which talks to Hermes for you. Murmur can be installed beside your Hermes.`
    case 'local-network-denied':
      return `Murmur isn’t allowed on your network. ${sentence(allow(device))}, then try again.`
    case 'code':
      return 'That code didn’t work. A code works once, for ten minutes. Get a new one in Murmur’s Settings, under Anywhere.'
    default:
      return 'Something went wrong. Try again.'
  }
}

/** Why a Murmur that was found didn't open, under its button. */
export function openProblem(problem: Problem | undefined, m: Pick<Found, 'where'>, device?: Device): string {
  if (problem === 'unreachable') {
    return m.where === 'umbrel'
      ? 'It stopped answering. Check that your Umbrel is on, then try again.'
      : 'It stopped answering. Check that it’s running, then try again.'
  }
  if (problem === 'local-network-denied') return addressProblem(problem, device)
  return 'Couldn’t open it. Try again.'
}

/** What forgetting asks first. Nothing on the Murmur itself changes. */
export const forgetWords = (device: Device | undefined) => ({
  label: 'Forget this Murmur',
  title: 'Forget this Murmur?',
  body: `${sentence(thisDevice(device))} will stop opening it. Your agents and chats stay where they are.`,
  confirm: 'Forget',
})
