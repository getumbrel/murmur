import { motion } from 'motion/react'
import { cn } from '@/lib/cn'

/** The line between two things: dotted and drifting while it's only a promise, drawn solid once it's real (`drawn`, 0 to 1). */
export function DrawnLink({ drawn, broken, delay = 0, className }: { drawn: number; broken?: boolean; delay?: number; className: string }) {
  return (
    <span aria-hidden className={cn('relative block flex-none overflow-hidden rounded-full', broken ? 'bg-fill-3' : 'umbrel-link', className)}>
      <motion.span
        className="umbrel-link-fill absolute inset-0 origin-left rounded-full"
        initial={false}
        animate={{ scaleX: drawn }}
        transition={{ type: 'spring', duration: 0.7, bounce: 0, delay: drawn ? delay : 0 }}
      />
    </span>
  )
}
