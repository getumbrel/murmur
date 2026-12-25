import { useContinuedRuns, useRoutineNews } from '@/state/routines'
import * as Popover from '@radix-ui/react-popover'
import { PencilLine, SquarePen, Trash2 } from 'lucide-react'
import { memo, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'wouter'
import { useToday } from '@/features/chat/times'
import { ChatRow, PinMark, RoutineMark, RowPosition } from '@/features/agent-page/chat-list'
import { useChatActions, useUnread, type AgentChat } from '@/features/agent-page/chats'
import { MoreChats } from '@/features/agent-page/pages'
import { RenameChatSheet } from '@/features/agent-page/rename-chat'
import { hermesOf, homeOf } from '@/hermes/instance'
import { useAwayOn } from '@/state/reach'
import { useUnreachable } from '@/features/connection/unreachable'
import { useServerTags } from '@/features/connection/tag'
import { cn } from '@/lib/cn'
import { useClock } from '@/lib/use-clock'
import { useAgentStatus, useNeedsYou } from '@/state/status'
import { useChatSaid, useOlderLines, type Said } from '@/state/said'
import { Buddy, BuddyStack } from '@/ui/buddy'
import { Skeleton } from '@/ui/skeleton'
import { useReveal, type Side } from '@/ui/swipe'
import type { useAgentActions } from './actions'
import { useGroupRows, useNewGroupChat, type GroupRow } from './groups'
import { RowMenu, RowMore, useRowMenu } from './row-menu'
import { Nearby } from './nearby'
import { rowKey } from './keep-same'
import { chatLine } from './chat-line'
import { rowTime } from './days'
import { useLoose } from '@/state/projects'
import { shelves, useFeed, type Entry } from './feed'
import { clockTime } from './time'

type Direct = Extract<Entry, { agent: string }>
type Room = Extract<Entry, { group: string }>
type Look = { compact: boolean; first: boolean; selected: boolean }
type GroupActions = Pick<ReturnType<typeof useAgentActions>, 'renameGroup' | 'removeGroupChat'>
type Swipe = { revealed: Side | null; reveal: (id: string, side: Side | null) => void }

function RoutineLines({ id, report }: { id: string; report: ReturnType<typeof useFeed>['report'] }) {
  const runs = useContinuedRuns(id).data
  const news = useRoutineNews(id).data
  useEffect(() => { report(id, { runs: runs ?? [], news: news ?? [] }) }, [id, runs, news, report])
  useEffect(() => () => report(id), [id, report])
  return null
}

export function AllChats({ actions, compact, openChatId, selectedId, children }: {
  actions: GroupActions; compact: boolean; openChatId?: string; selectedId?: string; children: ReactNode
}) {
  const { data: all, agents, pending, failed, paging, withRuns, report } = useFeed()
  const data = useLoose(all)
  const counts = new Map<string, number>()
  for (const chat of data) if ('agent' in chat && !chat.routine && !chat.main)
    counts.set(chat.agent, 1 + (counts.get(chat.agent) ?? 0))
  const older = useOlderLines(counts)
  const tag = useServerTags()
  const today = useToday()
  const groups = new Map(useGroupRows().map(g => [g.id, g]))
  const { revealed, reveal, onClickCapture } = useReveal()
  if (pending) return <FeedSkeleton compact={compact} />
  const owners = new Map(agents.map(a => [a.id, a]))
  let position = 0
  return (
    <>
      {withRuns.map(a => <RoutineLines key={a.id} id={a.id} report={report} />)}
      <ul className={cn('isolate', compact ? 'px-2 pt-2' : 'pt-3')}
        onClickCapture={onClickCapture}>
        {shelves(data, today).flatMap(({ label, items }, shelf) => [
          <li key={label} role="presentation" className="pt-3 first:pt-0">
            <h3 className={cn('pb-0.5 font-semibold text-ink-3', compact ? 'px-2 text-caption' : 'px-5 text-footnote')}>{label}</h3>
          </li>,
          ...items.map((chat, i) => {
            const agent = 'agent' in chat ? owners.get(chat.agent) : undefined
            return (
              <RowPosition windowed key={rowKey(chat)} position={position++ + shelf}>
                {'group' in chat ? (
                  <GroupChat chat={chat} group={groups.get(chat.group)} onRename={actions.renameGroup} onDelete={actions.removeGroupChat}
                    compact={compact} first={!i} selected={selectedId === `group:${chat.id}`} />
                ) : agent && (
                  <DirectChat chat={chat} older={older.get(chat.agent)?.[chat.id]} name={agent.name} hue={agent.hue} tag={tag(agent.id)}
                    compact={compact} first={!i} selected={openChatId === chat.id && selectedId === chat.agent}
                    reveal={reveal} revealed={revealed?.id === rowKey(chat) ? revealed.side : null} />
                )}
              </RowPosition>
            )
          }),
        ])}
      </ul>
      {!all.length && !paging.more && <p className="px-4 py-8 text-center text-subhead text-ink-3">No chats yet. Say hello to start one.</p>}
      {!data.length && !!all.length && <p className={cn('text-ink-3', compact ? 'px-4 text-footnote' : 'px-5 text-subhead')}>They’re all in your projects.</p>}
      {failed && <p className="px-4 pt-4 text-center text-subhead text-ink-2">Can’t reach all your chats right now.</p>}
      <MoreChats paging={paging} />
      {children}
    </>
  )
}

const DirectChat = memo(function DirectChat({ chat, older, hue, name, tag, compact, first, selected, reveal, revealed }:
  Look & Swipe & { chat: Direct; older?: Said; hue: number; name: string; tag?: string }) {
  const server = hermesOf(chat.agent)
  const near = useContext(Nearby)
  const away = useAwayOn(server)
  const problem = useUnreachable(server)
  const busy = away || problem ? undefined : chat.busy
  const act = useChatActions(chat.agent)
  const [rename, setRename] = useState<AgentChat | null>(null)
  const said = useChatSaid(chat.agent, chat.id)
  const onReveal = useCallback((_: string, side: Side | null) => reveal(rowKey(chat), side), [reveal, chat])
  const unread = useUnread(chat, chat.agent)
  return (
    <>
      <ChatRow chat={chat} agentId={chat.agent} plain lines compact={compact} first={first} selected={selected}
        coming={false} eased={false} act={act} onRename={setRename} revealed={revealed} onReveal={onReveal}>
        <Buddy still={!near} seed={chat.agent} hue={hue} size={compact ? 34 : 44} className="flex-none" state={away || problem ? 'offline' : busy ?? 'idle'} />
        <Words compact={compact} title={chat.title} name={tag ? `${name} · ${tag}` : name}
          at={chat.at} unread={unread} busy={busy} pinned={chat.pinned} routine={chat.routine} more={!chat.main && !chat.result}>
          {problem ?? (busy ? <Activity chat={chat} /> : chatLine({ ...chat, busy }, { said: said ?? older })?.text)}
        </Words>
      </ChatRow>
      {rename && <RenameChatSheet agent={{ id: chat.agent, name, hue }} chat={rename} onClose={() => setRename(null)}
        onRename={title => act.rename(rename, title)} />}
    </>
  )
})

function Activity({ chat }: { chat: Direct }) {
  const status = useAgentStatus(chat.agent)
  const asking = useNeedsYou().find(n => n.agentId === chat.agent && n.chatId === chat.id)?.text
  return chatLine(chat, { asking, doing: status.chatId === chat.id ? status.activity : undefined })?.text
}

/** "Nova: On it" as who said it, and what; the group's own name where nobody has. */
export function lastSaid(line: string | undefined, group: string) {
  const split = line?.indexOf(': ') ?? -1
  return split < 0 ? { name: group, line } : { name: line!.slice(0, split), line: line!.slice(split + 2) }
}

const GroupChat = memo(function GroupChat({ chat, group, compact, first, selected, onRename, onDelete }: Look & {
  chat: Room; group?: GroupRow; onRename: GroupActions['renameGroup']; onDelete: GroupActions['removeGroupChat']
}) {
  const server = homeOf(chat.id) ?? hermesOf(chat.members[0] ?? 'default')
  const near = useContext(Nearby)
  const away = useAwayOn(server)
  const problem = useUnreachable(server)
  const live = chat.live && !away && !problem
  const { name, line } = lastSaid(chat.line, chat.name)
  const row = useRef<HTMLAnchorElement>(null)
  const { open, setOpen, place, anchor, openMenu, press } = useRowMenu(row)
  const newChat = useNewGroupChat()
  const item = (
    <Link ref={row} href={`/group/${chat.id}`} draggable={false} {...(group && press)} data-open={open || undefined} data-place={chat.id} data-nav={compact ? 'chat' : undefined}
      aria-current={selected ? 'page' : undefined}
      className={cn('relative flex items-center select-none [-webkit-touch-callout:none] focus-visible:-outline-offset-2 active:bg-fill-2 data-open:bg-fill-2',
        selected ? 'bg-accent-soft' : 'hover:bg-fill-1',
        compact ? 'gap-2.5 rounded-[14px] px-2 py-[7px]' : 'gap-3 px-5 py-2.5',
        !compact && !first && 'before:absolute before:end-0 before:start-[76px] before:top-0 before:h-[0.5px] before:bg-line')}>
      <BuddyStack still={!near} hues={chat.hues} seeds={chat.members}
        states={away || problem ? chat.hues.map(() => 'offline') : undefined} size={compact ? 34 : 44} />
      <Words compact={compact} title={chat.title} at={chat.at} unread={chat.unread && !live}
        busy={live ? 'working' : undefined} name={live ? chat.name : name} more={!!group}>
        {problem ?? (live ? 'Working' : line)}
      </Words>
    </Link>
  )
  if (!group) return item
  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal>
      <Popover.Anchor virtualRef={anchor} />
      {item}
      <RowMore name={chat.title} open={open} onOpen={openMenu}
        className={cn('absolute size-8 -translate-y-1/2', compact ? 'end-0 top-[17px]' : 'end-3 top-[21px]')} />
      <RowMenu open={open} name={chat.title} roomy place={place} close={() => setOpen(false)} items={[
        { label: 'New chat', icon: <SquarePen size={18} strokeWidth={1.85} />, onSelect: () => void newChat(chat.id) },
        { label: 'Rename group', icon: <PencilLine size={18} strokeWidth={1.85} />, onSelect: () => onRename(group) },
        // As in Group info: one chat of several goes by itself, and the last takes the group with it.
        { label: group.chats.length > 1 ? 'Delete chat' : 'Delete group', icon: <Trash2 size={18} strokeWidth={1.85} />,
          danger: true, onSelect: () => onDelete(group, chat.id) },
      ]} />
    </Popover.Root>
  )
})

