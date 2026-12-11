import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion } from 'motion/react'
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react'
import { Link, useLocation } from 'wouter'
import { toast } from 'sonner'
import { useQueryClient } from '@tanstack/react-query'
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  FolderInput,
  FolderOutput,
  FolderPlus,
  MoreHorizontal,
  Pencil,
  PencilLine,
  Plus,
  SquarePen,
  Trash2,
} from 'lucide-react'
import { Orb, OrbStack } from '@/ui/orb'
import { Buddy, BuddyStack } from '@/ui/buddy'
import { Button } from '@/ui/button'
import { agentsKey, fetchAgentChats, useAgentChats, useAgents, type Agent } from '@/state/agents'
import { useChats } from '@/state/chats'
import { useSaidIn, type Said } from '@/state/said'
import { useAway } from '@/state/reach'
import {
  settledAt,
  useActivityHeard,
  useAgentStatus,
  useBusyAgents,
  useChatUnread,
  useNeedsYou,
  useUnreadCount,
} from '@/state/status'
import { sectionOf, setFolded, useFoldedMap, type Section } from '@/state/sections'
import { newGroupChat, NewChatProblem, prefetchGroup, useGroupSummaries } from '@/state/groups'
import { useAccessRequests } from '@/state/access'
import { useServerTags } from '@/features/connection/tag'
import { hermesOf } from '@/hermes/instance'
import { useUnreachable } from '@/features/connection/unreachable'
import { RequestCard } from '@/features/access/request-card'
import { useAgentChatList } from '@/features/agent-page/chats'
import { cn } from '@/lib/cn'
import { agentLine } from './agent-line'
import { newestChat, type Newest } from './newest'
import { useGroupRows, type GroupRow } from './groups'
import { shortTime, useTimeLabel } from './time'
import { Bone } from './bone'
import { RowMenu, useLongPress, type MenuItem } from './row-menu'
import type { SectionActions } from './actions'
import { setExpanded, useExpanded } from './expanded'
import { NestedChats, useShowsChat } from './nested-chats'
import { NestedGroupChats } from './nested-group-chats'

// The roster: one row per agent and per group, newest activity first.
// Roomy rows for the phone home screen, compact ones for the sidebar.
//
// The list is put in order again whenever anything about anyone changes, which is often (Hermes is asked
// every few seconds while someone's at work). A row is only drawn again when what it shows has: each is
// handed its own agent or group and nothing made fresh for the occasion, its time moves on by itself
// (time.ts), and the rows measure where they are, to glide to where they're going, only when the order
// they're told of has changed.

export type Density = 'roomy' | 'compact'

const spring = { type: 'spring', stiffness: 420, damping: 40 } as const
const ease = [0.16, 1, 0.3, 1] as const

type RosterProps = {
  density: Density
  /** An agent id, or `group:<id>`. */
  selectedId?: string
  /** The chat open beside the sidebar: its agent's latest chats show beneath its row, this one highlighted. */
  openChatId?: string
  onEdit: (agent: Agent) => void
  onDelete: (agent: Agent) => void
  onRenameGroup: (group: GroupRow) => void
  onDeleteGroup: (group: GroupRow) => void
  /** Sections, and what can be done with them; without it the list stays one list. */
  sections?: SectionActions
}

type Entry = { key: string; at: number } & ({ kind: 'agent'; agent: Agent } | { kind: 'group'; group: GroupRow })

