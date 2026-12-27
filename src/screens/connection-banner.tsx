import { AnimatePresence, MotionConfig, motion, useReducedMotion } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useLocation } from 'wouter'
import { useConnections } from '@/hermes/gateway'
import { useAllRestarting } from '@/hermes/restarts'
import { firstHermes, hermesOf, homeOf } from '@/hermes/instance'
import { troubleOf, useHermesIds, useServers, useWhyAway, type HermesConnection, type Trouble } from '@/state/connection'
import { signInAgain } from '@/state/carry'
import { BLIP_MS, murmurAway, useAway, type Away } from '@/state/reach'
import { Spinner } from '@/ui/spinner'
import { Buddy } from '@/ui/buddy'
import { cn } from '@/lib/cn'
import { useVisible } from '@/lib/use-visible'
import { isBuiltinHermes, outOfReach, troubleLine } from '@/features/connection/describe'
import { useAwayWords } from '@/features/connection/away-words'

// A Dynamic Island for the connection. It only speaks up when Hermes has been
// unreachable for a moment, with someone looking (blips never show, nor does
// what went while the phone slept): a small capsule drops in and springs open to
// say what's happening. If Hermes stays away it says what to check; if it's this
// device that's offline, or Murmur itself that can't be reached (away from home,
// say), it says that instead, and that the chats on screen are as they were last
// seen (state/reach.ts, state/kept.ts). Signed out by whatever stands in front
// of Murmur, it stays until you've signed in, with the button that takes you.
// When Murmur is restarting Hermes, it says just that until Hermes is back
// (hermes/restarts.ts).
// When Hermes is back it says "Connected" with a tick, folds
// back into the capsule, and goes. It hangs just below the header bar, so the
// chat's name stays readable, centred on the conversation (beside the sidebar
// on wide screens, `inset` from the left). While the splash is up (`hold`) it
// keeps quiet: the splash is already saying "one moment".
//
// With several Hermes it speaks for the one the screen in view is about (a
// chat's agent, a group), by name. On the list itself each Hermes's agents
// say so where they are (features/home/roster.tsx), so the island stays out of
// it unless none of them can be reached.

type Phase = 'hidden' | 'connecting' | 'reconnecting' | 'restarting' | 'lost' | 'back'

/** The Hermes the screen in view is about; none on a screen that's about them all. */
function hermesInView(location: string): string | null | undefined {
  const [, kind, id] = /^\/(chat|chats|agent|group)\/([^/]+)/.exec(location) ?? []
  if (!id) return undefined
  return kind === 'group' ? (homeOf(decodeURIComponent(id)) ?? firstHermes()) : hermesOf(decodeURIComponent(id))
}

const spring = { type: 'spring', visualDuration: 0.38, bounce: 0.22 } as const
const fold = { type: 'spring', visualDuration: 0.3, bounce: 0.1 } as const
const swap = { duration: 0.18, ease: [0.16, 1, 0.3, 1] } as const

export function ConnectionBanner({ inset = 0, hold = false }: { inset?: number; hold?: boolean }) {
  const [location] = useLocation()
  const ids = useHermesIds()
  const links = useConnections()
  const servers = useServers()
  const away = useAway()
  const several = ids.length > 1
  const inView = several ? hermesInView(location) : firstHermes()
  // Idle is before the first dial (Connect to Hermes is up): nothing's away yet.
  // (Signed out, a connection made before that may stand, with nothing getting through beside it.)
  const down = (id: string | null) => {
    if (away === 'signed-out') return true
    const state = links[id ?? '']?.state ?? 'idle'
    return state !== 'open' && state !== 'idle'
  }
  const about = inView !== undefined ? [inView] : ids
  const server = inView ? servers.find((s) => s.id === inView) : undefined
  // One the app can't use as it is (too old, signed out) isn't dialed: said at once, and for as long as it's so.
  const trouble = several ? troubleOf(server) : undefined
  const restarting = useAllRestarting(about)
  const phase = usePhase(
    // (Restarting from the moment it's asked: where Hermes keeps its dashboard apart, the connection hardly drops.)
    about.every(down) || restarting,
    about.some((id) => !!links[id ?? '']?.everOpened),
    hold,
    away,
    several,
    restarting,
  )
  useWhyAway(phase === 'lost' && !murmurAway(away))
  return (
    <Island
      phase={trouble && !hold ? 'lost' : phase}
      away={away}
      inset={inset}
      server={several ? server : servers[0]}
      named={several && !!server}
      trouble={trouble}
    />
  )
}

