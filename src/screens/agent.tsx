import { useSheetState } from '@/lib/restore'
import { useState, type CSSProperties } from 'react'
import { useLocation } from 'wouter'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { SquarePen } from 'lucide-react'
import { toast } from 'sonner'
import { CallAgent } from '@/features/talk/call-button'
import { Button } from '@/ui/button'
import { BAR_ROUND, GlassButton, GlassWord } from '@/ui/glass'
import { useIsWide, usePrefersReducedMotion } from '@/lib/use-media'
import { cn } from '@/lib/cn'
import { useUpFrom } from '@/lib/transitions'
import { speakerOf, useAgentGone, useAgents } from '@/state/agents'
import { useAgentStatus } from '@/state/status'
import { createChat, send } from '@/state/chats'
import type { VaultKind } from '@/state/vault'
import { useAgentActions } from '@/features/home/actions'
import { MemorySheet } from '@/features/memory'
import { MessagingSheet } from '@/features/messaging'
import { AppsSheet } from '@/features/apps'
import { McpSheet } from '@/features/mcp'
import { SkillsSheet } from '@/features/skills'
import { VaultSheet } from '@/features/vault'
import { RoutineDetailSheet, RoutineNewsList, RoutinesSheet } from '@/features/routines'
import { NotFound } from '@/features/chat-screen/not-found'
import { backTo } from '@/features/chat-screen/back-to'
import { AgentHero, HeroLight } from '@/features/agent-page/hero'
import { QuickActions } from '@/features/agent-page/quick-actions'
import { ChatList } from '@/features/agent-page/chat-list'
import { AgentModelSheet } from '@/features/agent-page/model-sheet'
import { MadeShelf } from '@/features/made/shelf'
import { PageBar } from '@/features/agent-page/page-bar'
import { WeekCard } from '@/features/agent-page/week'
import { usePageScroll } from '@/features/agent-page/scroll'
import { useAgentChatList } from '@/features/agent-page/chats'
import { rememberMessage } from '@/state/memory'
import { teachMessage } from '@/state/skills'

// An agent's home: who it is, a way to start talking, what it can do besides
// (routines, memory, skills, apps, passwords, and the apps you can text it
// from; its look is Edit, up in the corner), what it's made you, and every
// chat you've had with it.
// Phones reach it from a chat's header and go back to that chat; wide screens
// show it beside the sidebar.

/** The page's column, and how far under the bar the Buddy stands: clear of where the bar's dissolve ends. */
const COLUMN = 'relative mx-auto w-full max-w-[40rem] pt-4 md:pt-8'

type Sheet = 'model' | 'routines' | 'memory' | 'skills' | 'apps' | 'mcp' | 'passwords' | 'messaging'

// New chat's arrival in the bar. The round fades as itself, so its glass has the page behind it from the
// first frame (inside something fading, a blur only sees what's fading with it); what it stands in grows.
const FadingGlassButton = motion.create(GlassButton)
const ARRIVES = { duration: 0.2, ease: [0.16, 1, 0.3, 1] } as const

