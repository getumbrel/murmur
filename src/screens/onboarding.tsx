import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useState } from 'react'
import { useLocation } from 'wouter'
import { toast } from 'sonner'
import { Welcome } from '@/features/onboarding/welcome'
import { Done } from '@/features/onboarding/done'
import { clearArrived, readArrived } from '@/features/onboarding/arrival'
import { Arrived } from '@/features/onboarding/arrived'
import { atWelcome } from '@/features/onboarding/first-open'
import { FirstAgent } from '@/features/onboarding/first-agent'
import { ConnectFlow } from '@/features/settings/connect-flow'
import { AskHost } from '@/features/settings/ask'
import type { AgentDraft } from '@/features/agents/agent-editor'
import { markWelcomed, useReadiness, useWelcomed } from '@/state/readiness'
import { composeSoul, updateAgent, useAgentChats, useAgents, useInvalidateAgents, type Agent } from '@/state/agents'
import { useCheckReady } from '@/state/models'
import { Splash } from '@/ui/splash'

// First run: welcome → connect a model → shape the first agent → done.
// People who already use Hermes see the welcome once and go straight in.
// Having just chosen a Hermes that already has agents (the setup flow in
// front of the app, features/onboarding/setup-flow.tsx), they're greeted
// instead: "Your agents are here". So are they, in Murmur's own app, the first
// time it opens a Murmur already in use; and there, where the app's own page
// has just played the murmuration, the steps start past the welcome
// (features/onboarding/first-open.ts).
// These steps are for a Murmur with one Hermes. With more, the app is never
// held here: a Hermes with no model yet waits in Settings → Models.

type Step = 'welcome' | 'connect' | 'agent' | 'done' | 'here'

export function OnboardingScreen({ step: param }: { step?: string }) {
  const step: Step = param === 'connect' || param === 'agent' || param === 'done' || param === 'here' ? param : 'welcome'
  const [, navigate] = useLocation()
  const readiness = useReadiness()
  const welcomed = useWelcomed()
  const fresh = useIsFresh()
  const checkReady = useCheckReady()

  // Just chose a Hermes with agents in it: they're greeted once.
  const [arrived] = useState(readArrived)

  const ready = readiness === 'ready' || readiness === 'needs-welcome'
  // A brand-new Hermes shapes its first agent; one with agents already greets them.
  const afterReady = () => navigate(fresh ? '/welcome/agent' : arrived ? '/welcome/here' : '/', { replace: true })

  // Past the welcome, the steps are for a new Hermes (or one with no model yet).
  // Anywhere else they'd overwrite someone's main agent, so they lead home.
  const [cleared, setCleared] = useState(false)
  const handingOff = step === 'welcome' && welcomed
  const allowed =
    step === 'welcome' ||
    cleared ||
    (step === 'here' ? !!arrived : step === 'connect' ? readiness === 'needs-setup' || fresh : fresh)
  useEffect(() => {
    if (step === 'welcome' || cleared) return
    if (allowed) setCleared(true)
    else if (readiness !== 'loading' && fresh !== undefined) navigate('/', { replace: true })
  }, [step, cleared, allowed, readiness, fresh, navigate])

  // In Murmur's own app the welcome has just played: passed as soon as it's known where things stand.
  // Navigate immediately alongside markWelcomed() (and keep Splash shown while handing off) so there is never a 1-frame blank flash.
  const welcoming = step === 'welcome' && !welcomed ? atWelcome(readiness, fresh) : undefined
  useEffect(() => {
    if (welcoming === 'pass') {
      markWelcomed()
      if (ready && fresh !== undefined) afterReady()
      else if (readiness === 'needs-setup') navigate('/welcome/connect', { replace: true })
    } else if (welcoming === 'leave') {
      navigate('/', { replace: true })
    }
  }, [welcoming, ready, readiness, fresh, navigate])

  // Someone who has seen the welcome before only needs what's missing.
  useEffect(() => {
    if (!handingOff) return
    if (ready && fresh !== undefined) afterReady()
    else if (readiness === 'needs-setup') navigate('/welcome/connect', { replace: true })
    else if (readiness === 'unknown') navigate('/', { replace: true })
  }, [handingOff, ready, readiness, fresh, navigate])

  const splashing = handingOff || (welcoming !== undefined && welcoming !== 'play')

  const screen = {
    // (Meanwhile, the splash it came from, on the same clock: one mark.)
    welcome: splashing ? <Splash /> : (
      <Welcome
        onContinue={() => {
          markWelcomed()
          if (ready) afterReady()
          else navigate('/welcome/connect')
        }}
      />
    ),
    connect: (
      <ConnectFlow
        onConnected={async () => {
          const check = await checkReady().catch(() => null)
          if (check?.ok) return afterReady()
          toast.error(
            check?.error
              ? 'That service is connected, but Hermes can’t use it yet.'
              : 'Can’t reach Hermes. Check that it’s running, then try again.',
          )
        }}
      />
    ),
    agent: (
      <AgentStep
        onDone={(name) => navigate(`/welcome/done?name=${encodeURIComponent(name)}`, { replace: true })}
        onSkip={() => navigate('/', { replace: true })}
      />
    ),
    done: <DoneStep onStart={() => navigate('/chat/default', { replace: true })} />,
    here: <HereStep chats={arrived?.chats} onStart={() => navigate('/', { replace: true })} />,
  }[step]

  return (
    <>
      {/* On a phone open like a book, the steps are on the right page (features/onboarding/fold.css); the splash stays where the app's own mark is. */}
      <div data-welcome-page={splashing ? undefined : ''}>
        <AnimatePresence mode="wait" initial={false}>
          <motion.div
            key={allowed ? step : 'held'}
            initial={{ opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8, transition: { duration: 0.18 } }}
            transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
          >
            {allowed && screen}
          </motion.div>
        </AnimatePresence>
      </div>
      <AskHost />
    </>
  )
}

