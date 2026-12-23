import { isValidElement, memo, type ComponentProps, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { MoreChats, type Paging } from './pages'
import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion } from 'motion/react'
import { Link } from 'wouter'
import { navigate } from '@/lib/transitions'
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  Clock,
  PencilLine,
  Pin,
  PinOff,
  Trash2,
  type LucideIcon,
} from 'lucide-react'
import { Sheet } from '@/ui/sheet'
import { SwipeAction, useSwipe, type Side, type SwipeOption } from '@/ui/swipe'
import { Skeleton } from '@/ui/skeleton'
import { cn } from '@/lib/cn'
import { useMedia, usePrefersReducedMotion } from '@/lib/use-media'
import { sourceLabel, type Agent } from '@/state/agents'
import { useOlderLines, useSaidList, type Said } from '@/state/said'
import { useAgentStatus, useNeedsYou } from '@/state/status'
import { SearchField } from '@/features/search/search-field'
import { useToday } from '@/features/chat/times'
import { useTimeLabel } from '@/features/home/time'
import { DAY_NAMES, byDay, rowTime } from '@/features/home/days'
import { chatLine, lineState, type ChatLine, type LineState } from '@/features/home/chat-line'
import { Nearby, useNearby } from '@/features/home/nearby'
import { RowMenu, RowMore, useRowMenu } from '@/features/home/row-menu'
import { agentOrder, useArchivedChats, useChatActions, useUnread, type AgentChat, type ChatActions } from './chats'
import { useProjectOption } from '@/features/projects/menu'
import { RenameChatSheet } from './rename-chat'

// Every chat with this agent: the main chat first, then the ones you've
// pinned, then the most recently active, each with when it last moved, as the
// roster says it. A routine's line is labelled and says what it found.
// Swipe right to pin a chat, left to archive it; touch and hold (or
// right-click, or its "…") for Rename and Delete too. Archived chats wait in a
// row of their own at the end. With more than a handful, a search narrows them.
//
// Two looks. On the agent's page the chats are one card. On Home (`plain`)
// they're the page itself: open rows, edge to edge, shelved by day, each in
// two lines, its name and where it stands (features/home/chat-line.ts), every
// row the same height whether or not it has a second line, so the list keeps
// one rhythm. A second line settles once: while the last thing said is on its
// way its place is kept, and it fades in there; where it can't be had at all
// (a Murmur server from before it kept them) a row is its name alone, in the
// middle of the row. The Archived sheet's rows are those two lines too, in a
// card and in one list.
//
// A list can be hundreds of chats long, and something on the page changes every few seconds (an agent
// takes a step, Hermes is asked again, a minute passes). So a row is drawn again only when what it shows
// has: it's handed the chat itself, kept the same until it changes (chats.ts), and makes its own menu and
// swipes of it. The clock and the wrapper that glides to a new position update separately.

const SEARCH_FROM = 8

/** A row of the list: a chat, or the name of the shelf the chats under it are on. */
type Item =
  | { label: string }
  | {
      chat: AgentChat
      /** The first under its label: no hairline above it. */
      first: boolean
      /** Under a day's name, which has said the day. */
      shelved: boolean
    }

type Props = {
  agent: Agent
  chats?: AgentChat[]
  compact?: boolean
  openChatId?: string
  paging?: Paging
  pending: boolean
  failed: boolean
  onRetry: () => void
  /** Whether this Hermes keeps pins and archives. */
  filing?: boolean
  /** Off where the page itself is the list of chats. */
  heading?: boolean
  /** Home's look: open two-line rows, edge to edge and shelved by day, with no card around them. */
  plain?: boolean
  /** The Archived sheet's list: no pins, and each can go back. */
  archived?: boolean
  /** There are chats, only not here (they're all in projects): the list needn't say there are none. */
  elsewhere?: boolean
  /** Opening a chat from here (the Archived sheet closes). */
  onOpen?: () => void
}

