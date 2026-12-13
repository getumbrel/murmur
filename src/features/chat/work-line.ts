import { formatStep } from './format'
import { canShowLive, currentTitle } from './reasoning'
import { ASK_TOOL, pastLabel } from './tool-labels'
import type { ToolItem, WorkItem } from './work'

/** Sending work away and asking for a hand have cards of their own in the thread. */
export function toolDisplay(item: ToolItem) {
  if (item.name === 'delegate_task' && item.status === 'running') return 'hidden'
  if (item.name === ASK_TOOL && (item.status === 'running' || item.took !== undefined)) return 'hand'
  return 'step'
}

export const said = (label: string, detail?: string) => (detail ? `${label} · ${detail}` : label)

export const editsFile = (name: string) => name === 'write_file' || name === 'patch'

export function toolWords(item: ToolItem) {
  if (item.status === 'error' && editsFile(item.name)) {
    const name = item.label.replace(/^(Writing|Editing) /, '')
    return 'Couldn’t save ' + (name === 'a file' || name === item.label ? 'the file' : name)
  }
  return item.status === 'done' ? pastLabel(item.label) : item.label
}

export const stepTime = (item: WorkItem) =>
  item.kind !== 'approval' && item.endedAt ? formatStep(item.endedAt - item.startedAt) : ''

export function liveLine(last?: WorkItem) {
  if (last?.kind === 'tool' && last.status === 'running') {
    return { key: last.id, text: said(last.label, last.detail), state: 'working' as const }
  }
  // What it's thinking about, when its reasoning comes in titled sections: each new one rolls in.
  const title = last?.kind === 'thinking' && currentTitle(last.text)
  if (title && canShowLive(title)) return { key: `${last.id}:${title}`, text: title, state: 'thinking' as const }
  return { key: 'thinking', text: 'Thinking', state: 'thinking' as const }
}
