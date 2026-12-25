import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Check } from 'lucide-react'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import { changedSchedule, type AskedRoutine, type RoutineApproval, type RoutineChange } from '@shared/routine-approval.ts'
import { Glyph } from '@/features/routines/glyph'
import { RoutineCard } from '@/features/routines/routine-card'
import { capitalize, describeWhen, parseSchedule, relativeDate } from '@/features/routines/schedule'
import { iconFor } from '@/features/routines/templates'
import { useMediaContext } from '@/features/media/context'
import { routinesKey, useRoutines, type Routine } from '@/state/routines'
import { useAgentTimezone } from '@/state/timezone'

/** What an agent suggests setting up, or changing: each routine as it'll be, before you say yes. */
export function RoutinePreview({ asked, agentId, picked, onPick }: { asked: RoutineApproval; agentId?: string; picked: number[]; onPick: (picked: number[]) => void }) {
  const zone = useAgentTimezone(agentId).data || undefined
  if (asked.kind === 'change') {
    return (
      <Panel className="mt-3">
        <Row icon={<Glyph icon={iconFor(undefined, asked.name)} size={36} />} name={asked.name} when={asked.next && `Next: ${relativeDate(Date.parse(asked.next), { withTime: true, zone: clock(asked.next, zone) })}`} />
        <dl className="hairline-t grid gap-2.5 px-3 pt-2.5 pb-3">
          {asked.changes.map((change, i) => (
            <Change key={i} change={change} />
          ))}
        </dl>
      </Panel>
    )
  }
  if (!asked.pick) return <Panel className="mt-3"><Suggested routine={asked.routines[0]} zone={zone} /></Panel>
  return (
    <div role="group" aria-label="Routines to set up" className="mt-3 flex flex-col gap-2">
      {asked.routines.map((routine, i) => {
        const on = picked.includes(i)
        return (
          <Panel key={i}>
            <Suggested routine={routine} zone={zone} on={on} onToggle={() => onPick(on ? picked.filter((p) => p !== i) : [...picked, i])} />
          </Panel>
        )
      })}
    </div>
  )
}

const Panel = ({ children, className }: { children: ReactNode; className?: string }) => (
  <div className={cn('overflow-hidden rounded-sm bg-sunken ring-[0.5px] ring-line', className)}>{children}</div>
)

function Row({ icon, name, when, end }: { icon: ReactNode; name: string; when?: string; end?: ReactNode }) {
  return (
    <span className="flex items-center gap-3 px-3 py-2.5 text-left">
      {icon}
      <span className="min-w-0 flex-1">
        <span className="block text-body font-semibold tracking-[-0.01em] wrap-break-word">{name}</span>
        {when && <span className="block text-footnote text-ink-2">{when}</span>}
      </span>
      {end}
    </span>
  )
}

function Suggested({ routine, zone, on, onToggle }: { routine: AskedRoutine; zone?: string; on?: boolean; onToggle?: () => void }) {
  const row = (
    <Row
      icon={<Glyph icon={iconFor(routine.schedule?.kind === 'once' ? 'custom-once' : undefined, routine.name)} size={36} />}
      name={routine.name}
      when={whenOf(routine, zone)}
      end={
        onToggle && (
          <span
            className={cn(
              'grid size-6 flex-none place-items-center rounded-full transition-[background-color,box-shadow] duration-200',
              on ? 'bg-accent text-accent-ink' : 'ring-[1.5px] ring-line-strong ring-inset',
            )}
          >
            {on && <Check size={14} strokeWidth={3} aria-hidden className="animate-pop" />}
          </span>
        )
      }
    />
  )
  const more = [ends(routine), mayUse(routine.tools), sends(routine.sendsTo)].filter(Boolean).join(' ')
  return (
    <>
      {onToggle ? (
        <button
          type="button"
          role="checkbox"
          aria-checked={on}
          onClick={() => {
            haptic('select')
            onToggle()
          }}
          className="block w-full transition-colors focus-visible:-outline-offset-2 hover:bg-fill-1 active:bg-fill-2"
        >
          {row}
        </button>
      ) : (
        row
      )}
      <div className={cn('hairline-t px-3 pt-2 pb-2.5 transition-opacity duration-200', onToggle && !on && 'opacity-55')}>
        <Words text={routine.prompt} lines={onToggle ? 'line-clamp-2' : 'line-clamp-4'} />
        {more && <p className="mt-1.5 text-footnote text-ink-3">{more}</p>}
      </div>
    </>
  )
}

