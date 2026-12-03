import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion, type Variants } from 'motion/react'
import { Check, ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { Sheet } from '@/ui/sheet'
import { Button } from '@/ui/button'
import { Buddy } from '@/ui/buddy'
import { Skeleton } from '@/ui/skeleton'
import { ConfirmCard } from '@/ui/confirm-card'
import { Grow } from '@/ui/grow'
import { Toggle } from '@/ui/toggle'
import { ListGroup, ListRow } from '@/ui/list'
import { Label } from '@/ui/field'
import { BookIcon, IconChip } from '@/ui/icons'
import { TellField } from '@/ui/tell-field'
import { cn } from '@/lib/cn'
import { haptic } from '@/lib/haptics'
import { useMedia } from '@/lib/use-media'
import { Markdown } from '@/features/chat/lazy-markdown'
import type { Agent } from '@/state/agents'
import {
  byCategory,
  coverLine,
  DESCRIPTION_LIMIT,
  isLearned,
  skillTitle,
  usageLine,
  useSkillActions,
  useSkills,
  useSkillText,
  type Skill,
} from '@/state/skills'

// An agent's skills: how it does things. First what it learned with you,
// each a card you can open, read, change or forget; then the ones it came
// with, a row away, each with a switch. A line at the top teaches it a new
// one: what's typed goes to the agent in a chat of its own, and it writes the
// skill down itself.

type Props = {
  agent: Agent
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Called with what the person typed in "Teach {agent} a new skill". Without it the field is hidden. */
  onTeach?: (text: string) => void
}

type Route = { to: 'list' } | { to: 'skill'; name: string } | { to: 'came' } | { to: 'installed' }

const spring = { type: 'spring', duration: 0.35, bounce: 0 } as const
const ease = [0.16, 1, 0.3, 1] as const
/** How long to keep checking for the agent to write down what it was taught. */
const WATCH_MS = 60_000
/** A skill's icon, lifted off the sheet like an app's. */
const lift = 'shadow-[inset_0_0_0_0.5px_var(--line-strong),0_8px_20px_rgb(0_0_0/0.14)]'

export function SkillsSheet({ agent, open, onOpenChange, onTeach }: Props) {
  const reduce = useReducedMotion()
  const [watchUntil, setWatchUntil] = useState(0)
  const skills = useSkills(agent.id, { enabled: open, watch: watchUntil > Date.now() })
  const [route, setRoute] = useState<Route>({ to: 'list' })
  const [dir, setDir] = useState(1)

  const go = (next: Route) => {
    setDir(next.to === 'list' ? -1 : 1)
    setRoute(next)
  }

  // Closing goes back to the list, once the sheet's out of sight.
  useEffect(() => {
    if (open) return
    const t = setTimeout(() => setRoute({ to: 'list' }), 400)
    return () => clearTimeout(t)
  }, [open])

  const list = skills.data ?? []
  const learned = list.filter(isLearned).sort((a, b) => b.usage - a.usage || skillTitle(a.name).localeCompare(skillTitle(b.name)))
  const came = list.filter((s) => s.provenance === 'bundled')
  const installed = list.filter((s) => s.provenance === 'hub' || s.provenance === 'external')
  const skill = route.to === 'skill' ? list.find((s) => s.name === route.name) : undefined

  // A skill forgotten (here or elsewhere) has nothing left to show.
  useEffect(() => {
    if (route.to === 'skill' && skills.isSuccess && !skill) go({ to: 'list' })
  })

  const title =
    route.to === 'skill'
      ? skill
        ? skillTitle(skill.name)
        : ''
      : route.to === 'came'
        ? `Came with ${agent.name}`
        : route.to === 'installed'
          ? 'Installed'
          : `${agent.name}’s skills`

  const slide: Variants = {
    enter: (d: number) => ({ opacity: 0, x: reduce ? 0 : 16 * d }),
    center: { opacity: 1, x: 0, transition: { duration: reduce ? 0.15 : 0.3, ease } },
    exit: (d: number) => ({ opacity: 0, x: reduce ? 0 : -16 * d, transition: { duration: 0.14 } }),
  }
  const toTop = useCallback((el: HTMLElement | null) => {
    const body = el?.closest<HTMLElement>('[data-sheet-body]')
    if (body) body.scrollTop = 0
  }, [])

  const teach = (text: string) => {
    onTeach?.(text)
    setWatchUntil(Date.now() + WATCH_MS)
    setTimeout(() => setWatchUntil(0), WATCH_MS)
  }

  const view = () => {
    switch (route.to) {
      case 'list':
        return (
          <List
            agent={agent}
            pending={skills.isPending && open}
            failed={skills.isError}
            onRetry={() => void skills.refetch()}
            learned={learned}
            came={came}
            installed={installed}
            onTeach={onTeach && teach}
            onOpen={(name) => go({ to: 'skill', name })}
            onCame={() => go({ to: 'came' })}
            onInstalled={() => go({ to: 'installed' })}
          />
        )
      case 'skill':
        return skill ? <SkillView agent={agent} skill={skill} onForgotten={() => go({ to: 'list' })} /> : null
      case 'came':
        return (
          <Switches
            agent={agent}
            skills={came}
            intro={`Every agent starts with these. Switch off any ${agent.name} shouldn’t use.`}
          />
        )
      case 'installed':
        return (
          <Switches
            agent={agent}
            skills={installed}
            intro={`Added to ${agent.name} from outside Murmur. Switch off any it shouldn’t use.`}
          />
        )
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      back={route.to === 'list' ? undefined : { label: 'Skills', onBack: () => go({ to: 'list' }) }}
      width={480}
      className="hue-scope"
      style={{ '--hue': agent.hue } as CSSProperties}
    >
      <Grow>
        <AnimatePresence mode="wait" initial={false} custom={dir}>
          <motion.div
            key={route.to === 'skill' ? `skill:${route.name}` : route.to}
            ref={toTop}
            custom={dir}
            variants={slide}
            initial="enter"
            animate="center"
            exit="exit"
          >
            {view()}
          </motion.div>
        </AnimatePresence>
      </Grow>
    </Sheet>
  )
}

// ── The list ────────────────────────────────────────────────────────────────

function List({
  agent,
  pending,
  failed,
  onRetry,
  learned,
  came,
  installed,
  onTeach,
  onOpen,
  onCame,
  onInstalled,
}: {
  agent: Agent
  pending: boolean
  failed: boolean
  onRetry: () => void
  learned: Skill[]
  came: Skill[]
  installed: Skill[]
  onTeach?: (text: string) => void
  onOpen: (name: string) => void
  onCame: () => void
  onInstalled: () => void
}) {
  return (
    <div className="pb-1">
      {onTeach && (
        <TellField
          placeholder={`Teach ${agent.name} a new skill`}
          sent={`Sent. ${agent.name} will write it down.`}
          onSubmit={onTeach}
        />
      )}

      {pending ? (
        <Loading />
      ) : failed ? (
        <div className="flex flex-col items-center px-6 py-10 text-center">
          <p className="text-subhead text-ink-2">Can’t load {agent.name}’s skills right now.</p>
          <Button variant="secondary" size="sm" className="mt-4" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : (
        <>
          {learned.length ? (
            <section className="mt-6">
              <h3 className="mb-2 px-4 text-footnote font-medium text-ink-2">Learned with you</h3>
              <ul className="flex flex-col gap-2">
                <AnimatePresence initial={false} mode="popLayout">
                  {learned.map((s) => (
                    <SkillCard key={s.name} skill={s} onOpen={() => onOpen(s.name)} />
                  ))}
                </AnimatePresence>
              </ul>
            </section>
          ) : (
            <Empty agent={agent} />
          )}

          {came.length > 0 && (
            <ListGroup title={`Came with ${agent.name}`} className="mt-7">
              <ListRow
                icon={<IconChip icon={BookIcon} size={29} radius={7} />}
                title={count(came.length)}
                subtitle={offLine(came) ?? coverLine(came)}
                chevron
                onClick={onCame}
              />
            </ListGroup>
          )}
          {installed.length > 0 && (
            <ListGroup title="Installed" className="mt-6">
              <ListRow
                icon={<IconChip icon={BookIcon} size={29} radius={7} />}
                title={count(installed.length)}
                subtitle={offLine(installed) ?? names(installed)}
                chevron
                onClick={onInstalled}
              />
            </ListGroup>
          )}
        </>
      )}
    </div>
  )
}

const count = (n: number) => (n === 1 ? '1 skill' : `${n} skills`)
// What's switched off matters more than what they cover, and a line has room for one.
const offLine = (skills: Skill[]) => {
  const off = skills.filter((s) => !s.enabled).length
  return off ? `${off} switched off` : undefined
}
const names = (skills: Skill[]) => {
  const titles = skills.map((s) => skillTitle(s.name))
  return titles.length > 3 ? `${titles.slice(0, 2).join(', ')} and ${titles.length - 2} more` : titles.join(', ')
}

function SkillCard({ ref, skill, onOpen }: { ref?: React.Ref<HTMLLIElement>; skill: Skill; onOpen: () => void }) {
  return (
    <motion.li
      ref={ref}
      layout="position"
      initial={{ opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.2 } }}
      transition={spring}
    >
      <button
        type="button"
        onClick={onOpen}
        className="pressable flex w-full items-center gap-3 rounded-xl bg-fill-1 py-3 pr-3 pl-4 text-left select-none hover:bg-fill-2 active:bg-fill-2"
      >
        <span className="min-w-0 flex-1">
          <span className="block text-body font-medium tracking-[-0.01em] [overflow-wrap:anywhere]">
            {skillTitle(skill.name)}
          </span>
          {skill.description && (
            <span className="mt-0.5 block text-subhead text-pretty text-ink-2 [overflow-wrap:anywhere]">
              {skill.description}
            </span>
          )}
          <span className="mt-1 block text-caption text-ink-3">{skill.enabled ? usageLine(skill.usage) : 'Switched off'}</span>
        </span>
        <ChevronRight size={18} className="flex-none text-ink-3" aria-hidden />
      </button>
    </motion.li>
  )
}

function Empty({ agent }: { agent: Agent }) {
  return (
    <motion.div
      initial={{ opacity: 0, y: 10, scale: 0.98 }}
      animate={{ opacity: 1, y: 0, scale: 1, transition: { ...spring, delay: 0.15 } }}
      className="flex flex-col items-center px-4 pt-8 pb-2 text-center"
    >
      <Buddy hue={agent.hue} size={64} seed={agent.id} />
      <p className="mt-4 text-body font-medium text-ink">No skills learned yet</p>
      <p className="mt-1 max-w-72 text-subhead text-balance text-ink-2">
        When {agent.name} works out how you like something done, it saves it here as a skill.
      </p>
    </motion.div>
  )
}

/** The shape of the list while it loads: a heading, two cards and the row below. */
function Loading() {
  return (
    <div className="mt-6" aria-busy aria-label="Loading">
      <div className="mb-2 flex h-[18px] items-center px-4">
        <Skeleton className="h-2.5 w-24 rounded-full" />
      </div>
      <div className="flex flex-col gap-2">
        {[0.5, 0.38].map((w, i) => (
          <div key={i} className="space-y-2.5 rounded-xl bg-fill-1 px-4 py-4">
            <Skeleton className="h-3 rounded-full" style={{ width: `${w * 100}%` }} />
            <Skeleton className="h-2.5 w-4/5 rounded-full" />
          </div>
        ))}
      </div>
      <div className="mt-7 flex h-15 items-center gap-3 rounded-xl bg-fill-1 px-4">
        <Skeleton className="size-[29px] rounded-[7px]" />
        <span className="flex-1 space-y-2">
          <Skeleton className="block h-3 w-20 rounded-full" />
          <Skeleton className="block h-2.5 w-44 rounded-full" />
        </span>
      </div>
    </div>
  )
}

// ── One skill ───────────────────────────────────────────────────────────────

function SkillView({ agent, skill, onForgotten }: { agent: Agent; skill: Skill; onForgotten: () => void }) {
  const text = useSkillText(agent.id, skill.name)
  const actions = useSkillActions(agent.id)
  const fine = useMedia('(hover: hover) and (pointer: fine)')
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState(false)
  // Its switch shows only for one that was off when opened: on, it's simply a skill.
  const [wasOff] = useState(!skill.enabled)

  const fail = (fallback: string) => () => toast.error(fallback)

  const forget = async () => {
    try {
      await actions.forget(skill)
      onForgotten()
    } catch (e) {
      fail('Couldn’t forget that skill. Try again.')()
      throw e
    }
  }

  // A first heading that only repeats the name is the page's own title: shown once, kept as it was.
  const heading = text.data ? titleOf(text.data.body, skillTitle(skill.name)) : ''
  const body = text.data ? text.data.body.slice(heading.length) : ''

  return (
    <div className="pb-1">
      <div className="flex flex-col items-center pt-2 text-center">
        <span className="relative">
          <IconChip icon={BookIcon} size={56} radius={14} className={lift} />
          <AnimatePresence>
            {saved && (
              <motion.span
                initial={{ scale: 0.4, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                exit={{ opacity: 0 }}
                transition={{ type: 'spring', duration: 0.45, bounce: 0.45 }}
                className="absolute -right-1.5 -bottom-1.5 grid size-6 place-items-center rounded-full bg-success text-white ring-3 ring-elevated"
              >
                <Check size={14} strokeWidth={3} aria-hidden />
              </motion.span>
            )}
          </AnimatePresence>
        </span>
        <h2 className="mt-4 text-title font-semibold tracking-[-0.02em] text-balance [overflow-wrap:anywhere]">
          {skillTitle(skill.name)}
        </h2>
        <p className="mt-1 text-subhead text-ink-2">
          Learned with you · {skill.enabled ? usageLine(skill.usage).toLowerCase() : 'switched off'}
        </p>
      </div>

      {text.isPending ? (
        <div className="mt-6 space-y-5" aria-busy aria-label="Loading">
          <Skeleton className="h-12 w-full rounded-xl" />
          <Skeleton className="h-40 w-full rounded-xl" />
        </div>
      ) : text.isError ? (
        <div className="flex flex-col items-center px-6 py-10 text-center">
          <p className="text-subhead text-ink-2">Can’t open this skill right now.</p>
          <Button variant="secondary" size="sm" className="mt-4" onClick={() => void text.refetch()}>
            Try again
          </Button>
        </div>
      ) : editing ? (
        <Editor
          agent={agent}
          description={text.data.description}
          body={body}
          onCancel={() => setEditing(false)}
          onSave={async (next) => {
            try {
              await actions.edit(skill, { ...next, body: heading + next.body.trim() })
              setEditing(false)
              setSaved(true)
              haptic('success')
              setTimeout(() => setSaved(false), 1400)
            } catch (e) {
              toast.error(/needs its steps/.test((e as Error).message) ? (e as Error).message : 'Couldn’t save that change. Try again.')
            }
          }}
        />
      ) : (
        <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.2 }}>
          <section className="mt-6">
            <h3 className="mb-2 px-4 text-footnote font-medium text-ink-2">What it’s for</h3>
            <Editable label="Change what it’s for" onEdit={() => setEditing(true)}>
              {text.data.description || <span className="text-ink-3">Nothing yet</span>}
            </Editable>
          </section>
          <section className="mt-5">
            <h3 className="mb-2 px-4 text-footnote font-medium text-ink-2">How {agent.name} does it</h3>
            <Editable label={`Change how ${agent.name} does it`} onEdit={() => setEditing(true)}>
              <Markdown text={body} />
            </Editable>
          </section>
          <p className="mt-3 px-4 text-footnote text-pretty text-ink-3">
            {fine ? 'Click' : 'Tap'} to change it. {agent.name} uses the new version from its next chat.
          </p>
        </motion.div>
      )}

      {wasOff && !editing && (
        <ListGroup className="mt-6">
          <ListRow
            title={`On for ${agent.name}`}
            trailing={
              <Toggle
                checked={skill.enabled}
                onChange={(on) => void actions.setEnabled(skill, on).catch(fail('Couldn’t reach Hermes. Check that it’s running, then try again.'))}
                label={`${skillTitle(skill.name)} for ${agent.name}`}
              />
            }
          />
        </ListGroup>
      )}

      {!editing && (
        <ConfirmCard
          className="mt-8 mb-1"
          label="Forget this skill"
          title="Forget this skill?"
          body={`${agent.name} won’t do it this way anymore. You can teach it again any time.`}
          confirm="Forget"
          onConfirm={forget}
        />
      )}
    </div>
  )
}

/**
 * A card that opens the editor when tapped. Not a <button>: the steps are
 * Markdown, and a link in them stays a link.
 */
function Editable({ label, onEdit, children }: { label: string; onEdit: () => void; children: ReactNode }) {
  return (
    <div
      role="button"
      tabIndex={0}
      aria-label={label}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('a')) return
        onEdit()
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
        e.preventDefault()
        onEdit()
      }}
      className="cursor-pointer rounded-xl bg-fill-1 px-4 py-3 text-body text-pretty transition-colors outline-offset-2 select-text hover:bg-fill-2 active:bg-fill-2 [overflow-wrap:anywhere]"
    >
      {children}
    </div>
  )
}

