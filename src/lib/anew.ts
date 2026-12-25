// Loading the page anew, where it is. Only that gets over some things: a page from before an update, whose parts have gone
// from the server since, or one that couldn't be drawn.

/**
 * Which Murmur the server gives now (server/app.ts, `pageHeaders`). It's asked of the server itself: for the rest of the
 * app, what this device keeps would answer (public/sw.js, Murmur's own apps), and that's the one already open. Nothing
 * when Murmur itself doesn't answer.
 */
export async function served() {
  const page = await fetch('/', { method: 'HEAD', cache: 'no-store', signal: AbortSignal.timeout(4000) }).catch(() => null)
  return page?.headers.has('murmur-app-floor') ? { version: page.headers.get('murmur-version') } : undefined
}

const LAST = 'murmur:anew'
/** What this doesn't get over the first time, it won't the second. */
const ONCE_IN_MS = 10 * 60_000

/** Loads the page again. False when it only just was. */
export function loadAnew() {
  try {
    if (Date.now() - Number(sessionStorage.getItem(LAST)) < ONCE_IN_MS) return false
    sessionStorage.setItem(LAST, String(Date.now()))
  } catch {
    // Nowhere to note it, so nothing would keep it from going round and round.
    return false
  }
  location.reload()
  return true
}
