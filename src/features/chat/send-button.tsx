import type { ComponentProps } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ArrowUp, Square } from 'lucide-react'
import { cn } from '@/lib/cn'

/** Send, or Stop while there's something to stop: one round button, its mark turning over from one to the other. */
export function SendButton({ mode, className, ...button }: { mode: 'send' | 'stop' } & ComponentProps<'button'>) {
  const stop = mode === 'stop'
  return (
    <button
      type="button"
      aria-label={stop ? 'Stop' : 'Send'}
      title={stop ? 'Stop' : 'Send'}
      {...button}
      className={cn(
        // A 36px face with a 44px reach.
        'pressable relative flex size-9 flex-none items-center justify-center rounded-full transition-colors duration-200 after:absolute after:-inset-1',
        'disabled:bg-fill-3 disabled:text-ink-3',
        stop ? 'bg-ink text-bg' : 'bg-accent text-accent-ink',
        className,
      )}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={mode}
          initial={{ scale: 0.4, opacity: 0, rotate: stop ? -90 : 0 }}
          animate={{ scale: 1, opacity: 1, rotate: 0 }}
          exit={{ scale: 0.4, opacity: 0 }}
          transition={{ type: 'spring', stiffness: 520, damping: 30 }}
          className="flex"
        >
          {stop ? <Square size={12} fill="currentColor" strokeWidth={0} /> : <ArrowUp size={19} strokeWidth={2.25} />}
        </motion.span>
      </AnimatePresence>
    </button>
  )
}
