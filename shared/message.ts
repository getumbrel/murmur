// Agents deliver files and widgets inside their reply text:
//
//   MEDIA:/opt/data/cache/picture.jpg        a file (own line or inline)
//   ::preview{file="/opt/data/chart.html"}   a live HTML widget (own line or inline)
//   ::hangup                                 on a call, put the phone down once the goodbye is said
//   ::project{…}, ::chat{…}                  Murmur's own, about projects (shared/projects.ts)
//   ::richui{id="…"}                         a card some plugin draws in Hermes's own app, and Murmur can't
//   [SILENT]                                 nothing to say, so nothing to show (shared/silence.ts)
//
// We cut the reply into prose and blocks so each renders in place. The
// patterns mirror Hermes Desktop's (apps/desktop/src/lib/chat-messages/parts.ts
// and transcript-directives.ts), so agents behave the same in both apps.

import { askOf, offerOf, MOST_ASKS, type Ask, type Offer } from './projects.ts'
import { withoutSilence } from './silence.ts'

export type Segment =
  | { kind: 'md'; text: string }
  | { kind: 'media'; path: string }
  | { kind: 'preview'; file: string }
  /** The chats it asks for, side by side. */
  | { kind: 'chats'; asks: Ask[] }
  | { kind: 'project'; offer: Offer }
  /** Something only a plugin's half of Hermes's own app can draw, and nothing here says what it is. */
  | { kind: 'card' }

/** What such cards say in words, by the line each is written as. */
export type CardWords = ReadonlyMap<string, string>

// Extensions that can end an unquoted path, which lets a path contain spaces.
const EXTS = [
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp',
  'tiff',
  'svg',
  'avif',
  'mp4',
  'mov',
  'avi',
  'mkv',
  'webm',
  '3gp',
  'm4v',
  'mp3',
  'm2a',
  'wav',
  'ogg',
  'opus',
  'm4a',
  'aac',
  'flac',
  'pdf',
  'docx',
  'doc',
  'odt',
  'rtf',
  'txt',
  'md',
  'epub',
  'xlsx',
  'xls',
  'ods',
  'csv',
  'tsv',
  'json',
  'xml',
  'yaml',
  'yml',
  'kmz',
  'kml',
  'geojson',
  'gpx',
  'pptx',
  'ppt',
  'odp',
  'key',
  'zip',
  'tar',
  'gz',
  'tgz',
  'bz2',
  'xz',
  '7z',
  'rar',
  'apk',
  'ipa',
  'html',
  'htm',
  'py',
  'js',
  'ts',
].sort((a, b) => b.length - a.length)

