import { describe, expect, it } from 'vitest'
import { cardBeside, cardOf, cardsIn } from './plugin-card'
import type { ChatItem } from './types'

const line = '::richui{id="ru-9f2c41d07ab3"}'
const answer = { ok: true, card_id: 'ru-9f2c41d07ab3', directive: line, summary: 'Groceries $412, dining $230', warnings: [] }
const card = { line, words: 'Groceries $412, dining $230' }

describe('a card a step made', () => {
  it('is read from the tool’s answer, live or saved, also one from an MCP server', () => {
    expect(cardOf(JSON.stringify(answer))).toEqual(card)
    expect(cardOf(answer)).toEqual(card)
    expect(cardOf(JSON.stringify({ result: JSON.stringify(answer) }))).toEqual(card)
    // Under whatever name the plugin hands its line over, and Hermes’s own name for the words.
    expect(cardOf({ deliver: `${line}\n`, text: ' Groceries $412, dining $230 ' })).toEqual(card)
  })

  it('is none where the answer doesn’t say what’s on it, or made none', () => {
    expect(cardOf(JSON.stringify({ ...answer, summary: '' }))).toBeUndefined()
    expect(cardOf(JSON.stringify({ ...answer, directive: `Put ${line} in your reply` }))).toBeUndefined()
    expect(cardOf(JSON.stringify({ ok: false, errors: ['summary: required'] }))).toBeUndefined()
    expect(cardOf('Use std::vector for that')).toBeUndefined()
    expect(cardOf(undefined)).toBeUndefined()
  })

  it('has its words by its line, for the reply that places it', () => {
    const step = { kind: 'tool', id: 't', name: 'rich_present', card } as ChatItem
    expect(cardsIn([step])).toEqual(new Map([[card.line, card.words]]))
    expect(cardsIn([{ ...step, card: undefined } as ChatItem])).toBeUndefined()
  })
})

describe('a card beside a message', () => {
  const you = (id: string) => ({ kind: 'user', id, text: 'And November?', at: 0 }) as ChatItem
  const agent = (text: string) => ({ kind: 'assistant', id: text, text, streaming: false, at: 0 }) as ChatItem

  it('is in the reply it comes after, or the one it was answered with', () => {
    expect(cardBeside([you('1'), agent(`Here: ${line}`), agent('Anything else?'), you('2')], '2')).toBe(true)
    expect(cardBeside([you('1'), agent(line)], '1')).toBe(true)
  })

  it('isn’t one in a reply further back, or a page Murmur draws', () => {
    expect(cardBeside([you('1'), agent(line), you('2'), agent('Sure.'), you('3')], '3')).toBe(false)
    expect(cardBeside([you('1'), agent('Sure.'), you('2'), agent(line)], '1')).toBe(false)
    expect(cardBeside([you('1'), agent('::preview{file="/december.html"}'), you('2')], '2')).toBe(false)
  })
})
