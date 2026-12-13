import * as Popover from '@radix-ui/react-popover'
import { Check, ChevronDown } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/cn'
import { onPage } from '@/lib/shape'
import { menuKeys } from './new-menu'
import type { View } from './selection'

const choices = {
  all: ['All chats', 'Newest first'],
  agents: ['By agent', 'Each agent’s chats together'],
} as const

export function ListTitle({ view, choose, compact }: { view: View; choose: (view: View) => void; compact: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <h2 className={cn('relative z-10 flex', compact ? 'px-4 pt-2' : 'px-5 pt-6')}>
      <Popover.Root open={open} onOpenChange={setOpen}>
        <Popover.Trigger asChild>
          <button
            aria-haspopup="menu"
            className={cn('pressable relative inline-flex items-center gap-1 font-semibold tracking-[-0.02em] before:absolute before:inset-x-0 before:top-1/2 before:h-[44px] before:-translate-y-1/2',
              compact ? 'text-subhead' : 'text-title')}
          >
            {choices[view][0]}
            <ChevronDown size={compact ? 15 : 18} strokeWidth={2.4} className="mt-0.5 text-ink-3" aria-hidden />
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            role="menu"
            aria-label="Show chats"
            align="start"
            alignOffset={-4}
            sideOffset={8}
            collisionPadding={onPage()}
            onKeyDown={menuKeys}
            className="z-50 w-[220px] animate-fade overflow-hidden rounded-[18px] bg-elevated py-1.5 shadow-[inset_0_0_0_0.5px_var(--line-strong),0_12px_40px_-8px_hsl(var(--shadow-color)/0.28),0_2px_6px_hsl(var(--shadow-color)/0.08)]"
          >
            {(['all', 'agents'] as const).map(key => (
              <button
                key={key}
                role="menuitemradio"
                aria-checked={view === key}
                className="flex min-h-[44px] w-full items-center justify-between gap-1 px-4 py-2 text-start outline-none hover:bg-fill-1 focus-visible:bg-fill-1 active:bg-fill-2"
                onClick={() => { choose(key); setOpen(false) }}
              >
                <span>
                  <span className="block text-body leading-[22px] font-medium">{choices[key][0]}</span>
                  <span className="block text-footnote text-ink-2">{choices[key][1]}</span>
                </span>
                {view === key && <Check size={18} strokeWidth={2.4} className="flex-none text-accent" aria-hidden />}
              </button>
            ))}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </h2>
  )
}