export function Words({ compact, title, name, at, unread, busy, pinned, routine, more, children }: {
  compact: boolean; name: string; unread: boolean; more?: boolean; children: ReactNode
} & Pick<AgentChat, 'title' | 'at' | 'busy' | 'pinned' | 'routine'>) {
  const waiting = busy === 'waiting'
  const time = useClock(() => at && new Date(at).toDateString() === new Date().toDateString() ? clockTime(at) : rowTime(at, { shelved: !pinned }))
  return (
    <span className="min-w-0 flex-1">
      <span className="flex items-baseline gap-2">
        <span className={cn('min-w-0 flex-1 truncate tracking-[-0.011em]', compact ? 'text-subhead leading-5' : 'text-body leading-[22px]',
          unread || waiting ? 'font-semibold' : 'font-medium')}>{title}</span>
        <span className={cn('flex flex-none items-baseline gap-1 tabular-nums text-ink-3', compact ? 'text-caption' : 'text-footnote',
          more && '[@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-has-[[data-open]]:opacity-0 group-has-[button:focus-visible]:opacity-0')}>
          {pinned && <PinMark className="self-center" />}
          {routine && <RoutineMark />}
          <span className={cn(unread && 'text-accent')}>{time}</span>
        </span>
      </span>
      <span className="flex items-center gap-2">
        <span className={cn('min-w-0 flex-1 truncate text-ink-2', compact ? 'text-footnote leading-[18px]' : 'text-subhead leading-[21px]')}>
          <span className={cn(unread && 'text-ink')}>{name}</span>
          {children && <><span className="text-ink-3"> · </span>
            <span className={cn(waiting ? 'font-medium text-accent' : busy ? 'text-shimmer' : unread && 'text-ink')}>{children}</span></>}
        </span>
        {(waiting || unread) && <span role="img" aria-label={waiting ? 'Needs you' : 'New messages'}
          className={cn('flex-none rounded-full', compact ? 'size-2' : 'size-2.5', 'bg-accent')} />}
      </span>
    </span>
  )
}

export function FeedSkeleton({ compact }: { compact: boolean }) {
  return (
    <div role="status" className={compact ? 'px-4 pt-2' : 'px-5 pt-3'}>
      <span className="sr-only">Loading chats</span>
      <div className={cn('flex items-center', compact ? 'h-[18px]' : 'h-5')}>
        <Skeleton className="h-3 w-12 rounded-full" />
      </div>
      {[60, 72, 52, 68].map(width => (
        <div key={width} className={cn('flex items-center', compact ? 'gap-2.5 py-[7px]' : 'gap-3 py-2.5')}>
          <Skeleton className={cn('flex-none rounded-full', compact ? 'size-[34px]' : 'size-11')} />
          <div className={cn('flex flex-1 flex-col justify-center gap-2', compact ? 'h-[38px]' : 'h-11')}>
            <Skeleton className="h-3 rounded-full" style={{ width: width + '%' }} />
            <Skeleton className="h-2.5 w-4/5 rounded-full" />
          </div>
        </div>
      ))}
    </div>
  )
}
