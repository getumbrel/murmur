import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check } from 'lucide-react'
import { Button } from '@/ui/button'
import { Buddy } from '@/ui/buddy'
import { cn } from '@/lib/cn'
import { useIsWide, useMedia } from '@/lib/use-media'
import { useNow } from '@/lib/use-now'
import type { Agent } from '@/state/agents'
import {
  cancelLink,
  chatLink,
  disconnectWhatsApp,
  linkActive,
  phoneLabel,
  startLink,
  useLinks,
  useWhatsApp,
  useWhatsAppMode,
  whatsappKey,
  type Link,
  type LinkPhase,
  type WhatsAppMode,
} from '@/state/whatsapp'
import { QrCode } from '@/features/telegram/qr-code'
import { People } from '@/features/access/people'
import {
  Checking,
  CodeCard,
  CodeHeading,
  Connected,
  Face,
  Failed,
  Finish,
  FinishFace,
  Heading,
  Listening,
  named,
  OpenApp,
  StartButton,
  Steps,
  Views,
} from '@/features/messaging/parts'
import { atRest } from '@/features/messaging/standing'
import { PersonIcon, PhoneIcon } from '@/ui/icons'
import { haptic } from '@/lib/haptics'

type Props = { agent: Agent; onClose: () => void }

const ease = [0.16, 1, 0.3, 1] as const

/** Link, check on, or turn off texting an agent on WhatsApp: its page in Messaging. */
export function WhatsAppView({ agent, onClose }: Props) {
  const status = useWhatsApp(agent.id)
  const link = useLinks((s) => s.byAgent[agent.id])
  const { mode, asking } = useWhatsAppMode(agent.id, link ? undefined : status.data)

  const view: View = link
    ? link.phase === 'done' || link.phase === 'saving'
      ? 'finish'
      : link.phase === 'failed'
        ? 'error'
        : 'linking'
    : asking
      ? 'checking'
      : atRest(status.data)

  const { account } = status.data ?? {}
  const who = phoneLabel(account?.phone) ?? account?.name

  return (
    <Views view={view}>
      {view === 'checking' && <Checking agent={agent} on="whatsapp" status={status} />}
      {view === 'intro' && <Intro agent={agent} />}
      {view === 'linking' && link && <Linking agent={agent} link={link} />}
      {view === 'finish' && link && <Finishing agent={agent} link={link} onClose={onClose} />}
      {view === 'error' && link && (
        <Failed
          agent={agent}
          title="WhatsApp didn’t link"
          message={link.message}
          onAgain={() => startLink(agent.id, link.mode)}
          onBack={() => cancelLink(agent.id)}
        />
      )}
      {view === 'connected' && status.data && (
        <Connected
          agent={agent}
          on="whatsapp"
          status={status.data}
          connected={who ? `Connected · ${who}` : 'Connected'}
          open={account?.phone && <OpenChat phone={account.phone} />}
          note={
            mode === 'bot'
              ? `${agent.name} answers its own number. Your WhatsApp chats show up here too.`
              : mode && `${agent.name} answers in your Message yourself chat. Only you can reach it there.`
          }
          people={mode !== 'self-chat' && <People agent={agent} platform="whatsapp" className="mt-8" />}
          goodbye={`${agent.name} will stop answering there. To unlink it fully, remove it under Linked devices in WhatsApp.`}
          queryKey={whatsappKey(agent.id)}
          disconnect={() => disconnectWhatsApp(agent.id)}
        />
      )}
    </Views>
  )
}

/**
 * Nobody can scan a code nobody's looking at: leaving WhatsApp's page (back
 * to Messaging, or closing it) stops it (Hermes stops its bridge). A link
 * being saved finishes regardless; a finished or failed one is tidied away
 * once the page is gone.
 */
export function useWhatsAppTidy(agentId: string, showing: boolean) {
  const phase = useLinks((s) => s.byAgent[agentId]?.phase)
  const shown = useRef<LinkPhase | undefined>(undefined)
  if (showing) shown.current = phase
  useEffect(() => {
    if (showing || !phase || phase === 'saving') return
    if (linkActive(phase)) return cancelLink(agentId)
    if (shown.current !== phase) return
    const t = setTimeout(() => cancelLink(agentId), 400)
    return () => clearTimeout(t)
  }, [showing, phase, agentId])
}

type View = 'checking' | 'intro' | 'linking' | 'finish' | 'error' | 'connected'