export function Roster({
  density,
  selectedId,
  openChatId,
  onEdit,
  onDelete,
  onRenameGroup,
  onDeleteGroup,
  sections: shelves,
}: RosterProps) {
  // (Only these three: reading `isRefetching` here too would have the whole list render at each asking.)
  const { data: agents, isPending, isError } = useAgents()
  const groups = useGroupRows()
  const groupsLoaded = !useGroupSummaries().isPending
  const busy = useBusyAgents()
  const folded = useFoldedMap()
  // A server is named only where two agents share a name ("Hermes  VPS").
  const tagOf = useServerTags()
  // Dragging a row onto a section files it there (wide screens; phones hold a row for its menu).
  const [dragging, setDragging] = useState<string | null>(null)
  const [over, setOver] = useState<string | null>(null)
  // Folded sections a drag sprang open on its way: they fold again unless it lands in one.
  const sprung = useRef<string[]>([])
  // What a row's menu does, as the same few functions for as long as the list is up: the ones handed in
  // are new every time whoever shows the list renders, and a row given a new one would render with it.
  const does = useRef({ onEdit, onDelete, onRenameGroup, onDeleteGroup })
  does.current = { onEdit, onDelete, onRenameGroup, onDeleteGroup }
  const edit = useCallback((agent: Agent) => does.current.onEdit(agent), [])
  const remove = useCallback((agent: Agent) => does.current.onDelete(agent), [])
  const renameGroup = useCallback((group: GroupRow) => does.current.onRenameGroup(group), [])
  const removeGroup = useCallback((group: GroupRow) => does.current.onDeleteGroup(group), [])
  // "Move to section", made by the row when it draws its menu, from the list as it is then.
  const mover = useRef<(key: string, place: string) => MenuItem>(undefined)
  const moveFor = useCallback((key: string, place: string) => mover.current!(key, place), [])

  if (isPending) return <RosterSkeleton density={density} />
  if (isError || !agents) return <OutOfReach density={density} />

  // Most recent conversation first (an agent at work stays where it was until
  // it replies, and a brand-new one counts from its birth); the main agent wins ties.
  const now = Date.now()
  // Wait for groups too, or ones that were always there would read as new.
  if (groupsLoaded) noteArrivals([...agents.map((a) => a.id), ...groups.map((g) => `group:${g.id}`)])
  const entries: Entry[] = [
    ...agents.map((agent) => ({
      kind: 'agent' as const,
      key: agent.id,
      agent,
      at: agentAt(agent, busy),
    })),
    ...groups.map((group) => ({
      kind: 'group' as const,
      key: `group:${group.id}`,
      group,
      at: group.live ? now : group.at,
    })),
  ].sort((a, b) => b.at - a.at || Number(isMain(b)) - Number(isMain(a)))

  // With sections: the agents on none first, as the list always was, then each
  // section under its name, everyone in it still newest first.
  const sections = shelves?.sections ?? []
  // A group is selected while any of its chats is open.
  const openGroupChat = selectedId?.startsWith('group:') ? selectedId.slice('group:'.length) : undefined
  const isSelected = (e: Entry) =>
    e.kind === 'agent' ? e.key === selectedId : e.group.chats.some((c) => c.id === openGroupChat)
  const listed = new Set(sections.map((sec) => sec.id))
  const placeOf = (e: Entry) => {
    const id =
      e.kind === 'agent'
        ? sectionOf(e.agent)
        : sections.find((sec) => e.group.chats.some((c) => sec.groups?.includes(c.id)))?.id
    return id && listed.has(id) ? id : LOOSE
  }
  const items: Item[] = entries.filter((e) => placeOf(e) === LOOSE).map((e) => ({ ...e, place: LOOSE }))
  // Everything filed: a row carried out of its section needs somewhere to land, so the top makes room.
  const carried = dragging ? entries.find((e) => e.key === dragging) : undefined
  const from = carried && sections.find((sec) => sec.id === placeOf(carried))
  if (from && !items.length) items.push({ kind: 'out', key: 'out', from, place: LOOSE })
  for (const section of sections) {
    const members = entries.filter((e) => placeOf(e) === section.id)
    items.push({ kind: 'section', key: `section:${section.id}`, section, members, place: section.id })
    // Folded, it still shows the one that's open beside it, so you never lose your place.
    const shown = members.filter((e) => !folded[section.id] || isSelected(e))
    if (!members.length && !folded[section.id])
      items.push({ kind: 'empty', key: `empty:${section.id}`, place: section.id })
    items.push(...shown.map((e) => ({ ...e, place: section.id })))
  }
  const rows = items.filter((it): it is Entry & { place: string } => it.kind === 'agent' || it.kind === 'group')
  const draggable = density === 'compact' && sections.length > 0 && !!shelves
  const keyOf = (key: string) => (key.startsWith('group:') ? { group: key.slice('group:'.length) } : { agent: key })
  const springOpen = (id: string) => {
    sprung.current.push(id)
    setFolded(id, false)
  }
  const refold = (keep?: string) => {
    for (const id of sprung.current) if (id !== keep) setFolded(id, true)
    sprung.current = []
  }
  const drop = (place: string) => {
    const row = rows.find((r) => r.key === dragging)
    setDragging(null)
    setOver(null)
    refold(place)
    if (!row || !shelves || row.place === place) return
    void shelves.file(keyOf(row.key), place === LOOSE ? null : sections.find((sec) => sec.id === place)!)
  }
  // An empty section says how to fill it, the way this screen moves things.
  const things = groups.length ? 'an agent or group' : 'an agent'
  mover.current = (key: string, place: string): MenuItem => {
    const e = { key, place }
    const item = keyOf(e.key)
    if (!sections.length) {
      return {
        label: 'New section…',
        icon: <FolderPlus size={18} strokeWidth={1.85} />,
        onSelect: () => shelves!.create(item),
      }
    }
    const here = sections.find((sec) => sec.id === e.place)
    return {
      label: 'Move to section',
      icon: <FolderInput size={18} strokeWidth={1.85} />,
      submenu: {
        title: 'Move to',
        items: [
          ...sections.map((sec) => ({
            key: sec.id,
            label: sec.name,
            current: sec.id === e.place,
            icon:
              sec.id === e.place ? (
                <Check size={18} strokeWidth={2.25} />
              ) : (
                <Faces members={entries.filter((x) => placeOf(x) === sec.id)} size={18} max={3} />
              ),
            onSelect: () => void shelves!.file(item, sec),
          })),
          {
            label: 'New section…',
            icon: <Plus size={18} strokeWidth={1.85} />,
            divider: true,
            onSelect: () => shelves!.create(item),
          },
          ...(here
            ? [
                {
                  label: `Take out of ${here.name}`,
                  icon: <FolderOutput size={18} strokeWidth={1.85} />,
                  onSelect: () => void shelves!.file(item, null),
                },
              ]
            : []),
        ],
      },
    }
  }

  // Who's where, top to bottom, and who's open beside it (their chats fold open under them). While this
  // reads the same nothing has moved, and no row measures itself to find out.
  const order = `${items.map((it) => it.key).join('\n')}\n${selectedId}\n${openChatId}`

  return (
    <ul
      className={cn(density === 'compact' && 'space-y-px px-2')}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(null)
      }}
    >
      {/* (A row that leaves is lifted out of the list at once, so the others have only this render to
          notice, and `order` tells them: `presenceAffectsLayout` would have everything inside every row
          render again each time the list does.) */}
      <AnimatePresence initial={false} mode="popLayout" presenceAffectsLayout={false}>
        {items.map((entry, i) => {
          const next = items[i + 1]
          const last = !next || next.kind === 'section'
          // The section a dragged row would land on lights up, its header and its rows.
          const lit = !!dragging && over === entry.place && rows.find((r) => r.key === dragging)?.place !== entry.place
          // Arrivals are births: a little lift. Rows a section unfolds (or a drag makes room for) just appear.
          const born = entry.kind === 'section' || arriving(entry.key)
          return (
            <motion.li
              key={entry.key}
              layout="position"
              layoutDependency={order}
              // Opaque and stacked by rank, so a row climbing the list slides over the ones it passes;
              // a newcomer sits underneath, revealed as the rows part for it.
              className="relative bg-bg"
              style={{
                zIndex: arriving(entry.key) ? 0 : items.length - i,
                // One lit shape: the header's pill runs on down through its rows, the hairlines between them filled in.
                ...(lit &&
                  entry.kind !== 'out' && {
                    background:
                      entry.kind === 'section'
                        ? 'linear-gradient(to top, var(--accent-soft) 1px, transparent 1px), var(--bg)'
                        : 'linear-gradient(var(--accent-soft), var(--accent-soft)), var(--bg)',
                    ...(entry.kind !== 'section' && { borderRadius: last ? '0 0 8px 8px' : 0 }),
                    ...(!last && { marginBottom: 0, paddingBottom: 1 }),
                  }),
              }}
              // Reorders glide.
              transition={
                born
                  ? { type: 'spring', duration: 0.55, bounce: 0.22, layout: spring }
                  : { duration: 0.2, ease, layout: spring }
              }
              initial={born ? { opacity: 0, scale: 0.95, y: -8 } : { opacity: 0 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.97, transition: { duration: 0.2 } }}
            >
              <div
                // The row being carried stays behind as a ghost of itself.
                className={cn('transition-opacity duration-150', dragging === entry.key && 'opacity-35')}
                {...(draggable && {
                  onDragStart: (e: React.DragEvent) => {
                    if (entry.kind !== 'agent' && entry.kind !== 'group') return
                    // The row itself, not a chat listed under it (that's a link of its own to drag).
                    const row = (e.currentTarget as HTMLElement).querySelector<HTMLElement>('[data-nav]')
                    if (!row?.contains(e.target as Node)) return
                    e.dataTransfer.setData(DRAG_TYPE, entry.key)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setDragImage(row, 32, row.offsetHeight / 2)
                    setDragging(entry.key)
                  },
                  onDragOver: (e: React.DragEvent) => {
                    if (!dragging) return
                    e.preventDefault()
                    e.dataTransfer.dropEffect = 'move'
                    if (over !== entry.place) setOver(entry.place)
                  },
                  onDrop: (e: React.DragEvent) => {
                    e.preventDefault()
                    drop(entry.place)
                  },
                  onDragEnd: () => {
                    setDragging(null)
                    setOver(null)
                    refold()
                  },
                })}
              >
                {entry.kind === 'section' ? (
                  <SectionHead
                    section={entry.section}
                    members={entry.members}
                    density={density}
                    folded={!!folded[entry.section.id]}
                    lit={lit}
                    first={i === 0}
                    shelves={shelves!}
                    onSpring={() => springOpen(entry.section.id)}
                  />
                ) : entry.kind === 'empty' ? (
                  <p
                    className={cn(
                      'text-ink-3',
                      density === 'roomy' ? 'px-5 pb-2 text-footnote' : 'px-4 pt-0.5 pb-2 text-caption',
                    )}
                  >
                    {/* Touch holds a row for its menu; a mouse drags it in the sidebar, or right-clicks it on a narrow window. */}
                    <span className="[@media(pointer:coarse)]:hidden">
                      {density === 'roomy' ? `Right-click ${things} to move it here.` : `Drag ${things} here.`}
                    </span>
                    <span className="hidden [@media(pointer:coarse)]:inline">Hold {things} to move it here.</span>
                  </p>
                ) : entry.kind === 'out' ? (
                  <p
                    className={cn(
                      'my-0.5 flex h-10 items-center gap-2.5 rounded-lg border-[1.5px] border-dashed px-3 text-footnote',
                      'transition-colors duration-150',
                      lit ? 'border-transparent bg-accent-soft text-accent' : 'border-line-strong text-ink-3',
                    )}
                  >
                    <FolderOutput size={16} strokeWidth={1.85} aria-hidden className="flex-none" />
                    <span className="truncate">Take out of {entry.from.name}</span>
                  </p>
                ) : entry.kind === 'agent' ? (
                  <AgentRow
                    agent={entry.agent}
                    tag={tagOf(entry.agent.id)}
                    density={density}
                    selected={entry.key === selectedId}
                    openChatId={entry.key === selectedId ? openChatId : undefined}
                    alone={entries.length === 1}
                    last={last}
                    fresh={freshArrival(entry.key)}
                    onEdit={edit}
                    onDelete={entry.agent.isDefault ? undefined : remove}
                    place={entry.place}
                    moveFor={shelves && entries.length > 1 ? moveFor : undefined}
                  />
                ) : (
                  <GroupRowView
                    group={entry.group}
                    density={density}
                    selected={isSelected(entry)}
                    openChatId={isSelected(entry) ? openGroupChat : undefined}
                    last={last}
                    fresh={freshArrival(entry.key)}
                    onRename={renameGroup}
                    onDelete={removeGroup}
                    place={entry.place}
                    moveFor={shelves ? moveFor : undefined}
                  />
                )}
              </div>
            </motion.li>
          )
        })}
      </AnimatePresence>
    </ul>
  )
}

