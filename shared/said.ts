// The last thing said in a chat, as one plain line: what the chat's row says
// under its name, the way Messages does. It's read out of the chat the way
// the thread shows it: the agent's reply, or the person's own message when
// that's the newest thing. Never a step, a note Hermes wrote in the person's
// name, a routine's brief, or a reply that chose to say nothing.
//
// Murmur's server reads it from Hermes's transcript (server/said.ts) and the
// app from a chat that's open on the device (src/state/said.ts), both through
// the same two functions, `agentLine` and `yourLine`, so a row says the same
// thing wherever its line came from.

import { sentFiles } from './groups.ts'
import { stepSetAside } from './undone.ts'
import { holdsSummary, roleOf, withoutTasks, yoursOf } from './wake.ts'
import { inWords } from './words.ts'
import { DIAGRAM, isRule, isTableRule, plainLine, splitMessage, unquote, withoutCode } from './message.ts'
import { startedFrom } from './projects.ts'
import { isRunBrief, withoutNotes } from './routines.ts'

export type Said = {
  /** One plain line: the opening words of the last message. */
  text: string
  /** When it was said (ms). */
  at: number
  /** Whose words they are. */
  by: 'you' | 'agent'
  /**
   * From Murmur's server: which reading of the chat the line came from, a mark
   * that changes when the server has read the chat again and found it moved.
   * No part of what a row shows (src/state/said.ts goes by it).
   */
  v?: string
}

/** A chat's message as Hermes's REST transcript gives it, as much of it as this reads. */
export type SaidRow = {
  id?: number
  role?: string
  content?: unknown
  /** What Hermes shows for the message when that isn't its content. */
  display_content?: unknown
  display_kind?: string | null
  display_metadata?: unknown
  absorbed_message_uids?: unknown
  _compressed_summary?: boolean
  finish_reason?: string | null
  tool_calls?: unknown
  active?: unknown
  compacted?: unknown
  timestamp?: number
}

/**
 * Which reading of a chat this is. Lines are kept (by the server, and by the app for offline), so when a
 * change here makes a chat read differently, this goes up by one and what was kept is read again.
 */
export const SAID_READING = 10

/** A look after this long includes older and archived chats even if the newest dozen haven't moved. */
export const SAID_WHOLE_MS = 60_000

/** About what a row can show; the row cuts it shorter with an ellipsis of its own. */
export const SAID_LENGTH = 140
/**
 * Longer than any line is: a message's words are cut at SAID_LENGTH, and a
 * file that's a line by its name has one a disk can hold.
 */
export const SAID_MOST = 256
/** How far into a long reply its opening words are looked for. */
const LOOK = 4000

// ── One line ────────────────────────────────────────────────────────────────

/**
 * How a line is told into characters, as a person counts them: a flag, a
 * family, a hand with its skin tone and a letter with its accents are one
 * each. Where there's nothing to say so (Firefox before 125), it's by code
 * point: a plain emoji is still whole, one joined from several may not be.
 */
export function charactersBy(Segmenter: typeof Intl.Segmenter | undefined): (text: string) => Iterable<string> {
  if (!Segmenter) return (text) => text
  const segmenter = new Segmenter(undefined, { granularity: 'grapheme' })
  return function* (text) {
    for (const { segment } of segmenter.segment(text)) yield segment
  }
}

const characters = charactersBy(typeof Intl === 'object' ? Intl.Segmenter : undefined)

/** Something a person would see: not space, nor the characters that only join, part or direct the ones around them. */
const SEEN = /[^\s\p{Cf}\p{Cc}]/u

/**
 * Whitespace collapsed, and cut on a word once it's as long as a row can show.
 * Empty when there's nothing in it to see (zero-width characters alone).
 * `told`: how it's told into characters.
 */
export function oneLine(text: string, most = SAID_LENGTH, told = characters) {
  const line = text.replace(/\s+/g, ' ').trim()
  if (!SEEN.test(line)) return ''
  // (Counted in characters it can only be shorter than a string counts itself.)
  if (line.length <= most) return line
  // Only as far as the cut: a long reply's opening is thousands of characters.
  const chars: string[] = []
  for (const char of told(line)) if (chars.push(char) > most) break
  if (chars.length <= most) return line
  const cut = chars.slice(0, most)
  // Back to the last whole word, unless that gives up most of the line (a long link, or writing without spaces).
  const space = cut.lastIndexOf(' ')
  const whole = chars[most] === ' ' || space < most * 0.6 ? cut : cut.slice(0, space)
  return `${whole.join('').replace(/[\s.,;:!?–—-]+$/, '')}…`
}

