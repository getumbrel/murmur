// How a Hermes reads on screen. A Hermes is a "server" there (the machine it
// runs on, by name), so it never reads like the main agent, which Hermes also
// calls "Hermes".

import type { HermesConnection, KnownHermes, Trouble } from '@/state/connection'
import { BUILTIN_ID } from '@/state/setup'

/** Where the Hermes Agent app answers on an Umbrel. */
const UMBREL_HOST = 'hermes-agent_web_1'

/** Whether this is the Hermes Agent app on this Umbrel (at its fixed address), saved or set by umbrelOS. */
export function isUmbrelHermes(c: Partial<Pick<HermesConnection, 'url'>> | undefined) {
  try {
    return !!c?.url && new URL(c.url).hostname === UMBREL_HOST
  } catch {
    return false
  }
}

/** Whether this is the Hermes that comes with Murmur. */
export function isBuiltinHermes(c: Partial<Pick<HermesConnection, 'id' | 'source'>> | undefined) {
  return !!c && (c.id === BUILTIN_ID || c.source === 'builtin')
}

/** Which way a Hermes's dot goes. The built-in on its first start is on its way, not down. */
export const toneOf = (c: Pick<KnownHermes, 'status' | 'outdated'>, starting = false): 'success' | 'danger' | 'warning' =>
  c.outdated ? 'warning' : c.status === 'connected' ? 'success' : c.status === 'unreachable' && !starting ? 'danger' : 'warning'

/** A token failure needs attention on the server. There is no password to type here. */
export const tokenError = (c?: HermesConnection) =>
  c?.mode === 'token' && (c.status === 'needs-login' || c.status === 'bad-login') ? c.error : undefined

/** What one server needs, on its agents' rows and in the chat that's open. */
export function troubleLine(name: string, trouble: Trouble) {
  if (trouble === 'outdated') return `${name} needs an update`
  if (trouble === 'access') return `Murmur needs access to ${name}`
  return `${name} needs signing in`
}

/**
 * "umbrel.local · Hermes 0.22.7", or what's wrong, in a few words. Where it
 * is, never a container's name: the built-in "Comes with Murmur", the Hermes
 * Agent app is "On this Umbrel".
 */
export function hermesDetail(c: KnownHermes, { starting = false } = {}) {
  const where = isBuiltinHermes(c) ? 'Comes with Murmur' : isUmbrelHermes(c) ? 'On this Umbrel' : hostOf(c.url)
  if (c.outdated) return `Needs an update · ${where}`
  if (c.status !== 'connected' && starting) return `Starting up · ${where}`
  if (c.status === 'unreachable') return `Can’t reach it · ${where}`
  if (tokenError(c)) return `Needs access · ${where}`
  if (c.status !== 'connected') return `Needs signing in · ${where}`
  return [where, c.hermesVersion && `Hermes ${c.hermesVersion}`].filter(Boolean).join(' · ')
}

export function hostOf(url: string) {
  try {
    const u = new URL(url)
    return u.host + u.pathname.replace(/\/$/, '')
  } catch {
    return url
  }
}

export const UPDATE_IMAGE = 'In Docker, run the latest Hermes image with the same data folder.'

export function updateInstructions(umbrel: boolean, fromImage?: boolean) {
  if (umbrel) return 'Open the App Store on your Umbrel, find Hermes Agent and tap Update.'
  if (fromImage) return UPDATE_IMAGE
  return 'On the computer running Hermes, run “hermes update”, then restart it.'
}