/** Nobody to list: Hermes, Murmur or the network is out of reach. Says which, and asks again. */
function OutOfReach({ density }: { density: Density }) {
  const { refetch, isRefetching } = useAgents()
  const away = useAway()
  return (
    <div
      className={cn(
        'flex animate-rise flex-col items-center text-center',
        density === 'roomy' ? 'px-10 pt-16' : 'px-4 pt-10',
      )}
    >
      <Orb hue={278} size={density === 'roomy' ? 52 : 40} state="offline" seed="murmur" />
      <p className={cn('mt-4 font-semibold tracking-[-0.015em]', density === 'roomy' ? 'text-body' : 'text-subhead')}>
        {away === 'offline' ? 'You’re offline' : away === 'murmur' ? 'Can’t reach Murmur' : 'Can’t reach Hermes'}
      </p>
      <p className={cn('mt-1 max-w-72 text-balance text-ink-2', density === 'roomy' ? 'text-subhead' : 'text-footnote')}>
        {away === 'offline'
          ? 'Murmur will be back when you are.'
          : away === 'murmur'
            ? 'Check your connection, then try again.'
            : 'Check that it’s running, then try again.'}
      </p>
      <Button variant="secondary" size="sm" className="mt-5" loading={isRefetching} onClick={() => refetch()}>
        Try again
      </Button>
    </div>
  )
}

const LOOSE = 'loose'
/** Its own type, so a row dropped on the composer is not a valid payload there. */
const DRAG_TYPE = 'application/x-murmur-roster-row'

type Item =
  | (Entry & { place: string })
  | { kind: 'section'; key: string; section: Section; members: Entry[]; place: string }
  | { kind: 'empty'; key: string; place: string }
  /** While a row is carried and nothing is loose: drop it here for no section. */
  | { kind: 'out'; key: string; from: Section; place: string }

const isMain = (e: Entry) => e.kind === 'agent' && e.agent.isDefault

/** When an agent last had its say, for ordering: held while it's at work, so it moves when the reply lands. */
export const agentAt = (agent: Agent, busy: string[]) =>
  settledAt(
    `agent:${agent.id}`,
    Math.max(agent.lastChat?.at ?? 0, Number(agent.botMeta?.created) || 0),
    busy.includes(agent.id),
  )

// ── Arrivals ────────────────────────────────────────────────────────────────
// Someone new in the roster (made here or in another app) gets a one-time
// halo. Kept outside React so it survives the phone leaving Home and coming
// back: the new row still greets you on return.

const known = new Set<string>()
const arrivedAt = new Map<string, number>()
const greeted = new Set<string>()
let primed = false

/** Notes who's in the roster; anyone not seen before arrives with a halo. */
export function noteArrivals(keys: string[]) {
  if (!primed) {
    keys.forEach((k) => known.add(k))
    primed = true
    return
  }
  for (const k of keys) {
    if (known.has(k)) continue
    known.add(k)
    arrivedAt.set(k, Date.now())
  }
}

const arriving = (key: string) => Date.now() - (arrivedAt.get(key) ?? 0) < 1500
const freshArrival = (key: string) => !greeted.has(key) && Date.now() - (arrivedAt.get(key) ?? 0) < 90_000

/** A soft ring that blooms once around a newcomer's orb. */
function Halo({ id }: { id: string }) {
  useEffect(() => {
    greeted.add(id)
  }, [id])
  return (
    // Its own presence, so it blooms even in a roster that's just appeared
    // (whose rows skip their entrance), as when a second agent ends Home's solo.
    <AnimatePresence>
      {[0, 1].map((n) => (
        <motion.span
          key={n}
          aria-hidden
          className="pointer-events-none absolute inset-0 rounded-full ring-2 ring-accent"
          initial={{ scale: 0.92, opacity: 0.7 }}
          animate={{ scale: 1.75, opacity: 0 }}
          transition={{ duration: 1.1, ease, delay: 0.25 + n * 0.22 }}
        />
      ))}
      <motion.span
        aria-hidden
        className="pointer-events-none absolute -inset-3 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]"
        initial={{ opacity: 0, scale: 0.8 }}
        animate={{ opacity: [0, 1, 0], scale: [0.8, 1.25, 1.4] }}
        transition={{ duration: 1.4, ease, delay: 0.2, times: [0, 0.35, 1] }}
      />
    </AnimatePresence>
  )
}

// ── Rows ────────────────────────────────────────────────────────────────────

type Shared = {
  density: Density
  selected?: boolean
  last?: boolean
  fresh?: boolean
  /** The section it's in, or none. */
  place: string
  /** Its "Move to section", where there are sections to move between: asked for as its menu is drawn. */
  moveFor?: (key: string, place: string) => MenuItem
}

