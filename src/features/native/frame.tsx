import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Buddy, type BuddyState } from '@/ui/buddy'
import { ByUmbrel } from '@/ui/brand'
import { cn } from '@/lib/cn'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { BrandHeader } from '@/features/connection/brand-header'
import { BackPill } from '@/features/onboarding/step'
import { Bloom } from '@/features/onboarding/bloom'
import { useKeyboardInset } from '@/features/chat/use-keyboard-inset'
import './shell.css'

// The one frame every screen of the app's own page sits in, laid out
// like sign-in and Connect to Hermes so it reads as the same product: the
// lockup, a title and a line, the screen's own thing, then its actions pinned
// under the thumb and the signature at the foot. The frame stays put while the
// screens change inside it, so the lockup never moves and the Buddy is one
// character who looks, finds nothing, waits or falls asleep, never a new one.
// It runs edge to edge: the status bar and the home indicator are kept clear
// of by the safe areas, here and in the Back pill's place.
//
// What looking finds takes the Buddy's own place in the middle: the Buddy is
// glad for a beat, then makes way, and the card rises where it stood.
// On an iPhone that folds, part open, nothing lies across the fold (shell.css).

const HUE = 278
const HERO = 104
/** How long the Buddy takes to step back and fade when it makes way (shell.css, hero-leave). */
const LEAVE_MS = 180

export type FrameProps = {
  /** Which screen this is: its words rise in when it changes. */
  screen: string
  title: string
  body: string
  /** The line is what's happening right now: a light sweeps across it. */
  shimmer?: boolean
  /** The Buddy in the middle, and how it's doing. Screens with something of their own to show have none. */
  hero?: BuddyState
  /** The screen's own thing: what was found, a field, a row. */
  children?: ReactNode
  /** The main buttons, the first of them the one obvious thing to do. */
  actions?: ReactNode
  /** Another way on, quietly, under them. */
  link?: ReactNode
  /** A Back pill top-left; Escape goes back too. */
  onBack?: () => void
  /** The screen is a form: Return (the keyboard's Go) sends it. */
  onSubmit?: () => void
  /** It worked: the lockup's two buddies hop. */
  hop?: boolean
  /** Counts the screens moved through by hand: each one starts a screen reader at its title. */
  step?: number
  /** Something is on its way: Back and the quiet link step aside. */
  busy?: boolean
  /** The screen's own thing stands where the Buddy does, in the middle (what looking found), rather than under the words. */
  centred?: boolean
  /** Rings ripple slowly out from the Buddy: it's looking. */
  rings?: boolean
  /**
   * The first run's way in from Meet Murmur, while the mark is being carried up into the lockup (meet.ts): the Buddy
   * rises where the mark was, and the words come in once the mark has passed above where they'll be (meet.ts says when).
   */
  arriving?: boolean
}

