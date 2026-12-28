// How to read a change an agent wants to make to a file Hermes guards: one
// that steers SSH or the terminal, or that an agent goes by. Since 1.1.2
// Hermes sends the change along with the question ("patch (replace)
// /opt/data/SOUL.md", and a diff), so the card can show it. Before that it
// only says which file: "<write to SOUL.md>".

import { fewInWords } from './words.ts'

export type WriteApproval = {
  /** What the files are for. A yes that lasts is for every file of the kind. */
  kind: 'ssh' | 'shell' | 'instructions'
  files: FileChange[]
  /** Not all of the change is in it: Hermes cut it short, or couldn't set it against what the file says now. */
  cut?: true
}

export type FileChange = {
  /** Where it is ("~/.ssh/config", "/opt/data/garden/SOUL.md"), or where several are, when Hermes doesn't say what changes in each. */
  path: string
  /** What becomes of the file itself, when that's more than what it says. */
  how?: 'new' | 'gone' | 'moved'
  to?: string
  /** What changes in it, in order. Empty when Hermes doesn't say. */
  lines: Lines[]
}

/** Lines next to each other that go, come, or stay as they are. */
export type Lines = { is: 'goes' | 'comes' | 'stays'; text: string }

type Asked = { command?: string; description?: string; patternKeys?: readonly string[]; fileDiff?: unknown }

const WORDS = { ssh: 'edit SSH settings', shell: 'edit terminal settings', instructions: 'edit agent instructions' }

// By the key Hermes asks with, or by its words: a gateway Hermes sends no keys.
const KINDS: Record<string, WriteApproval['kind']> = {
  ssh_config_write: 'ssh',
  shell_rc_write: 'shell',
  protected_instruction_file: 'instructions',
  'SSH client config': 'ssh',
  'shell startup': 'shell',
  'protected agent-instruction': 'instructions',
}
// "Write to SSH client config file(s): ~/.ssh/config. The SSH config can carry …"
const SAID = /^Write to (SSH client config|shell startup|protected agent-instruction)\b(?:[^:\n]*: (.+)\. [A-Z][^.]*\.$)?/s
const STAND_IN = /^<write to (.+)>$/s
// "write_file (new file) /opt/data/AGENTS.md", with what changes under it. A plain "patch" can be to several files.
const CHANGE = /^(write_file|patch)(?: \((new file|replace(?: all occurrences)?)\))? ([^\n]+)\n([\s\S]*)$/

/** The change to guarded files an approval is for. Undefined when it isn't about one. */
export function readWriteApproval({ command = '', description = '', patternKeys = [], fileDiff }: Asked): WriteApproval | undefined {
  const [, said, given] = SAID.exec(description) ?? []
  const kind = patternKeys.length ? patternKeys.map((key) => KINDS[key]).find(Boolean) : KINDS[said]
  if (!kind) return undefined
  const [, tool, how, first, body] = CHANGE.exec(command) ?? []
  if (!tool) {
    const [standIn, named] = STAND_IN.exec(command) ?? []
    const path = given ?? named
    // (Asked in words that are new here, there's more to it than can be told.)
    return { kind, files: path ? [{ path, lines: [] }] : [], ...(!standIn && { cut: true }) }
  }
  const sent = (fileDiff && typeof fileDiff === 'object' ? fileDiff : {}) as Record<string, unknown>
  const path = typeof sent.path === 'string' && sent.path ? sent.path : first
  const file = { path: asGiven(path, given), ...(how === 'new file' && { how: 'new' as const }) }
  if (typeof sent.diff !== 'string') {
    const text = textUnder(body)
    return { kind, files: [{ ...file, lines: text ? [{ is: 'comes', text }] : [] }], ...(text && { cut: true }) }
  }
  const diff = sent.diff.split('\n')
  return {
    kind,
    files: tool === 'patch' && !how ? patched(diff, path) : [{ ...file, lines: linesOf(diff) }],
    ...(sent.partial === true && { cut: true }),
  }
}

/** What it wants to do: "edit SSH settings". */
export const writeWords = ({ kind }: WriteApproval) => WORDS[kind]

/** What it asks, in a line for a notification: "Wants to edit SSH settings". */
export const writeAskLine = (asked: WriteApproval) => `Wants to ${writeWords(asked)}`