const AgentRow = memo(function AgentRow({
  agent,
  tag,
  density,
  selected,
  openChatId,
  alone,
  last,
  fresh,
  onEdit,
  onDelete,
  place,
  moveFor,
}: Shared & {
  agent: Agent
  /** Its server's name, where another agent goes by the same name. */
  tag?: string
  openChatId?: string
  alone?: boolean
  onEdit: (agent: Agent) => void
  onDelete?: (agent: Agent) => void
}) {
  const status = useAgentStatus(agent.id)
  const [menu, setMenu] = useState(false)
  const press = useLongPress(() => setMenu(true))
  const [halo] = useState(fresh)
  const roomy = density === 'roomy'
  // The sidebar's agents fold open to their latest chats (the one you're in opens itself).
  const expanded = useExpanded(agent.id, !!selected) && !roomy
  const chatsId = useId()
  const qc = useQueryClient()
  const warm = () =>
    void qc.prefetchQuery({
      queryKey: ['chats', agent.id],
      queryFn: () => fetchAgentChats(agent.id),
      staleTime: 10_000,
    })
  // With the open chat listed beneath, the highlight belongs to it rather than the agent.
  const showsChat = useShowsChat(agent.id, expanded, openChatId)
  // On a phone's Home, an agent with several chats opens on the list of them; with one it opens straight
  // into it. They're counted as the list shows them, with a line for each routine that's found something,
  // so where the row leads doesn't turn on which of them moved last. Two conversations make several by
  // themselves, so only an agent with fewer reads what its routines found. Till that's known, and in the
  // sidebar (whose rows fold their chats open), a routine's result the row shows opens itself, as does
  // the chat a routine reported in.
  const conversations = useAgentChats(roomy ? agent.id : undefined).data
  const few = conversations && conversations.length < 2
  const listed = useAgentChatList(few ? agent : undefined).data
  const chats = few ? listed : conversations
  // Its newest chat: the roster's, or one this device has just seen a reply land in (newest.ts).
  const newest = useNewestChat(agent)
  const shown = newest?.routine || newest?.reported ? newest.id : undefined
  const one = chats ? (chats.length === 1 ? chats[0].id : undefined) : shown
  const href =
    status.state === 'waiting' && status.chatId
      ? `/chat/${agent.id}/${status.chatId}`
      : chats && chats.length > 1
        ? `/chats/${agent.id}`
        : one
          ? `/chat/${agent.id}/${one}`
          : `/chat/${agent.id}`
  const active = Boolean(status.activity && status.state !== 'idle' && status.state !== 'done')
  const waiting = active && status.state === 'waiting'
  const unread = useChatUnread(newest?.id, newest?.at) && !active

  // Its server can't be reached: it dozes off where it is, and says which one. The rest of the list carries on.
  const unreachable = useUnreachable(hermesOf(agent.id))
  // The row names its newest chat. When that chat has something new, it says what was last said there
  // instead (that's the news), and only then is the line asked for: by a row that's unread, on screen, and
  // saying nothing else. A routine's result is its own line (what it found).
  const row = useRef<HTMLDivElement>(null)
  const onScreen = useOnScreen(row)
  const talk = newest && !newest.routine && !newest.reported ? newest : undefined
  // Hermes moves a waiting chat's time on every minute, so until it has said who's mid-turn, a chat that's
  // waiting on you reads as one with something new: the row would say its last words and then "Needs you".
  // (Asleep, nobody can be asked: what's kept is all there is.)
  const heard = useActivityHeard() || status.state === 'offline'
  const news = unread && heard && !!talk
  const said = useSaidIn(agent.id, talk, onScreen && !expanded && !unreachable && news)
  const finishing = useFinishing(active && !waiting ? status.activity : undefined, said)
  // The first of these that's true now (agent-line.ts): out of reach, waiting on you, at work, what it's
  // for where its chats are listed below, the news in its newest chat, and otherwise that chat's name.
  const line = agentLine({
    unreachable,
    activity: active ? status.activity : undefined,
    waiting,
    finishing,
    expanded,
    role: agent.role,
    isDefault: agent.isDefault,
    news,
    said,
    chat: newest,
  })
  const subtitle = (
    <span
      className={cn(
        (line.kind === 'away' || line.kind === 'quiet') && 'text-ink-3',
        line.kind === 'waiting' && 'font-medium text-accent',
        line.kind === 'working' && 'text-shimmer',
      )}
    >
      {line.text}
    </span>
  )

  return (
    <Popover.Root open={menu} onOpenChange={setMenu} modal>
      <Popover.Anchor asChild>
        <div ref={row} className="hue-scope" data-nav-agent="" style={{ '--hue': agent.hue } as CSSProperties}>
          <RowLink
            nav="agent"
            href={href}
            press={press}
            open={menu}
            roomy={roomy}
            selected={selected && !showsChat}
            unread={unread && !unreachable}
            waiting={waiting && !unreachable}
            label={
              unreachable
                ? `${agent.name}${tag ? `, ${tag}` : ''}. ${unreachable}`
                : unread
                  ? `${agent.name}${tag ? `, ${tag}` : ''}, new messages`
                  : tag
                    ? `${agent.name}, ${tag}`
                    : undefined
            }
            disclosure={
              roomy
                ? undefined
                : {
                    open: expanded,
                    controls: chatsId,
                    onToggle: () => setExpanded(agent.id, !expanded),
                    onWarm: warm,
                  }
            }
            face={
              <span className={cn('relative flex-none', roomy && 'my-2.5')}>
                {halo && <Halo id={agent.id} />}
                <Orb hue={agent.hue} size={roomy ? 52 : 40} state={unreachable ? 'offline' : status.state} seed={agent.id} />
              </span>
            }
            name={agent.name}
            tag={tag}
            away={!!unreachable}
            // "now" for as long as it's at work or waiting on you, as its chat's own row says: Hermes moves
            // a waiting chat's time on every minute, and counted from that the row went "now", "1m", "now".
            time={unreachable ? '' : active ? 'now' : (newest?.at ?? '')}
            subtitleKey={line.key}
            subtitle={subtitle}
            last={last}
            newChat={`/chat/${agent.id}/new`}
          />
          {!roomy && <NestedChats id={chatsId} agent={agent} open={expanded} openChatId={openChatId} fill={alone} />}
        </div>
      </Popover.Anchor>
      <RowMenu
        open={menu}
        name={agent.name}
        roomy={roomy}
        close={() => setMenu(false)}
        items={[
          { label: 'Edit', icon: <Pencil size={18} strokeWidth={1.85} />, onSelect: () => onEdit(agent) },
          ...(moveFor ? [moveFor(agent.id, place)] : []),
          ...(onDelete
            ? [
                {
                  label: 'Delete',
                  icon: <Trash2 size={18} strokeWidth={1.85} />,
                  onSelect: () => onDelete(agent),
                  danger: true,
                },
              ]
            : []),
        ]}
      />
    </Popover.Root>
  )
})

