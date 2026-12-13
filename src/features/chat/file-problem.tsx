import { useMediaContext } from '@/features/media/context'
import { getChat } from '@/state/chats'
import { editsFile } from './work-line'
import type { ToolItem } from './work'
import type { ChatItem } from './types'

// Hermes appends its own verification report to the live answer. Only fold
// this exact footer when the same turn has matching failed file steps.
export function verification(text: string, items: ChatItem[]) {
  const match = /(?:^|\n\n)⚠️ File-mutation verifier: (\d+) file edit\(s\) FAILED this turn [^\n]+((?:\n +• [^\n]+)+)$/.exec(text)
  if (!match) return
  const end = items.findLastIndex(item => item.kind === 'assistant' && item.text === text)
  if (end < 0) return
  const turn = items.slice(0, end)
  const failed = turn.slice(turn.findLastIndex(item => item.kind === 'user') + 1)
    .filter((item): item is ToolItem => item.kind === 'tool' && editsFile(item.name) && item.status === 'error')
  const lines = match[2].trim().split('\n')
  if (failed.length !== Number(match[1]) || lines.length !== failed.length ||
    failed.some((item, i) => !lines[i].includes('[' + item.name + ']'))) return
  return { words: text.slice(0, match.index), failed, lines }
}

export function replyWords(text: string, id?: string, profile?: string) {
  if (!id || !text.includes('File-mutation verifier:')) return text
  const chat = getChat(id)
  return chat && chat.profile === profile ? verification(text, chat.items)?.words ?? text : text
}

export function FileProblem({ step }: { step: ToolItem }) {
  const { sessionId, profile } = useMediaContext()
  const chat = sessionId && getChat(sessionId)
  const items = chat && chat.profile === profile ? chat.items : []
  const at = items.indexOf(step)
  const report = at < 0 ? undefined : items.slice(at + 1).find(i => i.kind === 'user' || i.kind === 'assistant')
  const footer = report?.kind === 'assistant' && verification(report.text, items)
  const line = footer && footer.lines[footer.failed.indexOf(step)]
  return (
    <p className="text-footnote text-ink-2">
      {line && line.includes('Write denied:') ? 'Your agent can’t save files in that folder. Try another folder.' :
        'The changes weren’t saved. Ask your agent to try again.'}
    </p>
  )
}
