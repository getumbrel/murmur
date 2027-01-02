// A message Hermes writes in the person's name, as the thread and the
// last line on Home both read it. Hermes can save it again without its
// mark or join what the person wrote next onto it.

/** A saved message, as much of it as a wake needs. */
export type SavedRow = {
  id?: number
  role: string
  content?: string | null
  /** The message as shown, where Hermes shows it otherwise: without the summary it folded into it, say. */
  display_content?: string | null
  /** Hermes's flag on a message that holds its summary of the chat so far. */
  _compressed_summary?: boolean
  tool_name?: string | null
  /** How a reply ended. Nothing you send has one. */
  finish_reason?: string | null
  display_kind?: string | null
  display_metadata?: unknown
  /** The ids of messages of yours Hermes joined onto this one, as a list or as its JSON text. */
  absorbed_message_uids?: unknown
  timestamp?: number
}

// How Hermes opens the summary it hands the model (and how an older one did),
// and the line it puts between a message and a summary folded into it.
const OPENS = ['[CONTEXT COMPACTION — REFERENCE ONLY]', '[CONTEXT SUMMARY]:']
const FOLDED = '[END OF PRIOR CONTEXT — COMPACTION SUMMARY BELOW]'

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .map((part) => (typeof part === 'string' ? part : typeof part?.text === 'string' ? part.text : ''))
    .join('')
}

/**
 * Whether a saved message holds Hermes's summary of the chat so far: as a
 * message of its own, or folded into one of the chat's messages when one of
 * its own wouldn't fit the conversation's turns. (Hermes then shows that
 * message without it, as `display_content`.) Hermes flags every such message
 * as it saves it; one read back without the flag is known by its words.
 */
export function holdsSummary(row: { content?: unknown; _compressed_summary?: unknown }) {
  if (row._compressed_summary === true) return true
  const text = textOf(row.content).trimStart()
  const at = text.indexOf(FOLDED)
  const from = at >= 0 ? text.slice(at + FOLDED.length).trimStart() : text
  return OPENS.some((o) => from.startsWith(o))
}

/**
 * Whose message it is. The agent's last reply can be saved as yours: Hermes folds its summary of the chat into
 * it, and has it stand where your message was, for the model to read one of yours first (`carrier["role"]`,
 * agent/context_compressor.py). It still says how it ended, though, and nothing you send does.
 */
export const roleOf = <R extends { role?: string; finish_reason?: string | null }>(row: R): R['role'] =>
  row.role === 'user' && row.finish_reason ? 'assistant' : row.role

type Json = Record<string, unknown>

export type Marked = Pick<
  SavedRow,
  | 'role'
  | 'finish_reason'
  | 'display_kind'
  | 'display_metadata'
  | 'display_content'
  | 'content'
  | '_compressed_summary'
  | 'absorbed_message_uids'
>

/** What Hermes notes with a message it writes itself, and never with yours. */
const ITS_OWN = ['delegation_id', 'display_text', 'notification_category']

