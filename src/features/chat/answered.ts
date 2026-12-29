// The cards you answered, once a chat is read again. Hermes saves none of them, but the step that filled in a saved
// card says where, so every page has a line for that. The rest only the page you answered on knows of.

import { hostOf, paying } from '@shared/approval-text.ts'
import { readMailResult } from '@/state/mail-chat'
import { startsTurn } from './live'
import type { ChatItem, Speaker } from './types'

type Of<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>

const isAnswered = (i: ChatItem): i is Of<'approval' | 'clarify' | 'secret'> =>
  (i.kind === 'approval' || i.kind === 'clarify' || i.kind === 'secret') && i.status !== 'pending'
/** A saved card you said yes to. */
const isUsed = (i: ChatItem): i is Of<'approval'> => i.kind === 'approval' && !!i.payment && i.status === 'approved'

/** Hermes's id for a step's call, which a step heard live is named for. */
const callOf = (i: ChatItem) => (i.kind === 'tool' ? (i.callId ?? /^tool-(.+)/.exec(i.id)?.[1]) : undefined)

/** The site a step filled a saved card in on, by its result. (A login and an address go the same way.) */
export function cardUsedOn(name: string, result: unknown) {
  const filled = name === 'browser_vault' && readMailResult<{ success?: unknown; kind?: unknown; origin?: unknown }>(result)
  return filled && filled.success === true && filled.kind === 'payment' && typeof filled.origin === 'string' ? hostOf(filled.origin) : undefined
}

/** A saved card's use, told once its step is over: by the card you answered on this page, or by a line of its own after the step. */
export function withCardUsed(items: ChatItem[], callId: string, host: string, speaker?: Speaker): ChatItem[] {
  const mine = items.findLastIndex((i) => isUsed(i) && !i.callId)
  if (mine > items.findLastIndex(startsTurn)) return items.map((i, n) => (n === mine && isUsed(i) ? { ...i, callId } : i))
  const at = items.findIndex((i) => callOf(i) === callId) + 1
  const line: ChatItem = {
    kind: 'approval',
    id: `used-${callId}`,
    requestId: '',
    callId,
    ...paying({ card: '', host }, speaker?.name),
    status: 'approved',
    speaker,
  }
  return [...items.slice(0, at), line, ...items.slice(at)]
}

/** A chat read again, with the cards answered on this page (`seen`) where they were: each after what it followed, in the same turn. */
export function withAnswered(items: ChatItem[], seen: ChatItem[]): ChatItem[] {
  const all = [...items]
  // What came before it in its turn.
  let before: ChatItem[] = []
  for (const card of seen) {
    if (startsTurn(card)) before = []
    if (isAnswered(card) && !all.some((i) => i.id === card.id)) put(all, card, before)
    before.push(card)
  }
  return all
}

function put(all: ChatItem[], card: Of<'approval' | 'clarify' | 'secret'>, before: ChatItem[]) {
  const line = isUsed(card) && card.callId ? all.findIndex((i) => isUsed(i) && i.callId === card.callId) : -1
  if (line >= 0) return void (all[line] = card)
  // (Asked again from another device, its turn may be gone, and it goes with that.)
  const from = all.findIndex((i) => i.id === before[0]?.id)
  if (from < 0) return
  const next = all.findIndex((i, n) => n > from && startsTurn(i))
  const turn = all.slice(from, next < 0 ? undefined : next)
  const at = turn.findLastIndex((i) =>
    before.some((b) => b.id === i.id || (!!callOf(b) && callOf(b) === callOf(i)) || (b.kind === 'assistant' && i.kind === 'assistant' && b.text === i.text)),
  )
  all.splice(from + at + 1, 0, card)
}
