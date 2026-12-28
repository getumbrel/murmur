// A card from one of Hermes's plugins. The plugin's tool makes it, then hands
// the agent a line to put in its reply (::richui{id="…"}), which only the
// plugin's own half of Hermes's desktop app can draw. With that line it says
// what's on the card in words, for anywhere else. Here, those are what's shown.

import { parse } from '@/features/media/tool-media'
import { unwrap } from '@/features/umbrel/finds'
import { hasCard, isDirective, type CardWords } from '@shared/message.ts'
import type { ChatItem } from './types'

/** The card a step made, if it says what's on it: the line that places it, and its words (`text` is what Hermes itself calls them). */
export function cardOf(result: unknown): { line: string; words: string } | undefined {
  if (typeof result === 'string' && !result.includes('::')) return undefined
  const made = (unwrap(result)?.value ?? parse(result)) as Record<string, unknown> | null
  if (!made || typeof made !== 'object') return undefined
  const line = Object.values(made).find((v): v is string => typeof v === 'string' && isDirective(v))
  const words = [made.summary, made.text].find((v): v is string => typeof v === 'string' && !!v.trim())
  return line && words ? { line: line.trim(), words: words.trim() } : undefined
}

/** Whether there's one in the reply a message comes after, or in the one it was answered with (asked again, say). */
export function cardBeside(items: readonly ChatItem[], id: string) {
  const at = items.findIndex((i) => i.id === id)
  const yours = (i: ChatItem) => i.kind === 'user'
  const next = items.findIndex((i, n) => n > at && yours(i))
  return items
    .slice(items.slice(0, at).findLastIndex(yours) + 1, next < 0 ? undefined : next)
    .some((i) => (i.kind === 'assistant' || i.kind === 'finding') && hasCard(i.text))
}

/** What the cards these steps made say, for the replies that place them. */
export function cardsIn(items: readonly ChatItem[]): CardWords | undefined {
  const made = items.flatMap((i) => (i.kind === 'tool' && i.card ? [[i.card.line, i.card.words] as const] : []))
  return made.length ? new Map(made) : undefined
}
