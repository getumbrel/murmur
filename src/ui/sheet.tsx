import * as Dialog from '@radix-ui/react-dialog'
import {
  AnimatePresence,
  animate,
  motion,
  useDragControls,
  useMotionValue,
  useReducedMotion,
  useTransform,
  type MotionValue,
  type PanInfo,
  type Transition,
} from 'motion/react'
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { ChevronLeft, X } from 'lucide-react'
import { cn } from '@/lib/cn'
import { taken } from '@/lib/taken'
import { isBack } from '@/lib/use-escape'
import { useIsRoomy } from '@/lib/use-media'
import { restoringSheet, watchSheet } from '@/lib/restore'
import { edges } from '@/lib/shape'

// One surface, two shapes: a bottom sheet you can flick away on phones (and on
// any screen too short for a card: useIsRoomy), a centred card on wide screens
// that grows out of whatever opened it. Both close on Escape, scrim tap, or the
// ✕. The scrim moves with the sheet: same spring, and it lifts as you drag the
// sheet down.

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  /** Visually hide the title (it is still announced). */
  hideTitle?: boolean
  /**
   * A way back to the sheet's first view, in the title's place: the label is where it goes. Without one, what's in the
   * sheet draws the way itself. Android's Back takes it too.
   */
  back?: { label?: string; onBack: () => void }
  description?: string
  children: ReactNode
  footer?: ReactNode
  className?: string
  /** Styles for the sheet itself, e.g. an agent's --hue under `hue-scope`. */
  style?: CSSProperties
  /** Wide-screen card width. */
  width?: number
}

// While a sheet is open the page behind it doesn't scroll: Radix's doing, with a rule on <body> that also
// sets a custom property there. A custom property is inherited, so setting one on <body> has the browser
// work out the style of every element on the page again, as the sheet opens and again as it closes (most of
// a tenth of a second on a slow phone, with a roster on screen). Nothing below <body> reads this one: said
// to be a length that isn't inherited, setting it touches <body> alone.
try {
  CSS.registerProperty({
    name: '--removed-body-scroll-bar-size',
    syntax: '<length>',
    inherits: false,
    initialValue: '0px',
  })
} catch {
  // An older browser, or it's registered already: the page is styled again, as before.
}

const enter = { type: 'spring', visualDuration: 0.32, bounce: 0 } as const
const leave = { type: 'spring', visualDuration: 0.26, bounce: 0 } as const
const fade = { duration: 0.15, ease: 'easeOut' } as const

