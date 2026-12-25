import { useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronRight, NotebookPen } from 'lucide-react'
import { useLocation } from 'wouter'
import { toast } from 'sonner'
import { ANSWER, ANSWERS } from '@/features/chat/approval-card'
import { useMediaContext } from '@/features/media/context'
import { keptByHome } from '@/hermes/kept'
import { haptic } from '@/lib/haptics'
import { cn } from '@/lib/cn'
import { useAgent, useAgents, type Agent } from '@/state/agents'
import { useChats, type Chat } from '@/state/chats'
import {
  freshHue, keepsProjects, projectFrom, useProjectChats, useProjectOf, useProjects, useSideChats, type ProjectChat,
} from '@/state/projects'
import { agentIdOn, hermesOf, profileOf } from '@/hermes/instance'
import { Button } from '@/ui/button'
import { Buddy } from '@/ui/buddy'
import { Grow } from '@/ui/grow'
import { hash } from '@shared/hash.ts'
import { takerOf, type Ask, type Offer } from '@shared/projects.ts'
import { cantMake } from './edit-sheet'
import { NotesSheet } from './notes-sheet'
import { Rolling, useCutShort, useStanding, useUnreadIn } from './standing'
import { ProjectTile } from './tile'

// What a project puts in a chat: the agent's offer to make it one, what it
// wrote down, and the chats it started. Each is live, and a tap from the
// thing itself.

/** The chat these words are in, and its project. */
function useHere() {
  const { sessionId, profile = '' } = useMediaContext()
  const place = useChats((s) => (sessionId && s.chats[sessionId]?.profile === profile ? s.chats[sessionId].place : undefined))
  return { chat: sessionId, agentId: profile, placed: !!place, project: useProjectOf(profile, place) }
}

/** The offer left for another time in each chat, by the reply that made it (not its words: those are only the chat's). Asked for later, there's a new one. */
const passed = keptByHome<number>('murmur:projects-passed')

