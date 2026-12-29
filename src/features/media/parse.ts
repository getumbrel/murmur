// What the person attached, as stored in history. (What agents deliver inside
// their replies is read by shared/message.ts, which the server uses too.)

import type { ChatItem, UserAttachment, Yours } from '@/features/chat/types'
import { scoped } from '@/hermes/instance'
import { ADDED } from '@shared/routines.ts'
import { asSent, attachedIn, ITS_PICTURES, wordsIn } from '@shared/said.ts'
export type { UserAttachment }

const nameOf = (path: string) =>
  path
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .pop() || path

// Hermes saves an attached picture under its own name (upload_…png). Remember
// what the person called it, so history shows "teal.png", not the upload file.
const NAMES_KEY = scoped('murmur:upload-names')
const UPLOAD = /^upload_(?:\d{8}_\d{6}_\d+|[a-z0-9_]{8})(\.\w+)$/

function uploadNames(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(NAMES_KEY) ?? '{}')
  } catch {
    return {}
  }
}

export function rememberUpload(path: string, name: string) {
  try {
    // The newest few hundred are plenty: older ones read "image.png".
    const all = Object.entries({ ...uploadNames(), [path]: name }).slice(-300)
    localStorage.setItem(NAMES_KEY, JSON.stringify(Object.fromEntries(all)))
  } catch {}
}