export const ChatList = memo(function ChatList({
  agent,
  chats,
  pending,
  failed,
  onRetry,
  filing = false,
  heading = true,
  plain = false,
  archived = false,
  elsewhere = false,
  paging,
  compact,
  openChatId,
  onOpen,
}: Props) {
  const [query, setQuery] = useState('')
  const [revealed, setRevealed] = useState<{ id: string; side: Side } | null>(null)
  const [renaming, setRenaming] = useState<AgentChat | null>(null)
  const [archive, setArchive] = useState(false)
  const touch = useMedia('(pointer: coarse)')
  const act = useChatActions(agent.id)
  const stored = useArchivedChats(filing && !archived ? agent.id : undefined).data

  const ordered = useMemo(() => chats && !archived ? agentOrder(chats) : chats, [chats, archived])
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q || !ordered) return ordered
    return ordered.filter((c) => `${c.title} ${c.preview}`.toLowerCase().includes(q))
  }, [ordered, query])

  // Two lines a row, on Home and in Archived; the agent's page keeps its card of chats as it was.
  const lines = plain || archived
  const older = useOlderLines(new Map([[agent.id, lines && !archived ? chats?.length ?? 0 : 0]])).get(agent.id)
  const { said, coming } = useSaidList(lines ? agent.id : undefined)
  // A name glides when its line comes or goes later on. Not as the list first settles: an older server's
  // answer would send every name to the middle of its row at once.
  const [eased, setEased] = useState(false)
  useEffect(() => {
    if (coming) return
    const frame = requestAnimationFrame(() => setEased(true))
    return () => cancelAnimationFrame(frame)
  }, [coming])
  // Home's chats sit on shelves: what's kept at the top, then by day. A search's matches are one list.
  const shelves = plain && !archived && !query.trim()
  const today = useToday()
  const items = useMemo((): Item[] => {
    if (!shown) return []
    if (!shelves) return shown.map((chat, i) => ({ chat, first: i === 0, shelved: false }))
    const kept = shown.filter((c) => c.main || c.pinned)
    const out: Item[] = []
    // With nothing pinned the main chat simply leads, under no name of its own.
    if (kept.some((c) => !c.main)) out.push({ label: 'Pinned' })
    kept.forEach((chat, i) => out.push({ chat, first: i === 0, shelved: false }))
    // (By `today`, which changes at midnight: the shelves are this device's days, laid out again when the day turns.)
    const rest = shown.filter((c) => !c.main && !c.pinned)
    for (const { day, items } of byDay(rest, today)) {
      out.push({ label: DAY_NAMES[day] })
      items.forEach((chat, i) => out.push({ chat, first: i === 0, shelved: true }))
    }
    return out
  }, [shown, shelves, today])

  const reveal = useCallback((id: string, side: Side | null) => setRevealed(side ? { id, side } : null), [])

  // A swiped-open row closes when the list scrolls, as it would anywhere.
  useEffect(() => {
    if (!revealed) return
    const close = () => setRevealed(null)
    document.addEventListener('scroll', close, { capture: true, passive: true, once: true })
    return () => document.removeEventListener('scroll', close, { capture: true })
  }, [revealed])

  const swipeHint = archived
    ? ''
    : filing
      ? 'Swipe left to archive a chat, or right to pin it.'
      : 'Swipe left on a chat to delete it.'

  return (
    <section
      aria-labelledby={heading ? 'agent-chats' : undefined}
      aria-label={heading ? undefined : archived ? 'Archived chats' : 'Chats'}
    >
      {heading && (
        <h2 id="agent-chats" className="mb-2 flex items-baseline justify-between px-4 text-footnote font-medium text-ink-2">
          Chats
          {!!ordered?.length && <span className="tabular-nums text-ink-3">{ordered.length}</span>}
        </h2>
      )}
      {/* (Home has its Search at the foot of the screen, over every chat: a second field here would be one too many.) */}
      {(!plain || archived) && (!!query || (ordered?.length ?? 0) > SEARCH_FROM) && (
        <SearchField
          value={query}
          onValueChange={setQuery}
          placeholder={archived ? 'Search archived chats' : `Search ${agent.name}’s chats`}
          className={plain ? 'mb-2' : 'mb-3'}
          onKeyDown={(e) => e.key === 'Escape' && setQuery('')}
        />
      )}
      {pending ? (
        lines ? (
          <LinesSkeleton plain={plain} compact={compact} />
        ) : (
          <div role="status" className="list-group overflow-hidden rounded-xl bg-fill-1">
            <span className="sr-only">Loading chats</span>
            {[58, 74, 46].map((w, i) => (
              <div key={i} className="py-2.5 ps-4">
                <span className="flex h-6 items-center">
                  <Skeleton className="h-3.5 rounded-full" style={{ width: `${w}%` }} />
                </span>
                <span className="flex h-4.5 items-center">
                  <Skeleton className="h-2.5 w-20 rounded-full" />
                </span>
              </div>
            ))}
          </div>
        )
      ) : failed && !ordered ? (
        <div className={cn('text-center', plain ? plainNote : cardNote)}>
          <p className="text-subhead text-ink-2">Can’t load chats right now.</p>
          <button type="button" onClick={() => onRetry()} className="pressable mt-1 text-subhead font-medium text-accent">
            Try again
          </button>
        </div>
      ) : !ordered?.length ? !elsewhere && (
        <p className={cn('text-center text-subhead text-ink-3', plain ? plainNote : cardNote)}>
          {archived ? 'No archived chats.' : 'No chats yet. Say hello to start one.'}
        </p>
      ) : !shown?.length ? paging?.more ? null : (
        <p className={cn('text-center text-subhead text-ink-3', plain ? plainNote : cardNote)}>
          No chats match “{query.trim()}”.
        </p>
      ) : (
        <ul
          className={cn('isolate overflow-hidden', compact ? '-mx-2' : plain ? '-mx-5' : 'rounded-xl bg-fill-1')}
          // With a row swiped open, a tap anywhere else in the list just closes it.
          onClickCapture={(e) => {
            if (!revealed || (e.target as Element).closest('[data-swipe-action]')) return
            e.preventDefault()
            e.stopPropagation()
            setRevealed(null)
          }}
        >

          <AnimatePresence initial={false} presenceAffectsLayout={false}>
            {items.map((item, position) =>
              'label' in item ? (
                <ShelfLabel key={`shelf:${item.label}`} order={position} compact={compact}>
                  {item.label}
                </ShelfLabel>
              ) : (
                <RowPosition key={item.chat.id} position={position}>
                <ChatRow
                  agentId={agent.id}
                  chat={item.chat}
                  compact={compact}
                  selected={item.chat.id === openChatId}
                  plain={plain}
                  lines={lines}
                  first={item.first}
                  shelved={item.shelved}
                  said={said[item.chat.id] ?? older?.[item.chat.id]}
                  coming={coming}
                  eased={eased}
                  act={act}
                  filing={filing}
                  onRename={setRenaming}
                  revealed={revealed?.id === item.chat.id ? revealed.side : null}
                  onReveal={reveal}
                  onOpen={onOpen}
                />
                </RowPosition>
              ),
            )}
          </AnimatePresence>
        </ul>
      )}
      <MoreChats paging={paging} searching={!!query.trim()} />
      {touch && swipeHint && (ordered?.length ?? 0) > 1 && !query && (
        <p className={cn('mt-2 text-footnote text-ink-3', plain ? 'hidden' : 'px-4')}>{swipeHint}</p>
      )}
      {!!stored?.length && !query && (
        <ArchivedRow count={stored.length} plain={plain} onOpen={() => setArchive(true)} />
      )}

      {!archived && filing && <ArchivedSheet agent={agent} open={archive} onOpenChange={setArchive} />}
      <RenameChatSheet
        agent={agent}
        chat={renaming}
        onClose={() => setRenaming(null)}
        onRename={(title) => act.rename(renaming!, title)}
      />
    </section>
  )
})

