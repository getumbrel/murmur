// A gateway approval doesn't name its rule. The persisted step says how
// many calls are open, even before the second tool starts. The events tie
// the question to that same turn and distinguish a pre-call hook.

import { isDeepStrictEqual } from 'node:util'
import { approvalParams, type WireEvent } from '../shared/chat-wire.ts'
import { askKey, type AskSource } from '../shared/live.ts'

type Fields = Record<string, unknown>
type Row = {
  id: number
  session_id: string
  role: string
  platform_message_id?: string
  tool_calls?: { id: string; type: string; function: { name: string; arguments: string } }[]
  tool_call_id?: string
}
export type Turn = { session_id: string; profile: string; messages: Row[] }

export function sameApproval(source: AskSource, key: string, prompt: Fields) {
  const id = prompt.prompt_id
  return prompt.kind === 'approval' && typeof id === 'string' &&
    askKey(source, id, approvalParams(source.chat, id, prompt)) === key
}

export function terminalTurn(source: AskSource, profile: string, turn: Turn | null, events: WireEvent[], id: string, params: Fields) {
  if (!turn || turn.session_id !== source.chat || turn.profile !== profile || !Array.isArray(turn.messages)) return false
  const rows = turn.messages
  if (rows.some((r, i) => r.session_id !== source.chat || !Number.isSafeInteger(r.id) || (i && rows[i - 1].id >= r.id))) return false
  const user = rows.findLastIndex((r) => r.role === 'user')
  const step = rows.findLastIndex((r) => r.role === 'assistant')
  if (user < 0 || step <= user || !rows[user].platform_message_id) return false
  const calls = rows[step].tool_calls
  if (!Array.isArray(calls)) return false
  const open = new Map(calls.map((c) => [c.id, c]))
  if (open.size !== calls.length) return false
  for (const row of rows.slice(step + 1)) {
    if (row.role !== 'tool' || !row.tool_call_id || !open.delete(row.tool_call_id)) return false
  }
  if (open.size !== 1) return false
  const [call] = open.values()
  if (!call.id || call.type !== 'function' || call.function?.name !== 'terminal') return false
  let args: Fields
  try {
    args = JSON.parse(call.function.arguments)
  } catch {
    return false
  }
  if (typeof args?.command !== 'string' || args.command !== params.command) return false

  const index = events.findLastIndex((e) => e.type === 'agent.step')
  if (index < 0) return false
  const recent = events.slice(index)
  if (recent.some((e) => e.session_id !== source.chat || e.admission_id !== rows[user].platform_message_id ||
    e.execution_generation !== params.execution_generation)) return false
  const ask = recent.findIndex((e) => e.type === 'approval.request' && (e.payload as Fields)?.prompt_id === id)
  if (ask < 0 || !sameApproval(source, askKey(source, id, params), recent[ask].payload as Fields)) return false
  const running = new Map<string, Fields>()
  for (const [i, event] of recent.entries()) {
    const p = event.payload as Fields
    if (event.type === 'approval.request' && i !== ask) return false
    if (event.type === 'tool.start') {
      if (i > ask || typeof p.tool_call_id !== 'string' || running.has(p.tool_call_id)) return false
      running.set(p.tool_call_id, p)
    } else if (event.type === 'tool.complete' && !running.delete(String(p.tool_call_id))) return false
    else if (event.type === 'approval.settled' && p.prompt_id === id) return false
  }
  const start = running.get(call.id)
  return running.size === 1 && start?.name === 'terminal' && start.tool_name === 'terminal' &&
    start.tool_id === call.id && isDeepStrictEqual(start.args, args)
}