export function Frame({ screen, title, body, shimmer, hero, children, actions, link, onBack, onSubmit, hop, step = 0, busy, centred, rings, arriving }: FrameProps) {
  const heading = useRef<HTMLSpanElement>(null)
  // The Buddy stays a moment after it's gone from the screen's story, stepping back as it fades (shell.css, hero-leave),
  // so what comes up through its place has it to come up through.
  const [kept, setKept] = useState(hero)
  useEffect(() => {
    if (hero) return setKept(hero)
    const t = window.setTimeout(() => setKept(undefined), LEAVE_MS)
    return () => window.clearTimeout(t)
  }, [hero])
  const shownHero = hero ?? kept
  // Coming in from Meet Murmur, the title and the line wait at the start of their rise until the mark has gone up past
  // where they'll be (meet.ts lets them go, by where the mark really is, so however slow the device it never crosses
  // them). With reduced motion the whole page simply fades in, words and all.
  const reducedMotion = usePrefersReducedMotion()
  const holdWords = !!arriving && !reducedMotion
  // The page ends where the keyboard begins, so a form's button rides on top of it.
  useKeyboardInset()

  // A screen someone asked for starts at its title; one that changed by itself is announced instead.
  const arrived = useRef(step)
  useEffect(() => {
    if (arrived.current === step) return
    arrived.current = step
    if (!document.activeElement?.matches('input')) heading.current?.focus({ preventScroll: true })
  }, [step])

  // Escape is Back, as the pill is.
  useEffect(() => {
    if (!onBack || busy) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onBack()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onBack, busy])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    onSubmit?.()
  }

  const page = (
    <>
      {/* The pre-app column: the app's 20px gutter, as wide as sign-in and the onboarding steps. */}
      <div data-frame-column data-keyboard-fields className="mx-auto flex w-full max-w-[30rem] flex-1 flex-col px-5 pt-14 md:pt-0 keyboard:min-h-0 keyboard:overflow-y-auto keyboard:pt-14 keyboard:rail:pt-3 keyboard:[&_header>div]:hidden keyboard:[&_h1]:mt-0">
        <BrandHeader
          hop={hop}
          // The words change in place, inside a region that's always there, so a screen reader hears each change.
          title={
            <span ref={heading} tabIndex={-1} aria-live="polite" className="block outline-none">
              <span key={screen} data-arrive-words className={cn('block animate-rise', holdWords && '[animation-play-state:paused]')}>
                {title}
              </span>
            </span>
          }
          body={
            <span aria-live="polite" className="block">
              <span
                key={screen}
                data-arrive-words
                className={cn('block animate-rise', holdWords ? '[animation-delay:60ms] [animation-play-state:paused]' : '[animation-delay:50ms]')}
              >
                {shimmer ? <span className="text-shimmer">{body}</span> : body}
              </span>
            </span>
          }
        />
        {(shownHero || (children && centred)) && (
          // (As tall as the Buddy needs, which is the same at every text size.) What was found rises in the same cell
          // as the Buddy leaves it, so neither moves the other.
          <div data-frame-stage className="grid min-h-[168px] flex-1 place-items-center py-6 *:[grid-area:1/1]">
            {shownHero && <Hero key="hero" state={shownHero} rings={rings && !!hero} arriving={arriving} leaving={!hero} />}
            {!hero && (
              <div key={screen} className="w-full self-center">
                {children}
              </div>
            )}
          </div>
        )}
        {children && !centred && (
          <div key={screen} className="mt-9 keyboard:mt-3 keyboard:pb-1">
            {children}
          </div>
        )}
      </div>
      {/* Pinned under the thumb, and above the keyboard while there's one. Signed like Welcome, in the same spot. */}
      <div data-frame-foot className="sticky bottom-0 mx-auto w-full max-w-[30rem] bg-bg px-5 pt-3 pb-[max(24px,env(safe-area-inset-bottom))] md:static md:pb-0 keyboard:static keyboard:flex-none keyboard:pb-3">
        {actions && (
          <div key={screen} className="grid animate-rise gap-2 [animation-delay:120ms]">
            {actions}
          </div>
        )}
        {link && (
          <div data-frame-link className={cn('flex justify-center', actions && 'mt-2')}>
            {link}
          </div>
        )}
        <div data-frame-sign className={cn('flex justify-center md:mt-8 keyboard:hidden', link ? 'mt-2' : actions ? 'mt-5' : 'mt-2')}>
          <ByUmbrel />
        </div>
      </div>
    </>
  )

  return (
    <main
      data-frame
      className="flex min-h-dvh flex-col bg-bg safe-top safe-x-centred-5 md:justify-center md:py-12 keyboard:h-[calc(100dvh-var(--keyboard))] keyboard:min-h-0 keyboard:pb-0 keyboard:pt-[env(safe-area-inset-top)]"
      style={{ '--hue': HUE } as CSSProperties}
    >
      {/* A phone's whole screen. On a wide one, the same page at a size of its own in the middle,
          so the lockup and the buttons hold their places from one screen to the next. */}
      <div className="relative flex flex-1 flex-col md:min-h-[min(42rem,100dvh-6rem)] md:flex-none keyboard:min-h-0! keyboard:flex-1!">
        {onBack && (
          // Under the status bar on a phone; on the lockup's own line where the page sits in the middle.
          <div className="pointer-events-none absolute inset-x-0 top-[max(0px,8px-env(safe-area-inset-top))] z-10 mx-auto flex w-full max-w-[30rem] px-0.5 *:pointer-events-auto md:top-0">
            <BackPill onClick={onBack} disabled={busy} />
          </div>
        )}
        {onSubmit ? (
          <form onSubmit={submit} noValidate className="contents">
            {page}
          </form>
        ) : (
          page
        )}
      </div>
    </main>
  )
}

