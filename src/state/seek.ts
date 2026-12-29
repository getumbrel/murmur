// Opening a search result at the message it was found in. Hermes's search
// names the chat and quotes the words around the match, but not which message
// holds them, so the chat's messages are read against that quote: the one
// holding the longest run of its words, the match among them, is the one.

import { create } from 'zustand'
import type { ChatItem } from '@/features/chat/types'
import { apiece } from '@/features/media/parse'
import { getChat, loadOlder } from '@/state/chats'
import type { SearchResult } from '@/state/search'

/** Where a result was found: Hermes's quote (the match marked >>>like this<<<), and who said it. */
export type Found = { snippet: string; role: 'user' | 'assistant' }

/** A reply to open at, known by what it says and when: the one a chat was carried on from. */
export type Said = { at: number; text: string }

/** A file the agent handed over, known by where it is and when: the reply it came in, opened from what it made. */
export type Handed = { at: number; path: string }

type Wanted = Found | Said | Handed

/** A reply known for itself (what it says, or what it handed over), not by a quote out of it. */
const isReply = (wanted: Wanted): wanted is Said | Handed => 'at' in wanted

const useWanted = create<Record<string, Wanted | undefined>>(() => ({}))

/** On opening a result: its chat opens at the match. */
export function seek(result: SearchResult) {
  useWanted.setState({ [result.chatId]: result.found })
}

/** On going back to the chat another was carried on from: it opens at that reply. */
export function seekSaid(chatId: string, said: Said) {
  useWanted.setState({ [chatId]: said })
}

/** On opening the reply something an agent made came in: its chat opens there, at the thing. */
export function seekHanded(chatId: string, handed: Handed) {
  useWanted.setState({ [chatId]: handed })
}

const latest = new Set<() => void>()

/** On opening the chat that's on screen already, from a notification: it goes to its latest, as one opened afresh does. */
export const seekLatest = () => latest.forEach((go) => go())

export const onSeekLatest = (go: () => void) => (latest.add(go), () => void latest.delete(go))

/**
 * That reply, among what's been read of the chat: the one said then, or else
 * the last that says the same or hands over the same file. (A file's time is
 * Murmur's server's reading of Hermes's, to the millisecond: near enough.)
 */
function replyAt(chatId: string, wanted: Said | Handed) {
  const items = getChat(chatId)?.items ?? []
  const said = 'text' in wanted
  const holds = (text: string) => (said ? text === wanted.text : text.includes(wanted.path))
  const then = (at: number) => (said ? at === wanted.at : Math.abs(at - wanted.at) < 1000)
  const reply = (exact: boolean) =>
    items.findLast((i) => i.kind === 'assistant' && holds(i.text) && (!exact || then(i.at)))
  return (reply(true) ?? reply(false))?.id
}

/** The file to bring into sight in the reply it opens at, when that's what it was opened for. */
export const handedOf = (wanted: Wanted) => ('path' in wanted ? wanted.path : undefined)

/** Where a chat was asked to open, until it has. */
export const useSeek = (chatId?: string) => useWanted((s) => (chatId ? s[chatId] : undefined))

export const doneSeeking = (chatId: string) => useWanted.setState({ [chatId]: undefined })

// ── Reading a message against the quote ────────────────────────────────────

type Needle = { words: string[]; marked: boolean[] }

const WORD = /[\p{L}\p{N}]+/gu
const wordsOf = (text: string) => text.toLowerCase().match(WORD) ?? []

/** The quote's words, each marked if it's part of the match. */
export function needleOf(snippet: string): Needle | undefined {
  const words: string[] = []
  const marked: boolean[] = []
  for (const part of snippet.split(/(>>>[\s\S]*?<<<)/)) {
    const match = part.startsWith('>>>') && part.endsWith('<<<')
    for (const word of wordsOf(match ? part.slice(3, -3) : part)) {
      words.push(word)
      marked.push(match)
    }
  }
  return marked.includes(true) ? { words, marked } : undefined
}