/** The files by name, in a few words however many there are: "~/.ssh/config", "SOUL.md and CLAUDE.md". */
export const writeNames = ({ files }: WriteApproval) =>
  fewInWords([...new Set(files.flatMap(({ path }) => path.split(', ').map((one) => placeOf(one).name)))])

/** A file's name, and the folder it's in. One at home or in a hidden folder is known by where it is: "~/.bashrc", ".hermes/config.yaml". */
export function placeOf(path: string): { name: string; folder: string } {
  const [, folder = '', name = path] = /^(.*?\/)?((?:\.[^/]+\/)*[^/]+)$/.exec(path) ?? []
  return folder === '~/' || path.includes(', ') ? { name: path, folder: '' } : { name, folder: folder.slice(0, -1) }
}

/** The file as the agent wrote it, home as "~", as long as that's where it is (a link can lead elsewhere). */
const asGiven = (real: string, given = '') => (given.startsWith('~/') && real.endsWith(given.slice(1)) ? given : real)

// ── What changes ────────────────────────────────────────────────────────────

/** Where some of a file is left out between two parts of a change. */
const GAP = '⋯'

// What's under a question that has no diff: "(no change)", or why there's none ("(the current file could not
// be read)") and then the new text. A long one says how long, and where it leaves out the middle.
const SIZE = /^[a-z ]+: \d+ bytes, sha256 [\da-f]{64}\n/
const WHY = /^\([^\n]*\)\n?/
const NOT_SHOWN = /^⚠ partial preview: [\d,]+ characters not shown, check the size and hash above$/m
const textUnder = (body: string) => body.replace(SIZE, '').replace(WHY, '').replace(NOT_SHOWN, GAP)

/** A diff's lines, put together where they go, come or stay as one. */
function linesOf(diff: string[]): Lines[] {
  const lines: Lines[] = []
  for (const line of diff) {
    // (Where a part of the file is says nothing to read, only that it's another part.)
    const part = line.startsWith('@@')
    if (!line || (part && !lines.length)) continue
    const is = line[0] === '-' ? 'goes' : line[0] === '+' ? 'comes' : 'stays'
    const text = part ? GAP : line.slice(1)
    const last = lines.at(-1)
    if (last?.is === is) last.text += `\n${text}`
    else lines.push({ is, text })
  }
  return lines
}

// Whose the lines under it are, in a patch: "*** Update File: SOUL.md", "*** Move File: a.md -> b.md".
const FILE = /^ \*\*\*\s*(Update|Add|Delete|Move)\s+File:\s*(.+?)(?:\s*->\s*(.+))?$/
const HOW = { Update: undefined, Add: 'new', Delete: 'gone', Move: 'moved' } as const

/** What a patch changes in each of its files: all of it together, when it isn't certain which lines are whose. */
function patched(diff: string[], path: string): FileChange[] {
  const paths = path.split(', ')
  const lines = diff.slice(1).flatMap((line) => (line === ' *** End of File' ? [] : line.startsWith(' @@') ? '@@' : line))
  // The file it means, of those Hermes says it's for: the nearest, as they're all given from the same place.
  const find = (given = '') => {
    const ending = `/${given.replace(/^(?:~|\.)\//, '')}`
    return paths.filter((one) => one === given || (!given.startsWith('/') && one.endsWith(ending))).sort((a, b) => a.length - b.length)[0]
  }
  const files: FileChange[] = []
  const left = new Set(paths)
  let from = 0
  const close = (end: number) => files.at(-1)?.lines.push(...linesOf(lines.slice(from, end)))
  lines.forEach((line, i) => {
    const [, does, given, to] = FILE.exec(line) ?? []
    const one = find(given)
    const other = does === 'Move' ? find(to) : undefined
    if (!one || (does === 'Move' && !other)) return
    close(i)
    from = i + 1
    const how = HOW[does as keyof typeof HOW]
    files.push({ path: asGiven(one, given), ...(how && { how }), ...(other && { to: asGiven(other, to) }), lines: [] })
    left.delete(one)
    if (other) left.delete(other)
  })
  close(lines.length)
  return left.size ? [{ path, lines: linesOf(lines) }] : files
}
