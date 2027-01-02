// A reply Hermes summarized the chat in the middle of, as the app has it (src/state/chats.ts). Hermes takes such
// a reply back only in part, and can save what the agent said before it as yours. Murmur makes up for both
// (docs/hermes/workarounds.md), on a page that stayed open and on one opened later.

import { afterAll, beforeAll, expect, it } from 'vitest'
import { startGateway, stopGateway } from '@/hermes/gateway'
import { forgetChats, getChat, isSummarized, openChat, resend, undo, wireChats } from '@/state/chats'
import { olderThan } from '../../shared/native-app.ts'
import { stepSetAside } from '../../shared/undone.ts'
import type { SavedRow } from '../../shared/wake.ts'
import { api, connect, fixed, GATEWAY, HERMES, newChat, q, turn, type Socket } from './client'
import { toolsTag } from './fake-model'

/** Before 1.1, a page opened later also gets the older copies of what Hermes saved again as it summarized. */
const COPIES = olderThan(HERMES.version, '1.1.0')

// The chat goes on over one connection, and the app has it open over another.
let socket: Socket
beforeAll(async () => {
  startGateway()
  wireChats()
  socket = await connect()
})
afterAll(() => {
  socket?.close()
  stopGateway()
})

const HELLO = 'Hello [[say: Hi]]'
const LONG = 'Go through all of it [[fill midway]] [[say: All done]]'
const NEVER_MIND = 'Never mind [[say: Right]]'

/** What the page shows: what was said, and the rest by what it is. (Not where the chat was summarized, which moves.) */
const shown = (stored: string) =>
  getChat(stored)!.items.flatMap((i) => (i.kind === 'compaction' ? [] : i.kind === 'user' || i.kind === 'assistant' ? i.text : i.kind))

/** A chat open on a page, with these asked and answered (`replies`: how many there are in all). */
async function chatWith(asked: string[], replies = asked.length) {
  const { runtime, stored } = await newChat(socket)
  await openChat(stored, 'default')
  for (const text of asked) await turn(socket, runtime, text)
  await socket.until('every reply', () => socket.of(runtime).filter((e) => e.type === 'message.complete').at(replies - 1), 60_000)
  await expect.poll(() => getChat(stored)!.status).toBe('idle')
  return stored
}

/** Asks something else in place of your last message. */
async function askInstead(stored: string, text: string) {
  await resend(stored, getChat(stored)!.items.findLast((i) => i.kind === 'user')!.id, text)
  await expect.poll(() => getChat(stored)!.status, { timeout: 30_000 }).toBe('idle')
}

/** What a page opened now shows. */
async function openedNow(stored: string) {
  forgetChats(() => true)
  await openChat(stored, 'default')
  return shown(stored)
}

/** The chat's messages as Hermes saved them. */
const saved = async (stored: string) =>
  (await api.get<{ messages: SavedRow[] }>(`/api/sessions/${stored}/messages?${q('default')}&order=latest&limit=500&include_compacted=true`)).messages

it('is taken back with all its steps, for a page opened later too', async () => {
  const stored = await chatWith([HELLO, LONG])
  expect(await undo(stored)).toBe(LONG)
  expect(shown(stored)).toEqual([HELLO, 'Hi'])
  if (olderThan(HERMES.version, '1.1.3')) expect((await saved(stored)).some(stepSetAside), fixed('What Undo leaves behind')).toBe(true)
  if (!COPIES) expect(await openedNow(stored)).toEqual([HELLO, 'Hi'])
})

it('is taken back, and then the message before it, which the page saw before the summary', async () => {
  const stored = await chatWith([HELLO, LONG])
  expect(await undo(stored)).toBe(LONG)
  expect(await undo(stored)).toBe(HELLO)
  expect(shown(stored)).toEqual([])
  if (!COPIES) expect(await openedNow(stored)).toEqual([])
})

it('leaves what the agent said before it the agent’s, and your message yours to change', async () => {
  // A watched command wakes the agent for it. (The word of that quotes the command, which it goes by.)
  const command = 'sleep 2 # [[fill midway]] [[say: All done]]'
  const watch = `Keep an eye on it ${toolsTag([{ name: 'terminal', args: { command, background: true, notify_on_complete: true } }])} [[say: I will]]`
  const stored = await chatWith([HELLO, watch], 3)
  expect((await saved(stored)).some((r) => r.role === 'user' && r.finish_reason), fixed('A reply saved as yours')).toBe(true)
  if (!COPIES) expect(await openedNow(stored)).toEqual([HELLO, 'Hi', watch, 'tool', 'I will', 'wake', ...Array(9).fill('tool'), 'All done'])

  await askInstead(stored, NEVER_MIND)
  expect(shown(stored)).toEqual([HELLO, 'Hi', NEVER_MIND, 'Right'])
  if (!COPIES) expect(await openedNow(stored)).toEqual([HELLO, 'Hi', NEVER_MIND, 'Right'])
})

// (Where the dashboard keeps the chat, Hermes says nothing of the summary: it takes back the last message it still has.)
it.runIf(GATEWAY && !COPIES)('leaves a message only the summary has, and asks what you change it to after it', async () => {
  const stored = await chatWith([HELLO, 'Name a fruit [[say: Fig]]', 'Name a tree [[say: Oak]]', 'Name a bird [[say: Wren]]', LONG])
  await undo(stored)
  const left = shown(stored)
  expect(left.slice(-2)).toEqual(['Name a bird [[say: Wren]]', 'Wren'])
  expect(await undo(stored).catch(isSummarized)).toBe(true)
  expect(shown(stored)).toEqual(left)

  await askInstead(stored, NEVER_MIND)
  expect(shown(stored)).toEqual([...left, NEVER_MIND, 'Right'])
  expect(await openedNow(stored)).toEqual([...left, NEVER_MIND, 'Right'])
})
