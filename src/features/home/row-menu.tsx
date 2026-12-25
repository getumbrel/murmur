import { usePrefersReducedMotion } from '@/lib/use-media'
import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion, type HTMLMotionProps } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState, type ReactElement, type RefObject } from 'react'
import { ChevronLeft, MoreHorizontal } from 'lucide-react'
import { cn } from '@/lib/cn'
import { menuKeys } from '@/lib/menu-keys'
import { menuItem } from './new-menu'
import { haptic } from '@/lib/haptics'
import { onPage } from '@/lib/shape'

// A row's context menu, hung from the row itself: touch and hold, right-click,
// or the row's "…". The roster's agents and groups use it, and every list of
// chats. Put the row in a Popover.Root and its Popover.Anchor, then this. A
// wide row can hang it where it was asked for instead: under its "…", or at
// the pointer that right-clicked it.

export type MenuItem = {
  /** Its own key, where labels can repeat (two sections can share a name). */
  key?: string
  label: string
  icon: ReactElement
  onSelect?: () => void
  danger?: boolean
  /**
   * One of a set of places (the sections in "Move to"), true for where it is
   * now: that one is drawn in the accent, and choosing it does nothing.
   */
  current?: boolean
  /** A step deeper, in the same menu: its items slide in, with a way back. */
  submenu?: { title: string; items: MenuItem[] }
  /** Starts a new group of items. */
  divider?: boolean
}

/** Where the menu hangs: from the row's leading edge, under the "…" it came from, or at the pointer. */
export type MenuPlace = 'row' | 'button' | 'point'

const offsets = {
  button: { align: 'end', sideOffset: 4, alignOffset: 0 },
  point: { align: 'start', sideOffset: 2, alignOffset: 0 },
} as const

export function RowMenu({
  open,
  name,
  roomy,
  items,
  close,
  place = 'row',
}: {
  open: boolean
  name: string
  roomy: boolean
  items: MenuItem[]
  close: () => void
  place?: MenuPlace
}) {
  // Where focus was before the menu (the More button, for keyboards): it goes back there,
  // and a sheet opened from the menu returns it there too.
  const calm = usePrefersReducedMotion()
  const before = useRef<HTMLElement | null>(null)
  const restore = () => before.current?.isConnected && before.current.focus()
  // The submenu showing, if any; a fresh menu always starts at the top.
  const [sub, setSub] = useState<MenuItem['submenu']>()
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setSub(undefined)
  }
  const shown = sub?.items ?? items
  const showing = sub ? sub.title : 'top'
  // Keys keep their place in the panel that slides in (the outgoing one is still there,
  // on its way out): a step deeper lands on its first choice, a step back on where it came from.
  const menu = useRef<HTMLDivElement>(null)
  const stepped = useRef(false)
  const cameFrom = useRef<string>(undefined)
  useEffect(() => {
    if (!open) stepped.current = false
    else if (sub || stepped.current) {
      stepped.current = true
      const panel = menu.current?.querySelector(`[data-panel="${CSS.escape(showing)}"]`)
      const target =
        (!sub &&
          cameFrom.current &&
          panel?.querySelector<HTMLElement>(`[data-item="${CSS.escape(cameFrom.current)}"]`)) ||
        panel?.querySelector<HTMLElement>('[role^=menuitem]:not([data-back])')
      target?.focus({ preventScroll: true })
    }
  }, [sub, open, showing])
  const enter = (it: MenuItem) => {
    cameFrom.current = it.key ?? it.label
    setSub(it.submenu)
  }
  const select = (it: MenuItem) => {
    if (it.submenu) return enter(it)
    if (it.current) return
    close()
    // After the menu lets go of focus.
    setTimeout(() => {
      restore()
      it.onSelect?.()
    })
  }
  return (
    <AnimatePresence>
      {open && (
        <Popover.Portal forceMount>
          <Popover.Content
            forceMount
            asChild
            side="bottom"
            {...(place === 'row'
              ? { align: 'start', sideOffset: roomy ? -6 : 4, alignOffset: roomy ? 20 : 8 }
              : offsets[place])}
            collisionPadding={onPage()}
            aria-label={`${name} options`}
            onOpenAutoFocus={() => (before.current = document.activeElement as HTMLElement | null)}
            onCloseAutoFocus={(e) => {
              e.preventDefault()
              // Unless what was chosen has taken focus since (the field of the sheet it opened).
              const at = document.activeElement
              if (!at || at === document.body) restore()
            }}
          >
            <Panel
              ref={menu}
              role="menu"
              onKeyDown={(e) => {
                // Left steps back out, as in any menu.
                if (sub && e.key === 'ArrowLeft') {
                  e.preventDefault()
                  return setSub(undefined)
                }
                menuKeys(e)
              }}
              // Long lists (a dozen sections, on a phone) scroll within the screen.
              className="relative z-50 max-h-(--radix-popover-content-available-height) max-w-72 min-w-56 origin-(--radix-popover-content-transform-origin) overflow-x-hidden overflow-y-auto overscroll-contain rounded-xl bg-elevated shadow-float ring-1 ring-line"
              // Set here so the corners keep their shape as the menu grows into a submenu.
              style={{ borderRadius: 12 }}
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.14 } }}
              transition={calm ? { duration: 0.12 } : { type: 'spring', stiffness: 520, damping: 34 }}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.div
                  key={showing}
                  data-panel={showing}
                  // Its text stays its own size while the menu grows or shrinks around it.
                  layout="position"
                  // A step deeper slides in from the right, and back from the left.
                  initial={{ opacity: 0, x: sub ? 24 : -24 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: sub ? -24 : 24, transition: { duration: 0.12 } }}
                  transition={calm ? { duration: 0.12 } : { type: 'spring', stiffness: 520, damping: 40 }}
                >
                  {sub && (
                    <button
                      role="menuitem"
                      data-back=""
                      aria-label={`Back, ${sub.title}`}
                      className={cn(menuItem, 'h-10 justify-start gap-1 pl-2.5 text-footnote font-medium text-ink-2')}
                      onClick={() => setSub(undefined)}
                    >
                      <ChevronLeft size={18} strokeWidth={2} aria-hidden />
                      {sub.title}
                    </button>
                  )}
                  {shown.map((it, i) => (
                    <button
                      key={it.key ?? it.label}
                      data-item={it.key ?? it.label}
                      role={it.current !== undefined ? 'menuitemradio' : 'menuitem'}
                      aria-checked={it.current}
                      aria-haspopup={it.submenu ? 'menu' : undefined}
                      onKeyDown={(e) => {
                        if (it.submenu && e.key === 'ArrowRight') {
                          e.preventDefault()
                          enter(it)
                        }
                      }}
                      className={cn(
                        menuItem,
                        (i > 0 || sub) && (it.divider ? 'border-t-[6px] border-fill-1' : 'hairline-t'),
                        it.danger && 'text-danger',
                        it.current && 'font-medium text-accent',
                      )}
                      onClick={() => select(it)}
                    >
                      <span className="min-w-0 truncate">{it.label}</span>
                      {/* Its name is the label: a section's faces (and their "+2") are for the eye. */}
                      <span
                        aria-hidden
                        className={cn('flex flex-none items-center', !it.danger && !it.current && 'text-ink-2')}
                      >
                        {it.icon}
                      </span>
                    </button>
                  ))}
                </motion.div>
              </AnimatePresence>
            </Panel>
          </Popover.Content>
        </Popover.Portal>
      )}
    </AnimatePresence>
  )
}

