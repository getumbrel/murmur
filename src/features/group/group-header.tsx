import type { CSSProperties, ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { ChevronRight, Ellipsis, SquarePen } from 'lucide-react'
import { useLocation } from 'wouter'
import { backTo } from '@/features/chat-screen/back-to'
import { IconButton } from '@/ui/button'
import { Back } from '@/ui/bar'
import { GlassGroup } from '@/ui/glass'
import type { BuddyState } from '@/ui/buddy'
import { cn } from '@/lib/cn'
import { upFrom } from '@/lib/transitions'
import { joinNames } from '@shared/groups.ts'
import type { Group, GroupActivity } from '@/state/groups'
import { Rail } from '@/ui/rail'
import { WindowControlsGap } from '@/ui/titlebar'
import { MemberRow } from './member-row'

type Props = {
  group?: Group
  active?: GroupActivity
  working: boolean
  /** Stop was pressed; the round is winding down. */
  stopping?: boolean
  /** While you type: who's listening (everyone, or just who you mentioned). */
  listening: string[]
  mentioned: string[]
  showBack: boolean
  onOpen: () => void
  /** A clean start with the same agents. */
  onNewChat: () => void
  /** On the corner of the way back: what's waiting elsewhere (an unread count, a needs-you dot). */
  backBadge?: ReactNode
  /** Read out after where back goes, e.g. ", 2 unread". */
  backHint?: string
}

const ORB_STATE: Record<GroupActivity['phase'], BuddyState> = {
  thinking: 'thinking',
  working: 'working',
  replying: 'speaking',
  waiting: 'waiting',
}

export function subtitleFor(
  group: Group | undefined,
  active: GroupActivity | undefined,
  working: boolean,
  mentioned: string[] = [],
  stopping = false,
) {
  if (stopping) return 'Stopping…'
  if (active) {
    const name = active.member.name
    switch (active.phase) {
      case 'waiting':
        return `${name} needs your OK`
      case 'working':
        return `${name} is ${lowerFirst(active.label ?? 'working')}`
      case 'replying':
        return `${name} is replying…`
      case 'thinking':
        return `${name} is thinking…`
    }
  }
  if (working) return 'Talking it over…'
  const count = group?.members.length ?? 0
  // Writing to some of them: say who.
  const asking = group?.members.filter((m) => mentioned.includes(m.id)) ?? []
  if (asking.length && asking.length < count) return `To ${joinNames(asking.map((m) => m.name))}`
  return !group ? ' ' : count === 1 ? '1 agent' : `${count} agents`
}

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1)

