// What an agent made, read out of its chats: the files it handed over in its
// replies (`MEDIA:` and `::preview`, shared/message.ts), each with the words
// that asked for it and where it was said. Murmur's server keeps the list
// (server/made.ts); the app shows it on the agent's page, as a wall behind
// See all, and in search.

import { mediaPathsOf } from './message.ts'

export type Made = {
  /** The file, on the Hermes host. */
  path: string
  /** The chat it was made in. */
  chat: string
  /** When the reply that handed it over was said (ms). */
  at: number
  /** That reply's row in Hermes. */
  row?: number
  /** The message that asked for it, as Hermes keeps it (the app reads the words out of it). */
  asked: string
  /** The chat's name, as Hermes keeps it. */
  title: string
  /** Made in one of a routine's runs. */
  routine?: true
}

/** A chat's message as Hermes's REST transcript gives it. */
export type MadeRow = { id?: number; role?: string; content?: unknown; timestamp?: number }

/** Enough of what asked for it to read its words out, however long the message. */
const ASKED = 600

// Hermes's short-lived folders (what was sent in, screenshots, voice, scratch)
// are cleared within a day, and what's in them isn't something it made for
// anyone. What it draws lives in cache/generated, which is kept.
const PASSING = /\/(?:cache\/(?!generated\/)[^/]+|(?:image|audio|video|document|screenshot)_cache|attachments)\//i
/** A file on the host: a web link is somewhere else's. */
const ON_HOST = /^(?:\/|~\/|[A-Za-z]:[\\/])/

/** What the person attached, as Hermes writes it into their message. */
const ATTACHED = /\[Image attached at: ([^\]\n]+)\]|@(?:file|image):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g

const textOf = (content: unknown) =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.map((p) => (typeof p === 'string' ? p : typeof p?.text === 'string' ? p.text : '')).join('\n')
      : ''

const bare = (path: string) => path.trim().replace(/^[`"']|[`"']$/g, '')

/** A file worth keeping on the wall: on the host, and somewhere that lasts. */
export const keepsake = (path: string) => ON_HOST.test(path) && !PASSING.test(path.replace(/\\/g, '/'))

/**
 * What a chat's agent made, in the order it was handed over. A file handed
 * over more than once (a page it kept improving) is one thing, where it was
 * last handed over; one the person sent in themselves isn't the agent's.
 */
export function madeIn(rows: readonly MadeRow[], chat: { id: string; title: string; routine?: boolean }): Made[] {
  const found = new Map<string, Made>()
  const theirs = new Set<string>()
  let asked = ''
  for (const row of rows) {
    const text = textOf(row.content)
    if (row.role === 'user') {
      asked = text.slice(0, ASKED)
      for (const m of text.matchAll(ATTACHED)) theirs.add(bare(m[1] ?? m[2]))
      continue
    }
    if (row.role !== 'assistant' || !text) continue
    for (const path of mediaPathsOf(text)) {
      if (!keepsake(path) || theirs.has(path)) continue
      found.delete(path)
      found.set(path, {
        path,
        chat: chat.id,
        at: Math.round((row.timestamp ?? 0) * 1000),
        ...(row.id != null && { row: row.id }),
        asked,
        title: chat.title,
        ...(chat.routine && { routine: true as const }),
      })
    }
  }
  return [...found.values()]
}
