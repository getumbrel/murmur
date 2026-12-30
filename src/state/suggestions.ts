// The routines an agent suggested that have had their answer, as far as this device knows. Hermes keeps nothing of a card
// once it's gone, so in a chat read back a no looks like nobody was there. What was said no to isn't offered again here
// (features/chat/routine-ask.tsx), and neither is one that was set up and deleted since.

import { scoped } from '@/hermes/instance'
import { rememberedSet } from '@/lib/upkeep'
import type { ChatItem } from '@/features/chat/types'
import type { RoutineApproval } from '@shared/routine-approval.ts'

/** A step that only suggested a routine. */
export type Suggesting = Extract<ChatItem, { kind: 'tool' }>

const answers = rememberedSet(scoped('murmur:suggestions-answered'), 90 * 24 * 60 * 60_000)

/** By its call, which names it live and read back (state/chats.ts), and the routine, since some models number every call the same. */
const keyOf = (chatId: string, step: Suggesting) => [chatId, step.callId ?? step.id.replace(/^tool-/, ''), step.proposed].join(' ')

export const isAnswered = (chatId: string, step: Suggesting) => answers.has(keyOf(chatId, step))

/** What a yes here set up, by id. (Which came first can't always be told: the step has this device's time, and the routine Hermes's.) */
const setUp = new Map<string, string>()
export const setUpFrom = (chatId: string, step: Suggesting) => setUp.get(keyOf(chatId, step))

export function answer(chatId: string, step: Suggesting, routineId?: string) {
  if (routineId) setUp.set(keyOf(chatId, step), routineId)
  if (!isAnswered(chatId, step)) answers.add(keyOf(chatId, step))
}

/** A card for them was answered: every routine on it, since the ones a yes left out were a no. */
export function answerSuggested(chatId: string, items: ChatItem[], asked: RoutineApproval | undefined) {
  const names = asked?.kind === 'new' ? asked.routines.map((r) => r.name) : []
  for (const i of items) if (i.kind === 'tool' && i.proposed && names.includes(i.proposed)) answer(chatId, i)
}
