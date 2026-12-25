import { AnimatePresence, motion } from 'motion/react'
import { Check } from 'lucide-react'
import { cn } from '@/lib/cn'
import { Button } from './button'

/**
 * The button that connects something: a spinner while it's asked, then a
 * green "Connected" before the screen moves on. It sends the form it's in,
 * unless it's given something to do itself.
 */
export function ConnectButton({
  label = 'Connect',
  doneLabel = 'Connected',
  busy,
  done,
  disabled,
  onClick,
  className,
}: {
  label?: string
  doneLabel?: string
  busy: boolean
  done: boolean
  disabled?: boolean
  onClick?: () => void
  className?: string
}) {
  return (
    <Button
      type={onClick ? 'button' : 'submit'}
      size="lg"
      variant="accent"
      loading={busy && !done}
      disabled={disabled && !done}
      onClick={done ? undefined : onClick}
      className={cn(className, done && 'bg-success! text-accent-ink! opacity-100!')}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={done ? 'done' : label}
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.2 }}
          className="inline-flex items-center gap-2"
        >
          {done ? (
            <>
              <Check size={18} strokeWidth={2.5} /> {doneLabel}
            </>
          ) : (
            label
          )}
        </motion.span>
      </AnimatePresence>
    </Button>
  )
}
