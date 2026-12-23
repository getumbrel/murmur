import { useQueries } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import { chatLine, type ChatLine } from '@/features/home/chat-line'
import { hermesOf } from '@/hermes/instance'
import { cn } from '@/lib/cn'
import { useAgents } from '@/state/agents'
import { useDesk, type Project, type ProjectChat } from '@/state/projects'
import { saidQuery, useChatSaid } from '@/state/said'
import { useAwayOn } from '@/state/reach'
import { isUnread, useSeen } from '@/state/seen'
import { useAgentStatus, useNeedsYou } from '@/state/status'
import type { ProjectRoom } from './rooms'
import type { Peek } from './tile'

const roll = { duration: 0.28, ease: [0.16, 1, 0.3, 1] } as const

const LOOKED_MS = 2000

/** The chats found cut short, by when. While their last words are looked for again (another chat was put away, say) they still are. */
const cutShort = new Map<string, number>()

/** Whether a chat was over before the agent said a thing in it: undefined until its last words have been looked for since. */
export function useCutShort(chats: ProjectChat[]) {
  const agents = [...new Set(chats.map((c) => c.agent))]
  const known = useQueries({
    queries: agents.map((a) => saidQuery(a)),
    combine: (answers) => Object.fromEntries(chats.map((c) => {
      const { data, dataUpdatedAt } = answers[agents.indexOf(c.agent)]
      if (c.busy || data?.said[c.id]) return [c.id, false]
      if (!data || data.reading || data.unknown || dataUpdatedAt < c.at + LOOKED_MS) return [c.id, cutShort.get(c.id) === c.at || undefined]
      // (Older than any that have been read, there's no telling.)
      const cut = Object.values(data.said).some((said) => said.at < c.at)
      if (cut) cutShort.set(c.id, c.at)
      return [c.id, cut]
    })),
  })
  return (chat: ProjectChat) => known[chat.id]
}

/** Where one of a project's chats stands, in a line, as its row anywhere else says it. */
export function useStanding(chat: ProjectChat): ChatLine | undefined {
  const status = useAgentStatus(chat.agent)
  const asking = useNeedsYou().find((n) => n.agentId === chat.agent && n.chatId === chat.id)?.text
  const said = useChatSaid(chat.agent, chat.id)
  const cut = useCutShort([chat])(chat)
  const away = useAwayOn(hermesOf(chat.agent))
  if (cut && !said) return { kind: 'said', text: 'Didn’t finish' }
  return chatLine(away ? { ...chat, busy: undefined } : chat, { asking, doing: status.chatId === chat.id ? status.activity : undefined, said })
}

/** A line that rolls up as what it says changes. */
export function Rolling({ line, className }: { line?: Pick<ChatLine, 'kind' | 'text'>; className?: string }) {
  return (
    <span className={cn('relative block h-4.5 overflow-hidden text-footnote leading-4.5', className)}>
      <AnimatePresence mode="popLayout" initial={false}>
        {line && (
          <motion.span
            key={line.text}
            initial={{ opacity: 0, y: 11 }}
            animate={{ opacity: 1, y: 0, transition: roll }}
            exit={{ opacity: 0, y: -11, transition: { ...roll, duration: 0.2 } }}
            className={cn('block truncate', line.kind === 'working' ? 'text-shimmer' : line.kind === 'waiting' ? 'font-medium text-accent' : 'text-ink-2')}
          >
            {line.text}
          </motion.span>
        )}
      </AnimatePresence>
    </span>
  )
}

/** Which of a project's chats have something you haven't read. (Any of them can: an agent works in several at once.) */
export function useUnreadIn(chats: ProjectChat[] | undefined) {
  const seen = useSeen()
  return (chats ?? []).filter((c) => !c.busy && isUnread(seen, c.id, c.at, c.agent))
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`

/** Where the whole project stands: what its row says, who's looking out of its tile, and which of its chats the news is in (`page` if it's in several). */
export function useProjectStanding(project: Project, chats: ProjectChat[] | undefined, rooms: ProjectRoom[]) {
  const agents = useAgents().data
  const needs = useNeedsYou()
  const unread = useUnreadIn(chats)
  const fresh = unread.length + rooms.filter((r) => r.chat.unread && !r.chat.live).length
  const { data: desk, isLoading } = useDesk(project)
  const noted = desk?.notes
  // (Out of reach, there's no telling who's still at it.)
  const away = useAwayOn(hermesOf(project.id))
  const busy = away ? [] : (chats?.filter((c) => c.busy) ?? [])
  const live = away ? [] : rooms.filter((r) => r.chat.live)
  const waiting = busy.find((c) => c.busy === 'waiting')
  const working = busy.filter((c) => c.busy === 'working').length + live.length
  const total = (chats?.length ?? 0) + rooms.length
  const known = (noted?.know.length ?? 0) + (noted?.how.length ?? 0)
  const line: ChatLine | undefined = waiting
    ? { kind: 'waiting', text: needs.find((n) => n.chatId === waiting.id)?.text ?? waiting.title }
    : working ? { kind: 'working', text: `Working in ${count(working, 'chat', 'chats')}` }
    : fresh ? { kind: 'found', text: `${count(fresh, 'chat', 'chats')} finished` }
    : known ? { kind: 'said', text: `${count(known, 'thing', 'things')} noted` }
    : isLoading ? undefined
    : total ? { kind: 'said', text: count(total, 'chat', 'chats') }
    : chats && noted ? { kind: 'said', text: project.about || 'Ready when you are' }
    : undefined
  const peeks = project.agents.flatMap((id): Peek[] => {
    const agent = agents?.find((a) => a.id === id)
    const theirs = busy.filter((c) => c.agent === id)
    if (!agent || (!theirs.length && !live.some((r) => r.group.memberIds.includes(id)))) return []
    return [{ id, hue: agent.hue, state: theirs.some((c) => c.busy === 'waiting') ? 'waiting' : 'working' }]
  })
  const news = waiting ?? (fresh > 1 || (fresh && !unread.length) ? 'page' as const : unread[0])
  return { line, peeks, waiting: !!waiting, fresh: fresh > 0, news }
}

/** Everyone in it, for where the project is shown at its largest: idle unless they're at work there. */
export function useFaces(project: Project | undefined, peeks: Peek[]): Peek[] {
  const agents = useAgents().data
  return (project?.agents ?? []).flatMap((id) => {
    const agent = agents?.find((a) => a.id === id)
    return peeks.find((p) => p.id === id) ?? (agent ? [{ id, hue: agent.hue }] : [])
  })
}
