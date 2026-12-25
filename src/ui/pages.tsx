import type { ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { Grow } from './grow'

/** Each page opens at its top, however far down the last one was. */
const toTop = (page: HTMLElement | null) => {
  const body = page?.closest<HTMLElement>('[data-sheet-body]')
  if (body) body.scrollTop = 0
}

/**
 * A sheet's pages, one at a time: `page` names the one that's up. A step
 * deeper (`dir` 1) slides in from the right, a step back (-1) from the left,
 * and both only fade under reduced motion.
 */
export function Pages({ page, dir, children }: { page: string; dir: number; children: ReactNode }) {
  const reduce = useReducedMotion()
  return (
    <Grow>
      <AnimatePresence mode="wait" initial={false} custom={dir}>
        <motion.div
          key={page}
          ref={toTop}
          custom={dir}
          variants={{
            enter: (d: number) => ({ opacity: 0, x: reduce ? 0 : 16 * d }),
            center: { opacity: 1, x: 0, transition: { duration: reduce ? 0.15 : 0.3, ease: [0.16, 1, 0.3, 1] } },
            exit: (d: number) => ({ opacity: 0, x: reduce ? 0 : -16 * d, transition: { duration: 0.14 } }),
          }}
          initial="enter"
          animate="center"
          exit="exit"
        >
          {children}
        </motion.div>
      </AnimatePresence>
    </Grow>
  )
}