/**
 * The menu's box, which grows and shrinks as it steps into a submenu and back
 * (following Radix as it moves the menu to fit). Radix first draws it off the
 * top of the screen while it measures, saying so with `animation: none`, then
 * moves it into place: the box only starts following once it's there, or it
 * would fly in from the corner.
 */
function Panel(props: HTMLMotionProps<'div'>) {
  const placing = props.style?.animation === 'none'
  const [placed, setPlaced] = useState(false)
  useLayoutEffect(() => {
    if (!placing) setPlaced(true)
  }, [placing])
  return <motion.div {...props} layout layoutDependency={placed ? undefined : 'placing'} />
}

/**
 * A wide row's menu: hung under the row from a hold, under the "…" from it, at
 * the pointer from a right-click. Give `anchor` to the Popover.Anchor.
 */
export function useRowMenu(row: RefObject<HTMLElement | null>) {
  const [open, setOpen] = useState(false)
  const [place, setPlace] = useState<MenuPlace>('row')
  const anchor = useRef<{ getBoundingClientRect: () => DOMRect }>(null!)
  const openMenu = (at: 'row' | HTMLElement | { x: number; y: number }) => {
    const rect =
      at === 'row'
        ? () => row.current!.getBoundingClientRect()
        : at instanceof HTMLElement
          ? () => at.getBoundingClientRect()
          : () => new DOMRect(at.x, at.y, 0, 0)
    anchor.current = { getBoundingClientRect: rect }
    setPlace(at === 'row' ? 'row' : at instanceof HTMLElement ? 'button' : 'point')
    setOpen(true)
  }
  const press = useLongPress((at) => openMenu(at ?? 'row'))
  return { open, setOpen, place, anchor, openMenu, press }
}

/** The "…" a pointer brings out at a row's end. */
export function RowMore({ name, open, onOpen, className }: {
  name: string
  open: boolean
  onOpen: (button: HTMLElement) => void
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={(e) => onOpen(e.currentTarget)}
      aria-label={`More for “${name}”`}
      aria-haspopup="menu"
      data-open={open || undefined}
      className={cn(
        'pressable hidden flex-none items-center justify-center rounded-full text-ink-3 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-fill-2 hover:text-ink focus-visible:opacity-100 data-open:opacity-100 [@media(hover:hover)]:flex',
        className,
      )}
    >
      <MoreHorizontal size={18} strokeWidth={2} aria-hidden />
    </button>
  )
}

/**
 * Touch-and-hold (or right-click) opens the menu; the tap that ends a hold
 * doesn't navigate. A mouse's right-click says where it was.
 */
export function useLongPress(onLongPress: (at?: { x: number; y: number }) => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const origin = useRef<{ x: number; y: number }>(undefined)
  const fired = useRef(false)
  const mouse = useRef(false)
  const cancel = () => clearTimeout(timer.current)
  useEffect(() => cancel, [])
  return {
    onPointerDown: (e: React.PointerEvent) => {
      fired.current = false
      mouse.current = e.pointerType === 'mouse'
      if (mouse.current) return
      origin.current = { x: e.clientX, y: e.clientY }
      timer.current = setTimeout(() => {
        fired.current = true
        haptic()
        onLongPress()
      }, 450)
    },
    onPointerMove: (e: React.PointerEvent) => {
      if (origin.current && Math.hypot(e.clientX - origin.current.x, e.clientY - origin.current.y) > 8) cancel()
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onClick: (e: React.MouseEvent) => {
      if (fired.current) e.preventDefault()
      fired.current = false
    },
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault()
      cancel()
      // (A menu key's has no pointer to go by.)
      onLongPress(mouse.current && (e.clientX || e.clientY) ? { x: e.clientX, y: e.clientY } : undefined)
    },
  }
}