/** A first heading (with the blank lines after it) that only repeats the skill's name; '' when there's none. */
export function titleOf(body: string, title: string) {
  const match = body.match(/^#{1,2}\s+(.+)(?:\r?\n)+/)
  const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '')
  return match && plain(match[1]) === plain(title) ? match[0] : ''
}

function Editor({
  agent,
  description: initialDescription,
  body: initialBody,
  onCancel,
  onSave,
}: {
  agent: Agent
  description: string
  body: string
  onCancel: () => void
  onSave: (next: { description: string; body: string }) => Promise<void>
}) {
  const [description, setDescription] = useState(initialDescription)
  const [body, setBody] = useState(initialBody)
  const [saving, setSaving] = useState(false)
  const area = useRef<HTMLTextAreaElement>(null)
  const line = useRef<HTMLTextAreaElement>(null)
  const length = description.trim().length
  // An old description that's already too long can stay as it is; a new one has to fit.
  const tooLong = length > DESCRIPTION_LIMIT && description.trim() !== initialDescription
  const changed = description.trim() !== initialDescription || body.trim() !== initialBody
  const ready = changed && !tooLong && !!body.trim() && !saving

  useLayoutEffect(() => {
    const el = area.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.max(el.scrollHeight, 168)}px`
  }, [body])

  // One line that wraps, rather than one that scrolls out of sight on a phone.
  useLayoutEffect(() => {
    const el = line.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${el.scrollHeight}px`
  }, [description])

  useEffect(() => {
    const el = area.current
    if (!el) return
    el.focus({ preventScroll: true })
    el.setSelectionRange(el.value.length, el.value.length)
  }, [])

  // Escape leaves the edit, not the sheet: catch it before the dialog does.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      e.preventDefault()
      onCancel()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onCancel])

  const save = async () => {
    if (!ready) return
    setSaving(true)
    try {
      await onSave({ description, body })
    } finally {
      setSaving(false)
    }
  }

  return (
    <motion.form
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.2 }}
      onSubmit={(e) => {
        e.preventDefault()
        void save()
      }}
    >
      <div className="mt-6">
        <Label
          htmlFor="skill-for"
          hint={
            <span className={cn('tabular-nums transition-colors', tooLong ? 'text-danger' : length > DESCRIPTION_LIMIT - 10 ? 'text-ink-2' : '')}>
              {length} / {DESCRIPTION_LIMIT}
            </span>
          }
        >
          What it’s for
        </Label>
        <textarea
          id="skill-for"
          ref={line}
          rows={1}
          value={description}
          onChange={(e) => setDescription(e.target.value.replace(/\s*\n\s*/g, ' '))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              area.current?.focus()
            }
          }}
          autoComplete="off"
          className={cn(
            'block w-full resize-none overflow-hidden rounded-xl bg-fill-1 px-4 py-3 text-body leading-6 text-ink outline-none [overflow-wrap:anywhere]',
            'ring-1 ring-transparent ring-inset transition-[background-color,box-shadow] duration-200 focus:bg-fill-2 focus:ring-line-strong',
            tooLong && 'shadow-[inset_0_0_0_1.5px_var(--danger)]',
          )}
        />
      </div>
      <div className="mt-5">
        <Label htmlFor="skill-how">How {agent.name} does it</Label>
        <textarea
          id="skill-how"
          ref={area}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          spellCheck
          className="block w-full resize-none rounded-xl bg-fill-2 px-4 py-3 text-body leading-6 text-ink outline-none [overflow-wrap:anywhere] shadow-[inset_0_0_0_1.5px_var(--accent)]"
        />
      </div>
      <motion.div
        initial={{ opacity: 0, y: -4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.24, ease }}
        className="mt-3 flex items-center justify-end gap-2"
      >
        <Button variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          Cancel
        </Button>
        <Button type="submit" variant="accent" size="sm" loading={saving} disabled={!ready && !saving}>
          Save
        </Button>
      </motion.div>
    </motion.form>
  )
}

