import { usePrefersReducedMotion } from '@/lib/use-media'
import { useState } from 'react'
import * as Popover from '@radix-ui/react-popover'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import { Link, useLocation, useRoute } from 'wouter'
import { ArrowRight, MoreHorizontal, Repeat, SquarePen } from 'lucide-react'
import type { Agent } from '@/state/agents'
import { Grow } from '@/ui/grow'
import { Skeleton } from '@/ui/skeleton'
import { cn } from '@/lib/cn'
import { agentOrder, useAgentChatList, useChatActions, useUnread, type AgentChat } from '@/features/agent-page/chats'
import { chatOptions, ChatRowMenu, PinMark } from '@/features/agent-page/chat-list'
import { RenameChatSheet } from '@/features/agent-page/rename-chat'
import { useLongPress } from './row-menu'

// An agent's pinned and latest chats, tucked under its row in the sidebar,
// with a way through to all of them (screens/chats.tsx). Text only, on the row's name
// column, so the list stays calm: a chat the agent is working in keeps its
// place, its title aglow, and moves up when the reply lands; one waiting on
// you leads the rest, its name in ink with a dot in the agent's colour at its
// end. Right-click a chat, or its "…", to pin, rename, archive or delete it.

const SHOWN = 4

// The main chat and pins never cost a recent chat its place.
const sidebarChats = (chats: AgentChat[]) => agentOrder(chats, SHOWN)
const spring = { type: 'spring', duration: 0.34, bounce: 0 } as const

export function NestedChats({
  id,
  agent,
  open,
  openChatId,
}: {
  id: string
  agent: Agent
  open: boolean
  openChatId?: string
}) {
  return (
    <Fold id={id} open={open}>
      <List agent={agent} openChatId={openChatId} />
    </Fold>
  )
}

/** Chats unfolding under a row in the sidebar: an agent's, or a group's (nested-group-chats.tsx). */
export function Fold({ id, open, children }: { id: string; open: boolean; children: React.ReactNode }) {
  const calm = usePrefersReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          key="chats"
          id={id}
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: 'auto', opacity: 1 }}
          exit={{ height: 0, opacity: 0, transition: calm ? { duration: 0.12 } : { ...spring, duration: 0.26 } }}
          transition={calm ? { duration: 0.12 } : spring}
          className="overflow-hidden"
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  )
}

/** Is the page of all this agent's chats the one that's open? */
const useOnAllChats = (agentId: string) => useRoute('/chats/:agent')[1]?.agent === agentId

/**
 * Does the sidebar show what's open under its agent, this chat or "All chats"
 * for the page of them (so the agent's own row needn't be highlighted)?
 */
export function useShowsChat(agentId: string, open: boolean, chatId: string | undefined) {
  const all = useOnAllChats(agentId)
  const { data } = useAgentChatList(open && (chatId || all) ? agentId : undefined, { browsing: false })
  if (!data) return false
  return all ? data.length > 0 : !!chatId && sidebarChats(data).some((c) => c.id === chatId)
}

function List({ agent, openChatId }: { agent: Agent; openChatId?: string }) {
  const { data, isPending, refetch } = useAgentChatList(agent.id, { browsing: false })
  const chats = data ? sidebarChats(data) : []
  const act = useChatActions(agent.id)
  const [renaming, setRenaming] = useState<AgentChat | null>(null)
  const [, navigate] = useLocation()
  const all = useOnAllChats(agent.id)
  // Folding away: out of reach (and out of ⌥↑/⌥↓'s walk) while it goes.
  const leaving = !useIsPresent()
  return (
    // Content (and the row highlights) on the name column: 8px + 10px + a 40px Buddy + 12px.
    <Grow>
      <ul
        className="space-y-px pt-0.5 pb-2 ps-13"
        aria-label={`${agent.name}’s recent chats`}
        data-leaving={leaving || undefined}
        inert={leaving}
      >
        {isPending ? (
          [64, 48, 56].map((w, i) => (
            <li key={i} className="flex h-8 pointer-coarse:h-[max(44px,2.75rem)] items-center px-2.5">
              <Skeleton className="h-2.5 rounded-full" style={{ width: `${w}%` }} />
            </li>
          ))
        ) : !data ? (
          <li className="px-2.5 py-1.5 text-footnote text-ink-3">
            Can’t load chats right now.{' '}
            <button type="button" onClick={() => void refetch()} className="pressable font-medium text-accent">
              Try again
            </button>
          </li>
        ) : chats.length === 0 ? (
          <li>
            <Item href={`/chat/${agent.id}/new`} muted>
              <SquarePen size={14} strokeWidth={2} aria-hidden className="flex-none" />
              <span className="truncate">Start a chat</span>
            </Item>
          </li>
        ) : (
          chats.map((chat) => (
            <li key={chat.id}>
              <ChatItem
                agent={agent}
                chat={chat}
                selected={chat.id === openChatId}
                menu={
                  chatOptions(chat, act, {
                    rename: setRenaming,
                    // Out of the chat that's open, to its agent's main one.
                    leave: chat.id === openChatId ? () => navigate(act.away(chat), { replace: true }) : undefined,
                  }).menu
                }
              />
            </li>
          ))
        )}
        {!isPending && chats.length > 0 && (
          <li>
            <Item href={`/chats/${agent.id}`} selected={all} muted>
              <span className="truncate">All chats</span>
              <ArrowRight size={13} strokeWidth={2} aria-hidden className="flex-none" />
            </Item>
          </li>
        )}
      </ul>
      <RenameChatSheet
        agent={agent}
        chat={renaming}
        onClose={() => setRenaming(null)}
        onRename={(title) => act.rename(renaming!, title)}
      />
    </Grow>
  )
}

