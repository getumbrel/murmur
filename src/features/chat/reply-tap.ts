import { useCallback, useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'

// On a touch screen only the newest reply keeps its actions in sight (Copy,
// React, Read aloud…): a row under every reply is a lot of buttons for a thing
// you rarely do twice. An older reply shows its own when it's tapped, and puts
// them away again on a tap anywhere else in the thread, on another reply
// (which shows its own instead), or once it has scrolled out of sight.

/**
 * What a tap can land on that's a thing of its own inside a reply: a link, a button, a field, a picture
 * (which opens), a video. A tap there is for it, never for the reply around it.
 */
const ITS_OWN =
  'a, button, input, textarea, select, summary, label, img, picture, video, audio, iframe, canvas, [role=button], [role=link], [role=menuitem], [contenteditable=true]'

/** Where a tap landed, as far as this needs to know. (An Element is one.) */
type Spot = { closest(selector: string): { getAttribute(name: string): string | null } | null }

/**
 * Whose actions show after a tap in the thread: a reply's id, null for no older reply's, or undefined to
 * leave things as they are. `selecting` is a tap that had words selected under it or left some selected:
 * that tap was about the words. (A scroll, a long press and a flick that's stopped never arrive here:
 * none of them ends in a click.)
 */
export function afterTap(open: string | null, spot: Spot, selecting: boolean): string | null | undefined {
  if (selecting || spot.closest(ITS_OWN)) return undefined
  // A reply with actions to show marks itself; its row carries its id.
  const id = spot.closest('[data-reply]') ? (spot.closest('[data-row]')?.getAttribute('data-row') ?? null) : null
  // A second tap on the same reply puts them away again.
  return id === open ? null : id
}

const selecting = () => {
  const selection = window.getSelection()
  return !!selection && !selection.isCollapsed
}

/**
 * The older reply whose actions are showing, and what the thread's scroller needs to follow taps. It only
 * listens where it matters (a screen with no hover); under a pointer the actions come with the pointer.
 */
export function useReplyTap(scroller: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState<string | null>(null)
  // Words were selected when the finger came down: this tap lets them go, and that's all it does.
  const had = useRef(false)
  const onPointerDownCapture = useCallback(() => {
    had.current = selecting()
  }, [])
  const onClick = useCallback((e: MouseEvent) => {
    if (!(e.target instanceof Element) || !window.matchMedia('(hover: none)').matches) return
    const spot = e.target
    const now = had.current || selecting()
    setOpen((was) => {
      const next = afterTap(was, spot, now)
      return next === undefined ? was : next
    })
  }, [])

  // Scrolled right out of sight, it's put away: nothing to watch while the thread moves, just the one
  // row leaving. (Not a distance: a long reply's actions are a scroll away from where it was tapped.)
  useEffect(() => {
    const root = scroller.current
    const row = open && root?.querySelector(`[data-row="${CSS.escape(open)}"]`)
    if (!root || !row) return
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) setOpen(null)
      },
      { root },
    )
    watch.observe(row)
    return () => watch.disconnect()
  }, [open, scroller])

  return { open, onPointerDownCapture, onClick }
}
