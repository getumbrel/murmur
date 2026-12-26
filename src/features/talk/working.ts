import { asStep } from '@/features/chat/compaction'
import { startsTurn } from '@/features/chat/live'
import { latestThinking } from '@/features/chat/reasoning'
import type { ChatItem } from '@/features/chat/types'
import type { ToolItem, WorkItem } from '@/features/chat/work'
import { liveLine, toolDisplay } from '@/features/chat/work-line'
import { besideReply } from '@/state/chats'
import type { Phase } from './talk'

/** Only the question the voice handed over can put work on the call. */
export function callWork(phase: Phase, items: ChatItem[] | undefined, from: string | undefined, compact: boolean, withThinking: boolean) {
  if (phase !== 'thinking') return null
  const { line, thinking, finished } = work(items, from, compact, withThinking)
  return { step: line.text, thinking, finished }
}

/** Leave the fallback to the phone. Until there's a step, it can show what it heard. */
export function callStep(items: ChatItem[], from: string | undefined, withThinking: boolean) {
  const { line } = work(items, from, true, withThinking)
  if (line.key !== 'thinking') return line.text
}

function work(items: ChatItem[] | undefined, from: string | undefined, compact: boolean, withThinking: boolean) {
  const finished: ToolItem[] = []
  let tail: WorkItem | undefined
  let thought: string | undefined
  const start = from && items ? items.findLastIndex((item) => item.id === from || startsTurn(item)) : -1
  if (items && start >= 0 && items[start].id === from) {
    let latest = true
    for (let i = items.length - 1; i > start; i--) {
      const item = items[i]
      if (besideReply(item) || (item.kind === 'thinking' && !withThinking)) continue
      const step = item.kind === 'compaction' ? asStep(item) : item
      if (step.kind === 'tool' && toolDisplay(step) !== 'step') continue
      if (latest && (step.kind === 'thinking' || step.kind === 'tool')) tail = step
      if (compact) break
      latest = false
      if (step.kind === 'thinking') thought ??= step.text
      if (step.kind === 'tool' && step.status === 'done' && finished.length < 2) finished.push(step)
      if (thought !== undefined && finished.length === 2) break
    }
  }
  return { line: liveLine(tail), thinking: thought ? latestThinking(thought) : '', finished }
}

/** Fit whole blocks in the space between the step and the person's words. */
export function fitWork(room: number, thinking: number, finished: number) {
  return { thinking: thinking <= room, finished: thinking + finished <= room }
}
