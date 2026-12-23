import { useSyncExternalStore } from 'react'

// The shape of the window, for what's placed by arithmetic rather than by a
// stylesheet (a menu beside the button that opened it, a toast centred on what's
// being read). Styles have it as lengths and attributes on <html> (styles.css,
// "The shape of the window"), which Murmur's own app sets; this reads the same.

export type Shape = {
  /** The side of the screen where a folding iPhone stands its buttons, where it does. */
  rail: 'left' | 'right' | null
  /** The fold, while the device is part open: 'vertical' has a side each side of it, 'horizontal' one above and one below. */
  fold: 'vertical' | 'horizontal' | null
}

const one = <T extends string>(value: string | undefined, of: readonly T[]): T | null => (of as readonly string[]).includes(value ?? '') ? (value as T) : null

/** What <html> says of the window. */
export function shapeOf(data: DOMStringMap): Shape {
  return { rail: one(data.rail, ['left', 'right'] as const), fold: one(data.fold, ['vertical', 'horizontal'] as const) }
}

const subscribe = (onChange: () => void) => {
  addEventListener('murmur:shape', onChange)
  return () => removeEventListener('murmur:shape', onChange)
}
// (A string, so a render only follows a real change.)
const said = () => `${document.documentElement.dataset.rail ?? ''}|${document.documentElement.dataset.fold ?? ''}`

/** The window's shape, kept current: the app says when a phone is opened, closed or turned. */
export function useShape(): Shape {
  const [rail, fold] = useSyncExternalStore(subscribe, said, () => '|').split('|')
  return shapeOf({ rail, fold })
}

let probe: HTMLElement | undefined

/**
 * The sides of the screen that aren't the page's to put things in, in pixels:
 * --edge-left and --edge-right, as a stylesheet has them, `top`, how far down
 * them the device's own things come (--rail-top), and `lead`, the room the way
 * back takes under them there (--rail-lead). Anything placed by its own sums
 * keeps within `innerWidth` less these. `bar` is how tall the status bar is.
 */
export function edges(): { left: number; right: number; top: number; lead: number; bar: number } {
  if (typeof document === 'undefined') return { left: 0, right: 0, top: 0, lead: 0, bar: 0 }
  // (A custom property reads back as written, env() and all, so a box is padded by them and measured. Never eased, as
  // reduced motion would have it, or it reads as it was for a moment after a change.)
  if (!probe?.isConnected) {
    probe = document.createElement('div')
    probe.setAttribute('aria-hidden', 'true')
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;top:0;left:0;width:0;height:0;transition:none!important;padding:var(--rail-top,0px) var(--edge-right,0px) var(--rail-lead,0px) var(--edge-left,0px);margin-top:env(safe-area-inset-top,0px)'
    document.documentElement.appendChild(probe)
  }
  const style = getComputedStyle(probe)
  const px = (v: string) => parseFloat(v) || 0
  return { left: px(style.paddingLeft), right: px(style.paddingRight), top: px(style.paddingTop), lead: px(style.paddingBottom), bar: px(style.marginTop) }
}

type Box = { x: number; y: number; w: number; h: number }

/**
 * Where a picture shown on its own (a photo, an agent's screen) rests: as big
 * as it can be, and never past `most` times its own size. The device only
 * keeps a corner (its side, `top` down), so the picture either fits the column
 * beside it or is centred on the whole screen below it, with that much clear
 * above and the same below; whichever is bigger. `clear` is what the viewer
 * keeps round it either way (its margins, its bars). A picture that's used
 * rather than looked at (an agent's screen) passes a deeper corner, so the
 * strip's buttons stay off it too. With nothing at the sides it's the plain
 * fit to the screen, to the pixel.
 */
export function fitPicture(
  size: { w: number; h: number },
  screen: { w: number; h: number },
  side: { left: number; right: number; top: number },
  clear = { x: 0, top: 0, bottom: 0 },
  most = Infinity,
): Box {
  // (Centred between the box's edges, written so the sums are the same as the plain fit's on a plain screen.)
  const within = (left: number, top: number, right: number, bottom: number): Box => {
    const scale = Math.max(0, Math.min((right - left) / size.w, (bottom - top) / size.h, most))
    const w = size.w * scale
    const h = size.h * scale
    return { x: (left + right - w) / 2, y: (top + bottom - h) / 2, w, h }
  }
  const beside = within(side.left + clear.x, clear.top, screen.w - side.right - clear.x, screen.h - clear.bottom)
  if (!side.top || (!side.left && !side.right)) return beside
  const gap = Math.max(side.top, clear.top, clear.bottom)
  const below = within(clear.x, gap, screen.w - clear.x, screen.h - gap)
  return below.w > beside.w ? below : beside
}

/**
 * How a picture now laid out at `to` is moved and scaled (about its middle) to
 * look as it did at `from`, `left` of the way still to go: 1 is all the way
 * back at `from`, 0 is at rest at `to`. When the window changes under a viewer,
 * the picture is laid out in its new box at once and carried there by this, so
 * it moves rather than jumps.
 */
export function carried(from: Box, to: Box, left: number): { x: number; y: number; scale: number } {
  if (!to.w || !from.w) return { x: 0, y: 0, scale: 1 }
  return {
    x: (from.x + from.w / 2 - (to.x + to.w / 2)) * left,
    y: (from.y + from.h / 2 - (to.y + to.h / 2)) * left,
    scale: 1 + (from.w / to.w - 1) * left,
  }
}

/**
 * The side a button stands in, when it's one of a bar's own down the side of a
 * folding iPhone (Rail, src/ui/rail.tsx): what it opens goes beside it, on the
 * page, not under it.
 */
export function sideOf(rect: { left: number; right: number }, side: { left: number; right: number } = edges(), width = innerWidth): 'left' | 'right' | null {
  if (side.right && rect.left >= width - side.right) return 'right'
  if (side.left && rect.right <= side.left) return 'left'
  return null
}

/** A popover's `collisionPadding`: `gap` in from the screen's edges, under the status bar, and off the sides that aren't the page's. */
export function onPage(gap = 12) {
  const side = edges()
  return { top: side.bar + gap, bottom: gap, left: side.left + gap, right: side.right + gap }
}
