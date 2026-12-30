// A project: chats with an agent that belong together and know the same
// things. Hermes keeps the project itself (its name, look, folder and agents)
// and which chats are in it. What everyone in it knows is a file of notes in
// its folder, which the agent edits like any other and Murmur shows as a list.
//
// Murmur tells each chat the notes, with a message there: the first, and again
// once they've changed. (Hermes would read a chat a file it knows by name, but
// drops all of one it finds suspicious, and "check in on Friday" is enough.)
// Each telling ends by saying how far it went, so what a chat has been told is
// in the chat itself, the same on every device.
//
// In a reply, the agent speaks to Murmur a line at a time (shared/message.ts):
//
//   ::project{name="Kitchen" icon="home" know="Budget is $18,000 | Done by May"}
//   ::chat{title="Compare ovens" brief="…"}

import { CARD_NOTE, END, MARK, MARKS, NOTE, noteOf, withoutNotes } from './routines.ts'

/** The first Hermes that keeps a chat in its project, and says which agents are in one. */
export const PROJECTS_SINCE = '1.0.8'

export const NOTES_FILE = 'PROJECT-NOTES.md'
/** What Murmur keeps about the project, beside the notes: the chat it opens on. */
export const PLACE_FILE = '.murmur.json'

export const PROJECT_ICONS = [
  'home', 'food', 'garden', 'travel', 'work', 'money', 'study', 'health', 'family', 'shop', 'write', 'photos', 'computer', 'website', 'idea',
] as const
export type ProjectIcon = (typeof PROJECT_ICONS)[number]
export const iconNamed = (name: unknown): ProjectIcon =>
  PROJECT_ICONS.find((i) => i === name) ?? 'idea'

// ── What a project knows ────────────────────────────────────────────────────

export type Notes = { know: string[]; how: string[] }
export type NoteKind = keyof Notes

const TITLES: Record<NoteKind, string> = { know: 'What we know', how: 'How to work on this' }
const BULLET = /^\s*[-*+]\s+(.*\S)\s*$/
/** (One further in is part of what's under it.) */
const HEADING = /^#{1,2}\s+(.*\S)\s*$/

/** One line, as a note is kept. */
const noteLine = (text: string) => text.replace(/\s+/g, ' ').trim()

const bullets = (text: string) => text.split('\n').flatMap((line) => BULLET.exec(line)?.[1] ?? [])

/** The notes in a project's file: its bullets, under the heading each is kept under. */
export function readNotes(file: string): Notes {
  const notes: Notes = { know: [], how: [] }
  let into: NoteKind | undefined
  for (const line of file.split('\n')) {
    const heading = HEADING.exec(line)?.[1]
    if (heading) into = (Object.keys(TITLES) as NoteKind[]).find((k) => TITLES[k].toLowerCase() === heading.toLowerCase())
    else if (into) notes[into].push(...bullets(line))
  }
  return notes
}

const section = (kind: NoteKind, notes: string[]) => [`## ${TITLES[kind]}`, ...notes.map((n) => `- ${noteLine(n)}`), '']

/** A new project's file. */
export const newNotes = (name: string, know: string[] = []) => [`# ${name}`, '', ...section('know', know), ...section('how', [])].join('\n')

export const renamed = (file: string, was: string, name: string) =>
  file.split('\n').map((line) => (line === `# ${was}` ? `# ${name}` : line)).join('\n')

/** The file with one note changed (`was` and `now`), added (`now`) or taken out (`was`); the rest stays word for word. */
export function changeNote(file: string, kind: NoteKind, { was, now }: { was?: string; now?: string }) {
  const lines = file.split('\n')
  const start = lines.findIndex((line) => HEADING.exec(line)?.[1].toLowerCase() === TITLES[kind].toLowerCase())
  if (start < 0) return now === undefined ? file : [file.trimEnd(), '', ...section(kind, [now])].join('\n')
  const next = lines.findIndex((line, i) => i > start && HEADING.test(line))
  const end = next < 0 ? lines.length : next
  const theirs = lines.flatMap((line, i) => (i > start && i < end && BULLET.test(line) ? [i] : []))
  const line = now === undefined ? [] : [`- ${noteLine(now)}`]
  if (was === undefined) lines.splice((theirs.at(-1) ?? start) + 1, 0, ...line)
  else {
    const at = theirs.find((i) => BULLET.exec(lines[i])?.[1] === was)
    if (at !== undefined) lines.splice(at, 1, ...line)
    // (Changed or forgotten by someone else meanwhile: what's written now is kept all the same.)
    else lines.splice((theirs.at(-1) ?? start) + 1, 0, ...line)
  }
  return lines.join('\n')
}

