// Whom this device hears from, of the agents there are (Settings,
// Notifications). Murmur's server keeps what it sends here to them, and what
// comes up by itself in Murmur is kept to them too: a toast in another chat,
// the count on the tab or the dock. The lists say what's new with everyone,
// since that's where you look.

import { useMemo } from 'react'
import { useAgents, type Agent } from '@/state/agents'
import { useNotifications } from './notifications'

export function heardOf<A extends Pick<Agent, 'id'>>(agents: readonly A[], muted: Readonly<Record<string, boolean>>) {
  const heard = agents.filter((a) => !muted[a.id])
  const oneOf = (some: readonly A[], ids: readonly string[]) => some.some((a) => ids.includes(a.id))
  return {
    heard,
    everyone: heard.length === agents.length,
    /** Whether there's anything to choose: company, or one left out while there was. */
    choice: agents.length > 1 || heard.length < agents.length,
    /** An agent, or a group by its members: heard while any of yours in it is, as Murmur's server has it. */
    hears: (ids: readonly string[]) => oneOf(heard, ids) || !oneOf(agents, ids),
  }
}

const NONE: Agent[] = []

export function useHeard() {
  const agents = useAgents().data ?? NONE
  const muted = useNotifications((s) => s.muted)
  return useMemo(() => heardOf(agents, muted), [agents, muted])
}
