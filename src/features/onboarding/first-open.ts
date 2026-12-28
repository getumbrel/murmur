import { isNative, native, type MurmurNative } from '@/lib/native'
import type { Agent } from '@/state/agents'
import type { Readiness } from '@/state/readiness'

// The first time this device opens a Murmur. In Murmur's own iPhone and
// Android apps (src/lib/native.ts) two things differ from a browser:
// - A Murmur that's already in use greets the person's own agents before Home
//   ("Your agents are here", /welcome/here), once, as choosing a Hermes that
//   has agents does. Only when it opens at Home: opened straight into a chat
//   (a tapped notification) it goes straight in, as in a browser. That's what
//   they came for, and a greeting afterwards would tell them what they know.
// - The app's own page has just played the murmuration (src/features/native/),
//   so a new Murmur's first-run steps here start past the welcome.
// In a browser neither: a Murmur in use goes straight in, a new one is welcomed.

/** Someone uses this Hermes already: it has more than one agent, or any chat. */
export const isInUse = (agents: readonly Pick<Agent, 'lastChat'>[]) => agents.length > 1 || agents.some((a) => a.lastChat)

/**
 * A brand-new Hermes: it has only its main agent, and none of that agent's `chats`. The roster has a say in that too.
 * It can be first to know of a chat had on another device, and one that's in use never shapes its first agent.
 */
export const isBrandNew = (agents: readonly Pick<Agent, 'lastChat'>[], chats: readonly unknown[]) =>
  agents.length === 1 && !isInUse(agents) && chats.length === 0

/** Where the first open of a Murmur goes, as far as the welcome is concerned. */
export type FirstOpen = {
  /** It counts as welcomed on this device from now on. */
  welcomed: boolean
  /** Its agents gather on screen before Home. */
  gather: boolean
}

/**
 * The first open, once Hermes has said whether it can think and who its agents
 * are. `path` is where it opened.
 */
export function firstOpen(readiness: Readiness, inUse: boolean, path: string, app = isNative): FirstOpen {
  const welcomed = readiness === 'needs-welcome' && inUse
  return { welcomed, gather: welcomed && app && path === '/' }
}

/**
 * The welcome step, for someone not yet welcomed here. In a browser it plays.
 * In the app it waits, as the splash, until it's known where things stand
 * (whether there's a model, and for a ready Hermes whether it's brand new),
 * then is passed as if Get started had been pressed; a Hermes that didn't
 * answer leaves for Home, where the banner says why.
 */
export function atWelcome(readiness: Readiness, fresh: boolean | undefined, app = isNative): 'play' | 'wait' | 'pass' | 'leave' {
  if (!app) return 'play'
  if (readiness === 'needs-setup') return 'pass'
  if (readiness === 'unknown') return 'leave'
  if ((readiness === 'ready' || readiness === 'needs-welcome') && fresh !== undefined) return 'pass'
  return 'wait'
}

/**
 * Says Murmur itself is on screen (MurmurNative.settled), once a page: the app's moment to ask what the device
 * has to ask (notifications). Never while the splash is up or anything under /welcome is (a first run, the
 * gathering), and never in a browser. One of these per page; `settle` is the page's.
 */
export function settler(app: Pick<MurmurNative, 'settled'> | undefined = native) {
  let said = false
  return ({ booting, onboarding }: { booting: boolean; onboarding: boolean }) => {
    if (said || booting || onboarding || !app?.settled) return false
    said = true
    app.settled()
    return true
  }
}

export const settle = settler()