/**
 * `away`: what's out of reach for everything, once it's known and worth saying
 * (state/reach.ts). `alone`: one of several Hermes may be away by itself, which
 * only time tells. `restarting`: Murmur is restarting it, which is all there is
 * to say until it's back.
 */
function usePhase(down: boolean, everOpened: boolean, hold: boolean, away: Away | undefined, alone: boolean, restarting: boolean) {
  const [phase, setPhase] = useState<Phase>('hidden')
  const seen = useVisible()
  // Counted from when Hermes went away, not from when the splash let go, so a
  // cold start that already waited on the splash doesn't wait all over again.
  // Not counted while there's no way to any Hermes, nor while no one's looking.
  const since = useRef(0)
  if (!down || murmurAway(away) || (!seen && phase !== 'lost')) since.current = 0
  else if (!since.current) since.current = Date.now()
  const waited = () => Date.now() - since.current
  const trying = restarting ? 'restarting' : everOpened ? 'reconnecting' : 'connecting'
  // One away by itself is given up on after a while. Sooner when it was never reached at all.
  const patience = alone && !restarting ? (everOpened ? 12_000 : 6000) : Infinity

  // What it says is over: known as it's drawn, not a moment later, or the pill would first find other words for it.
  if (!down && phase !== 'hidden' && phase !== 'back') setPhase('back')
  else if (down && phase === 'lost' && !away && waited() < patience) setPhase(trying)

  // Its own effect: the one below re-runs when `everOpened` or `hold` change,
  // which would clear this timer and leave "Connected" up for good.
  useEffect(() => {
    if (phase !== 'back') return
    const t = setTimeout(() => setPhase('hidden'), 1900)
    return () => clearTimeout(t)
  }, [phase])

  useEffect(() => {
    if (!down || hold || !seen) return
    // Still away: say what's out of reach and what to check, not just "reconnecting".
    if (away || waited() >= patience) return setPhase('lost')
    // (A restart is no blip: said at once, as a message waiting on it shows it's waiting.)
    const show = setTimeout(() => setPhase(trying), restarting ? 0 : Math.max(0, BLIP_MS - waited()))
    const give = patience < Infinity ? setTimeout(() => setPhase('lost'), patience - waited()) : undefined
    return () => {
      clearTimeout(show)
      clearTimeout(give)
    }
  }, [down, everOpened, hold, seen, away, alone, restarting])

  return phase
}

/**
 * The pill itself; `phase` drives it (exported for the UI lab). `away` is
 * what's out of reach, when it's more than Hermes. `server` is the Hermes it
 * speaks for, called by its name when there are several (`named`); `trouble`
 * is why that one can't be used, when it's not just away.
 */
