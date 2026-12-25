import { hermesOf, sameHermes } from '@/hermes/instance'
import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence } from 'motion/react'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowUpRight } from 'lucide-react'
import { Button } from '@/ui/button'
import { UmbrelIcon } from '@/ui/brand'
import { umbrelApp } from '@/lib/device'
import { PastSafariWarning } from '@/features/home/install-tip'
import type { Agent } from '@/state/agents'
import {
  connectUmbrel,
  findUmbrelKey,
  openUmbrelPage,
  UmbrelKeyError,
  useHermesOnUmbrel,
  useUmbrel,
} from '@/state/umbrel-mcp'
import { LinkCard } from './link-card'

// The moment someone pastes umbrelOS's "connect your agent" message into a
// chat. Sent as is, it would hand the key to the model provider and ask the
// agent to edit its own config (which Hermes won't let it do). So Murmur steps
// in before it goes: a card above the composer offers to connect every agent
// itself (Send does the same), draws the link from the Umbrel to the agent as
// each one joins, and leaves the friendly part of the ask ready to send.

/** What's left to say once it's connected: the umbrelOS message ends with this. */
const UMBREL_HELLO = 'Say hello to my Umbrel and tell me what you find.'

type Phase = 'connecting' | 'done' | 'refused' | 'unreachable'

/**
 * For a chat's composer: `above` draws the card, `beforeSend` takes over Send
 * while a key is in the text. `onConnected` gets to replace the text.
 */
export function useUmbrelKey({
  agent,
  agents,
  onConnected,
}: {
  agent: Agent | undefined
  agents: Agent[]
  onConnected: (next: string) => void
}) {
  const qc = useQueryClient()
  // The agent's own Hermes: the key goes to the agents that live there with it.
  const onUmbrel = useHermesOnUmbrel(agent && hermesOf(agent.id)).data === true
  const peers = agents.filter((a) => !agent || sameHermes(a.id, agent.id))
  const [phase, setPhase] = useState<Phase | null>(null)
  const [joined, setJoined] = useState(0)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const settle = useRef<ReturnType<typeof setTimeout>>(undefined)
  useEffect(() => () => clearTimeout(settle.current), [])

  const connect = useCallback(
    async (key: string) => {
      clearTimeout(settle.current)
      setPhase('connecting')
      setJoined(0)
      try {
        await connectUmbrel(
          key,
          peers.map((a) => a.id),
          () => setJoined((n) => n + 1),
        )
        setPhase('done')
        onConnected(UMBREL_HELLO)
        void qc.invalidateQueries({ queryKey: ['umbrel-mcp'] })
        // A beat to take it in, then out of the way.
        settle.current = setTimeout(() => setPhase(null), 2800)
      } catch (e) {
        setPhase(e instanceof UmbrelKeyError ? 'refused' : 'unreachable')
      }
    },
    [agents, onConnected, qc],
  )

  const beforeSend = useCallback(
    (text: string) => {
      const key = onUmbrel && findUmbrelKey(text)
      if (!key) return false
      if (phase !== 'connecting') void connect(key)
      return true
    },
    [onUmbrel, phase, connect],
  )

  const above = (text: string) => {
    const key = onUmbrel ? findUmbrelKey(text) : null
    const show = phase !== null || (!!key && key !== dismissed)
    return (
      <AnimatePresence>
        {show && agent && (
          <UmbrelKeyCard
            key="umbrel-key"
            agent={agent}
            count={peers.length}
            joined={joined}
            phase={phase}
            onConnect={() => key && void connect(key)}
            onDismiss={() => {
              setPhase(null)
              setDismissed(key)
            }}
          />
        )}
      </AnimatePresence>
    )
  }

  return { above, beforeSend }
}

function UmbrelKeyCard({
  agent,
  count,
  joined,
  phase,
  onConnect,
  onDismiss,
}: {
  agent: Agent
  count: number
  joined: number
  phase: Phase | null
  onConnect: () => void
  onDismiss: () => void
}) {
  const umbrel = useUmbrel(hermesOf(agent.id))
  const several = count > 1
  const [title, body] =
    phase === 'connecting'
      ? [several ? `Connecting ${Math.min(joined + 1, count)} of ${count}…` : 'Connecting…', 'Adding it to each agent']
      : phase === 'done'
        ? [`${agent.name} can use your Umbrel`, several ? 'And so can the rest of your agents.' : 'Ask away.']
        : phase === 'refused'
          ? ['umbrelOS didn’t accept that key', 'Make a new one in umbrelOS and paste it here.']
          : phase === 'unreachable'
            ? ['Couldn’t reach Hermes', 'Check that it’s running, then try again.']
            : [
                'Connect your Umbrel?',
                several
                  ? `Murmur adds it to ${count === 2 ? 'both' : `all ${count}`} agents, and the key stays out of the chat.`
                  : 'Murmur adds it itself, and the key stays out of the chat.',
              ]
  const trouble = phase === 'refused' || phase === 'unreachable'

  return (
    <LinkCard
      icon={<UmbrelIcon size={36} />}
      agent={agent}
      face={phase === 'connecting' ? 'thinking' : phase === 'done' ? 'done' : trouble ? 'error' : 'listening'}
      glances={phase === null}
      drawn={phase === 'done' ? 1 : phase === 'connecting' ? Math.max(0.08, joined / Math.max(count, 1)) : 0}
      step={phase ?? 'offer'}
      title={title}
      trouble={trouble}
      body={body}
      actions={
        phase === 'refused' ? (
          <Button size="sm" variant="secondary" onClick={() => openUmbrelPage(umbrel.settingsUrl)}>
            Open umbrelOS
            <ArrowUpRight size={14} strokeWidth={2.25} aria-hidden />
          </Button>
        ) : phase === 'unreachable' ? (
          <Button size="sm" variant="secondary" onClick={onConnect}>
            Try again
          </Button>
        ) : (
          phase === null && (
            <Button variant="accent" size="sm" onClick={onConnect}>
              Connect
            </Button>
          )
        )
      }
      note={phase === 'refused' && umbrelApp && <PastSafariWarning />}
      dismiss={phase === null || trouble ? { label: phase === null ? 'Not now' : 'Close', run: onDismiss } : undefined}
    />
  )
}
