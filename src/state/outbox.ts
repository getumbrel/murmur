// Messages Hermes hasn't taken yet, kept in this browser by chat so a reload
// while it's away doesn't lose them: what never got there goes back in the box.

import { hermesOf, scoped } from '@/hermes/instance'
import { keyForChat } from '@/hermes/kept'

// A list can mention a copy elsewhere while this chat is open.
type Owner = string | { id: string; profile: string }
const prefix = 'murmur:outbox:'
const key = (chat: Owner) => typeof chat === 'string' ? keyForChat(prefix, chat) : scoped(prefix, hermesOf(chat.profile)) + chat.id

export type Held = {
  id: string
  /** The words, as the bubble showed them. */
  text: string
  /** Names of its files, which can't be kept: they're asked for again. */
  files?: string[]
  /** The newest saved message when it was sent, so an older one with the same words isn't taken for it. */
  after?: number
  /** It may already be part of the live reply. Check history before giving it back. */
  checking?: boolean
  /** For after the reply under way (Ask next): not sent at all yet. */
  next?: boolean
}

export function held(chat: Owner): Held[] {
  try {
    return JSON.parse(localStorage.getItem(key(chat)) ?? '[]') as Held[]
  } catch {
    return []
  }
}

function keep(chat: Owner, messages: Held[]) {
  try {
    if (messages.length) localStorage.setItem(key(chat), JSON.stringify(messages))
    else localStorage.removeItem(key(chat))
  } catch {
    /* storage unavailable: nothing outlives the page */
  }
}

export function hold(chat: Owner, message: Held) {
  keep(chat, [...held(chat).filter((m) => m.id !== message.id), message])
}

export function release(chat: Owner, ids: string[]) {
  const now = held(chat)
  const left = now.filter((m) => !ids.includes(m.id))
  if (left.length < now.length) keep(chat, left)
}
