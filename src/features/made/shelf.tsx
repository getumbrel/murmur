import { useRef } from 'react'
import { Link } from 'wouter'
import { cn } from '@/lib/cn'
import type { Agent } from '@/state/agents'
import { useMade } from '@/state/made'
import { Tile, keyOf } from './tile'
import { useThingViewer } from './viewer'

// On an agent's page: the newest few things it made you, one row of them, and
// See all for the rest. Not there at all until it's made something.

/** A row: three on a phone, four wider. */
const ROW = 4

export function MadeShelf({ agent }: { agent: Agent }) {
  const made = useMade(agent.id)
  const things = made.data?.things ?? []
  const root = useRef<HTMLElement>(null)
  const viewer = useThingViewer(things, root)
  if (!things.length) return null

  return (
    <section ref={root} aria-labelledby="agent-made" className="animate-fade">
      <h2
        id="agent-made"
        className="mb-2 flex items-baseline justify-between px-4 text-footnote font-medium text-ink-2"
      >
        Made by {agent.name}
        {things.length > ROW - 1 && (
          <Link
            href={`/made/${encodeURIComponent(agent.id)}`}
            className={cn(
              'pressable -my-2 -mr-2 rounded-full px-2 py-2 font-normal text-accent hover:bg-fill-1',
              // Four fit a wide row: See all is for a fifth.
              things.length <= ROW && 'sm:hidden',
            )}
          >
            See all
          </Link>
        )}
      </h2>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {things.slice(0, ROW).map((thing, i) => (
          <li key={keyOf(thing)} className={cn('min-w-0', i === ROW - 1 && 'max-sm:hidden')}>
            <Tile thing={thing} onOpen={viewer.show} />
          </li>
        ))}
      </ul>
      {viewer.view}
    </section>
  )
}
