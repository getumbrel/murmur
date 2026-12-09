import type { HTMLAttributes, ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronLeft, ChevronRight, SquarePen } from 'lucide-react'
import { Link, useLocation } from 'wouter'
import { IconButton } from '@/ui/button'
import { Orb, type OrbState } from '@/ui/orb'
import { cn } from '@/lib/cn'
import { upFrom } from '@/lib/transitions'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'
import { Hearts } from './hearts'

type Props = {
  agent?: { id: string; name: string; hue: number }
  orb: OrbState
  /** What the chat's called. */
  subtitle: string
  showBack: boolean
  /** Messages are scrolled beneath it: frost it and draw the edge. */
  scrolled: boolean
  onNewChat: () => void
  /** The agent's own page: its other chats, routines, memory and settings. */
  onOpenAgent: () => void
  /** Pinned just under the bar, e.g. the chat's goal. */
  below?: ReactNode
  /** Beside the back chevron: what's waiting elsewhere (an unread count, a needs-you dot). */
  backBadge?: ReactNode
  /** Read out with "Back", e.g. ", 2 unread". */
  backHint?: string
  /** More things to do with the chat, before New chat (e.g. a "…" menu). */
  menu?: ReactNode
  /** Calling the agent, right before New chat. */
  call?: ReactNode
  /** Extra handlers for the agent's name, e.g. press and hold for that menu. */
  titleProps?: HTMLAttributes<HTMLButtonElement>
  /** Goes up each time you're sweet to the agent: hearts float out of its face. */
  vibes?: number
  /** Find in chat: while it's open, its bar is the whole header. */
  find?: ReactNode
}

export function ChatHeader({
  agent,
  orb,
  subtitle,
  showBack,
  scrolled,
  onNewChat,
  onOpenAgent,
  below,
  backBadge,
  backHint = '',
  menu,
  call,
  titleProps,
  vibes,
  find,
}: Props) {
  // Back to wherever this chat was opened from: its agent's page, or Home.
  const [location] = useLocation()
  const up = upFrom(location)
  return (
    // (Only the bar itself takes touches; what hangs below it lets them through.)
    <header className="safe-top pointer-events-none absolute top-0 z-20 inset-x-safe @container">
      <div
        aria-hidden
        className={cn(
          'glass absolute inset-x-0 top-0 h-[calc(3.5rem+env(safe-area-inset-top))] hairline-b transition-opacity duration-300 desktop:h-(--titlebar-h)',
          !scrolled && !find && 'opacity-0',
        )}
      />
      {/* The back chevron's stroke and the new-chat glyph land on the
          thread's own 16px (24px) margins, so the bar and the messages share
          one left and one right edge. The buttons keep their full 44px. */}
      <div
        className={cn(
          'pointer-events-auto relative mx-auto flex h-14 max-w-[736px] items-center gap-1 pr-0 sm:pr-2 desktop:h-(--titlebar-h)',
          find ? 'pl-0' : showBack ? 'pl-0 sm:pl-2 rail:pl-2' : 'pl-2',
        )}
      >
        <WindowControlsGap side="start" column={736} flexGap={4} />
        {find}
        {/* (Kept in the page under Find, so the agent's face doesn't start over when it's put away.) */}
        <div className={find ? 'hidden' : 'contents'}>
          {showBack && (
            <Rail lead>
              <Link
                href={up}
                aria-label={`${up === '/' ? 'All chats' : 'Back'}${backHint}`}
                className="pressable relative z-10 -mr-2.5 flex h-11 min-w-11 flex-none items-center rounded-full pr-2.5 pl-1.5 text-accent hover:bg-fill-1 rail:mr-0"
              >
                <ChevronLeft size={26} strokeWidth={2} aria-hidden className="flex-none" />
                {backBadge}
              </Link>
            </Rail>
          )}

          <button
            type="button"
            {...titleProps}
            onClick={onOpenAgent}
            disabled={!agent}
            aria-label={agent ? `${agent.name}: chats and settings` : undefined}
            className={cn(
              // In the desktop app it hugs the name, so the rest of the bar drags the window.
              'group/agent pressable flex min-w-0 flex-1 items-center gap-2.5 rounded-full py-1 pr-3 text-left select-none desktop:flex-initial',
              showBack ? 'rail:pl-2.5' : 'pl-2.5',
            )}
            title={agent ? `${agent.name}’s chats and settings` : undefined}
          >
            {agent ? (
              <span className="relative flex-none">
                <Orb hue={agent.hue} size={34} state={orb} seed={agent.id} />
                <Hearts count={vibes} />
              </span>
            ) : (
              <span className="size-[34px] flex-none rounded-full bg-fill-2" />
            )}
            <span className="min-w-0 flex-1">
              {/* A small chevron after the name says it opens, as a contact's name does in Messages. */}
              <span className="flex min-w-0 items-center gap-0.5">
                <span className="truncate text-subhead leading-5 font-semibold tracking-[-0.01em]">
                  {agent?.name ?? ' '}
                </span>
                {agent && (
                  <ChevronRight
                    size={14}
                    strokeWidth={2.5}
                    aria-hidden
                    className="flex-none text-ink-3 transition-transform duration-200 ease-[var(--ease-out)] [@media(hover:hover)]:group-hover/agent:translate-x-0.5"
                  />
                )}
              </span>
              <span className="relative block h-4 overflow-hidden">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={subtitle}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -12, transition: { duration: 0.2, ease: [0.16, 1, 0.3, 1] } }}
                    transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                    className="block truncate text-caption text-ink-3"
                  >
                    {subtitle}
                  </motion.span>
                </AnimatePresence>
              </span>
            </span>
          </button>

          <span aria-hidden className="hidden flex-1 desktop:block" />
          <Rail>
            {menu}
            {call}
            <IconButton size="lg" label="New chat" onClick={onNewChat} disabled={!agent}>
              <SquarePen size={20} strokeWidth={1.85} aria-hidden />
            </IconButton>
          </Rail>
        </div>
        <WindowControlsGap side="end" column={736} flexGap={4} />
      </div>
      {below}
    </header>
  )
}