// While the "…" shows, the trailing marks step aside for it and the title ends short of it.
const makesWay =
  'transition-opacity [@media(hover:hover)]:group-hover/chat:opacity-0 [@media(hover:hover)]:group-has-[:focus-visible]/chat:opacity-0 [@media(hover:hover)]:group-has-[[data-open]]/chat:opacity-0'
const clearsMore =
  '[@media(hover:hover)]:group-hover/chat:pe-8 [@media(hover:hover)]:group-has-[:focus-visible]/chat:pe-8 [@media(hover:hover)]:group-has-[[data-open]]/chat:pe-8'

function ChatItem({
  agent,
  chat,
  selected,
  menu,
}: {
  agent: Agent
  chat: AgentChat
  selected: boolean
  menu: ReturnType<typeof chatOptions>['menu']
}) {
  const unread = useUnread(chat, agent.id)
  const [open, setOpen] = useState(false)
  const press = useLongPress(() => setOpen(true))
  const has = menu.length > 0
  const item = (
    <Item
      href={`/chat/${agent.id}/${chat.id}`}
      selected={selected}
      open={open}
      title={chat.result && chat.preview ? `${chat.title} · ${chat.preview}` : chat.title}
      press={has ? press : undefined}
      className={has ? clearsMore : undefined}
      nav
    >
      <span
        className={cn(
          'min-w-0 flex-1 truncate',
          unread && 'font-medium text-ink',
          chat.busy === 'working' && 'text-shimmer',
          // Waiting on you: its name stands out in ink, and the dot at its end, in the agent's colour, says why, as a chat's row does on a phone.
          chat.busy === 'waiting' && 'font-medium text-ink',
        )}
      >
        {chat.title}
        {chat.busy && <span className="sr-only">{chat.busy === 'waiting' ? ', needs you' : ', working'}</span>}
      </span>
      {/* Trailing, so every title keeps the list's left edge. */}
      <span className={cn('flex flex-none items-center gap-1.5', has && makesWay)}>
        {chat.pinned && <PinMark className="text-ink-3" />}
        {chat.routine && (
          <Repeat size={12} strokeWidth={2.25} role="img" aria-label="Routine" className="flex-none text-ink-3" />
        )}
        {chat.busy === 'waiting' ? (
          <span aria-hidden className="size-2 flex-none rounded-full bg-accent" />
        ) : (
          unread && <span role="img" aria-label="New messages" className="size-1.5 flex-none rounded-full bg-accent" />
        )}
      </span>
    </Item>
  )
  if (!has) return item
  return (
    <Popover.Root open={open} onOpenChange={setOpen} modal>
      <Popover.Anchor asChild>
        <div className="group/chat relative">
          {item}
          <button
            type="button"
            onClick={() => setOpen(true)}
            aria-label={`More for “${chat.title}”`}
            aria-haspopup="menu"
            data-open={open || undefined}
            className={cn(
              'pressable absolute top-1/2 end-1 hidden size-6 -translate-y-1/2 place-items-center rounded-full text-ink-3 hover:bg-fill-2 hover:text-ink',
              'opacity-0 transition-opacity duration-150 ease-out group-hover/chat:opacity-100 focus-visible:opacity-100 data-open:opacity-100 [@media(hover:hover)]:grid',
            )}
          >
            <MoreHorizontal size={14} strokeWidth={2} aria-hidden />
          </button>
        </div>
      </Popover.Anchor>
      <ChatRowMenu agentId={agent.id} chat={chat} menu={menu} open={open} roomy={false} close={() => setOpen(false)} />
    </Popover.Root>
  )
}

/** One line under a row in the sidebar: a chat, or a way on to more of them. */
export function Item({
  href,
  selected,
  open,
  muted,
  title,
  nav,
  press,
  className,
  children,
}: {
  href: string
  selected?: boolean
  /** Its menu is open. */
  open?: boolean
  muted?: boolean
  title?: string
  /** A chat ⌥↑/⌥↓ can land on. */
  nav?: boolean
  press?: ReturnType<typeof useLongPress>
  className?: string
  children: React.ReactNode
}) {
  return (
    <Link
      href={href}
      title={title}
      data-nav={nav ? 'chat' : undefined}
      aria-current={selected ? 'page' : undefined}
      {...press}
      className={cn(
        'relative isolate flex h-8 pointer-coarse:h-[max(44px,2.75rem)] items-center gap-1.5 rounded-md px-2.5 text-footnote select-none [-webkit-touch-callout:none]',
        'transition-colors duration-150 active:bg-fill-2',
        selected ? 'font-medium text-ink' : cn(muted ? 'text-ink-3' : 'text-ink-2', 'hover:bg-fill-1 hover:text-ink'),
        open && !selected && 'bg-fill-1 text-ink',
        className,
      )}
    >
      {/* The sidebar's one selection, gliding here from the agent's row. */}
      {selected && (
        <motion.span
          layoutId="roster-selection"
          aria-hidden
          className="absolute inset-0 -z-10 rounded-md bg-accent-soft"
          transition={{ type: 'spring', duration: 0.38, bounce: 0.12 }}
        />
      )}
      {children}
    </Link>
  )
}
