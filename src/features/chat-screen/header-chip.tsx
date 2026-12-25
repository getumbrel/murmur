import { useState, type ReactNode } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion } from 'motion/react'
import type { LucideIcon } from 'lucide-react'
import { cn } from '@/lib/cn'
import { onPage } from '@/lib/shape'

/**
 * A chip under the chat's header, worn for as long as something about the
 * chat holds. Tap it for a card that says what, and what to do about it.
 */
export function HeaderChip({
  show,
  label,
  chip,
  heading,
  text,
  actions,
}: {
  show: boolean
  /** The chip as a screen reader says it. */
  label: string
  chip: ReactNode
  heading: string
  text?: string
  actions: { label: string; icon: LucideIcon; run: () => void; danger?: boolean }[]
}) {
  const [open, setOpen] = useState(false)
  return (
    <AnimatePresence initial={false}>
      {show && (
        <motion.div
          key="chip"
          className="pointer-events-none flex justify-center px-4"
          initial={{ opacity: 0, y: -6, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.96, transition: { duration: 0.18 } }}
          transition={{ type: 'spring', duration: 0.36, bounce: 0.15 }}
        >
          <Popover.Root open={open} onOpenChange={setOpen}>
            <Popover.Trigger asChild>
              <button
                type="button"
                aria-label={label}
                className="glass pressable pointer-events-auto relative flex h-8 max-w-[min(30rem,100%)] items-center gap-1.5 rounded-full pr-3.5 pl-2.5 text-footnote shadow-float ring-[0.5px] ring-line-strong select-none after:absolute after:-inset-y-1.5 after:inset-x-0"
              >
                {chip}
              </button>
            </Popover.Trigger>
            <AnimatePresence>
              {open && (
                <Popover.Portal forceMount>
                  <Popover.Content forceMount asChild align="center" sideOffset={8} collisionPadding={onPage()}>
                    <motion.div
                      className="z-50 w-72 origin-(--radix-popover-content-transform-origin) overflow-hidden rounded-xl bg-elevated shadow-float ring-1 ring-line"
                      initial={{ opacity: 0, scale: 0.94 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.14 } }}
                      transition={{ type: 'spring', duration: 0.3, bounce: 0 }}
                    >
                      <p className="px-4 pt-3.5 text-caption font-medium text-ink-3">{heading}</p>
                      <p className="px-4 pt-0.5 pb-3 text-subhead text-ink">{text}</p>
                      {actions.map((action) => (
                        <button
                          key={action.label}
                          type="button"
                          onClick={() => {
                            setOpen(false)
                            action.run()
                          }}
                          className={cn(
                            'hairline-t flex h-11 w-full items-center justify-between gap-6 px-4 text-left text-body outline-none transition-colors hover:bg-fill-1 focus-visible:bg-fill-1 active:bg-fill-2',
                            action.danger && 'text-danger',
                          )}
                        >
                          {action.label}
                          <action.icon size={17} strokeWidth={1.9} className={action.danger ? 'text-danger' : 'text-ink-2'} aria-hidden />
                        </button>
                      ))}
                    </motion.div>
                  </Popover.Content>
                </Popover.Portal>
              )}
            </AnimatePresence>
          </Popover.Root>
        </motion.div>
      )}
    </AnimatePresence>
  )
}
