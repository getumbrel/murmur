// An agent's newest chat, for its row. The roster says which it is, but only
// as of when Hermes was last asked: a reply that has just landed in a chat on
// this device (a new one, say) isn't in it yet, and for the moment that takes
// the row would go back to naming the chat before, with its time. So what this
// device has seen said since the roster was read speaks first, until the
// roster is read again.

import { readable, type Agent } from '@/state/agents'
import type { Chat } from '@/state/chats'

export type Newest = NonNullable<Agent['lastChat']>

type Seen = Pick<Chat, 'id' | 'profile' | 'items' | 'title'>

/** When something was last said in a chat as it stands here: a finished reply, or a message of yours that's been sent. */
function saidAt(items: Seen['items']) {
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]
    if (item.kind === 'assistant' && !item.streaming && item.text.trim()) return item.at
    if (item.kind === 'user' && !item.pending) return item.at
  }
  return 0
}

/** A chat's name before the roster has it: Hermes's, or its opening words, as Hermes itself names a new chat. */
function nameOf(chat: Seen) {
  const opening = chat.items.find((item) => item.kind === 'user')
  return readable(chat.title, { files: false }) || (opening?.kind === 'user' && readable(opening.text)) || 'New chat'
}

/**
 * `readAt` is when the roster was last read, by this device's clock, as the
 * time words arrive here is: the two can be compared whatever Hermes's clock
 * says. A chat's older messages carry Hermes's times, though, so one this
 * device has only opened must also be newer than the roster's own newest
 * before it counts.
 */
export function newestChat(agent: Pick<Agent, 'id' | 'lastChat'>, chats: Record<string, Seen>, readAt: number): Newest | undefined {
  const known = agent.lastChat
  let here: Seen | undefined
  let at = Math.max(readAt, known?.at ?? 0)
  for (const chat of Object.values(chats)) {
    if (chat.profile !== agent.id) continue
    const said = saidAt(chat.items)
    if (said > at) [here, at] = [chat, said]
  }
  if (!here) return known
  // The same conversation, moved on. (What a routine found there has been answered: it's a conversation again.)
  if (known?.id === here.id && !known.routine && !known.reported) return { ...known, at }
  return { id: here.id, title: nameOf(here), at }
}
