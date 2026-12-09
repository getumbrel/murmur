import { AnimatePresence, motion } from 'motion/react'
import { Check } from 'lucide-react'
import { Button } from '@/ui/button'
import { IconChip, ServerIcon } from '@/ui/icons'
import { cn } from '@/lib/cn'

/** A Murmur, as a picture: a computer on Murmur's chip. Where it lives is its name's to say, never a guess drawn as an Umbrel. */
export function Picture({ size }: { size: number }) {
  return <IconChip icon={ServerIcon} size={size} />
}

/** The button a code is sent with: a spinner while its Murmur is asked, then a green tick before Murmur takes over. */
export function OpenButton({
  label,
  name,
  size,
  busy,
  done,
  disabled,
  onClick,
  className,
  type = 'button',
}: {
  label: string
  /** Its full name for a screen reader, where the label alone doesn't say which. */
  name?: string
  size: 'md' | 'lg'
  busy: boolean
  done: boolean
  disabled?: boolean
  onClick?: () => void
  className?: string
  type?: 'button' | 'submit'
}) {
  return (
    <Button
      type={type}
      size={size}
      variant="accent"
      loading={busy && !done}
      disabled={disabled && !done}
      onClick={done ? undefined : onClick}
      aria-label={done ? 'Connected' : name}
      className={cn('flex-none', className, done && 'bg-success! text-accent-ink! opacity-100!')}
    >
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={done ? 'done' : 'open'}
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          exit={{ opacity: 0, scale: 0.9 }}
          transition={{ duration: 0.2 }}
          className="inline-flex items-center gap-2"
        >
          {done ? (
            <>
              <Check size={18} strokeWidth={2.5} /> {size === 'lg' && 'Connected'}
            </>
          ) : (
            label
          )}
        </motion.span>
      </AnimatePresence>
    </Button>
  )
}
