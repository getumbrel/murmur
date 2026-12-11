// When a chat outgrows what the model can read at once, Hermes summarizes its
// earlier messages and keeps going (compaction). The agent then remembers
// those in brief and the recent ones word for word; the person still has
// every message. These read the summary Hermes leaves in a chat's history,
// and say the step the way the rest of a reply's steps are said.

import type { ChatItem } from './types'

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>

/** The live line while it happens, and the line it leaves afterwards. */
export const SUMMARIZING = 'Summarizing earlier messages'
export const SUMMARIZED = 'Summarized earlier messages'

export { holdsSummary } from '@shared/wake.ts'

/** The step as a reply's other steps are drawn: one line, "Summarized earlier messages · 14s". */
export function asStep(item: Of<'compaction'>): Of<'tool'> {
  const startedAt = item.startedAt ?? 0
  return {
    kind: 'tool',
    id: item.id,
    name: 'compaction',
    label: item.status === 'running' ? SUMMARIZING : SUMMARIZED,
    status: item.status,
    startedAt,
    endedAt: item.endedAt ?? startedAt,
    speaker: item.speaker,
  }
}
