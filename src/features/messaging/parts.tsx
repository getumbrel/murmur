import { useEffect, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { RotateCw } from 'lucide-react'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import { Buddy, type BuddyState } from '@/ui/buddy'
import { Button } from '@/ui/button'
import { CantLoad } from '@/ui/cant-load'
import { ConfirmCard } from '@/ui/confirm-card'
import { Skeleton } from '@/ui/skeleton'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import { GatewayOff } from '@/features/hermes-gateway/gateway-off'
import type { Agent } from '@/state/agents'
import { MessengerGlyph } from './messaging-glyph'
import { MESSENGER_NAMES, type Messenger } from './standing'

// The pieces every messaging app's page is made of: what it's about, what you
// get by setting it up, a code to scan and the time left on it, saving it,
// what went wrong, and how it's doing once it's on.

const ease = [0.16, 1, 0.3, 1] as const

/** Where the page has got to, one thing at a time: the next rises in as the last fades. */
export function Views({ view, children }: { view: string; children: ReactNode }) {
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={view}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6, transition: { duration: 0.16 } }}
        transition={{ duration: 0.32, ease }}
      >
        {children}
      </motion.div>
    </AnimatePresence>
  )
}

/** The agent's face, with the app it answers in at its shoulder. */
export function Face({ agent, on, state = 'idle', size = 84 }: { agent: Agent; on?: Messenger; state?: BuddyState; size?: number }) {
  return (
    <div className="relative mx-auto w-fit">
      <Buddy hue={agent.hue} size={size} seed={agent.id} state={state} />
      {on && (
        <motion.span
          className="absolute -right-1.5 -bottom-1"
          initial={{ opacity: 0, scale: 0.6 }}
          animate={{ opacity: 1, scale: 1 }}
          transition={{ type: 'spring', duration: 0.45, bounce: 0.3, delay: 0.12 }}
        >
          <MessengerGlyph messenger={on} size={Math.round(size * 0.38)} ring />
        </motion.span>
      )}
    </div>
  )
}

export function Heading({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mt-5 text-center">
      <h2 className="text-title font-semibold tracking-[-0.02em] text-balance">{title}</h2>
      {children && <p className="mx-auto mt-1.5 max-w-80 text-subhead text-balance text-ink-2">{children}</p>}
    </div>
  )
}

