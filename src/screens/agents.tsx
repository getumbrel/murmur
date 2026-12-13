import { useEffect, useState } from 'react'
import { MotionConfig, motion, useReducedMotion } from 'motion/react'
import { Plus } from 'lucide-react'
import { GlassButton } from '@/ui/glass'
import { Skeleton } from '@/ui/skeleton'
import { useIsWide } from '@/lib/use-media'
import { useAgents, type Agent } from '@/state/agents'
import { useBusyAgents } from '@/state/status'
import { sectionOf, useSections } from '@/state/sections'
import { useAgentActions } from '@/features/home/actions'
import { useAgentPositions, agentAt } from '@/features/home/newest'
import { AgentCard, NewAgentCard } from '@/features/agent-page/agent-card'
import { PageBar } from '@/features/agent-page/page-bar'
import { usePageScroll } from '@/features/agent-page/scroll'
import { hermesDetail, hostOf } from '@/features/connection/describe'
import { chooseLivesOn } from '@/features/connection/lives-on'
import { useServers, type KnownHermes } from '@/state/connection'
import { hermesOf } from '@/hermes/instance'
import { cn } from '@/lib/cn'

// All agents: everyone you can talk to, as a gallery of cards, with a card
// for making another. The main agent leads; the rest follow by who you
// talked to last (one at work stays put until it replies, as in the roster).
// With sections, each is a shelf of its own under its name, in the roster's order.
// With several servers, each server is a shelf instead: its agents under its
// name and where it is, and a card for making another there.

const grid = 'grid grid-cols-2 gap-3 min-[600px]:grid-cols-3 md:grid-cols-[repeat(auto-fill,minmax(184px,1fr))] md:gap-4'

// Cards arrive once, a beat apart; never again on the way back.
let greeted = false

export function AgentsScreen() {
  const { data: agents, isPending } = useAgents()
  const busy = useBusyAgents()
  useAgentPositions(agents, busy)
  const wide = useIsWide()
  const actions = useAgentActions()
  const reduce = useReducedMotion()
  const { page, title, under, onScroll } = usePageScroll<HTMLHeadingElement>('agents')
  const [arrive] = useState(() => !greeted && !reduce)
  useEffect(() => {
    if (agents) greeted = true
  }, [agents])

  const sections = useSections()
  const at = (a: Agent) => agentAt(a, busy)
  const sorted = agents && [...agents].sort((a, b) => Number(b.isDefault) - Number(a.isDefault) || at(b) - at(a))
  const known = new Set(sections.map((s) => s.id))
  const shelf = (id?: string) => sorted?.filter((a) => (id ? sectionOf(a) === id : !known.has(sectionOf(a) ?? ''))) ?? []
  const shelves = sections.map((s) => ({ ...s, agents: shelf(s.id) })).filter((s) => s.agents.length)
  const servers = useServers()
  const several = servers.length > 1
  let n = 0
  const card = (key: string, agent?: Agent, server?: { id: string; name: string }) => (
    <motion.li
      key={key}
      className="grid"
      initial={arrive ? { opacity: 0, y: 10, scale: 0.97 } : false}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ type: 'spring', duration: 0.5, bounce: 0.18, delay: Math.min(n++, 8) * 0.04 }}
    >
      {agent ? (
        <AgentCard agent={agent} />
      ) : (
        <NewAgentCard
          on={server?.name}
          onClick={() => {
            // Made from a server's shelf, it lives there.
            if (server) chooseLivesOn(server.id)
            actions.newAgent()
          }}
        />
      )}
    </motion.li>
  )

  return (
    <MotionConfig reducedMotion="user">
      <div ref={page} onScroll={onScroll} className="h-dvh overflow-y-auto overscroll-contain bg-bg safe-x">
        <PageBar
          title="Agents"
          column={960}
          under={under}
          back={wide ? undefined : { href: '/', to: 'Murmur' }}
          trailing={
            wide ? undefined : (
              <GlassButton label="New agent" onClick={actions.newAgent}>
                <Plus size={20} strokeWidth={1.85} aria-hidden />
              </GlassButton>
            )
          }
        />
        <div className="mx-auto w-full max-w-[60rem] px-5 pb-[max(40px,env(safe-area-inset-bottom))] md:px-8">
          <div className="pt-2 pb-5 md:pt-6 md:pb-7">
            <h1 ref={title} className="text-large font-semibold tracking-[-0.025em]">
              Agents
            </h1>
            {/* Holds its line while the count loads, so the gallery never jumps. */}
            <p className="mt-0.5 min-h-[1.375rem] text-subhead text-ink-2">
              {sorted && (sorted.length === 1 ? 'One agent, ready when you are.' : `${sorted.length} agents, each with its own knack.`)}
            </p>
          </div>

          {several && sorted ? (
            servers.map((server, i) => (
              <section key={server.id} className={cn(i > 0 && 'mt-8 md:mt-10')} aria-label={server.name}>
                <h2 className="flex items-baseline gap-2 px-1 pb-3">
                  <span className="flex-none text-footnote font-semibold text-ink-2">{server.name}</span>
                  <span className="min-w-0 truncate text-footnote text-ink-3">
                    {server.status ? hermesDetail({ ...server, status: server.status } as KnownHermes) : hostOf(server.url)}
                  </span>
                </h2>
                <ul className={grid}>
                  {sorted.filter((a) => hermesOf(a.id) === server.id).map((a) => card(a.id, a))}
                  {card(`new:${server.id}`, undefined, server)}
                </ul>
              </section>
            ))
          ) : (
            <>
              <ul className={grid}>
                {isPending || !sorted
                  ? [0, 1, 2, 3].map((i) => (
                      <li key={i} className="flex flex-col items-center rounded-2xl bg-fill-1 px-3 pt-6 pb-4">
                        <Skeleton className="size-18 rounded-full" />
                        <Skeleton className="mt-4 h-3.5 w-20 rounded-full" />
                        <Skeleton className="mt-2.5 h-2.5 w-28 rounded-full opacity-60" />
                        <Skeleton className="mt-4 h-2 w-14 rounded-full opacity-50" />
                      </li>
                    ))
                  : [...shelf().map((a) => card(a.id, a)), card('new')]}
              </ul>
              {shelves.map((s) => (
                <section key={s.id} className="mt-8 md:mt-10">
                  <h2 className="px-1 pb-3 text-footnote font-semibold text-ink-2">{s.name}</h2>
                  <ul className={grid}>{s.agents.map((a) => card(a.id, a))}</ul>
                </section>
              ))}
            </>
          )}
        </div>
        {actions.sheets}
      </div>
    </MotionConfig>
  )
}