/** The request, as it's written: long ones fold, with Show more. */
function Words({ text, lines }: { text: string; lines: string }) {
  const ref = useRef<HTMLParagraphElement>(null)
  const [open, setOpen] = useState(false)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (el && !open) setClipped(el.scrollHeight > el.clientHeight + 1)
  }, [text, open])
  return (
    <>
      <p ref={ref} className={cn('text-subhead leading-5 wrap-break-word whitespace-pre-wrap text-ink', !open && lines)}>
        {text}
      </p>
      {(clipped || open) && (
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="relative mt-1 text-footnote font-medium text-ink-2 select-none hover:text-ink after:absolute after:-inset-x-2 after:-inset-y-3"
        >
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </>
  )
}

/** Every time here is on the agent's clock. One Hermes gave in UTC has to be put on it, in its `zone`. */
const clock = (at: string | undefined, zone?: string) => (at?.endsWith('Z') ? zone : undefined)

/** "Every day at 8:00 AM", and for a schedule Murmur has no words for, when it starts. */
function whenOf({ schedule, first }: AskedRoutine, zone?: string) {
  const when = parseSchedule(schedule)
  const at = first ? Date.parse(first) : NaN
  const starts = Number.isNaN(at) ? '' : relativeDate(at, { withTime: true, zone: clock(first, zone) })
  const said = describeWhen(when, schedule?.kind === 'cron' ? schedule.expr : '', clock(first, zone))
  // (No words for it either: a cron line is nothing to read.)
  if (when || (said && said !== (schedule as { expr?: string }).expr)) return capitalize(said)
  return starts ? `Starts ${starts}` : undefined
}

const ends = ({ times, schedule }: AskedRoutine) =>
  times && schedule?.kind !== 'once' ? (times === 1 ? 'Runs once.' : `Runs ${times} times, then stops.`) : ''

// Hermes's sets of tools, as what they let a routine do. One not here is said by its name.
const USES: Record<string, string> = {
  terminal: 'run commands',
  process: 'run commands',
  code_execution: 'run code',
  file: 'change files',
  files: 'change files',
  browser: 'use its browser',
  computer_use: 'use a computer',
  mcp: 'use your apps',
  messaging: 'send messages',
  homeassistant: 'control your home',
  image_gen: 'make pictures',
  tts: 'record voice notes',
  memory: 'update its memory',
  skills: 'use its skills',
  delegation: 'send helpers',
  todo: '',
  clarify: '',
  cronjob: 'set up routines',
}

/** What it may do while you're not there, when that's more than looking things up. */
function mayUse(tools: AskedRoutine['tools']) {
  if (!tools) return ''
  if (tools === 'all') return 'On its own, it can use everything it uses here.'
  const uses = [...new Set(tools.map((t) => USES[t] ?? `use ${t.replace(/[_-]+/g, ' ')}`))].filter(Boolean)
  return uses.length ? `On its own, it can ${new Intl.ListFormat('en', { type: 'conjunction' }).format(uses)}.` : ''
}

const sends = (to?: string) => {
  if (!to) return ''
  const places = [...new Set(to.split(', ').map((t) => capitalize(t.split(':')[0].trim())))]
  return `It sends what it finds to ${new Intl.ListFormat('en', { type: 'conjunction' }).format(places)}.`
}

// What a change changes, for the few Murmur has words for. The rest is said as Hermes says it.
const FIELD: Record<string, string> = {
  prompt: 'What it does',
  schedule: 'When',
  runs: 'How many times',
  'delivers to': 'Where it reports',
  model: 'Model',
  tools: 'What it can use',
  skills: 'Skills',
  timezone: 'Timezone',
  state: 'On or off',
}

function Change({ change: { field, was, now } }: { change: RoutineChange }) {
  const say = (text: string) => {
    const schedule = field === 'schedule' ? changedSchedule(text) : undefined
    return schedule ? capitalize(describeWhen(parseSchedule(schedule), text)) : text
  }
  return (
    <div>
      <dt className="text-footnote text-ink-3">{FIELD[field] ?? capitalize(field)}</dt>
      {was && field !== 'prompt' && <dd className="text-subhead leading-5 wrap-break-word text-ink-3 line-through decoration-ink-3/50">{say(was)}</dd>}
      <dd>{now ? <Words text={say(now)} lines="line-clamp-4" /> : <span className="text-subhead text-ink-2">None</span>}</dd>
    </div>
  )
}

/** The routines you said yes to, where you said it: each as its card, once Hermes has it. */
export function SetUp({ agentId, names, settled, children }: { agentId: string; names: string[]; settled?: boolean; children?: ReactNode }) {
  const routines = useSuggested(agentId, names)
  const qc = useQueryClient()
  // They're made as your yes lands, here or on another device: read them then.
  const missing = routines.length < names.length
  useEffect(() => {
    if (settled || missing) void qc.invalidateQueries({ queryKey: routinesKey(agentId) })
  }, [settled, missing, qc, agentId])
  if (!routines.length) return children
  return (
    <div className="flex flex-col gap-2">
      {routines.map((r) => (
        <RoutineCard key={r.id} agentId={agentId} routineId={r.id} />
      ))}
    </div>
  )
}

/** Suggested routines this chat has now, by name: the newest of each. */
function useSuggested(agentId: string, names: string[]): Routine[] {
  const chatId = useMediaContext().sessionId
  const routines = useRoutines(agentId).data
  if (!chatId || !routines) return []
  const here = routines.filter((r) => (r.chat ?? r.from) === chatId).reverse()
  return [...new Set(names)].flatMap((name) => here.find((r) => r.name === name) ?? [])
}
