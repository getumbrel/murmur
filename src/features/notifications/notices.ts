// What a browser is still showing of what Murmur sent. A note has done its
// work once you're here: opening Murmur takes them all away, as opening
// Messages does, and what's new is on the chats themselves. One that lands
// while you're here is a banner to glance at, and isn't left behind either.
// (The desktop app and the phone apps do the same with their own.)

/** As long as a banner is up, on most systems. */
export const BANNER_MS = 6_000

const inFront = () => document.visibilityState === 'visible' && document.hasFocus()

async function clear() {
  if (!inFront()) return
  try {
    const registration = await navigator.serviceWorker.getRegistration()
    for (const notice of (await registration?.getNotifications()) ?? []) notice.close()
  } catch {
    // A browser that won't say what it's showing.
  }
}

/** Call once, where notifications come through the service worker (public/sw.js). */
export function clearNotices() {
  let banner: ReturnType<typeof setTimeout> | undefined
  void clear()
  addEventListener('focus', () => void clear())
  document.addEventListener('visibilitychange', () => void clear())
  navigator.serviceWorker.addEventListener('message', (event) => {
    if ((event.data as { type?: unknown } | null)?.type !== 'murmur:noted' || !inFront()) return
    clearTimeout(banner)
    banner = setTimeout(() => void clear(), BANNER_MS)
  })
}
