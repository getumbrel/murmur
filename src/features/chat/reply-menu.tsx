import { useId, useRef, useState, type RefObject } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ArrowUp, Clock3, CornerUpRight, PencilLine, Undo2 } from 'lucide-react'
import { cn } from '@/lib/cn'
import { menuKeys } from '@/lib/menu-keys'
import { onPage } from '@/lib/shape'
import { useLongPress, type MenuAction } from './message-menu'

export type ReplyChoice = MenuAction & { detail?: string }
export const AFTER_REPLY = 'Sends after this reply'

export function sendChoices(name: string, ask: () => void, change?: () => void): ReplyChoice[] {
  return [
    { label: 'Ask next', detail: AFTER_REPLY, icon: Clock3, onSelect: ask },
    ...(change ? [{ label: 'Change course', detail: `${name} stops\u00a0and starts on this`, icon: CornerUpRight, onSelect: change }] : []),
  ]
}

export type WaitingAction = 'now' | 'edit' | 'back'
export function waitingChoices(canSend: boolean, pick: (action: WaitingAction) => void): ReplyChoice[] {
  return [
    ...(canSend ? [{ label: 'Send now', icon: ArrowUp, onSelect: () => pick('now') }] : []),
    { label: 'Edit', icon: PencilLine, onSelect: () => pick('edit') },
    { label: 'Take back', icon: Undo2, onSelect: () => pick('back') },
  ]
}

/** Send is still a single tap. Its release after a hold must never send. */
export function useSendMenu(enabled: boolean) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const held = useRef(false)
  const press = useLongPress(() => {
    held.current = true
    setOpen(true)
  }, true)
  if (open && !enabled) setOpen(false)
  return {
    id, trigger, open, setOpen,
    pressed: () => held.current,
    props: enabled ? {
      ...press,
      'aria-haspopup': 'menu' as const,
      'aria-expanded': open,
      'aria-controls': open ? id : undefined,
      'aria-description': 'More options',
      onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
        held.current = false
        press.onPointerDown(e)
      },
      onKeyDown: (e: React.KeyboardEvent<HTMLButtonElement>) => {
        held.current = false
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) {
          e.preventDefault()
          setOpen(true)
        }
      },
    } : { onPointerDown: () => { held.current = false } },
  }
}

export function ReplyMenu({
  anchor, trigger, id, open, setOpen, choices, waiting = false,
}: {
  anchor: RefObject<HTMLElement | null>
  trigger: RefObject<HTMLElement | null>
  id: string
  open: boolean
  setOpen: (open: boolean) => void
  choices: ReplyChoice[]
  waiting?: boolean
}) {
  const reduce = useReducedMotion()
  const back = useRef<HTMLElement | null>(null)
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Anchor virtualRef={anchor} />
      <AnimatePresence>
        {open && (
          <Popover.Portal forceMount>
            <Popover.Content
              forceMount asChild side="top" align="end" sideOffset={8} collisionPadding={onPage()}
              onInteractOutside={(e) => {
                if (trigger.current?.contains(e.target as Node)) e.preventDefault()
              }}
              onOpenAutoFocus={(e) => {
                e.preventDefault()
                const prev = document.activeElement
                back.current = prev instanceof HTMLTextAreaElement ? prev : trigger.current
                document.getElementById(id)?.querySelector<HTMLElement>('[role=menuitem]')?.focus({ preventScroll: true })
              }}
              onCloseAutoFocus={(e) => {
                e.preventDefault()
                if (document.activeElement === document.body) back.current?.focus({ preventScroll: true })
              }}
              onEscapeKeyDown={(e) => {
                e.preventDefault()
                setOpen(false)
                back.current?.focus({ preventScroll: true })
              }}
            >
              <motion.div
                role="menu" id={id} aria-label={waiting ? 'Waiting message' : 'Send options'}
                onKeyDown={(e) => {
                  if (e.key === 'Tab') setOpen(false)
                  menuKeys(e)
                }}
                initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.96, y: 6 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, transition: { duration: 0.12 } }}
                transition={reduce ? { duration: 0.12 } : { type: 'spring', stiffness: 520, damping: 34 }}
                className={cn(
                  'z-50 origin-(--radix-popover-content-transform-origin) overflow-hidden rounded-[18px] bg-elevated py-1.5 text-ink shadow-[inset_0_0_0_0.5px_var(--line-strong),0_12px_40px_-8px_hsl(var(--shadow-color)/0.28),0_2px_6px_hsl(var(--shadow-color)/0.08)]',
                  waiting ? 'w-[212px]' : 'w-[252px]',
                )}
              >
                {choices.map(({ label, detail, icon: Icon, onSelect }) => (
                  <button
                    key={label} type="button" role="menuitem" tabIndex={-1}
                    className="flex min-h-11 w-full items-center gap-3 px-4 py-2 text-start outline-none hover:bg-fill-2 focus-visible:bg-fill-2 active:bg-fill-3"
                    onClick={() => {
                      if (!open) return
                      setOpen(false)
                      onSelect()
                    }}
                  >
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      <span className="block text-body leading-[22px] font-medium">{label}</span>
                      {detail && <span className="block text-footnote text-balance text-ink-2">{detail}</span>}
                    </span>
                    <Icon size={19} strokeWidth={1.9} className="flex-none text-ink-2" aria-hidden />
                  </button>
                ))}
              </motion.div>
            </Popover.Content>
          </Popover.Portal>
        )}
      </AnimatePresence>
    </Popover.Root>
  )
}
