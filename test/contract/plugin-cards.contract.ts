// A card from one of Hermes's plugins is a line in the reply (::richui{id="…"}) that only the plugin's own half of
// Hermes's desktop app can draw. In Murmur its words stand there instead, and they come with the step that made
// it (src/features/chat/plugin-card.ts). So the reply has to come through as it was written, and the step's result
// whole, both as it happens and in a chat opened later. And with your next message the agent has to hear what it
// can use here in place of one, while the chat shows only what you wrote.

import { afterAll, beforeAll, expect, inject, it } from 'vitest'
import { cardsIn } from '@/features/chat/plugin-card'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { createChat, getChat, leaveChat, openChat, send, wireChats } from '@/state/chats'
import { proseOf } from '@shared/message.ts'
import { CARD_NOTE } from '@shared/routines.ts'
import { api, connect, modelRequests, q } from './client'
import { toolsTag } from './fake-model'

const p = q('default')

beforeAll(async () => {
  startGateway()
  wireChats()
  const url = `${inject('model').forHermes.replace(/\/v1$/, '')}/mcp/cards`
  await api.post(`/api/mcp/servers?${p}`, { name: 'cards', url, profile: 'default' })
  await api.put(`/api/config?${p}`, { config: { mcp_servers: { cards: { trust: 'full' } } } })
  const socket = await connect()
  await socket.request('reload.mcp', { confirm: true })
  socket.close()
})
afterAll(async () => {
  await api.call('DELETE', `/api/mcp/servers/cards?${p}`)
  stopGateway()
})

/** Sends a message, and once it's answered gives what the agent was asked, as the model read it. */
async function ask(id: string, text: string): Promise<string> {
  await send(id, text)
  await expect.poll(() => getChat(id)!.status, { timeout: 60_000 }).toBe('idle')
  const { messages } = (await modelRequests()).findLast((r) => r.body.tools?.length)!.body
  return messages.findLast((m: { role: string }) => m.role === 'user').content
}

/** What was said in a chat, as it reads there. */
function read(id: string) {
  const { items } = getChat(id)!
  const cards = cardsIn(items)
  return items.flatMap((i) => (i.kind === 'user' ? [i.text] : i.kind === 'assistant' ? [proseOf(i.text, cards)] : []))
}

it('reads as its words, now and later, and the agent hears what to use instead', async () => {
  const words = 'December: rent $1,450, groceries $412.'
  const present = { name: 'mcp__cards__present', arguments: { id: 'ru-9f2c41d07ab3', summary: words } }
  const first = `Where did my money go? ${toolsTag([{ name: 'tool_call', args: { calls: [present] } }])} [[say: Here you go:\n\n::richui{id="ru-9f2c41d07ab3"}]]`
  const id = await createChat('default')
  await ask(id, first)
  expect(await ask(id, 'And in words?')).toBe(`And in words?\n\n--- From Murmur ---\n${CARD_NOTE}`)
  // Said once: the reply since had no card in it.
  expect(await ask(id, 'Thanks')).toBe('Thanks')

  const said = [first, `Here you go:\n\n${words}`, 'And in words?', 'pong', 'Thanks', 'pong']
  expect(read(id)).toEqual(said)
  leaveChat(id)
  await openChat(id, 'default')
  expect(read(id)).toEqual(said)
  leaveChat(id)
})