const PATH = `(?:~/|/|[A-Za-z]:[/\\\\])\\S+?(?:[^\\S\\n]+\\S+?)*?\\.(?:${EXTS.join('|')})(?=[\\s\`"'*_,;:)\\]}]|MEDIA:|$)`
const VALUE = `\`[^\`\\n]+\`|"[^"\\n]+"|'[^'\\n]+'|${PATH}|\\S+`
const MEDIA_TAG = new RegExp(`[\`"']?MEDIA:\\s*(${VALUE})[\`"']?`, 'g')
/** Where a delivered file can be: an absolute path, a home path, a drive, or a web link. */
const LOCATION = /^(?:\/[^/\s]|~\/|[A-Za-z]:[/\\]|https?:\/\/)/
/** A directive, wherever a word can start (`std::vector` is never one); cut short at the very end, as much of it as there is. */
const DIRECTIVE = /(?<=^|\s)::([a-z][a-z0-9-]{0,63})\{([^{}\n]{0,5000})(\}|$)/g
/** One just being written, down to its first colons. */
const HALF_WRITTEN = /(?<=^|\s)::(?:[a-z][a-z0-9-]{0,63}(?:\{[^{}\n]*)?)?$/
/** What one is given, by name: `::selection{color: red}` is only words. */
const GIVEN = /^\s*[a-z][\w-]*=/i
// (A value ends at the quote before the next name or the end: one inside it, for inches say, is part of it.)
const ATTR = /([a-z][\w-]{0,63})=(?:"(.*?)"|'(.*?)')(?=[\s,]+[a-z][\w-]{0,63}=|[\s,]*$)/gi
// A diagram is a picture in a reply. Find and the line on Home leave its source out.
export const DIAGRAM = /^[^\S\n]*(`{3,}|~{3,})[^\S\n]*mermaid\b[^\n]*\n[\s\S]*?(?:^[^\S\n]*\1[^\S\n]*$|(?![\s\S]))/gim

const FENCE = /^\s{0,3}(`{3,}|~{3,})/

function fenceAfter(line: string, fence: string | null) {
  const mark = FENCE.exec(line)?.[1]
  if (!fence) return mark ?? null
  return mark && mark[0] === fence[0] && mark.length >= fence.length && line.trim() === mark ? null : fence
}

/** Leave out fenced blocks, including one still being written or cut short in a preview. */
export function withoutCode(text: string) {
  let fence: string | null = null
  return text.split('\n').filter((line) => {
    const inside = !!fence
    fence = fenceAfter(line, fence)
    return !inside && !fence
  }).join('\n')
}
/** At the end of a line or alone on one: written for Murmur, never shown or said. */
const HANGUP = /[^\S\n]*::hangup(?:\{\})?[^\S\n]*$/gm

/** On a call, the agent ends its goodbye with `::hangup` (talk.ts): the call ends once it's said. */
export const hangsUp = (text: string) => text.search(HANGUP) >= 0

/** The reply without its `::hangup`. Still being written, a `::hang` just arriving doesn't flash. */
export function withoutHangup(text: string, streaming = false) {
  if (!text.includes('::')) return text
  const out = text.replace(HANGUP, '')
  return (streaming ? out.replace(/(^|[^\S\n])::h?a?n?g?u?p?$/, '') : out).replace(/\n+$/, '')
}

/** The reply without what's in it for Murmur alone: that the agent is hanging up, or has nothing to say (silence.ts). */
export const withoutCues = (text: string, streaming = false) => withoutSilence(withoutHangup(text, streaming), streaming)

/** The reply without its directives: what's drawn has no words of its own, except a card's in `cards`. */
export const withoutDirectives = (text: string, cards?: CardWords) =>
  text.replace(DIRECTIVE, (all, _, body: string) => cards?.get(all) ?? (GIVEN.test(body) ? ' ' : all))

/** A path as written, without its quotes or the punctuation after it. */
export function unquote(value: string) {
  const t = value.trim()
  const q = t[0]
  if (q && q === t.at(-1) && t.length > 1 && ['"', "'", '`'].includes(q)) return t.slice(1, -1)
  // The bare fallback keeps whatever followed the path; peel sentence punctuation.
  return t.replace(/[.,;:!?)\]}*_]+$/, '')
}

function attrs(raw = '') {
  const out: Record<string, string> = {}
  for (const m of raw.matchAll(ATTR)) out[m[1].toLowerCase()] = m[2] ?? m[3] ?? ''
  return out
}

type Directive = { at: number; written: string; name: string; body: string }

/** The directives in a line, in order: not one that's shown as code, nor any in a table's row, which it would break up. */
function directivesIn(line: string): Directive[] {
  if (!line.includes('::') || line.trimStart().startsWith('|')) return []
  const words = line.replace(CODE, (code) => '`'.repeat(code.length))
  return [...words.matchAll(DIRECTIVE)].flatMap(({ index: at, 0: { length }, 1: name, 3: end }) => {
    const written = line.slice(at, at + length)
    const body = written.slice(name.length + 3, -1)
    return end && GIVEN.test(body) ? [{ at, written, name, body }] : []
  })
}

/** Whether something written is one directive, and nothing else. */
export const isDirective = (written: string) => directivesIn(written).some((d) => d.written === written.trim())

/** Nothing but the marks around what a line had drawn. */
const MARKS = /^[\s:,.;\-–—*_>]*$/

/**
 * Split a reply into prose and blocks. While `streaming`, a half-written tag
 * on the last line stays hidden instead of flashing as text (or as a broken
 * file whose path is still arriving). A plugin's card, which only Hermes's own
 * app can draw, is its words where `cards` has them.
 */
