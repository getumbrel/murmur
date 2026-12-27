import { useAgents } from '@/state/agents'
import { useServers, type HermesConnection } from '@/state/connection'
import type { Away } from '@/state/reach'
import { outOfReach } from './describe'

/**
 * What's out of reach, and what to do or know meanwhile, as a title and a
 * line under it. Hermes alone: what to check. The device offline, or Murmur's
 * server not answering (the phone has left home, say): nobody's to blame and
 * there's nothing to fix, so it says what's still here. Signed out: that alone,
 * as the button that does it is right there.
 */
export function awayWords(away: Away, agents = 0, hermes?: Partial<HermesConnection>) {
  const here = agents ? 'Recent chats are here as you last saw them.' : ''
  if (away === 'offline') return ['You’re offline', here || 'Murmur will be back when you are.'] as const
  if (away === 'signed-out') return ['You’ve been signed out', 'Sign in to carry on.'] as const
  if (away === 'murmur') {
    const who = agents > 1 ? 'your agents' : agents ? 'your agent' : 'Murmur'
    return [`Can’t reach ${who}`, `${here} Murmur keeps trying.`.trim()] as const
  }
  return outOfReach(hermes)
}

/** The words for what's away, knowing which Hermes this is and whether there's a roster to read meanwhile. */
export function useAwayWords(away: Away | undefined) {
  const [first] = useServers()
  const agents = useAgents().data?.length ?? 0
  return away ? awayWords(away, agents, first) : undefined
}