const IMAGE = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico', 'apng', 'tiff'])
const VIDEO = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv', 'mkv', 'avi', '3gp'])
const AUDIO = new Set(['mp3', 'wav', 'ogg', 'oga', 'opus', 'm4a', 'aac', 'flac', 'weba'])
const PAGE = new Set(['html', 'htm', 'xhtml'])

// Made by's words for what an agent hands over (features/made/shape.ts).
const KINDS = ['picture', 'video', 'recording', 'page', 'file', 'card'] as const
type Kind = (typeof KINDS)[number]

function kindOf(path: string): Kind {
  const ext = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(path)?.[1]?.toLowerCase() ?? ''
  return IMAGE.has(ext) ? 'picture' : VIDEO.has(ext) ? 'video' : AUDIO.has(ext) ? 'recording' : PAGE.has(ext) ? 'page' : 'file'
}

const nameOf = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || ''

/**
 * What a reply handed over, when that's all it was, in words: "A picture",
 * "3 pictures", "A page", a file by its name, "A picture and 2 files", "A card".
 */
export function handedOver(paths: readonly string[], diagrams = 0, cards = 0) {
  const counts = new Map<Kind, number>()
  if (diagrams) counts.set('picture', diagrams)
  if (cards) counts.set('card', cards)
  for (const path of paths) counts.set(kindOf(path), (counts.get(kindOf(path)) ?? 0) + 1)
  const kinds = KINDS.filter((kind) => counts.get(kind))
  // One file goes by its own name, as its card in the thread does.
  if (paths.length === 1 && kinds.length === 1 && kinds[0] === 'file') return nameOf(paths[0]) || 'A file'
  const parts = kinds.map((kind, i) => {
    const n = counts.get(kind)!
    return n === 1 ? `${i ? 'a' : 'A'} ${kind}` : `${n} ${kind}s`
  })
  return inWords(parts)
}