/** The agent offering to give this its own place: what it would start out knowing is the offer. */
export function OfferCard({ offer, reply }: { offer: Offer; reply: string }) {
  const { chat, agentId, placed, project } = useHere()
  const agent = useAgent(agentId)
  const projects = useProjects()
  const [, navigate] = useLocation()
  const [no, setNo] = useState(() => !!chat && passed.all()[chat] === hash(reply))
  const [making, setMaking] = useState(false)
  // It's an offer for as long as it's the last thing said, and only the latest is the one that was taken.
  const stands = useChats((s) => {
    const last = s.chats[chat ?? '']?.items.findLast((i) => (i.kind === 'user' && !project) || (i.kind === 'assistant' && i.text.includes('::project{')))
    return last?.kind === 'assistant' && last.text === reply
  })
  // (Until the reply's over there's nothing to take: a chat isn't moved in the middle of one.)
  const over = useChats((s) => ['idle', 'error', undefined].includes(s.chats[chat ?? '']?.status))
  const hue = useRef<number>(undefined)
  if (!agent || !chat || !placed || !keepsProjects(hermesOf(agentId))) return null
  if (!stands || ((no || !over) && !project)) return null
  hue.current ??= freshHue(projects, agent.hue)
  const look = project ?? { hue: hue.current, icon: offer.icon }
  const face = [{ id: agent.id, hue: agent.hue }]
  const make = () => {
    haptic()
    setMaking(true)
    projectFrom(agentId, chat, { name: offer.name, know: offer.know, ...look })
      .catch((e) => toast.error(cantMake(e, agent.name)))
      .finally(() => setMaking(false))
  }
  return (
    <section className="@container/card w-full max-w-md overflow-hidden rounded-[20px] bg-fill-1 p-1.5" aria-label={project ? `${project.name} is a project` : 'Make this a project?'}>
      <Grow>
        <AnimatePresence mode="popLayout" initial={false}>
          {project ? (
            <motion.button
              key="made"
              type="button"
              onClick={() => navigate(`/project/${encodeURIComponent(project.id)}`)}
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={{ duration: 0.25, delay: 0.1 }}
              className="flex w-full items-center gap-3 rounded-[14px] px-2 py-1.5 text-start hover:bg-fill-1"
            >
              <ProjectTile look={look} size={44} peeks={face} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-subhead font-semibold tracking-[-0.01em]">{project.name} is a project now</span>
                <span className="block truncate text-footnote text-ink-2">You’ll find it on Home</span>
              </span>
              <ChevronRight size={18} className="flex-none text-ink-3 rtl:rotate-180" aria-hidden />
            </motion.button>
          ) : (
            <motion.div key="ask" exit={{ opacity: 0, transition: { duration: 0.12 } }}>
              <header className="flex items-center gap-3 px-2 pt-1.5 pb-2.5">
                <ProjectTile look={look} size={52} peeks={face} />
                <div className="min-w-0">
                  <h3 className="text-body font-semibold tracking-[-0.015em]">Make {offer.name} a project?</h3>
                  <p className="text-footnote text-ink-2">{offer.know.length ? 'Every chat in it will already know this' : 'What one chat learns, they’ll all know'}</p>
                </div>
              </header>
              {offer.know.length > 0 && (
                <ul className="rounded-[14px] bg-elevated px-3.5 py-1 shadow-[inset_0_0_0_0.5px_var(--line)]">
                  {offer.know.map((fact, i) => (
                    <li key={fact} className={cn('flex items-baseline gap-2.5 py-2 text-subhead', i > 0 && 'hairline-t')}>
                      <Check size={14} strokeWidth={2.75} className="flex-none translate-y-0.5 text-accent" aria-hidden />
                      {fact}
                    </li>
                  ))}
                </ul>
              )}
              <div className={cn(ANSWERS, 'px-1.5 pt-3 pb-1.5')}>
                <Button size="md" variant="secondary" className={ANSWER} onClick={() => (passed.set(chat, hash(reply)), setNo(true))}>Not now</Button>
                <Button size="md" variant="primary" className={ANSWER} loading={making} onClick={make}>Make a project</Button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </Grow>
    </section>
  )
}

/** Something it wrote down, in the voice of its other steps. It opens the notes at what's new, to read, change or undo. */
export function NotedLine({ path, added }: { path: string; added: string[] }) {
  // (A path that isn't from the top is from the folder the chat works in, its project's.)
  const { agentId, project: here } = useHere()
  const project = useProjects().find((p) => hermesOf(p.id) === hermesOf(agentId) && path.startsWith(`${p.folder}/`)) ?? (path.startsWith('/') ? undefined : here)
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        disabled={!project}
        onClick={() => setOpen(true)}
        className="group relative -mx-1 flex h-8 max-w-full items-center gap-2 self-start rounded-full px-1 text-start text-subhead text-ink-3 transition-colors after:absolute after:inset-x-0 after:-inset-y-1.5 enabled:hover:text-ink-2"
      >
        <span className="grid size-5 flex-none place-items-center rounded-[6px] bg-accent-soft text-accent">
          <NotebookPen size={12} strokeWidth={2.2} aria-hidden />
        </span>
        <span className="truncate">
          {added.length ? <>Noted <span className="text-ink-2">{added.length > 1 ? `${added[0]}, and ${added.length - 1} more` : added[0]}</span></> : 'Tidied its notes'}
        </span>
        {project && <ChevronRight size={14} strokeWidth={2.25} className="-ml-1 flex-none rtl:rotate-180" aria-hidden />}
      </button>
      {project && <NotesSheet project={project} open={open} onOpenChange={setOpen} lit={added} />}
    </>
  )
}

/** How the reply under way in a chat ended, once it has: `cut` if it was stopped or failed. */
const endOf = (chat: Chat | undefined) =>
  !chat || (chat.status !== 'idle' && chat.status !== 'error') ? undefined : chat.items.slice(chat.items.findLastIndex((i) => i.kind === 'user')).some((i) => i.kind === 'notice' || i.kind === 'error') ? 'cut' : 'over'

/** The chats it started for this, each one live, and each a real chat a tap away. */
export function SideChats({ asks, streaming }: { asks: Ask[]; streaming?: boolean }) {
  const { chat, agentId, project } = useHere()
  const agents = useAgents().data
  const agent = agents?.find((a) => a.id === agentId)
  const chats = useProjectChats(project)
  const fresh = useUnreadIn(chats)
  // (Said in front of you, not read later.)
  const [live] = useState(!!streaming)
  // A reply that was cut short starts nothing.
  const now = useChats((s) => (live ? endOf(s.chats[chat ?? '']) : 'over'))
  const end = useRef<typeof now>(undefined)
  end.current ??= now
  const { data: started, isError, isFetching, refetch } = useSideChats(project, agentId, chat, asks, { live, on: end.current === 'over' })
  const failed = isError && !isFetching
  const cutShort = useCutShort((chats ?? []).filter((c) => started?.some((s) => s?.id === c.id)))
  const [, navigate] = useLocation()
  if (!project || !agent) return null
  // (Whoever was given it still has it, in the project or not.)
  const by = (ask: Ask, given = takerOf(ask, project.agents.map(profileOf), profileOf(agentId))) =>
    agents?.find((a) => a.id === agentIdOn(hermesOf(agentId), given)) ?? agent
  const rows = asks.map((ask, i) => {
    const it = started?.[i]
    return { ask, by: by(ask, it?.agent), id: it && it.id, chat: chats?.find((c) => c.id === it?.id) }
  })
  const shown = rows.filter((r) => r.id !== null)
  const nameOf = (by: Agent) => (by.id === agent.id ? undefined : by.name)
  // (Read later, with nobody to say whether they were started, it doesn't say they were.)
  if (!shown.length || end.current === 'cut' || (failed && !live)) return null
  // (One that has been put away since has long finished.)
  const done = shown.filter((r) => (r.chat ? !r.chat.busy && cutShort(r.chat) === false : r.id && !live)).length
  // Opened again later, how they stand is only said once it's known.
  const known = live || (started && chats && shown.every((r) => !r.chat || cutShort(r.chat) !== undefined))
  return (
    <motion.section
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.36, ease: [0.16, 1, 0.3, 1] }}
      className="w-full max-w-md rounded-[20px] bg-fill-1 p-1.5"
      aria-label={`Chats ${agent.name} started`}
    >
      <h3 className="flex h-9 items-center justify-between gap-3 px-2.5 text-footnote font-medium text-ink-2">
        <span className="truncate">{agent.name} started {shown.length === 1 ? 'a chat' : `${shown.length} chats`}</span>
        <span className="flex-none font-normal text-ink-3 tabular-nums">
          {!known ? null : done < shown.length ? shown.length > 1 && `${done} of ${shown.length} done` : shown.length > 1 ? 'All done' : 'Done'}
        </span>
      </h3>
      <ul className="flex flex-col gap-1">
        {shown.map((row, i) => (
          <motion.li
            key={row.ask.title}
            initial={{ opacity: 0, y: 8, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ type: 'spring', duration: 0.45, bounce: 0.2, delay: 0.08 + i * 0.07 }}
          >
            {row.chat
              ? <SideChat title={row.ask.title} name={nameOf(row.by)} chat={row.chat} hue={row.by.hue} fresh={fresh.some((c) => c.id === row.id)} />
              : <Side title={row.ask.title} name={nameOf(row.by)} face={<Buddy hue={row.by.hue} seed={row.by.id} size={30} state={live && !failed ? 'thinking' : 'idle'} />}
                line={failed ? { kind: 'said', text: 'Couldn’t start. Try again' } : live ? { kind: 'working', text: 'Getting started' } : chats ? null : undefined}
                onClick={failed ? () => void refetch() : row.id ? () => navigate(`/chat/${row.by.id}/${row.id}`, { state: 'within' }) : undefined} />}
          </motion.li>
        ))}
      </ul>
    </motion.section>
  )
}

