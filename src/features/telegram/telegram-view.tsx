import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { cn } from '@/lib/cn'
import { useIsWide, useMedia } from '@/lib/use-media'
import { useNow } from '@/lib/use-now'
import type { Agent } from '@/state/agents'
import {
  botLink,
  cancelPairing,
  disconnectTelegram,
  pairingActive,
  startPairing,
  telegramKey,
  usePairing,
  useTelegram,
  type Pairing,
  type PairingPhase,
} from '@/state/telegram'
import { People } from '@/features/access/people'
import {
  CodeCard,
  CodeHeading,
  Connected,
  Face,
  Failed,
  Finish,
  FinishFace,
  Heading,
  Listening,
  Loading,
  named,
  OpenApp,
  Points,
  StartButton,
  Steps,
  Views,
} from '@/features/messaging/parts'
import { Button } from '@/ui/button'
import { BotIcon, ChatIcon, LockIcon } from '@/ui/icons'
import { QrCode } from './qr-code'
import { TelegramGlyph } from './telegram-glyph'

type Props = { agent: Agent; onClose: () => void }

/** Set up, check on, or turn off texting an agent from Telegram: its page in Messaging. */
export function TelegramView({ agent, onClose }: Props) {
  const status = useTelegram(agent.id)
  const pairing = usePairing(agent.id)

  const view: View = pairing
    ? pairing.phase === 'connected'
      ? 'done'
      : pairing.phase === 'failed'
        ? 'error'
        : pairing.phase === 'applying'
          ? 'saving'
          : 'pairing'
    : status.data && status.data.state !== 'off'
      ? 'connected'
      : status.isPending
        ? 'loading'
        : 'intro'

  return (
    // Saving and done are one view, so the Buddy carries straight on into its smile.
    <Views view={view === 'done' ? 'saving' : view}>
      {view === 'loading' && <Loading agent={agent} />}
      {view === 'intro' && <Intro agent={agent} />}
      {view === 'pairing' && pairing && <Waiting agent={agent} pairing={pairing} />}
      {(view === 'saving' || view === 'done') && (
        <Finishing agent={agent} done={view === 'done'} username={pairing?.username} onClose={onClose} />
      )}
      {view === 'error' && pairing && (
        <Failed
          agent={agent}
          title="Telegram didn’t connect"
          message={pairing.message}
          again="Set up again"
          onAgain={() => startPairing(agent.id, agent.name)}
          onBack={() => cancelPairing(agent.id)}
        />
      )}
      {view === 'connected' && status.data && (
        <Connected
          agent={agent}
          on="telegram"
          status={status.data}
          connected={status.data.username ? `Connected as @${status.data.username}` : 'Connected'}
          open={status.data.username && <OpenBot username={status.data.username} />}
          note={`Only you can message ${agent.name} there. Your Telegram chats show up here too.`}
          people={<People agent={agent} platform="telegram" className="mt-8" />}
          goodbye={`${agent.name} will stop answering there. You can set it up again any time.`}
          queryKey={telegramKey(agent.id)}
          disconnect={() => disconnectTelegram(agent.id)}
        />
      )}
    </Views>
  )
}

/**
 * Leaving Telegram's page (back to Messaging, or closing it) on a finished
 * or failed pairing the person saw tidies it away (on every device); a code
 * still waiting keeps going on Murmur's server, so they can come back. One
 * that ended while the page was away stays, so the agent's page can say how
 * it went.
 */
export function useTelegramTidy(agentId: string, showing: boolean) {
  const phase = usePairing(agentId)?.phase
  const shown = useRef<PairingPhase | undefined>(undefined)
  if (showing) shown.current = phase
  useEffect(() => {
    if (showing || !phase || pairingActive(phase) || shown.current !== phase) return
    const t = setTimeout(() => {
      shown.current = undefined
      cancelPairing(agentId)
    }, 400)
    return () => clearTimeout(t)
  }, [showing, phase, agentId])
}

type View = 'loading' | 'intro' | 'pairing' | 'saving' | 'done' | 'error' | 'connected'

// ── Not set up ──────────────────────────────────────────────────────────────

function Intro({ agent }: { agent: Agent }) {
  const points: [ReactNode, string, string][] = [
    [
      <BotIcon key="s" size={21} />,
      'Its own Telegram bot',
      `Made for ${agent.name} in a few taps.`,
    ],
    [<LockIcon key="l" size={21} />, 'Just for you', 'Only your Telegram account can message it.'],
    [
      <ChatIcon key="m" size={21} />,
      `The same ${agent.name}`,
      'Same memory, and your chats show up here.',
    ],
  ]
  return (
    <div className="pt-4">
      <Face agent={agent} on="telegram" />
      <Heading title={`Text ${agent.name} from Telegram`}>
        Message {agent.name} from anywhere, right where you already chat.
      </Heading>
      <Points points={points} />
      <div className="mt-8">
        <StartButton label="Set up Telegram" onStart={() => startPairing(agent.id, agent.name)} />
        <p className="mt-3 text-center text-footnote text-ink-3">You’ll need Telegram on your phone.</p>
      </div>
    </div>
  )
}

