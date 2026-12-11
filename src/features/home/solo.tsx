import { memo, useLayoutEffect, type CSSProperties } from 'react'
import { create } from 'zustand'
import { AnimatePresence, motion } from 'motion/react'
import { Link, useLocation } from 'wouter'
import { ChevronRight, Phone } from 'lucide-react'
import { Orb } from '@/ui/orb'
import { GlassButton } from '@/ui/glass'
import { useTalk } from '@/features/talk/talk'
import { cn } from '@/lib/cn'
import { useAgents, type Agent } from '@/state/agents'
import { useGroupSummaries } from '@/state/groups'
import { useAgentStatus } from '@/state/status'
import { useAwayOn } from '@/state/reach'
import { hermesOf } from '@/hermes/instance'
import { ChatList } from '@/features/agent-page/chat-list'
import { useAgentChatList } from '@/features/agent-page/chats'
import { noteArrivals } from './roster'

// Most people have one agent. For them a roster of one is a detour: Home is
// that agent's chats, one tap from any of them, with the agent itself just
// above. A second agent (or a group) brings the roster back, the newcomer
// arriving with its halo.

/** The only agent, while there's just one and no groups. */
export function useSoloAgent(): Agent | undefined {
  const agents = useAgents().data
  const groups = useGroupSummaries()
  const solo = agents?.length === 1 && !groups.data?.length ? agents[0] : undefined
  // Keep the roster's arrivals current while it's away, so whoever ends the
  // solo gets their halo when the roster comes back (once groups are in, or
  // ones that were always there would read as new).
  if (solo && !groups.isPending) noteArrivals([solo.id])
  return solo
}

const ease = [0.16, 1, 0.3, 1] as const

// Whether the chats are in: Home keeps what's under them (a card, its footer) back until they are, so
// neither is pushed down the page as they land. Said from here because here is where it's known.
const useListed = create(() => ({ arrived: false }))

/** The only agent's chats have arrived (or can't: that's said in their place, and is as settled). */
export const useSoloChatsArrived = () => useListed((s) => s.arrived)

/**
 * The agent, then every chat with it, shelved by day (the list names its own shelves). Home renders for
 * reasons of its own, often; this and the list in it (which can be hundreds of rows) only when theirs change.
 */
export const SoloChats = memo(function SoloChats({ agent }: { agent: Agent }) {
  const chats = useAgentChatList(agent)
  // (Before the browser draws, so what waits on this is drawn in the same frame as the list.)
  useLayoutEffect(() => {
    useListed.setState({ arrived: !chats.isPending })
  }, [chats.isPending])
  useLayoutEffect(() => () => useListed.setState({ arrived: false }), [])
  return (
    <div className="hue-scope px-5" style={{ '--hue': agent.hue } as CSSProperties}>
      <AgentCard agent={agent} />
      <ChatList
        agent={agent}
        chats={chats.data}
        pending={chats.isPending}
        failed={chats.isError}
        onRetry={chats.refetch}
        filing={chats.filing}
        heading={false}
        plain
      />
    </div>
  )
})

/**
 * Who these chats are with, in their own light. The whole card opens the
 * agent's page, and Call is a button of its own on top of it: a button can't
 * live inside a link, so the link's target is stretched under everything
 * (its `after`) and Call stands above that, next in line for the keyboard.
 */
function AgentCard({ agent }: { agent: Agent }) {
  const [, navigate] = useLocation()
  const calling = useTalk((s) => s.open)
  const status = useAgentStatus(agent.id)
  // What it's doing, while it's at work. Waiting on an answer isn't said here: Needs you, right above, says
  // it once and takes you there, and its face shows it.
  const busy = Boolean(status.activity && status.state !== 'idle' && status.state !== 'done' && status.state !== 'waiting')
  // Out of reach, it says so here for as long as it lasts: the island only says it once (state/reach.ts).
  const away = useAwayOn(hermesOf(agent.id))
  const asleep = away === 'offline' ? 'Asleep while you’re offline' : away ? 'Out of reach right now' : undefined
  const line = asleep ?? (busy ? status.activity! : agent.role || (agent.isDefault ? 'Your main agent' : 'Your agent'))
  return (
    <div
      className={cn(
        'group/card relative mb-5.5 flex items-center gap-3.5 overflow-hidden rounded-xl bg-fill-1 py-3 pr-3.5 pl-3 select-none',
        // Pressing the card (not Call) presses all of it, as `pressable` would.
        'transition-[scale,background-color] duration-[420ms] ease-[var(--ease-spring-soft)]',
        'has-[a:active]:scale-[0.98] has-[a:active]:duration-[90ms] has-[a:active]:ease-[var(--ease-out)]',
        '[@media(hover:hover)]:has-[a:hover]:bg-fill-2 has-[a:focus-visible]:outline-2 has-[a:focus-visible]:outline-offset-2 has-[a:focus-visible]:outline-accent',
      )}
    >
      {/* Its colour, softly, from behind its face. */}
      <span
        aria-hidden
        className="pointer-events-none absolute top-1/2 -left-12 size-44 -translate-y-1/2 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]"
      />
      <Link
        href={`/agent/${agent.id}`}
        aria-label={`${agent.name}, agent details`}
        className="flex min-w-0 flex-1 items-center gap-3.5 outline-none after:absolute after:inset-0 after:content-['']"
      >
        <span className="relative flex-none">
          <Orb hue={agent.hue} size={52} state={status.state} seed={agent.id} />
        </span>
        <span className="relative min-w-0 flex-1">
          <span className="flex items-center gap-0.5">
            <span className="min-w-0 truncate text-body leading-5.5 font-semibold tracking-[-0.015em]">{agent.name}</span>
            <ChevronRight
              size={14}
              strokeWidth={2.4}
              aria-hidden
              className="mt-px flex-none text-ink-3 transition-transform duration-200 ease-[var(--ease-out)] [@media(hover:hover)]:group-has-[a:hover]/card:translate-x-0.5"
            />
          </span>
          <span className="relative block h-5.25 overflow-hidden">
            <AnimatePresence mode="popLayout" initial={false}>
              <motion.span
                key={asleep ? `away:${line}` : busy ? `busy:${line}` : 'idle'}
                initial={{ opacity: 0, y: 8 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -8 }}
                transition={{ duration: 0.26, ease }}
                className={cn(
                  'block truncate text-subhead leading-5.25',
                  busy && !asleep ? 'text-shimmer' : 'text-ink-2',
                )}
              >
                {line}
              </motion.span>
            </AnimatePresence>
          </span>
        </span>
      </Link>
      {/* Not while it's out of reach (there'd be nobody to pick up), nor during a call: one at a time. */}
      {!away && !calling && (
        <GlassButton
          tone="tint"
          size="sm"
          label={`Call ${agent.name}`}
          className="relative"
          onClick={() => navigate(`/chat/${agent.id}/new?call=1`)}
        >
          <Phone size={18} strokeWidth={2} aria-hidden />
        </GlassButton>
      )}
    </div>
  )
}