/** Your own number opens your "Message yourself" chat; the agent's opens a chat with it. */
function OpenChat({ phone }: { phone: string }) {
  return (
    <OpenApp href={chatLink(phone)} className="bg-[#25c152] text-white">
      Open WhatsApp
    </OpenApp>
  )
}

// ── Not set up ──────────────────────────────────────────────────────────────

const MODES: { mode: WhatsAppMode; icon: ReactNode; title: string; body: (name: string) => string }[] = [
  {
    mode: 'self-chat',
    icon: <PersonIcon size={21} />,
    title: 'Your WhatsApp',
    body: (name) => `Talk to ${name} in Message yourself. Only you can.`,
  },
  {
    mode: 'bot',
    icon: <PhoneIcon size={21} />,
    title: 'A spare number',
    body: (name) => `${name} gets its own number. You approve who can text it.`,
  },
]

function Intro({ agent }: { agent: Agent }) {
  const [mode, setMode] = useState<WhatsAppMode>('self-chat')
  return (
    <div className="pt-4">
      <Face agent={agent} on="whatsapp" />
      <Heading title={`Text ${agent.name} on WhatsApp`}>Right where you already chat, with the same memory.</Heading>
      <div
        role="radiogroup"
        aria-label="Which WhatsApp"
        className="list-group mt-7 overflow-hidden rounded-xl bg-fill-1"
      >
        {MODES.map((m, i) => {
          const on = mode === m.mode
          return (
            <motion.button
              key={m.mode}
              type="button"
              role="radio"
              aria-checked={on}
              data-has-icon=""
              onClick={() => {
                if (!on) haptic('select')
                setMode(m.mode)
              }}
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.38, ease, delay: 0.08 + i * 0.05 }}
              className="flex w-full items-center gap-3.5 px-4 py-3 text-left transition-colors select-none hover:bg-fill-1 active:bg-fill-2"
            >
              <span
                className={cn(
                  'flex size-9 flex-none items-center justify-center rounded-full transition-colors duration-200',
                  on ? 'bg-accent text-accent-ink' : 'bg-accent-soft text-accent',
                )}
              >
                {m.icon}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-subhead font-medium text-ink">{m.title}</span>
                <span className="block text-footnote text-pretty text-ink-2">{m.body(agent.name)}</span>
              </span>
              <span
                aria-hidden
                className={cn(
                  'flex size-5.5 flex-none items-center justify-center rounded-full transition-[background-color,box-shadow] duration-200',
                  on ? 'bg-accent text-accent-ink' : 'shadow-[inset_0_0_0_1.5px_var(--line-strong)]',
                )}
              >
                <motion.span
                  initial={false}
                  animate={{ scale: on ? 1 : 0.4, opacity: on ? 1 : 0 }}
                  transition={{ type: 'spring', duration: 0.3, bounce: 0.3 }}
                  className="flex"
                >
                  <Check size={13} strokeWidth={3} />
                </motion.span>
              </span>
            </motion.button>
          )
        })}
      </div>
      <div className="mt-7">
        <StartButton label="Show QR code" onStart={() => startLink(agent.id, mode)} />
        <p className="mx-auto mt-3 max-w-80 text-center text-footnote text-balance text-ink-3">
          WhatsApp doesn’t officially support assistants like this, so a spare number is the safest bet.
        </p>
      </div>
    </div>
  )
}

// ── Showing the code ────────────────────────────────────────────────────────

