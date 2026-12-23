import { useState, type CSSProperties } from 'react'
import { toast } from 'sonner'
import { hermesOf } from '@/hermes/instance'
import { useAgents } from '@/state/agents'
import { setAgents, type Project } from '@/state/projects'
import { Buddy } from '@/ui/buddy'
import { Button } from '@/ui/button'
import { CheckRow } from '@/ui/list'
import { Sheet } from '@/ui/sheet'

/** Who's in a project: any agent on the same Hermes, and always someone. */
export function AgentsSheet({ project, open, onOpenChange }: { project: Project; open: boolean; onOpenChange: (open: boolean) => void }) {
  const agents = useAgents().data?.filter((a) => hermesOf(a.id) === hermesOf(project.id)) ?? []
  const [picked, setPicked] = useState(project.agents)
  const [saving, setSaving] = useState(false)
  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) setPicked(project.agents)
  }
  const save = () => {
    setSaving(true)
    setAgents(project, picked)
      .then(() => onOpenChange(false), () => toast.error('Couldn’t change who’s in it. Try again in a moment.'))
      .finally(() => setSaving(false))
  }
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={`Who’s in ${project.name}`}
      description="Everyone in it starts out knowing its notes, and adds to them."
      footer={
        <div className="hue-scope" style={{ '--hue': project.hue } as CSSProperties}>
          <Button size="lg" variant="accent" disabled={!picked.length} loading={saving} onClick={save}>Done</Button>
        </div>
      }
    >
      <div className="hue-scope list-group overflow-hidden rounded-xl bg-fill-1" style={{ '--hue': project.hue } as CSSProperties}>
        {agents.map((agent) => (
          <CheckRow
            key={agent.id}
            on={picked.includes(agent.id)}
            onToggle={() => setPicked((p) => (p.includes(agent.id) ? p.filter((x) => x !== agent.id) : [...p, agent.id]))}
            icon={<Buddy hue={agent.hue} size={28} seed={agent.id} />}
            title={agent.name}
          />
        ))}
      </div>
    </Sheet>
  )
}
