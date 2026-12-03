// How what an agent made is laid out: by the month it was made, counted in
// words, and a text file's first lines as a sheet of paper shows them.

import { parseCsv } from '@/features/media/blocks'
import type { Thing } from '@/state/made'

type Month = { key: string; name: string; things: Thing[] }

/** "December", or "December 2025" once it's not this year. */
export function byMonth(things: readonly Thing[], now = new Date()): Month[] {
  const months: Month[] = []
  for (const thing of things) {
    const date = new Date(thing.at)
    const key = `${date.getFullYear()}-${date.getMonth()}`
    if (months.at(-1)?.key !== key) {
      const name = date.toLocaleDateString(undefined, {
        month: 'long',
        year: date.getFullYear() === now.getFullYear() ? undefined : 'numeric',
      })
      months.push({ key, name, things: [] })
    }
    months.at(-1)!.things.push(thing)
  }
  return months
}

const WORDS: Record<Thing['face'], [string, string]> = {
  picture: ['picture', 'pictures'],
  video: ['video', 'videos'],
  audio: ['recording', 'recordings'],
  page: ['page', 'pages'],
  paper: ['file', 'files'],
}

/** "12 pictures, 3 pages and 5 files". */
export function tally(things: readonly Thing[]) {
  const counts = new Map<Thing['face'], number>()
  for (const t of things) counts.set(t.face, (counts.get(t.face) ?? 0) + 1)
  const parts = (Object.keys(WORDS) as Thing['face'][])
    .filter((face) => counts.get(face))
    .map((face) => {
      const n = counts.get(face)!
      return `${n} ${WORDS[face][n === 1 ? 0 : 1]}`
    })
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}` : (parts[0] ?? '')
}

export type Line = { text: string; strong?: boolean }
export type Sketch = { table: string[][] } | { lines: Line[]; mono?: boolean }

const MARKDOWN = new Set(['md', 'markdown', 'mdx'])
const PROSE = new Set(['', 'txt', 'text', 'rtf', 'log'])

/** The start of a text file, as a page of it would show: a table's rows, a document's lines with their headings. */
export function sketchOf(text: string, ext: string): Sketch | undefined {
  if (ext === 'csv' || ext === 'tsv') {
    const rows = parseCsv(text.slice(0, 4000), ext === 'tsv' ? '\t' : ',').slice(0, 16)
    return rows.length ? { table: rows } : undefined
  }
  const md = MARKDOWN.has(ext)
  const lines: Line[] = text
    .slice(0, 3000)
    .split('\n')
    .slice(0, 40)
    .map((raw) => {
      if (!md) return { text: raw.replace(/\t/g, '  ') }
      const strong = /^#{1,6}\s/.test(raw)
      const words = raw
        .replace(/^#{1,6}\s+/, '')
        .replace(/^(\s*)[-*+]\s+/, '$1• ')
        .replace(/^\s*>\s?/, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/\*\*|__|`/g, '')
      return { text: words, strong }
    })
  // Blank lines at the top aren't where the page starts.
  while (lines.length && !lines[0].text.trim()) lines.shift()
  if (!lines.length) return
  return { lines, mono: !md && !PROSE.has(ext) }
}
