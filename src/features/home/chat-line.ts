// What a chat's row says under its name: where the chat stands right now, in
// one line. The first of these that's true: the agent is working there, it's
// waiting on you there, a routine found something, the last thing said. A row
// with none of these is its name alone. Never the chat's opening words: they
// are the person's own first message, and under a name they read as if the
// agent had said them.

import type { Said } from '@/state/said'
import { WAITING } from '@/state/status'
import type { AgentChat } from '@/features/agent-page/chats'

export type ChatLine = {
  /** `working` shimmers beside a small working Buddy; `waiting` is in the screen’s accent; the rest are quiet. */
  kind: 'working' | 'waiting' | 'found' | 'said'
  text: string
}

type Known = {
  /** What the agent is doing, when this is the chat it's doing it in. */
  doing?: string
  /** What it's asking, when it's waiting on the person here. */
  asking?: string
  /** The last thing said here. */
  said?: Said
}

type Row = Pick<AgentChat, 'preview' | 'busy' | 'result' | 'reported'>

export function chatLine(chat: Row, { doing, asking, said }: Known = {}): ChatLine | undefined {
  if (chat.busy === 'working') return { kind: 'working', text: doing || 'Working' }
  // Its last words from the first: what it asks takes their place only when that's known and says more.
  if (chat.busy === 'waiting') return { kind: 'waiting', text: asking || WAITING }
  if ((chat.result || chat.reported) && chat.preview) return { kind: 'found', text: chat.preview }
  const words = said?.text.trim()
  if (words) return { kind: 'said', text: said!.by === 'you' ? `You: ${words}` : words }
  return undefined
}

/**
 * Where a row's second line stands: `said` (there is one), `coming` (the last
 * thing said is on its way: its place is kept, so nothing jumps when it
 * lands), or `none` (the row is its name alone: nothing has been said, or
 * what was said can't be had, as from a Murmur server too old to keep it).
 */
export type LineState = 'said' | 'coming' | 'none'

export function lineState(line: ChatLine | undefined, coming: boolean): LineState {
  return line ? 'said' : coming ? 'coming' : 'none'
}
