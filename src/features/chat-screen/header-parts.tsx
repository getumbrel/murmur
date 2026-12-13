import { useEffect, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { BarFade, DEEP_RUN } from '@/ui/bar'

// What a chat's header and a group's share, so the two are one bar. The way
// back and the dissolve itself are every screen's (src/ui/bar.tsx); this is
// where a chat's sits.

/**
 * Where the page is whole, in from the top: the whole row the name and the buttons stand in (and whatever
 * hangs below them), so it reaches a little past the buttons and nothing can be read right under them.
 */
const WHOLE = 'env(safe-area-inset-top) + var(--titlebar-h, 3.5rem)'
/**
 * How far the dissolve runs below that: down to where a thread's first line rests. It's longer than a line
 * of the thread is tall, so no one line is ever caught half gone on its own: the one leaving is nearly out
 * as the one under it starts to go. (A thread keeps WHOLE + RUN clear above its first line: the 1.5rem it
 * pads itself with, and 4.5rem its screen adds. Change one and change the other.)
 */
const RUN = DEEP_RUN
/** How much deeper it reaches for the chips a chat hangs under its header: none, one, or two. (The thread starts that much lower too.) */
const HANGS = ['0rem', '2.5rem', '4.875rem']
let hanging: HTMLElement | null = null

/**
 * Says how far this chat's header hangs to what lands under a screen's row from outside the chat (a toast,
 * the notifications offer: styles.css), so neither lands on a goal or on "Not asking first", least of all a
 * toast about the chip just pressed. They're not in the chat, so it's said on <html>, as one length, for
 * as long as the chat is the screen in front (not while it waits under a page being swiped away).
 */
export function useHangs(hangs: 0 | 1 | 2, screen: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const page = screen.current
    if (!hangs || !page || page.closest('[inert]')) return
    const root = document.documentElement
    hanging = page
    root.style.setProperty('--header-hangs', HANGS[hangs])
    return () => {
      if (hanging !== page) return
      hanging = null
      root.style.removeProperty('--header-hangs')
    }
  }, [hangs, screen])
}

/**
 * What the thread dissolves into under a chat's header (`BarFade`): whole behind the name and the buttons,
 * and behind whatever hangs below them. At rest it's invisible: the first message sits just below it.
 * Put it before the thread, so the message box and its menus stay above.
 */
export function HeaderFade({
  children,
  hidden,
  hangs = 0,
}: {
  children?: ReactNode
  hidden?: boolean
  /** How many chips hang under the header (a goal, "Not asking first"). */
  hangs?: 0 | 1 | 2
}) {
  return (
    <BarFade
      hidden={hidden}
      className="inset-x-0 z-10"
      style={{ '--whole': `calc(${WHOLE} + ${HANGS[hangs]})`, '--run': RUN } as CSSProperties}
    >
      {children}
    </BarFade>
  )
}