// ── Waiting for Telegram ────────────────────────────────────────────────────

function Waiting({ agent, pairing }: { agent: Agent; pairing: Pairing }) {
  const wide = useIsWide()
  const touch = useMedia('(pointer: coarse)')
  // On a phone you can't scan your own screen: lead with the button.
  const phone = touch && !wide
  const size = phone ? 196 : 212
  const [showCode, setShowCode] = useState(!phone)
  const now = useNow(pairing.phase === 'waiting')
  const left = (pairing.expiresAt ?? 0) - now
  const expired = pairing.phase === 'expired' || (pairing.phase === 'waiting' && left <= 0)
  const starting = pairing.phase === 'starting'

  const steps: [string, ReactNode][] = phone
    ? [
        ['open', <>Tap {named('Open Telegram')} below.</>],
        ['start', <>Tap {named('Start')}, then follow the steps.</>],
        ['back', 'Come back here. That’s it.'],
      ]
    : [
        ['scan', 'Scan the code with your phone’s camera.'],
        ['start', <>In Telegram, tap {named('Start')} and follow the steps.</>],
        ['back', `${agent.name} will appear here when it’s done.`],
      ]

  return (
    <div className="pt-2">
      <CodeHeading title={phone ? 'Finish in Telegram' : 'Scan to connect'} expired={expired}>
        Telegram will make a bot just for {agent.name}.
      </CodeHeading>

      <AnimatePresence initial={false}>
        {showCode && (
          <motion.div
            key="code"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ type: 'spring', duration: 0.35, bounce: 0 }}
            className="-mx-5 overflow-hidden px-5 pb-4"
          >
            <CodeCard expired={expired} onNew={() => startPairing(agent.id, agent.name)}>
              {pairing.qr ? (
                <QrCode value={pairing.qr} size={size} agent={agent} buddy={phone ? 30 : 34} expired={expired} />
              ) : (
                <div className="animate-pulse rounded-[18px] bg-fill-2" style={{ width: size, height: size }} />
              )}
            </CodeCard>
          </motion.div>
        )}
      </AnimatePresence>

      {!expired && <Steps steps={steps} className={showCode ? 'mt-2' : 'mt-6'} />}

      <div className="mt-6 space-y-2">
        {expired ? (
          !showCode && <StartButton label="Get a new code" onStart={() => startPairing(agent.id, agent.name)} />
        ) : (
          <a
            href={pairing.link}
            target="_blank"
            rel="noreferrer"
            aria-disabled={starting || !pairing.link}
            className={cn(
              'pressable flex h-13 w-full items-center justify-center gap-2 rounded-full text-body font-medium',
              phone ? 'bg-[#229ed9] text-white' : 'bg-fill-2 text-ink hover:bg-fill-3',
              (starting || !pairing.link) && 'pointer-events-none opacity-40',
            )}
          >
            {phone && <TelegramGlyph size={20} className="!rounded-full bg-white/20 [&_circle]:fill-transparent" />}
            {phone ? 'Open Telegram' : 'Open Telegram on this computer'}
          </a>
        )}
      </div>

      {!expired && <Listening to="telegram" expiresIn={starting ? undefined : left} />}

      <div className="mt-0.5 flex items-center justify-center gap-1 text-footnote">
        {phone && !expired && (
          <>
            <button
              type="button"
              onClick={() => setShowCode((v) => !v)}
              className="pressable h-11 rounded-full px-3 text-ink-2 hover:text-ink"
            >
              {showCode ? 'Hide code' : 'Use another phone'}
            </button>
            <span className="text-ink-3" aria-hidden>
              ·
            </span>
          </>
        )}
        <button
          type="button"
          onClick={() => cancelPairing(agent.id)}
          className="pressable h-11 rounded-full px-3 text-ink-2 hover:text-ink"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

// ── Connected ───────────────────────────────────────────────────────────────

function Finishing({ agent, done, username, onClose }: { agent: Agent; done: boolean; username?: string; onClose: () => void }) {
  return (
    <Finish
      phase={done ? 'done' : 'saving'}
      className="pt-8"
      top={<FinishFace agent={agent} on="telegram" done={done} ring="border-[#2aabee]/60" />}
      heading={
        done ? (
          <Heading title={`${agent.name} is on Telegram`}>
            {username ? <>Find it at {named(`@${username}`)}. Only you can message it.</> : 'Say hi. Only you can message it.'}
          </Heading>
        ) : (
          <Heading title={<span className="text-shimmer">Connecting {agent.name} to Telegram</span>}>
            This takes a few seconds.
          </Heading>
        )
      }
    >
      {(username || !done) && <OpenBot username={username ?? ''} />}
      <Button variant="secondary" size="lg" onClick={onClose}>
        Done
      </Button>
    </Finish>
  )
}

function OpenBot({ username }: { username: string }) {
  return <OpenApp href={botLink(username)}>Open in Telegram</OpenApp>
}