export function Sheet({
  open,
  onOpenChange,
  title,
  hideTitle,
  back,
  description,
  children,
  footer,
  className,
  style,
  width = 440,
}: Props) {
  const wide = useIsRoomy()
  const reduce = useReducedMotion()
  const drag = useDragControls()
  const id = useId()
  const covered = useCovered(id)
  const sheet = useRef<HTMLDivElement>(null)
  const opener = useRef<HTMLElement | null>(null)

  // Scrim = its own level × how far the sheet has been dragged away.
  const [restored] = useState(() => open && restoringSheet())
  const level = useMotionValue(restored ? 1 : 0)
  const pull = useMotionValue(1)
  const scrim = useTransform(() => level.get() * pull.get())
  useScrim(id, open, level, reduce ? fade : open ? enter : leave)

  const onDrag = (_: unknown, info: PanInfo) => {
    const h = sheet.current?.offsetHeight || 600
    pull.set(1 - Math.min(1, Math.max(0, info.offset.y) / h))
  }
  const onDragEnd = (e: Event, info: PanInfo) => {
    const h = sheet.current?.offsetHeight || 600
    const down = info.offset.y > Math.min(140, h * 0.3) || (info.velocity.y > 500 && info.offset.y > 8)
    if (down && !taken(e)) onOpenChange(false)
    else animate(pull, 1, enter)
  }

  // Wide: scale out of the button that opened it (or the focused element).
  const placeFromSource = (el: HTMLDivElement | null) => {
    if (!el || !open) return
    const from = sourcePoint()
    if (!from) return
    // (Centred on the room that's the page's: left-safe-center.)
    const side = edges()
    const left = (innerWidth + side.left - side.right - el.offsetWidth) / 2
    const top = (innerHeight - el.offsetHeight) / 2
    el.style.transformOrigin = `${from.x - left}px ${from.y - top}px`
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <AnimatePresence initial={!restored} onExitComplete={() => pull.set(1)}>
        {open && (
          <Dialog.Portal forceMount>
            <Dialog.Overlay asChild forceMount>
              <motion.div data-sheet-scrim="" className="fixed inset-0 z-40 bg-scrim" style={{ opacity: scrim }} />
            </Dialog.Overlay>
            <Dialog.Content
              asChild
              forceMount
              // Land focus on the sheet itself, not its close button.
              // (Without scrolling to it: it's fixed in place, and finding out where it is would lay the page out
              // an extra time on the way in.)
              onOpenAutoFocus={(e) => {
                e.preventDefault()
                opener.current = document.activeElement as HTMLElement | null
                ;(e.currentTarget as HTMLElement | null)?.focus({ preventScroll: true })
              }}
              // Radix returns focus to a Dialog.Trigger, which sheets don't use: hand it back to the opener,
              // unless something has taken it since (the chat a sheet just opened, ready to type in).
              onCloseAutoFocus={(e) => {
                e.preventDefault()
                const taken = document.activeElement && document.activeElement !== document.body
                if (!taken && opener.current?.isConnected) opener.current.focus({ preventScroll: true })
              }}
              // Escape closes the sheet from any of its views. Android's Back goes back to the first one first.
              onEscapeKeyDown={(e) => {
                if (!back || !isBack(e)) return
                e.preventDefault()
                back.onBack()
              }}
              // A toast over the sheet is no way out of it: its button (Undo, say) is for what's on the sheet.
              onInteractOutside={(e) => {
                if (e.target instanceof Element && e.target.closest('[data-sonner-toaster]')) e.preventDefault()
              }}
              tabIndex={-1}
              // styles.css keys toast placement off an open sheet.
              data-sheet=""
              // No description: say so, rather than have the title announced twice.
              {...(!description && { 'aria-describedby': undefined })}
            >
              {wide ? (
                <motion.div
                  ref={placeFromSource}
                  className={cn(
                    'fixed top-1/2 left-safe-center z-50 flex max-h-[min(720px,calc(100dvh-48px))] flex-col overflow-hidden',
                    'rounded-2xl bg-elevated shadow-float outline-none ring-1 ring-line',
                    OWN_POINTER,
                    className,
                  )}
                  style={{ ...style, width, x: '-50%', y: '-50%' }}
                  initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.95 }}
                  animate={{ opacity: 1, scale: covered && !reduce ? 0.96 : 1, transition: reduce ? fade : enter }}
                  exit={reduce ? { opacity: 0, transition: fade } : { opacity: 0, scale: 0.97, transition: leave }}
                >
                  <PageBehind />
                  <SheetHeader title={title} hideTitle={hideTitle} back={back} description={description} />
                  <SheetBody key="body" className="[--sheet-l:--spacing(6)] [--sheet-r:--spacing(6)] pb-6">{children}</SheetBody>
                  {footer && <div className="hairline-t px-6 py-4">{footer}</div>}
                </motion.div>
              ) : (
                <motion.div
                  ref={sheet}
                  // styles.css: narrower than the screen, it keeps clear of the camera's side by its own margin.
                  data-sheet-rises=""
                  className={cn(
                    // No wider than Home's column (640px) once there's room to stand clear of the edges:
                    // an iPad held upright centres it, and a screen only a little wider (an open Duo) keeps it edge to edge.
                    'fixed inset-x-0 bottom-0 z-50 mx-auto flex max-h-[calc(100dvh-env(safe-area-inset-top)-12px)] flex-col min-[720px]:max-w-[640px]',
                    'origin-bottom rounded-t-2xl bg-elevated shadow-sheet outline-none',
                    OWN_POINTER,
                    className,
                  )}
                  style={style}
                  initial={reduce ? { opacity: 0 } : { y: '100%' }}
                  animate={{
                    y: 0,
                    opacity: 1,
                    scale: covered && !reduce ? 0.95 : 1,
                    transition: reduce ? fade : enter,
                  }}
                  // Leaving inherits the flick's velocity: the spring picks up the drag.
                  exit={reduce ? { opacity: 0, transition: fade } : { y: '100%', transition: leave }}
                  drag="y"
                  dragControls={drag}
                  dragListener={false}
                  dragConstraints={{ top: 0, bottom: 0 }}
                  dragElastic={{ top: 0.04, bottom: 0.9 }}
                  dragTransition={{ bounceStiffness: 500, bounceDamping: 40 }}
                  onDrag={onDrag}
                  onDragEnd={onDragEnd}
                >
                  <PageBehind />
                  {/* The sheet is as wide as the screen (up to 640px); what's on it keeps to the page's column (safe-x), its handle too. */}
                  <div
                    className="group flex h-6 flex-none cursor-grab touch-none items-center justify-center safe-x active:cursor-grabbing"
                    onPointerDown={(e) => drag.start(e)}
                  >
                    <span className="h-[5px] w-9 rounded-full bg-fill-3 transition-[scale,background-color] duration-200 ease-out group-active:scale-x-110 group-active:bg-line-strong" />
                  </div>
                  <div onPointerDown={(e) => drag.start(e)} className="touch-none safe-x">
                    <SheetHeader title={title} hideTitle={hideTitle} back={back} description={description} compact />
                  </div>
                  <SheetBody key="body" className="overscroll-contain [--sheet-l:calc(--spacing(5)_+_var(--edge-left))] [--sheet-r:calc(--spacing(5)_+_var(--edge-right))] pb-5">
                    {children}
                  </SheetBody>
                  {footer && (
                    <div className="hairline-t pt-3 pr-[calc(--spacing(5)_+_var(--edge-right))] pb-[max(12px,env(safe-area-inset-bottom))] pl-[calc(--spacing(5)_+_var(--edge-left))]">
                      {footer}
                    </div>
                  )}
                  {!footer && <div className="h-[env(safe-area-inset-bottom)] flex-none" />}
                </motion.div>
              )}
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

// ── What opening costs ──────────────────────────────────────────────────────
// Radix makes a sheet modal by turning pointer events off on <body> and back on, inline, on the sheet.
// Pointer events are inherited, so each of those has the browser work out again the style of everything
// under it: the whole page behind as the sheet opens and again as it closes, and the whole sheet a moment
// after it's drawn. On a slow phone, with a roster on screen, that was most of the wait for a sheet.
// Neither changes anything that can be pressed, so neither is let through:
//
// - The sheet says `auto` for itself from the first frame (a class, so Radix's inline `none` still wins
//   when another sheet or a menu is over it). Radix saying `auto` a moment later changes nothing.
// - While a sheet is up, the page's root says `auto` for itself too, which is what it was inheriting, so
//   <body>'s change stops there. The scrim covers the page and takes every press meant for it, as before.
//   It's let go when the last sheet has gone, after Radix has put <body> back, so that changes nothing either.

const OWN_POINTER = 'pointer-events-auto'

let sheetsUp = 0
let portals: MutationObserver | undefined

// Lift both halves of each sheet above a call, photo or browser it opened over.
// Look only at the portals themselves: a CSS sibling rule here makes Chrome
// style the whole page again, even when there's nothing under the sheet.
function placeSheets() {
  const layers = Array.from(document.body.children)
  const last = layers.findLastIndex((el) => el.matches('.talk, [data-lightbox], [data-screen-viewer]'))
  layers.forEach((el, i) => {
    if (el.matches('[data-sheet], [data-sheet-scrim]')) el.toggleAttribute('data-raised-sheet', last >= 0 && i > last)
  })
}

/** Rendered inside a sheet or photo to keep <body>'s pointer events from reaching the page behind. */
export function PageBehind() {
  // Before Radix's own effect turns <body>'s off.
  useLayoutEffect(() => {
    const page = document.getElementById('root')
    if (sheetsUp++ === 0) {
      if (page) page.style.pointerEvents = 'auto'
      portals = new MutationObserver(placeSheets)
      portals.observe(document.body, { childList: true })
    }
    placeSheets()
  }, [])
  // After Radix's has turned them back on: a parent's effects are undone before its children's.
  useEffect(
    () => () => {
      const page = document.getElementById('root')
      if (--sheetsUp === 0) {
        portals?.disconnect()
        portals = undefined
        if (page) page.style.pointerEvents = ''
      }
    },
    [],
  )
  return null
}

function SheetHeader({
  title,
  hideTitle,
  back,
  description,
  compact,
}: {
  title: string
  hideTitle?: boolean
  back?: Props['back']
  description?: string
  compact?: boolean
}) {
  return (
    <div className={cn('flex flex-none items-start gap-3', compact ? 'px-5 pt-1 pb-3' : 'px-6 pt-5 pb-4')}>
      <div className="min-w-0 flex-1">
        {back?.label && (
          <button
            type="button"
            onClick={back.onBack}
            className="pressable -my-px -ml-2 flex h-7 items-center pointer-coarse:-my-2 pointer-coarse:min-h-[44px] gap-0.5 rounded-full pr-2.5 pl-0.5 text-body text-accent hover:bg-fill-1"
          >
            <ChevronLeft size={22} strokeWidth={2.2} aria-hidden />
            {back.label}
          </button>
        )}
        <Dialog.Title
          className={cn(
            'text-title font-semibold tracking-[-0.02em] text-balance break-words',
            (hideTitle || back?.label) && 'sr-only',
          )}
        >
          {title}
        </Dialog.Title>
        {description && (
          <Dialog.Description className="mt-1 text-subhead text-pretty text-ink-2">{description}</Dialog.Description>
        )}
      </div>
      {/* 32px button on a 26px title line: lift it 3px so it centres on the
          title's first line, not the line box's top. */}
      <Dialog.Close
        className="pressable touch-target relative -mt-[3px] -mr-1.5 inline-flex size-8 flex-none items-center justify-center rounded-full bg-fill-2 text-ink-2 hover:bg-fill-3 hover:text-ink"
        aria-label="Close"
      >
        <X size={16} strokeWidth={2.25} />
      </Dialog.Close>
    </div>
  )
}

// The scrolling part. `--sheet-l` and `--sheet-r` are its side paddings, which
// a pinned bar reaches past to meet the sheet's edges; `--sheet-hold` is the
// height a search holds it at while results come and go.
function SheetBody({ className, children }: { className: string; children: ReactNode }) {
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (body.current) return watchSheet(body.current)
  }, [])
  return (
    <div ref={body} data-sheet-body="" className={cn('min-h-0 flex-1 overflow-y-auto pr-(--sheet-r) pl-(--sheet-l)', className)}>
      <div className="min-h-(--sheet-hold)">{children}</div>
    </div>
  )
}

