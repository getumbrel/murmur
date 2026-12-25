import type { ReactNode } from 'react'
import { usePrefersReducedMotion } from '@/lib/use-media'
import { AnimatePresence, motion } from 'motion/react'
import type { Agent } from '@/state/agents'
import { useRoutines } from '@/state/routines'
import { useHermesGateway } from '@/state/hermes-gateway'
import { useMemories } from '@/state/memory'
import { Skeleton } from '@/ui/skeleton'
import { BookIcon, IconChip, MemoryIcon, PasswordsIcon, RoutinesIcon } from '@/ui/icons'
import { AppsGlyph } from '@/features/apps'
import { useAppsGlance } from '@/features/apps/glance'
import { MessagingGlyph, messagingNote, MESSENGERS, useMessaging } from '@/features/messaging'
import { useVault } from '@/state/vault'
import { isLearned, useSkills } from '@/state/skills'

// The six things you do with an agent besides talking to it, as tiles that
// each say where things stand: "2 on", "7 saved", "3 learned", "Off", or
// "1 waiting" when someone's asking to message it.

type Props = {
  agent: Agent
  onRoutines: () => void
  onMemory: () => void
  onSkills: () => void
  onApps: () => void
  onPasswords: () => void
  onMessaging: () => void
}

export function QuickActions({ agent, onRoutines, onMemory, onSkills, onApps, onPasswords, onMessaging }: Props) {
  const routines = useRoutines(agent.id)
  const gateway = useHermesGateway(agent.id)
  const memories = useMemories(agent.id)
  const skills = useSkills(agent.id)
  const apps = useAppsGlance(agent.id)
  const vault = useVault(agent.id)
  const messaging = useMessaging(agent.id)

  const routineNote = note(routines, (all) => {
    const on = all.filter((r) => r.enabled).length
    // Switched on is no use if nothing's there to run them.
    return on ? (gateway.off ? 'Not running' : `${on} on`) : all.length ? 'Paused' : 'None yet'
  })
  const memoryNote = note(memories, (all) => (all.length ? `${all.length} saved` : 'Empty'))
  // What it learned with you; until then, what it came with.
  const skillsNote = note(skills, (all) => {
    const learned = all.filter(isLearned).length
    return learned ? `${learned} learned` : all.length ? `${all.length} built in` : 'None yet'
  })
  // Its own apps and servers, its email and apps through Nous (which every agent shares), as icons in the folder.
  const appsOn = apps.on.map((a) => a.icon)
  const appsNote = apps.busy
    ? 'Connecting'
    : apps.unread
      ? 'Open'
      : !apps.loaded
        ? undefined
        : appsOn.length
          ? `${appsOn.length} on`
          : apps.any
            ? 'Off'
            : 'None yet'
  const passwordsNote = note(vault, (all) => (all.length ? `${all.length} saved` : 'None yet'))
  // The apps you can text it from that are on right now, as marks in their folder.
  const texting = MESSENGERS.filter((m) => messaging[m].live)

  // Two rows of three on a phone: what it knows and does, then what it
  // connects to, signs in with, and where you reach it. One row when there's room:
  // a wide window can still give the page a phone's width, beside the list or on one page of a fold.
  return (
    <div className="@container">
      <div className="grid grid-cols-2 gap-2 @min-[18rem]:grid-cols-3 @min-[36rem]:grid-cols-6">
        <Tile label="Routines" note={routineNote} onClick={onRoutines} icon={<IconChip icon={RoutinesIcon} size={32} radius={10} />} />
        <Tile label="Memory" note={memoryNote} onClick={onMemory} icon={<IconChip icon={MemoryIcon} size={32} radius={10} />} />
        <Tile label="Skills" note={skillsNote} onClick={onSkills} icon={<IconChip icon={BookIcon} size={32} radius={10} />} />
        <Tile label="Apps" note={appsNote} onClick={onApps} icon={<AppsGlyph names={appsOn} />} />
        <Tile label="Passwords" note={passwordsNote} onClick={onPasswords} icon={<IconChip icon={PasswordsIcon} size={32} radius={10} />} />
        <Tile label="Messaging" note={messagingNote(messaging)} onClick={onMessaging} icon={<MessagingGlyph on={texting} />} />
      </div>
    </div>
  )
}

/** What a tile says of its list once that's in. Until then nothing, or, when it couldn't be read, just "Open". */
const note = <T,>({ data, isLoadingError }: { data: T[] | undefined; isLoadingError: boolean }, say: (all: T[]) => string) =>
  data ? say(data) : isLoadingError ? 'Open' : undefined

function Tile({
  label,
  note,
  icon,
  onClick,
}: {
  label: string
  /** Where it stands; undefined while that's loading. */
  note?: string
  icon: ReactNode
  onClick: () => void
}) {
  const calm = usePrefersReducedMotion()
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={note ? `${label}, ${note}` : label}
      className="pressable flex min-w-0 flex-col items-center rounded-xl bg-fill-1 px-1 pt-3.5 pb-3 select-none hover:bg-fill-2 active:bg-fill-2"
    >
      {icon}
      <span className="mt-2 max-w-full text-footnote [overflow-wrap:anywhere] font-medium tracking-[-0.01em]">{label}</span>
      <span className="relative mt-px flex h-4 max-w-full items-center justify-center">
        <AnimatePresence mode="popLayout" initial={false}>
          {note ? (
            <motion.span
              key={note}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: calm ? 0.12 : 0.22, ease: [0.16, 1, 0.3, 1] }}
              className="block truncate text-caption text-ink-3"
            >
              {note}
            </motion.span>
          ) : (
            <motion.span key="loading" exit={{ opacity: 0, transition: { duration: 0.12 } }} className="flex">
              <Skeleton className="h-2 w-10 rounded-full" />
            </motion.span>
          )}
        </AnimatePresence>
      </span>
    </button>
  )
}
