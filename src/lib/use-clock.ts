import { useSyncExternalStore } from 'react'

// One clock for everything on screen that changes as time goes by: looked at twice a minute and when the
// app comes back to the front. Each reads what it shows off it, and only one that has changed renders again.

const TICK_MS = 30_000
const readers = new Set<() => void>()
let clock: ReturnType<typeof setInterval> | undefined

const tick = () => readers.forEach((read) => read())
const front = () => document.visibilityState === 'visible' && tick()

function watch(read: () => void) {
  readers.add(read)
  if (readers.size === 1) {
    clock = setInterval(tick, TICK_MS)
    document.addEventListener('visibilitychange', front)
  }
  return () => {
    readers.delete(read)
    if (readers.size) return
    clearInterval(clock)
    document.removeEventListener('visibilitychange', front)
  }
}

/** What `read` says now, kept true while it's on screen. */
export const useClock = <T extends string | boolean>(read: () => T) => useSyncExternalStore(watch, read, read)