function Linking({ agent, link }: { agent: Agent; link: Link }) {
  const wide = useIsWide()
  const touch = useMedia('(pointer: coarse)')
  const phone = touch && !wide
  const size = phone ? 224 : 256
  const now = useNow(link.phase === 'waiting')
  const left = (link.expiresAt ?? Infinity) - now
  const expired = link.phase === 'expired' || left <= 0
  const ready = link.phase === 'waiting' && link.qr
  // The first link downloads WhatsApp's bridge, which takes a minute: say so only once it's slow.
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (ready || expired) return setSlow(false)
    const t = setTimeout(() => setSlow(true), 6_000)
    return () => clearTimeout(t)
  }, [ready, expired])

  const steps: [string, ReactNode][] = [
    ['open', <>In WhatsApp, open {named('Settings')}.</>],
    [
      'link',
      <>
        Tap {named('Linked devices')}, then {named('Link a device')}.
      </>,
    ],
    ['scan', 'Point the camera at this code.'],
  ]

  return (
    <div className="pt-2">
      <CodeHeading title="Scan with WhatsApp" expired={expired}>
        {link.mode === 'bot' ? `Use the phone with ${agent.name}’s number.` : `It links ${agent.name} to your WhatsApp.`}
      </CodeHeading>

      <CodeCard expired={expired} onNew={() => startLink(agent.id, link.mode)}>
        <AnimatePresence mode="popLayout" initial={false}>
          {ready ? (
            <QrCode key="qr" value={link.qr!} size={size} agent={agent} buddy={phone ? 30 : 34} expired={expired} />
          ) : (
            <motion.div
              key="getting-ready"
              exit={{ opacity: 0, transition: { duration: 0.2 } }}
              className="relative flex flex-col items-center justify-center overflow-hidden rounded-[18px] bg-fill-1"
              style={{ width: size, height: size }}
            >
              {/* The ghost of a code, fading out from the middle, where the buddy works on the real one. */}
              <span aria-hidden className="absolute inset-0" style={ghost} />
              <Buddy hue={agent.hue} size={52} seed={agent.id} state={expired ? 'idle' : 'working'} />
              {!expired && (
                <span className="relative mt-3 text-footnote text-ink-2" aria-live="polite">
                  <span className="text-shimmer">Getting a code</span>
                </span>
              )}
            </motion.div>
          )}
        </AnimatePresence>
      </CodeCard>

      <AnimatePresence initial={false}>
        {slow && !ready && !expired && (
          <motion.p
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 'auto' }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ type: 'spring', duration: 0.35, bounce: 0 }}
            className="overflow-hidden text-center text-footnote text-ink-3"
          >
            <span className="block pt-3">The first time takes a minute.</span>
          </motion.p>
        )}
      </AnimatePresence>

      {!expired && <Steps steps={steps} className="mt-6" />}

      {/* A phone can't scan its own screen: your own WhatsApp needs another one showing the code. */}
      {phone && link.mode === 'self-chat' && !expired && (
        <p className="mx-auto mt-4 max-w-80 rounded-xl bg-fill-1 px-3.5 py-2.5 text-center text-footnote text-balance text-ink-2">
          On this phone? Open Murmur on a computer and scan from there.
        </p>
      )}

      {!expired && ready && <Listening to="whatsapp" expiresIn={left} late pulse="bg-[#25c152]" />}

      <div className={cn('flex justify-center text-footnote', ready ? 'mt-0.5' : 'mt-5')}>
        <button
          type="button"
          onClick={() => cancelLink(agent.id)}
          className="pressable h-11 rounded-full px-3 text-ink-2 hover:text-ink"
        >
          Cancel
        </button>
      </div>
    </div>
  )
}

const ghost: CSSProperties = {
  backgroundImage: 'radial-gradient(var(--line-strong) 1.4px, transparent 1.8px)',
  backgroundSize: '9px 9px',
  maskImage: 'radial-gradient(circle at 50% 50%, transparent 28%, #000 75%)',
  WebkitMaskImage: 'radial-gradient(circle at 50% 50%, transparent 28%, #000 75%)',
}

// ── Linked ──────────────────────────────────────────────────────────────────

function Finishing({ agent, link, onClose }: { agent: Agent; link: Link; onClose: () => void }) {
  const done = link.phase === 'done'
  const number = phoneLabel(link.account?.phone)
  return (
    <Finish
      phase={done ? 'done' : 'saving'}
      className="pt-8"
      top={<FinishFace agent={agent} on="whatsapp" done={done} ring="border-[#25c152]/60" />}
      heading={
        done ? (
          <Heading title={`${agent.name} is on WhatsApp`}>
            {link.mode === 'bot' ? (
              <>Text {number ? named(number) : 'its number'} to talk to it. You’ll approve new people here.</>
            ) : (
              'Say hi in your Message yourself chat.'
            )}
          </Heading>
        ) : (
          <Heading title={<span className="text-shimmer">Linking {agent.name}</span>}>
            {link.account?.name ? `Linked to ${link.account.name}. Just a moment.` : 'This takes a few seconds.'}
          </Heading>
        )
      }
    >
      {(link.account?.phone || !done) && <OpenChat phone={link.account?.phone ?? ''} />}
      <Button variant="secondary" size="lg" onClick={onClose}>
        Done
      </Button>
    </Finish>
  )
}