// ── Switches ────────────────────────────────────────────────────────────────

/** Skills the agent didn't learn with you, by what they're for, each with a switch. */
function Switches({ agent, skills, intro }: { agent: Agent; skills: Skill[]; intro: ReactNode }) {
  const actions = useSkillActions(agent.id)
  const groups = byCategory(skills)
  const fail = () => toast.error('Couldn’t reach Hermes. Check that it’s running, then try again.')
  return (
    <div className="pb-1">
      <p className="px-4 pt-1 pb-2 text-subhead text-pretty text-ink-2">{intro}</p>
      <div className="space-y-6 pt-2">
        {groups.map((g) => (
          <ListGroup key={g.title} title={groups.length > 1 ? g.title : undefined}>
            {g.skills.map((s) => (
              <ListRow
                key={s.name}
                title={skillTitle(s.name)}
                subtitle={s.description ? <span className="line-clamp-2 whitespace-normal">{s.description}</span> : undefined}
                trailing={
                  <Toggle
                    checked={s.enabled}
                    onChange={(on) => void actions.setEnabled(s, on).catch(fail)}
                    label={`${skillTitle(s.name)} for ${agent.name}`}
                  />
                }
              />
            ))}
          </ListGroup>
        ))}
      </div>
      <p className="mt-3 px-4 text-footnote text-pretty text-ink-3">Switched off here, it’s off for {agent.name} only.</p>
    </div>
  )
}
