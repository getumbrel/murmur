import { hermesOf } from '@/hermes/instance'
import { placeAt, useRestPositions } from '@/state/status'
import { MAIN_CHAT, readable, type Agent } from '@/state/agents'
import { saidAt } from '@/state/said'
import type { Chat } from '@/state/chats'

type Finished = Pick<Chat, 'id' | 'profile' | 'items' | 'title'>

/** Only a live completion arrives here. Opening history, even history stamped in the future by
 * Hermes, never counts. The next roster read supplies the server time and the final title. */
export function withReply(roster: Agent[], chat: Finished, now = Date.now()): Agent[] {
  if (!saidAt(chat.items)) return roster
  const opening = chat.items.find((item) => item.kind === 'user')
  const title = readable(chat.title, { files: false }) || (opening?.kind === 'user' && readable(opening.text)) || 'New chat'
  return roster.map((a) => {
    if (a.id !== chat.profile) return a
    const known = a.lastChat
    const main = a.mainChatId === chat.id
    const last = known?.id === chat.id && !known.routine && !known.reported ? known
      : main ? { id: chat.id, title: MAIN_CHAT, main: true } : { id: chat.id, title }
    return { ...a, ...(main && { mainChatAt: now }), lastChat: { ...last, at: now } }
  })
}

/** When an agent last had its say, for ordering: held while it's at work, so it moves when the reply lands. */
export const agentAt = (agent: Agent, busy: string[]) =>
  placeAt(
    `agent:${agent.id}`,
    Math.max(agent.lastChat?.at ?? 0, Number(agent.botMeta?.created) || 0),
    busy.includes(agent.id) ? 'working' : undefined,
  )

export function useAgentPositions(agents: Agent[] | undefined, busy: string[]) {
  useRestPositions(agents?.map(agent => ({
    id: 'agent:' + agent.id, server: hermesOf(agent.id), at: agentAt(agent, busy), busy: busy.includes(agent.id) ? 'working' : undefined,
  })))
}

export function recentAgents(agents: Agent[], busy: string[]) {
  return agents.map(agent => ({ agent, at: agentAt(agent, busy) }))
    .sort((a, b) => b.at - a.at || a.agent.id.localeCompare(b.agent.id))
    .map(({ agent }) => agent)
}