/** The line that opens or closes a block of code. */
const FENCE = /^\s{0,3}(?:`{3,}|~{3,})/

/** What opens a line of Markdown without being a word of it: a quote's ">", a list's "-", a task's box. */
const OPENERS = /^[^\S\n]*(?:>[^\S\n]?)*(?:[-*+][^\S\n]+(?:\[[ xX]\][^\S\n]+)?)?/gm

/** A reply's lines without what opens them. (A rule across the page goes first: "- - -" would pass for a list's item.) */
const unopened = (prose: string) =>
  prose
    .split('\n')
    .map((written) => (isRule(written) ? '' : written))
    .join('\n')
    .replace(OPENERS, '')

/** The words before the first table in `prose`; empty when there's no table, or nothing before it. */
function beforeTable(prose: string) {
  const lines = prose.split('\n')
  // Its heads are the line above its rule.
  for (let i = 1; i < lines.length; i++) if (isTableRule(lines, i)) return lines.slice(0, i - 1).join('\n').trim()
  return ''
}

/**
 * Words that end by handing over to a table ("…still free. The biggest folders are:"), without the
 * handing over: the sentences before it when they say enough by themselves, or else it without its colon.
 */
function handingOver(words: string) {
  if (!words.endsWith(':')) return words
  const whole = /^(.*[.!?…])\s+[^.!?…]*:$/.exec(words)?.[1]
  return whole && whole.length >= 24 ? whole : words.replace(/\s*:$/, '')
}

/**
 * An agent's reply as a row says it: its opening words, Markdown's marks
 * gone. A reply that's only a picture, a page or a file says which. Empty
 * for one that says nothing: no words at all (a rule across the page alone,
 * or characters nobody can see), or the agent's own silence ("[SILENT]",
 * shared/silence.ts).
 */
export function agentLine(reply: string, most = SAID_LENGTH) {
  if (!reply.trim()) return ''
  const segments = splitMessage(reply.slice(0, LOOK))
  let diagrams = 0
  const markdown = segments
    .flatMap((s) => (s.kind === 'md' ? [s.text] : []))
    .join('\n\n')
    .replace(DIAGRAM, () => {
      diagrams++
      return ''
    })
  // A sentence that hands over to a table is the line, without the colon it handed over with; a table
  // that opens the reply reads cell by cell, with a dot between cells.
  const prose = withoutCode(markdown)
  const lead = beforeTable(prose)
  const words =
    (lead && handingOver(plainLine(unopened(lead)))) || plainLine(unopened(prose)).replace(/([:;,.!?…])\s+·\s+/g, '$1 ')
  const line = oneLine(words, most)
  if (line) return line
  // Nothing but code: the code is what it said. (A rule across the page is neither words nor code.)
  const code = oneLine(
    markdown
      .split('\n')
      .filter((written) => !FENCE.test(written) && !isRule(written))
      .join('\n'),
    most,
  )
  if (code) return code
  const paths = segments.flatMap((s) => (s.kind === 'media' ? [s.path] : s.kind === 'preview' ? [s.file] : []))
  return handedOver(paths, diagrams, segments.filter((s) => s.kind === 'card').length)
}

/** A line of a passage quoted at the top of a message ("> …"). */
const QUOTED = /^>(?: |$)/

/**
 * The words under the passages a message opens with, and the first of those
 * passages. Only blockquotes at the very top count, each ended by a blank
 * line: the rule the thread reads them by (features/media/parse.ts).
 */
function underQuotes(message: string) {
  const lines = message.split('\n')
  let quote = ''
  let rest = 0
  for (let at = 0; at < lines.length; ) {
    let end = at
    while (end < lines.length && QUOTED.test(lines[end])) end++
    if (end === at || (end < lines.length && lines[end].trim())) break
    const passage = lines
      .slice(at, end)
      .map((line) => line.replace(/^> ?/, ''))
      .join('\n')
      .trim()
    if (!passage) break
    quote ||= passage
    while (end < lines.length && !lines[end].trim()) end++
    at = rest = end
  }
  return { quote, text: lines.slice(rest).join('\n') }
}

/**
 * The person's message as a row says it: what they wrote, under any passages
 * they were answering (or the first passage, sent by itself). A message of
 * photos and files alone says so the way a group's row does: "3 photos",
 * "notes.pdf", "A photo and 2 files".
 */
export function yourLine(message: string, files: readonly { kind?: string; name?: string }[] = []) {
  const { quote, text } = underQuotes(message)
  return oneLine(text) || oneLine(quote) || sentFiles(files)
}

// ── Out of a transcript ─────────────────────────────────────────────────────

/** Stop pressed mid-reply: Hermes saves its own note as the reply. */
export const INTERRUPTED = /^\s*Operation interrupted\b/
/** The note Hermes adds for the model to something said on a call: nobody's words. */
export const VOICE_NOTE = '[Note: this message is a delegation'

// What Hermes writes into the person's message around their words: what they
// attached, files read in for the model, and its own context.
const ATTACHED_CONTEXT = /(?:^|\n)--- Attached Context ---\s*\n[\s\S]*$/
const CONTEXT_WARNINGS = /(?:^|\n)--- Context Warnings ---[\s\S]*$/
const RUNTIME_CONTEXT = /\n*Umbrel Runtime Context:[\s\S]*$/
// A picture's file on the Hermes host ("at: <path>"), or its address on the web.
const IMAGE_ATTACHED = /\[Image attached(?: at: ([^\]\n]+)|: (https?:\/\/[^\]\s]+))\]/g
const IMAGE_ATTACHED_TAIL = /\n*\[Image attached(?: at: [^\]]+|: https?:\/\/[^\]\s]+)\][\s\S]*$/
const REF = /@(file|image):(`[^`\n]+`|"[^"\n]+"|'[^'\n]+'|\S+)/g
const SCREENSHOT_LINE = /^\[screenshot\]\n?/gm
const PICTURE_FILE = /\.(png|jpe?g|gif|webp|avif|svg)$/i
/** Where Hermes keeps several messages as one, which of the pictures under them all are this one's: "image 2, image 3". */
export const ITS_PICTURES = /\n?^\[Attached to this message: (image \d+(?:, image \d+)*)\]$/gm

/** A message as the person sent it: without what Murmur sent along (what routines reported, say), or a task list Hermes put after it. */
export const asSent = (stored: string) => withoutNotes(withoutTasks(stored))

/** What a message Hermes keeps says was attached, in order: a path on its machine, or a picture's address on the web. */
export function attachedIn(raw: string): ({ kind: 'image' | 'file'; path: string } | { kind: 'image'; url: string })[] {
  return [
    ...[...raw.matchAll(IMAGE_ATTACHED)].map(([, path, url]) => (url ? { kind: 'image' as const, url } : { kind: 'image' as const, path: path.trim() })),
    // Refs can sit in the prose or after the inlined context (`@image:` lines).
    ...[...raw.replace(RUNTIME_CONTEXT, '').matchAll(REF)].map(([, kind, ref]) => {
      const path = unquote(ref)
      return { kind: kind === 'image' || PICTURE_FILE.test(path) ? ('image' as const) : ('file' as const), path }
    }),
  ]
}

/** The words in it, without any of that. With `pictures`, the line Hermes writes for each goes too. */
export function wordsIn(raw: string, pictures: boolean) {
  const text = raw
    .replace(CONTEXT_WARNINGS, '')
    .replace(ATTACHED_CONTEXT, '')
    .replace(IMAGE_ATTACHED_TAIL, '')
    .replace(RUNTIME_CONTEXT, '')
    .replace(REF, '')
    .replace(ITS_PICTURES, '')
  return (pictures ? text.replace(SCREENSHOT_LINE, '') : text).trim()
}

type Part = { type?: unknown; text?: unknown; image_url?: unknown } | string | null | undefined

const partsOf = (content: unknown): Part[] =>
  Array.isArray(content) ? (content as Part[]) : content && typeof content === 'object' ? [content as Part] : []

/** A message's words, whatever shape Hermes kept them in (text, or parts beside pictures). */
export const textOf = (content: unknown) =>
  typeof content === 'string'
    ? content
    : partsOf(content)
        .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
        .join('')

/** The pictures saved in the message itself, however Hermes names such a part. */
const picturesIn = (content: unknown) =>
  partsOf(content).filter(
    (part) => !!part && typeof part === 'object' && (part.image_url != null || /image/.test(String(part.type ?? ''))),
  ).length

/**
 * A stored message of the person's, as its words and what they attached:
 * Hermes keeps the prompt as the model read it, and Murmur's own additions
 * (what routines reported, shared/routines.ts) ride along in it.
 */
export function yourWords(stored: string, pictures = 0): { text: string; files: { kind: 'image' | 'file'; name: string }[] } {
  const raw = asSent(stored)
  const files: { kind: 'image' | 'file'; name: string }[] = []
  const seen = new Set<string>()
  for (const a of attachedIn(raw)) {
    const where = 'url' in a ? a.url : a.path
    if (seen.has(where)) continue
    seen.add(where)
    files.push({ kind: a.kind, name: nameOf(where) })
  }
  // Each picture saved in the message is one its words name; any more stand on their own.
  for (let n = files.filter((f) => f.kind === 'image').length; n < pictures; n++) files.push({ kind: 'image', name: 'image' })
  return { text: wordsIn(raw, files.some((f) => f.kind === 'image')), files }
}

/** What this message said, if it's one a person would call said. */
export function saidBy(row: SaidRow, most = SAID_LENGTH): Said | null {
  const role = roleOf(row)
  if ((role !== 'user' && role !== 'assistant') || stepSetAside(row)) return null
  const shown = typeof row.display_content === 'string' ? row.display_content : undefined
  const stored = textOf(row.content)
  // Hermes's summary of the chat so far, and anything it marks as not for the person.
  if (row.display_kind === 'hidden' || (shown == null && holdsSummary({ content: stored, _compressed_summary: row._compressed_summary }))) return null
  const at = typeof row.timestamp === 'number' && Number.isFinite(row.timestamp) ? Math.round(row.timestamp * 1000) : 0
  if (role === 'user') {
    // Hermes writes in the person's name to wake the agent or leave the model a note; one sent mid-reply is still theirs.
    const message = yoursOf({ ...row, role: 'user', content: stored, display_content: shown })
    if (message == null) return null
    if (isRunBrief(message, row.display_metadata) || startedFrom(message) || message.startsWith(VOICE_NOTE)) return null
    const { text, files } = yourWords(message, picturesIn(row.content))
    const line = yourLine(text, files)
    return line ? { text: line, at, by: 'you' } : null
  }
  // A reply is a row Hermes marks as nothing else, as the thread has it: one that failed or was stopped
  // left a note in the agent's place, and a kind this doesn't know isn't taken for the agent's words.
  if (row.display_kind) return null
  const reply = shown ?? stored
  const calls = Array.isArray(row.tool_calls) && row.tool_calls.length > 0
  if (INTERRUPTED.test(reply) && !calls) return null
  const line = agentLine(reply, most)
  return line ? { text: line, at, by: 'agent' } : null
}
