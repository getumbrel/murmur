import { useLayoutEffect, useRef, useState, type RefObject } from 'react'

// What you're reading stays where it is. Things in a chat change size after
// it's drawn (a picture arriving, a page the agent opened, steps folding
// away), and whatever did so above your eyes, the thread moves by just as
// much, before any of it is painted. Safari has no scroll anchoring and other
// browsers' lets go at the very end, where a chat mostly is, so it's done here
// for all of them.

/** What can change size as it loads: what comes after it is what's held, not the thing itself. */
const LOADS = '[data-box], [data-handed], .md-diagram, .media-photo'
/** Held whole: there's nothing steadier inside. */
const WHOLE = 'p, li, pre, tr, h3, h4, h5, button'

/** Where an element sits in the thread, whatever an entrance is doing to it meanwhile. Whole pixels. */
function topIn(root: HTMLElement, el: HTMLElement) {
  let top = 0
  for (let at: Element | null = el; at instanceof HTMLElement && at !== root && root.contains(at); at = at.offsetParent)
    top += at.offsetTop
  return top
}

/** What to hold still: the first thing that begins in sight, or what fills the top of it when nothing does. */
export function inSight(scroller: HTMLElement, root: HTMLElement): HTMLElement | null {
  const from = scroller.scrollTop + (parseFloat(getComputedStyle(scroller).paddingTop) || 0)
  const to = scroller.scrollTop + scroller.clientHeight
  let found: HTMLElement | null = null
  // What comes next in sight, for when what fills the top is something that loads.
  let after: HTMLElement | null = null
  let within: Element = root
  for (;;) {
    const parts = [...within.children].filter((c): c is HTMLElement => c instanceof HTMLElement && c.offsetHeight > 0)
    const i = parts.findIndex((c) => topIn(root, c) + c.offsetHeight > from)
    if (i < 0) return found
    const part = parts[i]
    if (topIn(root, part) >= from) return found && topIn(root, part) >= to ? found : part
    const next = parts[i + 1]
    if (next && topIn(root, next) < to) after = next
    if (part.matches(LOADS)) return after ?? part
    found = part
    if (part.matches(WHOLE)) return part
    within = part
  }
}

/**
 * Keeps the thread its length through a press. Something about to fold away is
 * first folded for an instant to see how far it has to go, and a thread at its
 * end would be pulled up by it.
 */
export function keepLength(content: HTMLElement | null) {
  if (!content) return
  content.style.minHeight = `${content.offsetHeight}px`
  requestAnimationFrame(() => requestAnimationFrame(() => (content.style.minHeight = '')))
}

type Stick = { isAtBottom: boolean; scrollTop: number }

/**
 * Holds the thread still as things in it change size. At its end it stays at
 * the end: at once, or, while `glides` says so (words arriving, something you
 * opened), by leaving the last of the way to the thread's own soft follow.
 */
export function useHold(
  scrollRef: RefObject<HTMLElement | null>,
  contentRef: RefObject<HTMLElement | null>,
  stick: Stick,
  glides: () => boolean,
) {
  const latest = useRef(glides)
  latest.current = glides
  const holding = useRef<() => void>(undefined)
  // (Made as the thread is first drawn, so it's told of a new size before the follow, which is made once it's on the
  // page: the follow takes the end to be near by where you are, and has to find you back in your place.)
  const [first] = useState(() => (typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => holding.current?.())))
  useLayoutEffect(() => {
    const el = scrollRef.current
    const content = contentRef.current
    if (!el || !content) return
    // What's held, then what it's in, out to its message: words drawn anew in their full form are another element in the same place.
    let held: { els: { el: HTMLElement; top: number }[]; at: number } | null = null
    // Whether you've just scrolled away from the end: known here from the first pixel, before the thread itself hears of it.
    let left = false
    const hold = () => {
      const atEnd = el.scrollTop + el.clientHeight >= el.scrollHeight - 1
      if (held && el.scrollTop < held.at && !atEnd) left = true
      else if (atEnd) left = false
      const here = held?.els.find((h) => h.el.isConnected)
      if (held && here) {
        const moved = topIn(content, here.el) - here.top
        // A thread that got shorter at its end was already brought back by the browser: that isn't moved twice.
        const ended = atEnd && el.scrollTop < held.at
        // (A pixel is rounding.)
        if (Math.abs(moved) > 1) stick.scrollTop = (ended ? held.at : el.scrollTop) + moved
      }
      const els = []
      for (let at = inSight(el, content); at && at !== content; at = at.parentElement) els.push({ el: at, top: topIn(content, at) })
      held = { els, at: el.scrollTop }
    }
    // Sizes are seen here after they're laid out and before they're painted, so what they'd move never shows.
    holding.current = hold
    first?.observe(content)
    const ro = new ResizeObserver(() => {
      if (left || !stick.isAtBottom || latest.current()) return
      // (Past its end, which the browser takes as the end exactly: it's told to us rounded.)
      stick.scrollTop = el.scrollHeight
      hold()
    })
    ro.observe(content)
    el.addEventListener('scroll', hold, { passive: true })
    hold()
    return () => {
      first?.disconnect()
      ro.disconnect()
      el.removeEventListener('scroll', hold)
    }
  }, [scrollRef, contentRef, stick, first])
}