// How the messages Hermes writes in your name open. Hermes takes none of a message that opens so for
// your words when it summarizes a chat (`_SYNTHETIC_USER_ROW_PREFIXES`, agent/context_compressor.py),
// and knows the reply it picks up after a restart by its opening alone (tui_gateway/session_history.py).
const HELPERS_BACK = '[ASYNC DELEGATION '
const COMMAND_DONE = /^\[(IMPORTANT: )?Background process /
const PICKED_UP = '[System note: Your previous turn was interrupted mid-run'
// The same, to the end of the first line Hermes writes and into the next (agent/completion_notices/
// rendering.py), for a message with no marks at all: one of yours that merely opens the same way stays yours.
const HELPERS_HEAD =
  /^\[ASYNC DELEGATION (?:(?:BATCH )?COMPLETE — deleg_[\w-]+|TASK FAILED — deleg_[\w-]+, task \d+\/\d+)\]\n(?:A background (?:fan-out unit|subagent) you dispatched earlier|One subagent in a background fan-out you dispatched) /
const COMMAND_HEAD =
  /^\[IMPORTANT: Background process \S+ (?:[^\n]+ \(exit code [^)\n]*\)\.|matched watch pattern "[^\n]*"\.)\n(?:[^\n]*\n)?Command: /
/** Hermes's word that a command is still running: a note to the model, never shown (`hidden`). */
const STILL_RUNNING = /^\[Background process \S+ heartbeat #\d+ — still running after [^\n]+\n(?:[^\n]*\n)?Command: /

// What Hermes tells the model in the middle of a reply is saved as a message in your name too. Some of it
// Hermes hides as it gives the chat back: to go on, when the model's words were cut off or weren't an
// answer. Some it doesn't: that it's out of steps, what's wrong in the code it just changed, and its task
// list (session_rules/turns.py, agent/turn_stop_gates.py, agent/compaction/_scaffolding.py).
const OUT_OF_STEPS =
  "You've reached the maximum number of tool-calling iterations allowed. Please provide a final response summarizing what you've found and accomplished so far, without calling any more tools."
const ASIDE =
  /^(?:\[System: |Continue from the compressed conversation context above\. |\[System note: the language server reported problems in files you edited this turn, )/
/** The task list, read to the model again once the chat is summarized: up to its last line, or to the end of a message from before 1.0. */
const TASKS =
  /(?:\n\n)?^\[Your active task list was preserved across context compression\]$(?:[^]*?^\[End of preserved task list\]$|[^]*)/m

/** What a message says without the task list, which Hermes can put after a message of yours. */
export const withoutTasks = (text: string) => text.replace(TASKS, '')

/**
 * What Hermes answers as one when messages of yours and news for the agent waited for the same turn: each part under
 * its label (gateway/session_queue_batch.py, `_join`; on a dashboard, tui_gateway/session_auto_continue.py, with all
 * of yours under one).
 */
const LABEL = /^\[(User message|Internal notification, not user input)\]\n+/
const PARTS = /\n\n(?=\[(?:User message|Internal notification, not user input)\]\n)/
/** Your pictures, under it all. */
const PICTURES = /(?:\n@image:[^\n]+)*$/

/** Such a message, apart: the news, and what you wrote. */
function labelled(text: string) {
  if (!LABEL.test(text)) return undefined
  const pictures = PICTURES.exec(text)![0]
  const parts = text.slice(0, text.length - pictures.length).split(PARTS)
  const under = (label: string) => parts.flatMap((part) => (LABEL.exec(part)?.[1] === label ? [part.replace(LABEL, '')] : [])).join('\n\n')
  const [words, yours] = [under('Internal notification, not user input'), under('User message')]
  return words && yours ? { words, yours: yours + pictures, exact: true } : undefined
}

const isAside = (text: string) => ASIDE.test(text) || text.trim() === OUT_OF_STEPS || (!!text && !withoutTasks(text).trim())

/**
 * How Hermes marked a message, also where Hermes has since dropped the mark.
 * Summarizing a chat drops it two ways: a message it keeps can be saved
 * again bare, with no mark or notes, and a message it folds the summary into
 * is shown without the summary (`display_content`) and without its mark
 * (`_project_for_display`). Either way a wake would read as yours. A bare one
 * is Hermes's by how Hermes words it, a folded one by the notes it keeps. So
 * is a wake Hermes joined a message of yours with (`joined`): it keeps the
 * wake's words, but not its mark.
 */
export function kindOf(row: Marked): string | undefined {
  if (row.display_kind) return row.display_kind
  if (roleOf(row) !== 'user') return undefined
  const notes = record(row.display_metadata) ?? {}
  const bare = !Object.keys(notes).length
  const folded = typeof row.display_content === 'string' && holdsSummary(row)
  if (!bare && !folded && !joined(row)) return undefined
  const words = folded ? row.display_content : row.content
  const shown = typeof words === 'string' ? words.trimStart() : ''
  const news = labelled(shown)?.words
  const text = news ?? shown
  if (typeof notes.delegation_id === 'string' && notes.delegation_id) return 'async_delegation_complete'
  if (news || ITS_OWN.some((key) => notes[key] != null))
    return text.startsWith(HELPERS_BACK) ? 'async_delegation_complete' : COMMAND_DONE.test(text) ? 'process_complete' : 'internal_notification'
  if (bare && HELPERS_HEAD.test(text)) return 'async_delegation_complete'
  if (bare && COMMAND_HEAD.test(text)) return 'process_complete'
  if (bare && (STILL_RUNNING.test(text) || (isAside(text) && !joined(row)))) return 'hidden'
  return text.startsWith(PICKED_UP) ? 'auto_continue' : undefined
}

/**
 * The person's own words. Hermes marks every message it writes in their name
 * (a wake, a hidden prompt, a note to the model); the one marked message that
 * is still theirs is one sent while a reply was underway ("steer").
 */
export const isYours = (row: Marked) => {
  if (roleOf(row) !== 'user') return false
  const kind = kindOf(row)
  return !kind || kind === 'steer'
}

/** Whether a turn began with this message: yours or one of Hermes's, but not what it tells the model in the middle of a reply. */
export function beginsTurn(row: Partial<Omit<Marked, 'content'>> & { content?: unknown }) {
  const content = textOf(row.content)
  return roleOf(row) === 'user' && !(kindOf({ ...row, role: 'user', content }) === 'hidden' && isAside(content.trimStart()))
}

/** The ids of the messages of yours Hermes joined onto this one. */
export function absorbedOf(row: Pick<SavedRow, 'absorbed_message_uids'>): string[] {
  let ids = row.absorbed_message_uids
  try {
    if (typeof ids === 'string') ids = JSON.parse(ids)
  } catch {
    return []
  }
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string' && !!id) : []
}

/**
 * Whether Hermes joined messages of yours with a wake. Those that waited for
 * the same turn it answers as one (`labelled`). And a wake nothing answered,
 * and what you wrote next, become one message under the wake's id, the wake's
 * words first and yours after a blank line, with the wake's mark dropped on
 * purpose (session_rules/turns.py, `_merge_consecutive_users`): it's saved so
 * once Hermes summarizes the chat, often as the only copy of either. (One
 * that keeps its mark took in only another marked message.)
 */
export const joined = (row: Pick<SavedRow, 'absorbed_message_uids' | 'display_kind' | 'content' | 'display_content'>) =>
  !row.display_kind && (absorbedOf(row).length > 0 || !!labelled(shownOf(row)))

// Hermes's messaging gateway ends what it writes in your name with a note to the agent
// (gateway/run_notifications.py, `_mark_internal_notification`): its words end there. Its other ways
// in (the chat's own socket, a client of its API) end them with nothing fixed.
const NOTE = /^\[INTERNAL NOTIFICATION — generated by the Hermes gateway[^\n]*\]$/m
// Lines that open or close a part of a report, the helper's own words after the last
// (agent/completion_notices/rendering.py), and the line Hermes adds under them. Since 1.1.3
// a line closes those words too.
const BLOCK =
  /^(?:--- \S+ TASK \d+\/\d+[^\n]*\) ---|--- (?:RESULT|ERROR|end) ---|Partial output:|<\/subagent_result>|Full live transcript \(complete tool\/assistant trace\): .*)$/gm
// A command's output, which ends with the bracket that closes Hermes's notice.
const OUTPUT = /^(?:Output|Matched output|Output since last heartbeat):$/gm

/**
 * A wake Hermes joined a message of yours with, apart: its words, and yours.
 * Where Hermes labels them, or says where its words end, exactly (`exact`). Without it, yours
 * begin at the first blank line Hermes's own can't come before (past the
 * report's last part, or the bracket closing a command's output): nothing of
 * yours is left out, though a helper's last words may come with it.
 */
export function unjoin(row: SavedRow) {
  if (!joined(row)) return undefined
  const text = shownOf(row)
  const parts = labelled(text)
  if (parts) return parts
  const note = NOTE.exec(text)
  let from = note ? note.index + note[0].length : 0
  if (!note || !text.startsWith('\n\n', from)) {
    for (const line of text.matchAll(BLOCK)) from = line.index + line[0].length
    for (const line of text.matchAll(OUTPUT)) from = Math.max(from, text.indexOf(']\n\n', line.index) + 1)
  }
  const end = text.indexOf('\n\n', from)
  if (end < 0 || !text.slice(end).trim()) return undefined
  const told = !!note || text.slice(0, from).includes('\n</subagent_result>')
  return { words: text.slice(0, end), yours: text.slice(end + 2), exact: told && end === from }
}

/** What a message of yours was sent under: each name, where Hermes answered several as one. */
export function namesOf(row: Pick<SavedRow, 'display_metadata'>): string[] {
  const { submission_ids: all, submission_id: first } = record(row.display_metadata) ?? {}
  return (Array.isArray(all) && all.length ? all : [first]).filter((name): name is string => typeof name === 'string' && !!name)
}

/** Your words in a message: all of one of yours, and yours in a wake Hermes joined them onto. */
export function yoursOf(row: SavedRow): string | undefined {
  if (roleOf(row) !== 'user') return undefined
  // (Folded into Hermes's summary of the chat, all you wrote is what it shows of it.)
  return isYours(row) ? shownOf(row) : unjoin(row)?.yours
}

/** A message's words as shown: with Hermes's summary of the chat folded in, without it. */
const shownOf = (row: Pick<SavedRow, 'content' | 'display_content'>) => (typeof row.display_content === 'string' ? row.display_content : textOf(row.content))

/** A wake's own words: without the summary, and without yours where Hermes joined them on. */
export const wordsOf = (row: SavedRow) => unjoin(row)?.words ?? shownOf(row)

/** A row's notes, which Hermes gives decoded, or a tool's answer, which is their JSON text. */
export function record(value: unknown): Json | undefined {
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value)
    } catch {
      return undefined
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : undefined
}
