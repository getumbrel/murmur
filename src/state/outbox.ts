// Messages Hermes hasn't taken yet, kept in this browser by chat so a reload
// while it's away doesn't lose them: what never got there goes back in the box.

import { firstHermes, hermesOf, homeOf, scoped } from '@/hermes/instance'
import { keyForChat } from '@/hermes/kept'
import { deletedChats, lockChat, stillOn } from './kept'

// A list can mention a copy elsewhere while this chat is open.
type Owner = string | { id: string; profile: string }
const prefix = 'murmur:outbox:'
export const outboxKey = (chat: Owner) => typeof chat === 'string' ? keyForChat(prefix, chat) : scoped(prefix, hermesOf(chat.profile)) + chat.id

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
  /** An earlier question that hadn't been given a row yet. */
  original?: string
  /** Consecutive corrections Hermes may save together in a single row. */
  group?: { id: string; text: string }[]
  /** Ask next on its way. A reconnect must ask under the same name. */
  submission?: string
  /** For after the reply under way (Ask next): not sent at all yet. */
  next?: boolean
  /** A scheduled question this page has received but may still have to acknowledge. */
  recovery?: { profile: string; key: string; row: number; submission?: string }
}

export function held(chat: Owner): Held[] {
  try {
    return JSON.parse(localStorage.getItem(outboxKey(chat)) ?? '[]') as Held[]
  } catch {
    return []
  }
}

function keep(chat: Owner, messages: Held[]) {
  try {
    if (messages.length) localStorage.setItem(outboxKey(chat), JSON.stringify(messages))
    else localStorage.removeItem(outboxKey(chat))
    return true
  } catch {
    return false
  }
}

// One read and write per chat. Even adding a different message mustn't
// write back a waiting copy that another tab has already taken.
function change<T>(chat: Owner, work: (messages: Held[]) => T) {
  const key = outboxKey(chat)
  const valid = stillOn(typeof chat === 'string' ? homeOf(chat) ?? firstHermes() : hermesOf(chat.profile))
  const update = () => {
    if (!valid() || key !== outboxKey(chat) || (typeof chat !== 'string' && deletedChats(chat.profile)?.has(chat.id))) return
    return work(held(chat))
  }
  if (globalThis.navigator?.locks) return navigator.locks.request(key, update)
  if (typeof indexedDB !== 'undefined') return lockChat(key, update)
  return update()
}

// A new question that couldn't be saved belongs to this page alone.
const local = new Set<string>()
export const waitingHere = (chat: Owner) => {
  const waiting = new Set(held(chat).filter((m) => m.next).map((m) => m.id))
  return (id: string) => waiting.has(id) || local.has(id)
}

export function hold(chat: Owner, message: Held) {
  return change(chat, (messages) => {
    const at = messages.findIndex((m) => m.id === message.id)
    if (at < 0) messages.push(message)
    else messages[at] = message
    if (message.group) {
      for (const other of messages) {
        if (other.checking && message.group.some((m) => m.id === other.id)) other.group = message.group
      }
    }
    if (!keep(chat, messages) && message.next && at < 0) local.add(message.id)
  })
}

export function release(chat: Owner, ids: string[]) {
  if (!ids.length) return
  return change(chat, (now) => {
    const left = now.filter((m) => !ids.includes(m.id))
    if (left.length < now.length) keep(chat, left)
  })
}

/** Check and take a waiting message in the same lock. Nothing held over
 * the network, so another tab can see the result even if this one closes. */
export function claimNext<T>(chat: Owner, id: string, work: (take: (sending?: Held) => boolean | undefined) => T) {
  return change(chat, (messages) => work((sending) => {
    const at = messages.findIndex((m) => m.id === id && m.next)
    if (at < 0) return local.delete(id)
    if (sending) messages[at] = sending
    else messages.splice(at, 1)
    return keep(chat, messages) || undefined
  }))
}