// ── What you can do to a chat ────────────────────────────────────────────────

export type ChatOption = { label: string; icon: LucideIcon; run: () => void; danger?: boolean }
type Swipe = ChatOption & Pick<SwipeOption, 'tone' | 'removes'>
type Options = { menu: ChatOption[]; leading?: Swipe; trailing?: Swipe }

/**
 * A chat's menu, in order, and its swipes: right to pin, left to archive (or
 * back out of Archived). The main chat is shared with Hermes Desktop and stays
 * put; a routine's line is the routine's, and a run you've replied in can only
 * go. Without pins and archives (an older Hermes), left deletes, as it did.
 * `leave` goes elsewhere first, from the chat that's archived or deleted.
 */
export function chatOptions(
  chat: AgentChat,
  act: ChatActions,
  { filing, rename, leave }: { filing: boolean; rename: (chat: AgentChat) => void; leave?: () => void },
): Options {
  if (chat.main || chat.result) return { menu: [] }
  const remove: ChatOption = {
    label: 'Delete',
    icon: Trash2,
    run: () => {
      leave?.()
      act.remove(chat)
    },
    danger: true,
  }
  const deletes: Swipe = { ...remove, tone: 'danger', removes: true }
  if (chat.routine) return { menu: [remove], trailing: deletes }
  const name: ChatOption = { label: 'Rename', icon: PencilLine, run: () => rename(chat) }
  if (chat.archived) {
    const back: ChatOption = { label: 'Unarchive', icon: ArchiveRestore, run: () => void act.unarchive(chat) }
    return { menu: [back, name, remove], trailing: { ...back, tone: 'accent', removes: true } }
  }
  if (!filing) return { menu: [name, remove], trailing: deletes }
  const pin: ChatOption = chat.pinned
    ? { label: 'Unpin', icon: PinOff, run: () => void act.pin(chat, false) }
    : { label: 'Pin', icon: Pin, run: () => void act.pin(chat, true) }
  const archive: ChatOption = {
    label: 'Archive',
    icon: Archive,
    run: () => {
      leave?.()
      void act.archive(chat)
    },
  }
  return {
    menu: [pin, name, archive, remove],
    leading: { ...pin, tone: 'warning', removes: false },
    trailing: { ...archive, tone: 'accent', removes: true },
  }
}

