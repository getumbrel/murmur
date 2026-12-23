import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { useLocation } from 'wouter'
import { MotionConfig } from 'motion/react'
import { ChevronRight, SquarePen, UserPlus } from 'lucide-react'
import { ChatRow } from '@/features/agent-page/chat-list'
import { useChatActions, type AgentChat } from '@/features/agent-page/chats'
import { PageBar } from '@/features/agent-page/page-bar'
import { RenameChatSheet } from '@/features/agent-page/rename-chat'
import { usePageScroll } from '@/features/agent-page/scroll'
import { backTo } from '@/features/chat-screen/back-to'
import { NotFound } from '@/features/chat-screen/not-found'
import { lastSaid, Words } from '@/features/home/all-chats'
import { Tile, keyOf } from '@/features/made/tile'
import { useThingViewer } from '@/features/made/viewer'
import { ProjectSheet } from '@/features/projects/edit-sheet'
import { AgentsSheet } from '@/features/projects/agents-sheet'
import { useNewChatIn } from '@/features/projects/new-chat'
import { useProjectRooms, type ProjectRoom } from '@/features/projects/rooms'
import { NotesSheet, useKnower } from '@/features/projects/notes-sheet'
import { useFaces, useProjectStanding, useStanding } from '@/features/projects/standing'
import { ProjectTile } from '@/features/projects/tile'
import { hermesOf } from '@/hermes/instance'
import { cn } from '@/lib/cn'
import { useIsWide } from '@/lib/use-media'
import { useUpFrom } from '@/lib/transitions'
import { useAgents, type Agent } from '@/state/agents'
import { useEveryMade } from '@/state/made'
import { useChatSaid } from '@/state/said'
import { useDesk, useProject, useProjectChats, type Project, type ProjectChat } from '@/state/projects'
import { isUnread, useSeen } from '@/state/seen'
import { Buddy, BuddyStack } from '@/ui/buddy'
import { Button } from '@/ui/button'
import { GlassWord } from '@/ui/glass'
import { useReveal, type Side } from '@/ui/swipe'

// A project's page: its tile with whoever's in it looking out, a way to start
// the next chat, what every chat in it knows, the chats themselves, and what
// they've made. Reached from the header of any of its chats.

const COLUMN = 'relative mx-auto w-full max-w-[40rem] pt-4 md:pt-8'
/** How many notes stand here; the rest are a tap away. */
const NOTES = 3
const MADE = 4

export function ProjectScreen({ projectId }: { projectId: string }) {
  const { project, gone } = useProject(projectId)
  const [, navigate] = useLocation()
  if (gone)
    return (
      <div className="grid h-dvh place-items-center bg-bg safe-x">
        <NotFound
          title="This project isn’t here anymore"
          body="It may have been deleted. Its chats are among your others."
          action="Home"
          onAction={() => navigate('/', { replace: true })}
        />
      </div>
    )
  if (!project) return <div className="h-dvh bg-bg" />
  return <Page project={project} />
}