/** A file changed in a diff, and how. */
const CHANGED = /^\*\*\* (?:Update|Add) File: (.*\S)\s*\n([\s\S]*?)(?=^\*\*\* |(?![\s\S]))/gm

/**
 * What a step of the agent's added to a project's notes: none if it only
 * changed or removed some; undefined if it's not about them. (It names the file
 * in full, or from the folder it works in, and says a change either as the
 * words before and after or as a diff.)
 */
export function notedBy(tool: string, args: unknown): { path: string; added: string[] } | undefined {
  if (tool !== 'patch' && tool !== 'write_file') return
  const said = typeof args === 'string' ? parsed(args) : (args as Record<string, unknown> | null | undefined)
  const isNotes = (path: unknown): path is string => typeof path === 'string' && path.split('/').at(-1) === NOTES_FILE
  const [, named, diff = ''] = [...String(said?.patch ?? '').matchAll(CHANGED)].find(([, path]) => isNotes(path)) ?? []
  const path = named ?? said?.path
  if (!isNotes(path)) return
  const lines = (sign: string) => diff.split('\n').flatMap((l) => (l.startsWith(sign) ? l.slice(1) : [])).join('\n')
  const [was, now] = named ? [lines('-'), lines('+')] : [String(said?.old_string ?? ''), String(said?.new_string ?? '')]
  const before = new Set(bullets(was))
  return { path, added: tool === 'patch' ? bullets(now).filter((b) => !before.has(b)) : [] }
}

