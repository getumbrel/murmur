// Where an agent's own voice runs: the machine its Hermes is on, as Murmur can
// tell it (voice-setup.ts's localPlace words it).

import { hermesOf } from '@/hermes/instance'
import { useConnectionOn } from '@/state/connection'
import { useHermesOnUmbrel } from '@/state/umbrel-mcp'
import { isBuiltinHermes } from '@/features/connection/describe'
import { useHermesOnThisUmbrel } from '@/features/connection/hermes-connection-form'
import { localPlace } from './voice-setup'

/** "your Umbrel", "this computer", or the name of the machine the agent's Hermes runs on. */
export function useLocalPlace(agentId: string | undefined) {
  const hermes = agentId ? hermesOf(agentId) : undefined
  const connection = useConnectionOn(hermes)
  const asked = useHermesOnUmbrel(hermes).data
  // Till its own Hermes has said, the one that comes with Murmur is where Murmur is.
  const here = useHermesOnThisUmbrel(connection)
  return localPlace({
    umbrel: asked ?? (here || undefined),
    builtin: isBuiltinHermes(connection),
    url: connection?.url,
    page: typeof location === 'undefined' ? undefined : location.hostname,
  })
}