/** Until Hermes has said how it stands: the face, and the shape of what's coming, or that it can't be checked. */
export function Checking({ agent, on, status }: { agent: Agent; on: Messenger; status: { isLoadingError: boolean; refetch: () => unknown } }) {
  const failed = status.isLoadingError
  return (
    <div className="pt-4 pb-10">
      <Face agent={agent} state={failed ? 'offline' : 'idle'} />
      {failed ? (
        <CantLoad className="pt-6 pb-0" onRetry={status.refetch}>
          Can’t check {agent.name}’s {MESSENGER_NAMES[on]} right now.
        </CantLoad>
      ) : (
        <div className="mt-6 flex flex-col items-center gap-2.5" aria-busy aria-label="Loading">
          <Skeleton className="h-4 w-52 rounded-full" />
          <Skeleton className="h-3 w-64 rounded-full" />
        </div>
      )}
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

/** Starts something, and turns until it has. */
export function StartButton({ label, onStart }: { label: string; onStart: () => void | Promise<void> }) {
  const [busy, setBusy] = useState(false)
  return (
    <Button
      variant="accent"
      size="lg"
      loading={busy}
      onClick={async () => {
        setBusy(true)
        await onStart()
        setBusy(false)
      }}
    >
      {label}
    </Button>
  )
}

/** The way into the app itself, in its own colour where it has one. */
export function OpenApp({ href, className = 'bg-accent text-accent-ink', children }: { href: string; className?: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className={cn(
        'pressable flex h-13 w-full items-center justify-center gap-2 rounded-full text-body font-medium hover:brightness-105',
        className,
      )}
    >
      {children}
    </a>
  )
}

// ── A code to scan ──────────────────────────────────────────────────────────

/** Over a code: what to do with it, or that it ran out. */
export function CodeHeading({ title, expired, children }: { title: string; expired: boolean; children: ReactNode }) {
  return (
    <div className="text-center">
      <h2 className="text-title font-semibold tracking-[-0.02em] text-balance">{expired ? 'That code expired' : title}</h2>
      <p className="mx-auto mt-1 max-w-80 text-subhead text-balance text-ink-2">
        {expired ? 'For your safety, codes only last a while.' : children}
      </p>
    </div>
  )
}

/** The card a code sits in, with the way to a new one over it once it has run out. */
export function CodeCard({ expired, onNew, children }: { expired: boolean; onNew: () => void; children: ReactNode }) {
  return (
    <div className="relative mx-auto mt-6 w-fit rounded-[26px] p-2 shadow-[0_0_0_0.5px_var(--line-strong),0_12px_32px_-12px_hsl(var(--shadow-color)/0.25)]">
      {children}
      {expired && (
        <div className="absolute inset-0 flex items-center justify-center">
          <Button variant="primary" size="sm" onClick={onNew}>
            <RotateCw size={15} strokeWidth={2.25} aria-hidden />
            New code
          </Button>
        </div>
      )}
    </div>
  )
}

/** A button to look for, named in full ink where the rest of a step stays quiet. */
export const named = (label: string) => <span className="font-medium text-ink">{label}</span>

/** What to do, in order. */
export function Steps({ steps, className }: { steps: [key: string, step: ReactNode][]; className?: string }) {
  return (
    <ol className={cn('mx-auto max-w-80 space-y-2.5', className)}>
      {steps.map(([key, step], i) => (
        <li key={key} className="flex items-baseline gap-3 text-subhead text-ink-2">
          <span className="flex size-5.5 flex-none translate-y-[-1px] items-center justify-center rounded-full bg-fill-2 text-caption font-semibold text-ink tabular-nums">
            {i + 1}
          </span>
          <span className="min-w-0 text-pretty">{step}</span>
        </li>
      ))}
    </ol>
  )
}

/** Breathing, so you know it's listening. */
export function Pulse({ className = 'bg-accent' }: { className?: string }) {
  return (
    <span className="relative flex size-2">
      <span className={cn('absolute inset-0 animate-ping rounded-full opacity-60 [animation-duration:1.6s]', className)} />
      <span className={cn('relative size-2 rounded-full', className)} />
    </span>
  )
}

/** The time left, as a clock counts it down: "9:41". */
const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** "Waiting for Telegram · 9:41". `late` keeps the time to itself until the last minute. */
export function Listening({ to, expiresIn, late, pulse }: { to: Messenger; expiresIn?: number; late?: boolean; pulse?: string }) {
  const low = expiresIn !== undefined && expiresIn < 60_000
  return (
    <div className="mt-5 flex items-center justify-center gap-2.5 text-footnote" aria-live="polite">
      <Pulse className={pulse} />
      <span className="text-shimmer font-medium">Waiting for {MESSENGER_NAMES[to]}</span>
      {expiresIn !== undefined && (low || !late) && (
        <span className={cn('tabular-nums transition-colors', low ? 'text-warning' : 'text-ink-3')} aria-label="Code expires in">
          {clock(expiresIn)}
        </span>
      )}
    </div>
  )
}

// ── Saving, and what became of it ───────────────────────────────────────────

/** The face through that moment: at work, then smiling as two soft rings ripple out, the second in the app's colour. */
export function FinishFace({ agent, on, done, ring }: { agent: Agent; on: Messenger; done: boolean; ring: string }) {
  const reduce = useReducedMotion()
  return (
    <div className="relative">
      {done &&
        !reduce &&
        ['border-accent/70', ring].map((color, i) => (
          <motion.span
            key={color}
            className={cn('absolute inset-0 rounded-full border-2', color)}
            initial={{ scale: 0.9, opacity: 0.9 }}
            animate={{ scale: 2.1, opacity: 0 }}
            transition={{ duration: 1.1, ease, delay: 0.05 + i * 0.14 }}
          />
        ))}
      {/* The Buddy's own "done" bounce is the celebration. */}
      <Face agent={agent} on={on} state={done ? 'done' : 'working'} size={96} />
    </div>
  )
}

/**
 * Saving, then what came of it, as one moment: `top` stays where it is while
 * the words under it change, and the way on rises in.
 */
export function Finish({
  phase,
  top,
  heading,
  className,
  children,
}: {
  /** 'saving' until there's something to do. */
  phase: string
  top: ReactNode
  heading: ReactNode
  className?: string
  children: ReactNode
}) {
  const reduce = useReducedMotion()
  const saving = phase === 'saving'
  useEffect(() => {
    if (!saving) haptic('success')
  }, [phase])
  const under = reduce ? { opacity: 0 } : { opacity: 0, y: 8 }
  const up = { opacity: 1, y: 0 }
  const rise = (delay: number) => (reduce ? { duration: 0.15, delay } : { duration: 0.42, ease, delay })
  return (
    <div className={cn('flex flex-col items-center pb-2 text-center', className)}>
      {top}
      <AnimatePresence mode="popLayout" initial={false}>
        {saving ? (
          <motion.div key={phase} exit={{ opacity: 0, transition: { duration: 0.12 } }}>
            {heading}
          </motion.div>
        ) : (
          <motion.div key={phase} className="w-full" initial={under} animate={up} transition={rise(0.12)}>
            {heading}
          </motion.div>
        )}
      </AnimatePresence>
      {/* Held in place (unseen) while saving, so nothing shifts when it's done. */}
      <motion.div
        className={cn('mt-8 w-full space-y-2', saving && 'invisible')}
        aria-hidden={saving}
        initial={false}
        animate={saving ? under : up}
        transition={rise(0.2)}
      >
        {children}
      </motion.div>
    </div>
  )
}

/** It didn't work: why, and the way to go again. */
export function Failed({
  agent,
  title,
  message = 'Something went wrong.',
  again = 'Try again',
  onAgain,
  onBack,
}: {
  agent: Agent
  title: string
  message?: string
  again?: string
  onAgain: () => void | Promise<void>
  onBack: () => void
}) {
  return (
    <div className="flex flex-col items-center pt-6 text-center">
      <Face agent={agent} state="error" />
      <Heading title={title}>{message}</Heading>
      <div className="mt-8 w-full space-y-2">
        <StartButton label={again} onStart={onAgain} />
        <Button variant="ghost" size="lg" onClick={onBack}>
          Back
        </Button>
      </div>
    </div>
  )
}

// ── Already set up ──────────────────────────────────────────────────────────

/** How it's doing, the way into it, who it answers there, and turning it off. */
export function Connected({
  agent,
  on,
  status,
  connected,
  open,
  note,
  people,
  goodbye,
  queryKey,
  disconnect,
}: {
  agent: Agent
  on: Messenger
  status: { state: string; problem?: string }
  /** Said while it's connected: "Connected as @wren_bot". */
  connected: string
  open?: ReactNode
  note: ReactNode
  people?: ReactNode
  /** What disconnecting it means. */
  goodbye: string
  queryKey: readonly unknown[]
  disconnect: () => Promise<unknown>
}) {
  const qc = useQueryClient()
  const app = MESSENGER_NAMES[on]
  const turnOff = async () => {
    try {
      await disconnect()
      qc.setQueryData(queryKey, { state: 'off' })
      void qc.invalidateQueries({ queryKey })
      toast(`${agent.name} is off ${app}`)
    } catch (e) {
      toast.error(`Couldn’t disconnect ${app}. Try again.`)
      throw e
    }
  }
  return (
    <div className="flex flex-col items-center pt-4 text-center">
      <Face agent={agent} on={on} state={status.state === 'problem' ? 'offline' : 'idle'} />
      <p className="mt-5 text-title font-semibold tracking-[-0.02em]">
        {agent.name} on {app}
      </p>
      <Standing status={status} connected={connected} />

      <GatewayOff agentId={agent.id} title={`${agent.name} can’t answer on ${app}`} className="mt-6 w-full" />

      <div className="mt-8 w-full">
        {open}
        <p className="mt-3 px-4 text-footnote text-balance text-ink-3 first:mt-0">{note}</p>
      </div>

      {people}

      <ConfirmCard
        className="mt-8 w-full"
        label={`Disconnect ${app}`}
        title={`Disconnect ${app}?`}
        body={goodbye}
        confirm="Disconnect"
        onConfirm={turnOff}
      />
    </div>
  )
}

/** How it's doing, under its name: connected (and as whom), on its way, or what's wrong. */
function Standing({ status, connected }: { status: { state: string; problem?: string }; connected: string }) {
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
