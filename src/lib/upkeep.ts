// Background upkeep (keeping every agent's settings in step) must never
// compete with what the person is doing. Browsers allow six requests at a time
// per server and some Hermes config reads take seconds, so a burst of upkeep
// would queue their own taps behind it. Jobs here run one at a time, each only
// once the page is idle, and what's been done is remembered across reloads so
// most page loads have nothing to do at all.

import { useEffect } from 'react'
import { hermesIds } from '@/hermes/instance'

let queue: Promise<unknown> = Promise.resolve()

/** How long a job may hold the queue where there are several Hermes: one that's away keeps its jobs waiting, and the others' mustn't wait with them. */
const HOLD_MS = 45_000

const idle = () =>
  new Promise<void>((resolve) => {
    // A beat first, so the screen's own requests go out ahead of us.
    setTimeout(() => {
      if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), { timeout: 3000 })
      else resolve()
    }, 800)
  })

/** Runs `job` after every job queued before it, once the page is idle. */
export function upkeep<T>(job: () => Promise<T>): Promise<T> {
  const run = queue.then(idle).then(job)
  const held = hermesIds().length > 1 ? Promise.race([run, new Promise((next) => setTimeout(next, HOLD_MS))]) : run
  queue = held.catch(() => {})
  return run
}

/**
 * Brings agents up to date with something, those made in other apps included,
 * whenever there's another and one of them is `behind`. One whose turn fails
 * is left for the next load. Mount once.
 */
export function useCatchUp(agentIds: readonly string[] | undefined, behind: (id: string) => boolean, catchUp: (ids: string[]) => Promise<unknown>) {
  const key = agentIds?.join('\n') ?? ''
  useEffect(() => {
    const ids = key ? key.split('\n') : []
    if (ids.some(behind)) void upkeep(() => catchUp(ids)).catch(() => {})
  }, [key])
}

/**
 * A set of ids kept in this browser across reloads, forgotten after `ttl` so
 * changes made in other apps are still caught up eventually.
 */
export function rememberedSet(key: string, ttl = 24 * 60 * 60_000) {
  let ids = new Set<string>()
  let at = Date.now()
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as { ids: string[]; at: number } | null
    if (saved && Date.now() - saved.at < ttl) {
      ids = new Set(saved.ids)
      at = saved.at
    }
  } catch {
    // Private mode or junk: start empty.
  }
  const save = () => {
    try {
      localStorage.setItem(key, JSON.stringify({ ids: [...ids], at }))
    } catch {
      // Private mode: remembered for this page load only.
    }
  }
  return {
    has: (id: string) => ids.has(id),
    add: (id: string) => void (ids.add(id), save()),
    delete: (id: string) => void (ids.delete(id), save()),
    clear: () => void (ids.clear(), (at = Date.now()), save()),
  }
}