function SideChat({ title, name, chat, hue, fresh }: { title: string; name?: string; chat: ProjectChat; hue: number; fresh: boolean }) {
  const [, navigate] = useLocation()
  return (
    <Side
      title={title}
      name={name}
      face={<Buddy hue={hue} seed={chat.agent} size={30} state={chat.busy ?? 'idle'} />}
      line={useStanding(chat)}
      dot={fresh || chat.busy === 'waiting'}
      onClick={() => navigate(`/chat/${chat.agent}/${chat.id}`, { state: 'within' })}
    />
  )
}

function Side({ title, name, face, line, dot, onClick }: {
  title: string
  /** Whose it is, when that isn't who started it. */
  name?: string
  face: React.ReactNode
  /** null where there's none to come: it's its name alone. */
  line?: ReturnType<typeof useStanding> | null
  dot?: boolean; onClick?: () => void
}) {
  return (
    <button
      type="button"
      disabled={!onClick}
      onClick={onClick}
      className="pressable flex min-h-[62px] w-full items-center gap-3 rounded-[14px] bg-elevated py-2.5 pr-3 pl-3 text-start shadow-[inset_0_0_0_0.5px_var(--line)]"
    >
      {face}
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2 text-subhead tracking-[-0.01em]">
          <span className="truncate font-medium">{title}</span>
          {name && <span className="max-w-24 flex-none truncate text-footnote text-ink-3">{name}</span>}
        </span>
        {line !== null && <Rolling line={line} />}
      </span>
      {dot && <span role="img" aria-label="New messages" className="size-2 flex-none rounded-full bg-accent" />}
      <ChevronRight size={17} className="flex-none text-ink-3 rtl:rotate-180" aria-hidden />
    </button>
  )
}