// ── Pinned search ───────────────────────────────────────────────────────────
// A long list's search field stays in reach: it rides up with the list and
// pins under the title, with a hairline once rows pass beneath it. While
// there's a query, the sheet keeps its size and the field its place, so
// nothing shifts under your fingers as results come and go, and the first
// match always lands right under the field.

export function SheetPin({ query, className, children }: { query: string; className?: string; children: ReactNode }) {
  const pin = useRef<HTMLDivElement>(null)
  const [stuck, setStuck] = useState(false)

  useEffect(() => {
    const el = pin.current
    const body = el?.closest<HTMLElement>('[data-sheet-body]')
    if (!el || !body) return
    const update = () =>
      setStuck(body.scrollTop > 0 && el.getBoundingClientRect().top - body.getBoundingClientRect().top < 1)
    update()
    body.addEventListener('scroll', update, { passive: true })
    return () => {
      body.removeEventListener('scroll', update)
      body.style.removeProperty('--sheet-hold')
    }
  }, [])

  // The first keystroke, before the list narrows: hold the sheet at its
  // current height, measured from where the field will rest.
  const hold = () => {
    const el = pin.current
    const body = el?.closest<HTMLElement>('[data-sheet-body]')
    if (!el || !body || body.style.getPropertyValue('--sheet-hold')) return
    const top = Math.min(body.scrollTop, restingTop(el, body))
    const padding = parseFloat(getComputedStyle(body).paddingBottom) || 0
    body.style.setProperty('--sheet-hold', `${top + body.clientHeight - padding}px`)
  }

  // Each change brings the results' top up under the field; clearing lets go.
  useLayoutEffect(() => {
    const el = pin.current
    const body = el?.closest<HTMLElement>('[data-sheet-body]')
    if (!el || !body) return
    if (!query) return void body.style.removeProperty('--sheet-hold')
    const top = restingTop(el, body)
    if (body.scrollTop > top) body.scrollTop = top
  }, [query])

  return (
    <div
      ref={pin}
      onInputCapture={hold}
      data-stuck={stuck || undefined}
      className={cn('sheet-pin sticky top-0 z-10', className)}
    >
      {children}
    </div>
  )
}

