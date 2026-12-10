// A Hermes that Murmur is restarting (server/restarts.ts says when it does).
// From the moment it's asked until that Hermes's connection is back and
// talking (hermes/gateway.ts), it's restarting: the island says so (screens/
// connection-banner.tsx), a message sent waits (state/chats.ts), and nothing
// calls Hermes out of reach (state/reach.ts), unless it's still not back long
// after (RESTART_MS).
//
// This page's own restarts are noted as they're asked (rest.ts); another
// page's, from Murmur's server, when this one's connection drops (gateway.ts).

import { create } from 'zustand'

/** As long as Murmur's server keeps one (server/restarts.ts). */
export const RESTART_MS = 90_000

/** When each Hermes was asked to restart, by Hermes. */
const useRestarts = create<Record<string, number>>(() => ({}))
const key = (hermes: string | null | undefined) => hermes ?? ''
const timers = new Map<string, ReturnType<typeof setTimeout>>()
/** When each Hermes's connection last came back (open, and talking): a restart asked before then is over. */
const opened = new Map<string, number>()

/** A Hermes was asked to restart, `ago` ms ago (this page: now). */
export function noteRestart(hermes: string | null | undefined, ago = 0) {
  const k = key(hermes)
  const at = Date.now() - ago
  // (The server's word for one already noted comes a few ms either way each time it's read: the same restart.)
  if (ago >= RESTART_MS || at <= (opened.get(k) ?? 0) || at < (useRestarts.getState()[k] ?? 0) + 2000) return
  useRestarts.setState({ [k]: at })
  clearTimeout(timers.get(k))
  timers.set(k, setTimeout(() => over(k), at + RESTART_MS - Date.now()))
}

/** Murmur's server's list: how long ago each Hermes it's restarting was asked to, in ms. */
export function noteRestarts(list: unknown) {
  if (!list || typeof list !== 'object') return
  for (const [hermes, ago] of Object.entries(list)) if (typeof ago === 'number' && ago >= 0) noteRestart(hermes, ago)
}

/** A restart that isn't happening after all: Hermes refused it, or it left this page's connection be. */
export function endRestart(hermes: string | null | undefined) {
  const k = key(hermes)
  if (k in useRestarts.getState()) over(k)
}

/**
 * Asks Murmur's server which Hermes it's restarting (asked by another page, or by the server
 * itself): a connection that just dropped may be one of them. (With several Hermes, the others'
 * connections stay up, so nothing else would ask.)
 */
export async function readRestarts() {
  try {
    const res = await fetch('/murmur/session', { cache: 'no-store', signal: AbortSignal.timeout(4000) })
    if (res.ok) noteRestarts(((await res.json().catch(() => null)) as { restarting?: unknown } | null)?.restarting)
  } catch {
    // (Murmur's server away too: the connection says the rest, state/reach.ts.)
  }
}

/** A Hermes's connection is back and talking: whatever restart was asked before now is over. */
export function noteOpened(hermes: string | null) {
  const k = key(hermes)
  opened.set(k, Date.now())
  if (k in useRestarts.getState()) over(k)
}

function over(k: string) {
  clearTimeout(timers.get(k))
  timers.delete(k)
  const { [k]: _, ...rest } = useRestarts.getState()
  useRestarts.setState(rest, true)
}

/** Whether a Hermes's connection has opened again since `at` (a restart from before then is over). */
export const openedSince = (hermes: string | null | undefined, at: number) => (opened.get(key(hermes)) ?? 0) > at

/** Whether a Hermes is restarting at Murmur's asking right now. */
export const isRestarting = (hermes: string | null | undefined) => key(hermes) in useRestarts.getState()

/** The same, as it changes. */
export const useRestarting = (hermes: string | null | undefined) => useRestarts((s) => key(hermes) in s)

/** Whether every one of these Hermes is restarting, as it changes. */
export const useAllRestarting = (hermes: readonly (string | null)[]) =>
  useRestarts((s) => hermes.length > 0 && hermes.every((h) => key(h) in s))

/** Calls `fn` whenever what's restarting changes. */
export const onRestarts = (fn: () => void) => useRestarts.subscribe(fn)