export function AgentScreen({ agentId }: { agentId: string }) {
  const agents = useAgents()
  const arrives = usePrefersReducedMotion() ? { duration: 0.12 } : ARRIVES
  const agent = agents.data?.find((a) => a.id === agentId)
  const gone = useAgentGone(agentId)
  const [location, navigate] = useLocation()
  const wide = useIsWide()
  const status = useAgentStatus(agentId)
  // What its routines found has its own place here, From routines.
  const chats = useAgentChatList(agent, { results: false })
  const actions = useAgentActions()
  const { page, title, under, onScroll } = usePageScroll<HTMLHeadingElement>(`agent:${agentId}`)
  const [sheet, setSheet] = useSheetState<Sheet | null>('agent', null)
  // A login asked for from Apps, for an app it doesn't have: Passwords opens on it.
  const [adding, setAdding] = useState<{ kind: VaultKind; site?: string }>()
  // A routine opened from what it found, showing that result.
  const [news, setNews] = useState<{ id: string; runId?: string } | null>(null)
  const [newsShown, setNewsShown] = useState(news)
  if (news && news !== newsShown) setNewsShown(news)
  // Pressing "New chat": the Buddy looks up to listen.
  const [perk, setPerk] = useState(false)
  const up = useUpFrom(location)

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

  const newChat = () => navigate(`/chat/${agentId}/new`)
  const open = (s: Sheet) => () => setSheet(s)
  const sheetProps = (s: Sheet) => ({ open: sheet === s, onOpenChange: (on: boolean) => setSheet(on ? s : null) })

  // "Tell it something to remember" starts a quiet chat of its own; the
  // Buddy shows it working, and the memory list watches for the result.
  const tell = async (message: string) => {
    try {
      const id = await createChat(agentId, { speaker: speakerOf(agent) })
      await send(id, message)
    } catch {
      toast.error('Couldn’t reach Hermes. Check that it’s running, then try again.')
    }
  }
  const remember = (text: string) => tell(rememberMessage(text))
  // Teaching it a skill works the same way: it writes the skill down itself, and Skills watches for it.
  const teach = (text: string) => tell(teachMessage(text))

  // The agent's colour, barely there, behind the top of its page: edge to edge, and centred on the Buddy
  // where a side of the window isn't the page's (styles.css, "The shape of the window").
  const light = (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 h-96 bg-[radial-gradient(60%_100%_at_calc(50%+(var(--edge-left)-var(--edge-right))/2)_0%,var(--accent-soft),transparent)] opacity-80"
    />
  )

  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={page}
        onScroll={onScroll}
        className="hue-scope relative h-dvh overflow-y-auto overscroll-contain bg-bg safe-x"
        style={{ '--hue': agent.hue } as CSSProperties}
      >
        {light}
        <PageBar
          title={agent.name}
          under={under}
          back={wide ? undefined : { href: up, to: backTo(up, agent.name) }}
          // What the page dissolves into under the bar: its own top, both lights where the page has them.
          light={
            <>
              {light}
              <div className={COLUMN}>
                <HeroLight />
              </div>
            </>
          }
          trailing={
            // New chat joins once the big button has scrolled away; Edit holds the corner. Its place is kept
            // while it's away, so the small title has the same room either way, but the round itself is only
            // in the page while it's shown: glass that can't be seen still costs a blur on every frame.
            // (On the narrowest phones it doesn't join: the big button is a short scroll away, and the
            // agent's name needs the room and the middle of the row more than a second way to it does.)
            <span className={cn('flex flex-none @max-[22rem]:hidden', !under && 'pointer-events-none rail:hidden', BAR_ROUND)}>
              <AnimatePresence initial={false}>
                {under && (
                  <motion.span
                    key="new-chat"
                    className="flex"
                    initial={{ scale: 0.9 }}
                    animate={{ scale: 1 }}
                    exit={{ scale: 0.9 }}
                    transition={arrives}
                  >
                    <FadingGlassButton
                      label="New chat"
                      onClick={newChat}
                      initial={{ opacity: 0 }}
                      animate={{ opacity: 1 }}
                      exit={{ opacity: 0 }}
                      transition={arrives}
                    >
                      <SquarePen size={20} strokeWidth={1.85} aria-hidden />
                    </FadingGlassButton>
                  </motion.span>
                )}
              </AnimatePresence>
            </span>
          }
          words={
            <GlassWord onClick={() => actions.edit(agent)} aria-label={`Edit ${agent.name}`}>
              Edit
            </GlassWord>
          }
        />

        <div className={cn(COLUMN, 'pb-[max(40px,env(safe-area-inset-bottom))]')}>
          <AgentHero
            agent={agent}
            status={status}
            perk={perk}
            titleRef={title}
            onModel={open('model')}
          />

          <div className="mt-7 space-y-8 px-5">
            <div className="mx-auto flex items-center motion-reduce:gap-2.5 sm:max-w-[20rem]">
              <Button
                variant="accent"
                size="lg"
                onClick={newChat}
                onPointerEnter={() => setPerk(true)}
                onPointerLeave={() => setPerk(false)}
                onFocus={() => setPerk(true)}
                onBlur={() => setPerk(false)}
                className="h-[52px] min-w-0 flex-1"
              >
                <SquarePen size={18} strokeWidth={2} aria-hidden />
                New chat
              </Button>
              <CallAgent agent={agent} round="page" />
            </div>

            <QuickActions
              agent={agent}
              onRoutines={open('routines')}
              onMemory={open('memory')}
              onSkills={open('skills')}
              onApps={open('apps')}
              onPasswords={open('passwords')}
              onMessaging={open('messaging')}
            />

            <MadeShelf agent={agent} />

            <RoutineNewsList agent={agent} onOpen={(id, runId) => setNews({ id, runId })} />

            <WeekCard agent={agent} />

            <ChatList
              agent={agent}
              chats={chats.data}
              paging={chats.paging}
              pending={chats.isPending}
              failed={chats.isError}
              onRetry={() => void chats.refetch()}
            />
          </div>
        </div>

        <AgentModelSheet agent={agent} {...sheetProps('model')} />
        <RoutinesSheet
          agent={agent}
          {...sheetProps('routines')}
          onOpenRun={(runId) => {
            setSheet(null)
            navigate(`/chat/${agentId}/${runId}`)
          }}
        />
        <RoutineDetailSheet
          agent={agent}
          // Kept while it closes, so it doesn't empty as it goes.
          routineId={newsShown?.id}
          openRunId={newsShown?.runId}
          open={news !== null}
          onOpenChange={(on) => !on && setNews(null)}
          onOpenRun={(runId) => {
            setNews(null)
            navigate(`/chat/${agentId}/${runId}`)
          }}
        />
        <MemorySheet agent={agent} {...sheetProps('memory')} onRemember={(text) => void remember(text)} />
        <SkillsSheet agent={agent} {...sheetProps('skills')} onTeach={(text) => void teach(text)} />
        <AppsSheet
          agent={agent}
          {...sheetProps('apps')}
          onAddLogin={(site) => {
            setAdding({ kind: 'login', site })
            setSheet('passwords')
          }}
          onMcp={open('mcp')}
        />
        <McpSheet
          agent={agent}
          {...sheetProps('mcp')}
          onAddLogin={(site) => {
            setAdding({ kind: 'login', site })
            setSheet('passwords')
          }}
        />
        <VaultSheet agent={agent} {...sheetProps('passwords')} adding={adding} />
        <MessagingSheet agent={agent} {...sheetProps('messaging')} />
        {actions.sheets}
      </div>
    </MotionConfig>
  )
}
