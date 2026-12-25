import type { HTMLAttributes, ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { ChevronRight, SquarePen } from 'lucide-react'
import { useLocation } from 'wouter'
import { IconButton } from '@/ui/button'
import { Back } from '@/ui/bar'
import { GlassGroup } from '@/ui/glass'
import { Buddy, type BuddyState } from '@/ui/buddy'
import { cn } from '@/lib/cn'
import { upFrom } from '@/lib/transitions'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'
import { backTo } from './back-to'
import { Hearts } from './hearts'

type Props = {
  agent?: { id: string; name: string; hue: number }
  buddy: BuddyState
  /** What the chat's called. */
  subtitle: string
  showBack: boolean
  onNewChat: () => void
  /** The agent's own page: its other chats, routines, memory and settings. */
  onOpenAgent: () => void
  /** Pinned just under the bar, e.g. the chat's goal. */
  below?: ReactNode
  /** On the corner of the way back: what's waiting elsewhere (an unread count, a needs-you dot). */
  backBadge?: ReactNode
  /** Read out after where back goes, e.g. ", 2 unread". */
  backHint?: string
  /** More things to do with the chat, before New chat (e.g. a "…" menu). */
  menu?: ReactNode
  /** Calling the agent, right before New chat: on a phone the two share one floating capsule. */
  call?: ReactNode
  /** Extra handlers for the agent's name, e.g. press and hold for that menu. */
  titleProps?: HTMLAttributes<HTMLButtonElement>
  /** Goes up each time you're sweet to the agent: hearts float out of its face. */
  vibes?: number
  /** Find in chat: while it's open, its bar is the whole header, on a strip of frost. */
  find?: ReactNode
  /** A project's chat goes by the project: its name and its tile stand where the agent's would, and lead to it. */
  project?: { name: string; face: ReactNode }
}

export function ChatHeader({
  agent,
  buddy,
  subtitle,
  showBack,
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
  project,
}: Props) {
  // Back to wherever this chat was opened from: its agent's page, or Home.
  const [location] = useLocation()
  const up = upFrom(location)
  const reduce = useReducedMotion()
  const name = project?.name ?? agent?.name
  const newChat = (
    <IconButton size="lg" label="New chat" onClick={onNewChat} disabled={!agent} className={showBack ? 'text-ink!' : undefined}>
      <SquarePen size={20} strokeWidth={1.85} aria-hidden />
    </IconButton>
  )
  return (
    // Nothing spans the screen here: the way back and the chat's buttons float as soft glass, the agent's
    // name stands on the page, and the thread dissolves before it reaches any of them (HeaderFade, in the
    // screen). (Only the bar itself takes touches; what hangs below it lets them through.)
    <header className="chat-header pt-(--bar-top) pointer-events-none absolute top-0 z-20 inset-x-safe @container">
      {/* Find's own ground: its field is a bar across the screen, so it keeps a strip of frost and an edge.
          It's in the page only while Find is: frost that can't be seen still costs a blur on every frame.
          (It comes and goes in step with HeaderFade, which steps aside for it.) */}
      <AnimatePresence initial={false}>
        {find && (
          <motion.div
            key="frost"
            aria-hidden
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: reduce ? 0.15 : 0.3, ease: [0.4, 0, 0.2, 1] }}
            className="glass absolute inset-x-0 top-0 h-[calc(3.5rem+var(--bar-top))] hairline-b desktop:h-(--titlebar-h)"
          />
        )}
      </AnimatePresence>
      {/* Short of the sidebar's width the row spans the screen, as every screen's does: the way back 16px in
          from the leading edge and the capsule 16px in from the trailing one, whatever column the thread
          keeps under them, so the way back is where the last screen's was (src/ui/bar.tsx). Wide, with no
          way back, the row is the thread's own column, and the agent's face and the new-chat glyph land on
          its margins. */}
      <div
        className={cn(
          'pointer-events-auto relative flex h-14 items-center desktop:h-(--titlebar-h)',
          showBack
            ? find
              ? 'gap-1 sm:pr-2'
              : 'gap-2.5 px-4 @max-[20rem]:gap-1.5 rail:gap-1 rail:pr-0 rail:pl-2'
            : cn('mx-auto max-w-[736px] gap-1 pr-0 sm:pr-2', find ? 'pl-0' : 'pl-2'),
        )}
      >
        <WindowControlsGap side="start" column={showBack ? undefined : 736} flexGap={showBack && !find ? 10 : 4} />
        {find}
        {/* (Kept in the page under Find, so the agent's face doesn't start over when it's put away.) */}
        <div className={find ? 'hidden' : 'contents'}>
          {showBack && (
            <Rail lead>
              <Back href={up} to={backTo(up, agent?.name)} hint={backHint}>
                {backBadge}
              </Back>
            </Rail>
          )}

          <button
            type="button"
            {...titleProps}
            onClick={onOpenAgent}
            disabled={!agent}
            aria-label={name && `${name}: chats and ${project ? 'notes' : 'settings'}`}
            className={cn(
              // In the desktop app it hugs the name, so the rest of the bar drags the window.
              'group/agent pressable flex min-w-0 flex-1 items-center gap-2.5 rounded-full py-1 pr-3 text-left select-none desktop:flex-initial',
              // On the narrowest phones the name needs the room more than the air after it does, and at the
              // largest text there every gap gives a little too. (The capsule gives as well: src/ui/glass.tsx,
              // and New chat while a call is on, talk.css.)
              '@max-[22rem]:pr-1 @max-[20rem]:gap-1.5 @max-[20rem]:pr-0',
              showBack ? 'rail:pl-2.5' : 'pl-2.5',
            )}
            title={project ? `${name}: its chats and what it knows` : name && `${name}’s chats and settings`}
          >
            {project ? (
              <span className="relative flex-none @max-[20rem]:hidden">{project.face}</span>
            ) : agent ? (
              <span className="relative flex-none @max-[20rem]:hidden">
                <Buddy hue={agent.hue} size={34} state={buddy} seed={agent.id} />
                <Hearts count={vibes} />
              </span>
            ) : (
              <span className="size-[34px] flex-none rounded-full bg-fill-2 @max-[20rem]:hidden" />
            )}
            <span className="min-w-0 flex-1">
              {/* A small chevron after the name says it opens, as a contact's name does in Messages. */}
              <span className="flex min-w-0 items-center gap-0.5">
                <span className="truncate text-subhead leading-5 font-semibold tracking-[-0.01em]">
                  {name ?? '\u00a0'}
                </span>
                {agent && (
                  <ChevronRight
                    size={14}
                    strokeWidth={2.5}
                    aria-hidden
                    className="flex-none text-ink-3 transition-transform @max-[20rem]:hidden duration-200 ease-[var(--ease-out)] [@media(hover:hover)]:group-hover/agent:translate-x-0.5"
                  />
                )}
              </span>
              <span className="relative block h-4 overflow-hidden">
                <AnimatePresence mode="popLayout" initial={false}>
                  <motion.span
                    key={subtitle}
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -12, transition: { duration: reduce ? 0.15 : 0.2, ease: [0.16, 1, 0.3, 1] } }}
                    transition={{ duration: reduce ? 0.15 : 0.28, ease: [0.16, 1, 0.3, 1] }}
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
            {showBack ? (
              // Call and New chat, one lifted thing. (At the side of a folding iPhone they stand apart, each its own button.)
              <GlassGroup>
                {call}
                {newChat}
              </GlassGroup>
            ) : (
              <>
                {menu}
                {call}
                {newChat}
              </>
            )}
          </Rail>
        </div>
        <WindowControlsGap side="end" column={showBack ? undefined : 736} flexGap={showBack && !find ? 10 : 4} />
      </div>
      {below}
    </header>
  )
}