/**
 * The same hold, for a view whose search stays where it is in the flow above
 * what it narrows (the Apps sheet's wall). `ref` goes on the view's root and
 * `hold` on the field's first keystroke: from then on the view keeps the
 * height it fills now, so nothing moves under the fingers as results come and
 * go, and clearing the search finds it just as tall. The hold leaves with the
 * view, and in a Grow the next view springs from the held height.
 */
export function useSheetHold<T extends HTMLElement = HTMLDivElement>() {
  const ref = useRef<T>(null)
  // Before the content narrows: what the view fills of the sheet now is what it keeps.
  const hold = () => {
    const el = ref.current
    const body = el?.closest<HTMLElement>('[data-sheet-body]')
    if (!el || !body || el.style.minHeight) return
    const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop
    const padding = parseFloat(getComputedStyle(body).paddingBottom) || 0
    el.style.minHeight = `${body.scrollTop + body.clientHeight - padding - top}px`
  }
  return { ref, hold }
}

/** Where a pinned element sits in its sheet's scroll when it isn't pinned. */
function restingTop(el: HTMLElement, body: HTMLElement) {
  el.style.position = 'static'
  const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop
  el.style.position = ''
  return top
}

// ── Stacking and hand-offs ──────────────────────────────────────────────────
// Sheets either stack (a confirm over a settings sheet: the one underneath
// recedes) or hand off (one closes as the next opens). On a hand-off the new
// scrim takes over from the old one's current level, so the dim never doubles
// up or flickers.

