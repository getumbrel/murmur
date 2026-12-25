import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import { Link } from 'wouter'
import { BAR_ROUND, glassControl } from './glass'
import { cn } from '@/lib/cn'

// What the top of every screen is made of, so the app has one bar and not
// several: the way back as a round of soft glass, and what a page dissolves
// into before it reaches the buttons. A chat's header, an agent's page, All
// agents, Made and Settings all stand their controls on these, in the same
// place at every width short of the sidebar's: the row spans the screen
// whatever column the page under it keeps, with the round 16px in from the
// side and 6px down a 56px row.

type BackProps = {
  /** Where it goes, as it's said after "Back to": "Murmur", "Settings", an agent's name. Without it, "Back". */
  to?: string
  /** Said after that: what's waiting there (", 2 unread"). */
  hint?: string
  /** On its corner: what's waiting elsewhere (a count, a dot). */
  children?: ReactNode
} & ({ href: string; onClick?: never } | { href?: never; onClick: () => void })

/**
 * The way back: a 44px round of soft glass with a chevron, the same thing on every screen. A link where
 * back is a place, a button where it's something to do. Out loud every one begins the same way and then
 * says where to ("Back to Settings"), so it's known for what it is before it's known for where it goes.
 * At the side of a folding iPhone it's one of the rail's plain rounds (styles.css takes the glass off
 * everything standing there).
 */
export function Back({ href, onClick, to, hint = '', children }: BackProps) {
  const className = glassControl('glass', cn('z-10', BAR_ROUND))
  const label = `${to ? `Back to ${to}` : 'Back'}${hint}`
  const mark = (
    <>
      {/* Nudge the chevron toward its point to centre its weight. */}
      <ChevronLeft size={24} strokeWidth={2} aria-hidden className="-ms-0.5 flex-none rtl:rotate-180" />
      {children}
    </>
  )
  // (`data-up`: Android's Back finds it by this, src/lib/back.ts.)
  return href !== undefined ? (
    <Link href={href} state="back" aria-label={label} data-up="" className={className}>
      {mark}
    </Link>
  ) : (
    <button type="button" onClick={onClick} aria-label={label} data-up="" className={className}>
      {mark}
    </button>
  )
}

/**
 * From whole to nothing, as stops. It leaves the whole slowly and lands on nothing softly (a plain ramp
 * shows its two ends as lines), and it's slower to leave than to land: a line that's only just gone a
 * little thin, right under the buttons, reads as a ghost of itself there. The stops are close together
 * because between two of them the browser draws a straight line, which is where the thinning would
 * otherwise begin too soon.
 */
const STOPS = Array.from({ length: 13 }, (_, i) => i / 12)
  .map((t) => `rgb(0 0 0 / ${(1 - (t * t * (3 - 2 * t)) ** 1.6).toFixed(3)}) calc(var(--whole) + var(--run) * ${+t.toFixed(4)})`)
  .join(', ')
const MASK = `linear-gradient(to bottom, ${STOPS})`
const PICTURE: CSSProperties = { WebkitMaskImage: MASK, maskImage: MASK }

/** How far a dissolve runs where there's a page of things passing under it: longer than a line of them is tall. */
export const DEEP_RUN = '2.5rem'

/**
 * What a page dissolves into under controls that float. The top of the page drawn once more, over what
 * scrolls and under the buttons: its colour, and its light (`children`: the same wash the screen has behind
 * everything, placed the same way), whole behind the buttons and thinning out below them, so what's being
 * read fades away as it rises and nothing is ever legible under a button or a title. It's a still picture
 * that never changes while the page scrolls, so it costs nothing then: no blur, and no mask on the scroller,
 * which would have every frame of a long page drawn through it. At rest it's invisible: the page's first
 * line sits just below it.
 *
 * Whoever places it says how far down the ground is whole (`--whole`, from the top of the screen) and how
 * far the dissolve runs below that (`--run`), in `style` or as classes.
 *
 * A page whose first line rests close under its buttons can only have a short one at rest, and a short one
 * leaves whatever passes under it half gone and readable there. So such a page has two pictures (`deepens`):
 * that short one, and over it a deeper one, whole to the foot of the row (`--foot`) and thinning over
 * `DEEP_RUN` as a chat's does, which fades in once the page has left its top (`PageTop`) and out when it's
 * back there. Both are still; only the deeper one's opacity ever changes.
 */
export function BarFade({
  children,
  hidden,
  deepens,
  className,
  style,
}: {
  children?: ReactNode
  hidden?: boolean
  /** The page scrolls under a short dissolve: a deeper one joins it once it has. Needs `--foot`, and a `PageTop`. */
  deepens?: boolean
  className?: string
  style?: CSSProperties
}) {
  if (!deepens)
    return (
      <div
        aria-hidden
        style={{ ...PICTURE, ...style }}
        className={cn(
          'pointer-events-none absolute top-0 h-[calc(var(--whole)+var(--run))] overflow-hidden bg-bg transition-opacity duration-300',
          hidden && 'opacity-0',
          className,
        )}
      >
        {children}
      </div>
    )
  return (
    <div
      aria-hidden
      style={{ '--deep-run': DEEP_RUN, ...style } as CSSProperties}
      className={cn(
        'pointer-events-none absolute top-0 h-[calc(var(--foot)+var(--deep-run))] transition-opacity duration-300',
        hidden && 'opacity-0',
        className,
      )}
    >
      <div style={PICTURE} className="absolute inset-x-0 top-0 h-[calc(var(--whole)+var(--run))] overflow-hidden bg-bg">
        {children}
      </div>
      {/* (Under reduced motion styles.css cuts every transition short: it's simply there.) */}
      <div
        style={{ ...PICTURE, '--whole': 'var(--foot)', '--run': 'var(--deep-run)' } as CSSProperties}
        className="absolute inset-0 overflow-hidden bg-bg opacity-0 transition-opacity duration-200 ease-out in-data-scrolled:opacity-100"
      >
        {children}
      </div>
    </div>
  )
}

/** How far a page moves before it has left its top: enough that a nudge isn't a scroll. */
const LEFT = 4

/**
 * The top of a page that scrolls, for what's drawn differently once it has (`BarFade`'s deeper picture).
 * Put it first in what scrolls, before the bar. Nothing here is tied to the scroll: it's a mark with no
 * height, and the browser says when it has gone a few px past the top and when it's back, once each way
 * (an IntersectionObserver). That's written on the element it's in, as `data-scrolled`, so nothing is
 * drawn again but what reads it in CSS.
 */
export function PageTop() {
  const mark = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = mark.current
    const page = el?.parentElement
    if (!el || !page) return
    // What scrolls is the element it's first in or, where a screen scrolls with the window, the window.
    const root = /auto|scroll/.test(getComputedStyle(page).overflowY) ? page : null
    const watch = new IntersectionObserver(([entry]) => page.toggleAttribute('data-scrolled', !entry.isIntersecting), {
      root,
      rootMargin: `${LEFT}px 0px 0px 0px`,
    })
    watch.observe(el)
    return () => {
      watch.disconnect()
      page.removeAttribute('data-scrolled')
    }
  }, [])
  return <div ref={mark} aria-hidden />
}
