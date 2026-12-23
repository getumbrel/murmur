import { useEffect, useId, useState, type CSSProperties, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { useLocation } from 'wouter'
import { create } from 'zustand'
import { HuePicker } from '@/ui/hue-picker'
import { Button } from '@/ui/button'
import { ConfirmCard } from '@/ui/confirm-card'
import { Label, TextField } from '@/ui/field'
import { ListGroup, ListRow } from '@/ui/list'
import { Sheet } from '@/ui/sheet'
import { useKeyboardInset } from '@/features/chat/use-keyboard-inset'
import { hermesOf } from '@/hermes/instance'
import { cn } from '@/lib/cn'
import { useFinePointer } from '@/lib/use-media'
import { useAgents, type Agent } from '@/state/agents'
import { prettyModel } from '@/features/model/names'
import { useModelOptions, type ModelPick } from '@/features/model/use-models'
import { deleteProject, editProject, freshHue, keepsProjects, makeProject, midReply, projectFrom, startOn, useDesk, useProjects, type Project } from '@/state/projects'
import { PROJECT_ICONS, PROJECTS_SINCE, type ProjectIcon } from '@shared/projects.ts'
import { SideModelSheet, usualModel } from './model-sheet'
import { ICONS, ProjectTile } from './tile'

type Props = {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Changing this one; otherwise a new one, with `agent`, and begun from `chat` if there is one. */
  project?: Project
  agent?: Agent
  chat?: { id: string; title: string }
  onMade?: (project: Project) => void
  onDeleted?: () => void
}

const NAME_MAX = 40

/** Why a chat couldn't go into a project, or out of one. */
export const cantMove = (e: unknown, agent: string) =>
  midReply(e) ? `${agent} is still replying in that chat. Move it once they’re done.` : 'Couldn’t move that chat. Try again in a moment.'
export const cantMake = (e: unknown, agent: string) =>
  midReply(e) ? `${agent} is still replying in that chat. Make the project once they’re done.` : 'Couldn’t make the project. Try again in a moment.'

/** A project's name and look, over the project itself as they'll have it. */
export function ProjectSheet({ open, onOpenChange, project, agent, chat, onMade, onDeleted }: Props) {
  const projects = useProjects()
  const id = useId()
  const fresh = () => ({
    // (A chat with no name of its own yet goes by its first message, which isn't one for a project.)
    name: project?.name ?? (chat && chat.title.length <= NAME_MAX ? chat.title : ''), about: project?.about ?? '',
    hue: project?.hue ?? freshHue(projects, agent?.hue ?? 0), icon: project?.icon ?? ('idea' as ProjectIcon),
  })
  const [draft, setDraft] = useState(fresh)
  /** The model for the chats an agent starts here, once it's been changed. */
  const [side, setSide] = useState<{ pick?: ModelPick }>()
  const [saving, setSaving] = useState(false)
  // Start from what it was opened with, each time.
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setDraft(fresh())
      setSide(undefined)
    }
  }
  const set = (change: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...change }))
  const name = draft.name.trim()
  const save = async () => {
    if (!name || saving) return
    setSaving(true)
    const next = { ...draft, name, about: draft.about.trim() }
    try {
      if (project) {
        if (side) await startOn(project, side.pick)
        await editProject(project, next)
      }
      else if (agent) onMade?.(await (chat ? projectFrom(agent.id, chat.id, next) : makeProject(agent.id, next)))
      onOpenChange(false)
    } catch (e) {
      toast.error(project ? 'Couldn’t save that. Try again in a moment.' : cantMake(e, agent!.name))
    } finally {
      setSaving(false)
    }
  }
  // A tick on the phone's keyboard is for the words just typed: a new project still has its icon and colour to come.
  const pointer = useFinePointer()
  const onKeyDown = project || pointer ? undefined : (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return
    e.preventDefault()
    e.currentTarget.blur()
  }
  const face = project ? [] : agent ? [{ id: agent.id, hue: agent.hue }] : []
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={project ? 'Edit project' : 'New project'}
      className="over-keys"
      footer={
        <div className="hue-scope" style={{ '--hue': draft.hue } as CSSProperties}>
          <Button form={id} type="submit" size="lg" variant="accent" disabled={!name} loading={saving}>{project ? 'Save' : 'Make project'}</Button>
        </div>
      }
    >
      <form
        id={id}
        className="hue-scope"
        style={{ '--hue': draft.hue } as CSSProperties}
        onSubmit={(e) => (e.preventDefault(), void save())}
      >
        <OverKeys />
        <div className="relative flex flex-col items-center pt-1 pb-6">
          <span aria-hidden className="pointer-events-none absolute top-0 size-40 rounded-full bg-[radial-gradient(closest-side,var(--accent-soft),transparent)]" />
          <ProjectTile look={draft} size={104} peeks={face} className="relative" />
        </div>
        <Label>Name</Label>
        <TextField
          value={draft.name}
          onChange={(e) => set({ name: e.target.value })}
          placeholder="Spring launch"
          maxLength={NAME_MAX}
          autoComplete="off"
          enterKeyHint="done"
          onKeyDown={onKeyDown}
        />
        <div className="mt-6">
          <Label>What it’s about</Label>
          <TextField
            value={draft.about}
            onChange={(e) => set({ about: e.target.value })}
            placeholder="On sale in March"
            maxLength={120}
            autoComplete="off"
            enterKeyHint="done"
            onKeyDown={onKeyDown}
          />
        </div>
        <div className="mt-6">
          <Label>Icon</Label>
          <div role="radiogroup" aria-label="Icon" className="grid grid-cols-5 justify-items-center gap-y-1 rounded-xl bg-fill-1 px-2 py-2">
            {PROJECT_ICONS.map((icon) => {
              const Glyph = ICONS[icon]
              const on = icon === draft.icon
              return (
                <button
                  key={icon}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-label={icon}
                  onClick={() => set({ icon })}
                  className={cn('pressable grid size-11 place-items-center rounded-[14px] transition-colors duration-200', on ? 'bg-accent-soft text-accent' : 'text-ink-2 hover:bg-fill-1')}
                >
                  <Glyph size={24} />
                </button>
              )
            })}
          </div>
        </div>
        <div className="mt-6">
          <Label>Colour</Label>
          <HuePicker hue={draft.hue} onPick={(hue) => set({ hue })}>
            {(hue) => <span className="size-[22px] rounded-[7px]" style={{ background: `oklch(0.66 0.17 ${hue})` }} />}
          </HuePicker>
        </div>
        {project && <SideModel project={project} hue={draft.hue} side={side} onSide={setSide} />}
        {project && (
          <ConfirmCard
            className="mt-8"
            label="Delete project"
            title={`Delete ${project.name}?`}
            body="Its chats go back among your others."
            confirm="Delete"
            onConfirm={async () => {
              try {
                await deleteProject(project)
              } catch (e) {
                toast.error('Couldn’t delete the project. Try again in a moment.')
                throw e
              }
              onOpenChange(false)
              onDeleted?.()
            }}
          />
        )}
      </form>
    </Sheet>
  )
}

