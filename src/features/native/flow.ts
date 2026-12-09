import type { Found, RelayState } from './relay'

// Which screen the app's own page is on, kept apart from the screens so
// it can be tested. The page starts where the relay's answer puts it, and the
// search for a Murmur ends on one of three screens.

/**
 * A place in the page:
 *   welcome      Meet Murmur, a first run's first screen: nothing is looked for until its button is pressed
 *   search       looking for a Murmur, then what it found (found, nothing, or not allowed to look)
 *   address      typing one's address instead
 *   cant-reach   this device's Murmur isn't answering
 *   blocked      the device won't let the app reach it
 *   changed      its Umbrel answers, but not as the one this device knows
 *   this-device  which Murmur this device opens (from Murmur's Settings)
 *   switch       a code for another Murmur arrived: switch to it, or keep this one
 *   scan         the camera, held up to the code a Murmur shows in its Settings
 */
export type View = 'welcome' | 'search' | 'address' | 'cant-reach' | 'blocked' | 'changed' | 'this-device' | 'switch' | 'scan'

/** Where the page starts. With no answer from the relay there's nothing to go on, so it looks. */
export function homeFor(state: Pick<RelayState, 'server' | 'reach'> | null): View {
  if (!state?.server) return 'search'
  if (state.reach === 'unreachable') return 'cant-reach'
  if (state.reach === 'local-network-denied') return 'blocked'
  if (state.reach === 'identity-changed') return 'changed'
  return 'this-device'
}

/**
 * Where the page starts, and what's under it for Back. A first run (no
 * Murmur, and this device has never met one) opens on Meet Murmur, and only
 * there: never from Murmur's Settings, after Forget (a Murmur was chosen
 * before, so it's been met), or under a code from a link, which goes to its
 * Murmur at once. With no answer from the relay there's no knowing it's a
 * first run, so it looks, as it always has. `first`: the playground's own start.
 */
export function startOf(state: Pick<RelayState, 'server' | 'reach'> | null, { linked, met, first }: { linked?: boolean; met: boolean; first?: View }): View[] {
  if (linked) return codeLands(state)
  const home = homeFor(state)
  if (first === 'welcome' || (!first && home === 'search' && state && !met)) return ['welcome']
  return first && first !== home ? [home, first] : [home]
}

/**
 * Where a code from a link lands. On a first run it's sent at once, from the
 * address as if pasted in. With a Murmur already chosen it asks first, on its
 * own with no way round it: any page or message can open such a link, and one
 * tap mustn't swap the person's Murmur for someone else's. When the relay
 * couldn't say, it waits in the address for the person's own Connect.
 */
export const codeLands = (state: Pick<RelayState, 'server' | 'reach'> | null): View[] =>
  state?.server ? ['switch'] : sendCode(state)

/** Where a code is sent from: the address, over where the page starts, so Back and a code that didn't work are as for one pasted in. */
export const sendCode = (state: Pick<RelayState, 'server' | 'reach'> | null): View[] => [homeFor(state), 'address']

/**
 * Whether the page looks for a Murmur now. It looks the moment the search is on screen, or waiting behind the
 * address, with nothing to press; but not behind a code on its way to its Murmur (looking asks the person to let the
 * app onto their network, which a code never needs), and not while Meet Murmur's mark is still landing (the device's
 * question about the network comes once it has, over a Buddy already looking, never over the glide).
 */
export function looksNow(stack: View[], { linked, landing }: { linked: boolean; landing: boolean }) {
  if (landing) return false
  return linked ? stack[stack.length - 1] === 'search' : stack.includes('search')
}

/** A code is held for the person's own tap unless the page knows for certain there's no Murmur to lose. */
export const codeHeld = (state: Pick<RelayState, 'server'> | null) => !state || !!state.server

/** How a search stands: still out, or what came back. */
export type Search = { is: 'looking' } | { is: 'found'; found: Found[] } | { is: 'nothing' } | { is: 'not-allowed' }

/**
 * What a look around came to. Anything found is shown, an Umbrel first and
 * each Murmur once; nothing found because the device wouldn't let the app look says
 * so; and a relay that didn't answer found nothing.
 */
export function looked(answer: { found: Found[]; denied: boolean } | undefined): Search {
  const seen = new Set<string>()
  const found = (answer?.found ?? []).filter((f) => !seen.has(f.origin) && seen.add(f.origin))
  if (found.length) return { is: 'found', found: [...found].sort((a, b) => rank(a) - rank(b)) }
  return answer?.denied ? { is: 'not-allowed' } : { is: 'nothing' }
}

const rank = (f: Found) => (f.where === 'umbrel' ? 0 : 1)

/**
 * The one screen showing, by name: what the words and the Buddy go by.
 *   scan                the camera, with a window for the code
 *   camera-denied       the device won't let Murmur use it
 *   camera-unavailable  it's there, but something else has it (or it failed)
 */
export type Screen =
  | 'looking'
  | 'found'
  | 'nothing'
  | 'not-allowed'
  | 'address'
  | 'cant-reach'
  | 'changed'
  | 'this-device'
  | 'switch'
  | 'scan'
  | 'camera-denied'
  | 'camera-unavailable'

/** How the camera stands on the scanning screen: asked for, showing, or why it isn't. `none`: there's no camera after all. */
export type Camera = 'starting' | 'on' | 'denied' | 'unavailable' | 'none'

export function screenOf(view: View, search: Search, camera: Camera = 'starting'): Screen {
  if (view === 'blocked') return 'not-allowed'
  if (view === 'welcome') return 'looking'
  if (view === 'scan') return camera === 'denied' ? 'camera-denied' : camera === 'unavailable' ? 'camera-unavailable' : 'scan'
  return view === 'search' ? search.is : view
}

// ── Scanning a code ──
// Scan a code opens the camera over wherever the person is (Couldn't find
// your Murmur, or the address). Back goes back there. A code it sees, or
// "Enter the code" in its place, goes on from the address, as a pasted code
// does: so Back from there is to where the scanning began, never to the
// camera again.

/** The camera, over where the person is. */
export const scanFrom = (stack: View[]): View[] => (stack[stack.length - 1] === 'scan' ? stack : [...stack, 'scan'])

/** From the scanner to the address (with what it saw, or for typing): the address takes the camera's place, or is gone back to when that's where it opened. */
export function fromScan(stack: View[]): View[] {
  const under = stack[stack.length - 1] === 'scan' ? stack.slice(0, -1) : stack
  return under[under.length - 1] === 'address' ? under : [...under, 'address']
}

/** What the Frame shows: the place itself, or while the camera is up, the place it's over (it's there when the camera goes). */
export function framed(stack: View[], camera: Camera): View {
  const view = stack[stack.length - 1]
  if (view !== 'scan' || camera === 'denied' || camera === 'unavailable') return view
  return stack[stack.length - 2] ?? 'search'
}

/**
 * A Murmur's code, as its picture holds it: murmur://anywhere/ and 69
 * letters (Settings › Anywhere › Add a phone; server/anywhere.ts writes it),
 * maybe with where to start looking after a "?". Anything else a camera sees
 * is someone else's code. The relay judges the rest, as it does a pasted one.
 */
export function isCode(text: string) {
  return /^murmur:(\/\/)?anywhere\/[a-z2-7]{69}(\?\S*)?$/i.test(text.trim())
}

/**
 * An address as it goes to the relay: what was typed, less the space or line
 * break a paste or a phone's keyboard leaves at either end. The relay reads
 * the rest ("umbrel.local", "192.168.1.20:3000", "https://…") and says when
 * it isn't one.
 */
export const tidyAddress = (typed: string) => typed.trim()
