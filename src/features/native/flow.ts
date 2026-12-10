import type { RelayState } from './relay'

// Which screen the app's own page is on, kept apart from the screens so
// it can be tested. The page starts where the relay's answer puts it. A
// Murmur comes to be this device's one way: by the code it shows.

/**
 * A place in the page:
 *   welcome        Meet Murmur, a first run's first screen
 *   connect        where the code is, and the way to scan it or type it
 *   code           typing (pasting) the code instead
 *   cant-reach     this device's Murmur isn't answering
 *   removed        a Murmur this device opened no longer lets it in (it was removed there), and the app has let it go
 *   update-app     its Murmur is newer than this app can work with
 *   update-murmur  its Murmur is older than this app needs
 *   this-device    the Murmurs this device knows, and which it opens (from Murmur's Settings)
 *   another        a code for a Murmur this device doesn't know arrived by a link: take it, or keep to this one
 *   scan           the camera, held up to the code a Murmur shows in its Settings
 */
export type View = 'welcome' | 'connect' | 'code' | 'cant-reach' | 'removed' | 'update-app' | 'update-murmur' | 'this-device' | 'another' | 'scan'

type Standing = Pick<RelayState, 'murmur' | 'reach' | 'removed'>

/**
 * Where the page starts. With no answer from the relay there's nothing to go on, so it's where a code goes. A Murmur
 * that let this device go is said first, whatever's left: the person was using it a moment ago.
 */
export function homeFor(state: Standing | null): View {
  if (state?.removed) return 'removed'
  if (!state?.murmur) return 'connect'
  if (state.reach === 'unreachable') return 'cant-reach'
  if (state.reach === 'app-too-old') return 'update-app'
  if (state.reach === 'murmur-too-old') return 'update-murmur'
  return 'this-device'
}

/**
 * Where the page starts, and what's under it for Back. A first run (no
 * Murmur, and this device has never met one) opens on Meet Murmur, and only
 * there: never from Murmur's Settings, after Forget (a Murmur was chosen
 * before, so it's been met), or under a code from a link, which goes to its
 * Murmur at once. With no answer from the relay there's no knowing it's a
 * first run. `first`: the playground's own start.
 */
export function startOf(
  state: (Standing & Pick<RelayState, 'murmurs'>) | null,
  { linked, met, first }: { linked?: string; met: boolean; first?: View },
): View[] {
  if (linked) return codeLands(state, linked)
  const home = homeFor(state)
  if (first === 'welcome' || (!first && home === 'connect' && state && !met)) return ['welcome']
  return first && first !== home ? [home, first] : [home]
}

/**
 * Where a code from a link lands. On a first run it's sent at once, from
 * where a code is typed, as if pasted in. So is a plain or built-in-relay
 * code for the Murmur this device already opens: nothing is lost by it. One
 * for any other Murmur (even another this device already knows), or one that
 * points at a custom relay, asks first when this device has a Murmur already,
 * on its own with no way round it: any page or message can open such a link,
 * and one tap mustn't silently switch Murmurs or dial an attacker's relay.
 * When the relay couldn't say, it waits where a code is typed for the person's
 * own Connect.
 */
export const codeLands = (state: (Standing & Pick<RelayState, 'murmurs'>) | null, code: string): View[] =>
  asksFirst(state, code) ? ['another'] : sendCode(state)

/** Where a code is sent from: where one is typed, over where the page starts, so Back and a code that didn't work are as for one pasted in. */
export const sendCode = (state: Standing | null): View[] => [homeFor(state), 'code']

/**
 * Whether a code from a link asks first, when this device has a Murmur of its
 * own: always for a different Murmur (even one already in `murmurs`), for an
 * invalid code, or for any code carrying a custom `?r=` relay URL.
 */
export const asksFirst = (state: Pick<RelayState, 'murmur' | 'murmurs'> | null, code: string) => {
  if (!state?.murmur) return false
  const id = codeId(code)
  return !id || id !== state.murmur.id || hasCustomRelay(code)
}

/** A code from a link is held for the person's own tap unless the page knows for certain nothing's lost by sending it. */
export const codeHeld = (state: Pick<RelayState, 'murmur' | 'murmurs'> | null, code: string) => !state || asksFirst(state, code)

/**
 * The one screen showing, by name: what the words and the Buddy go by.
 *   scan                the camera, with a window for the code
 *   camera-denied       the device won't let Murmur use it
 *   camera-unavailable  it's there, but something else has it (or it failed)
 */
export type Screen = Exclude<View, 'welcome'> | 'camera-denied' | 'camera-unavailable'

/** How the camera stands on the scanning screen: asked for, showing, or why it isn't. `none`: there's no camera after all. */
export type Camera = 'starting' | 'on' | 'denied' | 'unavailable' | 'none'