export const RowPosition = memo(function RowPosition({ position, children, windowed }: { position: number; children: React.ReactNode; windowed?: boolean }) {
  const { near, watch, wake } = useNearby(position < 16)
  const active = !windowed || near
  const reduce = usePrefersReducedMotion()
  return (
    <motion.li
      ref={windowed ? watch : undefined}
      onPointerDownCapture={active ? undefined : wake}
      onFocusCapture={active ? undefined : wake}
      layout={reduce || !active ? false : 'position'}
      layoutDependency={position}
      initial={active && { opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
      transition={{ duration: reduce ? 0.12 : 0.14, layout: { type: 'spring', stiffness: 420, damping: 40 } }}
      className="group relative overflow-hidden"
    >
      {windowed ? <Nearby.Provider value={near}>{children}</Nearby.Provider> : children}
    </motion.li>
  )
}, (a, b) => {
  // Lists recreate the child elements each time a page or a line changes.
  // Leave the motion wrapper alone when the row and its position stayed put.
  if (a.position !== b.position || a.windowed !== b.windowed) return false
  const x = a.children
  const y = b.children
  if (!isValidElement<Record<string, unknown>>(x) || !isValidElement<Record<string, unknown>>(y)) return x === y
  const keys = Object.keys(x.props)
  return x.type === y.type && x.key === y.key && keys.length === Object.keys(y.props).length &&
    keys.every(k => Object.hasOwn(y.props, k) && Object.is(x.props[k], y.props[k]))
})

export const ChatRow = memo(function ChatRow({
  agentId,
  chat,
  plain,
  lines,
  first,
  shelved,
  said,
  coming,
  eased,
  act,
  filing,
  onRename,
  revealed,
  compact,
  short,
  selected,
  children,
  onReveal: reveal,
  onOpen,
}: {
  /** Whose chat it is, and their colour: not the agent itself, which changes whenever any of its chats moves. */
  agentId: string
  chat: AgentChat
  plain?: boolean
  /** Two lines: its name, and where it stands. */
  lines?: boolean
  first?: boolean
  shelved?: boolean
  said?: Said
  /** The last thing said is still on its way: a row without a line keeps its place. */
  coming: boolean
  /** The list's lines have settled: from here on a name glides when its line comes or goes. */
  eased: boolean
  act: ChatActions
  filing: boolean
  onRename: (chat: AgentChat) => void
  revealed: Side | null
  compact?: boolean
  /** One line, under its agent's name in By agent. */
  short?: boolean
  selected?: boolean
  children?: React.ReactNode
  onReveal: (id: string, side: Side | null) => void
  onOpen?: () => void
}) {
  const near = useContext(Nearby)
  const { menu, leading, trailing } = useMemo(
    () => chatOptions(chat, act, { filing, rename: onRename,
      leave: selected ? () => navigate(act.away(chat), { replace: true }) : undefined }),
    [chat, act, filing, onRename, selected],
  )
  const onReveal = useCallback((side: Side | null) => reveal(chat.id, side), [reveal, chat.id])
  const via = !chat.routine && sourceLabel(chat.source)
  const unread = useUnread(chat, agentId)
  const line = lines ? chatLine(chat, { said }) : undefined
  const stands = lineState(line, coming)
  const { row, x, armed, dragged, run, drag } = useSwipe<HTMLDivElement>({ leading, trailing, revealed, onReveal })
  const { open, setOpen, place, anchor, openMenu, press } = useRowMenu(row)

  // (Its projects are only asked about once its menu has been.)
  const opened = useRef(false)
  if (open) opened.current = true

  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal>
      <Popover.Anchor virtualRef={anchor} />
      <div ref={row}>
        {/* Above the sliding row, inset to the text like every grouped list; none above the first under a label. */}
        <span
          aria-hidden
          className={cn(
            'pointer-events-none absolute top-0 z-10 h-[0.5px]',
            lines ? first && 'hidden' : 'group-first:hidden',
            compact || short ? 'hidden' : children ? 'start-[76px] end-0 bg-line' : plain ? 'start-5 end-0 bg-line' : 'end-0 start-4 bg-line-strong',
          )}
        />
        {(near || revealed) && leading && (
          <SwipeAction
            side="leading"
            action={leading}
            x={x}
            armed={armed === 'leading'}
            shown={revealed === 'leading'}
            short={short}
            onPress={() => run('leading')}
          />
        )}
        {(near || revealed) && trailing && (
          <SwipeAction
            side="trailing"
            action={trailing}
            x={x}
            armed={armed === 'trailing'}
            shown={revealed === 'trailing'}
            short={short}
            onPress={() => run('trailing')}
          />
        )}

        <motion.div
          {...drag}
          className={cn(
            'relative flex items-center',
            compact && 'rounded-[14px] overflow-hidden',
            selected ? 'bg-accent-soft' : plain ? 'bg-bg' : 'bg-elevated [background-image:linear-gradient(var(--fill-1),var(--fill-1))]',
            // One fill for the whole row, its "…" included, under its contents.
            'before:pointer-events-none before:absolute before:inset-0 before:transition-colors before:duration-150',
            'hover:before:bg-fill-1 has-[a:active]:before:bg-fill-2',
            open && 'before:bg-fill-2 hover:before:bg-fill-2',
          )}
        >
          <Link
            data-place={chat.id}
            aria-current={selected ? 'page' : undefined}
            data-nav={compact ? 'chat' : undefined}
            href={`/chat/${agentId}/${chat.id}`}
            draggable={false}
            {...(menu.length ? press : {})}
            onPointerDown={(e) => {
              dragged.current = false
              if (menu.length) press.onPointerDown(e)
            }}
            onClick={(e) => {
              if (menu.length) press.onClick(e)
              // A swipe, or a tap on a row showing its action, never opens the chat.
              if (dragged.current || revealed) {
                e.preventDefault()
                if (revealed && !dragged.current) onReveal(null)
              }
              dragged.current = false
              if (!e.defaultPrevented) onOpen?.()
            }}
            className={cn(
              'relative flex min-w-0 flex-1 items-center text-start select-none [-webkit-touch-callout:none] focus-visible:-outline-offset-2',
              short
                ? 'ps-[68px] pe-5 py-[5px] [@media(pointer:coarse)]:min-h-[44px] [@media(pointer:coarse)]:py-[11px]'
                : compact ? 'gap-2.5 px-2 py-[7px]' : plain ? 'gap-3 px-5 py-2.5' : lines ? 'gap-3 px-4 py-2.5' : 'min-h-15 gap-3 px-4 py-2.5',
              !plain && menu.length > 0 && '[@media(hover:hover)]:pe-2',
            )}
          >
            {children ?? (lines ? (
              <Lines
                compact={compact}
                agentId={agentId}
                chat={chat}
                line={line}
                stands={stands}
                eased={eased}
                unread={unread}
                via={via}
                shelved={shelved}
                // On Home the "…" floats over the row's end, and the time steps aside for it.
                more={!!plain && menu.length > 0}
              />
            ) : (
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-2">
                  <span
                    title={chat.title}
                    className={cn('min-w-0 flex-1 truncate text-body', unread && 'font-semibold', busyTitle(chat))}
                  >
                    {chat.title}
                    <BusyLabel chat={chat} />
                  </span>
                  {unread && (
                    <span role="img" aria-label="New messages" className="size-2 flex-none self-center rounded-full bg-accent" />
                  )}
                </span>
                <span className="flex min-w-0 items-center gap-1 text-footnote text-ink-3">
                  {chat.pinned && <PinMark />}
                  {chat.routine && <span className="flex-none font-medium text-accent">Routine ·</span>}
                  <span className="flex-none">
                    <When at={chat.at} />
                  </span>
                  {via && <span className="flex-none">· via {via}</span>}
                  {/* The main chat's title says what it is, and a routine's who it is; what was said tells them apart. */}
                  {(chat.main || chat.result || chat.reported) && chat.preview && (
                    <span className="min-w-0 truncate">· {chat.preview}</span>
                  )}
                </span>
              </span>
            ))}
          </Link>
          {menu.length > 0 && (
            <RowMore
              name={chat.title}
              open={open}
              onOpen={openMenu}
              className={cn(
                // Over the time, which is on the first line (or the only one, in the middle of the row).
                short
                  ? 'absolute end-3.5 top-1/2 size-7 -translate-y-1/2'
                  : plain
                    ? cn('absolute size-8 -translate-y-1/2', compact ? 'end-0 top-[17px]' : 'end-3 top-[21px]', !children && stands === 'none' && 'top-1/2')
                    : 'relative me-2 size-9',
                revealed && 'invisible',
              )}
            />
          )}
        </motion.div>
      </div>
      {menu.length > 0 && opened.current && (
        <ChatRowMenu agentId={agentId} chat={chat} menu={menu} open={open} place={place} close={() => setOpen(false)} />
      )}
    </Popover.Root>
  )
})

function ChatRowMenu({ agentId, chat, menu, ...rest }: {
  agentId: string; chat: AgentChat; menu: ChatOption[]
} & Pick<ComponentProps<typeof RowMenu>, 'open' | 'place' | 'close'>) {
  const project = useProjectOption(agentId, chat)
  // What puts it away (Archive, Delete) stays at the end.
  const at = menu.findIndex((o) => o.icon === PencilLine) + 1
  const icon = (Icon: LucideIcon) => <Icon size={18} strokeWidth={1.85} />
  return (
    <RowMenu {...rest} name={chat.title} roomy items={[
      ...menu.slice(0, at).map((o) => ({ label: o.label, icon: icon(o.icon), onSelect: o.run, danger: o.danger })),
      ...(project ? [project] : []),
      ...menu.slice(at).map((o) => ({ label: o.label, icon: icon(o.icon), onSelect: o.run, danger: o.danger })),
    ]} />
  )
}

/** When a chat last moved, kept true by itself: "38m" is "39m" a minute on, and only these words are drawn again. */
function When({ at, shelved }: { at: number; shelved?: boolean }) {
  return useTimeLabel(() => rowTime(at, { shelved }))
}

/** Pinned: a small tilted pin, as the chat's first word of detail. */
export function PinMark({ className }: { className?: string }) {
  return (
    <Pin
      size={11}
      strokeWidth={2.5}
      role="img"
      aria-label="Pinned"
      className={cn('flex-none rotate-45 fill-current', className)}
    />
  )
}

export function RoutineMark() {
  return <Clock size={12} strokeWidth={2.2} role="img" aria-label="Routine" className="flex-none self-center text-accent" />
}

/** The name of a shelf of chats ("Today"), on the rows' own line. It comes and goes with its chats. */
const ShelfLabel = memo(function ShelfLabel({ children, order, compact }: { children: string; order: number; compact?: boolean }) {
  const reduce = usePrefersReducedMotion()
  return (
    <motion.li
      layout={reduce ? false : 'position'}
      layoutDependency={order}
      role="presentation"
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={reduce ? { opacity: 0 } : { opacity: 0, height: 0 }}
      transition={{ duration: reduce ? 0.12 : 0.14, layout: { type: 'spring', stiffness: 420, damping: 40 } }}
      className="overflow-hidden"
    >
      {/* (No room above the first: whatever is over the list keeps its own.) */}
      <h2 className={cn('pt-3 pb-0.5 font-semibold text-ink-3 [li:first-child>&]:pt-0', compact ? 'px-2 text-caption' : 'px-5 text-footnote')}>{children}</h2>
    </motion.li>
  )
})

/**
 * A row in two lines: its name and when it last moved, then where it stands
 * (features/home/chat-line.ts). Hermes only keeps a chat's opening words, so
 * the last thing said comes from Murmur's own reading of the chat (state/said.ts)
 * and can arrive a moment after the row. While it's on its way (`stands` is
 * `coming`) the line's place is kept and it fades in there, so the row settles
 * once and nothing moves. A row that has no line to come (`none`) is its name
 * alone, in the middle of a row just as tall; should one come later (the agent
 * starts working there), the name glides up as the line fades in.
 * `more`: with a pointer, the time steps aside for the "…".
 */
function Lines({
  compact,
  agentId,
  chat,
  line,
  stands,
  eased,
  unread,
  via,
  shelved,
  more,
}: {
  agentId: string
  chat: AgentChat
  compact?: boolean
  line: ChatLine | undefined
  stands: LineState
  eased: boolean
  unread: boolean
  via: string | false | undefined
  shelved?: boolean
  more: boolean
}) {
  const reduce = usePrefersReducedMotion()
  const waiting = line?.kind === 'waiting'
  const alone = stands === 'none'
  // The name and the line change places one after the other, never through each other: the name in the
  // middle of the row stands where the line's top half goes. A line that arrives waits for the name to
  // have all but left (it's most of the way up in a tenth of a second); a name left alone waits the fifth
  // of a second its line takes to fade before it comes down.
  const was = useRef(stands)
  useEffect(() => {
    was.current = stands
  })
  const makesRoom = eased && was.current === 'none'
  return (
    <span className="min-w-0 flex-1">
      <span
        className={cn(
          'flex min-w-0 items-baseline gap-2',
          eased && 'transition-transform duration-300 ease-[var(--ease-out)] motion-reduce:transition-none',
          // Half the second line's height: the middle of the row.
          alone && (compact ? 'translate-y-[9px] delay-200' : 'translate-y-[0.65625rem] delay-200'),
        )}
      >
        <span
          title={chat.title}
          className={cn(
            'min-w-0 flex-1 truncate tracking-[-0.011em]',
            compact ? 'text-subhead leading-5' : 'text-body leading-5.5',
            unread || waiting ? 'font-semibold' : 'font-medium',
          )}
        >
          {chat.title}
        </span>
        <span
          className={cn(
            // Its words set the baseline; the small marks before them centre on it.
            'flex max-w-[60%] flex-none items-baseline gap-1 tabular-nums text-ink-3 transition-opacity',
            compact ? 'text-caption' : 'text-footnote',
            more &&
              '[@media(hover:hover)]:group-hover:opacity-0 [@media(hover:hover)]:group-has-[[data-open]]:opacity-0 group-has-[button:focus-visible]:opacity-0',
          )}
        >
          {chat.pinned && <PinMark className="self-center" />}
          {via && <span className="min-w-0 truncate">via {via} ·</span>}
          {chat.routine && <RoutineMark />}
          <span className={cn('flex-none', unread && 'font-medium text-accent')}>
            {/* A chat it's working in is held where it was in the list, but what's happening there is now.
                So is one waiting on you: Hermes moves its time on every minute it waits, and none of them is news. */}
            {chat.busy ? 'now' : <When at={chat.at} shelved={shelved} />}
          </span>
        </span>
        {alone && unread && <UnreadDot compact={compact} />}
      </span>
      <span className={cn('flex items-center gap-2', compact ? 'h-[18px] text-footnote leading-[18px]' : 'h-5.25 text-subhead leading-5.25')}>
        {/* One line at a time; a new one fades in over the one it replaces. */}
        <span className="relative h-full min-w-0 flex-1">
          <AnimatePresence initial={false}>
            {line && (
              <motion.span
                // (What it's doing changes with every step, in a crossfade of its own.)
                key={line.kind === 'working' || waiting ? line.kind : `${line.kind}:${line.text}`}
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                // (Leaving never waits: said here, or a line that arrived late would leave late too.)
                exit={{ opacity: 0, transition: { duration: reduce ? 0.12 : 0.2, ease: 'easeOut' } }}
                transition={{ duration: reduce ? 0.12 : 0.22, ease: 'easeOut', delay: !reduce && makesRoom ? 0.1 : 0 }}
                className="absolute inset-0 flex items-center gap-2"
              >
                {line.kind === 'working' ? (
                  <Doing agentId={agentId} chat={chat} />
                ) : waiting ? (
                  <Asking agentId={agentId} chat={chat} />
                ) : (
                  <span title={line.text} className={cn(lineText, 'text-ink-2')}>
                    {line.text}
                  </span>
                )}
              </motion.span>
            )}
          </AnimatePresence>
        </span>
        {waiting ? (
          <UnreadDot compact={compact} waiting />
        ) : (
          !alone && unread && <UnreadDot compact={compact} />
        )}
      </span>
    </span>
  )
}

const lineText = 'block min-w-0 flex-1 truncate'

function UnreadDot({ compact, waiting }: { compact?: boolean; waiting?: boolean }) {
  return <span role="img" aria-label={waiting ? 'Needs you' : 'New messages'}
    className={cn('flex-none self-center rounded-full bg-accent', compact ? 'size-2' : 'size-2.5')} />
}

/**
 * What the agent is doing in this chat right now. Only a row it's
 * working in listens for this (it changes with every step, and the list holds many rows).
 */
function Doing({ agentId, chat }: { agentId: string; chat: AgentChat }) {
  const status = useAgentStatus(agentId)
  // The agent's own words are about one chat: this one, or it's simply working here too.
  const doing = status.chatId === chat.id && status.state !== 'waiting' ? status.activity : undefined
  const { text } = chatLine(chat, { doing })!
  return (
    <>
      <span className="relative h-full min-w-0 flex-1">
        <AnimatePresence initial={false}>
          <motion.span
            key={text}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.15, ease: 'easeOut' }}
            className="absolute inset-0 flex items-center"
          >
            <span className={cn(lineText, 'text-shimmer')}>{text}</span>
          </motion.span>
        </AnimatePresence>
      </span>
    </>
  )
}