export function Island({
  phase,
  away,
  inset = 0,
  server,
  named = false,
  trouble,
}: {
  phase: Phase
  away?: Away
  inset?: number
  server?: Partial<HermesConnection>
  named?: boolean
  trouble?: Trouble
}) {
  // Open as a capsule first, then widen; fold back before leaving.
  const [open, setOpen] = useState(false)
  const notice = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const root = document.documentElement.style
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.contentRect.height
      root.setProperty('--connection-height', height ? `${height + 8}px` : '0px')
    })
    observer.observe(notice.current!)
    return () => {
      observer.disconnect()
      root.removeProperty('--connection-height')
    }
  }, [])
  const visible = phase !== 'hidden'
  useEffect(() => {
    if (!visible) return setOpen(false)
    // Back: open to say "Connected" (it may have folded to its face meanwhile), then fold.
    const show = setTimeout(() => setOpen(true), 140)
    const fold = phase === 'back' ? setTimeout(() => setOpen(false), 1500) : undefined
    return () => {
      clearTimeout(show)
      clearTimeout(fold)
    }
  }, [visible, phase])

  // Offline, or Murmur out of reach: it's every agent, there's nothing to
  // check, and it may last a train ride, so once it's said the island goes,
  // out of the way of what's being read. The sleeping Buddies go on saying it,
  // and a chat says it's as it was last seen. It comes back to say "Connected".
  const everything = murmurAway(away)
  const signedOut = phase === 'lost' && away === 'signed-out'
  const resting = phase === 'lost' && everything && !signedOut
  const [said, setSaid] = useState(false)
  useEffect(() => {
    if (!resting) return setSaid(false)
    const fold = setTimeout(() => setOpen(false), 6000)
    const leave = setTimeout(() => setSaid(true), 6400)
    return () => {
      clearTimeout(fold)
      clearTimeout(leave)
    }
  }, [resting, away])
  const words = useAwayWords(everything ? away : undefined)

  // By name where there's more than one to tell apart (Murmur's own goes by what it is).
  const called = named ? (isBuiltinHermes(server) ? 'Built-in Hermes' : server?.name) : undefined
  const name = called || 'Hermes'
  const [title, body] = words ?? (trouble ? [troubleLine(name, trouble), 'Settings → Server has the way back.'] : outOfReach(server, called))

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={notice}
        data-connection-notice={visible ? 'showing' : 'hidden'}
        role="status"
        aria-live="polite"
        className="pointer-events-none fixed right-(--edge-right) top-[calc(env(safe-area-inset-top)+var(--titlebar-h,3.5rem)+6px)] z-[70] flex justify-center px-4"
        // (Past the sidebar, or past the fold when a folding iPhone is part open: styles.css, "The shape of the window".)
        style={{ left: `calc(max(${inset}px, var(--pane-start, 0px)) + var(--edge-left))` }}
      >
        <AnimatePresence>
          {visible && !(resting && said) && (
            <Pill key="pill">
              {/* Icon and words crossfade together, in place, stacked in one
                  cell: the pill keeps the old size until the old words have
                  gone, then springs to fit the new ones. Never an empty frame. */}
              {/* A few points more on the left of the taller "lost" pill, so the face
                  sits as far in from the edge as its rounder corner. */}
              <span className={cn('grid size-10 flex-none place-items-center', phase === 'lost' && 'ml-1')}>
                <AnimatePresence initial={false}>
                  <motion.span
                    key={phase}
                    className="flex size-5 items-center justify-center [grid-area:1/1]"
                    initial={{ opacity: 0, scale: 0.5 }}
                    animate={{ opacity: 1, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.5, transition: swap }}
                    transition={{ ...spring, opacity: swap }}
                  >
                    <Glyph phase={phase} />
                  </motion.span>
                </AnimatePresence>
              </span>
              <span className="grid items-center">
                <AnimatePresence initial={false}>
                  {open && (
                    <motion.span
                      key={phase}
                      className="block pr-4 text-footnote font-medium whitespace-nowrap [grid-area:1/1]"
                      initial={{ opacity: 0, filter: 'blur(3px)' }}
                      animate={{ opacity: 1, filter: 'blur(0px)', transition: swap }}
                      exit={{ opacity: 0, filter: 'blur(3px)', transition: { duration: 0.12 } }}
                    >
                      {phase === 'lost' ? (
                        <span className="flex items-center gap-3">
                          {/* (No wider than a small phone leaves it: a server's name can be long.) */}
                          <Hug className="max-w-[min(15.5rem,100vw-5.75rem)] py-2.5 whitespace-normal text-balance wrap-anywhere text-white/65">
                            <span className="block text-white">{title}</span>
                            {body}
                          </Hug>
                          {signedOut && <SignIn />}
                        </span>
                      ) : phase === 'back' ? (
                        'Connected'
                      ) : phase === 'restarting' ? (
                        `${name} is restarting…`
                      ) : phase === 'connecting' ? (
                        `Connecting to ${name}…`
                      ) : (
                        `Reconnecting to ${name}…`
                      )}
                    </motion.span>
                  )}
                </AnimatePresence>
              </span>
            </Pill>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  )
}