const stack: string[] = []
const scrims = new Map<string, MotionValue<number>>()
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn))

/** Whether any sheet is open, for something that waits for the screen to be clear (What's new). */
export function useAnySheet() {
  return useSyncExternalStore(
    subscribe,
    () => stack.length > 0,
    () => false,
  )
}

function useCovered(id: string) {
  return useSyncExternalStore(
    subscribe,
    () => stack.includes(id) && stack[stack.length - 1] !== id,
    () => false,
  )
}

function useScrim(id: string, open: boolean, level: MotionValue<number>, transition: Transition) {
  // Layout effects update the stack before any sheet's effect reads it.
  useLayoutEffect(() => {
    const i = stack.indexOf(id)
    if (open && i < 0) stack.push(id)
    if (!open && i >= 0) stack.splice(i, 1)
    listeners.forEach((fn) => fn())
  }, [id, open])

  useLayoutEffect(() => {
    scrims.set(id, level)
    return () => {
      scrims.delete(id)
      const i = stack.indexOf(id)
      if (i >= 0) stack.splice(i, 1)
      listeners.forEach((fn) => fn())
    }
  }, [id, level])

  useEffect(() => {
    if (!open) {
      const controls = animate(level, 0, transition)
      return () => controls.stop()
    }
    // Take over from any sheet still on its way out.
    let from = level.get()
    for (const [other, scrim] of scrims) {
      if (other === id || stack.includes(other) || scrim.get() === 0) continue
      from = Math.max(from, scrim.get())
      scrim.jump(0)
    }
    level.jump(from)
    const controls = animate(level, 1, transition)
    return () => controls.stop()
  }, [open]) // only on open/close; the transition is read at that moment
}

// Where the last press happened, so a dialog can grow from it.
let press: { x: number; y: number; at: number } | undefined
if (typeof window !== 'undefined') {
  addEventListener('pointerdown', (e) => (press = { x: e.clientX, y: e.clientY, at: performance.now() }), {
    capture: true,
    passive: true,
  })
}

function sourcePoint() {
  if (press && performance.now() - press.at < 1500) return press
  const el = document.activeElement
  if (!el || el === document.body) return undefined
  const r = el.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
}
