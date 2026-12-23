import { FolderInput, FolderMinus, FolderPlus } from 'lucide-react'
import { toast } from 'sonner'
import type { AgentChat } from '@/features/agent-page/chats'
import type { MenuItem } from '@/features/home/row-menu'
import { hermesOf } from '@/hermes/instance'
import { navigate } from '@/lib/transitions'
import { useAgent } from '@/state/agents'
import { joinIn, keepsProjects, moveChat, projectAt, useProjects, type Project } from '@/state/projects'
import { cantMove, newProject } from './edit-sheet'
import { ProjectTile } from './tile'

const icon = { size: 18, strokeWidth: 1.85 }

const pageOf = (project: Project) => `/project/${encodeURIComponent(project.id)}`

/** What a chat's menu says about projects: into one, or out of the one it's in. */
export function useProjectOption(agentId: string, chat: Pick<AgentChat, 'id' | 'title' | 'project' | 'cwd' | 'main' | 'routine' | 'archived'> | undefined): MenuItem | undefined {
  const agent = useAgent(agentId)
  const all = useProjects()
  if (!agent || !chat || chat.main || chat.routine || chat.archived || !keepsProjects(hermesOf(agentId))) return
  const here = all.filter((p) => hermesOf(p.id) === hermesOf(agentId))
  const now = projectAt(here, agentId, chat)
  const failed = (e: unknown) => toast.error(cantMove(e, agent.name))

  const make = () => newProject({ agent, chat })
  const move = (project: Project) =>
    moveChat(agentId, chat.id, project).then(() => {
      toast.success(`Moved to ${project.name}`, { action: { label: 'Open', onClick: () => navigate(pageOf(project)) } })
      // (It's there either way. Should this not get through, its next message has the notes with it.)
      void joinIn(project, agentId, chat.id).catch(() => {})
    }, failed)
  const leave = () => moveChat(agentId, chat.id, null).then(() => toast.success(`Moved out of ${now!.name}`), failed)

  const others = here.filter((p) => p !== now)
  const out: MenuItem = { label: now ? `Move out of ${now.name}` : '', icon: <FolderMinus {...icon} />, onSelect: () => void leave() }
  if (now && !others.length) return out
  if (!here.length) return { label: 'Make a project', icon: <FolderPlus {...icon} />, onSelect: make }
  return {
    label: now ? 'Move to another project' : 'Move to a project',
    icon: <FolderInput {...icon} />,
    submenu: {
      title: 'Move to a project',
      items: [
        ...others.map((p) => ({ key: p.id, label: p.name, icon: <ProjectTile look={p} size={26} />, onSelect: () => void move(p) })),
        now ? { ...out, divider: true } : { label: 'New project', icon: <FolderPlus {...icon} />, divider: true, onSelect: make },
      ],
    },
  }
}
