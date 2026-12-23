import { useEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useLocation } from 'wouter'
import { toast } from 'sonner'
import { groupDraft, addToDraft } from '@/features/chat/use-draft'
import { useGroupRows, type GroupChatRow, type GroupRow } from '@/features/home/groups'
import { hermesOf, profileOf } from '@/hermes/instance'
import { useAgents, type Agent } from '@/state/agents'
import { createGroup, handleFor, useGroupHosts } from '@/state/groups'
import { briefRoom, useDesk, useProjects, type Project } from '@/state/projects'
import { BuddyStack } from '@/ui/buddy'
import { Button } from '@/ui/button'
import { inRoom, roomPrefix } from '@shared/projects.ts'

// Groups in a project: the same agents in one chat, who all know its notes.

export type ProjectRoom = { group: GroupRow; chat: GroupChatRow }

export function useProjectRooms(project: Project): ProjectRoom[] {
  const groups = useGroupRows()
  return useMemo(
    () => groups.flatMap((group) => group.chats.filter((c) => inRoom(c.id, profileOf(project.id))).map((chat) => ({ group, chat }))),
    [groups, project.id],
  )
}

/** The project an open group is in. Its agents are told what's in the notes now, and again when they change. */
export function useRoomProject(room: string): Project | undefined {
  const projects = useProjects()
  const project = projects.find((p) => inRoom(room, profileOf(p.id)))
  const at = useDesk(project).data?.at
  useEffect(() => {
    if (project && at) void briefRoom(project, room).catch(() => {})
    // (The project's a new object each time it's read.)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id, room, at])
  return project
}

const escaped = (name: string) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const names = (agent: Agent) => [agent.name, handleFor(agent.id)].map(escaped).join('|')

/** Who else, of this agent's own Hermes, `text` calls on by "@name". */
export const calledOn = (text: string, agents: Agent[], self: string) =>
  agents.filter((a) => a.id !== self && hermesOf(a.id) === hermesOf(self) && new RegExp(`(^|[\\s(])@(${names(a)})(?![\\p{L}\\p{N}_-])`, 'iu').test(text))

/** Calling on someone who isn't in this chat offers one with both of you in it, with what's written by the time it's there (`take`). */
export function Together({ project, agent, text, take }: { project: Project; agent: Agent; text: string; take: () => string }) {
  const agents = useAgents().data ?? []
  const hosts = useGroupHosts()
  const [, navigate] = useLocation()
  const [making, setMaking] = useState(false)
  const called = text.includes('@') && hosts.includes(hermesOf(agent.id)) ? calledOn(text, agents, agent.id) : []
  const everyone = [agent, ...called]
  // (Gone from here meanwhile, what's in the box now is another chat's.)
  const here = useRef(true)
  useEffect(() => () => void (here.current = false), [])
  const start = async () => {
    setMaking(true)
    try {
      const room = await createGroup({ name: project.name, memberIds: everyone.map((a) => a.id), prefix: roomPrefix(profileOf(project.id)) })
      await briefRoom(project, room)
      addToDraft(groupDraft(room), here.current ? take() : text)
      if (here.current) navigate(`/group/${room}`, { state: 'within' })
    } catch {
      toast.error('Couldn’t start a group. Try again in a moment.')
    } finally {
      setMaking(false)
    }
  }
  const them = called.length === 1 ? called[0].name : `${called.slice(0, -1).map((a) => a.name).join(', ')} and ${called.at(-1)?.name}`
  return (
    <AnimatePresence>
      {called.length > 0 && (
        <motion.section
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: 6, transition: { duration: 0.14 } }}
          transition={{ type: 'spring', duration: 0.4, bounce: 0.15 }}
          aria-label={`Bring in ${them}`}
          className="mb-2 flex items-center gap-3 rounded-[20px] bg-elevated py-2.5 pr-2.5 pl-3.5 shadow-float ring-[0.5px] ring-line"
        >
          <BuddyStack hues={everyone.map((a) => a.hue)} seeds={everyone.map((a) => a.id)} size={36} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-subhead font-medium tracking-[-0.01em]">Bring in {them}?</span>
            <span className="block truncate text-footnote text-ink-2">A group that knows {project.name}</span>
          </span>
          <Button size="md" variant="accent" loading={making} onClick={() => void start()}>Start</Button>
        </motion.section>
      )}
    </AnimatePresence>
  )
}
