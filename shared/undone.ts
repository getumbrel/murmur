// What Undo leaves behind. When Hermes summarizes a chat in the middle of a reply, it sets the reply's first
// steps aside: the agent no longer reads them, but they're still part of the chat. Taking that reply back then
// (Undo, or asking again) takes only the steps it hadn't set aside (`rewind_in_transaction`,
// persistence/sqlite/conversation/_store/mutation_transcript.py). The message they were for is gone, so they'd
// show as steps nobody asked for, under the reply before it.

import { holdsSummary, roleOf } from './wake.ts'

/** A saved message, as much of it as this needs. */
type Row = {
  role?: string
  content?: unknown
  display_content?: unknown
  display_kind?: string | null
  finish_reason?: string | null
  tool_calls?: unknown
  /** Hermes's flags, as true and false or 1 and 0: whether the agent still reads it, and whether a summary took its place. */
  active?: unknown
  compacted?: unknown
  _compressed_summary?: unknown
}

export const isSet = (flag: unknown) => flag === true || flag === 1 || flag === '1'

/** Whether a summary took this message's place: the chat keeps it, but the agent no longer reads it. */
export const setAside = (row: Row) => row.active != null && !isSet(row.active) && isSet(row.compacted)

const callsTools = (row: Row) => Array.isArray(row.tool_calls) && row.tool_calls.length > 0

/** A step a summary took the place of. It may be all that's left of a reply taken back, so it's never the last thing said. */
export const stepSetAside = (row: Row) => (row.role === 'tool' || callsTools(row)) && setAside(row)

/** The last of a reply, rather than something the agent says on the way: Hermes ends no other message of its so. */
export const endsReply = (row: Row) =>
  roleOf(row) === 'assistant' &&
  !callsTools(row) &&
  (row.finish_reason === 'stop' || row.finish_reason === 'interrupted' || row.display_kind === 'failed_turn')

/**
 * The steps among a chat's messages (oldest first) that Undo left behind: set aside, with no message they're for
 * since the last reply ended. `whole`: these go back to the chat's first message. (If they don't, the steps they
 * open with may be for one further back.)
 */
export function leftByUndo<R extends Row>(rows: readonly R[], whole: boolean): Set<R> {
  const left = new Set<R>()
  // (A chat carried on from another can open with the summary of it, in the middle of a reply.)
  let asked = !whole || (!!rows[0] && holdsSummary(rows[0]))
  for (const row of rows) {
    // (A summary alone, saved in your name, asks for nothing.)
    if (roleOf(row) === 'user') asked ||= row.display_content != null || !holdsSummary(row)
    else if (!asked && stepSetAside(row)) left.add(row)
    else if (endsReply(row)) asked = false
  }
  return left
}
