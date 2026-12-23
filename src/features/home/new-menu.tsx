import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion } from 'motion/react'
import { useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { FolderPlus, Plus } from 'lucide-react'
import { AgentAddIcon, AgentsIcon } from '@/ui/icons'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { cn } from '@/lib/cn'
import { onPage } from '@/lib/shape'

type Props = {
  onNewAgent: () => void
  onNewGroup?: () => void
  onNewProject: () => void
  compact: boolean
  dim: boolean
}

export function NewMenu({ onNewAgent, onNewGroup, onNewProject, compact, dim }: Props) {
  const calm = usePrefersReducedMotion()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  // Focus goes home to "+" first, so the sheet that opens hands it back there when it closes.
  const pick = (fn: () => void) => () => {
    trigger.current?.focus()
    setOpen(false)
    fn()
  }
  const size = compact ? 40 : 52
  const button = (
    <button
      ref={trigger}
      className={cn('pressable flex flex-col items-center transition-opacity duration-150', dim && 'opacity-40')}
      style={{ width: compact ? 46 : 64 }}
      aria-label="New"
      aria-haspopup="menu"
    >
      <span className="grid place-items-center rounded-full bg-fill-1 text-ink-2 shadow-[inset_0_0_0_1px_var(--line)]" style={{ width: size, height: size }}>
        <Plus size={size * 0.42} strokeWidth={1.9} aria-hidden />
      </span>
      <span className="mt-1.5 text-caption leading-4 text-ink-3">New</span>
    </button>
  )
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>{button}</Popover.Trigger>
      <AnimatePresence>
        {open && (
          <Popover.Portal forceMount>
            <Popover.Content forceMount asChild align="end" sideOffset={8} collisionPadding={onPage()}>
              <motion.div
                role="menu"
                onKeyDown={menuKeys}
                className="z-50 min-w-56 origin-(--radix-popover-content-transform-origin) overflow-hidden rounded-xl bg-elevated shadow-float ring-1 ring-line"
                initial={{ opacity: 0, scale: 0.96, y: -4 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.14 } }}
                transition={calm ? { duration: 0.12 } : { type: 'spring', stiffness: 520, damping: 34 }}
              >
                <Item icon={<AgentAddIcon size={21} />} onClick={pick(onNewAgent)}>
                  New agent
                </Item>
                {onNewGroup && (
                  <Item icon={<AgentsIcon size={21} />} onClick={pick(onNewGroup)} divider>
                    New group
                  </Item>
                )}
                <Item icon={<FolderPlus size={19} strokeWidth={1.85} />} onClick={pick(onNewProject)} divider>
                  New project
                </Item>
              </motion.div>
            </Popover.Content>
          </Popover.Portal>
        )}
      </AnimatePresence>
    </Popover.Root>
  )
}

/** One menu row, shared by every small menu on Home (this one and the roster's). */
export const menuItem =
  'flex h-11 w-full items-center justify-between gap-6 px-4 text-left text-body outline-none select-none transition-colors hover:bg-fill-1 focus-visible:bg-fill-1 active:bg-fill-2'

/** Arrow keys, Home and End move between a menu's items, as a role=menu promises. */
export function menuKeys(e: KeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^=menuitem]')]
  const at = items.indexOf(document.activeElement as HTMLElement)
  const next = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: items.length - 1 }[e.key]
  if (next === undefined || !items.length) return
  e.preventDefault()
  items[(next + items.length) % items.length].focus()
}

function Item({
  icon,
  children,
  onClick,
  divider,
}: {
  icon: ReactNode
  children: ReactNode
  onClick: () => void
  divider?: boolean
}) {
  return (
    <button
      role="menuitem"
      onClick={onClick}
      className={`${menuItem} ${divider ? 'hairline-t' : ''}`}
    >
      {children}
      <span className="text-ink-2">{icon}</span>
    </button>
  )
}
