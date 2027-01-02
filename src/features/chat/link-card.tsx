import type { CSSProperties, ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, X } from 'lucide-react'
import { Buddy, type BuddyState } from '@/ui/buddy'
import { DrawnLink } from '@/ui/drawn-link'
import { cn } from '@/lib/cn'
import type { Agent } from '@/state/agents'
import { Swap } from './collapse'

const enter = { type: 'spring', duration: 0.32, bounce: 0 } as const
const leave = { duration: 0.16, ease: [0.16, 1, 0.3, 1] } as const
const pop = { type: 'spring', duration: 0.45, bounce: 0.45 } as const

/**
 * A card right over the composer that joins something to the agent: the two of
 * them, the link drawn between, what's happening, and what there is to press.
 * One with more to show has it underneath, over answers like a permission
 * card's: the thread makes room for it, and it scrolls where the screen has
 * too little.
 */
export function LinkCard({
  icon,
  agent,
  face,
  glances,
  drawn,
  step,
  title,
  trouble,
  body,
  actions,
  note,
  dismiss,
  more,
}: {
  icon: ReactNode
  agent: Agent
  /** The agent's own state; 'done' ticks it off. */
  face: BuddyState
  /** It looks over at what it's being offered. */
  glances?: boolean
  /** How far the link has come, 0 to 1. */
  drawn: number
  /** The words fade over to new ones when this changes; otherwise they change in place. */
  step: string
  title: string
  trouble?: boolean
  body?: string
  actions?: ReactNode
  note?: ReactNode
  dismiss?: { label: string; run: () => void }
  /** What's underneath, for a card the thread makes room for: null while there's nothing. */
  more?: ReactNode
}) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 8, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1, transition: enter }}
      exit={{ opacity: 0, y: 6, scale: 0.98, transition: leave }}
      className={cn(
        'z-20 mb-2 origin-bottom rounded-[22px] bg-elevated/90 shadow-float ring-[0.5px] ring-line-strong backdrop-blur-2xl backdrop-saturate-150',
        more === undefined ? 'absolute inset-x-0 bottom-full p-3 pr-2.5' : 'no-scrollbar @container/card relative min-h-0 overflow-y-auto overscroll-contain p-3',
      )}
    >
      <div role="status" aria-live="polite" className="flex items-start gap-3">
        <div className="flex flex-none items-center" aria-hidden>
          {icon}
          <DrawnLink drawn={drawn} className="mx-1 h-0.5 w-4" />
          <span className="relative" style={glances ? ({ '--bd-gaze-x': -0.06, '--bd-lean': '-5deg' } as CSSProperties) : undefined}>
            <Buddy hue={agent.hue} seed={agent.id} size={36} state={face} />
            <AnimatePresence>
              {face === 'done' && (
                <motion.span
                  initial={{ scale: 0.4, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1, transition: pop }}
                  exit={{ opacity: 0 }}
                  className="absolute -right-1 -bottom-0.5 grid size-4.5 place-items-center rounded-full bg-success text-white ring-2 ring-elevated"
                >
                  <Check size={11} strokeWidth={3.25} />
                </motion.span>
              )}
            </AnimatePresence>
          </span>
        </div>

        <div className="min-w-0 flex-1 py-0.5">
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div
              key={step}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0, transition: enter }}
              exit={{ opacity: 0, y: -4, transition: leave }}
            >
              <p className={cn('text-subhead font-semibold tracking-[-0.01em] text-balance', trouble && 'text-danger')}>{title}</p>
              {body && <p className="text-footnote text-pretty text-ink-2">{body}</p>}
              {actions && <div className="mt-2.5 flex gap-2">{actions}</div>}
              {note && <p className="mt-2 text-caption text-pretty text-ink-3">{note}</p>}
            </motion.div>
          </AnimatePresence>
        </div>

        {dismiss && (
          <button
            type="button"
            onClick={dismiss.run}
            aria-label={dismiss.label}
            className="pressable relative -mt-0.5 flex size-7 flex-none items-center justify-center rounded-full text-ink-3 hover:bg-fill-2 hover:text-ink-2 after:absolute after:-inset-2"
          >
            <X size={16} strokeWidth={2} />
          </button>
        )}
      </div>
      {more !== undefined && <Swap id={step}>{more}</Swap>}
    </motion.div>
  )
}