const GroupRowView = memo(function GroupRowView({
  group,
  density,
  selected,
  openChatId,
  last,
  fresh,
  onRename,
  onDelete,
  place,
  moveFor,
}: Shared & {
  group: GroupRow
  openChatId?: string
  onRename: (group: GroupRow) => void
  onDelete: (group: GroupRow) => void
}) {
  const [menu, setMenu] = useState(false)
  const press = useLongPress(() => setMenu(true))
  const [halo] = useState(fresh)
  const roomy = density === 'roomy'
  const size = roomy ? 52 : 40
  const unread = group.unread && !group.live
  // Start loading on press, so the conversation is there when the screen is.
  const warm = () => prefetchGroup(group.lead)
  // With more than one chat, the sidebar's groups fold open to them, as its agents do.
  const several = group.chats.length > 1 && !roomy
  const expanded = useExpanded(`group:${group.id}`, !!selected) && several
  const chatsId = useId()
  const [, navigate] = useLocation()
  const newChat = () =>
    newGroupChat(group.lead).then(
      (id) => navigate(`/group/${id}`),
      (error) =>
        error instanceof NewChatProblem ? toast(error.message) : toast.error('Couldn’t start a new chat. Try again.'),
    )

  const subtitle = group.live ? (
    <span className="text-shimmer">Talking it over</span>
  ) : expanded ? (
    // Its chats are listed just below; say who's here instead.
    <span className="text-ink-3">{group.memberIds.length} agents</span>
  ) : (
    <span className={cn(!group.subtitle && 'text-ink-3')}>{group.subtitle ?? `${group.memberIds.length} agents`}</span>
  )

  return (
    <Popover.Root open={menu} onOpenChange={setMenu} modal>
      <Popover.Anchor asChild>
        <div>
          <RowLink
            nav="group"
            href={`/group/${group.lead}`}
            press={{
              ...press,
              onPointerDown: (e) => {
                warm()
                press.onPointerDown(e)
              },
              onPointerEnter: (e: React.PointerEvent) => e.pointerType === 'mouse' && warm(),
            }}
            open={menu}
            roomy={roomy}
            // With the open chat listed beneath, the highlight belongs to it rather than the group.
            selected={selected && !expanded}
            unread={unread}
            label={unread ? `${group.name}, new messages` : undefined}
            disclosure={
              several
                ? { open: expanded, controls: chatsId, onToggle: () => setExpanded(`group:${group.id}`, !expanded) }
                : undefined
            }
            face={
              <span className={cn('relative flex-none [&_.buddy]:block', roomy && 'my-2.5')}>
                {halo && <Halo id={`group:${group.id}`} />}
                <OrbStack hues={group.memberHues} seeds={group.memberIds} size={size} />
              </span>
            }
            name={group.name}
            time={group.live ? 'now' : group.at}
            subtitleKey={group.live ? 'live' : expanded ? 'who' : 'line'}
            subtitle={subtitle}
            last={last}
            onMore={() => setMenu(true)}
          />
          {several && <NestedGroupChats id={chatsId} group={group} open={expanded} openChatId={openChatId} />}
        </div>
      </Popover.Anchor>
      <RowMenu
        open={menu}
        name={group.name}
        roomy={roomy}
        close={() => setMenu(false)}
        items={[
          { label: 'New chat', icon: <SquarePen size={18} strokeWidth={1.85} />, onSelect: newChat },
          { label: 'Rename', icon: <PencilLine size={18} strokeWidth={1.85} />, onSelect: () => onRename(group) },
          ...(moveFor ? [moveFor(`group:${group.id}`, place)] : []),
          {
            label: 'Delete',
            icon: <Trash2 size={18} strokeWidth={1.85} />,
            onSelect: () => onDelete(group),
            danger: true,
          },
        ]}
      />
    </Popover.Root>
  )
})

// ── Sections ────────────────────────────────────────────────────────────────

/**
 * A section's name over its rows. Tap it to fold the section away; folded, the
 * name keeps its members' faces beside it, still alive (one at work still hops),
 * and a dot if any of them has something new.
 */
function SectionHead({
  section,
  members,
  density,
  folded,
  lit,
  first,
  shelves,
  onSpring,
}: {
  section: Section
  members: Entry[]
  density: Density
  folded: boolean
  /** A dragged row would land here. */
  lit: boolean
  first: boolean
  shelves: SectionActions
  /** Held over while folded: open up for the row. */
  onSpring: () => void
}) {
  const roomy = density === 'roomy'
  const [menu, setMenu] = useState(false)
  const press = useLongPress(() => setMenu(true))
  const agents = members.flatMap((e) => (e.kind === 'agent' ? [e.agent] : []))
  const unread =
    useUnreadCount(agents.flatMap((a) => (a.lastChat ? [{ id: a.lastChat.id, at: a.lastChat.at }] : []))) +
    members.filter((e) => e.kind === 'group' && e.group.unread && !e.group.live).length
  const at = shelves.sections.findIndex((s) => s.id === section.id)
  const count = shelves.sections.length
  const toggle = () => setFolded(section.id, !folded)

  // Held over a folded section, a dragged row springs it open.
  const open = useRef(onSpring)
  open.current = onSpring
  useEffect(() => {
    if (!lit || !folded) return
    const t = setTimeout(() => open.current(), 650)
    return () => clearTimeout(t)
  }, [lit, folded])

  return (
    <Popover.Root open={menu} onOpenChange={setMenu} modal>
      <Popover.Anchor asChild>
        <div className={cn('group/row relative', roomy ? (first ? 'pt-1' : 'pt-4') : first ? 'pt-0.5' : 'pt-3')}>
          {/* A heading, so a screen reader can step from section to section. */}
          <h3>
            <button
              type="button"
              {...press}
              onClick={(e) => {
                press.onClick(e)
                if (!e.defaultPrevented) toggle()
              }}
              aria-expanded={!folded}
              data-open={menu || undefined}
              data-nav="section"
              className={cn(
                'relative flex w-full items-center gap-2 text-left select-none [-webkit-touch-callout:none]',
                'transition-colors duration-150',
                roomy
                  ? 'h-11 pr-5 pl-5 active:bg-fill-1 data-open:bg-fill-1'
                  : 'h-8 rounded-lg pr-2 pl-4 focus-visible:-outline-offset-2 hover:bg-fill-1 active:bg-fill-2 data-open:bg-fill-2',
                lit && 'bg-accent-soft text-accent hover:bg-accent-soft',
                lit && !folded && 'rounded-b-none',
              )}
            >
              <span
                className={cn(
                  'min-w-0 flex-1 truncate font-semibold',
                  roomy ? 'text-footnote' : 'text-caption',
                  lit ? 'text-accent' : 'text-ink-2',
                )}
              >
                {section.name}
              </span>
              <AnimatePresence initial={false}>
                {folded && (
                  <motion.span
                    key="faces"
                    className={cn('flex flex-none items-center gap-1.5', !roomy && makesWay)}
                    initial={{ opacity: 0, x: 8 }}
                    animate={{ opacity: 1, x: 0 }}
                    exit={{ opacity: 0, x: 8, transition: { duration: 0.12 } }}
                    transition={{ type: 'spring', duration: 0.4, bounce: 0.2 }}
                  >
                    <span aria-hidden className="flex">
                      <Faces members={members} size={roomy ? 22 : 18} max={roomy ? 5 : 4} />
                    </span>
                    {unread > 0 && (
                      <>
                        <span
                          aria-hidden
                          className={cn('flex-none rounded-full bg-accent', roomy ? 'size-2.5' : 'size-2')}
                        />
                        <span className="sr-only">, {unread} new</span>
                      </>
                    )}
                  </motion.span>
                )}
              </AnimatePresence>
              {/* Open, the chevron waits for the pointer, as in a Mac's sidebar; folded, it stays to say so. */}
              <span
                className={cn(
                  'grid flex-none place-items-center text-ink-3 transition-opacity duration-150',
                  roomy ? '-mr-1 size-5' : 'size-7',
                  !roomy &&
                    !folded &&
                    '[@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:group-has-[:focus-visible]/row:opacity-100',
                )}
              >
                <ChevronRight
                  size={roomy ? 16 : 14}
                  strokeWidth={2.25}
                  aria-hidden
                  className={cn('transition-transform duration-250 ease-[var(--ease-out)]', !folded && 'rotate-90')}
                />
              </span>
            </button>
          </h3>
          {!roomy && (
            <button
              type="button"
              onClick={() => setMenu(true)}
              aria-label={`More for ${section.name}`}
              aria-haspopup="menu"
              data-open={menu || undefined}
              className={cn(quick(false, true), 'top-[calc(50%+6px)]', first && 'top-[calc(50%+1px)]')}
            >
              <MoreHorizontal size={16} strokeWidth={2} aria-hidden />
            </button>
          )}
        </div>
      </Popover.Anchor>
      <RowMenu
        open={menu}
        name={section.name}
        roomy={roomy}
        close={() => setMenu(false)}
        items={[
          {
            label: 'Edit section',
            icon: <Pencil size={18} strokeWidth={1.85} />,
            onSelect: () => shelves.edit(section),
          },
          ...(at > 0
            ? [
                {
                  label: 'Move up',
                  icon: <ArrowUp size={18} strokeWidth={1.85} />,
                  onSelect: () => void shelves.move(section, -1),
                },
              ]
            : []),
          ...(at < count - 1
            ? [
                {
                  label: 'Move down',
                  icon: <ArrowDown size={18} strokeWidth={1.85} />,
                  onSelect: () => void shelves.move(section, 1),
                },
              ]
            : []),
          {
            label: 'Delete section',
            icon: <Trash2 size={18} strokeWidth={1.85} />,
            danger: true,
            divider: true,
            onSelect: () => void shelves.remove(section),
          },
        ]}
      />
    </Popover.Root>
  )
}