/**
 * The Buddy at the middle of a screen, in a soft light of its own: the face of
 * the main agent a new Murmur starts with. It's one Buddy for as long as
 * there's one on screen, so a change of state is a change of mood, not of
 * character, and it glides to its new place when the words around it change.
 * Glad (`done`), one Bloom goes out from it; when it makes way for what it
 * found, it steps back and fades as the card comes up through its place.
 */
function Hero({ state, rings, arriving, leaving }: { state: BuddyState; rings?: boolean; arriving?: boolean; leaving?: boolean }) {
  const reduced = usePrefersReducedMotion()
  return (
    // Every opacity here belongs to one stylesheet animation each (shell.css), set before the first paint: coming in
    // (hero-in), and leaving (hero-leave). motion moves it, and never fades it, so no two things own a fade in turn.
    <motion.div
      layout={reduced || leaving ? false : 'position'}
      transition={{ type: 'spring', duration: 0.35, bounce: 0 }}
      className={cn('relative grid size-32 place-items-center', leaving && 'hero-leave')}
      aria-hidden={leaving || undefined}
    >
      <span
        aria-hidden
        className={cn(
          'pointer-events-none absolute size-80 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)] transition-opacity duration-500',
          // Asleep, the light's off; needing you, the Buddy glows amber by itself.
          (state === 'offline' || state === 'waiting') && 'opacity-0',
          // Coming in on a first run, the light comes up with it rather than ahead of it.
          arriving && 'animate-fade [animation-delay:280ms] [animation-duration:700ms]',
        )}
      />
      <AnimatePresence>{rings && !reduced && <Rings key="rings" first={arriving ? 1.1 : 0.5} />}</AnimatePresence>
      {state === 'done' && <Bloom />}
      {/* It's there in a moment and settles on its spring: a slow fade would show a dim ghost of it on a dark page. */}
      <span className="hero-in relative block" style={{ animationDelay: arriving ? '280ms' : '0ms' }}>
        <motion.span
          className="block"
          initial={reduced ? false : { scale: 0.9, y: arriving ? 28 : 12 }}
          animate={{ scale: 1, y: 0 }}
          transition={{ type: 'spring', duration: arriving ? 0.75 : 0.6, bounce: 0.2, delay: arriving ? 0.28 : 0 }}
        >
          <Buddy hue={HUE} size={HERO} seed="default" state={state} />
        </motion.span>
      </span>
    </motion.div>
  )
}

const ease = [0.16, 1, 0.3, 1] as const

/** How often a ring goes out, and how long each takes to fade into the page: three are out at once, never more. */
const RING_EVERY = 1.5
const RING_FOR = 4.5

/**
 * Looking, shown: soft rings go out from the Buddy one after another, slowly,
 * in the accent, each fading as it widens. Bloom's quiet cousin: one ring
 * line, no glow, and they keep going while the look is out. When it's over
 * they fade where they are (they don't finish: there's an answer). Not drawn
 * under reduced motion.
 */
function Rings({ first }: { first: number }) {
  return (
    <motion.span
      aria-hidden
      className="pointer-events-none absolute inset-0"
      initial={{ opacity: 1 }}
      exit={{ opacity: 0, transition: { duration: 0.2, ease } }}
    >
      {[0, 1, 2].map((n) => (
        <motion.span
          key={n}
          className="absolute inset-[6%] rounded-full ring-[1.5px] ring-accent/40"
          initial={{ opacity: 0, scale: 0.92 }}
          animate={{ opacity: [0, 0.8, 0], scale: [0.92, 2.5] }}
          transition={{
            opacity: { duration: RING_FOR, times: [0, 0.15, 1], ease: 'easeOut', repeat: Infinity, repeatDelay: RING_EVERY * 3 - RING_FOR, delay: first + n * RING_EVERY },
            scale: { duration: RING_FOR, ease: [0.22, 0.8, 0.36, 1], repeat: Infinity, repeatDelay: RING_EVERY * 3 - RING_FOR, delay: first + n * RING_EVERY },
          }}
        />
      ))}
    </motion.span>
  )
}

/** Another way on, there for those who look for it and quiet for everyone else: the link under Where's cards. */
export function QuietLink({ onClick, hidden, children }: { onClick: () => void; hidden?: boolean; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={hidden}
      className="pressable flex h-11 items-center rounded-full px-4 text-subhead font-medium text-accent transition-opacity select-none hover:bg-fill-1 active:bg-fill-2 disabled:opacity-0"
    >
      {children}
    </button>
  )
}
