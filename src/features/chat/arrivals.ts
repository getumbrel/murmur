// The taps you feel for what comes to you in the chat on screen (docs/MOTION.md, "Haptics"): a soft one as the agent
// finishes, a firmer one as it stops to ask you something, a warning when its reply failed with an error to show.
// Only for the chat that's on screen (other chats are what notifications are for), once per turn: steps, helpers and
// words on the way don't count, and a turn that goes straight on to the message you queued is felt once, at the end.
// A turn you stopped is felt by nobody: your Stop was the moment. The rules every arrival keeps (the page in front, the
// person's hands not busy, not just after a tap they felt, so a reply that's back at once isn't felt twice) are
// lib/haptics.ts's.
//
// A group's round is felt once, when its last agent is done, not as each one finishes: the round is what the person
// asked for, and several agents in a row would be a buzz each.

import { useEffect, useRef } from 'react'
import { arrival, type Arrival } from '@/lib/haptics'
import { useChats, type Chat } from '@/state/chats'
import type { GroupView } from '@/state/groups'

export type Look = {
  /** The agent is at it: thinking, working, writing. */
  busy: boolean
  /** It's waiting on the person: an approval, a question, something to fill in. */
  asking: boolean
  /** Replies finished so far (a chat's `turns`), where they're counted. */
  turns?: number
  /** How it stands once at rest: come to its end, stopped, or failed with an error on screen. */
  outcome?: 'done' | 'stopped' | 'failed'
}

/** What, if anything, to feel as a chat goes from `prev` to `next`. Nothing on the first look: that's arriving at it. */
export function arrivalOf(prev: Look | undefined, next: Look): Arrival | undefined {
  if (!prev) return
  if (next.asking && !prev.asking) return 'medium'
  if (next.busy || next.asking || !(prev.busy || prev.asking)) return
  if (next.outcome === 'failed') return 'warning'
  // (Counted, a reply must have finished since: a chat merely let go of isn't one that ended.)
  if (next.outcome === 'done' && (next.turns === undefined || next.turns > (prev.turns ?? 0))) return 'soft'
}

/** A one-to-one chat as `arrivalOf` reads it. */
export function lookOfChat(c: Pick<Chat, 'status' | 'turns' | 'ended' | 'items'>): Look {
  const shown = c.status === 'error' ? c.items.findLast((i) => i.kind === 'error') : undefined
  return {
    busy: c.status === 'thinking' || c.status === 'working',
    asking: c.status === 'waiting',
    turns: c.turns ?? 0,
    // A limit with a time on it isn't a failure: its note says when it's back.
    outcome:
      c.status === 'error'
        ? shown?.kind === 'error' && !shown.restingUntil
          ? 'failed'
          : undefined
        : c.ended === 'complete'
          ? 'done'
          : c.ended
            ? 'stopped'
            : undefined,
  }
}

type Store = Pick<typeof useChats, 'getState' | 'subscribe'>
/** How a watcher feels what it finds (`play`), and when it holds back (`quiet`). */
type Watch = { play?: (kind: Arrival) => unknown; quiet?: () => boolean }

/**
 * Feels chat `id`'s arrivals from `store` (the chats) through `play`, until stopped. Read once its changes have
 * settled (a microtask on), so a reply that hands straight on to a queued message reads as one turn still going.
 * `quiet` says when not to: a call is on, and speaks for itself.
 */
export function watchChat(id: string, { store = useChats, play = arrival, quiet = () => false }: Watch & { store?: Store } = {}) {
  let prev: Look | undefined
  let queued = false
  let stopped = false
  const look = () => {
    queued = false
    if (stopped) return
    const chat = store.getState().chats[id]
    // (Still reading its history: what it was doing when it opened is where it starts.)
    if (!chat?.ready) return void (prev = undefined)
    const next = lookOfChat(chat)
    const kind = arrivalOf(prev, next)
    prev = next
    if (kind && !quiet()) play(kind)
  }
  look()
  const unsubscribe = store.subscribe(() => {
    if (queued || stopped) return
    queued = true
    queueMicrotask(look)
  })
  return () => {
    stopped = true
    unsubscribe()
  }
}

/** The chat on screen's arrivals, felt. */
export function useChatArrivals(id: string | undefined, quiet?: () => boolean) {
  const hush = useRef(quiet)
  hush.current = quiet
  useEffect(() => (id ? watchChat(id, { quiet: () => !!hush.current?.() }) : undefined), [id])
}

/** A group's round must stay over this long to be over: between two agents, a look can catch it at rest. */
export const ROUND_SETTLES_MS = 800

/**
 * Follows a group's view, feeling what `arrivalOf` says of it: the round's end, once it has stayed ended for
 * ROUND_SETTLES_MS; an agent asking at once. Returns the next view's handler and a way to stop.
 */
export function groupArrivals({ play = arrival, quiet = () => false, settles = ROUND_SETTLES_MS }: Watch & { settles?: number } = {}) {
  let prev: Look | undefined
  /** Stop was pressed during this round. */
  let stopped = false
  let pending: ReturnType<typeof setTimeout> | undefined
  return {
    see(view: Pick<GroupView, 'loaded' | 'working' | 'stopping' | 'active' | 'items'>) {
      if (!view.loaded) return void (prev = undefined)
      if (view.stopping) stopped = true
      const asking = view.active?.phase === 'waiting'
      const busy = view.working && !asking
      const failed = view.items.at(-1)?.kind === 'error'
      const next: Look = { busy, asking, outcome: stopped ? 'stopped' : failed ? 'failed' : 'done' }
      const kind = arrivalOf(prev, next)
      prev = next
      if (!busy && !asking) stopped = false
      // Moving again: the round wasn't over.
      if (busy || asking) {
        clearTimeout(pending)
        pending = undefined
      }
      if (!kind || quiet()) return
      if (kind === 'medium') return void play(kind)
      clearTimeout(pending)
      pending = setTimeout(() => {
        pending = undefined
        if (!quiet()) play(kind)
      }, settles)
    },
    stop() {
      clearTimeout(pending)
    },
  }
}

/** The group on screen's arrivals, felt. */
export function useGroupArrivals(id: string, view: GroupView, quiet?: () => boolean) {
  const hush = useRef(quiet)
  hush.current = quiet
  const watcher = useRef<ReturnType<typeof groupArrivals>>(undefined)
  useEffect(() => {
    const w = groupArrivals({ quiet: () => !!hush.current?.() })
    watcher.current = w
    return () => {
      w.stop()
      watcher.current = undefined
    }
  }, [id])
  const { loaded, working, stopping, active, items } = view
  useEffect(() => {
    watcher.current?.see({ loaded, working, stopping, active, items })
  }, [loaded, working, stopping, active, items])
}