/**
 * What the agent needs from you in this chat, in the words Needs you uses for it: what it asks, where
 * that's known (a chat open on this device), and "Waiting for your answer" from the first where it isn't.
 */
function Asking({ chat, agentId }: { chat: AgentChat; agentId: string }) {
  const asking = useNeedsYou().find(n => n.agentId === agentId && n.chatId === chat.id)?.text
  const { text } = chatLine(chat, { asking })!
  return (
    <span title={text} className={cn(lineText, 'font-medium text-accent')}>
      {text}
    </span>
  )
}

// A line in the list's place (nothing yet, nothing matching): in the card, or on the page where there's none.
const cardNote = 'rounded-xl bg-fill-1 px-4 py-6'
const plainNote = 'px-4 py-8'

export function LinesSkeleton({ plain, compact }: { plain: boolean; compact?: boolean }) {
  const widths = [58, 74, 46]
  return (
    <div
      role="status"
      className={cn('animate-fade motion-safe:[animation-delay:120ms]', !plain && 'overflow-hidden rounded-xl bg-fill-1')}
    >
      <span className="sr-only">Loading chats</span>
      {plain && (
        <span className={cn('flex items-start', compact ? 'h-[18px]' : 'h-5')}>
          <Skeleton className="mt-1 h-2.5 w-11 rounded-full" />
        </span>
      )}
      {widths.map((w, i) => (
        <div key={i} className={cn('relative', compact ? 'py-[7px]' : 'py-2.5', !plain && 'px-4')}>
          {!compact && i > 0 && (
            <span
              aria-hidden
              className={cn('absolute top-0 end-0 h-[0.5px]', plain ? 'start-0 bg-line' : 'start-4 bg-line-strong')}
            />
          )}
          <span className={cn('flex items-center justify-between gap-6', compact ? 'h-5' : 'h-5.5')}>
            <Skeleton className="h-3.5 rounded-full" style={{ width: `${w}%` }} />
            <Skeleton className="h-2.5 w-10 flex-none rounded-full opacity-60" />
          </span>
          <span className={cn('flex items-center', compact ? 'h-[18px]' : 'h-5.25')}>
            <Skeleton className="h-2.5 rounded-full opacity-60" style={{ width: `${Math.min(92, w + 22)}%` }} />
          </span>
        </div>
      ))}
    </div>
  )
}

