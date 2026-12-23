import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { AnimatePresence } from 'motion/react'
import { toast } from 'sonner'
import { MemoryCard } from '@/features/memory/memory-sheet'
import { useMedia } from '@/lib/use-media'
import { useAgents } from '@/state/agents'
import { note, useDesk, type Project } from '@/state/projects'
import { Grow } from '@/ui/grow'
import { Sheet } from '@/ui/sheet'
import { TellField } from '@/ui/tell-field'
import type { NoteKind } from '@shared/projects.ts'

/** Whose notes they are: its one agent's, or the project's. */
export function useKnower(project: Project) {
  const only = useAgents().data?.find((a) => a.id === project.agents[0])
  return project.agents.length === 1 && only ? only.name : project.name
}

const failed = () => toast.error('Couldn’t change its notes. Try again in a moment.')

/** What a project knows, to read, add to, change or forget. */
export function NotesSheet({ project, open, onOpenChange, lit = [] }: {
  project: Project; open: boolean; onOpenChange: (open: boolean) => void
  /** The ones that were just noted: the sheet opens on them. */
  lit?: string[]
}) {
  const notes = useDesk(open ? project : undefined).data?.notes
  const knower = useKnower(project)
  const fine = useMedia('(hover: hover) and (pointer: fine)')
  const [editing, setEditing] = useState<string>()
  const [revealed, setRevealed] = useState<string>()
  useEffect(() => {
    if (open) return
    setEditing(undefined)
    setRevealed(undefined)
  }, [open])
  const forget = (kind: NoteKind, text: string) => {
    setRevealed(undefined)
    note(project, kind, { was: text }).then(
      () => toast('Forgotten', { action: { label: 'Undo', onClick: () => void note(project, kind, { now: text }).catch(failed) } }),
      failed,
    )
  }
  const group = (kind: NoteKind, title: string) => {
    const list = notes?.[kind] ?? []
    // What's new comes first.
    return list.length > 0 && (
      <section className="mt-6 first:mt-2">
        <h3 className="mb-2 px-4 text-footnote font-medium text-ink-2">{title}</h3>
        <ul className="relative flex flex-col gap-2">
          <AnimatePresence initial={false} mode="popLayout">
            {list.toReversed().map((text) => {
              const key = `${kind}:${text}`
              return (
                <MemoryCard
                  key={key}
                  agentId={project.agents[0]}
                  memory={{ id: key, kind: 'note', text, clipped: false }}
                  lit={lit.includes(text)}
                  exitDelay={0}
                  editing={editing === key}
                  revealed={revealed === key}
                  onEdit={() => (setRevealed(undefined), setEditing(key))}
                  onCancel={() => setEditing(undefined)}
                  onSave={async (now) => {
                    if (now.trim() && now.trim() !== text) await note(project, kind, { was: text, now }).catch((e) => (failed(), Promise.reject(e)))
                    setEditing(undefined)
                  }}
                  onReveal={(on) => setRevealed(on ? key : undefined)}
                  onForget={() => forget(kind, text)}
                />
              )
            })}
          </AnimatePresence>
        </ul>
      </section>
    )
  }
  const any = !!notes && notes.know.length + notes.how.length > 0
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`What ${knower} knows`}
      description={`Every chat in ${project.name} starts out knowing this.`}
      width={480}
      className={editing ? 'over-keys' : undefined}
    >
      <Grow className="hue-scope" style={{ '--hue': project.hue } as CSSProperties}>
        <TellField placeholder="Something to know in every chat" sent="Noted" onSubmit={(now) => note(project, 'know', { now }).catch((e) => (failed(), Promise.reject(e)))} />
        {group('know', 'About it')}
        {group('how', 'How you like it done')}
        {any && <AtLit />}
        {any && <p className="mt-3 px-4 text-footnote text-ink-3">{fine ? 'Click a note to change it.' : 'Tap a note to change it. Swipe left to forget it.'}</p>}
      </Grow>
    </Sheet>
  )
}

/** Brings what was just noted into sight, as the sheet grows to hold the notes. */
function AtLit() {
  const here = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const body = here.current!.closest('[data-sheet-body]')
    const lit = body?.querySelector('[data-lit]')
    if (!lit) return
    const growing = new ResizeObserver(() => lit.scrollIntoView({ block: 'nearest' }))
    growing.observe(body!.firstElementChild!)
    const grown = setTimeout(() => growing.disconnect(), 800)
    return () => {
      clearTimeout(grown)
      growing.disconnect()
    }
  }, [])
  return <span ref={here} hidden />
}
