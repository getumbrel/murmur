import { useEffect, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Button } from '@/ui/button'
import { Spinner } from '@/ui/spinner'
import { haptic } from '@/lib/haptics'
import type { Agent } from '@/state/agents'
import { ease, FINISH_THERE, Heading, Pair } from './parts'

/** An app's connection under way, or how it went: the app and the agent, over what to do now. */
export function Connecting({
  agent,
  icon,
  name,
  phase,
  starting,
  done,
  message,
  back = 'Back to apps',
  onOpen,
  onCancel,
  onRetry,
  onBack,
  onClose,
}: {
  agent: Agent
  icon: string
  name: string
  phase: 'starting' | 'signing-in' | 'blocked' | 'done' | 'failed'
  /** Said until there's a sign-in to show. `long`: it can take a while, so there's a way out of it. */
  starting: { title: string; words: string; long?: boolean }
  /** What it can do now that it's connected. */
  done: ReactNode
  /** Why it couldn't. */
  message?: string
  /** The way on from there, when it isn't tried again. */
  back?: string
  /** Opens the app's sign-in (again). */
  onOpen: () => void
  onCancel: () => void
  onRetry?: () => void
  onBack: () => void
  onClose: () => void
}) {
  const blocked = phase === 'blocked'
  // The moment it lands, or doesn't.
  useEffect(() => {
    if (phase === 'done') haptic('success')
    if (phase === 'failed') haptic('warning')
  }, [phase])
  const cancel = (
    <Button size="lg" variant="ghost" className="text-ink-2" onClick={onCancel}>
      Cancel
    </Button>
  )

  return (
    <div className="pb-1">
      <Pair agent={agent} icon={icon} state={phase === 'done' ? 'linked' : phase === 'failed' ? 'broken' : 'linking'} />
      <AnimatePresence mode="wait" initial={false}>
        <motion.div
          key={blocked ? 'signing-in' : phase}
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -4, transition: { duration: 0.14 } }}
          transition={{ duration: 0.32, ease }}
          aria-live="polite"
        >
          {phase === 'starting' && (
            <>
              <Heading title={starting.title}>{starting.words}</Heading>
              <div className="mt-7 grid place-items-center">
                <Spinner />
              </div>
              {starting.long && <div className="mt-5 grid">{cancel}</div>}
            </>
          )}
          {(phase === 'signing-in' || blocked) && (
            <>
              <Heading title={`Sign in to ${name}`}>
                {blocked ? `Then ${agent.name} can use it.` : `${FINISH_THERE}, and ${agent.name} can use it.`}
              </Heading>
              <div className="mt-7 grid gap-2">
                <Button variant={blocked ? 'accent' : 'secondary'} size="lg" onClick={onOpen}>
                  {blocked ? `Continue to ${name}` : `Open ${name} again`}
                </Button>
                {cancel}
              </div>
            </>
          )}
          {phase === 'done' && (
            <>
              {done}
              <div className="mt-7 grid">
                <Button variant="accent" size="lg" onClick={onClose}>
                  Done
                </Button>
              </div>
            </>
          )}
          {phase === 'failed' && (
            <>
              <Heading title={`Couldn’t connect ${name}`}>{message}</Heading>
              <div className="mt-7 grid gap-2">
                {onRetry && (
                  <Button variant="accent" size="lg" onClick={onRetry}>
                    Try again
                  </Button>
                )}
                <Button size="lg" variant="ghost" className="text-ink-2" onClick={onBack}>
                  {back}
                </Button>
              </div>
            </>
          )}
        </motion.div>
      </AnimatePresence>
    </div>
  )
}
