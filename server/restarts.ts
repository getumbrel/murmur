// The Hermes Murmur is restarting, by id. Murmur restarts a Hermes now and
// then: an agent's timezone filled in, messaging set up where Hermes can't
// start it on the spot. Its connections drop for the seconds that takes, and
// every page should say so as a restart, not as Hermes gone. Every restart
// goes through Murmur's server, asked by a page (proxy.ts) or made by the
// server itself (hermes.ts `send`), and is noted here. A page reads the list
// when its connection goes quiet (/murmur/session, src/state/reach.ts), so a
// restart asked on the phone reads as one on the laptop too.

/** Long enough for a restart on a slow box; a Hermes that's still not back after it is away. */
export const RESTART_MS = 90_000

const RESTART = /^\/api\/gateway\/restart\/?$/

const since = new Map<string, number>()

/** Notes a call that restarts a Hermes (`path` as Hermes takes it, query and all). */
export function noteIfRestart(hermes: string, method: string | undefined, path: string) {
  if (method === 'POST' && RESTART.test(path.split('?')[0])) since.set(hermes, Date.now())
}

/** How long ago each Hermes still restarting was asked to, in ms. */
export function restarting(now = Date.now()): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [hermes, at] of since) {
    if (now - at < RESTART_MS) out[hermes] = now - at
    else since.delete(hermes)
  }
  return out
}
