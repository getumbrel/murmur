import { useState, type CSSProperties, type ReactNode } from 'react'
import { useLocation } from 'wouter'
import { Buddy } from '@/ui/buddy'
import { ListRow } from '@/ui/list'
import { Sheet } from '@/ui/sheet'
import { useAgents, type Agent } from '@/state/agents'
import type { Project } from '@/state/projects'

export const newChatIn = (project: Project, agentId: string) => `/chat/${agentId}/new/${encodeURIComponent(project.id)}`

/** New chat in a project: with its agent, or with the one you pick where there are several. */
export function useNewChatIn(project: Project | undefined): { newChat: () => void; picker: ReactNode } {
  const [, navigate] = useLocation()
  const [picking, setPicking] = useState(false)
  const agents = useAgents().data
  const inIt = project?.agents.flatMap((id) => agents?.find((a) => a.id === id) ?? []) ?? []
  const open = (agentId: string) => {
    setPicking(false)
    navigate(newChatIn(project!, agentId))
  }
  return {
    newChat: () => {
      if (!project) return
      if (inIt.length > 1) setPicking(true)
      else open(project.agents[0])
    },
    picker: inIt.length > 1 && (
      <Sheet open={picking} onOpenChange={setPicking} title="New chat" width={400}>
        <AgentChoices agents={inIt} onPick={(a) => open(a.id)} />
      </Sheet>
    ),
  }
}

export function AgentChoices({ agents, onPick }: { agents: Agent[]; onPick: (agent: Agent) => void }) {
  return (
    <div className="list-group overflow-hidden rounded-xl bg-fill-1">
      {agents.map((agent) => (
        <div key={agent.id} className="hue-scope" style={{ '--hue': agent.hue } as CSSProperties}>
          <ListRow
            onClick={() => onPick(agent)}
            icon={<Buddy hue={agent.hue} size={28} seed={agent.id} />}
            title={agent.name}
            subtitle={agent.role || (agent.isDefault ? 'Your main agent' : 'Your agent')}
          />
        </div>
      ))}
    </div>
  )
}
