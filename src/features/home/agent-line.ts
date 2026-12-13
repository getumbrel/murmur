// What an agent's row says under its name, on Home and in the sidebar: which
// conversation, and what's new when something is. The first of these that's
// true: its server can't be reached; it's waiting on you; it's at work;
// its chats are listed right under it (the sidebar), so what it's for;
// something new was said in its newest chat, so that; otherwise the chat's
// name. In a narrow row the last thing said is cut after a few words, and a
// reply's first words are often filler ("Here's a warmer version: Hi ever…"),
// where the chat's name says which conversation this is. So what was said is
// kept for when it's the news.

import type { Said } from '@/state/said'

export type AgentLine = {
  /** `waiting` is in the agent's colour; `working` shimmers; `quiet` is fainter (nothing to say yet). */
  kind: 'away' | 'waiting' | 'working' | 'role' | 'said' | 'title' | 'quiet'
  text: string
  /** Changes when the line is a different line, not merely more of the same: what crossfades. */
  key: string
}

type Known = {
  /** Its server is out of reach: "Can’t reach VPS". */
  unreachable?: string
  /** What it's doing now, "Needs you" while it waits on you (`waiting`). */
  activity?: string
  waiting?: boolean
  /** It finished somewhere else a moment ago: what it was doing, for the moment the news takes to arrive. */
  finishing?: string
  /** Its chats are folded open under its row. */
  expanded?: boolean
  /** What it's for. */
  role?: string
  isDefault?: boolean
  /** Its newest chat moved since it was looked at, and Hermes has said it isn't simply mid-turn. */
  news?: boolean
  /** The last thing said there, once it's known. */
  said?: Said
  /** Its newest chat, as the roster (or this device, a moment sooner) has it. */
  chat?: { id: string; title: string }
}

export function agentLine({ unreachable, activity, waiting, finishing, expanded, role, isDefault, news, said, chat }: Known): AgentLine {
  if (unreachable) return { kind: 'away', text: unreachable, key: 'unreachable' }
  if (activity) return { kind: waiting ? 'waiting' : 'working', text: activity, key: activity }
  if (finishing && !expanded) return { kind: 'working', text: finishing, key: finishing }
  if (expanded) {
    // In the card's and the page's words.
    return role ? { kind: 'role', text: role, key: 'role' } : { kind: 'quiet', text: isDefault ? 'Your main agent' : 'Your agent', key: 'role' }
  }
  const words = news ? said?.text.trim() : undefined
  if (words) return { kind: 'said', text: said!.by === 'you' ? `You: ${words}` : words, key: `said:${said!.at}` }
  if (chat) return { kind: 'title', text: chat.title, key: `title:${chat.id}` }
  return { kind: 'quiet', text: role || 'No chats yet', key: 'none' }
}

/** The alarm ends the shimmer itself. It can ring just before the clock has
 * ticked over, so asking the clock again would lose the only wake-up. */
export function untilReply(clear: () => void) {
  const alarm = setTimeout(clear, 2000)
  return () => clearTimeout(alarm)
}