export function splitMessage(text: string, streaming = false, cards?: CardWords): Segment[] {
  text = withoutCues(text, streaming)
  if (!text.includes('MEDIA:') && !text.includes('::')) return [{ kind: 'md', text }]
  const out: Segment[] = []
  let prose: string[] = []
  const flush = () => {
    const md = prose.join('\n')
    if (md.trim()) out.push({ kind: 'md', text: md })
    prose = []
  }
  const lines = text.split('\n')
  let fence: string | null = null
  let asked = 0

  /** What a directive asks for, in its place. */
  const draw = ({ name, body, written }: Directive) => {
    flush()
    const given = attrs(body)
    if (name === 'preview' && given.file) {
      out.push(/\.(?:html?|xhtml)$/i.test(given.file) ? { kind: 'preview', file: given.file } : { kind: 'media', path: given.file })
      return
    }
    const ask = name === 'chat' ? askOf(given) : undefined
    if (ask) {
      const together = out.at(-1)
      if (++asked > MOST_ASKS) return
      if (together?.kind === 'chats') together.asks.push(ask)
      else out.push({ kind: 'chats', asks: [ask] })
      return
    }
    const offer = name === 'project' ? offerOf(given) : undefined
    if (offer) {
      out.push({ kind: 'project', offer })
      return
    }
    const said = cards?.get(written)
    out.push(said ? { kind: 'md', text: said } : { kind: 'card' })
  }

  /** Words, and the files delivered among them. */
  const say = (line: string, unfinished: boolean) => {
    if (!line.includes('MEDIA:')) {
      prose.push(line)
      return
    }
    if (unfinished) {
      // Show the words before the tag; hold the tag until its line is done.
      const before = line.slice(0, line.indexOf('MEDIA:')).replace(/[`"']$/, '')
      if (before.trim()) prose.push(before)
      return
    }
    const paths: string[] = []
    const rest = line.replace(MEDIA_TAG, (tag: string, value: string) => {
      const path = unquote(value)
      // Only a real file or link is a delivery. Prose *about* the tag
      // ("I used the `MEDIA:path` tag") stays words.
      if (!LOCATION.test(path)) return tag
      paths.push(path)
      return ''
    })
    const words = rest
      .replace(/([^\s]) {2,}/g, '$1 ')
      .replace(/ +([.,;!?])/g, '$1')
      .replace(/\s+$/, '')
    if (!MARKS.test(words)) prose.push(words)
    if (paths.length) {
      flush()
      for (const path of paths) out.push({ kind: 'media', path })
    }
  }

  lines.forEach((line, i) => {
    const inside = !!fence
    fence = fenceAfter(line, fence)
    if (inside || fence) {
      prose.push(line)
      return
    }
    const unfinished = streaming && i === lines.length - 1
    let from = 0
    for (const directive of directivesIn(line)) {
      const before = line.slice(from, directive.at)
      if (!MARKS.test(before)) say(before, false)
      draw(directive)
      from = directive.at + directive.written.length
    }
    let rest = from ? line.slice(from).trim() : line
    if (unfinished) rest = rest.replace(HALF_WRITTEN, '')
    if (rest === line || !MARKS.test(rest)) say(rest, unfinished)
  })
  flush()
  return out.length ? out : [{ kind: 'md', text: '' }]
}

/** Whether a reply has anything in it to see: not one that's only a marker, say, or a tag still being written. */
export const shows = (text: string, streaming = false) =>
  splitMessage(text, streaming).some((s) => s.kind !== 'md' || !!s.text.trim())

/** Whether a reply has a plugin's card in it, which only Hermes's own app can draw. */
export const hasCard = (text: string) => text.includes('::') && splitMessage(text).some((s) => s.kind === 'card')

/** The reply as words only (for Copy): tags and widgets removed. */
export function proseOf(text: string, cards?: CardWords) {
  return splitMessage(text, false, cards)
    .flatMap((s) => (s.kind === 'md' ? [s.text.trim()] : []))
    .join('\n\n')
}

/** The chats a reply asks for. */
export const asksIn = (text: string) => splitMessage(text).flatMap((s) => (s.kind === 'chats' ? s.asks : []))

/** Every file a reply delivers. */
export function mediaPathsOf(text: string) {
  return splitMessage(text).flatMap((s) => (s.kind === 'media' ? [s.path] : s.kind === 'preview' ? [s.file] : []))
}

/** A table's rule under its heads: "|---|:--:|", or "--- | ---". */
const TABLE_RULE = /^[^\S\n]*\|?[^\S\n]*:?-+:?[^\S\n]*(?:\|[^\S\n]*:?-+:?[^\S\n]*)*\|?[^\S\n]*$/
/** A bar that parts two cells: one written "\|" is a cell's own. */
const BAR = /(?<!\\)\|/

/** A table row's cells, without the bars around and between them. */
const cellsOf = (row: string) =>
  row
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(BAR)
    .map((cell) => cell.trim().replace(/\\\|/g, '|'))

/**
 * Whether `lines[at]` is the rule of a table: bars and dashes alone, under a
 * line of as many heads. That pair is what makes a table of the lines around
 * it; a bar anywhere else is only a bar ("a || b", "ls | grep foo").
 */
export function isTableRule(lines: readonly string[], at: number) {
  const rule = lines[at]
  if (at < 1 || rule === undefined || !rule.includes('-') || !rule.includes('|') || !TABLE_RULE.test(rule)) return false
  const heads = lines[at - 1]
  return heads.includes('|') && cellsOf(heads).length === cellsOf(rule).length
}

/** Each table as one line that reads cell by cell, a dot between cells: its rule and bars gone, every other line as it was. */
function tablesAsWords(markdown: string) {
  if (!markdown.includes('|')) return markdown
  const lines = markdown.split('\n')
  const out: string[] = []
  for (let at = 0; at < lines.length; at++) {
    if (!isTableRule(lines, at + 1)) {
      out.push(lines[at])
      continue
    }
    // Its heads, then (past the rule) its rows: every line with a bar, as far as the first without.
    const rows = [lines[at]]
    for (at += 2; at < lines.length && lines[at].includes('|'); at++) rows.push(lines[at])
    at--
    const cells = rows.flatMap(cellsOf).filter(Boolean)
    // A dot on either side too, between the table and the words around it.
    out.push(` · ${cells.join(' · ')} · `)
  }
  return out.join('\n')
}

/** A rule across the page ("---", "* * *"): a mark, with no words in it. */
const RULE = /^[^\S\n]*(?:(?:-[^\S\n]*){3,}|(?:\*[^\S\n]*){3,}|(?:_[^\S\n]*){3,})$/
const RULE_LINE = new RegExp(RULE.source, 'gm')
/** Whether a line is only such a rule. */
export const isRule = (line: string) => RULE.test(line)

/** The line under a heading written the old way ("Title" over "=====" or "-----"): the heading is the line above. */
const UNDERLINE = /^([^\S\n]*\S.*)\n[^\S\n]{0,3}(?:=+|-+)[^\S\n]*$/gm

/** Code written in a line of prose, between backticks, and not a backtick written as itself ("\`"). */
const CODE = /(?<![\\`])(`+)(?!`)([^\n]+?)(?<!`)\1(?!`)/g
/** A mark written as itself: Markdown takes a backslash before punctuation for the character alone. */
const ESCAPED = /\\([!-/:-@[-`{-~])/g
// Keep code and escaped marks out of the Markdown below. Set a literal marker
// aside in the same pass, so even one in the original text comes back as itself.
const LITERAL = new RegExp(`${CODE.source}|${ESCAPED.source}|\\ue000`, 'g')

/** A table's rule in a fragment, as far as it shows: a cell of dashes beside a bar. */
const RULE_CELL = /(?<=\|)[^\S\n]*:?-{3,}:?[^\S\n]*(?=\||$)|^[^\S\n]*:?-{3,}:?[^\S\n]*(?=\|)/gm

/**
 * A fragment's bars as the dots between cells. A fragment can begin or end
 * inside a table, with no rule left to know the table by, so there every bar
 * parts two cells and what shows of a rule goes.
 */
const barsAsDots = (fragment: string) => fragment.replace(RULE_CELL, '').replace(/\s*(?:\|\s*)+/g, ' · ')

/**
 * Markdown as one plain line, for a preview: its marks go, its words stay.
 * Words keep their own underscores, hashes, bars and dashes (`__init__`,
 * `snake_case`, `#3`, "a || b", "2019---2021"), and a mark written as itself
 * ("\*") is a word's too; only a real table reads cell by cell ("Email ·
 * Done"). `fragment`: this is a piece cut out of some Markdown (a search's
 * snippet), where a table can't be told by its rule: every bar reads as the
 * dot between two cells.
 */
export function plainLine(markdown: string, { fragment = false } = {}) {
  const literals: string[] = []
  const words = withoutDirectives(withoutCode(withoutHangup(markdown)))
    .replace(LITERAL, (all, _ticks, code, mark) => {
      // Even in code, a table's "\\|" stands for a bar.
      const literal = code ? code.replace(/\\\|/g, '|').replace(/\s+/g, ' ') : mark ?? all
      return `\ue000${literals.push(literal) - 1}\ue000`
    })
    // A backslash that ends a line only breaks it there.
    .replace(/\\$/gm, '')
    .replace(UNDERLINE, '$1')
    .replace(RULE_LINE, '')
    // Links and pictures: their words. (An address can hold brackets of its own, as an encyclopedia's do.)
    .replace(/!?\[([^\]\n]*)\]\((?:[^()\s]|\([^()\s]*\))+\)/g, '$1')
    // Headings and quotes, where a line starts.
    .replace(/^[^\S\n]*(?:#{1,6}|>)[^\S\n]+/gm, '')
    // Bold, italic, struck and code: what they wrap. Two underscores around one word are a name's own (`__init__`).
    .replace(/\*\*|~~|`+/g, '')
    .replace(/(^|[^\w])(__?|\*)(?=\S)(.+?)(?<=\S)\2(?!\w|\.\w)/g, (all: string, before: string, mark: string, words: string) =>
      mark === '__' && /^\w+$/.test(words) ? all : before + words,
    )
  return (fragment ? barsAsDots(words) : tablesAsWords(words))
    .replace(/\s+/g, ' ')
    .replace(/^\s*·\s*|\s*·\s*$/g, '')
    .replace(/\ue000(\d+)\ue000/g, (_, i) => literals[i])
    .trim()
}