/** A file's `@file:` ref, quoted the way Hermes quotes one so a path with spaces reads back whole. */
export function fileRef(path: string) {
  if (!/[\s()[\]{}<>"'`]/.test(path)) return `@file:${path}`
  const quote = ['`', '"', "'"].find((q) => !path.includes(q))
  return `@file:${quote ? `${quote}${path}${quote}` : path}`
}

/** History may give the same upload a different directory. Only match a generated, unambiguous name. */
function imageName(path: string, names: Record<string, string>) {
  if (Object.hasOwn(names, path)) return names[path]
  const name = nameOf(path)
  const upload = UPLOAD.exec(name)
  if (!upload) return name
  const matches = Object.keys(names).filter((key) => nameOf(key) === name)
  return matches.length === 1 ? names[matches[0]] : `image${upload[1]}`
}

/**
 * The pictures in a message Hermes saved in parts (text beside pictures):
 * each one's address, which is usually the picture itself (a `data:` URL, and
 * a long one: it's passed along as it is, never copied or rebuilt).
 */
export function picturesIn(content: unknown): string[] {
  const parts = Array.isArray(content) ? content : content && typeof content === 'object' ? [content] : []
  return parts.flatMap((part) => {
    const at = part?.image_url
    const url = typeof at === 'string' ? at : at?.url
    return typeof url === 'string' && PICTURE.test(url) ? [url] : []
  })
}

const PICTURE = /^(?:data:image\/|https?:\/\/)/i

/** What to call a picture known only by its address. */
function pictureName(url: string) {
  const kind = /^data:image\/([a-z0-9]+)/i.exec(url)?.[1].toLowerCase()
  if (kind) return `image.${kind === 'jpeg' ? 'jpg' : kind}`
  try {
    return nameOf(decodeURIComponent(new URL(url).pathname)) || 'image'
  } catch {
    return 'image'
  }
}

/**
 * Split a stored user message into the words the person typed and the files
 * they attached. Hermes stores the expanded prompt: image markers, `@file:` /
 * `@image:` refs, the inlined file contents and runtime context, and what
 * Murmur sent along with it. `pictures` are the ones saved in the message
 * itself (picturesIn), in the order its words name them: shown from there,
 * they outlast their files, which Hermes clears away after a while.
 */
export function parseUserMessage(
  stored: string,
  pictures: string[] = [],
): { text: string; attachments: UserAttachment[] } {
  const attachments: UserAttachment[] = []
  const seen = new Map<string, UserAttachment>()
  // Every picture the words name, in order (one named twice is here twice).
  const named: Extract<UserAttachment, { kind: 'image' }>[] = []
  const add = (a: UserAttachment) => {
    const k = `${a.kind}:${a.path ?? (a.kind === 'image' ? a.url : '')}`
    const known = seen.get(k) ?? a
    if (known.kind === 'image') named.push(known)
    if (seen.has(k)) return
    seen.set(k, a)
    attachments.push(a)
  }

  const names = uploadNames()
  const raw = asSent(stored)
  for (const a of attachedIn(raw)) {
    if ('url' in a) add({ kind: a.kind, name: pictureName(a.url), url: a.url })
    else add({ kind: a.kind, name: a.kind === 'image' ? imageName(a.path, names) : nameOf(a.path), path: a.path })
  }
  // Each picture saved in the message is one its words name, in the same order; any more stand on their own.
  for (const [n, url] of pictures.entries()) {
    if (named[n]) named[n].url ??= url
    else attachments.push({ kind: 'image', name: pictureName(url), url })
  }
  return { text: wordsIn(raw, attachments.some((a) => a.kind === 'image')), attachments }
}

type Stored = { id: string; at: number; pictures?: string[]; names?: string[]; steered?: boolean }

/**
 * A saved message of yours as the thread shows it: each on its own, where Hermes answered several as one (`names` is
 * what each was sent under).
 */
export function yoursIn(stored: string, { id, at, pictures, names = [], steered }: Stored): Yours | undefined {
  const as = (id: string, { text, attachments }: ReturnType<typeof parseUserMessage>, names: string[]): Yours => ({
    kind: 'user', id, text, at, ...(attachments.length && { attachments }), ...(names.length && { names }), ...(steered && { steered }),
  })
  const whole = as(id, parseUserMessage(stored, pictures), names)
  if (!whole.text && !whole.attachments) return undefined
  const parts = apart(stored, names.length, steered ? '\n' : '\n\n', pictures)?.map((part, n) => as(n ? `${id}-${n}` : id, part, [names[n]]))
  return parts ? { ...whole, parts } : whole
}

/** What comes ahead of a message's words, a blank line between: its files, or a passage it answers. */
const AHEAD = /^(?:@file:.+|>.*)(?:\n(?:@file:.+|>.*))*$/

/**
 * Each of `count` messages Hermes keeps as one, with this `between` them: those that waited for the same turn, a blank
 * line, and those that steered a reply at once, a new line (docs/hermes/chat-protocol.md, §4.1). None where it can't be
 * told which words are whose, as a message can have lines of its own, or which pictures.
 */
function apart(stored: string, count: number, between: string, pictures?: string[]) {
  if (count < 2) return undefined
  const raw = asSent(stored)
  const under = raw.search(ADDED)
  const messages: string[] = []
  let ahead = ''
  for (const block of (under < 0 ? raw : raw.slice(0, under)).trim().split(between)) {
    ahead += (ahead && between) + block
    if (!block.trim() || AHEAD.test(block)) continue
    messages.push(ahead)
    ahead = ''
  }
  if (ahead || messages.length !== count) return undefined
  // Pictures are all kept under the last of them.
  const all = parseUserMessage(under < 0 ? '' : raw.slice(under), pictures).attachments.filter((a) => a.kind === 'image')
  let placed = 0
  const parts = messages.map((message) => {
    const { text, attachments } = parseUserMessage(message)
    const its = [...message.matchAll(ITS_PICTURES)].flatMap(([, which]) => which.match(/\d+/g)!.flatMap((n) => all[Number(n) - 1] ?? []))
    placed += its.length
    return { text, attachments: [...its, ...attachments] }
  })
  return placed === all.length ? parts : undefined
}

const pieces = new WeakMap<Yours, Yours[]>()

/**
 * A chat's items as they're read, with each of the messages Hermes answered as one on its own. What's said of them all
 * goes with the first (the reply they cut short) or the last (what the agent reacted with).
 */
export const apiece = (items: ChatItem[]) =>
  items.flatMap<ChatItem>((item) => {
    if (item.kind !== 'user' || !item.parts) return item
    const { parts, stoppedAfter, reactions } = item
    let each = pieces.get(item)
    if (!each) {
      each = parts.map((part, n) => ({ ...part, ...(!n && { stoppedAfter }), ...(n === parts.length - 1 && { reactions }) }))
      pieces.set(item, each)
    }
    return each
  })

// ── Replying to a part of what the agent said ───────────────────────────────
// A passage goes to Hermes as plain Markdown, a blockquote above your words,
// so the agent (and any other app reading the chat) sees which part you mean.
// Several go one under another, each a blockquote of its own. Read back, the
// blockquotes that open your message are those passages again.

/** A passage as it's quoted: no trailing spaces, no more than one blank line in a row, none at either end. */
export function tidyQuote(passage: string) {
  return passage
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** A passage as it's sent: "> " on each of its lines. */
const quoted = (passage: string) =>
  passage
    .split('\n')
    .map((line) => (line ? `> ${line}` : '>'))
    .join('\n')

/**
 * Your words under the passages they answer, as they're sent: each passage a
 * blockquote of its own, in the order they were picked, a blank line between
 * them, then a blank line and the words.
 */
export function withQuotes(quotes: readonly string[], text: string) {
  const blocks = quotes.map(tidyQuote).filter(Boolean).map(quoted)
  if (!blocks.length) return text
  return [...blocks, ...(text ? [text] : [])].join('\n\n')
}

const QUOTED = /^>(?: |$)/

/**
 * The passages a message opens with, and the words under them. Only
 * blockquotes at the very top count, each ended by a blank line (or the end
 * of the message): a ">" line with more typed straight under it is just what
 * someone wrote, and so is everything after it.
 */
export function splitQuotes(message: string): { quotes: string[]; text: string } {
  const lines = message.split('\n')
  const quotes: string[] = []
  // Where the words begin: after the last passage read, and the blank lines under it.
  let rest = 0
  for (let at = 0; at < lines.length; ) {
    let end = at
    while (end < lines.length && QUOTED.test(lines[end])) end++
    if (end === at || (end < lines.length && lines[end].trim())) break
    const quote = tidyQuote(
      lines
        .slice(at, end)
        .map((line) => line.replace(/^> ?/, ''))
        .join('\n'),
    )
    if (!quote) break
    quotes.push(quote)
    while (end < lines.length && !lines[end].trim()) end++
    at = rest = end
  }
  if (!quotes.length) return { quotes, text: message }
  return { quotes, text: lines.slice(rest).join('\n').trimEnd() }
}
