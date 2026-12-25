import { useEffect } from 'react'
import { AnimatePresence } from 'motion/react'
import { Button } from '@/ui/button'
import type { Agent } from '@/state/agents'
import { openSignInTab } from '@/state/apps'
import { hostedAppFrom } from '@/state/hosted-apps-names'
import {
  clearChatConnect,
  finishChatConnect,
  openChatSignIn,
  skipChatConnect,
  useChatConnect,
  type ChatConnect,
  type ChatConnectTarget,
} from '@/state/hosted-apps-chat'
import { AppIcon } from '@/features/apps/app-icon'
import { appName } from '@/features/apps/marks'
import { inWords } from '@shared/words.ts'
import { LinkCard } from './link-card'

// An agent asking, mid-chat, to connect an app (Hermes's manage_connections,
// state/hosted-apps-chat.ts). Hermes holds the agent's turn until each app is
// connected or let go, so the card sits right above the composer: the app,
// the agent, the link between them, and one tap to sign in. Apps through Nous
// sign in in a new tab; one of Hermes's own is added from the Apps sheet.

const nameOf = (t: Pick<ChatConnectTarget, 'name' | 'kind'>) =>
  t.kind === 'connector' ? hostedAppFrom({ slug: t.name }).name : appName(t.name)
const iconOf = (t: Pick<ChatConnectTarget, 'name' | 'kind'>) => (t.kind === 'connector' ? hostedAppFrom({ slug: t.name }).icon : t.name)

/** The card for a chat's live id, when Hermes is waiting on one. */
export function ChatConnectCard({ runtimeId, agent }: { runtimeId: string | undefined; agent: Agent }) {
  const card = useChatConnect(runtimeId)
  const settled = !!card?.settled
  // Once Hermes has settled it, the card says how it went for a moment, then goes.
  useEffect(() => {
    if (!settled || !runtimeId) return
    const t = setTimeout(() => clearChatConnect(runtimeId), 2400)
    return () => clearTimeout(t)
  }, [settled, runtimeId])

  // Turned down, or done with the directory, there's nothing to say: it goes at once.
  const saying = card && (card.targets.length ? card.targets.some((t) => t.state !== 'skipped') : !card.settled)
  return <AnimatePresence>{saying && <Card key={card.opId} card={card} agent={agent} />}</AnimatePresence>
}

// Handed its card rather than reading it: while it leaves, the card is already gone from the chat.
function Card({ card, agent }: { card: ChatConnect; agent: Agent }) {
  const targets = card.targets.filter((t) => t.state !== 'skipped')
  const waiting = targets.filter((t) => t.state !== 'connected')
  const done = targets.length > 0 && waiting.length === 0
  const next = waiting[0]
  const viaNous = targets.some((t) => t.kind === 'connector')
  const broke = next && (next.state === 'failed' || next.state === 'expired')
  const directory = !targets.length

  const title = directory
    ? `Connect apps for ${agent.name}?`
    : done
      ? `${agent.name} can use ${inWords(targets.map(nameOf))}`
      : broke
        ? `${nameOf(next)} didn’t finish connecting`
        : `Connect ${inWords(waiting.map(nameOf))}?`
  const body = directory
    ? card.suggested?.length
      ? `It suggests ${inWords(card.suggested.map((s) => hostedAppFrom({ slug: s }).name))}. Add them from ${agent.name}’s Apps.`
      : `Add them from ${agent.name}’s Apps, then tap Done.`
    : done
      ? 'It’s carrying on.'
      : next.kind === 'mcp'
        ? `Add it from ${agent.name}’s Apps, and it carries on.`
        : viaNous
          ? `Through Nous Research. Sign in, and ${agent.name} carries on.`
          : `Sign in, and ${agent.name} carries on.`

  const connect = () => {
    if (!next || next.kind !== 'connector') return
    // Opened now, in the tap: a tab opened once Hermes answers would be blocked.
    const tab = openSignInTab(nameOf(next))
    void openChatSignIn(card.sessionId, next.name, tab)
  }

  const icon = next ?? targets[0]
  return (
    <LinkCard
      icon={<AppIcon name={icon ? iconOf(icon) : 'nous'} size={36} />}
      agent={agent}
      face={done ? 'done' : broke ? 'idle' : 'waiting'}
      drawn={done ? 1 : 0}
      step={title}
      title={title}
      body={body}
      actions={
        !done &&
        !card.settled && (
          <>
            {next?.kind === 'connector' && (
              <Button variant="accent" size="sm" onClick={connect}>
                {broke ? 'Try again' : `Connect ${nameOf(next)}`}
              </Button>
            )}
            {directory ? (
              <Button variant="accent" size="sm" onClick={() => void finishChatConnect(card.sessionId)}>
                Done
              </Button>
            ) : (
              <Button variant="ghost" size="sm" className="text-ink-2" onClick={() => void skipChatConnect(card.sessionId)}>
                Not now
              </Button>
            )}
          </>
        )
      }
    />
  )
}
