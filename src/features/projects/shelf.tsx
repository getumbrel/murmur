import { memo, useRef, useState, type CSSProperties } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion } from 'motion/react'
import { PencilLine, SquarePen } from 'lucide-react'
import { Link, useLocation } from 'wouter'
import { RowMenu, RowMore, useRowMenu } from '@/features/home/row-menu'
import type { ChatLine } from '@/features/home/chat-line'
import { rowTime } from '@/features/home/days'
import { useTimeLabel } from '@/features/home/time'
import { profileOf } from '@/hermes/instance'
import { cn } from '@/lib/cn'
import type { Agent } from '@/state/agents'
import { mainChat, useDesk, useProjectChats, useProjects, useProjectOf, type Project, type ProjectChat } from '@/state/projects'
import { useChats } from '@/state/chats'
import { ProjectSheet } from './edit-sheet'
import { useNewChatIn } from './new-chat'
import { useProjectRooms, type ProjectRoom } from './rooms'
import { Rolling, useProjectStanding, useStanding, useUnreadIn } from './standing'
import { ProjectTile } from './tile'
import { inRoom } from '@shared/projects.ts'

// Projects on Home, above the days, and only once there is one. A project's
// row says where the whole of it stands and opens the chat it's run from, or
// the one with the news; in the sidebar, the one you're in opens out into its
// chats.

export function ProjectShelf({ agent, compact = false, openChatId }: { agent?: Agent; compact?: boolean; openChatId?: string }) {
  const projects = useProjects(agent?.id)
  const [location] = useLocation()
  const [, inside] = /^\/project\/([^/]+)/.exec(location) ?? []
  const place = useChats((s) => (openChatId ? s.chats[openChatId] : undefined))
  const holding = useProjectOf(place?.profile ?? '', place?.place)
  const [, making] = /^\/chat\/[^/]+\/new\/([^/]+)/.exec(location) ?? []
  const [, group] = /^\/group\/([^/]+)/.exec(location) ?? []
  const room = group && decodeURIComponent(group)
  const here = holding?.id ?? (inside || making ? decodeURIComponent(inside ?? making) : room && projects.find((p) => inRoom(room, profileOf(p.id)))?.id)
  return (
    <AnimatePresence initial={false}>
      {projects.length > 0 && (
        <motion.section
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          transition={{ type: 'spring', duration: 0.5, bounce: 0 }}
          className={cn('overflow-hidden', compact ? 'px-2' : '')}
          aria-label="Projects"
        >
          <h2 className={cn('pb-0.5 font-semibold text-ink-3', compact ? 'px-2 pt-4 text-caption' : 'px-5 pt-5 text-footnote')}>Projects</h2>
          <ul>
            {projects.map((project, i) => (
              <ProjectRow
                key={project.id}
                project={project}
                compact={compact}
                first={!i}
                here={project.id === here}
                openChatId={openChatId ?? room}
              />
            ))}
          </ul>
        </motion.section>
      )}
    </AnimatePresence>
  )
}