/** Who's in a section, shoulder to shoulder, as their live selves: its agents, then its groups' huddles. */
function Faces({ members, size, max }: { members: Entry[]; size: number; max: number }) {
  const shown = [...members.filter((e) => e.kind === 'agent'), ...members.filter((e) => e.kind === 'group')].slice(
    0,
    max,
  )
  const more = members.length - shown.length
  return (
    <span className="flex flex-none items-center">
      <span className="flex items-end [&_.buddy-group]:mx-px" style={{ gap: size > 20 ? 1 : 0 }}>
        {shown.map((e) =>
          e.kind === 'agent' ? (
            <Face key={e.key} agent={e.agent} size={size} />
          ) : (
            <BuddyStack key={e.key} hues={e.group.memberHues} seeds={e.group.memberIds} size={size} />
          ),
        )}
      </span>
      {more > 0 && <span className="ml-1 text-caption font-medium text-ink-3 tabular-nums">+{more}</span>}
    </span>
  )
}

function Face({ agent, size }: { agent: Agent; size: number }) {
  const status = useAgentStatus(agent.id)
  return <Buddy hue={agent.hue} size={size} state={status.state} seed={agent.id} />
}

/**
 * The button that shows on hover, drawn as the chevron is: a plain glyph on
 * the row, filling only under the pointer.
 */
const quick = (roomy: boolean, disclosure: boolean) =>
  cn(
    'pressable absolute top-1/2 hidden -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:bg-fill-2 hover:text-ink',
    'opacity-0 transition-opacity duration-150 ease-out group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 group-has-[[data-open]]/row:opacity-100 focus-visible:opacity-100',
    '[@media(hover:hover)]:grid',
    roomy ? 'right-5 size-8' : disclosure ? 'right-10 size-7' : 'right-2 size-7',
  )

// The row's time and unread dot step aside for the More button (pointer screens only).
const makesWay =
  '[@media(hover:hover)]:group-hover/row:opacity-0 [@media(hover:hover)]:group-has-[:focus-visible]/row:opacity-0 [@media(hover:hover)]:group-has-[[data-open]]/row:opacity-0'

// While the More button shows, the lines under it end short of it, so text
// never runs beneath it (selected rows have no unread dot to hold the room).
// Compact: the 28px button ends 8px in, so text stops 8px before its 36px
// edge; roomy: 32px, 20px in. The subtitle line already has its dot's 8px gap.
const clearsMore = (roomy: boolean, line: 'name' | 'subtitle') =>
  roomy
    ? line === 'name'
      ? '[@media(hover:hover)]:group-hover/row:pr-10 [@media(hover:hover)]:group-has-[:focus-visible]/row:pr-10 [@media(hover:hover)]:group-has-[[data-open]]/row:pr-10'
      : '[@media(hover:hover)]:group-hover/row:pr-8 [@media(hover:hover)]:group-has-[:focus-visible]/row:pr-8 [@media(hover:hover)]:group-has-[[data-open]]/row:pr-8'
    : line === 'name'
      ? '[@media(hover:hover)]:group-hover/row:pr-8.5 [@media(hover:hover)]:group-has-[:focus-visible]/row:pr-8.5 [@media(hover:hover)]:group-has-[[data-open]]/row:pr-8.5'
      : '[@media(hover:hover)]:group-hover/row:pr-6.5 [@media(hover:hover)]:group-has-[:focus-visible]/row:pr-6.5 [@media(hover:hover)]:group-has-[[data-open]]/row:pr-6.5'

type Press = ReturnType<typeof useLongPress> & { onPointerEnter?: (e: React.PointerEvent) => void }

/** The sidebar's fold-open control for an agent's chats. */
type Disclosure = { open: boolean; controls: string; onToggle: () => void; onWarm?: () => void }

// With a disclosure, the More button sits one step in from the edge, so the
// chevron can keep the edge (and its place) whether the row is open or not.
const clearsBoth = {
  name: '[@media(hover:hover)]:group-hover/row:pr-16.5 [@media(hover:hover)]:group-has-[:focus-visible]/row:pr-16.5 [@media(hover:hover)]:group-has-[[data-open]]/row:pr-16.5',
  subtitle:
    '[@media(hover:hover)]:group-hover/row:pr-14.5 [@media(hover:hover)]:group-has-[:focus-visible]/row:pr-14.5 [@media(hover:hover)]:group-has-[[data-open]]/row:pr-14.5',
}

// Touch-only screens (an iPad on its side) show the chevron all the time, so
// the time and the dot always end short of it, as they do while it's open.
const chevronStays = { name: '[@media(hover:none)]:pr-8.5', subtitle: '[@media(hover:none)]:pr-6.5' }