/** To the sign-in and back, with what was waiting (state/carry.ts). */
function SignIn() {
  const [going, setGoing] = useState(false)
  return (
    <button
      type="button"
      disabled={going}
      onClick={() => {
        setGoing(true)
        void signInAgain()
      }}
      className="relative h-8 flex-none rounded-full bg-white px-3.5 text-footnote font-semibold text-black transition active:scale-95 active:opacity-80 disabled:opacity-60 after:absolute after:-inset-x-2 after:-inset-y-1.5"
    >
      Sign in
    </button>
  )
}

/**
 * A block of wrapped text as wide as its longest line. A wrapped block keeps
 * its full max-width even when every line is shorter, which would leave the
 * pill a ragged gap on the right; measured, it hugs the words.
 */
function Hug({ className, children }: { className?: string; children: ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.width = ''
    // Only the words' own boxes: a range over the element would also count
    // the full-width boxes of the blocks inside it.
    const lines: DOMRect[] = []
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    const range = document.createRange()
    while (walk.nextNode()) {
      range.selectNodeContents(walk.currentNode)
      lines.push(...range.getClientRects())
    }
    // The pill may still be springing in, scaled; measure in layout pixels.
    const scale = el.getBoundingClientRect().width / el.offsetWidth || 1
    if (!lines.length) return
    const width = (Math.max(...lines.map((r) => r.right)) - Math.min(...lines.map((r) => r.left))) / scale
    el.style.width = `${Math.ceil(width)}px`
  })
  return (
    <span ref={ref} className={cn('block', className)}>
      {children}
    </span>
  )
}

/** The black capsule. Its size springs to whatever it holds, measured. */
function Pill({ children }: { children: ReactNode }) {
  const reduce = useReducedMotion()
  const inner = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ width: number; height: number }>()
  useLayoutEffect(() => {
    const el = inner.current
    if (!el) return
    const ro = new ResizeObserver(() => setSize({ width: el.offsetWidth, height: el.offsetHeight }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  return (
    <motion.div
      className="pointer-events-auto flex items-center overflow-hidden bg-black text-white shadow-float ring-1 ring-white/10"
      style={{ borderRadius: 28 }}
      initial={{ opacity: 0, scale: 0.6, y: -8 }}
      animate={{ opacity: 1, scale: 1, y: 0, width: size?.width ?? 'auto', height: size?.height ?? 'auto' }}
      exit={{ opacity: 0, scale: 0.6, y: -8, transition: fold }}
      transition={{
        ...spring,
        opacity: { duration: 0.2 },
        ...(reduce && { width: { duration: 0 }, height: { duration: 0 } }),
      }}
    >
      <div ref={inner} className="flex w-max flex-none items-center">
        {children}
      </div>
    </motion.div>
  )
}

function Glyph({ phase }: { phase: Phase }) {
  return phase === 'lost' ? (
    <Buddy hue={278} size={22} state="offline" seed="murmur" />
  ) : phase === 'back' || phase === 'hidden' ? (
    <Tick />
  ) : (
    <Spinner size={16} className="text-white/70" />
  )
}

/** A green disc whose check draws itself in. */
function Tick() {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden>
      <circle cx="10" cy="10" r="10" fill="var(--success)" />
      <motion.path
        d="M6 10.4l2.7 2.6L14 7.6"
        fill="none"
        stroke="#fff"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={{ pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.32, delay: 0.12, ease: [0.16, 1, 0.3, 1] }}
      />
    </svg>
  )
}