function parsed(text: string): Record<string, unknown> | undefined {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// ── What the agent asks for ─────────────────────────────────────────────────

/** A chat the agent wants started: what it's called, everything it's told, and whose it is, if not its own. */
export type Ask = { title: string; brief: string; agent?: string }
export const MOST_ASKS = 3

export function askOf(attrs: Record<string, string>): Ask | undefined {
  const title = noteLine(attrs.title ?? '').slice(0, 80)
  const brief = (attrs.brief ?? '').trim()
  const agent = attrs.agent?.trim().toLowerCase()
  return title && brief ? { title, brief, ...(agent && { agent }) } : undefined
}

/** Whose chat it is: who the ask names, if they're in the project, or whoever asks. */
export const takerOf = (ask: Ask, mates: string[], asker: string) => mates.find((m) => m === ask.agent) ?? asker

/** What the agent would make a project of, and what it would start out knowing. */
export type Offer = { name: string; icon: ProjectIcon; know: string[] }

export function offerOf(attrs: Record<string, string>): Offer | undefined {
  const name = noteLine(attrs.name ?? '').slice(0, 60)
  if (!name) return
  return { name, icon: iconNamed(attrs.icon), know: (attrs.know ?? '').split('|').map(noteLine).filter(Boolean).slice(0, 6) }
}

// ── What goes along with a message ──────────────────────────────────────────
// Under the mark that keeps it out of what's shown (shared/routines.ts).

const OFFER =
  `If this chat turns out to be about something that will take weeks or many chats (redoing a room, planning a trip, starting a business), offer once to make it a project: end that reply with a line like ::project{name="Kitchen" icon="home" know="Budget is $18,000 | Done by May"}. know is the few lasting facts they've told you, in plain words without quotes or curly brackets. icon is one of ${PROJECT_ICONS.join(', ')}. Murmur shows it as an offer they can take or leave, so don't describe it. If they say yes in words, or ask for a project themselves, end your reply with that line again: taking the offer is what makes one. Don't offer for a quick question or a one-off task.`

/** Told once in a chat; `offeredIn` says whether it has been. */
export const offerNote = OFFER
export const offeredIn = (raw: string) => raw.includes(MARK) && raw.includes(OFFER)

/** Someone in a project, by their profile's name, which is what the agent calls them by when it gives them work. */
export type Mate = { id: string; name: string; role: string }
type Place = { name: string; about?: string; folder: string; mates: Mate[] }

/** What the agent needs to know to use the notes, keep them, and start chats. */
const guide = ({ folder, mates }: Place) => [
  ...keeping(folder),
  `When the person asks for separate pieces of work that each take a while, you can give each a chat of its own. End your reply with one line for each, at most ${MOST_ASKS}, like this:`,
  '    ::chat{title="Compare ovens" brief="Compare built-in ovens under $900 that fit a 60 cm gap."}',
  'That line is all it takes: there is nothing to look up or set up first. Each one starts at once, knows these notes, and works by itself. The brief is all it gets besides them, in plain words on one line, without quotes or curly brackets. Say what you’ve set going, and don’t do that work here as well.',
  ...(mates.length > 1
    ? [
        `A piece is yours unless its line names someone else in this project, like agent="${mates.at(-1)!.id}". Give it to whoever suits it best:`,
        ...mates.map(({ id, name, role }) => `    agent="${id}" is ${noteLine(role ? `${name}: ${role}` : name).slice(0, 200)}`),
      ]
    : []),
]

const keeping = (folder: string) => [
  `These notes are the file ${folder}/${NOTES_FILE}, and every chat in this project is told them. When the person tells you something about the project that will matter in a later chat (a decision, a limit, a date, a size, a name), add it to that file at the end of “${TITLES.know}” with the patch tool, as one short bullet of its own. How they like the work done goes under “${TITLES.how}”. Change a bullet that is no longer true instead of adding another. Leave out passing details and anything private like a password. The person sees each note as you make it, so don’t mention it.`,
  `Save files you make for the project in ${folder}, and hand each one over in your reply with a MEDIA: line.`,
]

/** A long file is still only notes: past this, the rest is there to be read. */
const MOST_NOTES = 20_000

const NOW = 'Its notes as they are now, in place of any you read before:'
/** What Murmur says itself when it tells an agent something. */
const ours = () =>
  [NOTE, CARD_NOTE, OFFER, ...guide({ name: '', folder: '', mates: [] }), NOW, ...Object.values(TITLES).map((title) => `## ${title}`)].join(' ')
/** More words in a row than anyone would happen to share with it. */
const IN_A_ROW = 6

/** Whether what search found (">>>word<<<" in the words around it) is what Murmur told the agent, not something said in the chat. */
export function toldNotSaid(snippet: string) {
  const words = snippet.replace(/>>>|<<</g, '')
  const at = snippet.indexOf('>>>')
  // Inside a note: the nearest mark before it opens one, or, cut off before that, the nearest after it closes one.
  const marks = [...words.matchAll(MARKS)]
  const before = marks.findLast((m) => m.index <= at)
  if (before) return before[0] === MARK || at < before.index + END.length
  const after = marks.find((m) => m.index > at)
  if (after) return after[0] === END
  const [some, told] = [words.replaceAll('...', '').trim().split(/\s+/), ours()]
  return some.some((_, i) => i + IN_A_ROW <= some.length && told.includes(some.slice(i, i + IN_A_ROW).join(' ')))
}

/** The project a chat is in, and its notes. */
const notesOf = ({ name, about, folder }: Pick<Place, 'name' | 'about' | 'folder'>, file: string | undefined) => [
  `This chat is part of the project “${name}”${about ? ` (${about})` : ''}. ${file === undefined
    ? `Read its notes first: ${folder}/${NOTES_FILE}`
    : NOW}`,
  ...(file === undefined ? [] : ['', file.trim().slice(0, MOST_NOTES), '']),
]

/**
 * How much of a project a chat has been told: which one, the notes as of when, what
 * its other chats came to until when, and with whom in it (by Hermes's clock and names).
 */
export type Told = { project: string; notes: number; chats?: number; mates?: string }
export const matesKey = (ids: string[]) => ids.toSorted().join()

const upTo = ({ project, notes, chats, mates }: Told) => `(Told of ${project} up to ${Math.ceil(notes)} ${chats === undefined ? '-' : Math.ceil(chats)} ${mates})`
const UP_TO = /^\(Told of (\S+) up to (\d+) (\d+|-) (\S+)\)$/gm

/** What a message told its chat of its project, as stored: the last of it, where it's several. */
export function toldBy(raw: string): Told | undefined {
  const told = raw.includes(MARK) && [...raw.matchAll(UP_TO)].at(-1)
  return told ? { project: told[1], notes: Number(told[2]), chats: told[3] === '-' ? undefined : Number(told[3]), mates: told[4] } : undefined
}

export type Elsewhere = { title: string; text: string }

/** What a chat in a project has missed: the notes, how to use them, if it hasn't been told, and what other chats came to. */
export function projectNews(place: Place, { notes, how, elsewhere, told }: { notes?: string; how: boolean; elsewhere: Elsewhere[]; told: Told }) {
  const texts = [
    ...(notes === undefined ? [] : [[...notesOf(place, notes), ...(how ? guide(place) : [])].join('\n').trimEnd()]),
    ...elsewhere.map(({ title, text }) => `The chat “${title}” in this project has got to:\n${text}`),
  ]
  return texts.length ? [...texts, upTo(told)] : []
}

const STARTED = /^Started from chat ([^\s/]+)\/(\S+)\.$/m

/** The chat an ask came from, and whose it is. */
type From = { agent: string; chat: string }

/** The first message of a chat the agent started: its brief, and what the agent there needs to know. */
export const firstMessage = ({ brief }: Ask, place: { project: string; name: string; folder: string; mates: string[] }, notes: string | undefined, from: From, own: boolean) =>
  [
    brief,
    '',
    noteOf([
      `Started from chat ${from.agent}/${from.chat}.`,
      `${own ? 'You asked for this chat yourself, from another one' : 'Another agent asked you for this, from their chat'}. The person may not be around, so get as far as you can without asking, and end with what you found or did in a sentence or two, then the details. Don’t start further chats from here.`,
      '',
      ...notesOf(place, notes),
      ...keeping(place.folder),
      '',
      upTo({ project: place.project, notes: 0, mates: matesKey(place.mates) }),
    ]),
  ].join('\n')

/** The chat that started this one, from its first message as stored. */
export function startedFrom(raw: string): From | undefined {
  const from = raw.includes(MARK) && STARTED.exec(raw)
  return from ? { agent: from[1], chat: from[2] } : undefined
}

/**
 * A message for Hermes: all of it, and what of that you wrote, which alone can ask for a routine without a card
 * (shared/chat-wire.ts). In the one an agent started a chat with, that's nothing: its words are the agent's.
 */
export const toSend = (message: string) => ({ text: message, words: startedFrom(message) ? undefined : withoutNotes(message) })

/** Asked of the agent, unseen, when a chat that's under way becomes part of a project. */
export const joined = (place: Place, notes: string) =>
  [
    ...notesOf(place, notes),
    ...guide(place),
    '',
    'Look back over this chat and add what will matter later to the notes. Then say, in one short sentence, that you have, or that there was nothing to add.',
  ].join('\n')

// ── Groups ──────────────────────────────────────────────────────────────────

/** A group started in a project says so in its id, which Murmur chooses. */
export const roomPrefix = (project: string) => `${project.replace(/[^A-Za-z0-9-]/g, '-')}--`
export const inRoom = (room: string, project: string) => room.startsWith(roomPrefix(project))
/** Another chat with a project's group stays the project's. */
export const samePlace = (room: string) => /^.+--/.exec(room)?.[0]

/** What a group in a project is told: which it is, its notes, and where they're kept. */
export function roomContext({ name, about, folder }: Pick<Place, 'name' | 'about' | 'folder'>, notes: Notes) {
  const lines = [...notes.know, ...notes.how].map((n) => `- ${n}`)
  while (new TextEncoder().encode(lines.join('\n')).length > 3500) lines.shift()
  return {
    purpose: `The project “${name}”${about ? ` (${about})` : ''}. Its notes are ${folder}/${NOTES_FILE}: add lasting facts at the end of what we know there, as short bullets, and save files for it in ${folder}.`.slice(0, 500),
    notes: lines.join('\n'),
  }
}