export function screenOf(view: View, camera: Camera = 'starting'): Screen {
  // (Under Meet Murmur, for the moment it leaves: the screen it leaves for.)
  if (view === 'welcome') return 'connect'
  if (view === 'scan') return camera === 'denied' ? 'camera-denied' : camera === 'unavailable' ? 'camera-unavailable' : 'scan'
  return view
}

/** Screens that stand in for this device's Murmur, when it can't be shown. */
const STAND_INS: View[] = ['cant-reach', 'update-app', 'update-murmur']

/**
 * Where Done goes on this device's Murmurs: null to open the Murmur, which is
 * where Murmur's Settings opened it from. Opened from a screen standing in
 * for that Murmur (it isn't answering, say), and with that Murmur still the
 * one this device opens, it goes back to that screen, as Back does: opening
 * the Murmur would only find it as it was. `same`: the Murmur it opens is
 * still the one the page started with (not another opened or left after a
 * Forget).
 */
export function doneFrom(stack: View[], same: boolean): View[] | null {
  const under = stack[stack.length - 2]
  return same && under && STAND_INS.includes(under) ? stack.slice(0, -1) : null
}

// ── Scanning a code ──
// Scan the code opens the camera over wherever the person is (Connect to your
// Murmur, or where a code is typed). Back goes back there. A code it sees, or
// "Enter the code" in its place, goes on from where a code is typed, as a
// pasted one does: so Back from there is to where the scanning began, never
// to the camera again.

/** The camera, over where the person is. */
export const scanFrom = (stack: View[]): View[] => (stack[stack.length - 1] === 'scan' ? stack : [...stack, 'scan'])

/** From the scanner to where a code is typed (with what it saw, or for typing): that takes the camera's place, or is gone back to when that's where it opened. */
export function fromScan(stack: View[]): View[] {
  const under = stack[stack.length - 1] === 'scan' ? stack.slice(0, -1) : stack
  return under[under.length - 1] === 'code' ? under : [...under, 'code']
}

/** What the Frame shows: the place itself, or while the camera is up, the place it's over (it's there when the camera goes). */
export function framed(stack: View[], camera: Camera): View {
  const view = stack[stack.length - 1]
  if (view !== 'scan' || camera === 'denied' || camera === 'unavailable') return view
  return stack[stack.length - 2] ?? 'connect'
}

// ── The code ──

const CODE = /^murmur:(?:\/\/)?anywhere\/([a-z2-7]{69})(?:\/(?:fra|nyc|sgp)|\?r=([^\s#]+))?$/i
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567'
const UMBREL_RELAY_HOSTS = new Set([
  'murmur-relay-fra.umbrel.com',
  'murmur-relay-nyc.umbrel.com',
  'murmur-relay-sgp.umbrel.com',
])

/** Whether a code carries a `?r=` relay URL other than Murmur's own three relays. */
function hasCustomRelay(text: string): boolean {
  const raw = CODE.exec(text.trim())?.[2]
  if (!raw) return false
  try {
    const url = new URL(decodeURIComponent(raw))
    return !(
      url.protocol === 'https:' &&
      !url.username &&
      !url.password &&
      !url.port &&
      (url.pathname === '' || url.pathname === '/') &&
      !url.search &&
      !url.hash &&
      UMBREL_RELAY_HOSTS.has(url.hostname.toLowerCase())
    )
  } catch {
    return true
  }
}

/**
 * A Murmur's code, as its picture holds it: murmur://anywhere/ and 69
 * letters (Settings › Devices › Add a device; server/anywhere.ts writes it),
 * maybe with where to start looking: one of Murmur's own relays by its short
 * name after a "/" (MURMUR://ANYWHERE/…/FRA, all in capitals, the compact
 * form), or someone else's after "?r=". Any case. Anything else a camera sees
 * is someone else's code. The relay judges the rest, as it does a pasted one.
 */
export function isCode(text: string) {
  return codeId(text) !== null
}

/**
 * Which Murmur a code is for: the id the app knows it by (64 hex), which the
 * code carries in the open after one byte that says what kind of code it is
 * (version 1) and before the ten-byte secret, with zero trailing base32
 * padding bits. Null when it isn't a valid code.
 */
export function codeId(text: string) {
  const letters = CODE.exec(text.trim())?.[1].toLowerCase()
  if (!letters) return null
  const bytes: number[] = []
  let held = 0
  let bits = 0
  for (const letter of letters) {
    held = (held << 5) | ALPHABET.indexOf(letter)
    bits += 5
    if (bits < 8) continue
    bits -= 8
    bytes.push((held >>> bits) & 255)
    held &= (1 << bits) - 1
  }
  if (held !== 0 || bytes.length !== 43 || bytes[0] !== 1) return null
  return bytes
    .slice(1, 33)
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * A code as it goes to the relay: what was typed or pasted, less the space or
 * line break a paste or a phone's keyboard leaves at either end. The relay
 * reads the rest, and says when it isn't one.
 */
export const tidyCode = (typed: string) => typed.trim()