/** The row itself: a face, a name with its time, and a line that crossfades as it changes. */
function RowLink({
  nav,
  href,
  press,
  open,
  roomy,
  selected,
  unread,
  waiting,
  label,
  face,
  name,
  tag,
  away,
  time,
  subtitleKey,
  subtitle,
  last,
  newChat,
  onMore,
  disclosure,
}: {
  /** For ⌥↑/⌥↓, which walk the sidebar's chats (src/features/commands/shortcuts.tsx). */
  nav: 'agent' | 'group'
  href: string
  press: Press
  open: boolean
  roomy: boolean
  selected?: boolean
  unread: boolean
  /** It's waiting on you: the dot at the end of its line says so, in the agent's colour, as its words do. */
  waiting?: boolean
  label?: string
  face: ReactNode
  name: string
  /** The server it lives on, said only when the name alone doesn't. */
  tag?: string
  /** Its server can't be reached. */
  away?: boolean
  /** When it last moved (and the row counts on from there by itself), "now", or nothing. */
  time: number | 'now' | ''
  subtitleKey: string
  subtitle: ReactNode
  last?: boolean
  /** On hover, beside the chevron: a new chat with the agent (its menu is a right-click or a hold away)… */
  newChat?: string
  /** …or a group's menu, for mice and keyboards (touch holds the row). */
  onMore?: () => void
  disclosure?: Disclosure
}) {
  const unfolded = disclosure?.open
  // While open, the chevron holds the time's place.
  const shownTime = unfolded ? '' : time
  return (
    <div className="group/row relative">
      <Link
        href={href}
        {...press}
        onKeyDown={
          disclosure &&
          ((e) => {
            // Right opens the agent's chats, left folds them away, as in any tree.
            if ((e.key === 'ArrowRight' && !disclosure.open) || (e.key === 'ArrowLeft' && disclosure.open)) {
              e.preventDefault()
              disclosure.onToggle()
            }
          })
        }
        data-open={open || undefined}
        data-nav={nav}
        aria-current={selected ? 'page' : undefined}
        aria-label={label}
        className={cn(
          'relative isolate flex w-full items-center text-left select-none [-webkit-touch-callout:none]',
          'transition-[background-color,transform] duration-200 ease-[var(--ease-out)]',
          // pl-3: a 52px Buddy's body starts ~9px into its box, so it lands on the 20px line.
          roomy
            ? 'gap-3.5 pl-3 hover:bg-fill-1 active:bg-fill-2 data-open:bg-fill-2'
            : cn(
                // The ring sits inside: the rows around it are opaque and would cover it.
                'gap-3 rounded-lg px-2.5 py-2 focus-visible:-outline-offset-2 active:bg-fill-2 data-open:bg-fill-2',
                !selected && 'hover:bg-fill-1',
              ),
        )}
      >
        {/* The selection glides from row to row in the sidebar. */}
        {selected && !roomy && (
          <motion.span
            layoutId="roster-selection"
            aria-hidden
            className="absolute inset-0 -z-10 rounded-lg bg-accent-soft"
            transition={{ type: 'spring', duration: 0.38, bounce: 0.12 }}
          />
        )}
        {face}
        <span
          className={cn(
            'flex min-w-0 flex-1 flex-col justify-center self-stretch',
            roomy && 'pr-5',
            roomy && !last && 'hairline-b',
          )}
        >
          {/* With a time, the time's own room keeps the name clear. */}
          <span
            className={cn(
              'flex items-baseline gap-2',
              disclosure
                ? cn(unfolded ? 'pr-8.5' : chevronStays.name, clearsBoth.name)
                : !time && clearsMore(roomy, 'name'),
            )}
          >
            <span
              className={cn(
                'min-w-0 flex-1 truncate font-semibold tracking-[-0.015em]',
                // On a phone, the two lines a chat's row has (features/agent-page/chat-list.tsx): 22px over 21px.
                roomy ? 'text-body leading-5.5' : 'text-subhead',
              )}
              title={tag ? `${name} · ${tag}` : name}
            >
              <span className={cn('transition-colors duration-300', away && 'text-ink-2')}>{name}</span>
              {tag && (
                <span className={cn('font-normal tracking-normal text-ink-3', roomy ? 'ml-2 text-footnote' : 'ml-1.5 text-caption')}>
                  {tag}
                </span>
              )}
            </span>
            {shownTime && (
              <span
                className={cn(
                  'flex-none tabular-nums transition-[color,opacity] duration-300',
                  makesWay,
                  roomy ? 'text-footnote' : 'text-caption',
                  unread ? 'font-medium text-accent' : 'text-ink-3',
                )}
              >
                {shownTime === 'now' ? shownTime : <Since at={shownTime} />}
              </span>
            )}
          </span>
          <span
            className={cn(
              'flex items-center gap-2',
              disclosure
                ? cn(unfolded ? 'pr-6.5' : chevronStays.subtitle, clearsBoth.subtitle)
                : clearsMore(roomy, 'subtitle'),
            )}
          >
            <span
              className={cn(
                'relative block min-w-0 flex-1 truncate transition-colors duration-300',
                roomy ? 'text-subhead leading-5.25' : 'text-footnote',
                unread ? 'text-ink' : 'text-ink-2',
              )}
            >
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={subtitleKey}
                  className="block truncate"
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -6 }}
                  transition={{ duration: 0.28, ease }}
                >
                  {subtitle}
                </motion.span>
              </AnimatePresence>
            </span>
            <span className={cn('flex flex-none transition-opacity', makesWay, unfolded && 'hidden')}>
              <AnimatePresence initial={false}>
                {/* One dot, in the agent's colour, for something new and for waiting on you: a row that goes
                    from one to the other keeps it. */}
                {(waiting || unread) && (
                  <motion.span
                    key="dot"
                    aria-hidden
                    className={cn('flex-none rounded-full bg-accent', roomy ? 'size-2.5' : 'size-2')}
                    initial={{ scale: 0.4, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0.4, opacity: 0, transition: { duration: 0.16 } }}
                    transition={{ type: 'spring', duration: 0.4, bounce: 0.35 }}
                  />
                )}
              </AnimatePresence>
            </span>
          </span>
        </span>
      </Link>
      {newChat ? (
        <Link
          href={newChat}
          aria-label={`New chat with ${name}`}
          title="New chat"
          className={quick(roomy, !!disclosure)}
        >
          <Plus size={roomy ? 18 : 16} strokeWidth={2} aria-hidden />
        </Link>
      ) : (
        <button
          type="button"
          onClick={onMore}
          aria-label={`More for ${name}`}
          aria-haspopup="menu"
          className={quick(roomy, !!disclosure)}
          data-open={open || undefined}
        >
          <MoreHorizontal size={roomy ? 18 : 16} strokeWidth={2} aria-hidden />
        </button>
      )}
      {disclosure && (
        <button
          type="button"
          onClick={disclosure.onToggle}
          onPointerEnter={disclosure.onWarm}
          onFocus={disclosure.onWarm}
          aria-expanded={disclosure.open}
          aria-controls={disclosure.controls}
          aria-label={`${disclosure.open ? 'Hide' : 'Show'} ${name}’s chats`}
          title={disclosure.open ? 'Hide chats' : 'Show chats'}
          className={cn(
            'pressable absolute top-1/2 right-2 grid size-7 -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:bg-fill-2 hover:text-ink',
            'transition-opacity duration-150 ease-out',
            !disclosure.open &&
              'opacity-0 group-hover/row:opacity-100 group-has-[:focus-visible]/row:opacity-100 focus-visible:opacity-100 [@media(hover:none)]:opacity-100',
          )}
        >
          <ChevronRight
            size={16}
            strokeWidth={2}
            aria-hidden
            className={cn('transition-transform duration-200 ease-[var(--ease-out)]', disclosure.open && 'rotate-90')}
          />
        </button>
      )}
    </div>
  )
}

/** When a row last moved, kept true by itself: "38m" is "39m" a minute on, and only these words are drawn again. */
function Since({ at }: { at: number }) {
  return useTimeLabel(() => shortTime(at))
}

// ── Needs you ───────────────────────────────────────────────────────────────

export function NeedsYou({
  density,
  title,
  openChatId,
}: {
  density: Density
  title?: ReactNode
  /** The chat open beside this, if one is: its card rests while you're there. */
  openChatId?: string
}) {
  const items = useNeedsYou()
  const { data: agents } = useAgents()
  const rows = items.flatMap((item) => {
    const agent = agents?.find((a) => a.id === item.agentId)
    return agent ? [{ ...item, agent }] : []
  })
  // People asking to message an agent from Telegram or WhatsApp wait here too.
  const requests = useAccessRequests().flatMap((request) => {
    const agent = agents?.find((a) => a.id === request.agentId)
    return agent ? [{ request, agent }] : []
  })
  const roomy = density === 'roomy'
  const tagOf = useServerTags()
  return (
    <AnimatePresence initial={false}>
      {rows.length + requests.length > 0 && (
        <motion.section
          key="needs-you"
          // The space opens under the title, then the cards drop into it.
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          // The title leaves with its last card: both fade as one, and only then does the space close. Closing
          // while they fade cuts the card off from below first, and leaves the title over nothing for a moment.
          exit={{
            opacity: 0,
            height: 0,
            transition: {
              opacity: { duration: 0.12, ease: 'easeOut' },
              height: { duration: 0.26, delay: 0.1, ease: [0.32, 0.72, 0, 1] },
            },
          }}
          transition={{ type: 'spring', duration: 0.42, bounce: 0 }}
          className="overflow-hidden"
        >
          <div className={cn(roomy ? 'px-5 pb-5' : 'px-2 pb-3')}>
            {title}
            <ul className="space-y-2">
              <AnimatePresence initial={false} mode="popLayout">
                {rows.map(({ chatId, agent, text }, i) => (
                  <motion.li
                    key={chatId}
                    layout="position"
                    className="hue-scope origin-top"
                    style={{ '--hue': agent.hue } as CSSProperties}
                    initial={{ opacity: 0, y: -14, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.18 } }}
                    transition={{ type: 'spring', duration: 0.5, bounce: 0.18, delay: 0.06 + i * 0.05 }}
                  >
                    <NeedCard
                      agent={agent}
                      chatId={chatId}
                      text={text}
                      roomy={roomy}
                      alone={agents?.length === 1}
                      tag={tagOf(agent.id)}
                      open={chatId === openChatId}
                    />
                  </motion.li>
                ))}
                {requests.map(({ request, agent }, i) => (
                  <motion.li
                    key={request.requestId}
                    layout="position"
                    className="hue-scope origin-top"
                    style={{ '--hue': agent.hue } as CSSProperties}
                    initial={{ opacity: 0, y: -14, scale: 0.96 }}
                    animate={{ opacity: 1, y: 0, scale: 1 }}
                    exit={{ opacity: 0, scale: 0.96, transition: { duration: 0.18 } }}
                    transition={{ type: 'spring', duration: 0.5, bounce: 0.18, delay: 0.06 + (rows.length + i) * 0.05 }}
                  >
                    <RequestCard request={request} agent={agent} density={density} />
                  </motion.li>
                ))}
              </AnimatePresence>
            </ul>
          </div>
        </motion.section>
      )}
    </AnimatePresence>
  )
}