/** A title while the agent works in its chat: aglow, or in its colour while it waits on you. */
const busyTitle = (chat: AgentChat) =>
  chat.busy === 'working' ? 'text-shimmer' : chat.busy === 'waiting' ? 'font-medium text-accent' : undefined

function BusyLabel({ chat }: { chat: AgentChat }) {
  if (!chat.busy) return null
  return <span className="sr-only">{chat.busy === 'waiting' ? ', needs you' : ', working'}</span>
}

/** The way into Archived, after the chats. */
function ArchivedRow({ count, plain, onOpen }: { count: number; plain: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-haspopup="dialog"
      className={cn(
        'relative flex items-center gap-3 text-start transition-colors select-none focus-visible:-outline-offset-2',
        plain
          ? '-mx-5 mt-2 flex min-h-13 px-5 text-ink-2 hover:bg-fill-1 active:bg-fill-2'
          : 'mt-3 min-h-12 w-full rounded-xl bg-fill-1 px-4 hover:bg-fill-2 active:bg-fill-3',
      )}
      style={plain ? { width: 'calc(100% + 2.5rem)' } : undefined}
    >
      {/* Under the last chat, inset like the rows'. */}
      {plain && <span aria-hidden className="pointer-events-none absolute inset-x-5 top-0 h-[0.5px] bg-line" />}
      <Archive size={18} strokeWidth={1.85} aria-hidden className="flex-none text-ink-3" />
      <span className="min-w-0 flex-1 truncate text-body">Archived</span>
      <span className="flex-none text-subhead text-ink-3 tabular-nums">{count}</span>
      <ChevronRight size={18} aria-hidden className="-me-1.5 flex-none text-ink-3 rtl:rotate-180" />
    </button>
  )
}

/** The agent's archived chats: open one, or swipe it back among the rest. */
function ArchivedSheet({
  agent,
  open,
  onOpenChange,
}: {
  agent: Agent
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  const list = useArchivedChats(agent.id)
  const close = useCallback(() => onOpenChange(false), [onOpenChange])
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Archived" width={480}>
      <div className="hue-scope pb-2" style={{ '--hue': agent.hue } as CSSProperties}>
        <ChatList
          agent={agent}
          chats={list.data}
          pending={list.isPending}
          failed={list.isError}
          onRetry={list.refetch}
          heading={false}
          archived
          onOpen={close}
        />
        <p className="mt-2 px-4 text-footnote text-pretty text-ink-3">
          Archived chats stay out of your list. Search still finds them, and {agent.name} still remembers them.
        </p>
      </div>
    </Sheet>
  )
}