/** Only the main agent, and nobody has talked to it yet: a brand-new Hermes. Undefined while checking. */
function useIsFresh() {
  const agents = useAgents()
  const chats = useAgentChats('default')
  if (agents.isLoadingError || chats.isLoadingError) return false
  if (!agents.data || !chats.data) return undefined
  return agents.data.length === 1 && chats.data.length === 0
}

// ── Shape the main agent ────────────────────────────────────────────────────

function AgentStep({ onDone, onSkip }: { onDone: (name: string) => void; onSkip: () => void }) {
  const [saving, setSaving] = useState(false)
  const invalidate = useInvalidateAgents()
  const agents = useAgents().data ?? []
  const main = agents.find((a) => a.isDefault)
  const others = agents.filter((a) => !a.isDefault)

  const save = async (draft: AgentDraft) => {
    setSaving(true)
    try {
      await personalize(main, draft)
      await invalidate()
      onDone(draft.name)
    } catch {
      toast.error('Couldn’t save your agent. Try again.')
      setSaving(false)
    }
  }

  return (
    <FirstAgent
      onSubmit={save}
      submitting={saving}
      onSkip={onSkip}
      seed={main?.id ?? 'default'}
      takenNames={others.map((a) => a.name)}
      takenIds={agents.map((a) => a.id)}
    />
  )
}

/**
 * The main agent becomes the one shaped here, the same way an edit saves any
 * agent: name and colour in its look, the template it came from (so its first
 * chat offers that template's starters), what it's for, and its SOUL. The
 * profile keeps its id, "default"; Hermes isn't asked to rename it.
 */
async function personalize(main: Agent | undefined, d: AgentDraft) {
  const agent: Agent = main ?? { id: 'default', name: 'Hermes', hue: 278, role: '', isDefault: true }
  // Starting from scratch leaves no template behind.
  const { template: _, ...murmurMeta } = agent.murmurMeta ?? {}
  await updateAgent(
    { ...agent, murmurMeta },
    {
      name: d.name,
      hue: d.hue,
      role: d.role,
      soul: composeSoul(d.name, d.role, d.personality, d.custom),
      template: d.template,
    },
  )
}

// ── Your agents are here ────────────────────────────────────────────────────

function HereStep({ chats, onStart }: { chats?: number; onStart: () => void }) {
  // Plays once.
  useEffect(clearArrived, [])
  const agents = useAgents().data ?? []
  if (!agents.length) return null
  return (
    // The gathering plays even as the first thing this screen draws, as it is in Murmur's own app: the
    // screen's own step-to-step fade never plays for its first step, and would hold the gathering still too.
    <AnimatePresence>
      <Arrived
        key="arrived"
        agents={agents.map((a) => ({ id: a.id, name: a.name, hue: a.hue, isDefault: a.isDefault, at: a.lastChat?.at ?? a.mainChatAt }))}
        chats={chats}
        onStart={onStart}
      />
    </AnimatePresence>
  )
}

// ── Done ────────────────────────────────────────────────────────────────────

function DoneStep({ onStart }: { onStart: () => void }) {
  const main = useAgents().data?.find((a) => a.isDefault)
  const name = main?.name ?? new URLSearchParams(location.search).get('name') ?? 'Your agent'
  return <Done name={name} hue={main?.hue ?? 278} seed={main?.id ?? 'default'} onStart={onStart} />
}