function Page({ project }: { project: Project }) {
  const wide = useIsWide()
  const [location, navigate] = useLocation()
  const up = useUpFrom(location)
  const { page, title, under, onScroll } = usePageScroll<HTMLHeadingElement>(`project:${project.id}`)
  const chats = useProjectChats(project)
  const rooms = useProjectRooms(project)
  const { peeks } = useProjectStanding(project, chats, rooms)
  const faces = useFaces(project, peeks)
  const { data: desk, isLoading: opening } = useDesk(project)
  const notes = desk?.notes
  const knower = useKnower(project)
  const { newChat, picker } = useNewChatIn(project)
  const [editing, setEditing] = useState(false)
  const [sheet, setSheet] = useState<{ lit?: string[] }>()
  const [inviting, setInviting] = useState(false)
  const agents = (useAgents().data ?? []).filter((a) => hermesOf(a.id) === hermesOf(project.id))
  const inIt = agents.filter((a) => project.agents.includes(a.id))
  // (What's known of it before how you like it done.)
  const all = notes ? [...notes.know.toReversed(), ...notes.how.toReversed()] : []
  const newest = all.slice(0, NOTES)
  const light = (
    <div
      aria-hidden
      className="pointer-events-none absolute inset-x-0 top-0 h-96 bg-[radial-gradient(60%_100%_at_calc(50%+(var(--edge-left)-var(--edge-right))/2)_0%,var(--accent-soft),transparent)] opacity-80"
    />
  )
  const glow = <span aria-hidden className="pointer-events-none absolute -inset-10 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]" />
  return (
    <MotionConfig reducedMotion="user">
      <div
        ref={page}
        onScroll={onScroll}
        className="hue-scope relative h-dvh overflow-y-auto overscroll-contain bg-bg safe-x"
        style={{ '--hue': project.hue } as CSSProperties}
      >
        {light}
        <PageBar
          title={project.name}
          under={under}
          back={wide ? undefined : { href: up, to: backTo(up) }}
          light={<>{light}<div className={cn(COLUMN, 'flex justify-center')}><span className="relative block size-[124px]">{glow}</span></div></>}
          words={<GlassWord onClick={() => setEditing(true)} aria-label={`Edit ${project.name}`}>Edit</GlassWord>}
        />
        <div className={cn(COLUMN, 'pb-[max(40px,env(safe-area-inset-bottom))]')}>
          <section className="flex flex-col items-center px-5 text-center">
            <div className="relative">
              {glow}
              <ProjectTile look={project} size={124} peeks={faces} className="relative" />
            </div>
            <h1 ref={title} className="mt-5 max-w-full text-large font-semibold tracking-[-0.025em] text-balance break-words">{project.name}</h1>
            {project.about && <p className="mt-1 max-w-80 text-subhead text-balance text-ink-2">{project.about}</p>}
          </section>

          <div className="mt-6 space-y-8 px-5">
            <div className="mx-auto sm:max-w-[20rem]">
              <Button variant="accent" size="lg" className="h-[52px] w-full" onClick={newChat}>
                <SquarePen size={18} strokeWidth={2} aria-hidden /> New chat
              </Button>
            </div>

            {(notes || opening) && <Card
              title={`What ${knower} knows`}
              aside={all.length > 0 && (
                <button type="button" onClick={() => setSheet({})} className="pressable -my-2 -mr-2 rounded-full px-2 py-2 font-normal text-accent hover:bg-fill-1">
                  {all.length > newest.length ? `See all ${all.length}` : 'See all'}
                </button>
              )}
            >
              {newest.map((text) => (
                <button key={text} type="button" onClick={() => setSheet({ lit: [text] })} className="block w-full px-4 py-2.5 text-start text-body tracking-[-0.011em] hover:bg-fill-1">
                  {text}
                </button>
              ))}
              {notes && !newest.length && (
                <button type="button" onClick={() => setSheet({})} className="flex w-full items-center gap-2 px-4 py-3 text-start text-body text-ink-2 hover:bg-fill-1">
                  <span className="flex-1">Tell it something every chat should know</span>
                  <ChevronRight size={17} className="flex-none text-ink-3 rtl:rotate-180" aria-hidden />
                </button>
              )}
            </Card>}

            <Chats chats={chats} rooms={rooms} agents={inIt} />

            <Made project={project} chats={chats} agents={inIt} />

            {agents.length > 1 && (
              <Card title="In this project">
                {inIt.map((agent) => (
                  <button key={agent.id} type="button" onClick={() => navigate(`/agent/${agent.id}`)} className="flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-fill-1">
                    <Buddy hue={agent.hue} seed={agent.id} size={28} state={peeks.find((p) => p.id === agent.id)?.state ?? 'idle'} />
                    <span className="min-w-0 flex-1 truncate text-body">{agent.name}</span>
                    <ChevronRight size={17} className="flex-none text-ink-3 rtl:rotate-180" aria-hidden />
                  </button>
                ))}
                <button type="button" onClick={() => setInviting(true)} className="flex w-full items-center gap-3 px-4 py-2.5 text-start text-accent hover:bg-fill-1">
                  <span className="grid size-7 flex-none place-items-center"><UserPlus size={20} strokeWidth={1.9} aria-hidden /></span>
                  <span className="text-body">Add agent</span>
                </button>
              </Card>
            )}
          </div>
        </div>
        <NotesSheet project={project} open={!!sheet} onOpenChange={(on) => !on && setSheet(undefined)} lit={sheet?.lit} />
        <ProjectSheet project={project} open={editing} onOpenChange={setEditing} onDeleted={() => navigate('/', { replace: true })} />
        <AgentsSheet project={project} open={inviting} onOpenChange={setInviting} />
        {picker}
      </div>
    </MotionConfig>
  )
}

/** As a chat's row is, which has to hide what's behind it as it slides. */
const FILL = 'bg-elevated [background-image:linear-gradient(var(--fill-1),var(--fill-1))]'

function Card({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <h2 className="mb-2 flex items-baseline justify-between px-4 text-footnote font-medium text-ink-2">{title}{aside}</h2>
      <div className={cn('list-group overflow-hidden rounded-xl', FILL)}>{children}</div>
    </section>
  )
}