/** Follows the keyboard while the sheet is up, which stands on it (`over-keys` in styles.css), what's being typed still in sight. */
function OverKeys() {
  const keyboard = useKeyboardInset()
  useEffect(() => {
    const field = document.activeElement
    if (keyboard > 0 && field instanceof HTMLInputElement) field.scrollIntoView({ block: 'nearest' })
  }, [keyboard])
  return null
}

/** The model for chats an agent starts by itself, where there's more than one to pick from. */
function SideModel({ project, hue, side, onSide }: { project: Project; hue: number; side?: { pick?: ModelPick }; onSide: (side: { pick?: ModelPick }) => void }) {
  const agents = useAgents().data?.filter((a) => project.agents.includes(a.id)) ?? []
  const desk = useDesk(project).data
  const models = useModelOptions(agents[0]?.id).data?.groups.flatMap((g) => g.models) ?? []
  const [open, setOpen] = useState(false)
  if (!agents.length || !desk || models.length < 2) return null
  const pick = side ? side.pick : desk.model
  return (
    <>
      <ListGroup className="mt-6" title={`Chats ${agents.length > 1 ? 'an agent' : agents[0].name} starts by itself`}>
        <ListRow title="Model" detail={pick ? prettyModel(pick.model) : usualModel(agents)} chevron onClick={() => setOpen(true)} />
      </ListGroup>
      <SideModelSheet agents={agents} hue={hue} pick={pick} open={open} onOpenChange={setOpen} onPick={(next) => onSide({ pick: next })} />
    </>
  )
}

type Making = { agent: Agent; chat?: { id: string; title: string } }
const useMaking = create<{ open: boolean } & Partial<Making>>(() => ({ open: false }))

/** A new project with `agent`, from wherever it's asked for; begun from `chat`, if that's where. */
export function newProject(making: Making) {
  if (keepsProjects(hermesOf(making.agent.id))) return useMaking.setState({ ...making, chat: making.chat, open: true })
  // It's from before Hermes kept them.
  toast('Projects need a newer Hermes', { description: `Update Hermes to ${PROJECTS_SINCE} or later, then try again.` })
}

/** Where `newProject` opens. Once, in the app. */
export function NewProjectHost() {
  const { open, agent, chat } = useMaking()
  const [, navigate] = useLocation()
  return (
    <ProjectSheet
      open={open}
      onOpenChange={(on) => useMaking.setState({ open: on })}
      agent={agent}
      chat={chat}
      onMade={(project) => {
        const go = () => navigate(`/project/${encodeURIComponent(project.id)}`)
        if (!chat) return go()
        toast.success(`${project.name} is a project now`, { action: { label: 'Open', onClick: go } })
      }}
    />
  )
}
