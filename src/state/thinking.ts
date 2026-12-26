// How an agent thinks, as its own settings have it: the level its new chats start at, and whether
// it shows its thinking.
//
// Told not to (`display.show_reasoning`, or /reasoning hide), Hermes leaves the thinking out of what
// it streams, but still saves it with the chat, and a chat that was already going streams it on. So
// Murmur leaves it out wherever a chat is drawn: the thread, and a call over it. The steps stay.
//
// Hermes doesn't say when this changes, so it's asked as each of the agent's chats opens. What it
// last said is kept on the device, for a chat that's drawn before the answer is in. Until it has
// said once, no thinking is shown.

import { useEffect } from 'react'
import { queryOptions, useQuery } from '@tanstack/react-query'
import { rpc } from '@/hermes/gateway'
import { keptByAgent } from '@/hermes/kept'

type Thinking = { level: string; shown: boolean }

const kept = keptByAgent<Thinking>('murmur:thinking')
const lastSaid = (agentId: string | undefined) => (agentId ? kept.get(agentId) : undefined)

export const thinkingQuery = (agentId: string | undefined) =>
  queryOptions({
    queryKey: ['thinking', agentId],
    enabled: !!agentId,
    queryFn: async (): Promise<Thinking> => {
      const { value, display } = await rpc<{ value?: string; display?: string }>('config.get', { profile: agentId, key: 'reasoning' })
      const thinking = { level: value ?? 'medium', shown: display !== 'hide' }
      kept.set(agentId!, thinking)
      return thinking
    },
    initialData: () => lastSaid(agentId),
    initialDataUpdatedAt: 0,
  })

/** Whether the agent shows its thinking. Asked again for each chat of its that opens. */
export function useShowsThinking(agentId: string | undefined, chatId?: string) {
  const { data, refetch } = useQuery({ ...thinkingQuery(agentId), select: (thinking) => thinking.shown })
  useEffect(() => {
    if (agentId) void refetch({ cancelRefetch: false })
  }, [agentId, chatId, refetch])
  return data ?? false
}

/** The same, as Hermes last said, for what's told outside the page: the line a call has on the phone. */
export const showsThinking = (agentId: string | undefined) => lastSaid(agentId)?.shown ?? false
