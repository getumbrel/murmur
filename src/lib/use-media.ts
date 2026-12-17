import { useSyncExternalStore } from 'react'
import { useShape } from './shape'

// One list and one stable subscribe function per query. A fresh subscribe each render would make React
// drop and re-add the listener on every render (every streamed token, every key typed), and a fresh list
// to read `matches` from costs more than the read: a list's `matches` stays current by itself.
const lists = new Map<string, MediaQueryList>()
const subscribers = new Map<string, (onChange: () => void) => () => void>()

function listFor(query: string) {
  let list = lists.get(query)
  if (!list) lists.set(query, (list = window.matchMedia(query)))
  return list
}

function subscribeTo(query: string) {
  let subscribe = subscribers.get(query)
  if (!subscribe) {
    subscribe = (onChange) => {
      const list = listFor(query)
      list.addEventListener('change', onChange)
      return () => list.removeEventListener('change', onChange)
    }
    subscribers.set(query, subscribe)
  }
  return subscribe
}

export function useMedia(query: string) {
  return useSyncExternalStore(
    subscribeTo(query),
    () => listFor(query).matches,
    () => false,
  )
}

/** Where the wide layout starts: the same line as the `wide` variant in src/styles.css, which says why it's 840. */
export const WIDE = '(min-width: 840px)'
/** Wide layouts get a sidebar and dialogs; narrow ones get stacks and sheets. */
export const useIsWide = () => useMedia(WIDE)
/**
 * Tall enough for a dialog in the middle of the screen to show what's in it. A phone held sideways never is: the
 * tallest is 440px (an iPhone Pro Max), less under Safari's bars, and a dialog there kept to about 300px with its
 * first rows under the footer. A computer's window starts well above (Murmur's own stops at 560, a small laptop's
 * browser has about 650), and so does an iPad's or an unfolded phone's.
 */
export const TALL = '(min-height: 500px)'
/**
 * Room for a dialog, and for the roomier layouts that go in one. A wide screen has it, except a short one (TALL),
 * where a sheet rises from the bottom as it does on a phone and has all of the screen's height, and a folding phone
 * part open. Like a book, what's open has one page, a phone's width, and a sheet rises on that page as it does on a
 * phone. Stood like a laptop, a dialog in the middle of the screen would lie across the fold: a sheet rises as far
 * as the fold instead, on the half that lies flat.
 */
export const useIsRoomy = () => {
  const wide = useIsWide()
  const tall = useMedia(TALL)
  return !useShape().fold && wide && tall
}
export const usePrefersReducedMotion = () => useMedia('(prefers-reduced-motion: reduce)')
/** A mouse or trackpad, so most likely a keyboard: a field can take focus without a keyboard sliding up over the page. */
export const useFinePointer = () => useMedia('(hover: hover) and (pointer: fine)')

/** The wide layout's sidebar width (src/screens/home.tsx), for things that centre on the pane beside it. */
export const SIDEBAR_WIDTH = 308