/** The words a result was found by, to mark in the message it opens at. */
export function matchOf(found: Wanted): string[] {
  if (isReply(found)) return []
  const needle = needleOf(found.snippet)
  return needle ? [...new Set(needle.words.filter((_, i) => needle.marked[i]))] : []
}

/** The longest run of the quote's words, in order and with the match among them, that `text` holds. */
export function fit(needle: Needle, text: string): number {
  const hay = wordsOf(text)
  const at = new Map<string, number[]>()
  for (const [i, word] of hay.entries()) {
    const seen = at.get(word)
    if (seen) seen.push(i)
    else at.set(word, [i])
  }
  const { words, marked } = needle
  let best = 0
  for (let i = 0; i < words.length; i++) {
    for (const p of at.get(words[i]) ?? []) {
      // Counted from where a run starts, not again from inside it.
      if (i > 0 && p > 0 && hay[p - 1] === words[i - 1]) continue
      let n = 0
      let match = false
      for (; i + n < words.length && hay[p + n] === words[i + n]; n++) if (marked[i + n]) match = true
      if (match) best = Math.max(best, n)
    }
  }
  return best
}

/** What of a message the quote could come from: its words, and the files it carries by where they are. */
function textOf(item: ChatItem, role: Found['role']) {
  if (role === 'user' && item.kind === 'user')
    return [...(item.attachments ?? []).map((a) => a.path ?? a.name), item.text].join(' ')
  if (role === 'assistant' && item.kind === 'assistant') return item.text
}

// A run this long is the message, not a coincidence; a shorter one does when nothing holds more.
const SURE = 5
const ENOUGH = 3
/** How far back to read for it: pages of 500 rows. */
const PAGES = 20

type Best = { id: string; fit: number }

function search(chatId: string, needle: Needle, role: Found['role'], looked: Set<string>, best?: Best) {
  const keys = needle.words.filter((_, i) => needle.marked[i])
  // Newest first, so of two that hold as much, the newer one wins.
  for (const item of apiece(getChat(chatId)?.items ?? []).reverse()) {
    if (looked.has(item.id)) continue
    looked.add(item.id)
    const text = textOf(item, role)
    if (!text || !keys.some((k) => text.toLowerCase().includes(k))) continue
    const n = fit(needle, text)
    if (n > (best?.fit ?? 0)) best = { id: item.id, fit: n }
  }
  return best
}

const sure = (needle: Needle, best?: Best) => !!best && best.fit >= Math.min(needle.words.length, SURE)
const enough = (needle: Needle, best?: Best) => !!best && best.fit >= Math.min(needle.words.length, ENOUGH)

/**
 * The message, among what's been read of the chat: `id` once it's certain,
 * or once nothing older is left to read; `more` when older pages could hold it.
 */
export function findRead(chatId: string, found: Wanted): { id?: string; more: boolean } {
  if (isReply(found)) {
    const id = replyAt(chatId, found)
    return { id, more: !id && !!getChat(chatId)?.older }
  }
  const needle = needleOf(found.snippet)
  if (!needle) return { more: false }
  const best = search(chatId, needle, found.role, new Set())
  if (sure(needle, best)) return { id: best!.id, more: false }
  if (getChat(chatId)?.older) return { more: true }
  return { id: enough(needle, best) ? best!.id : undefined, more: false }
}

/** The message, reading back through the chat's older pages for it as far as it takes (within reason). */
export async function findOlder(chatId: string, found: Wanted): Promise<string | undefined> {
  if (isReply(found)) {
    for (let page = 0; !replyAt(chatId, found) && getChat(chatId)?.older && page < PAGES; page++) {
      try {
        await loadOlder(chatId)
      } catch {
        break
      }
    }
    return replyAt(chatId, found)
  }
  const needle = needleOf(found.snippet)
  if (!needle) return
  const looked = new Set<string>()
  let best = search(chatId, needle, found.role, looked)
  for (let page = 0; !sure(needle, best) && getChat(chatId)?.older && page < PAGES; page++) {
    try {
      await loadOlder(chatId)
    } catch {
      break
    }
    best = search(chatId, needle, found.role, looked, best)
  }
  return enough(needle, best) ? best!.id : undefined
}
