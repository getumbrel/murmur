import { useMemo, useRef, type CSSProperties } from 'react'
import { useLocation } from 'wouter'
import { MotionConfig } from 'motion/react'
import { Button } from '@/ui/button'
import { Skeleton } from '@/ui/skeleton'
import { useUpFrom } from '@/lib/transitions'
import { useAgentGone, useAgents } from '@/state/agents'
import { useMade } from '@/state/made'
import { NotFound } from '@/features/chat-screen/not-found'
import { PageBar } from '@/features/agent-page/page-bar'
import { usePageScroll } from '@/features/agent-page/scroll'
import { Tile, keyOf } from '@/features/made/tile'
import { byMonth, tally } from '@/features/made/shape'
import { useThingViewer } from '@/features/made/viewer'

// Everything an agent has made you, newest first, by the month it was made:
// what See all opens from the shelf on its page.

export function MadeScreen({ agentId }: { agentId: string }) {
  const agents = useAgents()
  const agent = agents.data?.find((a) => a.id === agentId)
  const gone = useAgentGone(agentId)
  const [location, navigate] = useLocation()
  const up = useUpFrom(location)
  const made = useMade(agentId)
  const things = useMemo(() => made.data?.things ?? [], [made.data])
  const months = useMemo(() => byMonth(things), [things])
  const root = useRef<HTMLDivElement>(null)
  const viewer = useThingViewer(things, root)
  const { page, title, scrolled, under, onScroll } = usePageScroll<HTMLHeadingElement>(`made:${agentId}`)

  if (gone)
    return (
      <div className="grid h-dvh place-items-center bg-bg safe-x">
        <NotFound
          title="This agent isn’t here anymore"
          body="It may have been deleted. Pick another agent to keep chatting."
          action="All agents"
          onAction={() => navigate('/agents', { replace: true })}
        />
      </div>
    )
  if (!agent) return <div className="h-dvh bg-bg" />

  const heading = `Made by ${agent.name}`
  // Still being read for the first time, with nothing found yet: it's on its way, not nothing.
  const waiting = made.isPending || (made.data?.reading && !things.length)

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={page}
        onScroll={onScroll}
        className="hue-scope relative h-dvh overflow-y-auto overscroll-contain bg-bg safe-x"
        style={{ '--hue': agent.hue } as CSSProperties}
      >
        {/* Its agent's page is beneath it on every screen, sidebar or not. */}
        <PageBar title={heading} scrolled={scrolled} under={under} back={{ href: up, label: agent.name }} />

        <div ref={root} className="mx-auto w-full max-w-[40rem] px-5 pt-1 pb-[max(40px,env(safe-area-inset-bottom))]">
          <h1
            ref={title}
            className="text-large font-semibold tracking-[-0.025em] text-balance [overflow-wrap:anywhere]"
          >
            {heading}
          </h1>
          {things.length > 0 && <p className="mt-0.5 animate-fade text-subhead text-ink-2">{tally(things)}</p>}

          {waiting ? (
            <div role="status" className="mt-7">
              <span className="sr-only">Looking through {agent.name}’s chats</span>
              <Skeleton className="mb-3 h-4 w-24 rounded-full" />
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
                {Array.from({ length: 6 }, (_, i) => (
                  <Skeleton key={i} className="aspect-square rounded-[14px]" />
                ))}
              </div>
            </div>
          ) : made.isError && !things.length ? (
            <div className="flex animate-fade flex-col items-center px-6 pt-16 text-center">
              <p className="max-w-72 text-balance text-subhead text-ink-2">
                Can’t look through {agent.name}’s chats right now. Check that Hermes is running, then try again.
              </p>
              <Button variant="secondary" size="sm" className="mt-4" onClick={() => void made.refetch()}>
                Try again
              </Button>
            </div>
          ) : !things.length ? (
            <div className="flex animate-rise flex-col items-center px-8 pt-20 text-center">
              <p className="text-body font-semibold tracking-[-0.015em]">Nothing yet</p>
              <p className="mt-1 max-w-72 text-balance text-subhead text-ink-2">
                Pictures, pages and files {agent.name} makes for you will be here.
              </p>
            </div>
          ) : (
            months.map((month) => (
              <section key={month.key} aria-labelledby={`made-${month.key}`} className="mt-7 animate-fade">
                <h2 id={`made-${month.key}`} className="mb-2.5 text-title font-semibold tracking-[-0.02em]">
                  {month.name}
                </h2>
                <ul className="grid grid-cols-3 gap-x-2 gap-y-3.5 sm:grid-cols-4">
                  {month.things.map((thing) => (
                    <li key={keyOf(thing)} className="min-w-0">
                      <Tile thing={thing} onOpen={viewer.show} />
                    </li>
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
        {viewer.view}
      </div>
    </MotionConfig>
  )
}