export function GroupHeader({
  group,
  active,
  working,
  stopping,
  listening,
  mentioned,
  showBack,
  onOpen,
  onNewChat,
  backBadge,
  backHint = '',
}: Props) {
  const [location] = useLocation()
  const up = upFrom(location)
  const subtitle = subtitleFor(group, active, working, mentioned, stopping)
  const live = Boolean(active) || (working && !stopping)
  // The line takes the colour of whoever it's about.
  const addressed = !live && mentioned.length === 1 ? group?.members.find((m) => m.id === mentioned[0]) : undefined
  const hue = active?.member.hue ?? addressed?.hue

  // (In the capsule the two are its own ink; standing in the bar, the bar's quieter one. On the narrowest
  // phones, or at the largest text, the faces and the name need the room more than "…" does: they open
  // the same Group info, which the chevron after the name says.)
  const actions = (
    <>
      <IconButton
        size="lg"
        label="Group info"
        onClick={onOpen}
        disabled={!group}
        className={showBack ? 'text-ink! @max-[22rem]:hidden' : undefined}
      >
        <Ellipsis size={20} strokeWidth={2.25} aria-hidden />
      </IconButton>
      <IconButton size="lg" label="New chat" onClick={onNewChat} disabled={!group} className={showBack ? 'text-ink!' : undefined}>
        <SquarePen size={20} strokeWidth={1.85} aria-hidden />
      </IconButton>
    </>
  )

  return (
    // The same bar as a one-to-one chat's (chat-header.tsx), to the pixel, so moving between a chat
    // and a group nothing in it shifts: short of the sidebar's width the row spans the screen, the way
    // back and the capsule floating as soft glass 16px in from its edges; the faces and the name stand
    // on the page, and the thread dissolves before it reaches them (HeaderFade, in the screen).
    <header className="chat-header pt-(--bar-top) pointer-events-none absolute top-0 z-20 inset-x-safe @container">
      <div
        className={cn(
          'pointer-events-auto relative flex h-14 items-center desktop:h-(--titlebar-h)',
          showBack
            ? 'gap-2.5 px-4 @max-[17rem]:gap-1.5 rail:gap-1 rail:pr-0 rail:pl-2'
            : 'mx-auto max-w-[736px] gap-1 pr-0 pl-2 sm:pr-2',
        )}
      >
        <WindowControlsGap side="start" column={showBack ? undefined : 736} flexGap={showBack ? 10 : 4} />
        {showBack && (
          <Rail lead>
            <Back href={up} to={backTo(up)} hint={backHint}>
              {backBadge}
            </Back>
          </Rail>
        )}

        <button
          type="button"
          onClick={onOpen}
          disabled={!group}
          aria-label={group ? `${group.name}: group info` : undefined}
          className={cn(
            // In the desktop app it hugs the name, so the rest of the bar drags the window.
            'group/name pressable flex min-w-0 flex-1 items-center gap-2.5 rounded-full py-1 pr-3 text-left select-none desktop:flex-initial',
            // (As a chat's does: the name needs the room more than the air after it on the narrowest phones,
            // and at the largest text there every gap gives a little too.)
            '@max-[22rem]:pr-1 @max-[17rem]:gap-1.5 @max-[17rem]:pr-0',
            showBack ? 'rail:pl-2.5' : 'pl-2.5',
          )}
          title={group?.name}
        >
          {group ? (
            <span className="flex flex-none">
              <MemberRow
                members={group.members}
                size={34}
                max={4}
                active={active ? { id: active.member.id, state: ORB_STATE[active.phase] } : undefined}
                listening={listening}
                mentioned={mentioned}
              />
            </span>
          ) : (
            <span className="h-[34px] w-16 flex-none rounded-full bg-fill-2" />
          )}
          <span className="min-w-0 flex-1">
            {/* The same small chevron a chat's name has: it opens (Group info). It stays at every width,
                since where the room is tightest "…" has stepped out and this is the only sign of it. */}
            <span className="flex min-w-0 items-center gap-0.5">
              <span className="truncate text-subhead leading-5 font-semibold tracking-[-0.01em]">
                {group?.name ?? '\u00a0'}
              </span>
              {group && (
                <ChevronRight
                  size={14}
                  strokeWidth={2.5}
                  aria-hidden
                  className="flex-none text-ink-3 transition-transform duration-200 ease-[var(--ease-out)] [@media(hover:hover)]:group-hover/name:translate-x-0.5"
                />
              )}
            </span>
            <span className="relative block h-4 overflow-hidden">
              <AnimatePresence mode="popLayout" initial={false}>
                <motion.span
                  key={subtitle}
                  // Same roll as a one-to-one chat's line; leaving is quicker than arriving.
                  initial={{ opacity: 0, y: 12 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: -12, transition: { duration: 0.2, ease: [0.16, 1, 0.3, 1] } }}
                  transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                  className={cn(
                    'block truncate text-caption',
                    live || addressed ? 'hue-scope text-accent' : 'text-ink-3',
                  )}
                  style={hue !== undefined ? ({ '--hue': hue } as CSSProperties) : undefined}
                >
                  {subtitle}
                </motion.span>
              </AnimatePresence>
            </span>
          </span>
        </button>

        <span aria-hidden className="hidden flex-1 desktop:block" />
        {/* Group info and New chat: one lifted thing on a phone. (At the side of a folding iPhone they stand apart.) */}
        <Rail>{showBack ? <GlassGroup>{actions}</GlassGroup> : actions}</Rail>
        <WindowControlsGap side="end" column={showBack ? undefined : 736} flexGap={showBack ? 10 : 4} />
      </div>
    </header>
  )
}