const ProjectRow = memo(function ProjectRow({ project, compact, first, here, openChatId }: {
  project: Project; compact: boolean; first: boolean; here: boolean; openChatId?: string
}) {
  const chats = useProjectChats(project)
  const rooms = useProjectRooms(project)
  const { line, peeks, waiting, fresh, news } = useProjectStanding(project, chats, rooms)
  const main = mainChat(chats, useDesk(project).data)
  const to = news ?? main ?? 'page'
  const [location] = useLocation()
  const [editing, setEditing] = useState(false)
  const { newChat, picker } = useNewChatIn(project)
  const row = useRef<HTMLDivElement>(null)
  const { open, setOpen, place, anchor, openMenu, press } = useRowMenu(row)
  const at = Math.max(chats?.[0]?.at ?? 0, ...rooms.map((r) => r.chat.at))
  const time = useTimeLabel(() => (at ? rowTime(at) : ''))
  const page = `/project/${encodeURIComponent(project.id)}`
  const selected = compact && here && (location === page || !openChatId || openChatId === main?.id)
  const others = chats?.filter((c) => c.id !== main?.id) ?? []
  const icon = { size: 18, strokeWidth: 1.85 }
  return (
    <li className="hue-scope" style={{ '--hue': project.hue } as CSSProperties}>
      <Popover.Root open={open} onOpenChange={setOpen} modal>
        <Popover.Anchor virtualRef={anchor} />
        <div ref={row} className={cn('group relative', !first && !compact && 'before:pointer-events-none before:absolute before:start-[69px] before:end-0 before:top-0 before:h-[0.5px] before:bg-line')}>
          <Link
            href={to === 'page' ? page : `/chat/${to.agent}/${to.id}`}
            data-nav={compact ? 'chat' : undefined}
            data-place={project.id}
            data-open={open || undefined}
            aria-current={selected ? 'page' : undefined}
            draggable={false}
            {...press}
            className={cn(
              'relative flex w-full items-center text-start select-none [-webkit-touch-callout:none] focus-visible:-outline-offset-2 active:bg-fill-2 data-open:bg-fill-2',
              compact ? 'gap-2.5 rounded-[14px] px-2 py-[7px]' : 'gap-3 px-5 py-2.5',
              selected ? 'bg-accent-soft' : 'hover:bg-fill-1',
            )}
          >
            <ProjectTile look={project} size={compact ? 34 : 44} peeks={peeks} />
            <span className="min-w-0 flex-1">
              <span className="flex items-baseline gap-2">
                <span className={cn('min-w-0 flex-1 truncate tracking-[-0.011em]', compact ? 'text-subhead leading-5' : 'text-body leading-5.5', waiting || fresh ? 'font-semibold' : 'font-medium')}>
                  {project.name}
                </span>
                <span className={cn('flex-none text-ink-3 tabular-nums [@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-has-[[data-open]]:opacity-0', compact ? 'text-caption' : 'text-footnote', fresh && 'text-accent')}>
                  {peeks.length ? 'now' : time}
                </span>
              </span>
              <span className="flex items-center gap-2">
                <Rolling line={line} className={cn('min-w-0 flex-1', !compact && 'h-5.25! text-subhead! leading-5.25!')} />
                {(waiting || fresh) && (
                  <span role="img" aria-label={waiting ? 'Needs you' : 'New messages'} className={cn('flex-none rounded-full bg-accent', compact ? 'size-2' : 'size-2.5')} />
                )}
              </span>
            </span>
          </Link>
          <RowMore name={project.name} open={open} onOpen={openMenu} className={cn('absolute size-8 -translate-y-1/2', compact ? 'end-0 top-[17px]' : 'end-3 top-[21px]')} />
        </div>
        <RowMenu open={open} name={project.name} roomy place={place} close={() => setOpen(false)} items={[
          { label: 'New chat', icon: <SquarePen {...icon} />, onSelect: newChat },
          { label: 'Edit', icon: <PencilLine {...icon} />, onSelect: () => setEditing(true) },
        ]} />
      </Popover.Root>
      {compact && here && others.length + rooms.length > 0 && <Inside chats={others} rooms={rooms} openChatId={openChatId} />}
      <ProjectSheet project={project} open={editing} onOpenChange={setEditing} />
      {picker}
    </li>
  )
})

/** How many of its chats the sidebar opens out into; the rest are on its page. */
const NESTED = 6

function Inside({ chats, rooms, openChatId }: { chats: ProjectChat[]; rooms: ProjectRoom[]; openChatId?: string }) {
  const fresh = useUnreadIn(chats)
  const shown = chats.filter((c, i) => i < NESTED || c.busy || c.id === openChatId)
  return (
    <ul className="pb-1">
      {shown.map((chat) => (
        <li key={chat.id}>
          <NestedChat chat={chat} selected={chat.id === openChatId} fresh={fresh.some((c) => c.id === chat.id)} />
        </li>
      ))}
      {rooms.map(({ group, chat }) => (
        <li key={chat.id}>
          <Nested
            href={`/group/${encodeURIComponent(chat.id)}`}
            title={chat.title || group.name}
            line={chat.live ? { kind: 'working', text: 'Working' } : chat.line ? { kind: 'said', text: chat.line } : undefined}
            selected={chat.id === openChatId}
            dot={chat.unread && !chat.live}
          />
        </li>
      ))}
    </ul>
  )
}

function NestedChat({ chat, selected, fresh }: { chat: ProjectChat; selected: boolean; fresh: boolean }) {
  return (
    <Nested href={`/chat/${chat.agent}/${chat.id}`} title={chat.title} line={useStanding(chat)} selected={selected} dot={chat.busy === 'waiting' || fresh} />
  )
}

function Nested({ href, title, line, selected, dot }: { href: string; title: string; line?: ChatLine; selected: boolean; dot: boolean }) {
  return (
    <Link
      href={href}
      data-nav="chat"
      aria-current={selected ? 'page' : undefined}
      className={cn('flex w-full items-center gap-2 rounded-[14px] py-[5px] ps-[47px] pe-2 text-start focus-visible:-outline-offset-2', selected ? 'bg-accent-soft' : 'hover:bg-fill-1')}
    >
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate text-footnote leading-4.5 tracking-[-0.005em]', dot ? 'font-semibold' : 'font-medium')}>{title}</span>
        <Rolling line={line} className="text-caption!" />
      </span>
      {dot && <span role="img" aria-label="New messages" className="size-2 flex-none rounded-full bg-accent" />}
    </Link>
  )
}