/**
 * One chat that's waiting on you, in its agent's colour: who's asking, and
 * what for. With one agent its name on every card would say nothing, so the
 * card goes by the chat's name instead.
 *
 * While its chat is the one open beside it, the card rests: it stays where it is, on plain ground, its
 * colour put down. The question is on screen over there with the buttons to answer it, so the card has
 * nothing to call you to; taking it away instead would move everything under it up and, the moment you
 * looked at another chat, back down.
 */
function NeedCard({
  agent,
  chatId,
  text,
  roomy,
  alone,
  tag,
  open,
}: {
  agent: Agent
  chatId: string
  text: string
  roomy: boolean
  alone: boolean
  /** Its server's name, where another agent goes by the same name: two cards would read alike without it. */
  tag?: string
  /** Its chat is open beside it. */
  open?: boolean
}) {
  // The list of its chats is on screen beside this (Home's, or the sidebar's under its row): nothing more is fetched.
  const chats = useAgentChats(alone ? agent.id : undefined).data
  const title = (alone && chats?.find((c) => c.id === chatId)?.title) || agent.name
  return (
    <Link
      href={`/chat/${agent.id}/${chatId}`}
      aria-current={open ? 'page' : undefined}
      className={cn(
        // The shape of the card that sits with it, someone asking to message an agent (features/access/request-card.tsx).
        // (`pressable` eases the ground from one colour to the other.)
        'pressable flex items-center rounded-xl text-left hover:brightness-[1.03]',
        open ? 'bg-fill-1' : 'bg-accent-soft',
        roomy ? 'gap-3 p-3' : 'gap-2.5 p-2.5',
      )}
    >
      <Orb hue={agent.hue} size={roomy ? 40 : 32} state="waiting" seed={agent.id} />
      <span className="min-w-0 flex-1">
        <span className={cn('block truncate font-semibold tracking-[-0.01em]', roomy ? 'text-subhead' : 'text-footnote')}>
          {title}
          {tag && <span className="ml-1.5 font-normal tracking-normal text-ink-2">{tag}</span>}
        </span>
        <span className={cn('line-clamp-2 break-words text-ink-2', roomy ? 'text-footnote' : 'text-caption')}>{text}</span>
      </span>
      <ChevronRight size={roomy ? 18 : 16} aria-hidden className="flex-none text-accent" />
    </Link>
  )
}

// ── Bits ────────────────────────────────────────────────────────────────────

function RosterSkeleton({ density }: { density: Density }) {
  const roomy = density === 'roomy'
  return (
    <ul
      aria-busy="true"
      aria-label="Loading agents"
      className={cn('animate-fade [animation-delay:120ms]', !roomy && 'px-2')}
    >
      {[0.62, 0.48, 0.55].map((w, i) => (
        <li key={i} className={cn('flex items-center', roomy ? 'gap-3.5 py-2.5 pr-5 pl-3' : 'gap-3 px-2.5 py-2')}>
          <Bone className={cn('flex-none rounded-full', roomy ? 'size-13' : 'size-10')} />
          <span className="flex-1 space-y-2">
            <Bone className="h-3 rounded-full" style={{ width: `${w * 70}%` }} />
            <Bone className="h-2.5 rounded-full opacity-60" style={{ width: `${w * 100}%` }} />
          </span>
        </li>
      ))}
    </ul>
  )
}

/**
 * An agent that has just finished somewhere else (another device, a routine)
 * has a reply this device hasn't read yet: for the moment that takes, two
 * seconds at most, its row goes on saying what it was doing rather than
 * flashing what was said before. Gives those words while that lasts.
 */
function useFinishing(work: string | undefined, said: Said | undefined) {
  const state = useRef<{ work?: string; began?: Said; ended?: number }>({})
  const [, again] = useState(0)
  const now = state.current
  if (work) {
    // The line it had when the work began: a new one is what ends the wait.
    if (!now.work) now.began = said
    now.work = work
    now.ended = undefined
  } else if (now.work) {
    now.ended ??= Date.now()
    const read = said?.at !== now.began?.at || said?.text !== now.began?.text
    if (read || Date.now() - now.ended >= FINISHING_MS) now.work = undefined
  }
  const finishing = work ? undefined : now.work
  useEffect(() => {
    if (!finishing) return
    const timer = setTimeout(() => again((n) => n + 1), FINISHING_MS)
    return () => clearTimeout(timer)
  }, [finishing])
  return finishing
}

const FINISHING_MS = 2000

/** An agent's newest chat: the roster's, or one this device has seen something said in since the roster was read. */
function useNewestChat(agent: Agent) {
  const client = useQueryClient()
  // Looked at again when a chat here changes or the roster is read again, and the row renders only if the
  // answer is another one. (Reading the roster's time the usual way had every row render at each reading.)
  const watch = useCallback(
    (changed: () => void) => {
      const chats = useChats.subscribe(changed)
      const roster = client.getQueryCache().subscribe((e) => e.query.queryKey[0] === agentsKey[0] && changed())
      return () => (chats(), roster())
    },
    [client],
  )
  const last = useRef<Newest>(undefined)
  return useSyncExternalStore(watch, () => {
    const readAt = client.getQueryState(agentsKey)?.dataUpdatedAt ?? 0
    const now = newestChat(agent, useChats.getState().chats, readAt)
    const was = last.current
    const same =
      was &&
      now &&
      was.id === now.id &&
      was.title === now.title &&
      was.at === now.at &&
      was.main === now.main &&
      was.routine === now.routine &&
      was.reported === now.reported
    return same ? was : (last.current = now)
  })
}

/**
 * Whether a row is on screen, or about to be: its line is asked for only then,
 * so a long roster asks about the agents in sight, not all thirty at once.
 */
function useOnScreen(ref: RefObject<HTMLElement | null>) {
  const [on, setOn] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const observer = new IntersectionObserver(([entry]) => setOn(entry.isIntersecting), { rootMargin: '160px 0px' })
    observer.observe(el)
    return () => observer.disconnect()
  }, [ref])
  return on
}
