import { beforeAll, beforeEach, expect, it } from 'vitest'
import { emit, history, submits } from './fake-hermes'
import { CARD_NOTE } from '@shared/routines.ts'

// A card from one of Hermes's plugins, which only Hermes's own app can draw. What it says is kept with
// the step that made it, and the agent hears with your next message what it can use here instead.

const { getChat, openChat, regenerate, send, wireChats } = await import('./chats')

const LINE = '::richui{id="ru-9f2c41d07ab3"}'
const MADE = JSON.stringify({ ok: true, directive: LINE, summary: 'Groceries $412, dining $230' })
const CARD = { line: LINE, words: 'Groceries $412, dining $230' }
const DECEMBER = [
  { id: 1, role: 'user', timestamp: 1, content: 'Chart my December' },
  { id: 2, role: 'assistant', timestamp: 2, content: '', tool_calls: [{ id: 'c1', function: { name: 'rich_present', arguments: '{}' } }] },
  { id: 3, role: 'tool', timestamp: 3, tool_call_id: 'c1', tool_name: 'rich_present', content: MADE },
  { id: 4, role: 'assistant', timestamp: 4, content: `Here it is: ${LINE}` },
]

let n = 0
let id = ''
const cards = () => getChat(id)!.items.flatMap((i) => (i.kind === 'tool' ? [i.card] : []))
const yours = () => getChat(id)!.items.flatMap((i) => (i.kind === 'user' ? [i.text] : []))
const sent = () => String(submits().at(-1)?.text)
const reply = (text: string) => {
  emit('message.start')
  emit('message.delta', { text })
  emit('message.complete', { text, status: 'complete' })
}

beforeAll(() => wireChats())
beforeEach(async () => {
  history(DECEMBER)
  id = `chat-${++n}`
  await openChat(id, 'default')
})

it('is kept with its step, as it happens and read back', async () => {
  expect(cards()).toEqual([CARD])
  await send(id, 'And November')
  emit('message.start')
  emit('tool.start', { tool_id: 'c2', name: 'rich_present', args: {} })
  emit('tool.complete', { tool_id: 'c2', name: 'rich_present', result: MADE })
  expect(cards()).toEqual([CARD, CARD])
})

it('is what the agent is told of with your next message, and not again until there’s another', async () => {
  await send(id, 'And November?')
  expect(sent()).toBe(`And November?\n\n--- From Murmur ---\n${CARD_NOTE}\n--- End from Murmur ---`)
  expect(yours()).toEqual(['Chart my December', 'And November?'])
  reply('::preview{file="/opt/data/november.html"}')
  await send(id, 'And October?')
  expect(sent()).toBe('And October?')
  reply(`Here it is: ${LINE}`)
  await send(id, 'And September?')
  expect(sent()).toContain(CARD_NOTE)
})

it('is said on Try again too, and only once', async () => {
  await regenerate(id)
  expect(sent()).toBe(`Chart my December\n\n--- From Murmur ---\n${CARD_NOTE}\n--- End from Murmur ---`)
  history([{ ...DECEMBER[0], content: sent() }, ...DECEMBER.slice(1)])
  reply(`Here it is: ${LINE}`)
  await regenerate(id)
  expect(sent().split(CARD_NOTE)).toHaveLength(2)
})
