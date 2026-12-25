import type { ReactNode } from 'react'
import { motion } from 'motion/react'
import { Buddy } from '@/ui/buddy'
import { Skeleton } from '@/ui/skeleton'
import { cn } from '@/lib/cn'
import type { Agent } from '@/state/agents'

// The pieces every messaging app's page is made of: what it's about, what you
// get by setting it up, how it's doing, and the time left on a code.

const ease = [0.16, 1, 0.3, 1] as const

export function Heading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mt-5 text-center">
      <h2 className="text-title font-semibold tracking-[-0.02em] text-balance">{title}</h2>
      {children && <p className="mx-auto mt-1.5 max-w-80 text-subhead text-balance text-ink-2">{children}</p>}
    </div>
  )
}

/** While we check: the face, and the shape of what's coming. */
export function Loading({ agent }: { agent: Agent }) {
  return (
    <div className="pt-4 pb-10" aria-busy aria-label="Loading">
      <div className="mx-auto w-fit">
        <Buddy hue={agent.hue} size={84} seed={agent.id} />
      </div>
      <div className="mt-6 flex flex-col items-center gap-2.5">
        <Skeleton className="h-4 w-52 rounded-full" />
        <Skeleton className="h-3 w-64 rounded-full" />
      </div>
    </div>
  )
}

/** What setting it up gets you, one thing at a time. */
export function Points({ points }: { points: [icon: ReactNode, title: string, body: string][] }) {
  return (
    <ul className="mt-7 space-y-4 px-1">
      {points.map(([icon, title, body], i) => (
        <motion.li
          key={title}
          className="flex gap-3.5"
          initial={{ opacity: 0, y: 6 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.38, ease, delay: 0.08 + i * 0.05 }}
        >
          <span className="flex size-9 flex-none items-center justify-center rounded-full bg-accent-soft text-accent">
            {icon}
          </span>
          <span className="min-w-0 pt-px">
            <span className="block text-subhead font-medium text-ink">{title}</span>
            <span className="block text-footnote text-ink-2">{body}</span>
          </span>
        </motion.li>
      ))}
    </ul>
  )
}

/** How it's doing, under its name: connected (and as whom), on its way, or what's wrong. */
export function Standing({ status, connected }: { status: { state: string; problem?: string }; connected: string }) {
  const [dot, text] =
    status.state === 'connected'
      ? ['bg-success', connected]
      : status.state === 'starting'
        ? ['bg-warning animate-pulse', 'Connecting…']
        : ['bg-danger', status.problem ?? 'Not connected']
  return (
    <motion.div
      key={text}
      initial={{ opacity: 0, y: 4 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease }}
      className="mt-2 inline-flex max-w-full items-center gap-2 rounded-full bg-fill-1 px-3.5 py-1.5 text-footnote text-ink-2"
    >
      <span className={cn('size-2 flex-none rounded-full', dot)} />
      <span className="truncate">{text}</span>
    </motion.div>
  )
}

/** The time left, as a clock counts it down: "9:41". */
export const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}