function Chats({ chats, rooms, agents }: { chats?: ProjectChat[]; rooms: ProjectRoom[]; agents: Agent[] }) {
  const { revealed, reveal, onClickCapture } = useReveal()
  const [renaming, setRenaming] = useState<ProjectChat>()
  const [, navigate] = useLocation()
  if (!chats?.length && !rooms.length) return null
  const several = agents.length > 1
  const rows = [
    ...(chats ?? []).map((chat) => ({ at: chat.at, chat, room: undefined })),
    ...rooms.map((room) => ({ at: room.chat.at, chat: undefined, room })),
  ].sort((a, b) => b.at - a.at)
  return (
    <section>
      <h2 className="mb-2 flex items-baseline justify-between px-4 text-footnote font-medium text-ink-2">
        Chats <span className="text-ink-3 tabular-nums">{rows.length}</span>
      </h2>
      <ul className="isolate overflow-hidden rounded-xl" onClickCapture={onClickCapture}>
        {rows.map(({ chat, room }, i) =>
          chat ? (
            <li key={chat.id} className="group relative overflow-hidden">
              <Row
                chat={chat}
                agent={several ? agents.find((a) => a.id === chat.agent) : undefined}
                first={!i}
                onRename={setRenaming}
                revealed={revealed?.id === chat.id ? revealed.side : null}
                reveal={reveal}
              />
            </li>
          ) : room && (
            <li key={room.chat.id} className={cn('group relative', FILL)}>
              {i > 0 && <span aria-hidden className="pointer-events-none absolute start-[76px] end-0 top-0 h-[0.5px] bg-line" />}
              <button type="button" onClick={() => navigate(`/group/${room.chat.id}`)}
                // (The time in line with the other rows', which have a "…" after it.)
                className="flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-fill-1 [@media(hover:hover)]:pe-13">
                <BuddyStack hues={room.group.memberHues} seeds={room.group.memberIds} size={36} />
                <Words compact={false} title={room.chat.title || room.group.name} name={room.chat.live ? room.group.name : lastSaid(room.chat.line, room.group.name).name} at={room.chat.at}
                  unread={room.chat.unread && !room.chat.live} busy={room.chat.live ? 'working' : undefined}>
                  {room.chat.live ? 'Working' : lastSaid(room.chat.line, room.group.name).line}
                </Words>
              </button>
            </li>
          ),
        )}
      </ul>
      {renaming && <Renaming chat={renaming} agent={agents.find((a) => a.id === renaming.agent)} onClose={() => setRenaming(undefined)} />}
    </section>
  )
}

function Row({ chat, agent, first, onRename, revealed, reveal }: {
  chat: ProjectChat; agent?: Agent; first: boolean; onRename: (chat: ProjectChat) => void
  revealed: Side | null; reveal: (id: string, side: Side | null) => void
}) {
  const act = useChatActions(chat.agent)
  const said = useChatSaid(chat.agent, chat.id)
  const standing = useStanding(chat)
  const unread = useSeen((s) => !chat.busy && isUnread(s, chat.id, chat.at, chat.agent))
  return (
    <ChatRow
      agentId={chat.agent}
      // (Any of a project's chats can be the new one.)
      chat={{ ...chat, latest: true }}
      lines
      first={first}
      // (Nothing said there, its line may be that it didn't finish.)
      said={said ?? (standing?.kind === 'said' ? { text: standing.text, at: chat.at, by: 'agent' } : undefined)}
      coming={false}
      eased
      act={act}
      filing
      onRename={() => onRename(chat)}
      revealed={revealed}
      onReveal={reveal}
    >
      {agent && (
        <>
          <Buddy hue={agent.hue} seed={agent.id} size={36} state={chat.busy ?? 'idle'} className="flex-none" />
          <Words compact={false} title={chat.title} name={agent.name} at={chat.at} unread={unread} busy={chat.busy} pinned={chat.pinned}>
            {standing?.text}
          </Words>
        </>
      )}
    </ChatRow>
  )
}

function Renaming({ chat, agent, onClose }: { chat: AgentChat & { agent: string }; agent?: Agent; onClose: () => void }) {
  const act = useChatActions(chat.agent)
  return agent && <RenameChatSheet agent={agent} chat={chat} onClose={onClose} onRename={(title) => act.rename(chat, title)} />
}

/** What its chats have made: the pictures, pages and files, whoever made them. */
function Made({ project, chats, agents }: { project: Project; chats?: ProjectChat[]; agents: Agent[] }) {
  const ids = new Set(chats?.map((c) => c.id))
  const things = useEveryMade(agents, true).things.filter((t) => ids.has(t.chat))
  const root = useRef<HTMLElement>(null)
  const viewer = useThingViewer(things, root)
  const [whole, setWhole] = useState(false)
  if (!things.length) return null
  return (
    <section ref={root} className="animate-fade">
      <h2 className="mb-2 flex items-baseline justify-between px-4 text-footnote font-medium text-ink-2">
        Made for {project.name}
        {things.length > MADE - 1 && !whole && (
          <button type="button" onClick={() => setWhole(true)} className={cn('pressable -my-2 -mr-2 rounded-full px-2 py-2 font-normal text-accent hover:bg-fill-1', things.length <= MADE && 'sm:hidden')}>
            See all
          </button>
        )}
      </h2>
      <ul className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {(whole ? things : things.slice(0, MADE)).map((thing, i) => (
          <li key={keyOf(thing)} className={cn('min-w-0', !whole && i === MADE - 1 && 'max-sm:hidden')}>
            <Tile thing={thing} onOpen={viewer.show} />
          </li>
        ))}
      </ul>
      {viewer.view}
    </section>
  )
}

