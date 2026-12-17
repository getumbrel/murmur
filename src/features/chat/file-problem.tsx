import { useQuery } from '@tanstack/react-query'
import { hermesOf } from '@/hermes/instance'
import { stillOn } from '@/state/kept'
import { useMediaContext } from '@/features/media/context'
import { readRows, useChats } from '@/state/chats'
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
  const chat = useChats.getState().chats[id]
  return chat && chat.profile === profile ? verification(text, chat.items)?.words ?? text : text
}

export function problemFor(line?: string) {
  if (line?.includes('Write denied:')) return 'Your agent can’t save files in that folder. Try another folder.'
  if (line?.includes('Refusing to overwrite')) return 'The file already exists. Ask your agent to read it before making changes.'
}

// The saved reply has no footer. Read the reasons together, only if
// someone opens the failed steps. Keep just the words we can show.
async function savedReasons(id: string, profile: string) {
  const valid = stillOn(hermesOf(profile))
  const rows = await readRows(id, profile, 0, { limit: 500, pictures: false })
  const reasons = new Map<string, string>()
  if (valid()) for (const row of rows) {
    if (row.role !== 'tool' || !row.tool_call_id || !editsFile(row.tool_name ?? '')) continue
    const reason = problemFor(row.content ?? undefined)
    if (reason) reasons.set(row.tool_call_id, reason)
  }
  return reasons
}

export function FileProblem({ step }: { step: ToolItem }) {
  const { sessionId, profile, revision } = useMediaContext()
  const chat = sessionId && useChats.getState().chats[sessionId]
  const items = chat && chat.profile === profile ? chat.items : []
  const at = items.findIndex(i => i.id === step.id && i.kind === 'tool')
  const report = at < 0 ? undefined : items.slice(at + 1).find(i => i.kind === 'user' || i.kind === 'assistant')
  const footer = report?.kind === 'assistant' && verification(report.text, items)
  const line = footer && footer.lines[footer.failed.findIndex(i => i.id === step.id)]
  const call = step.callId ?? step.id.replace(/^tool-/, '')
  const { data } = useQuery({
    queryKey: ['file-problems', profile, sessionId, revision],
    enabled: !!sessionId && !!profile && !line,
    queryFn: () => savedReasons(sessionId!, profile!),
    gcTime: 0,
    retry: false,
  })
  return (
    <p className="text-footnote text-ink-2">
      {problemFor(line || undefined) ?? data?.get(call) ??
        'The changes weren’t saved. Ask your agent to try again.'}
    </p>
  )
}
